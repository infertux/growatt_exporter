"""predict.py, by the cases that the page's own version is held to as well (web/tests/predict.test.ts)."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import automations as au  # noqa: E402
import predict  # noqa: E402
import test_solar_automations as rules  # noqa: E402

SHARED = json.loads((HERE / "solar_cases.json").read_text(encoding="utf-8"))
CASES = {case["name"]: case for case in SHARED["cases"]}


def clock(offsets):
    return predict.Clock(lambda t: next(ahead for start, ahead in reversed(offsets) if t >= start))


def points(case):
    zone, last, found = clock(case["offsets"]), case.get("last", case["at"]), []
    for midnight, shape, times in case["days"]:
        for at in range(midnight + 900, min(zone.add_days(midnight, 1), last) + 1, 900):
            if not any(a < at <= b for a, b in case.get("holes", [])):
                hour = min(23, (at - 900 - midnight) // 3600)
                found.append((at, SHARED["shapes"][shape][hour] * times))
    return found


def solar():
    """One for the shared site, on a machine that may have no time zones."""
    with mock.patch.object(predict.Clock, "of", lambda zone: clock([[0, 10800]])):
        return predict.Solar("http://store/api/v1/", SHARED["reads"]["site"])


def answer(made):
    return io.BytesIO(json.dumps({"status": "success", "data": {"result": [{"metric": {}, "values": [[t, str(w)] for t, w in made]}] if made else []}}).encode())


class Shared(unittest.TestCase):
    def test_the_figures(self):
        for name, case in CASES.items():
            with self.subTest(name):
                zone = clock(case["offsets"])
                wrong = [[zone.parse(day) for day in span] for span in case.get("wrongClock", [])]
                found = predict.expected(points(case), case["at"], zone, zone.parse(case["since"]) if "since" in case else 0,
                                         lambda day: any(a <= day < b for a, b in wrong))
                if case["expect"] is None:
                    self.assertIsNone(found)
                else:
                    self.assertAlmostEqual(found[0], case["expect"]["solarLeft"], places=6)
                    self.assertAlmostEqual(found[1], case["expect"]["solarTomorrow"], places=6)

    def test_what_is_read(self):
        asked = {}

        def store(url, timeout):
            sent = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
            self.assertTrue(url.startswith("http://store/api/v1/query_range?"))
            asked[len(asked) + 1] = {"query": sent["query"], **{k: int(sent[k]) for k in ("start", "end", "step")}}
            return answer([])
        with mock.patch("urllib.request.urlopen", store):
            solar().read(SHARED["reads"]["at"])
        self.assertEqual({str(n): found for n, found in asked.items()}, SHARED["reads"]["asked"])

    def test_the_way_through_a_flow(self):
        root = SHARED["walks"]["root"]
        self.assertEqual(au.clean_step(root, set()), root)
        for values, end in SHARED["walks"]["ends"]:
            with self.subTest(values):
                self.assertEqual((au.walk(root, values) or {"id": None})["id"], end)


class Running(rules.Case):
    """In the service, where the store can fail and readings stop."""
    NIGHT = {"id": "night", "name": "Night", "scope": 1, "wait": 0, "on": True, "root": {
        "id": "q", "ask": "solarTomorrow", "op": "below", "value": 15,
        "yes": {"id": "grid", "do": "set", "setting": rules.CHARGER, "to": "Solar first"}, "no": {"id": "none", "do": "nothing"}}}

    start, again, change, tell = rules.Engine.start, rules.Engine.again, rules.Engine.change, rules.Engine.tell

    def begin(self):
        self.start(self.NIGHT)
        self.usual = CASES["a usual day, at noon"]
        self.now, self.solar = self.usual["at"], solar()
        self.readings.solar = self.solar

    def read(self, made=None, **fails):
        with mock.patch("urllib.request.urlopen", **(fails or {"side_effect": lambda *_, **__: answer(made)})):
            self.solar.read(self.now)

    def sun(self, seconds=5):
        for _ in range(0, seconds, 5):
            self.now += 5
            self.readings.hear("solar_assistant/inverter_1/pv_power/state", "0", self.now)
            self.engine.tick(self.now)

    def test_acts_on_what_is_expected(self):
        self.begin()
        self.sun(60)
        self.assertEqual(self.asked, [])  # nothing read yet
        self.read(points(self.usual))
        self.sun(120)
        self.assertEqual(self.asked, [(1, "Solar first")])
        self.assertAlmostEqual(self.readings.values(1, self.now)["solarTomorrow"], 12)
        self.assertNotIn("solarTomorrow", self.readings.values(4, self.now))

    def test_not_while_the_inverter_is_silent(self):
        self.begin()
        self.read(points(self.usual))
        for _ in range(60):
            self.now += 5
            self.engine.tick(self.now)
        self.assertEqual(self.asked, [])

    def test_a_store_that_fails(self):
        self.begin()
        self.read(points(self.usual))
        self.now += 600
        self.read(side_effect=OSError("refused"))
        self.sun()
        self.assertIn("solarTomorrow", self.readings.values(1, self.now))  # what was read serves on for a while
        self.now += 1800
        self.sun()
        self.assertNotIn("solarTomorrow", self.readings.values(1, self.now))

    def test_a_store_that_says_nonsense(self):
        self.begin()
        for made in ([(t, float("nan")) for t, _ in points(self.usual)], []):
            self.read(made)
            self.sun(60)
        self.read(side_effect=lambda *_, **__: io.BytesIO(b"<html>"))
        self.sun(60)
        self.assertEqual(self.asked, [])

    def test_cannot_be_turned_on_without_the_store(self):
        with self.assertRaisesRegex(au.Wrong, "HISTORY and SITE"):
            au.check_together([self.NIGHT], [1], lambda *_: True)
        au.check_together([{**self.NIGHT, "on": False}], [1], lambda *_: True)
        au.check_together([self.NIGHT], [1], lambda *_: True, solar())
        with self.assertRaisesRegex(au.Wrong, "inverter 4"):
            au.check_together([{**self.NIGHT, "scope": 4}], [4], lambda *_: True, solar())


class Starting(unittest.TestCase):
    def test_a_mistake_stops_nothing_else(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()) as said:
            broken = Path(folder) / "config.json"
            broken.write_text("{", encoding="utf-8")
            self.assertIsNone(predict.start({}))
            self.assertEqual(said.getvalue(), "")
            for env in ({"HISTORY": "http://x/"}, {"SITE": str(broken)}, {"HISTORY": "http://x/", "SITE": str(broken)}):
                self.assertIsNone(predict.start(env))
            self.assertEqual(said.getvalue().count("no solar to come"), 3)

    def test_only_the_inverters_it_can_read(self):
        found = solar()
        self.assertEqual([n in found for n in (1, 2, 3, 4)], [True, True, True, False])


if __name__ == "__main__":
    unittest.main()
