"""reader/inverter_bridge.py against registers read off the real inverter."""

import contextlib
import io
import json
import os
import socket
import struct
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import inverter_bridge as ib  # noqa: E402


def regs(text):
    return tuple(map(int, text.split()))


# 2026-12-27 03:54, on mains, charging from the grid. Registers 0-89.
INPUT = regs("""
10 0 0 0 0 0 0 0 0 0 4520 0 4990 0 3010
0 3010 2615 19 4116 2388 4994 2388 4994 0 388 223 166 0 0
0 0 221 0 20 20 0 7990 0 8540 0 4 0 0 20103
1 0 0 0 0 0 16364 0 0 0 0 0 0 0 2189
0 14 0 15456 0 19 0 6976 115 0 4980 0 5390 0 0
0 0 65535 62526 0 0 0 0 115 0 0 32 0 20118 0
""")
# Registers 0-134.
HOLDING = regs("""
0 2 1 0 0 0 0 0 0 13616 13102 12344 12337 13358 12341
0 0 0 1 0 0 1 1 16728 17734 17475 18224 12371 0 0
1 256 0 0 80 284 284 200 20 3 0 0 0 20103 0
2019 6 23 7 42 48 0 0 0 0 0 0 0 0 0
0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
0 0 30000 0 30000 5603 0 150 0 2300 500 240 400 200 2300
500 3000 4 20 210 300 1 0 1 0 0 0 0 0 0
80 52 1 0 10 0 0 0 0 0 0 0 0 0 4380
0 4840 0 3080 0 3080 2616 19 4116 2388 4991 2388 4991 0 389
""")


def answer(function, values, unit=1):
    body = bytes([unit, function, len(values) * 2]) + struct.pack(f">{len(values)}H", *values)
    return body + ib.crc16(body)


class Protocol(unittest.TestCase):
    def test_known_request(self):
        self.assertEqual(ib.request(3, 0, 10).hex(), "01030000000ac5cd")

    def test_only_reads_can_be_built(self):
        for function in set(range(256)) - {3, 4}:
            with self.assertRaises(ValueError):
                ib.request(function, 0, 1)

    def test_reads_stay_inside_a_block(self):
        for start, count in ((40, 10), (0, 46), (0, 0)):
            with self.assertRaises(ValueError):
                ib.block_request(4, start, count)

    def test_answers(self):
        good = answer(4, (18, 256))
        self.assertEqual(ib.parse_response(good, 4, 2), (18, 256))
        refusal = bytes([1, 0x84, 2])
        for bad in (b"", good[:-1], good[:-1] + b"\0", answer(3, (18, 256)), answer(4, (18,)),
                    answer(4, (18, 256), unit=2), refusal + ib.crc16(refusal)):
            with self.assertRaises(ib.ModbusError):
                ib.parse_response(bad, 4, 2)

    def test_retries_then_gives_up(self):
        class Port:
            def __init__(self, frames):
                self.frames = list(frames)

            def exchange(self, message, length):
                return self.frames.pop(0)

        self.assertEqual(ib.read(Port([b"", b"junk!", answer(4, (7,))]), 4, 0, 1), (7,))
        with self.assertRaises(ib.ModbusError):
            ib.read(Port([b"", b"", b""]), 4, 0, 1)


# Made up, not read off an inverter: on solar with the battery helping, the grid there but idle.
SRNE = {
    0x0100: (48, 264, 105, 250, 0, 0, 0, 1720, 52, 894, 0, 0, 0, 0, 0),
    0x0212: (3850, 2391, 0, 4998, 2301, 40, 5001, 52, 0, 1160, 1190, 0, 0, 29),
    0x0220: (356, 412, 398),
    0x0204: (0, 0, 0, 0),
    0xE204: (2,), 0xE20F: (3,), 0xE00F: (100 << 8 | 12,), 0xE01F: (30,),
}


class SrnePort:
    """Refuses, as the inverter does, a read that reaches a register it does not have."""

    def __init__(self, regs=SRNE):
        self.regs = {start + i: value for start, values in regs.items() for i, value in enumerate(values)}
        self.asked, self.written = [], []
        self.discards = False

    def exchange(self, message, length):
        unit, function, start, count = struct.unpack(">BBHH", message[:-2])
        self.asked.append((function, start, count))
        if function == 6:
            self.written.append((start, count))
            if not self.discards:
                self.regs[start] = count
            return message
        try:
            return answer(function, [self.regs[r] for r in range(start, start + count)], unit)
        except KeyError:
            refusal = bytes([unit, function | 0x80, 2])
            return refusal + ib.crc16(refusal)

    def close(self):
        pass


