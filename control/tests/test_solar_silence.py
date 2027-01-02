"""silence.py, by itself and with a broker."""

import json
import re
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import automations as au  # noqa: E402
import silence as si  # noqa: E402
import solar_settings as ss  # noqa: E402
import test_solar_automations as base  # noqa: E402
import test_solar_settings as service  # noqa: E402


class Silence(base.Case):
    def setUp(self):
        super().setUp()
        self.now, self.connected, self.told, self.error = 1000, True, [], None
        self.again()

    def again(self):
        self.readings = au.Readings()
        self.silence = si.Silence(self.path, self.readings, lambda: self.connected, self.tell)

    def tell(self, title, message, urgent):
        if self.error:
            raise self.error
        self.told.append((title, urgent))

    def pass_(self, seconds, *reporting):
        """So long, with a reading of these inverters every five seconds."""
        for _ in range(0, seconds, 5):
            self.now += 5
            for inverter in reporting:
                self.readings.hear(f"solar_assistant/inverter_{inverter}/load_power/state", "400", 1_800_000_000 + self.now)
            self.silence.tick(self.now)

    def test_one_alert_for_a_silence_and_one_when_it_is_over(self):
        self.pass_(600, 1, 2)
        self.pass_(290, 1)
        self.assertEqual(self.told, [])
        self.pass_(10, 1)
        self.assertEqual(self.told, [("Inverter 2 stopped reporting", True)])
        self.pass_(86400, 1)
        self.assertEqual(len(self.told), 1)
        self.pass_(600, 1, 2)
        self.assertEqual(self.told[1:], [("Inverter 2 is reporting again", False)])
        self.pass_(300, 1)
        self.assertEqual(len(self.told), 3)

    def test_short_gaps_are_not_told(self):
        for _ in range(10):
            self.pass_(60, 1)
            self.pass_(240)
        self.assertEqual(self.told, [])

    def test_a_loose_cable_is_one_silence(self):
        self.pass_(60, 1)
        for _ in range(10):
            self.pass_(400)
            self.pass_(20, 1)
        self.assertEqual(len(self.told), 1)

    def test_one_that_never_reported_is_not_missed(self):
        self.pass_(3600)
        self.readings.hear("solar_assistant/battery_3/state_of_charge/state", "50")
        self.readings.hear("meters/mains", '{"meter_volts": 230}')
        self.pass_(3600)
        self.assertEqual(self.told, [])

    def test_a_battery_that_still_reports_does_not_hide_it(self):
        self.pass_(60, 1)
        for _ in range(60):
            self.readings.hear("solar_assistant/battery_1/state_of_charge/state", "50", self.now)
            self.pass_(5)
        self.assertEqual(len(self.told), 1)

    def test_a_restart_gives_it_time_and_forgets_nothing(self):
        self.pass_(60, 1)
        self.pass_(250)
        self.again()
        self.pass_(60)
        self.assertEqual(self.told, [])
        self.pass_(300)  # silent since before the restart
        self.assertEqual(len(self.told), 1)
        self.again()
        self.pass_(3600)
        self.assertEqual(len(self.told), 1)
        self.again()
        self.pass_(120, 1)
        self.assertEqual(self.told[1:], [("Inverter 1 is reporting again", False)])

    def test_a_lost_broker_is_not_the_inverter(self):
        self.pass_(60, 1)
        self.pass_(200)
        self.connected = False
        self.pass_(3600)
        self.connected = True
        self.pass_(290)
        self.assertEqual(self.told, [])
        self.pass_(15)
        self.assertEqual(len(self.told), 1)
        self.connected = False
        self.pass_(600)
        self.connected = True
        self.pass_(50, 1)
        self.assertEqual(len(self.told), 1)
        self.pass_(20, 1)
        self.assertEqual(len(self.told), 2)

    def test_standing_still_itself_is_not_the_inverter(self):
        self.pass_(60, 1)
        self.now += 3600
        self.pass_(290)
        self.assertEqual(self.told, [])

    def test_a_clock_put_right_is_not_a_silence(self):
        self.pass_(60, 1)
        for clock in (5, 2_000_000_000):
            self.readings.hear("solar_assistant/inverter_1/load_power/state", "400", clock)
            self.pass_(200)
        self.assertEqual(self.told, [])

    def test_an_alert_that_was_not_sent_is_tried_again(self):
        self.pass_(60, 1)
        self.pass_(295)
        self.error = OSError("not connected")
        with self.assertRaises(OSError):
            self.pass_(5)
        self.error = None
        self.pass_(60)
        self.assertEqual(len(self.told), 1)

    def test_a_full_disk_does_not_repeat_it(self):
        self.pass_(60, 1)
        self.pass_(295)
        with mock.patch.object(au, "write_whole", side_effect=OSError("full")) as write:
            with self.assertRaises(OSError):
                self.pass_(5)
            self.pass_(300)
            self.assertEqual(write.call_count, 1)
        self.pass_(600)
        self.assertEqual(len(self.told), 1)
        self.assertEqual(json.loads(Path(self.path).read_text(encoding="utf-8")), {"1": True})

    def test_a_broken_file_is_kept_for_a_look(self):
        for broken in ("{", "[]", '{"x": true}'):
            with self.subTest(broken):
                Path(self.path).write_text(broken, encoding="utf-8")
                self.again()
                self.assertEqual(self.silence.told, {})
                self.assertTrue(Path(f"{self.path}.broken").exists())


class WithBroker(base.Case):
    until = service.Service.until

    def test_from_reading_to_alert(self):
        broker = service.FakeBroker()
        self.addCleanup(broker.server.close)
        house = ss.House()
        link = ss.Broker(house, *broker.server.getsockname(), "u", "p")
        silence = si.Silence(self.path, house.readings, lambda: house.connected, link.tell)
        silence.tick(0)
        threading.Thread(target=link.run, daemon=True).start()
        self.until(lambda: house.connected and house.show()["inverters"])
        reading = "solar_assistant/inverter_2/load_power/state"
        broker.sock.sendall(service.message("solar_assistant/inverter_1/load_power/state", "400") + service.message(reading, "400", header=0x30))
        self.until(silence.latest)
        for now in range(5, 400, 5):
            silence.tick(now)
        self.until(lambda: broker.asked)
        time.sleep(0.05)
        self.assertEqual([(topic, json.loads(value)["title"]) for _, topic, value in broker.asked],
                         [("sun/alert", "Inverter 2 stopped reporting")])  # not 1: that one was retained, so maybe old


class Deployed(unittest.TestCase):
    def test_the_configmap_has_every_file(self):
        listed = re.findall(r"^ +- (\S+\.(?:py|json))$", (HERE.parent / "kustomization.yaml").read_text(encoding="utf-8"), re.M)
        self.assertEqual(sorted(listed), sorted(p.name for p in HERE.parent.iterdir() if p.suffix in (".py", ".json")))


if __name__ == "__main__":
    unittest.main()
