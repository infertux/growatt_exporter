"""automations.py, by itself and through the service."""

import contextlib
import copy
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import automations as au  # noqa: E402
import test_solar_settings as service  # noqa: E402

CHARGER = "charger_source_priority"
SEED = json.loads((HERE.parent / "automations.json").read_text(encoding="utf-8"))


def flow(**more):
    return {"id": "low", "name": "Low", "scope": 1, "wait": 0, "on": True, "root": {
        "id": "q", "ask": "charge", "op": "below", "value": 30,
        "yes": {"id": "grid", "do": "set", "setting": CHARGER, "to": "Solar first"},
        "no": {"id": "sun", "do": "set", "setting": CHARGER, "to": "Solar only"}}, **more}


def alert(**more):
    return flow(root={"id": "q", "ask": "charge", "op": "below", "value": 30, "yes": {"id": "say", "do": "alert", "text": "Low"},
                      "no": {"id": "none", "do": "nothing"}}, **more)


class Case(unittest.TestCase):
    def setUp(self):
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = str(Path(folder.name) / "automations.json")


class Engine(Case):
    def start(self, *flows):
        self.now, self.set, self.asked, self.told, self.error = 1_800_000_000, {}, [], [], None
        self.store = au.Store(self.path, list(flows))
        self.again()

    def again(self):
        self.readings = au.Readings(place=(-1.29, 36.82))
        self.engine = au.Engine(self.store, self.readings, lambda: [1, 2], lambda n, name: self.set.get((n, name)), self.change, self.tell)

    def change(self, inverter, setting, value, who):
        self.asked.append((inverter, value))
        if self.error:
            raise RuntimeError(self.error)
        self.set[inverter, setting] = value

    def tell(self, title, message, urgent):
        self.told.append((title, message, urgent))

    def pass_(self, charge, seconds=5, inverter=1):
        """So long with this charge, heard every five seconds."""
        for _ in range(0, seconds, 5):
            self.now += 5
            if charge is not None:
                self.readings.hear(f"solar_assistant/battery_{inverter}/state_of_charge/state", str(charge), self.now)
            self.engine.tick(self.now)

    def test_changes_once_and_leaves_what_you_change_by_hand(self):
        self.start(flow())
        self.pass_(25, 600)
        self.assertEqual(self.asked, [(1, "Solar first")])
        self.set[1, CHARGER] = "Solar only"
        self.pass_(25, 3600)
        self.assertEqual(len(self.asked), 1)
        self.pass_(50, 600)  # already so
        self.pass_(25, 600)
        self.assertEqual(len(self.asked), 2)
        self.assertEqual([x["ok"] for x in self.store.log], [True, True])

    def test_waits_until_the_answer_has_held(self):
        self.start(flow(wait=10))
        self.pass_(25, 595)
        self.pass_(31, 10)
        self.pass_(25, 595)
        self.assertEqual(self.asked, [])
        self.pass_(25, 30)
        self.assertEqual(self.asked, [(1, "Solar first")])

    def test_does_nothing_on_old_or_missing_readings(self):
        self.start(flow(wait=2))
        self.pass_(None, 600)
        self.pass_(25, 60)
        self.pass_(None, 600)  # the reader stopped
        self.pass_(25, 60)
        self.readings.hear("solar_assistant/battery_1/state_of_charge/state", "None", self.now)  # the SRNE cannot tell
        self.pass_(None, 50)
        self.assertEqual(self.asked, [])

    def test_off_or_for_another_inverter(self):
        self.start(flow(on=False), flow(id="b", scope=2))
        self.pass_(25, 60)
        self.assertEqual(self.asked, [])
        self.pass_(25, 60, inverter=2)
        self.assertEqual(self.asked, [(2, "Solar first")])

    def test_tries_again_and_says_so_once(self):
        self.start(flow())
        self.error = "The inverter did not confirm it."
        self.pass_(25, 1000)  # after 5 minutes, then 10
        self.assertEqual(len(self.asked), 3)
        self.assertEqual((len(self.told), len(self.store.log)), (1, 1))
        self.pass_(25, 86400)  # every hour
        self.assertAlmostEqual(len(self.asked), 3 + 24, delta=2)
        self.assertEqual(len(self.told), 1)
        self.error = None
        self.pass_(25, au.SLOWEST)
        self.assertTrue(self.store.log[-1]["ok"])

    def test_a_change_that_nobody_confirmed_is_not_forgotten(self):
        self.start(flow())
        self.pass_(50, 600)
        self.assertEqual(self.set[1, CHARGER], "Solar only")

        def lost(inverter, setting, value, who):
            self.set[inverter, setting] = value
            raise RuntimeError("The connection was lost while asking.")
        self.engine.change = lost
        self.pass_(25, 5)
        self.assertEqual(self.set[1, CHARGER], "Solar first")
        self.engine.change = self.change
        self.pass_(50, 600)  # back to what it had settled on
        self.assertEqual(self.set[1, CHARGER], "Solar only")

    def test_an_old_report_is_not_believed_after_a_lost_change(self):
        self.start(flow())
        self.pass_(50, 600)
        self.error = "The inverter did not confirm it."
        self.pass_(25, 5)  # it took it, but still reports "Solar only"
        self.error = None
        self.pass_(50, 60)
        self.set[1, CHARGER] = "Solar first"  # and now the truth
        self.pass_(50, 600)
        self.assertEqual(self.set[1, CHARGER], "Solar only")

    def test_a_flickering_reading_does_not_get_around_the_limits(self):
        self.start(flow())
        self.error = "No."
        for _ in range(360):
            self.pass_(25)
            self.pass_(50)
        self.assertLessEqual(len(self.asked), 5)
        self.assertEqual(len(self.told), 1)
        self.store = au.Store(self.path)  # nor does a restart
        before = len(self.asked)
        self.again()
        self.pass_(25, 60)
        self.assertEqual(len(self.asked), before)

    def test_alerts_do_not_push_the_changes_out_of_the_count(self):
        self.start(flow(), {**alert(), "id": "other"})
        for _ in range(au.KEEP):
            self.store.note(at=0, ok=True, inverter=1, do="alert")
        for _ in range(48):
            self.pass_(25, 900)
            self.pass_(50, 900)
        self.assertEqual(len(self.asked), au.PER_DAY)
        self.assertLessEqual(sum(urgent for *_, urgent in self.told), 86400 / au.REPEAT)

    def test_turned_off_in_the_middle_of_a_round(self):
        both = flow(scope="each")
        self.start(both)
        self.readings.hear("solar_assistant/battery_2/state_of_charge/state", "25", self.now + 5)

        def change(*asked):
            self.change(*asked)
            self.store.replace(self.store.version, [{**both, "on": False}])
        self.engine.change = change
        self.pass_(25)
        self.assertEqual(self.asked, [(1, "Solar first")])

    def test_turned_on_again_it_waits_again(self):
        self.start(flow(wait=10))
        self.pass_(25, 300)
        self.store.replace(1, [flow(wait=10, on=False)])
        self.pass_(25, 3600)
        self.store.replace(2, [flow(wait=10)])
        self.pass_(25, 595)
        self.assertEqual(self.asked, [])
        self.pass_(25, 10)
        self.assertEqual(len(self.asked), 1)

    def test_an_edit_ends_the_waiting_but_not_the_limits(self):
        self.start(flow())
        self.error = "No."
        self.pass_(25, 4000)
        before, self.error = len(self.asked), None
        self.pass_(25, 600)
        self.store.replace(1, [flow(name="Other")])
        self.pass_(25, 10)
        self.assertEqual(len(self.asked), before + 1)

    def test_a_full_disk(self):
        self.start(alert(), flow(id="b", scope=1))
        self.store.path = os.path.join(os.path.dirname(self.path), "gone", "x.json")
        self.pass_(25, 3600)
        self.assertEqual(self.asked, [(1, "Solar first")])
        self.assertEqual([title for title, *_ in self.told], ["Low, inverter 1", "Automations are not saved"])
        with self.assertRaises(OSError):
            self.store.replace(1, [])
        self.assertEqual((self.store.version, len(self.store.flows)), (1, 2))
        self.store.path = self.path
        self.pass_(50, 600)
        self.assertIsNone(self.store.unsaved)
        self.assertEqual(au.Store(self.path).tries, self.store.tries)

    def test_a_file_from_before_the_tries_were_kept(self):
        self.start(flow())
        kept = self.store.write()
        del kept["tries"]
        Path(self.path).write_text(json.dumps(kept), encoding="utf-8")
        self.assertEqual((au.Store(self.path).flows, au.Store(self.path).tries), ([flow()], {}))

    def test_does_not_go_to_and_fro(self):
        self.start(flow())
        for _ in range(40):
            self.pass_(25, 60)
            self.pass_(50, 60)
        self.assertLessEqual(len(self.asked), 80 * 60 / au.AGAIN + 1)
        for _ in range(40):
            self.pass_(25, 900)
            self.pass_(50, 900)
        self.assertLessEqual(len(self.asked), au.PER_DAY * 2)
        self.assertIn("12 times in a day", self.told[-1][1])

    def test_an_alert_comes_once_also_after_a_restart(self):
        self.start(alert())
        self.pass_(25, 60)
        self.assertEqual(self.told, [("Low, inverter 1", "Low", True)])
        self.store = au.Store(self.path)
        self.again()
        self.pass_(25, 60)
        self.assertEqual(len(self.told), 1)
        self.pass_(50, 60)
        self.pass_(25, 60)
        self.assertEqual(len(self.told), 1)  # said only minutes ago
        self.pass_(25, au.REPEAT)
        self.assertEqual(len(self.told), 2)

    def test_an_edit_starts_it_over_but_a_new_name_does_not(self):
        self.start(alert())
        self.pass_(25, 60)
        self.store.replace(1, [alert(name="Other")])
        self.pass_(25, 60)
        self.assertEqual(len(self.told), 1)
        self.store.replace(2, [alert(wait=1)])
        self.pass_(25, 120)
        self.assertEqual(len(self.told), 2)


