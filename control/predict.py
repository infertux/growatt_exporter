"""The solar still to come, as web/src/core/predict.ts works it out, for automations that ask for it.

MQTT only says what is so now, so the days before come from the metrics store that the page reads too.
The page's own config.json says which series those are and which days count: so both learn from the
same readings, and come to the same figure. control/tests/solar_cases.json holds both to that.

It knows nothing of the weather: see web/README.md, Solar still to come.

Standard library only.
"""

import calendar
import json
import math
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ASKS = ("solarLeft", "solarTomorrow")
LEARN, ENOUGH = 14, 3  # days to learn from, and the fewest that will do
PACE = 900  # seconds between two points
OLD = 1800  # seconds after the last point from which nothing is expected any more
DOUBT = .25  # of a usual day, that today's sun is weighed against
EVERY = 300  # seconds between two looks at the store
PATIENCE = 60
DRIVERS = ("growatt-spf", "srne")  # those that read solarPower as Solar Assistant names it


class Clock:
    """Days in one time zone, as makeClock in web/src/core/time.ts."""

    def __init__(self, offset):
        """offset: a time -> how many seconds the zone is ahead of UTC then."""
        self.offset = offset

    @classmethod
    def of(cls, zone):
        zone = ZoneInfo(zone)
        return cls(lambda t: int(datetime.fromtimestamp(t, zone).utcoffset().total_seconds()))

    def start(self, year, month, day):
        utc = calendar.timegm((year, month, day, 0, 0, 0))
        return utc - self.offset(utc - self.offset(utc))

    def add_days(self, t, n):
        day = time.gmtime(t + self.offset(t))
        return self.start(day.tm_year, day.tm_mon, day.tm_mday + n)

    def midnight(self, t):
        return self.add_days(t, 0)

    def parse(self, date):
        return self.start(*(int(part) for part in date.split("-")))


