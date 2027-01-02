"""The automations of the solar page: decisions that change the inverters' settings, or send an alert.

One is a tree of questions about the readings, each with a yes and a no, that ends in something
to do. It is made on the page (web/src/core/flow.ts, which has the same
rules so that it can show what one would do) and runs here, for every inverter by itself.

It acts once, when the answer has stayed the same for `wait` minutes, and not again until the
answer changes. So what you change by hand stays until then. What the inverter did not take is
tried again, less and less often. Without a reading that it needs, or with an old one, it does
nothing.

Standard library only.
"""

import json
import math
import os
import threading
import time

import predict

OWN = {"charge": "battery_{}/state_of_charge", "solarPower": "inverter_{}/pv_power",
       "loadPower": "inverter_{}/load_power", "gridVolts": "inverter_{}/grid_voltage"}
HOUSE = {"mainVolts": ("meters/mains", "meter_volts"), "mainPower": ("meters/mains", "meter_power"),
         "heavyPower": ("meters/cookers", "meter_power")}
ASKS = (*OWN, *HOUSE, "hour", "daylight", *predict.ASKS)
# Not at what charge the inverter switches off: a safe shutdown of servers may count on that one.
SETTINGS = ("output_source_priority", "charger_source_priority", "to_grid_battery_capacity", "back_to_battery_capacity")
FRESH = {"own": 60, "house": 180}  # seconds; an inverter is read every 5, a meter sent every 60
EVERY = 5
AGAIN = 300  # seconds at least between two tries at one setting, whatever the answer does meanwhile
SLOWEST = 3600  # it doubles with every try that fails, up to this
REPEAT = 1800  # seconds at least between two of the same alert
PER_DAY = 12  # changes of one setting of one inverter: more is a flow that goes to and fro
KEEP = 200  # lines of the log


class Wrong(Exception):
    """What is wrong with what was sent, for whoever sent it."""


def need(true, message):
    if not true:
        raise Wrong(message)


def text(value, most, what):
    need(isinstance(value, str) and 0 < len(value.strip()) <= most, f"{what} must be 1 to {most} characters.")
    return value


def clean_step(step, seen, depth=0):
    """The step with only what belongs in it. Raises Wrong."""
    need(isinstance(step, dict) and depth <= 8, "An automation is not understood.")
    name = text(step.get("id"), 40, "An id")
    need(name not in seen and len(seen) < 60, "An automation has too many steps, or one twice.")
    seen.add(name)
    if "ask" in step:
        value = step.get("value")
        need(step["ask"] in ASKS and step.get("op") in ("above", "below"), "A question is not understood.")
        need(type(value) in (int, float) and math.isfinite(value), "A question has no number.")
        return {"id": name, "ask": step["ask"], "op": step["op"], "value": value,
                "yes": clean_step(step.get("yes"), seen, depth + 1), "no": clean_step(step.get("no"), seen, depth + 1)}
    if step.get("do") == "nothing":
        return {"id": name, "do": "nothing"}
    if step.get("do") == "alert":
        return {"id": name, "do": "alert", "text": text(step.get("text"), 140, "The message of an alert")}
    need(step.get("do") == "set" and step.get("setting") in SETTINGS, "An automation cannot change that setting.")
    return {"id": name, "do": "set", "setting": step["setting"], "to": text(step.get("to"), 40, "A value")}


def clean(flows):
    """The list with only what belongs in it. Raises Wrong."""
    need(isinstance(flows, list) and len(flows) <= 30, "At most 30 automations.")
    found, ids = [], set()
    for flow in flows:
        need(isinstance(flow, dict), "An automation is not understood.")
        scope, wait, name = flow.get("scope"), flow.get("wait"), text(flow.get("name"), 60, "A name")
        need(scope == "each" or type(scope) is int and 1 <= scope <= 99, f"“{name}” is for no inverter.")
        need(type(wait) is int and 0 <= wait <= 240, f"“{name}” must wait 0 to 240 minutes.")
        need(type(flow.get("on")) is bool, f"“{name}” is neither on nor off.")
        key = text(flow.get("id"), 40, "An id")
        need(key not in ids, "Two automations have the same id.")
        ids.add(key)
        found.append({"id": key, "name": name, "scope": scope, "wait": wait, "on": flow["on"], "root": clean_step(flow.get("root"), set())})
    return found


def acts(step):
    """Everything it can end in."""
    return [*acts(step["yes"]), *acts(step["no"])] if "ask" in step else [step]


def asks(step):
    """Everything it can ask for."""
    return {step["ask"], *asks(step["yes"]), *asks(step["no"])} if "ask" in step else set()


