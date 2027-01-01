#!/usr/bin/env python3
"""Read a Growatt SPF or SRNE inverter over USB and publish it like Solar Assistant did.

The inverter has one serial port and two readers corrupt each other, so this runs
in place of Solar Assistant.

--make srne reads an SRNE of one phase and one PV input, such as the HF2440S130-H.
Tried on that one: see "srne" below for what is still to be checked.

Same MQTT topics and value formats, so whatever reads Solar Assistant in Home Assistant
goes on unchanged. --metrics-port serves the same readings to Prometheus as inverter_*.

Read only unless started with --control. Then whoever may use the broker, such as Home
Assistant, can change output and charger source priority over Solar Assistant's /set topics,
and the three charges at which it changes over: WRITABLE and SRNE_WRITABLE. Nothing else can
be written: no battery voltage or type, as a bad value there reaches a lithium bank. What is
refused is said on inverter_1/setting_failed.

  inverter_bridge.py --dump   print every raw register once and exit
  inverter_bridge.py --once   print the decoded topics once and exit
  inverter_bridge.py          publish forever
  inverter_bridge.py --ask output "Utility first"
                              ask whoever has the inverter, over MQTT like Home
                              Assistant, and wait until it reports the change

Not published, because the inverter does not report them or their register is not
confirmed yet: weather and forecast, Pi health, generator charge current, power
saving, remote switch.

The kWh totals (total/*_energy) are summed here from the power readings, as Solar
Assistant summed them: the inverter counts neither what the house used nor what
came from the grid. They start at 0 with the program. Home Assistant
(total_increasing) and Prometheus (increase) both read a fall as a new count, so a
restart loses only what was used while it was down. /metrics also has the
inverter's own lifetime counters.

One program reads one inverter. For a second one in the same house run it again with
--number 2: it is then inverter_2, battery_2 and total_2 on every topic, and its own
device in Home Assistant, so what reads the first goes on doing so.

It announces its readings to Home Assistant itself, with Solar Assistant's unique
ids, so the entities stay the same and no longer need Solar Assistant to have run.
With --control it announces the settings it can change as well. The other settings are
published but not announced: Home Assistant holds them as selects and numbers that
cannot be written from here.

Standard library only. Protocol: "Growatt OffGrid SPF5000 Modbus RS485 RTU
Protocol" V0.11, in doc/GrowattModBusProtocol.pdf.
"""

import argparse
import json
import os
import select
import signal
import socket
import struct
import sys
import threading
import time
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

READ_HOLDING, READ_INPUT, WRITE_ONE = 3, 4, 6
BLOCK = 45  # a Growatt read may not cross a multiple of 45 registers


class ModbusError(Exception):
    pass


class Refused(ModbusError):
    """The inverter understood, and said no."""


def crc16(data):
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return struct.pack("<H", crc)


def request(function, start, count, unit=1):
    if function not in (READ_HOLDING, READ_INPUT):
        raise ValueError(f"function {function} is not a read")
    if not 1 <= count <= BLOCK:
        raise ValueError(f"cannot read {count} registers in one request")
    body = struct.pack(">BBHH", unit, function, start, count)
    return body + crc16(body)


def block_request(function, start, count):
    """For a Growatt, which wants a read to stay inside a block."""
    if start // BLOCK != (start + count - 1) // BLOCK:
        raise ValueError(f"cannot read {count} registers at {start} in one request")
    return request(function, start, count)


def parse_response(frame, function, count, unit=1):
    if len(frame) < 5:
        raise ModbusError(f"short answer ({len(frame)} bytes)")
    if crc16(frame[:-2]) != frame[-2:]:
        raise ModbusError("bad checksum")
    if frame[0] != unit or frame[1] & 0x7F != function:
        raise ModbusError("answer to another request")
    if frame[1] & 0x80:
        raise Refused(f"inverter refused, code {frame[2]}")
    if frame[2] != count * 2 or len(frame) != count * 2 + 5:
        raise ModbusError("wrong length")
    return struct.unpack(f">{count}H", frame[3:-2])


class Port:
    """The serial line: 9600 baud, 8N1, raw."""

    GAP = 0.85  # seconds the protocol wants between commands

    def __init__(self, path):
        import termios  # Linux only; imported here so the tests load anywhere

        self.termios = termios
        self.last = 0.0
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        attrs = termios.tcgetattr(self.fd)
        attrs[0] = attrs[1] = attrs[3] = 0
        attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        attrs[4] = attrs[5] = termios.B9600
        attrs[6][termios.VMIN] = attrs[6][termios.VTIME] = 0
        termios.tcsetattr(self.fd, termios.TCSANOW, attrs)

    def close(self):
        os.close(self.fd)

    def exchange(self, message, length):
        time.sleep(max(0.0, self.last + self.GAP - time.monotonic()))
        try:
            self.termios.tcflush(self.fd, self.termios.TCIOFLUSH)
        except self.termios.error as exc:  # not an OSError
            raise OSError(*exc.args) from exc
        os.write(self.fd, message)
        frame = b""
        deadline = time.monotonic() + 1.0
        while len(frame) < length and (left := deadline - time.monotonic()) > 0:
            if select.select([self.fd], [], [], left)[0]:
                frame += os.read(self.fd, 256)
                if len(frame) >= 5 and frame[1] & 0x80:
                    break  # an error answer is only 5 bytes
        self.last = time.monotonic()
        return frame


def read(port, function, start, count, tries=3, ask=block_request, check=None):
    """check: called with the values, raises ModbusError when they cannot be right."""
    for attempt in range(tries):
        try:
            values = parse_response(port.exchange(ask(function, start, count), count * 2 + 5), function, count)
            if check is not None:
                check(values)
            return values
        except ModbusError:
            if attempt == tries - 1:
                raise