class Srne(unittest.TestCase):
    def test_readings(self):
        port = SrnePort()
        got, counters = ib.read_srne(port)
        for topic, value in {
            "battery_1/state_of_charge": 48, "battery_1/voltage": 26.4, "battery_1/current": -14.8,
            "battery_1/power": -391, "inverter_1/pv_voltage_1": 172.0, "inverter_1/pv_current_1": 5.2,
            "inverter_1/pv_power": 894, "inverter_1/load_power": 1160, "inverter_1/load_apparent_power": 1190,
            "inverter_1/load_percentage": 29, "inverter_1/grid_voltage": 239.1, "inverter_1/grid_frequency": 49.98,
            "inverter_1/grid_power": 0, "inverter_1/ac_output_voltage": 230.1, "inverter_1/ac_output_frequency": 50.01,
            "inverter_1/temperature": 41.2, "total/bus_voltage": 385.0,
        }.items():
            self.assertEqual(got[topic], value, topic)
        self.assertEqual(counters, {})
        self.assertEqual({function for function, _, _ in port.asked}, {3})

    def test_charging_from_the_grid(self):
        regs = {**SRNE, 0x0100: (48, 264, 0x10000 - 243, *SRNE[0x0100][3:])}
        regs[0x0212] = (3850, 2391, 70, *SRNE[0x0212][3:12], 243, 29)
        got, _ = ib.read_srne(SrnePort(regs))
        self.assertEqual((got["battery_1/current"], got["battery_1/power"]), (20.0, 528))
        self.assertEqual((got["inverter_1/battery_power_from_ac"], got["inverter_1/grid_power"]), (528, 1674))

    def test_impossible_charge_is_rejected(self):
        with self.assertRaises(ib.ModbusError):
            ib.read_srne(SrnePort({**SRNE, 0x0100: (300, *SRNE[0x0100][1:])}))

    def test_wrong_answers_with_a_right_checksum_are_asked_for_again(self):
        """As the HF2440S130-H gave them on 2027-01-01."""
        class Faulty(SrnePort):
            wrong = {0x0100: (31881, 2050, 31953, *[0] * 12), 0x0212: (0,) * 14}

            def exchange(self, message, length):
                start = struct.unpack(">H", message[2:4])[0]
                if start in self.wrong:
                    self.asked.append(start)
                    return answer(3, self.wrong.pop(start))
                return super().exchange(message, length)

        Faulty.wrong = dict(Faulty.wrong)
        port = Faulty()
        self.assertEqual(ib.read_srne(port)[0], ib.read_srne(SrnePort())[0])
        self.assertEqual(len(port.asked), 6)

    def test_measured_while_charging_from_the_grid(self):
        regs = {**SRNE, 0x0100: (70, 277, 64543, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2416)}
        regs[0x0212] = (4365, 2268, 120, 5029, 2260, 120, 5029, 0, 0, 3, 3, 0, 966, 0)
        got, _ = ib.read_srne(SrnePort(regs))
        self.assertEqual((got["battery_1/current"], got["battery_1/power"]), (95.0, 2632))

    def test_measured_with_nothing_to_charge_from(self):
        regs = {**SRNE, 0x0100: (100, 265, 65493, 0, 0, 0, 0, 1641, 0, 0, 0, 0, 0, 0, 0)}
        regs[0x0212] = (4227, 0, 0, 0, 2299, 8, 5000, 0, 0, 0, 0, 0, 0, 0)
        got, _ = ib.read_srne(SrnePort(regs))
        self.assertEqual((got["battery_1/current"], got["battery_1/power"]), (0, 0))
        self.assertEqual(got["inverter_1/ac_output_voltage"], 229.9)

    def test_measured_at_rest_on_the_grid(self):
        """On Solar only at night, 2027-01-02: all that came in went to the house."""
        regs = {**SRNE, 0x0100: (24, 260, 65493, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)}
        regs[0x0212] = (3718, 2374, 16, 5035, 2359, 16, 5035, 0, 0, 326, 380, 0, 43, 8)
        got, _ = ib.read_srne(SrnePort(regs))
        self.assertEqual((got["battery_1/power"], got["inverter_1/battery_power_from_ac"]), (0, 0))

    def test_an_impossible_setting_is_left_out(self):
        self.assertNotIn("inverter_1/to_grid_battery_capacity", ib.read_srne_settings(SrnePort({**SRNE, 0xE01F: (62771,)})))

    def test_a_setting_it_lacks_does_not_hide_the_others(self):
        self.assertEqual(ib.read_srne_settings(SrnePort()), {
            "inverter_1/output_source_priority": "Solar/Battery/Utility",
            "inverter_1/charger_source_priority": "Solar only",
            "inverter_1/shutdown_battery_capacity": 12,
            "inverter_1/to_grid_battery_capacity": 30,
        })

    def test_a_mode_without_a_name_replaces_the_last_one(self):
        """This one came with output priority 3. MQTT then says "None", Home Assistant's word for unknown."""
        metrics = ib.Metrics()
        for mode, shown in ((2, True), (3, False)):
            metrics.update(ib.read_srne_settings(SrnePort({**SRNE, 0xE204: (mode,)})), {})
            self.assertEqual("inverter_output_source_priority_info" in metrics.render(), shown)

    def test_second_inverter_on_metrics(self):
        port, metrics = SrnePort(), ib.Metrics("solar_assistant", 2)
        ib.MetricsBridge(lambda: port, None, 7.2, metrics, make=ib.MAKES["srne"]).step(0)
        lines = metrics.render().splitlines()
        for line in ("inverter_up 1", 'inverter_load_power{topic="solar_assistant_inverter_2"} 1160',
                     'inverter_state_of_charge{topic="solar_assistant_battery_2"} 48',
                     'inverter_pv_energy{topic="solar_assistant_total_2"} 0.0'):
            self.assertIn(line, lines)

    def test_no_charge_while_it_does_not_hear_from_the_battery(self):
        """It guesses then, and servers would be shut down on the guess."""
        port, metrics = SrnePort({**SRNE, 0x0204: (0, 58, 0, 0)}), ib.Metrics("solar_assistant", 2)
        charge = 'inverter_state_of_charge{topic="solar_assistant_battery_2"}'
        bridge = ib.MetricsBridge(lambda: port, None, 7.2, metrics, make=ib.MAKES["srne"])
        bridge.step(1)
        self.assertNotIn(charge, metrics.render())
        self.assertIn('inverter_load_power{topic="solar_assistant_inverter_2"} 1160', metrics.render())
        port.regs[0x0205] = 0
        for known in (False, False, True):  # a damaged answer also says there are no faults
            bridge.step(1)
            self.assertEqual(charge in metrics.render(), known)
        port.regs[0x0205] = 58
        bridge.step(1)
        self.assertNotIn(charge, metrics.render())  # and not the last one either

    def test_a_model_without_the_fault_registers_still_has_a_charge(self):
        regs = {start: values for start, values in SRNE.items() if start != 0x0204}
        self.assertEqual(ib.read_srne(SrnePort(regs))[0]["battery_1/state_of_charge"], 48)