def learn_from(t, clock, since):
    """The first and the last point to read, or None when the readings are not old enough yet."""
    if since > clock.add_days(t, -ENOUGH):
        return None
    first = max(clock.add_days(t, -LEARN), since)
    return first + PACE, first + int((t - first) // PACE) * PACE


def predict(made, t, clock, skip=lambda midnight: False):
    """kWh from now to midnight, and tomorrow. None: too few whole days to say."""
    today, days = clock.midnight(t), {}
    day = end = 0  # they come in order, so a day is looked up once
    for at, watts in made:
        if at <= t:
            if not day < at <= end:
                day = clock.midnight(at - 1)  # a point at midnight ends the day before
                end = clock.add_days(day, 1)
            days.setdefault(day, {})[math.floor((at - day) / PACE + .5)] = max(0, watts)
    so = days.get(today, {})
    whole = [slots for day, slots in days.items()
             if day < today and not skip(day) and len(slots) >= .95 * (clock.add_days(day, 1) - day) / PACE]
    if len(whole) < ENOUGH:
        return None

    def usual(slot):
        found = [day[slot] for day in whole if slot in day]
        return sum(found) / len(found) if found else 0

    def kwh(watts, seconds=PACE):
        return watts * seconds / 3.6e6

    doubt = DOUBT * sum(kwh(sum(day.values())) for day in whole) / len(whole)
    got, usually = kwh(sum(so.values())), kwh(sum(usual(slot) for slot in so))
    scale = (got + doubt) / (usually + doubt) if usually + doubt > 0 else 1
    tomorrow, after = clock.add_days(t, 1), clock.add_days(t, 2)
    left = 0
    for at in range(today + PACE, tomorrow + 1, PACE):
        if at > t:
            slot = (at - today) // PACE
            left += kwh(min(usual(slot) * scale, max(day.get(slot, 0) for day in whole)), min(PACE, at - t))
    return left, sum(kwh(usual(slot)) for slot in range(1, (after - tomorrow) // PACE + 1))


def expected(made, t, clock, since=0, skip=lambda midnight: False):
    """What an automation may go by at the moment t, from no later reading. None: too little or too old."""
    span = learn_from(t, clock, since)
    known = [(at, watts) for at, watts in made if span and span[0] <= at <= span[1] and math.isfinite(watts)]
    if not known or t - known[-1][0] > OLD:
        return None
    return predict(known, t, clock, skip)


class Inverter:
    """One system of the page's config.json."""

    def __init__(self, system, clock):
        source, names, number = system["source"], system.get("names", {}), system["inverter"]
        prefix, topic = names.get("metrics", "solar_"), names.get("topic", "solar_assistant")
        total = "total" if number == 1 else f"total_{number}"
        labels = f'topic=~"{topic}_(inverter_{number}|battery_{number}|{total}|weather)"'
        labels += "".join(f",{name}={json.dumps(value, ensure_ascii=False)}" for name, value in source.get("match", {}).items())
        solar, load = (f"{prefix}{name}{{{labels}}}" for name in ("pv_power", "load_power"))
        # As `series` in web/src/sources/victoria-metrics.ts: nothing from a reader that hangs.
        self.query = (f"avg(avg_over_time({solar}[{PACE}s])) unless "
                      f"(sum(changes({load}[3600s])) == 0 and sum(max_over_time({load}[3600s])) > 0)")
        self.since = clock.parse(system["since"]) if system.get("since") else 0
        self.wrong = [(clock.parse(a), clock.parse(b)) for a, b in system.get("wrongClock", [])]
        self.made = []

    def skip(self, midnight):
        return any(a <= midnight < b for a, b in self.wrong)


class Solar:
    """What to expect of each inverter."""

    def __init__(self, url, site):
        """url: the store's API, such as http://history:8428/api/v1/. site: the page's config.json, read."""
        if not url.startswith(("http://", "https://")):
            raise ValueError("HISTORY is not an http address")
        self.url, self.clock = url.rstrip("/") + "/", Clock.of(site["timeZone"])
        self.inverters = {s["inverter"]: Inverter(s, self.clock) for s in site["systems"]
                          if type(s.get("inverter")) is int and s["driver"] in DRIVERS and s["source"]["type"] == "victoria-metrics"}
        self.kept, self.said = {}, {}

    def __contains__(self, number):
        return number in self.inverters

    def read(self, now):
        for number, inverter in self.inverters.items():
            try:
                inverter.made, why = self.fetch(inverter, now), None
            except Exception as exc:  # what was read before serves on, until it is OLD
                why = repr(exc)
            if why and why != self.said.get(number):
                print(f"predict: inverter {number}: {why}", flush=True)
            self.said[number] = why

    def fetch(self, inverter, now):
        span = learn_from(now, self.clock, inverter.since)
        if span is None:
            return []
        asked = {"nocache": 1, "query": inverter.query, "start": span[0], "end": span[1], "step": PACE}
        with urllib.request.urlopen(f"{self.url}query_range?{urllib.parse.urlencode(asked)}", timeout=PATIENCE) as answer:
            found = json.load(answer)["data"]["result"]
        return [(int(at), float(watts)) for at, watts in found[0]["values"]] if found else []

    def values(self, number, now):
        """The answers to ASKS, or none. Worked out again every minute, as part of the day goes by."""
        inverter, minute = self.inverters.get(number), now // 60
        if inverter is None:
            return {}
        if self.kept.get(number, (None,))[0] != minute:
            self.kept[number] = minute, expected(inverter.made, now, self.clock, inverter.since, inverter.skip)
        found = self.kept[number][1]
        return dict(zip(ASKS, found)) if found else {}

    def run(self):
        while True:
            self.read(time.time())
            time.sleep(EVERY)


def start(env):
    """What the settings ask for, or None. A mistake in them must not stop the settings page or the other automations."""
    url, path = env.get("HISTORY"), env.get("SITE")
    if not url and not path:
        return None
    try:
        if not url or not path:
            raise ValueError("it needs both HISTORY and SITE")
        solar = Solar(url, json.loads(Path(path).read_text(encoding="utf-8")))
    except Exception as exc:
        print(f"predict: no solar to come: {exc!r}", flush=True)
        return None
    threading.Thread(target=solar.run, daemon=True).start()
    return solar