def inverters(flow, known):
    return [n for n in known if flow["scope"] in ("each", n)]


def check_together(flows, known, allowed, solar=()):
    """Raises Wrong for one that is on and can never work, or that works against another.
    allowed: inverter, setting, value -> whether the inverter takes it.
    solar: the inverters whose solar still to come can be known."""
    owner = {}
    for flow in (f for f in flows if f["on"]):
        if asks(flow["root"]) & set(predict.ASKS):
            for n in inverters(flow, known):
                need(n in solar, f"“{flow['name']}”: the solar still to come is not known for inverter {n}. The service needs HISTORY and SITE for that.")
        for act in (a for a in acts(flow["root"]) if a["do"] == "set"):
            for n in inverters(flow, known):
                need(allowed(n, act["setting"], act["to"]), f"“{flow['name']}”: inverter {n} does not take {act['to']} for {act['setting']}.")
                other = owner.setdefault((n, act["setting"]), flow)
                need(other is flow, f"“{other['name']}” already changes {act['setting']} on inverter {n}. Turn one off, or make them one.")


def walk(step, values):
    """Where it ends, or None when a reading is missing."""
    while "ask" in step:
        now = values.get(step["ask"])
        if now is None:
            return None
        yes = now > 0 if step["ask"] == "daylight" else now >= step["value"] if step["op"] == "above" else now < step["value"]
        step = step["yes"] if yes else step["no"]
    return step


def sun(noon, lat, lon):
    """Sunrise and sunset of the day with this local noon, as web/src/core/time.ts has them."""
    rad, j0, unix = math.pi / 180, 2451545, 2440587.5
    js = j0 + .0009 + round(noon / 86400 + unix - j0 + lon / 360) - lon / 360
    m = (357.5291 + .98560028 * (js - j0)) % 360 * rad
    c = 1.9148 * math.sin(m) + .02 * math.sin(2 * m) + .0003 * math.sin(3 * m)
    l = (m / rad + 102.9372 + c + 180) % 360 * rad
    transit = js + .0053 * math.sin(m) - .0069 * math.sin(2 * l)
    dec = math.asin(math.sin(l) * math.sin(23.44 * rad))
    cos = (math.sin(-.83 * rad) - math.sin(lat * rad) * math.sin(dec)) / (math.cos(lat * rad) * math.cos(dec))
    half = math.acos(min(1, max(-1, cos))) / rad / 360
    return (transit - half - unix) * 86400, (transit + half - unix) * 86400


def write_whole(path, kept):
    """As JSON, and never half of it: the old file stays until the new one is on the disk."""
    with open(f"{path}.new", "w", encoding="utf-8") as file:
        json.dump(kept, file, ensure_ascii=False)
        file.flush()
        os.fsync(file.fileno())
    os.replace(f"{path}.new", path)


class Readings:
    """The last of every reading, and when it came."""

    def __init__(self, prefix="solar_assistant", place=None, solar=None):
        """solar: a predict.Solar, when the days before can be read."""
        self.prefix, self.place, self.solar = prefix, place, solar
        self.lock, self.heard = threading.Lock(), {}

    def topics(self):
        return [*(f"{self.prefix}/+/{topic.split('/')[1]}/state" for topic in OWN.values()), *sorted({topic for topic, _ in HOUSE.values()})]

    def hear(self, topic, payload, now=None):
        """Not for a retained message: nobody knows how old that is."""
        now = time.time() if now is None else now
        with self.lock:
            if topic.startswith("meters/"):
                try:
                    found = json.loads(payload)
                except ValueError:
                    found = None
                for name, value in (found.items() if isinstance(found, dict) else ()):
                    if type(value) in (int, float) and math.isfinite(value):
                        self.heard[topic, name] = value, now
            elif topic.startswith(f"{self.prefix}/") and topic.endswith("/state"):
                try:
                    value = float(payload)
                except ValueError:
                    value = math.nan
                key = topic[len(self.prefix) + 1:-len("/state")]
                if math.isfinite(value):
                    self.heard[key] = value, now
                else:
                    self.heard.pop(key, None)

    def last(self, key):
        """The value and when it came, however old."""
        with self.lock:
            return self.heard.get(key, (None, 0))

    def values(self, inverter, now):
        def get(key, kind):
            value, at = self.heard.get(key, (None, 0))
            return value if now - at <= FRESH[kind] else None

        with self.lock:
            found = {name: get(topic.format(inverter), "own") for name, topic in OWN.items()}
            found |= {name: get(key, "house") for name, key in HOUSE.items()}
        local = time.localtime(now)
        found["hour"] = local.tm_hour + local.tm_min / 60
        if self.place:
            noon = now - (local.tm_hour * 3600 + local.tm_min * 60 + local.tm_sec) + 43200
            rise, down = sun(noon, *self.place)
            found["daylight"] = int(rise <= now < down)
        if self.solar and found["solarPower"] is not None:  # nothing to expect of an inverter that is silent now
            found |= self.solar.values(inverter, now)
        return {name: value for name, value in found.items() if value is not None}