class Rules(Case):
    def test_only_what_belongs_in_one(self):
        self.assertEqual(au.clean([flow(extra=1)]), [flow()])
        for wrong in ({"scope": 0}, {"scope": "1"}, {"scope": True}, {"wait": -1}, {"wait": 1.5}, {"on": 1}, {"name": " "}, {"root": None}):
            with self.subTest(wrong), self.assertRaises(au.Wrong):
                au.clean([flow(**wrong)])
        for part, wrong in (("yes", {"id": "x", "do": "set", "setting": "shutdown_battery_capacity", "to": "5"}), ("yes", {"id": "no", "do": "run"}),
                            ("yes", {"id": "sun", "do": "nothing"}), ("value", float("nan")), ("value", True), ("ask", "moon"), ("op", "is")):
            bad = flow()
            bad["root"][part] = wrong
            with self.subTest(wrong), self.assertRaises(au.Wrong):
                au.clean([bad])
        with self.assertRaises(au.Wrong):
            au.clean([flow(), flow()])

    def test_two_may_not_fight(self):
        both = [flow(), flow(id="b", name="Other", scope="each")]
        with self.assertRaisesRegex(au.Wrong, "already changes"):
            au.check_together(both, [1, 2], lambda *_: True)
        au.check_together([both[0], {**both[1], "on": False}], [1, 2], lambda *_: True)
        au.check_together([both[0], {**both[1], "scope": 2}], [1, 2], lambda *_: True)
        with self.assertRaisesRegex(au.Wrong, "does not take"):
            au.check_together([flow()], [1], lambda *_: False)

    def test_the_first_one_is_sound_and_off(self):
        self.assertEqual(au.clean(SEED), SEED)
        self.assertFalse(any(f["on"] for f in SEED))

    def test_the_first_one_does_what_home_assistant_did(self):
        ends = {(volts, load): (au.walk(SEED[0]["root"], {"gridVolts": volts, "loadPower": load}) or {}).get("to")
                for volts in (0, 150, 230) for load in (100, 800)}
        sbu = "Solar/Battery/Utility"
        self.assertEqual(ends, {(0, 100): sbu, (0, 800): sbu, (150, 100): sbu, (150, 800): sbu, (230, 100): sbu, (230, 800): None})

    def test_a_broken_file_starts_without_any(self):
        Path(self.path).write_text('{"version": 1, "flows": [{}]}', encoding="utf-8")
        self.assertEqual(au.Store(self.path, SEED).flows, [])
        self.assertTrue(Path(self.path + ".broken").exists())

    def test_the_main_meter_and_the_sun(self):
        readings, now = au.Readings(place=(-1.29, 36.82)), 1_800_000_000
        readings.hear("meters/mains", '{"meter_power": 5980, "meter_volts": 228}', now)
        readings.hear("meters/mains", "x", now)
        found = readings.values(1, now + 100)
        self.assertEqual((found["mainPower"], found["mainVolts"]), (5980, 228))
        self.assertNotIn("mainPower", readings.values(1, now + 200))
        rise, down = au.sun(1_799_971_200 + 9 * 3600, -1.29, 36.82)  # noon in Nairobi, 2027-01-15
        self.assertAlmostEqual((down - rise) / 3600, 12.2, delta=.2)


