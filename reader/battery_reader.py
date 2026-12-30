#!/usr/bin/env python3
"""Read each SRNE battery over USB and serve the readings to Prometheus.

Runs next to inverter_bridge.py. The inverter sees the batteries as one. This sees each of them: its
share of the current, its cells and its temperatures.

Read only: request() can build one command, 0x42, "get analog data", and
modbus_request() one, function 3, "read registers".

Not over MQTT, on purpose. A house may shut servers down on what it reads there, so a
second set of battery readings stays off the broker.

  battery_reader.py --once   print the readings once and exit
  battery_reader.py          serve them forever

Several cables, each with batteries of its own, are read side by side. The packs are
numbered through, in the order of the cables: 1 and 2 on the first, 3 on the next.

One cable is enough for both SR-EOS02B-24: they are linked BAT-OUT to BAT-IN, and
the one with the cable answers for the other. Protocol: 9600 8N1, ASCII frames in
the style of Pace. The fields were worked out from the answers and checked against
the inverter on 2026-12-28: charge within a point, current within 4% discharging and
9% charging. Positive current is charging.

The SR-EOS08B-24 (280 Ah) does not answer that. It speaks Modbus RTU at 9600 8N1, and
its electronics call themselves BM24100: --protocol modbus. Its registers were read on 2026-12-30 with the
battery at rest, so the sign of its current is still to be checked under load.

Standard library only.
"""

import argparse
import os
import select
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

GET_ANALOG = 0x42


class BatteryError(Exception):
    pass


def checksum(text):
    return -sum(text.encode()) & 0xFFFF


def length_field(count):
    """The number of characters that follow, behind a check digit of its own."""
    return (-sum(int(digit, 16) for digit in f"{count:03X}") & 0xF) << 12 | count


def request(pack):
    body = f"250046{GET_ANALOG:02X}{length_field(2):04X}{pack:02X}"
    return f"~{body}{checksum(body):04X}\r".encode()


def parse_response(frame, pack):
    """Metric name -> number, or a list of numbers for the cells and temperatures."""
    try:
        text = frame.decode("ascii")
        if text[:1] != "~" or text[-1:] != "\r" or len(text) < 18:
            raise BatteryError(f"incomplete answer ({len(frame)} bytes)")
        body, check = text[1:-5], int(text[-5:-1], 16)
        if checksum(body) != check:
            raise BatteryError("bad checksum")
        if body[6:8] != "00":
            raise BatteryError(f"refused, code {body[6:8]}")
        if int(body[8:12], 16) != length_field(len(body) - 12):
            raise BatteryError("wrong length")
        data = bytes.fromhex(body[12:])
    except ValueError as exc:  # UnicodeDecodeError is one too
        raise BatteryError("garbled answer") from exc

    at = 0

    def take(size, signed=False):
        nonlocal at
        if at + size > len(data):
            raise BatteryError("answer too short for its fields")
        at += size
        return int.from_bytes(data[at - size:at], "big", signed=signed)

    take(1)
    if (answered := take(1)) != pack:
        raise BatteryError(f"answer from battery {answered}")
    cells = [take(2) / 1000 for _ in range(take(1))]
    temperatures = [take(2, True) / 10 for _ in range(take(1))]
    current, voltage, remaining = take(2, True) / 100, take(2) / 100, take(2) / 100
    take(1)  # how many fields follow
    full, cycles, design, charge = take(2) / 100, take(2), take(2) / 100, take(2)
    if charge > 100 or not cells:
        raise BatteryError(f"{charge}% and {len(cells)} cells make no sense")
    return {
        "voltage": voltage,
        "current": current,
        "power": round(voltage * current, 1),
        "state_of_charge": charge,
        "remaining_ah": remaining,
        "full_ah": full,
        "design_ah": design,
        "cycles": cycles,
        "cell_voltage": cells,
        "temperature": temperatures,
    }


MODBUS_REGISTERS = 37  # 0 to 36


def crc16(data):
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = crc >> 1 ^ 0xA001 if crc & 1 else crc >> 1
    return crc.to_bytes(2, "little")


def modbus_request(address):
    body = bytes([address, 3, 0, 0, 0, MODBUS_REGISTERS])
    return body + crc16(body)