class Store:
    """The automations, what each has settled on, and what was done. In one file."""

    def __init__(self, path, first=None):
        """first: what to start with, while there is no file."""
        self.path, self.lock = path, threading.RLock()
        self.version, self.flows, self.log, self.settled = 1, [], [], {}
        self.tries = {}  # setting of an inverter, or alert of a flow -> see tried()
        self.unsaved = None  # why the file is behind
        try:
            with open(path, encoding="utf-8") as file:
                kept = json.load(file)
            self.version, self.flows = int(kept["version"]), clean(kept["flows"])
            self.log, self.settled, self.tries = list(kept["log"]), dict(kept["settled"]), dict(kept.get("tries", {}))
        except FileNotFoundError:
            self.flows = clean(first or [])
        except (ValueError, KeyError, TypeError, Wrong) as exc:
            # Never guess at what may change an inverter. The file stays for a look.
            os.replace(path, f"{path}.broken")
            print(f"automations: the file is broken, starting without any: {exc!r}", flush=True)

    def write(self, **new):
        """The file, with `new` in place of what is in memory."""
        kept = {name: getattr(self, name) for name in ("version", "flows", "log", "settled", "tries")} | new
        write_whole(self.path, kept)
        self.unsaved = None
        return kept

    def remember(self):
        """What was done. A full disk must not stop the automations, nor make them forget their limits:
        those go on from memory."""
        try:
            self.write()
        except OSError as exc:
            self.unsaved = str(exc)
            print(f"automations: not saved: {exc}", flush=True)

    def show(self):
        with self.lock:
            return {"version": self.version, "flows": self.flows, "log": self.log[-50:][::-1]}

    def replace(self, version, flows):
        """Raises OSError when they cannot be kept. The old ones then stay, here and in the file."""
        with self.lock:
            need(version == self.version, "The automations were changed somewhere else. Load the page again.")
            before = {f["id"]: f for f in self.flows}
            same = {f["id"] for f in flows if before.get(f["id"]) and all(f[k] == before[f["id"]][k] for k in ("on", "scope", "wait", "root"))}
            kept = self.write(
                version=self.version + 1, flows=flows,
                settled={key: end for key, end in self.settled.items() if key.rpartition(":")[0] in same},
                # Someone has looked at it: no more waiting for what failed, but the limits stay.
                tries={key: {**tried, "fails": 0, "why": None} for key, tried in self.tries.items() if tried["flow"] is None or tried["flow"] in same})
            self.version, self.flows, self.settled, self.tries = (kept[name] for name in ("version", "flows", "settled", "tries"))

    def settle(self, flow, inverter, end):
        """Only if it is still the flow that decided it."""
        with self.lock:
            if flow in self.flows:
                self.settled[f"{flow['id']}:{inverter}"] = end
                self.remember()

    def tried(self, key):
        """flow: whose alert it is, None for a setting. at: the last try. fails: in a row. why: the last
        reason that was told. done: when it worked, within a day."""
        with self.lock:
            return self.tries.get(key, {"flow": None, "at": None, "fails": 0, "why": None, "done": []})

    def begin(self, key, flow, inverter, now, alert=False):
        """Just before a try. False when the flow was changed or turned off meanwhile.

        It counts as failed until it is known to have worked, and from here on nothing is settled:
        a change can have reached the inverter although nobody heard so."""
        with self.lock:
            if flow not in self.flows:
                return False
            tried = self.tried(key)
            self.tries[key] = {**tried, "flow": flow["id"] if alert else None, "at": now, "fails": tried["fails"] + 1}
            self.settled.pop(f"{flow['id']}:{inverter}", None)
            self.remember()
            return True

    def worked(self, key, now, line):
        with self.lock:
            tried = self.tried(key)
            if key in self.tries:
                self.tries[key] = {**tried, "fails": 0, "why": None, "done": [*(at for at in tried["done"] if now - at < 86400), now]}
            self.note(**line, ok=True)

    def failed(self, key, line, why):
        """True when this reason is new, and so worth telling."""
        with self.lock:
            tried = self.tried(key)
            if tried["why"] == why:
                return False
            self.tries[key] = {**tried, "why": why}
            self.note(**line, ok=False, error=why)
            return True

    def note(self, **line):
        with self.lock:
            self.log = [*self.log, line][-KEEP:]
            self.remember()