class ThroughTheService(service.Service):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = au.Store(str(Path(folder.name) / "automations.json"), [])
        plain = service.ss.Settings
        service.ss.Settings = lambda *args, **more: plain(*args, **more, store=self.store)
        self.addCleanup(setattr, service.ss, "Settings", plain)
        super().setUp()

    def save(self, *flows, version=1, **headers):
        return self.call("/settings/change", {"automations": {"version": version, "flows": list(flows)}}, **headers)

    def test_save_and_show(self):
        status, found = self.save(flow())
        self.assertEqual((status, found["automations"]["version"]), (200, 2))
        self.assertEqual(self.call("/settings", **{"X-authentik-username": None})[1]["automations"]["flows"], [flow()])
        self.assertEqual(self.save(flow())[0], 409)  # version 1 is gone

    def test_only_signed_in(self):
        self.assertEqual(self.save(flow(), **{"X-authentik-username": None})[0], 401)
        self.assertEqual(self.save(flow(), Origin="https://evil.example")[0], 403)
        self.assertEqual(self.store.flows, [])

    def test_what_the_inverter_does_not_take_cannot_be_turned_on(self):
        bad = copy.deepcopy(flow())
        bad["root"]["yes"]["to"] = "Nuclear"
        self.assertEqual(self.save(bad)[0], 409)
        self.assertEqual(self.save({**bad, "on": False})[0], 200)
        self.assertEqual(self.save(flow(scope=7), version=2)[0], 503)

    def test_what_cannot_be_kept_does_not_run(self):
        self.store.path = os.path.join(os.path.dirname(self.store.path), "gone", "x.json")
        status, found = self.save(flow())
        self.assertEqual(status, 500)
        self.assertIn("the old ones still run", found["error"])
        self.assertEqual(self.store.flows, [])

    def test_it_reaches_the_inverter(self):
        self.assertEqual(self.save(flow())[0], 200)
        self.broker.sock.sendall(service.message("solar_assistant/battery_1/state_of_charge/state", "80", header=0x31))  # retained: of unknown age
        settings = service.ss.Settings(self.house, self.link, service.ORIGIN, wait=1)
        engine = au.Engine(self.store, self.house.readings, self.house.known, self.house.current,
                           lambda n, name, value, who: settings.change(who, {"inverter": n, "setting": name, "value": value}), self.link.tell)
        time.sleep(0.2)
        engine.tick(time.time())
        self.assertEqual(self.broker.asked, [])
        self.broker.sock.sendall(service.message("solar_assistant/battery_1/state_of_charge/state", "80", header=0x30))
        self.until(lambda: self.house.readings.values(1, time.time()).get("charge") == 80)
        engine.tick(time.time())
        self.assertEqual(self.broker.asked, [(0x30, f"solar_assistant/inverter_1/{CHARGER}/set", "Solar only")])
        self.assertEqual(self.call("/settings")[1]["automations"]["log"][0]["was"], "Solar first")
        self.link.tell("a", "b", True)
        self.until(lambda: self.broker.asked[1:])
        self.assertEqual(self.broker.asked[1][1], "sun/alert")


if __name__ == "__main__":
    unittest.main()