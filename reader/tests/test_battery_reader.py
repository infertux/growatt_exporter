"""reader/battery_reader.py against answers from the real batteries."""

import os
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import battery_reader as br  # noqa: E402

# 2026-12-28 22:43, both discharging.
ANSWER = {
    1: b"~2500460040664201080CE40CE30CE30CE30CE30CE30CE30CE50800CF00D000D300D100E900CC00D100D0"
       b"FD7A0A521D7504298E008727100047E76C\r",
    2: b"~2500460040664202080CE40CE40CE30CE40CE30CE20CE30CE50800D100D400D100D100EE00CC00B900D2"
       b"FD5C0A521D53042984008727100047E77D\r",
}


# The 280 Ah SR-EOS08B-24 on the Pi, 2026-12-30 06:30 UTC, at rest.
MODBUS = bytes.fromhex(
    "01034a00000a4d0030006435c96f546d6000000000000000000c000000000200020cdd0cdd0cdc0cdc0cdd0cdd0cdd0cde"
    "0000000000000000000000000000000000f000f500f300f000fc010f4d06")


def registers(changes):
    """The Modbus answer with some registers changed and the checksum made right again."""
    frame = bytearray(MODBUS[:-2])
    for register, value in changes.items():
        frame[3 + 2 * register:5 + 2 * register] = (value & 0xFFFF).to_bytes(2, "big")
    return bytes(frame) + br.crc16(frame)


def reframe(frame, old, new):
    """The answer with one part changed and the checksum made right again."""
    body = frame[1:-5].decode().replace(old, new, 1)
    return f"~{body}{br.checksum(body):04X}\r".encode()


class FakePort:
    def __init__(self, answers):
        self.answers, self.asked, self.closed = answers, [], False

    def exchange(self, message, complete=br.pace_complete):
        self.asked.append(message)
        answer = self.answers[int(message[13:15], 16) if complete is br.pace_complete else message[0]]
        if isinstance(answer, Exception):
            raise answer
        return answer

    def close(self):
        self.closed = True


class Protocol(unittest.TestCase):
    def test_known_request(self):
        self.assertEqual(br.request(1), b"~25004642E00201FD31\r")

    def test_only_ever_asks_for_readings(self):
        for pack in range(1, 17):
            self.assertEqual(br.request(pack)[5:9], b"4642")

    def test_readings(self):
        self.assertEqual(br.parse_response(ANSWER[1], 1), {
            "voltage": 26.42, "current": -6.46, "power": -170.7, "state_of_charge": 71,
            "remaining_ah": 75.41, "full_ah": 106.38, "design_ah": 100.0, "cycles": 135,
            "cell_voltage": [3.3, 3.299, 3.299, 3.299, 3.299, 3.299, 3.299, 3.301],
            "temperature": [20.7, 20.8, 21.1, 20.9, 23.3, 20.4, 20.9, 20.8],
        })

    def test_charging_and_frost(self):
        got = br.parse_response(reframe(reframe(ANSWER[1], "FD7A", "0286"), "00CF", "FFF6"), 1)
        self.assertEqual((got["current"], got["temperature"][0]), (6.46, -1.0))

    def test_bad_answers(self):
        good = ANSWER[1]
        for bad in (b"", b"\r", good[:-1], good[:40] + b"\r", good.replace(b"0CE4", b"0CE5"), b"\xff" * 30 + b"\r",
                    b"~" + b"zz" * 20 + b"\r", ANSWER[2], reframe(good, "46004066", "46A04066"),
                    reframe(good, "4066", "4065"), reframe(good, "0047", "0147"),
                    reframe(good, "420108", "4201FF")):
            with self.subTest(bad), self.assertRaises(br.BatteryError):
                br.parse_response(bad, 1)

    def test_retries_then_gives_up(self):
        port = FakePort({1: b""})
        with self.assertRaises(br.BatteryError):
            br.read(port, 1)
        self.assertEqual(len(port.asked), 3)


class Modbus(unittest.TestCase):
    def test_only_ever_reads_registers(self):
        self.assertEqual(br.modbus_request(1), bytes.fromhex("010300000025") + br.crc16(bytes.fromhex("010300000025")))
        self.assertEqual({br.modbus_request(address)[1] for address in range(1, 17)}, {3})

    def test_readings(self):
        self.assertEqual(br.parse_modbus(MODBUS, 1), {
            "voltage": 26.37, "current": 0.0, "power": 0.0, "state_of_charge": 48,
            "remaining_ah": 137.69, "full_ah": 285.0, "design_ah": 280.0, "cycles": 0,
            "cell_voltage": [3.293, 3.293, 3.292, 3.292, 3.293, 3.293, 3.293, 3.294],
            "temperature": [24.0, 24.5, 24.3, 24.0, 25.2, 27.1],
        })

    def test_below_zero(self):
        got = br.parse_modbus(registers({0: -1050, 31: -15}), 1)
        self.assertEqual((got["current"], got["power"], got["temperature"][0]), (-10.5, -276.9, -1.5))

    def test_bad_answers(self):
        refusal = bytes([1, 0x83, 2])
        for bad in (b"", MODBUS[:4], MODBUS[:-1], MODBUS[:20] + b"\xff" + MODBUS[21:], refusal + br.crc16(refusal),
                    b"\x02" + MODBUS[1:-2] + br.crc16(b"\x02" + MODBUS[1:-2]), registers({2: 101}),
                    registers(dict.fromkeys(range(15, 31), 0)), ANSWER[1]):
            with self.subTest(bad), self.assertRaises(br.BatteryError):
                br.parse_modbus(bad, 1)

    def test_a_carriage_return_does_not_end_it(self):
        frame = registers({7: 0x0D0D})
        self.assertFalse(any(br.modbus_complete(frame[:n]) for n in range(len(frame))))
        self.assertTrue(br.modbus_complete(frame))
        self.assertTrue(br.modbus_complete(bytes([1, 0x83, 2, 0, 0])))

    def test_numbered_after_the_other_readers_batteries(self):
        cables, inverters = br.number_packs([("/dev/ttyUSB0", "1", "2")], 3)
        self.assertEqual((cables, inverters), ([("/dev/ttyUSB0", {3: 1})], {3: 2}))
        metrics, port = br.Metrics(inverters), FakePort({1: MODBUS})
        br.Reader(lambda: port, cables[0][1], metrics, protocol="modbus").step()
        self.assertEqual(port.asked, [br.modbus_request(1)])
        self.assertIn('battery_pack_state_of_charge{pack="3"} 48\n', metrics.render())