class Tenths(unittest.TestCase):
    def after(self, *rounds, every=36):
        """What it says after (whole percent, watts) every 36 seconds, on 7.2 kWh: 720 W is 0.1%."""
        tenths = ib.Tenths(7.2)
        return [tenths.add({"battery_1/state_of_charge": whole, "battery_1/power": watts}, i * every)[tenths.TOPIC]
                for i, (whole, watts) in enumerate(rounds)]

    def test_counts_from_where_the_percent_changed(self):
        self.assertEqual(self.after((25, -720), (24, -720), (24, -1440), (24, -720), (24, 0)), [None, 24.9, 24.7, 24.6, 24.6])
        self.assertEqual(self.after((24, 720), (25, 720), (25, 720)), [None, 25.0, 25.1])

    def test_stays_in_the_percent_of_the_inverter(self):
        self.assertEqual(self.after((25, 0), (24, 0), (24, -72000), (24, 72000)), [None, 24.9, 24.0, 24.9])

    def test_unknown_after_a_jump_or_a_silence(self):
        self.assertEqual(self.after((50, 0), (49, 0), (40, 0), (None, 0), (40, 0)), [None, 49.9, None, None, None])
        self.assertEqual(self.after((50, 0), (49, 0), every=61), [None, None])


SHUTDOWN, TO_GRID, BACK = (f"inverter_1/{name}_battery_capacity" if name != "back" else "inverter_1/back_to_battery_capacity"
                           for name in ("shutdown", "to_grid", "back"))


class SrneControl(unittest.TestCase):
    """Starts on Solar/Battery/Utility, Solar only, off at 12%, to the grid at 30, back at 60."""

    def setUp(self):
        self.port = SrnePort({**SRNE, 0xE020: (60,)})

    def change(self, suffix, option):
        return ib.MAKES["srne"].change(self.port, suffix, option)

    def test_only_these_can_be_written(self):
        allowed = {}
        for register in [*range(0xE000, 0xE240), *range(0x0100, 0x0230), 0xDF01, 0xDF02, 1, 2]:
            for value in range(0x300):
                try:
                    ib.write_request(register, value, writable=ib.SRNE_WRITABLE)
                    allowed.setdefault(register, []).append(value)
                except ValueError:
                    pass
        off = list(range(5, 16))
        self.assertEqual(allowed, {
            0xE204: [0, 1, 2], 0xE20F: [0, 1, 2, 3], 0xE01F: list(range(10, 81)), 0xE020: list(range(20, 101)),
            0xE00F: off + [0x100 + n for n in off] + [0x200 + n for n in off]})

    def test_change(self):
        self.assertTrue(self.change(CHARGER, "Solar and utility simultaneously"))
        self.assertTrue(self.change(OUTPUT, "Utility first"))
        self.assertFalse(self.change(OUTPUT, "Utility first"))
        self.assertEqual(self.port.written, [(0xE20F, 2), (0xE204, 1)])

    def test_switching_off_keeps_the_other_half_of_its_register(self):
        self.assertTrue(self.change(SHUTDOWN, "10"))
        self.assertEqual(self.port.written, [(0xE00F, 100 << 8 | 10)])
        self.assertEqual(ib.read_srne_settings(self.port)[SHUTDOWN], 10)

    def test_impossible_values(self):
        for suffix, options in {SHUTDOWN: ("4", "16", "20", "", "-5", "1_0", " 10", "10.0", "\u0661\u0660"),
                                TO_GRID: ("9", "81", "100000"), BACK: ("19", "101"), OUTPUT: ("3", "Solar only")}.items():
            for option in options:
                with self.subTest(suffix, option=option), self.assertRaises(ib.ModbusError):
                    self.change(suffix, option)
        self.assertEqual(self.port.written, [])

    def test_they_stay_in_order(self):
        for suffix, option, other in ((TO_GRID, "16", "above shutdown_battery_capacity, 12%"), (TO_GRID, "56", "below back_to_battery_capacity, 60%"),
                                      (BACK, "34", "above to_grid_battery_capacity, 30%")):
            with self.subTest(option), self.assertRaisesRegex(ib.ModbusError, other):
                self.change(suffix, option)
        self.assertEqual(self.port.written, [])
        for suffix, option in ((TO_GRID, "17"), (TO_GRID, "55"), (BACK, "100")):
            self.assertTrue(self.change(suffix, option))

    def test_a_discarded_write_is_a_failure(self):
        self.port.discards = True
        with self.assertRaises(ib.ModbusError):
            self.change(OUTPUT, "Solar first")
        self.assertEqual(len(self.port.written), 3)

    def test_damaged_answers_are_not_taken_for_a_setting(self):
        """0 is an option: a damaged answer of zeros must neither be shown nor count as done."""
        true, count = self.port.exchange, [0]

        def sometimes_zero(message, length):
            count[0] += 1
            return answer(3, (0,)) if message[1] == 3 and count[0] % 3 == 1 else true(message, length)

        self.port.exchange = sometimes_zero
        for _ in range(5):
            self.assertEqual(ib.read_srne_settings(self.port)[OUTPUT], "Solar/Battery/Utility")
        self.assertTrue(self.change(OUTPUT, "Solar first"))
        self.assertEqual(self.port.regs[0xE204], 0)

    def run_it(self, *commands):
        broker = FakeBroker(send=commands)
        bridge = ib.MetricsBridge(
            lambda: self.port, lambda: ib.Mqtt("127.0.0.1", broker.port, "u", "p", "test", number=2, writable=ib.SRNE_WRITABLE),
            7.2, ib.Metrics("test", 2), control=True, make=ib.MAKES["srne"])
        with contextlib.redirect_stdout(io.StringIO()):
            bridge.step(0)
            time.sleep(0.2)
            bridge.step(1)
        time.sleep(0.2)
        bridge.mqtt.collect()
        bridge.mqtt.close()
        broker.join(5)
        return broker

    def test_over_mqtt(self):
        broker = self.run_it((0x30, "test/inverter_2/to_grid_battery_capacity/set", "40"))
        self.assertEqual(self.port.written, [(0xE01F, 40)])
        self.assertIn(("test/inverter_2/to_grid_battery_capacity/state", "40"), broker.published)
        self.assertEqual(broker.asked, [])
        config = json.loads(dict(broker.published)["homeassistant/number/test_inverter_2_to_grid_battery_capacity/config"])
        self.assertEqual((config["min"], config["max"], config["command_topic"]),
                         (10, 80, "test/inverter_2/to_grid_battery_capacity/set"))

    def test_a_refusal_is_explained(self):
        broker = self.run_it((0x30, "test/inverter_2/to_grid_battery_capacity/set", "13"))
        self.assertEqual(self.port.written, [])
        [(topic, body)] = broker.asked
        self.assertEqual(topic, "test/inverter_2/setting_failed")
        self.assertEqual(json.loads(body), {"setting": "to_grid_battery_capacity",
                                            "reason": "13% must be at least 5 above shutdown_battery_capacity, 12%"})


