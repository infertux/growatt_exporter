"""solar_settings.py, with a broker and an inverter made here."""

import contextlib
import io
import json
import socket
import struct
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import solar_settings as ss  # noqa: E402

ORIGIN = "https://sun.example"
OUTPUT, CHARGER, TO_GRID = "output_source_priority", "charger_source_priority", "to_grid_battery_capacity"


def packet(header, body):
    size, length = len(body), b""
    while True:
        size, digit = size >> 7, size & 0x7F
        length += bytes([digit | (0x80 if size else 0)])
        if not size:
            return bytes([header]) + length + body


def message(topic, value, header=0x31):
    return packet(header, ss.Broker.text(topic) + value.encode())


def retained():
    options = {OUTPUT: ["Solar first", "Utility first"], CHARGER: ["Solar first", "Solar only"]}
    yield "solar_assistant/status", "online"
    yield "solar_assistant/inverter_2/status", "online"
    for n in (1, 2):
        for name, names in options.items():
            yield f"homeassistant/select/solar_assistant_inverter_{n}_{name}/config", json.dumps({"options": names})
            yield f"solar_assistant/inverter_{n}/{name}/state", "Solar first"
    yield f"homeassistant/number/solar_assistant_inverter_2_{TO_GRID}/config", json.dumps({"min": 10, "max": 80})
    yield f"solar_assistant/inverter_2/{TO_GRID}/state", "30"
    yield "homeassistant/select/solar_assistant_inverter_2_battery_type/config", json.dumps({"options": ["AGM"]})
    yield "homeassistant/select/other_thing/config", "not json"


class FakeBroker(threading.Thread):
    """Keeps what was published, and does what an inverter would: `obey` says how."""

    def __init__(self, accept=0):
        super().__init__(daemon=True)
        self.accept, self.asked, self.subscribed, self.sock = accept, [], b"", None
        self.obey = lambda topic, value: [(topic.replace("/set", "/state"), value)]
        self.server = socket.create_server(("127.0.0.1", 0))
        self.start()

    def run(self):
        with contextlib.suppress(OSError):
            while True:
                self.sock = self.server.accept()[0]
                with contextlib.suppress(OSError):
                    self.serve()

    def serve(self):
        reader = ss.Broker(None, None, None, "", "")
        while data := self.sock.recv(65536):
            reader.buffer += data
            while (found := reader.packet()) is not None:
                kind, body = found
                if kind == 0x10:
                    self.sock.sendall(packet(0x20, bytes([0, self.accept])))
                elif kind == 0x82:
                    self.subscribed = body
                    self.sock.sendall(packet(0x90, body[:2] + b"\0") + b"".join(message(*m) for m in retained()))
                elif kind == 0xC0:
                    self.sock.sendall(packet(0xD0, b""))
                elif kind & 0xF0 == 0x30:
                    size = struct.unpack(">H", body[:2])[0]
                    topic, value = body[2:2 + size].decode(), body[2 + size:].decode()
                    self.asked.append((kind, topic, value))
                    for m in self.obey(topic, value):
                        self.sock.sendall(message(*m, header=0x30))


