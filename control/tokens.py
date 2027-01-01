"""The prepaid units (KPLC tokens) left on the grid meter: how many, how long they last, and a warning in time.

The utility's meter cannot be read, so you say on the page what it shows, and what you buy. From
there the main grid meter's own kWh counter, meter_energy on meters/mains, counts them down. That
counter goes on while this service is away, so nothing is missed by a restart.

How long they last is what is left over what was used a day, over the last whole days, at most a
week. So it needs one day of readings first. The warning at a few units left does not.

Standard library only.
"""

import json
import math
import os
import threading
import time

import automations

METER = ("meters/mains", "meter_energy")
EVERY = 5
SAVE = 600  # seconds between two saves while only counting; the counter makes up for what a restart loses
DAYS = 7  # that the use a day is worked out from, at most
MOST_KW = 50  # a counter that went up faster than this was replaced, or misread
WARN = 3  # days before they run out, until you say otherwise
FEW = 5  # kWh: as urgent as the last day, whatever the use a day says


class Tokens:
    def __init__(self, path, readings, tell):
        """tell: title, message, urgent; raises when it could not be sent."""
        self.path, self.readings, self.tell, self.lock = path, readings, tell, threading.RLock()
        self.saved = 0
        self.kept = {
            "version": 1,
            "left": None,  # kWh, None until you have said so
            "warn": WARN,
            "told": 0,  # the level() you were last told of, since units were last put in
            "last": None,  # the last time you said something: at, add (or None when it was set), left
            "meter": None,  # [kWh, when] as last counted
            "since": None,  # when counting began
            "hours": {},  # hour since 1970 -> kWh used in it
        }
        try:
            with open(path, encoding="utf-8") as file:
                found = json.load(file)
            self.kept = {name: found[name] for name in self.kept}
        except FileNotFoundError:
            pass
        except (ValueError, KeyError, TypeError) as exc:
            os.replace(path, f"{path}.broken")
            print(f"tokens: the file is broken, starting without: {exc!r}", flush=True)

    def save(self, now, **new):
        """Raises OSError, and then nothing has changed."""
        kept = {**self.kept, **new}
        automations.write_whole(self.path, kept)
        self.kept, self.saved = kept, now

    def count(self, now):
        """Take off what the meter has counted since last time."""
        energy, at = self.readings.last(METER)
        if energy is None:
            return
        kept = self.kept
        if kept["meter"] is None:
            kept["meter"], kept["since"] = [energy, at], at
            return
        before, when = kept["meter"]
        if at <= when:
            return
        used = energy - before
        kept["meter"] = [energy, at]
        if not 0 <= used <= 1 + MOST_KW * (at - when) / 3600:
            print(f"tokens: the meter went from {before} to {energy} kWh, counting on from there", flush=True)
            return
        if kept["left"] is not None:
            kept["left"] -= used
        hour = int(at // 3600)
        kept["hours"] = {h: kwh for h, kwh in kept["hours"].items() if int(h) > hour - 24 * DAYS - 1}
        kept["hours"][str(hour)] = kept["hours"].get(str(hour), 0) + used

    def per_day(self, now):
        """kWh a day, over whole days so that a night does not weigh more than a noon. None: too early to say."""
        if self.kept["since"] is None:
            return None
        days = min(DAYS, int((now - self.kept["since"]) // 86400))
        if days < 1:
            return None
        first = int(now // 3600) - 24 * days + 1
        return sum(kwh for hour, kwh in self.kept["hours"].items() if int(hour) >= first) / ((now - first * 3600) / 86400)

    def days_left(self, now):
        use, left = self.per_day(now), self.kept["left"]
        return max(0, left) / use if use and left is not None else None

    def level(self, now):
        """0: enough. 1: fewer days than you wanted to know of. 2: the last day, or only a few units."""
        left, days = self.kept["left"], self.days_left(now)
        if left is None:
            return 0
        if left <= FEW or days is not None and days <= 1:
            return 2
        return int(days is not None and days <= self.kept["warn"])

    def tick(self, now=None):
        now = time.time() if now is None else now
        with self.lock:
            self.count(now)
            level, told = self.level(now), self.kept["told"]
            words = self.words(now) if level > told else None
        if words:
            # Urgent both times: with no units there is no grid, and only urgent alerts reach a phone.
            self.tell("Grid tokens are running out", words, True)
            with self.lock:
                if self.kept["told"] == told:  # not when units were put in meanwhile
                    self.kept["told"], self.saved = level, 0
        with self.lock:
            if self.kept["meter"] and not 0 <= now - self.saved < SAVE:
                self.saved = now  # also when it fails: not again every five seconds
                self.save(now)

    def words(self, now):
        left, days = max(0, self.kept["left"]), self.days_left(now)
        if days is None:
            return f"{left:.1f} kWh left."
        about = f"{days:.0f} days" if days >= 1.5 else "a day" if days >= .9 else f"{max(1, days * 24):.0f} hours"
        return f"{left:.1f} kWh left, about {about} at {self.per_day(now):.1f} kWh a day."

    def show(self, now=None):
        now = time.time() if now is None else now
        with self.lock:
            kept, days = self.kept, self.days_left(now)
            return {"version": kept["version"], "left": kept["left"], "warn": kept["warn"], "last": kept["last"], "level": self.level(now),
                    "perDay": self.per_day(now), "emptyAt": None if days is None else int(now + days * 86400),
                    "counted": kept["meter"] and int(kept["meter"][1])}

    def change(self, asked, now=None):
        """One of: {"left": what the meter shows}, {"add": units bought}, {"warn": days}. Each with the version
        it was decided on, so that the same purchase is not counted twice. Raises Wrong, or OSError."""
        now = time.time() if now is None else now
        need = automations.need
        with self.lock:
            need(isinstance(asked, dict) and len(asked) == 2 and "version" in asked, "Not understood.")
            need(asked["version"] == self.kept["version"], "The tokens were changed meanwhile. Look at them again first.")
            what, value = next((name, value) for name, value in asked.items() if name != "version")
            need(what in ("left", "add", "warn") and type(value) in (int, float) and math.isfinite(value), "Not understood.")
            new = {"version": self.kept["version"] + 1}
            if what == "warn":
                need(value in range(1, 31), "Warn 1 to 30 days before.")
                new |= {"warn": int(value), "told": 0}
            else:
                self.count(now)
                if what == "add":
                    need(self.kept["left"] is not None, "Say first what the meter shows.")
                    need(0 < value <= 10000, "Units bought must be more than 0, and at most 10000.")
                    left = max(0, self.kept["left"]) + value  # the meter itself never went below 0
                else:
                    need(0 <= value <= 100000, "What the meter shows must be 0 to 100000.")
                    left = value
                new |= {"left": left, "told": 0, "last": {"at": int(now), "add": value if what == "add" else None, "left": left}}
            self.save(now, **new)

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as exc:  # the alert is tried again, as it was not marked as told
                print(f"tokens: {exc!r}", flush=True)
            time.sleep(EVERY)