class Decoding(unittest.TestCase):
    def test_readings(self):
        got = ib.decode_readings(INPUT)
        for topic, value in {
            "battery_1/state_of_charge": 19, "battery_1/voltage": 26.1, "battery_1/power": 301,
            "battery_1/current": 11.5, "inverter_1/grid_voltage": 238.8, "inverter_1/grid_frequency": 49.94,
            "inverter_1/load_power": 452, "inverter_1/load_apparent_power": 499, "inverter_1/load_percentage": 17,
            "inverter_1/battery_power_from_ac": 301, "inverter_1/grid_power": 799, "inverter_1/temperature": 38.8,
            "inverter_1/device_mode": "Grid", "inverter_1/pv_power": 0, "total/bus_voltage": 411.6,
        }.items():
            self.assertEqual(got[topic], value, topic)

    def test_discharge_is_negative(self):
        values = list(INPUT)
        values[77:79] = 0, 18910
        self.assertEqual(ib.decode_readings(values)["total/battery_power"], -1891)

    def test_solar_current_comes_from_power(self):
        values = list(INPUT)
        values[1], values[3:5] = 790, (0, 4970)
        self.assertEqual(ib.decode_readings(values)["inverter_1/pv_current_1"], 6.3)

    def test_impossible_charge_is_rejected(self):
        values = list(INPUT)
        values[18] = 300
        with self.assertRaises(ib.ModbusError):
            ib.decode_readings(values)

    def test_settings(self):
        self.assertEqual(ib.decode_settings(HOLDING), {
            "inverter_1/output_source_priority": "Utility first",
            "inverter_1/charger_source_priority": "Solar and utility simultaneously",
            "inverter_1/battery_type": "Lithium BMS",
            "inverter_1/serial_number": "AXEFDCG00S",
            "inverter_1/max_charge_current": 80,
            "inverter_1/battery_absorption_charge_voltage": 28.4,
            "inverter_1/battery_float_charge_voltage": 28.4,
            "inverter_1/to_grid_battery_capacity": 20,
            "inverter_1/max_grid_charge_current": 20,
            "inverter_1/shutdown_battery_capacity": 15,
            "inverter_1/back_to_battery_capacity": 30,
        })

    def test_unknown_setting_is_left_out(self):
        values = list(HOLDING)
        values[2] = 9
        self.assertNotIn("inverter_1/charger_source_priority", ib.decode_settings(values))

    def test_power_guard_can_read_what_it_needs(self):
        got = ib.decode_readings(INPUT)
        for topic in ("battery_1/state_of_charge", "inverter_1/grid_voltage"):
            self.assertRegex(str(got[topic]), r"^[0-9]+(\.[0-9]+)?$")


