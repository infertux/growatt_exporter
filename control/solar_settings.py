"""Lets the solar page change the inverters' everyday settings.

  GET  /settings          what each setting is, and what it can be. Open, like the page.
  GET  /settings/change   {"user": ...}: whether you are signed in. Behind your sign-in.
  POST /settings/change   {"inverter": 2, "setting": "...", "value": "..."}. Behind your sign-in.
                          Or {"automations": {"version": 3, "flows": [...]}}: all of them.
                          Or {"tokens": {"version": 3, "add": 50}}: see tokens.py.

It also runs the automations made on the page: automations.py. GET /settings has them, with what
they did. An alert goes to the topic sun/alert, for Home Assistant or anything else to send on.
And it counts down the prepaid units on the grid meter: tokens.py.
And it sends an alert when an inverter stops reporting: silence.py.

It asks over MQTT, as Home Assistant does, and answers only once the inverter itself reports
the new value. What can be changed, and to what, is decided by reader/inverter_bridge.py
(--control), which announces it to Home Assistant; that announcement is read here,
so the limits are written down once. NAMES narrows it further.

It has the broker's password, and trusts the user name it is sent: README.md says what has to
be in front of it. Standard library only.
"""

import json
import os
import re
import select
import signal
import socket
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves it out
import automations  # noqa: E402
import predict  # noqa: E402
import silence  # noqa: E402
import tokens  # noqa: E402

NAMES = ("output_source_priority", "charger_source_priority", "shutdown_battery_capacity",
         "to_grid_battery_capacity", "back_to_battery_capacity")
WAIT = 50  # seconds for the inverter to answer; ingress-nginx gives up after 60