def modbus_complete(frame):
    """A refusal is five bytes long. Any byte may occur inside an answer, so only its length ends it."""
    return len(frame) >= (5 if len(frame) > 1 and frame[1] & 0x80 else 5 + 2 * MODBUS_REGISTERS)


def parse_modbus(frame, address):
    """The same names and units as parse_response."""
    if len(frame) < 5:
        raise BatteryError(f"incomplete answer ({len(frame)} bytes)")
    if crc16(frame[:-2]) != frame[-2:]:
        raise BatteryError("bad checksum")
    if frame[0] != address:
        raise BatteryError(f"answer from battery {frame[0]}")
    if frame[1] != 3:
        raise BatteryError(f"refused, code {frame[2]:02X}")
    if frame[2] != 2 * MODBUS_REGISTERS or len(frame) != 5 + frame[2]:
        raise BatteryError("wrong length")

    def number(register, signed=False):
        return int.from_bytes(frame[3 + 2 * register:5 + 2 * register], "big", signed=signed)

    # Room for 16 cells; those it does not have are 0.
    cells = [number(r) / 1000 for r in range(15, 31) if number(r)]
    current, voltage, charge = number(0, True) / 100, number(1) / 100, number(2)
    if charge > 100 or not cells:
        raise BatteryError(f"{charge}% and {len(cells)} cells make no sense")
    return {
        "voltage": voltage,
        "current": current,
        "power": round(voltage * current, 1),
        "state_of_charge": charge,
        "remaining_ah": number(4) / 100,
        "full_ah": number(5) / 100,
        "design_ah": number(6) / 100,
        "cycles": number(7),
        "cell_voltage": cells,
        "temperature": [number(r, True) / 10 for r in range(31, 37)],
    }


def pace_complete(frame):
    return frame.endswith(b"\r")


PROTOCOLS = {  # name -> how to ask, when the answer is complete, how to read it
    "pace": (request, pace_complete, parse_response),
    "modbus": (modbus_request, modbus_complete, parse_modbus),
}


class Port:
    """The serial line: 9600 baud, 8N1, raw."""

    def __init__(self, path):
        import termios  # Linux only; imported here so the tests load anywhere

        self.termios = termios
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            attrs = termios.tcgetattr(self.fd)
            attrs[0] = attrs[1] = attrs[3] = 0
            attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
            attrs[4] = attrs[5] = termios.B9600
            attrs[6][termios.VMIN] = attrs[6][termios.VTIME] = 0
            termios.tcsetattr(self.fd, termios.TCSANOW, attrs)
        except termios.error as exc:  # not an OSError
            os.close(self.fd)
            raise OSError(*exc.args) from exc

    def close(self):
        os.close(self.fd)

    def exchange(self, message, complete=pace_complete, timeout=1.5):
        try:
            self.termios.tcflush(self.fd, self.termios.TCIOFLUSH)
        except self.termios.error as exc:
            raise OSError(*exc.args) from exc
        os.write(self.fd, message)
        frame = b""
        deadline = time.monotonic() + timeout
        while not complete(frame) and (left := deadline - time.monotonic()) > 0:
            if select.select([self.fd], [], [], left)[0]:
                data = os.read(self.fd, 1024)
                if not data:
                    raise OSError("the cable is gone")
                frame += data
        return frame


def read(port, pack, protocol="pace", tries=3):
    ask, complete, parse = PROTOCOLS[protocol]
    for attempt in range(tries):
        try:
            return parse(port.exchange(ask(pack), complete), pack)
        except BatteryError:
            if attempt == tries - 1:
                raise