class Service(unittest.TestCase):
    def setUp(self):
        quiet = contextlib.redirect_stdout(io.StringIO())
        self.out = quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        self.broker = FakeBroker()
        self.addCleanup(self.broker.server.close)
        self.house = ss.House()
        self.link = link = ss.Broker(self.house, *self.broker.server.getsockname(), "u", "p")
        threading.Thread(target=link.run, daemon=True).start()
        server = ThreadingHTTPServer(("127.0.0.1", 0), ss.Settings(self.house, link, ORIGIN, wait=1).handler())
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_address[1]}"
        self.until(lambda: self.house.show()["inverters"].get("2", {}).get("settings", [])[2:])

    def until(self, true):
        deadline = time.monotonic() + 5
        while not true():
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.01)

    def call(self, path, body=None, **headers):
        """(status, answer). Signed in and from the page, unless the headers say otherwise."""
        headers = {"Origin": ORIGIN, "Content-Type": "application/json", "X-authentik-username": "me", **headers}
        data = None if body is None else body if isinstance(body, bytes) else json.dumps(body).encode()
        ask = urllib.request.Request(self.url + path, data, {k.replace("_", "-"): v for k, v in headers.items() if v is not None})
        try:
            with urllib.request.urlopen(ask, timeout=5) as reply:
                return reply.status, json.load(reply)
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, json.load(exc)

    def change(self, inverter=2, setting=CHARGER, value="Solar only", **headers):
        return self.call("/settings/change", {"inverter": inverter, "setting": setting, "value": value}, **headers)

    def test_anyone_sees_what_can_be_changed(self):
        status, found = self.call("/settings", **{"X-authentik-username": None})
        self.assertEqual(status, 200)
        self.assertEqual(found["inverters"]["2"], {"online": True, "settings": [
            {"name": OUTPUT, "value": "Solar first", "options": ["Solar first", "Utility first"]},
            {"name": CHARGER, "value": "Solar first", "options": ["Solar first", "Solar only"]},
            {"name": TO_GRID, "value": "30", "min": 10, "max": 80}]})
        self.assertEqual(len(found["inverters"]["1"]["settings"]), 2)

    def test_change(self):
        self.assertEqual(self.change(), (200, {"value": "Solar only"}))
        self.assertEqual(self.change(setting=TO_GRID, value="40"), (200, {"value": "40"}))
        # Not retained: the bridge ignores a retained command, and it would come back after a restart.
        self.assertEqual(self.broker.asked, [(0x30, f"solar_assistant/inverter_2/{CHARGER}/set", "Solar only"),
                                             (0x30, f"solar_assistant/inverter_2/{TO_GRID}/set", "40")])
        self.assertIn("'me': inverter 2 charger_source_priority to 'Solar only', was 'Solar first'", self.out.getvalue())

    def test_only_signed_in_and_only_from_the_page(self):
        self.assertEqual(self.call("/settings/change"), (200, {"user": "me"}))
        self.assertEqual(self.call("/settings/change", **{"X-authentik-username": None})[0], 401)
        for status, headers in ((401, {"X-authentik-username": None}), (403, {"Origin": "https://evil.example"}), (403, {"Origin": None}),
                                (403, {"Content_Type": "text/plain", "Content-Type": None})):
            with self.subTest(headers):
                self.assertEqual(self.change(**headers)[0], status)
        self.assertEqual(self.call("/settings", {"inverter": 2, "setting": CHARGER, "value": "Solar only"})[0], 404)
        self.assertEqual(self.broker.asked, [])

    def test_nothing_else_can_be_asked(self):
        for wrong in ({"inverter": 3}, {"inverter": "2"}, {"inverter": True}, {"setting": "battery_type", "value": "AGM"},
                      {"setting": "x/set#"}, {"value": "Utility first"}, {"value": 1}, {"setting": None},
                      *({"setting": TO_GRID, "value": value} for value in ("9", "81", "", "4\n", "\u0664\u0660", "040 "))):
            with self.subTest(wrong):
                self.assertEqual(self.change(**wrong)[0], 400)
        for body in (b"", b"[]", b"x", b"{}", b" " * 10000):
            self.assertEqual(self.call("/settings/change", body)[0], 400)
        self.assertEqual(self.broker.asked, [])

    def test_a_refusal_is_passed_on(self):
        self.broker.obey = lambda topic, value: [
            ("solar_assistant/inverter_2/setting_failed", json.dumps({"setting": TO_GRID, "reason": "too low"})),
            (f"solar_assistant/inverter_2/{TO_GRID}/state", "30")]
        self.assertEqual(self.change(setting=TO_GRID, value="12"), (409, {"error": "The inverter was not changed: too low"}))

    def test_an_older_report_is_not_taken_for_the_answer(self):
        self.broker.obey = lambda topic, value: [
            (f"solar_assistant/inverter_1/{CHARGER}/state", value), (f"solar_assistant/inverter_2/{CHARGER}/state", "Solar first")]
        status, found = self.change()
        self.assertEqual((status, found["error"]), (504, "The inverter did not confirm it. It reports Solar first."))

    def test_an_inverter_that_is_away_is_not_asked(self):
        self.house.hear("solar_assistant/inverter_2/status", "offline")
        self.assertEqual(self.change()[0], 503)
        self.assertEqual(self.change(inverter=1)[0], 200)

    def test_a_lost_broker(self):
        self.broker.obey = lambda topic, value: self.broker.sock.shutdown(socket.SHUT_RDWR) or []
        self.assertEqual(self.change()[0], 503)
        self.assertEqual(self.call("/settings")[1]["inverters"], {})  # not the last it heard
        self.assertEqual(self.call("/healthz")[0], 200)

    def test_one_at_a_time(self):
        go = threading.Event()
        self.broker.obey = lambda topic, value: go.wait(0.9) and [(topic.replace("/set", "/state"), value)] or []
        first = []
        waiting = threading.Thread(target=lambda: first.append(self.change()))
        waiting.start()
        self.until(lambda: self.broker.asked)
        self.assertEqual(self.change(setting=OUTPUT, value="Utility first")[0], 409)
        go.set()
        waiting.join(5)
        self.assertEqual(first, [(200, {"value": "Solar only"})])

    def test_an_unknown_mode_has_no_value(self):
        self.house.hear(f"solar_assistant/inverter_2/{OUTPUT}/state", "None")
        self.assertIsNone(self.house.show()["inverters"]["2"]["settings"][0]["value"])


if __name__ == "__main__":
    unittest.main()