def dump(port):
    for name, function, starts in (("input", READ_INPUT, (0, 45, 90)), ("holding", READ_HOLDING, (0, 45, 90))):
        for start in starts:
            try:
                values = read(port, function, start, BLOCK, tries=2)
            except ModbusError as exc:
                print(f"{name} {start}: {exc}", flush=True)
                continue
            for i in range(0, BLOCK, 15):
                print(f"{name} {start + i:3}: " + " ".join(map(str, values[i:i + 15])), flush=True)


# ---------------------------------------------------------------- decoding --

# Checked against Solar Assistant on 2026-12-27: battery type 3, charger 1 and
# output 0 and 2. The rest follow the option lists it offers and the protocol
# document. A number missing here is not published, rather than guessed.
OUTPUT_PRIORITY = {0: "Solar/Battery/Utility", 1: "Solar first", 2: "Utility first", 3: "Solar/Utility/Battery"}
CHARGER_PRIORITY = {0: "Solar first", 1: "Solar and utility simultaneously", 2: "Solar only"}
BATTERY_TYPE = {0: "AGM", 1: "Flooded", 2: "User", 3: "Lithium BMS", 4: "User 2"}
# Solar Assistant's names other than "Grid" are unknown; nothing reads this.
DEVICE_MODE = {
    0: "Standby", 2: "Battery", 3: "Fault", 4: "Flash", 5: "Solar charging", 6: "Grid charging",
    7: "Solar and grid charging", 8: "Grid", 9: "Grid", 10: "Grid", 11: "Grid", 12: "Solar/Battery",
}


class Choice:
    """A setting with a few named values, and its register."""

    domain = "select"  # what Home Assistant calls it

    def __init__(self, register, options):
        self.register, self.options = register, options
        self.announced = {"options": list(options.values())}

    def allows(self, value):
        return value in self.options

    def value(self, text, before):
        """What to write for `text`. before: what the register holds now."""
        for value, name in self.options.items():
            if name == text:
                return value
        raise ModbusError(f"{text!r} is not one of {', '.join(self.options.values())}")


class Percent:
    """A whole number of %. Some share their register: this is then its lower half.
    scale: what the register holds for 1%."""

    domain = "number"

    def __init__(self, register, low, high, half=False, scale=1):
        self.register, self.low, self.high, self.half, self.scale = register, low, high, half, scale
        self.announced = {"min": low, "max": high, "step": 1, "unit_of_measurement": "%", "mode": "box"}

    def allows(self, value):
        return (self.half or value % self.scale == 0) and self.low <= self.level(value) <= self.high

    def level(self, value):
        """The % in what the register holds."""
        return value & 0xFF if self.half else round(value / self.scale)

    def value(self, text, before):
        # Not int() alone, which takes "1_0", " 10" and other scripts' digits.
        if not (text.isascii() and text.isdigit() and len(text) <= 3 and self.low <= int(text) <= self.high):
            raise ModbusError(f"{text!r} is not a whole number from {self.low} to {self.high}")
        return before & 0xFF00 | int(text) if self.half else int(text) * self.scale


# What --control may change on a Growatt: topic suffix -> setting. Solar/Utility/Battery
# is left out: the inverter accepts it and keeps its old mode.
#
# The three charges are not in our document. 37, 82 and 95 are BatLowToUtiVolt, wBatLowCutOff
# and uwAC2BatVolt in Growatt's V0.26, and 0xAHA/Growatt_ModbusTCP measured them on an SPF 5000 ES:
# tenths of a % with a lithium battery, tenths of a volt with any other. See check_growatt.
#
# Either make switches off at 15% at most: servers are commonly shut down at 20, and that has to
# come first.
WRITABLE = {
    "inverter_1/output_source_priority": Choice(1, {n: OUTPUT_PRIORITY[n] for n in (0, 1, 2)}),
    "inverter_1/charger_source_priority": Choice(2, CHARGER_PRIORITY),
    "inverter_1/shutdown_battery_capacity": Percent(82, 5, 15, scale=10),
    "inverter_1/to_grid_battery_capacity": Percent(37, 10, 80, scale=10),
    "inverter_1/back_to_battery_capacity": Percent(95, 20, 100, scale=10),
}
LEVELS = [suffix for suffix, setting in WRITABLE.items() if setting.domain == "number"]  # lowest first
GAP = 5  # % at least between two of them, or it would switch to and fro
BATTERY_TYPE_REGISTER, LITHIUM = 39, 3


def write_request(register, value, unit=1, writable=WRITABLE):
    if not any(register == setting.register and setting.allows(value) for setting in writable.values()):
        raise ValueError(f"writing {value} to register {register} is not allowed")
    body = struct.pack(">BBHH", unit, WRITE_ONE, register, value)
    return body + crc16(body)


def holding(port, register):
    return read(port, READ_HOLDING, register, 1)[0]


def check_order(port, suffix, option, writable=WRITABLE, now=holding):
    """It must switch off below where it moves to the grid, and go back to the battery above that.
    A Growatt takes a write against that order and then undoes it, without a word."""
    if suffix not in LEVELS:
        return
    place_ = LEVELS.index(suffix)
    for i, other in enumerate(LEVELS):
        if abs(i - place_) != 1:
            continue
        level = writable[other].level(now(port, writable[other].register))
        apart = (level - int(option)) * (i - place_)
        if apart < GAP:
            name = other.split("/")[1]
            raise ModbusError(f"{option}% must be at least {GAP} {'below' if i > place_ else 'above'} {name}, {level}%")


def check_growatt(port, suffix, option):
    """With another battery than lithium the same registers are volts: 100 is then 10 V, not 10%."""
    if suffix in LEVELS and holding(port, BATTERY_TYPE_REGISTER) != LITHIUM:
        raise ModbusError("the charges can only be set for a lithium battery that reports its charge")
    check_order(port, suffix, option)