class Metrics:
    """The last readings of each battery, served on /metrics as battery_pack_*."""

    STALE = 60  # seconds after which old readings are withheld, not repeated
    LISTS = {"cell_voltage": "cell", "temperature": "sensor"}

    def __init__(self, packs):
        """packs: pack -> the inverter it is connected to."""
        self.lock = threading.Lock()
        self.inverters = dict(packs)
        self.readings = dict.fromkeys(packs)  # pack -> (when, values)

    def update(self, pack, values):
        with self.lock:
            self.readings[pack] = time.monotonic(), values

    def render(self):
        with self.lock:
            readings = dict(self.readings)
        # The inverter is not a label on the readings: that would start new series for the
        # batteries already in the store.
        samples = {"up": [], "info": [f'{{pack="{p}",inverter="{i}"}} 1' for p, i in self.inverters.items()]}
        for pack, reading in readings.items():
            fresh = reading is not None and time.monotonic() - reading[0] < self.STALE
            samples["up"].append(f'{{pack="{pack}"}} {int(fresh)}')
            for name, value in reading[1].items() if fresh else ():
                lines = samples.setdefault(name, [])
                if name in self.LISTS:
                    lines += [f'{{pack="{pack}",{self.LISTS[name]}="{i}"}} {v}' for i, v in enumerate(value, 1)]
                else:
                    lines.append(f'{{pack="{pack}"}} {value}')
        return "".join(f"# TYPE battery_pack_{name} gauge\n"
                       + "".join(f"battery_pack_{name}{line}\n" for line in lines)
                       for name, lines in samples.items())

    def serve(self, port, host="0.0.0.0"):
        metrics = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 10

            def do_GET(self):
                found = self.path == "/metrics"
                body = metrics.render().encode() if found else b"try /metrics\n"
                self.send_response(200 if found else 404)
                self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer((host, port), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server


class Reader:
    """One cable. Never gives up: it waits for a missing cable and a silent battery.

    `packs` is what the batteries on it are called: pack -> its number on this cable."""

    INTERVAL = 10  # seconds between readings

    def __init__(self, open_port, packs, metrics, name="serial port", protocol="pace"):
        self.open_port, self.packs, self.metrics, self.name, self.protocol = open_port, packs, metrics, name, protocol
        self.port = None
        self.said = {}

    def say(self, about, message):
        """Log a change, not the same fault every ten seconds."""
        if self.said.get(about) != message:
            self.said[about] = message
            print(f"{about}: {message}", flush=True)

    def step(self):
        try:
            if self.port is None:
                self.port = self.open_port()
                self.say(self.name, "open")
            for pack, address in self.packs.items():
                try:
                    self.metrics.update(pack, read(self.port, address, self.protocol))
                    self.say(f"battery {pack}", "reading")
                except BatteryError as exc:
                    self.say(f"battery {pack}", str(exc))
        except OSError as exc:
            self.say(self.name, str(exc))
            if self.port is not None:
                self.port.close()
                self.port = None

    def run(self):
        while True:
            started = time.monotonic()
            self.step()
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


def number_packs(cables, start=1):
    """[(path, packs, inverter)] -> [(path, {pack: its number on that cable})], {pack: inverter}"""
    numbered, inverters = [], {}
    for path, count, inverter in cables:
        first = start + len(inverters)
        numbered.append((path, {first + i: i + 1 for i in range(int(count))}))
        inverters.update(dict.fromkeys(numbered[-1][1], int(inverter)))
    return numbered, inverters


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cable", nargs=3, action="append", default=[], metavar=("PATH", "PACKS", "INVERTER"),
                        help="a cable, how many batteries are linked on it, and the inverter they are on; repeatable")
    parser.add_argument("--protocol", choices=PROTOCOLS, default="pace", help="what the batteries on these cables speak")
    parser.add_argument("--first-pack", type=int, default=1,
                        help="number of the first battery, when another reader has the ones before it")
    parser.add_argument("--metrics-port", type=int, default=9106)
    parser.add_argument("--once", action="store_true", help="print the readings once and exit")
    args = parser.parse_args(argv)
    cables, inverters = number_packs(args.cable, args.first_pack)

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    metrics = Metrics(inverters)
    if args.once:
        for path, packs in cables:
            port = Port(path)
            try:
                for pack, address in packs.items():
                    metrics.update(pack, read(port, address, args.protocol))
            finally:
                port.close()
        print(metrics.render(), end="")
        return 0
    metrics.serve(args.metrics_port)
    readers = [threading.Thread(target=Reader(lambda path=path: Port(path), packs, metrics, path, args.protocol).run, daemon=True)
               for path, packs in cables]
    for reader in readers:
        reader.start()
    while all(reader.is_alive() for reader in readers):
        time.sleep(5)
    return 1  # one crashed: systemd starts them all again


if __name__ == "__main__":
    sys.exit(main())
