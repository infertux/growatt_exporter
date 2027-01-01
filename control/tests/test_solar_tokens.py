"""tokens.py, by itself and through the service."""

import json
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import automations as au  # noqa: E402
import solar_settings as ss  # noqa: E402
import test_solar_automations as base  # noqa: E402
import test_solar_settings as service  # noqa: E402
import tokens as tk  # noqa: E402

HOUR, DAY = 3600, 86400


class Tokens(base.Case):
    def setUp(self):
        super().setUp()
        quick = mock.patch.object(au.os, "fsync")  # weeks go by here, with a save at every step
        quick.start()
        self.addCleanup(quick.stop)
        self.now, self.meter, self.told, self.error = 1_800_000_000, 1234.0, [], None
        self.again()

    def again(self):
        self.readings = au.Readings()
        self.tokens = tk.Tokens(self.path, self.readings, self.tell)

    def tell(self, title, message, urgent):
        if self.error:
            raise self.error
        self.told.append((message, urgent))

    def hear(self, now=None):
        self.readings.hear("meters/mains", json.dumps({"meter_power": 1, "meter_energy": self.meter}), now or self.now)
        self.tokens.tick(now or self.now)

    def use(self, kwh, seconds=HOUR, step=1800):
        """So many kWh, evenly over this long."""
        for _ in range(0, seconds, step):
            self.now += step
            self.meter += kwh * step / seconds
            self.hear()

    def say(self, **what):
        self.tokens.change({"version": self.tokens.kept["version"], **what}, self.now)

    def left(self):
        return self.tokens.show(self.now)["left"]

    def test_counts_down_and_adds_what_is_bought(self):
        self.hear()
        self.assertIsNone(self.left())
        self.say(left=40)
        self.use(3)
        self.assertAlmostEqual(self.left(), 37)
        self.say(add=20.5)
        self.assertAlmostEqual(self.left(), 57.5)
        self.assertEqual(self.tokens.show(self.now)["last"]["add"], 20.5)

    def test_a_restart_misses_nothing(self):
        self.hear()
        self.say(left=40)
        self.use(1)
        self.again()
        self.now += 5 * HOUR
        self.meter += 6
        self.hear()
        self.assertAlmostEqual(self.left(), 33)

    def test_says_how_long_they_last(self):
        self.hear()
        self.say(left=100)
        self.use(9, DAY - HOUR)
        self.assertIsNone(self.tokens.show(self.now)["emptyAt"])
        self.use(1)
        for _ in range(3):
            self.use(10, DAY)
        found = self.tokens.show(self.now)
        self.assertAlmostEqual(found["perDay"], 10, delta=.3)
        self.assertAlmostEqual((found["emptyAt"] - self.now) / DAY, 6, delta=.3)

    def test_a_week_back_at_most(self):
        self.hear()
        self.use(50, DAY)
        for _ in range(8):
            self.use(10, DAY)
        self.assertAlmostEqual(self.tokens.per_day(self.now), 10, delta=.2)
        self.assertLessEqual(len(self.tokens.kept["hours"]), 24 * 7 + 1)

    def test_warns_twice_and_again_after_a_purchase(self):
        self.hear()
        self.say(left=72)
        for _ in range(4):
            self.use(10, DAY)
        self.assertEqual(self.told, [])  # 32 left
        self.use(10, DAY)
        self.assertEqual(len(self.told), 1)
        self.assertRegex(self.told[0][0], r"^\d\d\.\d kWh left, about 3 days at \d+\.\d kWh a day\.$")
        self.use(10, DAY)
        self.assertEqual(len(self.told), 1)
        self.use(10, DAY)
        self.assertEqual(len(self.told), 2)
        self.again()
        self.use(1)
        self.assertEqual(len(self.told), 2)
        self.assertTrue(all(urgent for _, urgent in self.told))
        self.say(add=5)
        self.use(.1)
        self.assertEqual(len(self.told), 3)

    def test_few_units_need_no_forecast(self):
        self.hear()
        self.say(left=6)
        self.use(2)
        self.assertEqual(self.told[0][0][-9:], "kWh left.")

    def test_nothing_is_said_before_the_balance_is_known(self):
        self.hear()
        self.use(40, 2 * DAY)
        self.assertEqual(self.told, [])

    def test_an_alert_that_was_not_sent_is_tried_again(self):
        self.hear()
        self.say(left=4)
        self.error = OSError("not connected")
        with self.assertRaises(OSError):
            self.hear()
        self.error = None
        self.hear()
        self.hear()
        self.assertEqual(len(self.told), 1)

    def test_a_counter_that_jumps_is_not_use(self):
        self.hear()
        self.say(left=40)
        for meter in (0, 1234, 1235):
            self.meter = meter
            self.now += 60
            self.hear()
        self.assertAlmostEqual(self.left(), 39)

    def test_used_more_than_there_was(self):
        self.hear()
        self.say(left=2)
        self.use(3)
        self.assertEqual(self.tokens.words(self.now), "0.0 kWh left.")
        self.say(add=10)
        self.assertAlmostEqual(self.left(), 10)

    def test_what_is_refused(self):
        self.hear()
        for wrong in ({"add": 5}, {"left": -1}, {"left": "5"}, {"left": True}, {"left": float("nan")}, {"warn": 0}, {"warn": 2.5}, {"x": 1}, {}, {"left": 1, "add": 1}):
            with self.subTest(wrong), self.assertRaises(au.Wrong):
                self.say(**wrong)
        self.say(left=10)
        with self.assertRaises(au.Wrong):  # the same purchase, sent twice
            self.tokens.change({"version": 1, "add": 5}, self.now)
        self.assertEqual(self.left(), 10)

    def test_a_full_disk_changes_nothing(self):
        self.hear()
        self.say(left=10)
        with mock.patch.object(au, "write_whole", side_effect=OSError("full")), self.assertRaises(OSError):
            self.say(add=5)
        self.assertEqual(self.left(), 10)

    def test_a_broken_file_is_kept_for_a_look(self):
        Path(self.path).write_text("{", encoding="utf-8")
        self.again()
        self.assertIsNone(self.left())
        self.assertTrue(Path(f"{self.path}.broken").exists())


class Http(base.Case):
    call = service.Service.call

    def test_through_the_service(self):
        tokens = tk.Tokens(self.path, au.Readings(), lambda *_: None)
        server = ThreadingHTTPServer(("127.0.0.1", 0), ss.Settings(ss.House(), None, service.ORIGIN, tokens=tokens).handler())
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_address[1]}"
        status, found = self.call("/settings/change", {"tokens": {"version": 1, "left": 42.5}})
        self.assertEqual((status, found["tokens"]["left"], found["tokens"]["version"]), (200, 42.5, 2))
        self.assertEqual(self.call("/settings")[1]["tokens"]["left"], 42.5)
        self.assertEqual(self.call("/settings/change", {"tokens": {"version": 1, "add": 5}})[0], 409)
        self.assertEqual(self.call("/settings/change", {"tokens": {"version": 2, "add": 5}}, **{"X-authentik-username": None})[0], 401)
        with mock.patch.object(au, "write_whole", side_effect=OSError("full")):
            self.assertEqual(self.call("/settings/change", {"tokens": {"version": 2, "add": 5}})[0], 500)


if __name__ == "__main__":
    unittest.main()