class FakeBroker(threading.Thread):
    """Accepts one client, answers it, and records what it published.

    `send` holds (packet type, topic, value) to deliver once it has subscribed.
    """

    def __init__(self, accept=0, send=()):
        super().__init__(daemon=True)
        self.accept, self.to_send, self.subscribed = accept, send, None
        self.asked, self.reply = [], None  # commands received; whether to report them as done
        self.server = socket.create_server(("127.0.0.1", 0))
        self.port = self.server.getsockname()[1]
        self.published, self.connect = [], None
        self.start()

    def run(self):
        sock = self.server.accept()[0]
        parser = object.__new__(ib.Mqtt)
        parser.sock, parser.buffer = sock, b""
        try:
            while (packet := parser.receive(5))[0] is not None:
                kind, body = packet
                if kind == 0x10:
                    self.connect = body
                    parser.send(0x20, bytes([0, self.accept]))
                elif kind == 0x31:
                    size = struct.unpack(">H", body[:2])[0]
                    self.published.append((body[2:2 + size].decode(), body[2 + size:].decode()))
                elif kind == 0x30:
                    size = struct.unpack(">H", body[:2])[0]
                    topic, value = body[2:2 + size].decode(), body[2 + size:]
                    self.asked.append((topic, value.decode()))
                    if self.reply:
                        parser.send(0x31, parser.text(topic.replace("/set", "/state")) + value)
                elif kind == 0x82:
                    self.subscribed = body
                    parser.send(0x90, body[:2] + b"\0\0")
                    for header, topic, value in self.to_send:
                        parser.send(header, parser.text(topic) + value.encode())
                elif kind == 0xC0:
                    parser.send(0xD0)
                elif kind == 0xE0:
                    break
        except OSError:
            pass
        sock.close()
        self.server.close()


class Publishing(unittest.TestCase):
    def client(self, broker):
        return ib.Mqtt("127.0.0.1", broker.port, "user", "secret", "test")

    def test_bridge_publishes_and_says_goodbye(self):
        broker = FakeBroker()
        bridge = ib.Bridge(None, lambda: self.client(broker), 5.1)
        self.assertTrue(bridge.publish(ib.decode_readings(INPUT)))
        bridge.mqtt.close()
        broker.join(5)
        self.assertEqual(broker.published[0], ("test/status", "online"))
        self.assertIn(("test/battery_1/state_of_charge/state", "19"), broker.published)
        self.assertEqual(broker.published[-1], ("test/status", "offline"))
        self.assertIn(b"test/status\0\x07offline", broker.connect)  # the will

    def test_refused_login(self):
        with self.assertRaises(ConnectionError):
            self.client(FakeBroker(accept=5))

    def test_lost_broker_is_reported_and_forgotten(self):
        broker = FakeBroker()
        bridge = ib.Bridge(None, lambda: self.client(broker), 5.1)
        self.assertTrue(bridge.publish({}))
        bridge.mqtt.send(0xE0)
        broker.join(5)
        results = [bridge.publish({"a": 1}) for _ in range(3)]
        self.assertIn(False, results)

    def run_until_it_gives_up(self, registers, connect):
        class Port:
            def exchange(self, message, length):
                function, start, count = struct.unpack(">xBHH", message[:6])
                return answer(function, registers[function][start:start + count]) if registers else b""

        class Impatient(ib.Bridge):
            INTERVAL, GIVE_UP = 0.02, 0.2

        return Impatient(Port(), connect, 5.1).run()

    def test_gives_up_when_the_inverter_is_silent(self):
        self.assertEqual(self.run_until_it_gives_up(None, None), 1)

    def test_gives_up_when_the_broker_refuses(self):
        def refuse():
            raise ConnectionError("broker refused the login")

        self.assertEqual(self.run_until_it_gives_up({4: INPUT, 3: HOLDING}, refuse), 1)

    def test_long_packets(self):
        broker = FakeBroker()
        client = self.client(broker)
        client.publish("long", "x" * 20000)
        client.close()
        broker.join(5)
        self.assertEqual(len(broker.published[0][1]), 20000)


class FakePort:
    def __init__(self):
        self.closed, self.broken = False, None
        self.holding, self.written = list(HOLDING), []
        self.discards, self.mute = False, False

    def exchange(self, message, length):
        if self.broken:
            raise self.broken
        function, start, count = struct.unpack(">xBHH", message[:6])
        if function == 6:
            self.written.append((start, count))
            if not self.discards:
                self.holding[start] = count
            return b"" if self.mute else message
        return answer(function, {4: INPUT, 3: self.holding}[function][start:start + count])

    def close(self):
        self.closed = True


OUTPUT, CHARGER = "inverter_1/output_source_priority", "inverter_1/charger_source_priority"