def change_setting(port, suffix, option, tries=3, writable=WRITABLE, now=holding, check=check_growatt):
    """Set one writable setting. Returns whether it had to be changed.

    Only reading the register back counts as success: a Growatt can acknowledge
    a write and discard it, and a lost acknowledgement does not mean it failed.
    now: reads a register. check: called with port, suffix and option, raises when they
    do not go with the other settings.
    """
    setting = writable[suffix]
    before = now(port, setting.register)
    wanted = setting.value(option, before)
    if before == wanted:
        return False
    if check is not None:
        check(port, suffix, option)
    message = write_request(setting.register, wanted, writable=writable)
    for _ in range(tries):
        port.exchange(message, len(message))
        if now(port, setting.register) == wanted:
            return True
    raise ModbusError(f"the inverter did not take {option!r}")


def u32(regs, i):
    return regs[i] << 16 | regs[i + 1]


def s32(regs, i):
    value = u32(regs, i)
    return value - (1 << 32) if value >> 31 else value


def decode_readings(regs):
    """Topic suffix -> number, from input registers 0-89."""
    volts = regs[17] / 100
    # The inverter counts discharge as positive; Solar Assistant counts charge.
    battery = -s32(regs, 77) / 10
    pv = [u32(regs, 3) / 10, u32(regs, 5) / 10]
    pv_volts = [regs[1] / 10, regs[2] / 10]
    soc = regs[18]
    if not 0 <= soc <= 100:
        raise ModbusError(f"battery at {soc}% makes no sense")
    current = battery / volts if volts else 0.0
    return {
        "battery_1/current": round(current, 1),
        "battery_1/power": round(battery),
        "battery_1/state_of_charge": soc,
        "battery_1/voltage": round(volts, 1),
        "inverter_1/ac_output_frequency": regs[23] / 100,
        "inverter_1/ac_output_voltage": regs[22] / 10,
        "inverter_1/battery_current": round(current, 1),
        "inverter_1/battery_power_from_ac": round(u32(regs, 13) / 10),
        "inverter_1/battery_voltage": round(volts, 1),
        "inverter_1/grid_frequency": regs[21] / 100,
        "inverter_1/grid_power": round(u32(regs, 36) / 10),
        "inverter_1/grid_voltage": regs[20] / 10,
        "inverter_1/load_apparent_power": round(u32(regs, 11) / 10),
        "inverter_1/load_percentage": round(regs[27] / 10),
        "inverter_1/load_power": round(u32(regs, 9) / 10),
        "inverter_1/pv_current_1": round(pv[0] / pv_volts[0], 1) if pv_volts[0] else 0,
        "inverter_1/pv_current_2": round(pv[1] / pv_volts[1], 1) if pv_volts[1] else 0,
        "inverter_1/pv_power": round(sum(pv)),
        "inverter_1/pv_power_1": round(pv[0]),
        "inverter_1/pv_power_2": round(pv[1]),
        "inverter_1/pv_voltage_1": pv_volts[0],
        "inverter_1/pv_voltage_2": pv_volts[1],
        "inverter_1/temperature": regs[25] / 10,
        "total/battery_power": round(battery),
        "total/battery_state_of_charge": soc,
        "total/bus_voltage": regs[19] / 10,
        **named("inverter_1/device_mode", DEVICE_MODE, regs[0]),
    }


def decode_counters(regs):
    """Metric -> lifetime kWh as the inverter counted them, from input registers 0-89."""
    return {
        "pv_energy_kwh_total": (u32(regs, 50) + u32(regs, 54)) / 10,
        "battery_charge_from_ac_energy_kwh_total": u32(regs, 58) / 10,
        "battery_discharge_energy_kwh_total": u32(regs, 62) / 10,
        "ac_discharge_energy_kwh_total": u32(regs, 66) / 10,
    }


def named(topic, names, value):
    return {topic: names[value]} if value in names else {}


def decode_settings(regs):
    """Topic suffix -> value, from holding registers 0-134."""
    return {
        **named("inverter_1/output_source_priority", OUTPUT_PRIORITY, regs[1]),
        **named("inverter_1/charger_source_priority", CHARGER_PRIORITY, regs[2]),
        **named("inverter_1/battery_type", BATTERY_TYPE, regs[BATTERY_TYPE_REGISTER]),
        "inverter_1/serial_number": struct.pack(">5H", *regs[23:28]).decode("ascii", "replace"),
        "inverter_1/max_charge_current": regs[34],
        "inverter_1/battery_absorption_charge_voltage": regs[35] / 10,
        "inverter_1/battery_float_charge_voltage": regs[36] / 10,
        "inverter_1/to_grid_battery_capacity": round(regs[37] / 10),
        "inverter_1/max_grid_charge_current": regs[38],
        "inverter_1/shutdown_battery_capacity": round(regs[82] / 10),
        "inverter_1/back_to_battery_capacity": round(regs[95] / 10),
    }


# -------------------------------------------------------------------- srne --

# From SRNE's protocol V1.7 and V1.96 as other open readers have them, one of which was
# tried on an HF2430. Where they disagree or a register is only guessed at, it is left out.
#
# Seen on an HF2440S130-H on 2027-01-01:
#   - it counts discharge as positive, as SRNE's document says: -99 A while the grid charged
#     it with 97 A and its voltage and charge rose.
#   - it always claims 4.3 A more into the battery than there is. At rest it says 4.3 A, with
#     and without the grid. In use it says about 84 W less than the load alone takes.
#   - one answer in five is damaged. Some are wrong with a right checksum: a block of only
#     zeros, or a charge of 31881%. So each block is checked, and asked for again. A setting
#     counts once three answers agree, or one agrees with what it was: see steady().
#   - without a working cable between inverter and battery it estimates the charge, and badly:
#     without a load it fell 1% every 10 seconds. It reports fault 58 then, and no charge is
#     published: what shuts servers down on a flat battery must not act on a guess.
#   - its output priority can read 3, which is in no document. It is left unnamed, and cannot be set.
#
# Still to be compared with its screen: the load.