class Engine:
    def __init__(self, store, readings, known, current, change, tell):
        """known: -> the inverters there are. current: inverter, setting -> what it is now, or None.
        change: inverter, setting, value, who; returns once the inverter reports it, or raises.
        tell: title, message, urgent; raises when it could not be sent."""
        self.store, self.readings, self.known = store, readings, known
        self.current, self.change, self.tell = current, change, tell
        self.state = {}  # flow id, inverter -> root, end id, since
        self.warned = False  # that nothing can be saved

    def tick(self, now=None):
        """now: for the tests. A change can take a minute, so each decision otherwise looks at the clock itself."""
        with self.store.lock:
            flows = [f for f in self.store.flows if f["on"]]
        on = {f["id"] for f in flows}
        self.state = {key: state for key, state in self.state.items() if key[0] in on}  # turned on again, it waits again
        for flow in flows:
            for inverter in inverters(flow, self.known()):
                self.decide(flow, inverter, time.time() if now is None else now)
        self.warn()

    def warn(self):
        if self.store.unsaved and not self.warned:
            self.warned = self.say("Automations are not saved", f"They still run, but forget what they did at a restart: {self.store.unsaved}", False)
        elif not self.store.unsaved:
            self.warned = False

    def decide(self, flow, inverter, now):
        key, end = (flow["id"], inverter), walk(flow["root"], self.readings.values(inverter, now))
        state = self.state.get(key)
        if end is None:
            self.state.pop(key, None)  # the wait starts again
            return
        if state is None or state[:2] != (flow["root"], end["id"]):
            state = self.state[key] = flow["root"], end["id"], now
        if end["id"] == self.store.settled.get(f"{flow['id']}:{inverter}") or now - state[2] < flow["wait"] * 60:
            return
        if end["do"] == "nothing" or (self.alert if end["do"] == "alert" else self.set)(flow, inverter, end, now):
            self.store.settle(flow, inverter, end["id"])

    # Both return whether it is done. Otherwise it is tried again.

    def alert(self, flow, inverter, end, now):
        key = f"alert:{flow['id']}:{inverter}:{end['id']}"
        tried = self.store.tried(key)
        if self.within(AGAIN if tried["fails"] else REPEAT, tried, now) or not self.store.begin(key, flow, inverter, now, alert=True):
            return False
        line = {"at": int(now), "flow": flow["name"], "inverter": inverter, "do": "alert", "text": end["text"]}
        try:
            self.tell(f"{flow['name']}, inverter {inverter}", end["text"], True)
        except Exception as exc:
            self.store.failed(key, line, str(exc))
            return False
        self.store.worked(key, now, line)
        return True

    def set(self, flow, inverter, end, now):
        setting, to = end["setting"], end["to"]
        key = f"set:{inverter}:{setting}"
        tried = self.store.tried(key)
        if self.within(AGAIN, tried, now):
            return False  # also when it seems to be so already: what it reports may be from before the last try
        was = self.current(inverter, setting)
        if was == to:
            return True
        if self.within(min(AGAIN * 2 ** min(max(tried["fails"] - 1, 0), 10), SLOWEST), tried, now):
            return False
        line = {"at": int(now), "flow": flow["name"], "inverter": inverter, "do": "set", "setting": setting, "to": to, "was": was}
        if sum(now - at < 86400 for at in tried["done"]) >= PER_DAY:
            return self.failed(key, line, f"It was changed {PER_DAY} times in a day. Leave more room between the numbers.")
        if not self.store.begin(key, flow, inverter, now):
            return False
        try:
            self.change(inverter, setting, to, f"automation {flow['name']}")
        except Exception as exc:
            return self.failed(key, line, str(exc))
        self.store.worked(key, now, line)
        return True

    @staticmethod
    def within(seconds, tried, now):
        """Whether the last try is less than this ago. One from the future is a clock that was put right."""
        return tried["at"] is not None and 0 <= now - tried["at"] < seconds

    def failed(self, key, line, why):
        """Said once for every reason, and not at each try."""
        if self.store.failed(key, line, why):
            self.say(f"{line['flow']} did not work", f"Inverter {line['inverter']}, {line['setting']} to {line['to']}: {why}", False)
        return False

    def say(self, *words):
        try:
            self.tell(*words)
            return True
        except Exception as exc:
            print(f"automations: {exc}", flush=True)
            return False

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as exc:  # one bad round must not end them all
                print(f"automations: {exc!r}", flush=True)
            time.sleep(EVERY)