class Control(unittest.TestCase):
    """HOLDING starts on Utility first (2), Solar and utility simultaneously (1), a lithium battery,
    off at 15%, to the grid at 20, back at 30."""

    def test_only_these_can_be_written(self):
        allowed = {}
        for register in range(256):
            for value in range(0x480):
                try:
                    ib.write_request(register, value)
                    allowed.setdefault(register, []).append(value)
                except ValueError:
                    pass
        self.assertEqual(allowed, {1: [0, 1, 2], 2: [0, 1, 2], 82: list(range(50, 151, 10)),
                                   37: list(range(100, 801, 10)), 95: list(range(200, 1001, 10))})

    def test_the_charges(self):
        port = FakePort()
        for suffix, option in ((SHUTDOWN, "10"), (BACK, "45"), (TO_GRID, "40")):
            self.assertTrue(ib.change_setting(port, suffix, option))
        self.assertFalse(ib.change_setting(port, TO_GRID, "40"))
        self.assertEqual(port.written, [(82, 100), (95, 450), (37, 400)])
        settings = ib.read_settings(port)
        self.assertEqual([settings[suffix] for suffix in (SHUTDOWN, TO_GRID, BACK)], [10, 40, 45])

    def test_impossible_charges(self):
        port = FakePort()
        for suffix, options in {SHUTDOWN: ("4", "16", "150", "", "-5", "10.0"), TO_GRID: ("9", "81"), BACK: ("19", "101")}.items():
            for option in options:
                with self.subTest(suffix, option=option), self.assertRaises(ib.ModbusError):
                    ib.change_setting(port, suffix, option)
        self.assertEqual(port.written, [])

    def test_the_charges_stay_in_order(self):
        port = FakePort()
        for suffix, option, other in ((TO_GRID, "19", "above shutdown_battery_capacity, 15%"), (TO_GRID, "26", "below back_to_battery_capacity, 30%"),
                                      (BACK, "24", "above to_grid_battery_capacity, 20%")):
            with self.subTest(option), self.assertRaisesRegex(ib.ModbusError, other):
                ib.change_setting(port, suffix, option)
        self.assertEqual(port.written, [])

    def test_charges_are_volts_without_a_lithium_battery(self):
        for battery in (0, 1, 2, 4):
            port = FakePort()
            port.holding[39] = battery
            with self.subTest(battery), self.assertRaisesRegex(ib.ModbusError, "lithium"):
                ib.change_setting(port, SHUTDOWN, "10")
            self.assertEqual(port.written, [])
            self.assertTrue(ib.change_setting(port, OUTPUT, "Solar first"))  # the priorities do not depend on it

    def test_known_write(self):
        self.assertEqual(ib.write_request(1, 2).hex(), "01060001000259cb")

    def test_change(self):
        port = FakePort()
        self.assertTrue(ib.change_setting(port, OUTPUT, "Solar/Battery/Utility"))
        self.assertEqual(port.written, [(1, 0)])

    def test_no_write_when_already_set(self):
        port = FakePort()
        self.assertFalse(ib.change_setting(port, OUTPUT, "Utility first"))
        self.assertEqual(port.written, [])

    def test_a_lost_acknowledgement_is_not_a_failure(self):
        port = FakePort()
        port.mute = True
        self.assertTrue(ib.change_setting(port, CHARGER, "Solar only"))
        self.assertEqual(port.written, [(2, 2)])

    def test_a_discarded_write_is_a_failure(self):
        port = FakePort()
        port.discards = True
        with self.assertRaises(ib.ModbusError):
            ib.change_setting(port, OUTPUT, "Solar first")
        self.assertEqual(len(port.written), 3)

    def test_unknown_options_are_not_written(self):
        port = FakePort()
        for option in ("Solar/Utility/Battery", "0", ""):
            with self.assertRaises(ib.ModbusError):
                ib.change_setting(port, OUTPUT, option)
        self.assertEqual(port.written, [])

    def ask(self, *commands, control=True, discards=False):
        """Run the bridge against a broker that sends `commands`, until it obeyed them."""
        broker = FakeBroker(send=commands)
        port = FakePort()
        port.discards = discards
        bridge = ib.MetricsBridge(lambda: port, lambda: ib.Mqtt("127.0.0.1", broker.port, "u", "p", "test"),
                                  5.1, ib.Metrics(), control)
        self.assertEqual(bridge.step(1), 2)  # 1, 2, 3: rounds that do not read the settings by themselves
        time.sleep(0.2)
        bridge.step(2)
        bridge.step(3)
        bridge.mqtt.close()
        broker.join(5)
        return broker, port

    def test_home_assistant_changes_the_mode(self):
        broker, port = self.ask((0x30, f"test/{OUTPUT}/set", "Solar/Battery/Utility"))
        self.assertEqual(port.written, [(1, 0)])
        self.assertIn((f"test/{OUTPUT}/state", "Solar/Battery/Utility"), broker.published)

    def test_a_charge_over_mqtt(self):
        broker, port = self.ask((0x30, f"test/{TO_GRID}/set", "25"))
        self.assertEqual(port.written, [(37, 250)])
        self.assertIn((f"test/{TO_GRID}/state", "25"), broker.published)
        config = json.loads(dict(broker.published)["homeassistant/number/test_inverter_1_to_grid_battery_capacity/config"])
        self.assertEqual((config["unique_id"], config["min"], config["max"], config["command_topic"]),
                         ("test_inverter_1_to_grid_battery_capacity", 10, 80, f"test/{TO_GRID}/set"))

    def test_a_refusal_shows_the_real_mode(self):
        broker, _ = self.ask((0x30, f"test/{OUTPUT}/set", "Solar first"), discards=True)
        self.assertIn((f"test/{OUTPUT}/state", "Utility first"), broker.published)

    def test_only_the_last_command_counts(self):
        _, port = self.ask((0x30, f"test/{OUTPUT}/set", "Solar first"),
                           (0x30, f"test/{OUTPUT}/set", "Solar/Battery/Utility"))
        self.assertEqual(port.written, [(1, 0)])

    def test_old_and_foreign_commands_are_ignored(self):
        _, port = self.ask((0x31, f"test/{OUTPUT}/set", "Solar first"),
                           (0x30, "test/inverter_1/battery_type/set", "AGM"),
                           (0x30, "other/x", "Solar first"))
        self.assertEqual(port.written, [])

    def test_read_only_without_the_flag(self):
        broker, port = self.ask((0x30, f"test/{OUTPUT}/set", "Solar first"), control=False)
        self.assertIsNone(broker.subscribed)
        self.assertFalse([topic for topic, _ in broker.published if topic.startswith("homeassistant/select/")])
        self.assertEqual(port.written, [])

    def test_announced_like_solar_assistant(self):
        broker, _ = self.ask()
        config = json.loads(dict(broker.published)["homeassistant/select/test_inverter_1_output_source_priority/config"])
        self.assertEqual(config["unique_id"], "test_inverter_1_output_source_priority")
        self.assertEqual(config["command_topic"], f"test/{OUTPUT}/set")
        self.assertEqual(config["options"], ["Solar/Battery/Utility", "Solar first", "Utility first"])

    def test_energy_is_summed_and_announced_under_solar_assistants_id(self):
        energy = ib.Energy()
        watts = {"inverter_1/pv_power": 1000, "inverter_1/load_power": 500,
                 "inverter_1/grid_power": 0, "battery_1/power": -200}
        energy.add(watts, now=0)
        for second in range(30, 3601, 30):
            totals = energy.add(watts, now=second)
        self.assertEqual(totals["total/pv_energy"], 1.0)
        self.assertEqual(totals["total/battery_energy_out"], 0.2)
        self.assertEqual(totals["total/battery_energy_in"], 0.0)
        # An hour of silence is not counted as an hour at the next reading's power.
        self.assertEqual(energy.add(watts, now=7200)["total/pv_energy"], 1.0)

        broker, _ = self.ask(control=False)
        config = json.loads(dict(broker.published)["homeassistant/sensor/test_total_pv_energy/config"])
        self.assertEqual(config["unique_id"], "test_total_pv_energy")
        self.assertEqual(config["name"], "PV energy")
        self.assertEqual((config["unit_of_measurement"], config["state_class"]), ("kWh", "total_increasing"))
        self.assertIn("test/total/pv_energy/state", dict(broker.published))