SRNE_READS = {  # start -> how many. Longer ones run into registers that some models refuse.
    0x0100: 15,  # battery and solar
    0x0212: 14,  # grid, output and load
    0x0220: 3,  # temperatures
}
SRNE_OUTPUT_PRIORITY = {0: "Solar first", 1: "Utility first", 2: "Solar/Battery/Utility"}
SRNE_CHARGER_PRIORITY = {0: "Solar first", 1: "Utility first", 2: "Solar and utility simultaneously", 3: "Solar only"}

# What --control may change.
SRNE_WRITABLE = {
    "inverter_1/output_source_priority": Choice(0xE204, SRNE_OUTPUT_PRIORITY),
    "inverter_1/charger_source_priority": Choice(0xE20F, SRNE_CHARGER_PRIORITY),
    "inverter_1/shutdown_battery_capacity": Percent(0xE00F, 5, 15, half=True),  # the other half ends charging
    "inverter_1/to_grid_battery_capacity": Percent(0xE01F, 10, 80),
    "inverter_1/back_to_battery_capacity": Percent(0xE020, 20, 100),
}

SRNE_FAULTS = 0x0204, 4  # first register, how many: the codes of the faults it has now, or 0
NO_BATTERY_LINK = 58


SRNE_AMPS_TOO_MANY = 43  # tenths of an ampere


def s16(value):
    return value - (1 << 16) if value >> 15 else value


SRNE_TRIES = 5


def check_srne(start, values):
    """Raises for a block that cannot be right, though its checksum is."""
    if not any(values):
        raise ModbusError(f"only zeros at {start:04X}")
    if start == 0x0100:
        soc, volts, current = values[0], values[1] / 10, s16(values[2]) / 10
        if soc > 100 or not 10 <= volts <= 70 or abs(current) > 500:
            raise ModbusError(f"battery at {soc}%, {volts} V, {current} A makes no sense")
    elif start == 0x0212 and (values[1] > 3000 or values[4] > 3000 or values[13] > 300):
        raise ModbusError("grid, output or load makes no sense")
    elif start == 0x0220 and not all(-400 <= s16(value) <= 1500 for value in values):
        raise ModbusError("the temperatures make no sense")


def percent(name, value):
    if value > 100:
        raise ModbusError(f"{name} of {value}% makes no sense")
    return {f"inverter_1/{name}": value}


def check_faults(values):
    if max(values) > 255:
        raise ModbusError("the faults make no sense")


def battery_linked(port):
    """Whether the inverter hears from the battery. A damaged answer can read as no faults at
    all, so a fault counts until three answers in a row are without it."""
    memory = vars(port)
    try:
        faults = read(port, READ_HOLDING, *SRNE_FAULTS, SRNE_TRIES, request, check_faults)
    except Refused:
        return True  # a model without these registers
    memory["unlinked"] = 3 if NO_BATTERY_LINK in faults else max(memory.get("unlinked", 0) - 1, 0)
    return not memory["unlinked"]


class Silent(ModbusError):
    """Not one usable answer, so asking for other registers is pointless now."""


def steady(port, register):
    """A register of an SRNE that can be relied on: three answers agree, or one agrees with
    what was relied on before."""
    trusted, seen = vars(port).setdefault("trusted", {}), Counter()
    for attempt in range(12):
        if attempt == 6 and not seen:  # with one answer in five damaged, six in a row is not that
            raise Silent(f"no answer from {register:04X}")
        try:
            value = read(port, READ_HOLDING, register, 1, tries=1, ask=request)[0]
        except Refused:
            raise
        except ModbusError:
            continue
        seen[value] += 1
        if value == trusted.get(register) or seen[value] == 3:
            trusted[register] = value
            return value
    raise ModbusError(f"no steady answer from {register:04X}")


def check_srne_order(port, suffix, option):
    check_order(port, suffix, option, SRNE_WRITABLE, steady)


def decode_srne(regs):
    """Topic suffix -> number, from register -> value."""
    soc, volts, current = regs[0x0100], regs[0x0101] / 10, (-s16(regs[0x0102]) - SRNE_AMPS_TOO_MANY) / 10
    grid_volts, solar = regs[0x0213] / 10, regs[0x0109]
    return {
        "battery_1/current": current,
        "battery_1/power": round(volts * current),
        "battery_1/state_of_charge": soc,
        "battery_1/voltage": volts,
        "inverter_1/ac_output_frequency": regs[0x0218] / 100,
        "inverter_1/ac_output_voltage": regs[0x0216] / 10,
        "inverter_1/battery_current": current,
        "inverter_1/battery_power_from_ac": round(volts * max(regs[0x021E] - SRNE_AMPS_TOO_MANY, 0) / 10),
        "inverter_1/battery_voltage": volts,
        "inverter_1/grid_frequency": regs[0x0215] / 100,
        # It reports no watts for the grid. This is volts times amps, so a little high.
        "inverter_1/grid_power": round(grid_volts * regs[0x0214] / 10),
        "inverter_1/grid_voltage": grid_volts,
        "inverter_1/load_apparent_power": regs[0x021C],
        "inverter_1/load_percentage": regs[0x021F],
        "inverter_1/load_power": regs[0x021B],
        "inverter_1/pv_current_1": regs[0x0108] / 10,
        "inverter_1/pv_power": solar,
        "inverter_1/pv_power_1": solar,
        "inverter_1/pv_voltage_1": regs[0x0107] / 10,
        "inverter_1/temperature": s16(regs[0x0221]) / 10,
        "total/battery_power": round(volts * current),
        "total/battery_state_of_charge": soc,
        "total/bus_voltage": regs[0x0212] / 10,
    }