class Failed(Exception):
    """An HTTP status, and what to tell whoever asked."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class House:
    """What the broker says about the inverters."""

    def __init__(self, prefix="solar_assistant", discovery="homeassistant", readings=None):
        self.prefix, self.discovery = prefix, discovery
        self.readings = readings or automations.Readings(prefix)
        self.changed = threading.Condition()
        self.names = "|".join(NAMES)
        self.forget()

    def forget(self):
        with self.changed:
            self.connected = False
            self.online, self.values, self.limits = {}, {}, {}
            self.answers = []  # (inverter, setting, value or None, reason), while someone waits

    def topics(self):
        return [*(f"{self.prefix}/+/{name}/state" for name in NAMES),
                f"{self.prefix}/status", f"{self.prefix}/+/status", f"{self.prefix}/+/setting_failed",
                *(f"{self.discovery}/{kind}/+/config" for kind in ("select", "number")), *self.readings.topics()]

    def hear(self, topic, text):
        prefix = re.escape(self.prefix)
        with self.changed:
            if topic == f"{self.prefix}/status":
                self.online[1] = text == "online"
            elif found := re.fullmatch(rf"{prefix}/inverter_(\d+)/status", topic):
                self.online[int(found[1])] = text == "online"
            elif found := re.fullmatch(rf"{prefix}/inverter_(\d+)/({self.names})/state", topic):
                inverter, value = int(found[1]), None if text == "None" else text
                self.values[inverter, found[2]] = value
                self.answers.append((inverter, found[2], value, None))
            elif found := re.fullmatch(rf"{prefix}/inverter_(\d+)/setting_failed", topic):
                answer = self.json(text)
                if isinstance(answer.get("setting"), str):
                    self.answers.append((int(found[1]), answer["setting"], None, str(answer.get("reason"))))
            elif found := re.fullmatch(rf"{re.escape(self.discovery)}/(select|number)/{prefix}_inverter_(\d+)_({self.names})/config", topic):
                self.limit((int(found[2]), found[3]), found[1], self.json(text))
            del self.answers[:-200]
            self.changed.notify_all()

    @staticmethod
    def json(text):
        try:
            found = json.loads(text)
        except ValueError:
            return {}
        return found if isinstance(found, dict) else {}

    def limit(self, key, kind, config):
        """An empty announcement takes the last one back."""
        self.limits.pop(key, None)
        options, low, high = config.get("options"), config.get("min"), config.get("max")
        if kind == "select" and isinstance(options, list) and options and all(isinstance(o, str) for o in options):
            self.limits[key] = {"options": options}
        elif kind == "number" and type(low) is int and type(high) is int and 0 <= low < high <= 100:
            self.limits[key] = {"min": low, "max": high}

    def show(self):
        with self.changed:
            inverters = {}
            for inverter, name in sorted(self.limits, key=lambda key: (key[0], NAMES.index(key[1]))):
                shown = inverters.setdefault(str(inverter), {"online": self.online.get(inverter, False), "settings": []})
                shown["settings"].append({"name": name, "value": self.values.get((inverter, name)), **self.limits[inverter, name]})
            return {"inverters": inverters}

    def known(self):
        with self.changed:
            return sorted({inverter for inverter, _ in self.limits})

    def current(self, inverter, name):
        with self.changed:
            return self.values.get((inverter, name))

    @staticmethod
    def fits(limit, value):
        if "options" in limit:
            return value in limit["options"]
        return bool(re.fullmatch(r"[0-9]{1,3}", value)) and limit["min"] <= int(value) <= limit["max"]

    def allowed(self, inverter, name, value):
        with self.changed:
            limit = self.limits.get((inverter, name))
            return limit is not None and self.fits(limit, value)

    def check(self, inverter, name, value):
        """Raises unless this may be asked for now."""
        with self.changed:
            if not self.connected:
                raise Failed(503, "The MQTT broker cannot be reached.")
            limit = self.limits.get((inverter, name))
            if limit is None:
                raise Failed(400, "That cannot be changed here.")
            if not self.fits(limit, value):
                raise Failed(400, "That value is not allowed.")
            if not self.online.get(inverter):
                raise Failed(503, "The inverter is not being read at the moment.")

    def wait(self, inverter, name, value, timeout):
        """Until the inverter reports `value`. Another value may still be from before it was asked."""
        deadline = time.monotonic() + timeout
        with self.changed:
            while True:
                while self.answers:
                    number, setting, found, reason = self.answers.pop(0)
                    if (number, setting) == (inverter, name):
                        if reason is not None:
                            raise Failed(409, f"The inverter was not changed: {reason}")
                        if found == value:
                            return
                if not self.connected:
                    raise Failed(503, "The connection was lost while asking. Look at what it is set to now.")
                if (left := deadline - time.monotonic()) <= 0:
                    raise Failed(504, f"The inverter did not confirm it. It reports {self.values.get((inverter, name)) or 'nothing'}.")
                self.changed.wait(left)


class Broker:
    """As much of MQTT 3.1.1 as this needs, as a guest: it has no will and retains nothing."""

    KEEPALIVE = 30

    def __init__(self, house, host, port, user, password):
        self.house, self.address, self.login = house, (host, port), (user, password)
        self.sock, self.buffer, self.sending = None, b"", threading.Lock()

    @staticmethod
    def text(value):
        data = value.encode()
        return struct.pack(">H", len(data)) + data

    def send(self, header, body=b""):
        size, length = len(body), b""
        while True:
            size, digit = size >> 7, size & 0x7F
            length += bytes([digit | (0x80 if size else 0)])
            if not size:
                break
        with self.sending:
            if self.sock is None:
                raise OSError("not connected")
            self.sock.sendall(bytes([header]) + length + body)

    def ask(self, inverter, name, value):
        try:
            self.send(0x30, self.text(f"{self.house.prefix}/inverter_{inverter}/{name}/set") + value.encode())
        except OSError as exc:
            raise Failed(503, "The MQTT broker cannot be reached.") from exc

    def tell(self, title, message, urgent):
        self.send(0x30, self.text("sun/alert") + json.dumps({"title": title, "message": message, "urgent": urgent}).encode())

    def packet(self):
        """Take one whole packet off the buffer, or None."""
        size = shift = 0
        for i in range(1, 5):
            if len(self.buffer) <= i:
                return None
            size |= (self.buffer[i] & 0x7F) << shift
            shift += 7
            if not self.buffer[i] & 0x80:
                break
        end = i + 1 + size
        if len(self.buffer) < end:
            return None
        found = self.buffer[0], self.buffer[i + 1:end]
        self.buffer = self.buffer[end:]
        return found

    def take(self, kind, body):
        if kind == 0x20:
            if body[1:2] != b"\0":
                raise ConnectionError(f"login refused ({body.hex()})")
            self.send(0x82, struct.pack(">H", 1) + b"".join(self.text(topic) + b"\0" for topic in self.house.topics()))
        elif kind == 0x90:
            if 0x80 in body[2:]:
                raise ConnectionError("the broker refused a topic")
            with self.house.changed:
                self.house.connected = True
            print("connected to the broker", flush=True)
        elif kind & 0xF0 == 0x30:  # all asked for at QoS 0, so there is no packet id
            size = struct.unpack(">H", body[:2])[0]
            topic, value = body[2:2 + size].decode("utf-8", "replace"), body[2 + size:].decode("utf-8", "replace")
            self.house.hear(topic, value)
            if not kind & 1:
                self.house.readings.hear(topic, value)

    def listen(self):
        """One connection, until it is lost."""
        self.buffer = b""
        sock = socket.create_connection(self.address, timeout=10)
        with self.sending:
            self.sock = sock
        try:
            self.send(0x10, self.text("MQTT") + bytes([4, 0b11000010]) + struct.pack(">H", self.KEEPALIVE)
                      + self.text(f"solar-settings-{os.urandom(4).hex()}") + self.text(self.login[0]) + self.text(self.login[1]))
            heard = pinged = time.monotonic()
            while True:
                now = time.monotonic()
                if now - heard > 2 * self.KEEPALIVE:
                    raise ConnectionError("the broker has gone quiet")
                if now - pinged > self.KEEPALIVE / 2:
                    self.send(0xC0)
                    pinged = now
                if select.select([sock], [], [], 5)[0]:
                    data = sock.recv(65536)
                    if not data:
                        raise ConnectionError("the broker closed the connection")
                    self.buffer += data
                    heard = time.monotonic()
                    while (packet := self.packet()) is not None:
                        self.take(*packet)
        finally:
            with self.sending:
                self.sock = None
            sock.close()
            self.house.forget()
            with self.house.changed:
                self.house.changed.notify_all()

    def run(self):
        while True:
            try:
                self.listen()
            except OSError as exc:
                print(f"broker: {exc}", flush=True)
            time.sleep(5)


class Settings:
    def __init__(self, house, broker, origin, wait=WAIT, store=None, tokens=None):
        self.house, self.broker, self.origin, self.timeout, self.store, self.tokens = house, broker, origin, wait, store, tokens
        self.busy = threading.Lock()

    def show(self):
        return {**self.house.show(), **({"automations": self.store.show()} if self.store else {}), **({"tokens": self.tokens.show()} if self.tokens else {})}

    def post(self, user, asked):
        if "tokens" in asked:
            return self.count(user, asked["tokens"])
        return self.automate(user, asked["automations"]) if "automations" in asked else self.change(user, asked)

    def count(self, user, asked):
        """What the grid meter shows, or what was bought for it."""
        if self.tokens is None:
            raise Failed(400, "Not understood.")
        try:
            self.tokens.change(asked)
        except automations.Wrong as exc:
            raise Failed(409, str(exc)) from exc
        except OSError as exc:
            print(f"{user!r}: tokens not saved: {exc}", flush=True)
            raise Failed(500, "The server could not save it, so nothing was changed. Its disk may be full.") from exc
        print(f"{user!r}: tokens {asked}", flush=True)
        return {"tokens": self.tokens.show()}

    def automate(self, user, asked):
        """Keep these automations in place of the ones there are."""
        if self.store is None or not isinstance(asked, dict):
            raise Failed(400, "Not understood.")
        try:
            flows, known = automations.clean(asked.get("flows")), self.house.known()
            if any(flow["on"] and not automations.inverters(flow, known) for flow in flows):
                raise Failed(503, "An inverter is not known at the moment, so what it takes cannot be checked. Try again in a minute.")
            automations.check_together(flows, known, self.house.allowed, self.house.readings.solar or ())
            self.store.replace(asked.get("version"), flows)
        except automations.Wrong as exc:
            raise Failed(409, str(exc)) from exc
        except OSError as exc:
            print(f"{user!r}: automations not saved: {exc}", flush=True)
            raise Failed(500, "The server could not save them, so the old ones still run. Its disk may be full.") from exc
        print(f"{user!r}: automations, on: {[flow['name'] for flow in flows if flow['on']]}", flush=True)
        return {"automations": self.store.show()}

    def change(self, user, asked):
        inverter, name, value = (asked.get(key) for key in ("inverter", "setting", "value"))
        if type(inverter) is not int or not isinstance(name, str) or not isinstance(value, str):
            raise Failed(400, "Say which inverter, setting and value.")
        self.house.check(inverter, name, value)
        if not self.busy.acquire(blocking=False):
            raise Failed(409, "Another setting is being changed. Try again in a moment.")
        what = f"{user!r}: inverter {inverter} {name} to {value!r}"
        try:
            with self.house.changed:
                before = self.house.values.get((inverter, name))
                self.house.answers.clear()
            self.broker.ask(inverter, name, value)
            self.house.wait(inverter, name, value, self.timeout)
        except Failed as exc:
            print(f"{what}: {exc}", flush=True)
            raise
        finally:
            self.busy.release()
        print(f"{what}, was {before!r}", flush=True)
        return {"value": value}

    def handler(self):
        settings = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 10

            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                self.wfile.write(data)

            def user(self):
                """Set by the proxy in front of this, from the sign-in, and only on /settings/change."""
                if not (user := self.headers.get("X-authentik-username")):
                    raise Failed(401, "Sign in first.")
                return user

            def asked(self):
                """A page of another site can send a form here with your sign-in, but not this."""
                if self.headers.get("Origin") != settings.origin or self.headers.get_content_type() != "application/json":
                    raise Failed(403, "Not from this page.")
                size = self.headers.get("Content-Length", "")
                if not re.fullmatch(r"[0-9]{1,5}", size):
                    raise Failed(400, "Too long.")
                try:
                    found = json.loads(self.rfile.read(int(size)))
                except ValueError:
                    found = None
                if not isinstance(found, dict):
                    raise Failed(400, "Not understood.")
                return found

            def answer(self, routes):
                try:
                    if self.path not in routes:
                        raise Failed(404, "Nothing here.")
                    status, body = 200, routes[self.path]()
                except Failed as exc:
                    status, body = exc.status, {"error": str(exc)}
                if status >= 400:
                    self.close_connection = True  # what it sent may not have been read
                self.reply(status, body)

            def do_GET(self):
                self.answer({"/settings": settings.show, "/settings/change": lambda: {"user": self.user()},
                             "/healthz": lambda: {}})

            def do_POST(self):
                self.answer({"/settings/change": lambda: settings.post(self.user(), self.asked())})

            def log_message(self, *_):
                pass

        return Handler


def main(env=os.environ):
    # As process 1 it would otherwise ignore this, and run on for 30 seconds beside the next one.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    place = tuple(float(x) for x in env["PLACE"].split(",")) if env.get("PLACE") else None
    house = House(readings=automations.Readings(place=place, solar=predict.start(env)))
    broker = Broker(house, env["MQTT_ADDRESS"], 1883, env["MQTT_USERNAME"], env["MQTT_PASSWORD"])
    store = automations.Store(env["AUTOMATIONS"], json.loads(Path(__file__).with_name("automations.json").read_text(encoding="utf-8")))
    units = tokens.Tokens(str(Path(env["AUTOMATIONS"]).with_name("tokens.json")), house.readings, broker.tell)
    watch = silence.Silence(str(Path(env["AUTOMATIONS"]).with_name("silence.json")), house.readings, lambda: house.connected, broker.tell)
    settings = Settings(house, broker, env["ORIGIN"], store=store, tokens=units)
    engine = automations.Engine(store, house.readings, house.known, house.current,
                                lambda inverter, setting, value, who: settings.change(who, {"inverter": inverter, "setting": setting, "value": value}), broker.tell)
    threading.Thread(target=broker.run, daemon=True).start()
    threading.Thread(target=engine.run, daemon=True).start()
    threading.Thread(target=units.run, daemon=True).start()
    threading.Thread(target=watch.run, daemon=True).start()
    server = ThreadingHTTPServer(("", 8080), settings.handler())
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