class SecondInverter(unittest.TestCase):
    """Another in the same house. Above all it must not touch what the first one says."""

    def run_it(self, *commands, capacity=5.1):
        broker, port, metrics = FakeBroker(send=commands), FakePort(), ib.Metrics("test", 2)
        bridge = ib.MetricsBridge(lambda: port, lambda: ib.Mqtt("127.0.0.1", broker.port, "u", "p", "test", number=2),
                                  capacity, metrics, control=True)
        self.assertEqual(bridge.step(0), 1)
        time.sleep(0.2)
        bridge.step(1)
        time.sleep(0.2)
        bridge.mqtt.collect()  # closing with an answer unread can lose the goodbye
        bridge.mqtt.close()
        broker.join(5)
        return broker, port, metrics.render()

    def test_everything_it_publishes_is_its_own(self):
        broker, _, metrics = self.run_it()
        topics = {topic for topic, _ in broker.published if topic.startswith("test/")}
        self.assertEqual({topic.split("/")[1] for topic in topics}, {"inverter_2", "battery_2", "total_2"})
        self.assertIn("test/battery_2/state_of_charge/state", topics)
        self.assertIn("test/total_2/load_energy/state", topics)
        self.assertEqual(broker.published[-1], ("test/inverter_2/status", "offline"))
        self.assertIn(b"test/inverter_2/status\0\x07offline", broker.connect)
        self.assertIn('inverter_grid_voltage{topic="test_inverter_2"} 238.8', metrics)
        self.assertNotIn("inverter_1", metrics)

    def test_a_device_of_its_own_in_home_assistant(self):
        broker, _, _ = self.run_it()
        configs = [json.loads(value) for topic, value in broker.published if topic.startswith("homeassistant/")]
        self.assertTrue(configs)
        for config in configs:
            self.assertRegex(config["unique_id"], r"^test_(inverter|battery|total)_2_")
            self.assertEqual(config["device"]["identifiers"], ["test_2"])
            self.assertEqual(config["availability_topic"], "test/inverter_2/status")

    def test_only_its_own_commands(self):
        _, port, _ = self.run_it((0x30, f"test/{OUTPUT}/set", "Solar first"))
        self.assertEqual(port.written, [])
        _, port, _ = self.run_it((0x30, "test/inverter_2/output_source_priority/set", "Solar first"))
        self.assertEqual(port.written, [(1, 1)])

    def test_shared_batteries_are_not_counted_twice(self):
        capacity = "test/battery_2/capacity/state"
        self.assertEqual(dict(self.run_it()[0].published)[capacity], "5.1")
        self.assertNotIn(capacity, dict(self.run_it(capacity=0)[0].published))


class Ask(unittest.TestCase):
    def ask(self, option, status="online", reply=True):
        broker = FakeBroker(send=((0x31, "test/status", status), (0x31, f"test/{OUTPUT}/state", "Solar first")))
        broker.reply = reply
        mqtt = ib.Mqtt("127.0.0.1", broker.port, "u", "p", "test", will=False)
        code = ib.ask(mqtt, OUTPUT, option, timeout=0.5)
        mqtt.close()
        broker.join(5)
        self.assertEqual(broker.published, [])  # above all, never "offline"
        self.assertNotIn(b"offline", broker.connect)
        return code, broker.asked

    def test_waits_for_the_change(self):
        self.assertEqual(self.ask("Utility first"), (0, [(f"test/{OUTPUT}/set", "Utility first")]))

    def test_ignored_command_is_a_failure(self):
        self.assertEqual(self.ask("Utility first", reply=False)[0], 1)

    def test_nothing_sent_when_pointless(self):
        self.assertEqual(self.ask("Solar first"), (0, []))
        self.assertEqual(self.ask("Utility first", status="offline"), (1, []))
        self.assertEqual(self.ask("Solar/Utility/Battery"), (2, []))