def read_srne(port):
    regs = {}
    for start, count in SRNE_READS.items():
        values = read(port, READ_HOLDING, start, count, SRNE_TRIES, request, lambda found: check_srne(start, found))
        regs.update(enumerate(values, start))
    readings = decode_srne(regs)
    if not battery_linked(port):
        readings.update({"battery_1/state_of_charge": None, "total/battery_state_of_charge": None})
    return readings, {}


def read_srne_settings(port):
    """Each by itself: a model that lacks one still shows the others. None for a mode without
    a name, or the last one that had a name would stay on show."""
    settings = {}
    for register, decode in {
        0xE204: lambda v: {"inverter_1/output_source_priority": SRNE_OUTPUT_PRIORITY.get(v)},
        0xE20F: lambda v: {"inverter_1/charger_source_priority": SRNE_CHARGER_PRIORITY.get(v)},
        0xE00F: lambda v: percent("shutdown_battery_capacity", v & 0xFF),  # the other half ends charging
        0xE01F: lambda v: percent("to_grid_battery_capacity", v),
        0xE020: lambda v: percent("back_to_battery_capacity", v),
    }.items():
        try:
            settings.update(decode(steady(port, register)))
        except Silent:
            if not settings:
                raise
            break  # each of the others would take as long
        except ModbusError:
            pass
    return settings


def dump_srne(port):
    for start, count in {**SRNE_READS, SRNE_FAULTS[0]: SRNE_FAULTS[1], 0x0210: 2, 0xE000: 16, 0xE010: 17, 0xE200: 16}.items():
        try:
            values = read(port, READ_HOLDING, start, count, tries=2, ask=request)
        except ModbusError as exc:
            print(f"{start:04X}: {exc}", flush=True)
            continue
        print(f"{start:04X}: " + " ".join(map(str, values)), flush=True)


class Energy:
    """kWh since the start, summed from the power readings."""

    MAX_GAP = 60  # seconds; after a longer silence the power in between is unknown
    SOURCES = {  # topic -> the watts that count towards it
        "total/pv_energy": lambda v: v["inverter_1/pv_power"],
        "total/load_energy": lambda v: v["inverter_1/load_power"],
        "total/grid_energy_in": lambda v: v["inverter_1/grid_power"],
        "total/battery_energy_in": lambda v: max(v["battery_1/power"], 0),
        "total/battery_energy_out": lambda v: max(-v["battery_1/power"], 0),
    }

    def __init__(self):
        self.kwh = dict.fromkeys(self.SOURCES, 0.0)
        self.at = None

    def add(self, values, now=None):
        """The readings with the totals added, counting the time since the last call."""
        now = time.monotonic() if now is None else now
        if self.at is not None and now - self.at <= self.MAX_GAP:
            for topic, watts in self.SOURCES.items():
                self.kwh[topic] += watts(values) * (now - self.at) / 3.6e6
        self.at = now
        return {**values, **{topic: round(kwh, 3) for topic, kwh in self.kwh.items()}}


class Tenths:
    """The charge with a decimal, for an inverter that gives whole percents. An estimate: known
    once the percent has changed, and from there counted from the battery's power. It never
    leaves the percent that the inverter gives, and has a topic of its own: what shuts servers
    down reads the inverter's."""

    MAX_GAP = 60  # seconds; after a longer silence the power in between is unknown
    TOPIC = "battery_1/state_of_charge_estimate"

    def __init__(self, capacity):
        self.capacity = capacity  # kWh
        self.whole = self.charge = self.at = None

    def add(self, values, now=None):
        now = time.monotonic() if now is None else now
        whole, before = values["battery_1/state_of_charge"], self.whole
        gap = None if self.at is None else now - self.at
        self.whole, self.at = whole, now
        if whole is None or before is None or gap > self.MAX_GAP or abs(whole - before) > 1:
            self.charge = None
        elif whole != before:
            self.charge = max(whole, before)
        elif self.charge is not None:
            self.charge += values["battery_1/power"] * gap / 36000 / self.capacity
        if self.charge is not None:
            self.charge = min(max(self.charge, whole), whole + 0.999, 100)
        # Cut off, not rounded: 24.96 is still 24 to the inverter.
        return {**values, self.TOPIC: None if self.charge is None else int(self.charge * 10 + 1e-6) / 10}


def place(suffix, number):
    """The topic suffix for this inverter. The code calls each one inverter_1."""
    if number == 1:
        return suffix
    device, slash, name = suffix.partition("/")
    return f"{device.removesuffix('_1')}_{number}{slash}{name}"


# -------------------------------------------------------------------- mqtt --

# Home Assistant discovery: the first of these found in a topic's name says what it
# measures. Unit, device class, state class.
KINDS = (
    ("apparent_power", "VA", None, None),
    ("state_of_charge", "%", "battery", "measurement"),
    ("percentage", "%", None, "measurement"),
    ("temperature", "°C", "temperature", "measurement"),
    ("frequency", "Hz", "frequency", "measurement"),
    ("energy", "kWh", "energy", "total_increasing"),
    ("power", "W", "power", "measurement"),
    ("voltage", "V", "voltage", "measurement"),
    ("current", "A", "current", "measurement"),
)