class Prometheus(unittest.TestCase):
    def setUp(self):
        self.metrics = br.Metrics({1: 1, 2: 1})

    def test_waiting(self):
        self.assertEqual(self.metrics.render(), "# TYPE battery_pack_up gauge\n"
                         'battery_pack_up{pack="1"} 0\nbattery_pack_up{pack="2"} 0\n'
                         "# TYPE battery_pack_info gauge\n"
                         'battery_pack_info{pack="1",inverter="1"} 1\nbattery_pack_info{pack="2",inverter="1"} 1\n')

    def test_each_battery_on_its_own(self):
        for pack in (1, 2):
            self.metrics.update(pack, br.parse_response(ANSWER[pack], pack))
        lines = self.metrics.render().splitlines()
        for line in ('battery_pack_current{pack="1"} -6.46', 'battery_pack_current{pack="2"} -6.76',
                     'battery_pack_cell_voltage{pack="1",cell="8"} 3.301',
                     'battery_pack_temperature{pack="2",sensor="5"} 23.8'):
            self.assertIn(line, lines)
        self.assertEqual(sum(line.startswith("# TYPE") for line in lines), 12)
        self.assertEqual(len(lines), len(set(lines)))

    def test_old_readings_are_withheld(self):
        for pack in (1, 2):
            self.metrics.update(pack, br.parse_response(ANSWER[pack], pack))
        self.metrics.readings[2] = time.monotonic() - br.Metrics.STALE - 1, self.metrics.readings[2][1]
        text = self.metrics.render()
        self.assertIn('battery_pack_up{pack="1"} 1', text)
        self.assertIn('battery_pack_up{pack="2"} 0', text)
        self.assertNotIn('battery_pack_current{pack="2"}', text)

    def test_http(self):
        server = self.metrics.serve(0, "127.0.0.1")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_address[1]}"
        with urllib.request.urlopen(url + "/metrics", timeout=5) as got:
            self.assertIn(b"battery_pack_up", got.read())
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(url + "/", timeout=5)
        caught.exception.close()


class Reading(unittest.TestCase):
    def test_one_silent_battery_does_not_hide_the_other(self):
        metrics = br.Metrics({1: 1, 2: 1})
        br.Reader(lambda: FakePort({1: b"", 2: ANSWER[2]}), {1: 1, 2: 2}, metrics).step()
        self.assertIn('battery_pack_up{pack="1"} 0\nbattery_pack_up{pack="2"} 1', metrics.render())

    def test_packs_are_numbered_through_the_cables(self):
        cables, inverters = br.number_packs([("/dev/battery", "2", "1"), ("/dev/battery-2", "1", "2")])
        self.assertEqual(cables, [("/dev/battery", {1: 1, 2: 2}), ("/dev/battery-2", {3: 1})])
        self.assertEqual(inverters, {1: 1, 2: 1, 3: 2})

        metrics = br.Metrics(inverters)
        port = FakePort(ANSWER)
        br.Reader(lambda: port, cables[1][1], metrics).step()
        self.assertEqual(port.asked, [br.request(1)])  # it is the first on its own cable
        lines = metrics.render().splitlines()
        for line in ('battery_pack_up{pack="1"} 0', 'battery_pack_up{pack="3"} 1',
                     'battery_pack_state_of_charge{pack="3"} 71', 'battery_pack_info{pack="3",inverter="2"} 1'):
            self.assertIn(line, lines)

    def test_waits_for_the_cable_and_survives_losing_it(self):
        lost = FakePort({1: OSError("gone")})
        ports = [OSError("no cable"), lost, FakePort(ANSWER)]

        def open_port():
            port = ports.pop(0)
            if isinstance(port, Exception):
                raise port
            return port

        metrics = br.Metrics({1: 1, 2: 1})
        reader = br.Reader(open_port, {1: 1, 2: 2}, metrics)
        reader.step()
        reader.step()
        self.assertTrue(lost.closed)
        self.assertIn('up{pack="1"} 0', metrics.render())
        reader.step()
        self.assertIn('up{pack="1"} 1', metrics.render())

    @unittest.skipUnless(hasattr(os, "openpty"), "needs a pseudo-terminal")
    def test_real_port(self):
        battery, line = os.openpty()
        port = br.Port(os.ttyname(line))
        os.close(line)

        def answer():
            asked = b""
            while not asked.endswith(b"\r"):
                asked += os.read(battery, 64)
            os.write(battery, ANSWER[1][:50])  # it arrives in pieces
            time.sleep(0.05)
            os.write(battery, ANSWER[1][50:])

        thread = threading.Thread(target=answer)
        thread.start()
        self.assertEqual(br.read(port, 1)["state_of_charge"], 71)
        thread.join()
        os.close(battery)  # pulls the cable
        with self.assertRaises(OSError):
            port.exchange(br.request(1))
        port.close()


if __name__ == "__main__":
    unittest.main()