class Prometheus(unittest.TestCase):
    def test_readings_settings_and_counters(self):
        metrics = ib.Metrics()
        metrics.update({**ib.decode_readings(INPUT), **ib.decode_settings(HOLDING)}, ib.decode_counters(INPUT))
        lines = metrics.render().splitlines()
        for line in (
            "inverter_up 1",
            'inverter_message_total{topic="solar_assistant_inverter_1"} 1',
            'inverter_grid_voltage{topic="solar_assistant_inverter_1"} 238.8',
            'inverter_state_of_charge{topic="solar_assistant_battery_1"} 19',
            'inverter_output_source_priority_info{topic="solar_assistant_inverter_1",value="Utility first"} 1',
            "# TYPE inverter_pv_energy_kwh_total counter",
            "inverter_pv_energy_kwh_total 1636.4",
            "inverter_battery_charge_from_ac_energy_kwh_total 218.9",
            "inverter_battery_discharge_energy_kwh_total 1545.6",
            "inverter_ac_discharge_energy_kwh_total 697.6",
        ):
            self.assertIn(line, lines)
        self.assertNotIn("serial", metrics.render())
        types = [line for line in lines if line.startswith("#")]
        self.assertEqual(len(types), len(set(types)))  # Prometheus rejects a repeated TYPE

    def test_old_readings_are_withheld(self):
        metrics = ib.Metrics()
        self.assertEqual(metrics.render(), "# TYPE inverter_up gauge\ninverter_up 0\n")
        metrics.update(ib.decode_readings(INPUT), {})
        metrics.read_at -= metrics.STALE
        self.assertEqual(metrics.render(), "# TYPE inverter_up gauge\ninverter_up 0\n")

    def test_http(self):
        server = ib.Metrics().serve(0, "127.0.0.1")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_address[1]}"
        with urllib.request.urlopen(f"{url}/metrics", timeout=5) as reply:
            self.assertIn(b"inverter_up 0", reply.read())
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(f"{url}/", timeout=5)
        caught.exception.close()


class Container(unittest.TestCase):
    def test_broker_down_does_not_stop_the_metrics(self):
        def refuse():
            raise ConnectionError("broker refused the login")

        bridge = ib.MetricsBridge(FakePort, refuse, 5.1, ib.Metrics())
        self.assertEqual(bridge.step(0), 0)
        self.assertIn("inverter_up 1", bridge.metrics.render())

    def test_settings_that_cannot_be_read_do_not_hold_up_the_readings(self):
        class NoThird(FakePort):
            def exchange(self, message, length):
                return b"" if message[1:4] == bytes([3, 0, 90]) else super().exchange(message, length)

        broker = FakeBroker()
        bridge = ib.MetricsBridge(NoThird, lambda: ib.Mqtt("127.0.0.1", broker.port, "user", "secret", "test"), 5.1, ib.Metrics())
        self.assertEqual(bridge.step(0), 1)
        self.assertIn("inverter_up 1", bridge.metrics.render())
        bridge.mqtt.sock.shutdown(socket.SHUT_WR)
        broker.join(5)
        self.assertIn(("test/battery_1/state_of_charge/state", "19"), broker.published)

    def test_readings_are_as_old_as_they_are_not_as_the_settings(self):
        """An SRNE that goes silent after its readings."""
        metrics, seen = ib.Metrics(), []

        class Dead(SrnePort):
            def exchange(self, message, length):
                start = struct.unpack(">H", message[2:4])[0]
                if start >= 0xE000:
                    seen.append((start, metrics.read_at, metrics.messages))
                    return b""
                return super().exchange(message, length)

        bridge = ib.MetricsBridge(Dead, None, 7.2, metrics, make=ib.MAKES["srne"])
        self.assertEqual(bridge.step(0), 1)
        self.assertEqual(len(seen), 6)  # one register, and not five of them twelve times
        self.assertEqual({(at, messages) for _, at, messages in seen}, {(metrics.read_at, 1)})
        self.assertEqual(metrics.messages, 1)

    def test_settings_are_read_again_at_once_after_a_command(self):
        bridge = ib.MetricsBridge(FakePort, None, 5.1, ib.Metrics())
        bridge.obey = lambda: True
        bridge.make = ib.Make(ib.GROWATT.maker, ib.GROWATT.read, lambda port: ib.read(SrnePort({}), 3, 0, 1), None, {})
        self.assertEqual(bridge.step(1), 0)
        bridge.obey = lambda: False
        self.assertEqual(bridge.step(0), 1)

    def test_works_without_mqtt(self):
        bridge = ib.MetricsBridge(FakePort, None, 5.1, ib.Metrics())
        self.assertEqual(bridge.step(0), 1)

    def test_waits_for_the_cable_and_survives_losing_it(self):
        ports = [FileNotFoundError("no cable"), FakePort(), FakePort()]

        def open_port():
            port = ports.pop(0)
            if isinstance(port, Exception):
                raise port
            return port

        bridge = ib.MetricsBridge(open_port, None, 5.1, ib.Metrics())
        self.assertEqual(bridge.step(0), 0)
        self.assertIn("inverter_up 0", bridge.metrics.render())
        self.assertEqual(bridge.step(0), 1)
        first = bridge.port
        first.broken = OSError(5, "Input/output error")
        self.assertEqual(bridge.step(1), 0)
        self.assertTrue(first.closed)
        self.assertEqual(bridge.step(0), 1)


    @unittest.skipUnless(hasattr(os, "openpty"), "needs a pty")
    def test_unplugging_a_real_port_is_an_oserror(self):
        ours, theirs = os.openpty()
        port = ib.Port(os.ttyname(theirs))
        os.close(theirs)
        os.close(ours)
        with self.assertRaises(OSError):
            port.exchange(ib.request(4, 0, 1), 7)
        port.close()


if __name__ == "__main__":
    unittest.main()