class Mqtt:
    """As much of MQTT 3.1.1 as this needs: a will, retained QoS 0, and commands."""

    KEEPALIVE = 30

    def __init__(self, host, port, user, password, prefix, will=True, number=1, discovery="homeassistant",
                 maker=("Growatt", "Growatt SPF/SPE"), writable=WRITABLE):
        """Without `will` it is a guest: it never touches the status topic."""
        self.writable = writable
        self.prefix, self.will, self.number, self.discovery = prefix, will, number, discovery
        self.manufacturer, self.model = maker
        # Each its own, or one inverter going away would mark them all offline.
        self.status = f"{prefix}/status" if number == 1 else f"{prefix}/inverter_{number}/status"
        self.sock = socket.create_connection((host, port), timeout=10)
        self.buffer = b""
        self.commands = {}  # topic suffix -> the last value asked for
        last_words = self.text(self.status) + self.text("offline") if will else b""
        payload = (self.text("MQTT") + bytes([4, 0b11100110 if will else 0b11000010])
                   + struct.pack(">H", self.KEEPALIVE)
                   + self.text(f"inverter-{'bridge' if will else 'ask'}-{os.getpid()}") + last_words
                   + self.text(user) + self.text(password))
        self.send(0x10, payload)
        kind, body = self.receive(10)
        if kind != 0x20 or body[1:2] != b"\0":
            self.sock.close()
            raise ConnectionError(f"broker refused the login ({body.hex()})")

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
        self.sock.sendall(bytes([header]) + length + body)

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
        result = self.buffer[0], self.buffer[i + 1:end]
        self.buffer = self.buffer[end:]
        return result

    def receive(self, timeout):
        """The next packet, or (None, b"") if none comes in time."""
        deadline = time.monotonic() + timeout
        while (found := self.packet()) is None:
            left = max(0.0, deadline - time.monotonic())
            if not select.select([self.sock], [], [], left)[0]:
                return None, b""
            data = self.sock.recv(65536)
            if not data:
                raise ConnectionError("broker closed the connection")
            self.buffer += data
        return found

    def topic(self, suffix):
        return f"{self.prefix}/{place(suffix, self.number)}"

    def publish(self, suffix, value):
        self.publish_to(self.topic(suffix), value)

    def publish_to(self, topic, value):
        self.send(0x31, self.text(topic) + str(value).encode())

    def announce(self, domain, suffix, **extra):
        """Tell Home Assistant about one topic, with Solar Assistant's own unique id
        and device, so the entity stays the same."""
        unique_id = self.topic(suffix).replace("/", "_")
        device, model = self.prefix, self.model
        label = model
        if self.number != 1:
            device, label = f"{device}_{self.number}", f"{model} {self.number}"
        name = suffix.split("/")[1].replace("_", " ").capitalize()
        self.publish_to(f"{self.discovery}/{domain}/{unique_id}/config", json.dumps({
            "name": name.replace("Pv ", "PV ").replace("Ac ", "AC "),
            "unique_id": unique_id,
            "state_topic": f"{self.topic(suffix)}/state",
            "availability_topic": self.status,
            "device": {"identifiers": [device], "name": label, "manufacturer": self.manufacturer, "model": model},
            **extra,
        }))

    def announce_sensors(self, suffixes):
        for suffix in suffixes:
            kind = next((kind for kind in KINDS if kind[0] in suffix), None)
            names = ("unit_of_measurement", "device_class", "state_class")
            self.announce("sensor", suffix, **{
                name: value for name, value in zip(names, kind[1:] if kind else ()) if value})

    def accept_commands(self):
        """Announce the writable settings to Home Assistant and listen for changes."""
        for suffix, setting in self.writable.items():
            self.announce(setting.domain, suffix, command_topic=f"{self.topic(suffix)}/set",
                          entity_category="config", **setting.announced)
        self.send(0x82, struct.pack(">H", 1) + b"".join(
            self.text(f"{self.topic(suffix)}/set") + b"\0" for suffix in self.writable))

    def refuse(self, suffix, reason):
        """Say why a command was not carried out. Not retained: it is an answer, not a state."""
        self.send(0x30, self.text(self.topic("inverter_1/setting_failed"))
                  + json.dumps({"setting": suffix.split("/")[1], "reason": reason}).encode())

    def collect(self):
        """Take in what the broker sent, keeping commands. Raises once it has gone."""
        settings = {f"{self.topic(suffix)}/set": suffix for suffix in self.writable}
        while (packet := self.receive(0))[0] is not None:
            kind, body = packet
            if kind == 0x90 and 0x80 in body[2:]:
                print("broker refused the /set topics, no control", flush=True)
            # 0x30 exactly: 0x31 is a retained command, an old one to be ignored.
            if kind == 0x30:
                size = struct.unpack(">H", body[:2])[0]
                topic = body[2:2 + size].decode("utf-8", "replace")
                if topic in settings:
                    self.commands[settings[topic]] = body[2 + size:].decode("utf-8", "replace")

    def keep_alive(self):
        self.send(0xC0)
        self.collect()

    def close(self):
        if self.will:
            self.publish_to(self.status, "offline")
        self.send(0xE0)
        self.sock.close()


def ask(mqtt, suffix, option, timeout=30):
    """Ask for one of the two priorities over MQTT. Returns 0 once the inverter reports it."""
    options = mqtt.writable[suffix].options.values()
    if option not in options:
        print(f"options: {', '.join(options)}")
        return 2
    status, state = mqtt.status, f"{mqtt.topic(suffix)}/state"
    seen, asked, deadline = {}, False, time.monotonic() + timeout
    mqtt.send(0x82, struct.pack(">H", 1) + b"".join(mqtt.text(topic) + b"\0" for topic in (status, state)))
    while (left := deadline - time.monotonic()) > 0:
        kind, body = mqtt.receive(left)
        if kind not in (0x30, 0x31):
            continue
        size = struct.unpack(">H", body[:2])[0]
        seen[body[2:2 + size].decode()] = body[2 + size:].decode()
        if len(seen) < 2:
            continue
        if seen[status] != "online":
            break
        if seen[state] == option:
            print(f"{suffix}: {'now' if asked else 'already'} {option}")
            return 0
        if not asked:
            print(f"{suffix}: {seen[state]}, asking for {option}", flush=True)
            mqtt.send(0x30, mqtt.text(f"{mqtt.topic(suffix)}/set") + option.encode())  # not retained
            asked = True
    print(f"failed: status {seen.get(status)}, {suffix} {seen.get(state)}")
    return 1


# -------------------------------------------------------------- prometheus --


class Metrics:
    """The last readings, served on /metrics.

    inverter_1/grid_voltage becomes inverter_grid_voltage{topic="solar_assistant_inverter_1"},
    next to the solar_grid_voltage with the same label that comes over MQTT.
    """

    STALE = 60  # seconds after which old readings are withheld, not repeated
    HIDDEN = ("inverter_1/serial_number",)

    def __init__(self, prefix="solar_assistant", number=1):
        self.prefix, self.number = prefix, number
        self.lock = threading.Lock()
        self.values, self.counters, self.read_at = {}, {}, None
        self.messages = 0

    def update(self, values, counters):
        with self.lock:
            self.values = {**self.values, **values}
            self.counters = counters
            self.messages += 1
            self.read_at = time.monotonic()

    def add(self, settings):
        """Next to the readings, whose age this does not change."""
        with self.lock:
            self.values = {**self.values, **settings}

    def render(self):
        with self.lock:
            values, counters, read_at = self.values, self.counters, self.read_at
        fresh = read_at is not None and time.monotonic() - read_at < self.STALE
        samples = {("inverter_up", "gauge"): [f" {int(fresh)}"]}
        if fresh:
            # The solar page takes readings for old when this stops, as it does solar_message_total.
            topic = f"{self.prefix}_inverter_{self.number}"
            samples["inverter_message_total", "counter"] = [f'{{topic="{topic}"}} {self.messages}']
            for name, value in counters.items():
                samples["inverter_" + name, "counter"] = [f" {value}"]
            for suffix, value in values.items():
                if suffix in self.HIDDEN or value is None:
                    continue
                device, name = place(suffix, self.number).split("/")
                label = f'topic="{self.prefix}_{device}"'
                if isinstance(value, str):
                    key, sample = f"inverter_{name}_info", f'{{{label},value="{value}"}} 1'
                else:
                    key, sample = f"inverter_{name}", f"{{{label}}} {value}"
                samples.setdefault((key, "gauge"), []).append(sample)
        return "".join(f"# TYPE {name} {kind}\n" + "".join(f"{name}{line}\n" for line in lines)
                       for (name, kind), lines in samples.items())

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


# --------------------------------------------------------------------- run --


def read_input(port):
    return read(port, READ_INPUT, 0, BLOCK) + read(port, READ_INPUT, 45, BLOCK)


def read_growatt(port):
    regs = read_input(port)
    return decode_readings(regs), decode_counters(regs)


def read_settings(port):
    return decode_settings(sum((read(port, READ_HOLDING, start, BLOCK) for start in (0, 45, 90)), ()))


class Make:
    def __init__(self, maker, read, settings, dump, writable, tenths=False, **how):
        """maker: manufacturer and model for Home Assistant. read: port -> readings, lifetime
        counters; None for a reading that cannot be relied on now. tenths: estimate the charge's
        decimal. how: for change_setting."""
        self.tenths = tenths
        self.maker, self.read, self.settings, self.dump, self.writable, self.how = maker, read, settings, dump, writable, how

    def change(self, port, suffix, option):
        return change_setting(port, suffix, option, writable=self.writable, **self.how)


GROWATT = Make(("Growatt", "Growatt SPF/SPE"), read_growatt, read_settings, dump, WRITABLE)
MAKES = {"growatt-spf": GROWATT,
         "srne": Make(("SRNE", "SRNE"), read_srne, read_srne_settings, dump_srne, SRNE_WRITABLE, tenths=True, now=steady, check=check_srne_order)}


class Bridge:
    INTERVAL = 5  # seconds between readings
    SETTINGS_EVERY = 6  # readings
    GIVE_UP = 60  # seconds without publishing a reading before it exits as failed

    def __init__(self, port, connect, capacity, control=False, make=GROWATT):
        self.port = port
        self.make = make
        self.connect = connect
        self.capacity = capacity
        self.control = control
        self.mqtt = None
        self.energy = Energy()
        self.tenths = Tenths(capacity) if make.tenths and capacity else None

    def count(self, values):
        """The readings with what is counted from them."""
        values = self.energy.add(values)
        return self.tenths.add(values) if self.tenths else values

    def lost_broker(self, exc):
        print(f"broker: {exc}", flush=True)
        if self.mqtt is not None:
            self.mqtt.sock.close()
            self.mqtt = None

    def obey(self):
        """Carry out what was asked over MQTT. Returns True if it asked at all:
        the settings are then read and published again, so it shows what the inverter
        really has, also after a refusal."""
        if not self.control or self.mqtt is None:
            return False
        try:
            self.mqtt.collect()
        except OSError as exc:
            self.lost_broker(exc)
            return False
        commands, self.mqtt.commands = self.mqtt.commands, {}
        for suffix, option in commands.items():
            try:
                changed = self.make.change(self.port, suffix, option)
                print(f"{suffix}: {'set to' if changed else 'already'} {option}", flush=True)
            except ModbusError as exc:
                print(f"command failed: {suffix}: {exc}", flush=True)
                try:
                    self.mqtt.refuse(suffix, str(exc))
                except OSError as lost:
                    self.lost_broker(lost)
                    break
        return bool(commands)

    def read_settings(self):
        """Apart from the readings and after them: a setting that cannot be read must not hold those up."""
        try:
            return self.make.settings(self.port)
        except ModbusError as exc:
            print(f"settings: {exc}", flush=True)
            return None

    def publish(self, values):
        """Returns False when the broker is away; the next round reconnects."""
        try:
            if self.mqtt is None:
                self.mqtt = self.connect()
                self.mqtt.publish_to(self.mqtt.status, "online")
                self.mqtt.announce_sensors(values)
                if self.capacity:
                    self.mqtt.publish("battery_1/capacity/state", self.capacity)
                if self.control:
                    self.mqtt.accept_commands()
                print("connected to the broker", flush=True)
            return self.send(values)
        except OSError as exc:
            self.lost_broker(exc)
            return False

    def send(self, values):
        """On the connection there is. Nothing is announced: settings are no sensors."""
        try:
            for topic, value in values.items():
                self.mqtt.publish(f"{topic}/state", value)
            self.mqtt.keep_alive()
            return True
        except OSError as exc:
            self.lost_broker(exc)
            return False

    def run(self):
        good, count = time.monotonic(), 0
        while True:
            started = time.monotonic()
            try:
                asked = self.obey()
                values = self.count(self.make.read(self.port)[0])
                if self.publish(values):
                    good = time.monotonic()
                    settings = self.read_settings() if asked or count % self.SETTINGS_EVERY == 0 else {}
                    # After a command someone waits for them, so they are asked for again at once.
                    count = 0 if settings is None and asked or not self.send(settings or {}) else count + 1
                else:
                    count = 0  # so the settings go out again on reconnecting
            except ModbusError as exc:
                print(f"inverter: {exc}", flush=True)
            if time.monotonic() - good > self.GIVE_UP:
                print(f"nothing published for {self.GIVE_UP} s, giving up", flush=True)
                return 1
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


class MetricsBridge(Bridge):
    """For the container, where there is nothing to hand the port back to: it never
    gives up, waits for a missing cable, and needs the broker for MQTT only."""

    def __init__(self, open_port, connect, capacity, metrics, control=False, make=GROWATT):
        super().__init__(None, connect, capacity, control, make)
        self.open_port = open_port
        self.metrics = metrics

    def step(self, count):
        """One round. Returns the count for the next one."""
        try:
            if self.port is None:
                self.port = self.open_port()
                print("serial port open", flush=True)
            asked = self.obey()
            values, counters = self.make.read(self.port)
            values = self.count(values)
            self.metrics.update(values, counters)
            sent = self.connect is None or self.publish(values)
            settings = self.read_settings() if asked or count % self.SETTINGS_EVERY == 0 else {}
        except ModbusError as exc:
            print(f"inverter: {exc}", flush=True)
            return count
        except OSError as exc:
            print(f"serial port: {exc}", flush=True)
            if self.port is not None:
                self.port.close()
                self.port = None
            return 0
        if settings:
            self.metrics.add(settings)
            sent = sent and (self.connect is None or self.send(settings))
        if not sent:
            return 0  # so the settings go out again on reconnecting
        # After a command someone waits for them, so they are asked for again at once.
        return 0 if settings is None and asked else count + 1

    def run(self):
        count = 0
        while True:
            started = time.monotonic()
            count = self.step(count)
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--make", choices=MAKES, default="growatt-spf")
    parser.add_argument("--port", default="/dev/ttyUSB0")
    parser.add_argument("--broker", default="127.0.0.1")
    parser.add_argument("--broker-port", type=int, default=1883)
    parser.add_argument("--discovery", default="homeassistant", help="where Home Assistant looks for new devices")
    parser.add_argument("--user", default="homeassistant")
    parser.add_argument("--password-file", type=Path)
    parser.add_argument("--prefix", default="solar_assistant", help="first element of every topic")
    parser.add_argument("--capacity", type=float, default=5.1,
                        help="battery size in kWh, 0 when another inverter reports the same batteries")
    parser.add_argument("--number", type=int, default=1, help="which inverter of the house this is")
    parser.add_argument("--metrics-port", type=int, help="serve Prometheus here; MQTT is then optional")
    parser.add_argument("--control", action="store_true",
                        help="let whoever may use the broker change the settings in WRITABLE")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dump", action="store_true", help="print every raw register once and exit")
    mode.add_argument("--once", action="store_true", help="print the decoded topics once and exit")
    mode.add_argument("--ask", nargs=2, metavar=("output|charger", "OPTION"),
                      help="change a setting over MQTT, through whoever has the inverter")
    args = parser.parse_args(argv)
    if args.number < 1:
        parser.error("--number starts at 1")
    if args.ask and args.ask[0] not in ("output", "charger"):
        parser.error("--ask changes output or charger")
    if args.ask and not args.password_file:
        parser.error("--ask needs --password-file")
    if not (args.dump or args.once or args.password_file or args.metrics_port):
        parser.error("--password-file or --metrics-port is required to publish")
    make = MAKES[args.make]
    if args.control and not args.password_file:
        parser.error("--control needs --password-file")

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    connect = None
    if args.password_file:
        password = args.password_file.read_text(encoding="utf-8").strip()

        def connect():
            return Mqtt(args.broker, args.broker_port, args.user, password, args.prefix,
                        will=not args.ask, number=args.number, discovery=args.discovery, maker=make.maker, writable=make.writable)

    if args.ask:
        mqtt = connect()
        try:
            return ask(mqtt, f"inverter_1/{args.ask[0]}_source_priority", args.ask[1])
        finally:
            mqtt.close()

    if args.metrics_port and not (args.dump or args.once):
        metrics = Metrics(args.prefix, args.number)
        metrics.serve(args.metrics_port)
        bridge = MetricsBridge(lambda: Port(args.port), connect, args.capacity, metrics, args.control, make)
        try:
            bridge.run()
        finally:
            if bridge.mqtt is not None:
                bridge.mqtt.close()

    port = Port(args.port)
    bridge = None
    try:
        if args.dump:
            make.dump(port)
        elif args.once:
            for topic, value in sorted({**make.read(port)[0], **make.settings(port)}.items()):
                print(topic, value)
        else:
            bridge = Bridge(port, connect, args.capacity, args.control, make)
            return bridge.run()
    finally:
        port.close()
        if bridge is not None and bridge.mqtt is not None:
            bridge.mqtt.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
