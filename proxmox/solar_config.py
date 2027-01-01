#!/usr/bin/env python3
"""What deploy.sh needs to know from solar.toml, which $SOLAR_TOML names.

  solar_config.py shell          the container's and the broker's settings, for eval
  solar_config.py names          the cables' names under /dev, one a line
  solar_config.py units          the bridges' systemd units, one a line
  solar_config.py env <unit>     that unit's settings
  solar_config.py ports          the bridges' metrics ports, one a line
  solar_config.py battery-env    the battery reader's settings
  solar_config.py guard-env      for a program that shuts servers down on a flat battery: the broker,
                                 and the inverters with feeds_servers
  solar_config.py udev           udev rules that name the cables and start inverter-attach
  solar_config.py choices        reads `udevadm info -q property` of each serial device on
                                 stdin, blank lines between them, and says what to put in usb

Standard library only; Python 3.11 for tomllib.
"""

import ipaddress
import os
import re
import shlex
import sys
import tomllib
from collections import Counter
from pathlib import Path

FILE = Path(os.environ.get("SOLAR_TOML") or "solar.toml")
USB = {  # how usb starts -> what may follow, and the udev match
    "serial": (r"[\w.:-]+", 'ENV{{ID_SERIAL_SHORT}}=="{0}"'),
    "port": (r"[\w.:-]+", 'ENV{{ID_PATH}}=="{0}"'),
    "chip": (r"[0-9a-f]{4}:[0-9a-f]{4}", 'ENV{{ID_VENDOR_ID}}=="{1}", ENV{{ID_MODEL_ID}}=="{2}"'),
}
KEYS = {
    "inverter": {"number": int, "usb": str, "metrics_port": int, "battery_kwh": (int, float), "feeds_servers": bool},
    "battery": {"inverter": int, "usb": str, "packs": int},
}
MAKES = ("growatt-spf", "srne")  # inverter_bridge.py --make; the first when an inverter has none

# They end up in shell commands, unit files and MQTT topics, so nothing unusual gets in.
WORD, TOPIC, PATH = r"[\w.-]+", r"[\w-]+(/[\w-]+)*", r"(/[\w.-]+)+"
SETTINGS = {  # section -> key -> what it must look like, or int
    "mqtt": {"broker": WORD, "port": int, "user": WORD, "password_file": PATH, "prefix": r"\w+", "discovery": TOPIC},
    "container": {"id": int, "address": r"[\d.]+/\d+", "gateway": r"[\d.]+", "nameserver": r"[\d.]+", "bridge": WORD, "storage": WORD},
}


class Mistake(Exception):
    """Something in solar.toml that cannot be right."""


def named(kind, number):
    """The first keeps the name it had when there was only one."""
    return kind if number == 1 else f"{kind}-{number}"


def parse(text):
    try:
        config = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise Mistake(str(exc)) from exc
    if unknown := set(config) - set(KEYS) - set(SETTINGS) - {"battery_metrics_port"}:
        raise Mistake(f"unknown: {', '.join(sorted(unknown))}")
    return config


def settings(text):
    """The two sections, and the battery reader's port."""
    config = parse(text)
    for section, keys in SETTINGS.items():
        found = config.get(section, {})
        if set(found) != set(keys):
            raise Mistake(f"[{section}] wants exactly {', '.join(keys)}, not {', '.join(found) or 'nothing'}")
        for key, like in keys.items():
            value = found[key]
            if type(value) is not int if like is int else not (isinstance(value, str) and re.fullmatch(like, value)):
                raise Mistake(f"[{section}] {key} = {value!r}")
    container, port = config["container"], config.get("battery_metrics_port")
    try:
        network = ipaddress.ip_interface(container["address"]).network
        if ipaddress.ip_address(container["gateway"]) not in network:
            raise Mistake(f"[container] the gateway is not in {network}")
        ipaddress.ip_address(container["nameserver"])
    except ValueError as exc:
        raise Mistake(f"[container] {exc}") from exc
    if type(port) is not int or not 1024 <= port <= 65535:
        raise Mistake(f"battery_metrics_port = {port!r}")
    if port in (i.get("metrics_port") for i in config.get("inverter", [])):
        raise Mistake(f"battery_metrics_port: an inverter has {port} already")
    return config["mqtt"], container, port


def shell(mqtt, container, port):
    values = {
        "INVERTER_CTID": container["id"], "INVERTER_HOST": container["address"].partition("/")[0],
        "INVERTER_ADDRESS": container["address"], "INVERTER_GATEWAY": container["gateway"],
        "INVERTER_NAMESERVER": container["nameserver"], "INVERTER_BRIDGE": container["bridge"],
        "INVERTER_STORAGE": container["storage"], "BATTERY_METRICS_PORT": port,
        "MQTT_BROKER": mqtt["broker"], "MQTT_PORT": mqtt["port"], "MQTT_USER": mqtt["user"], "MQTT_PASS_FILE": mqtt["password_file"],
    }
    return "".join(f"{name}={shlex.quote(str(value))}\n" for name, value in values.items())


def load(text):
    """(inverters, batteries), each with its name under /dev."""
    config = parse(text)
    for kind, keys in KEYS.items():
        for entry in config.setdefault(kind, []):
            make = entry.pop("make", MAKES[0]) if kind == "inverter" else None
            if set(entry) != set(keys):
                raise Mistake(f"{kind}: wants exactly {', '.join(keys)}, not {', '.join(entry)}")
            for key, wanted in keys.items():
                if not isinstance(entry[key], wanted) or isinstance(entry[key], bool) != (wanted is bool):
                    raise Mistake(f"{kind}: {key} = {entry[key]!r}")
            how, _, what = entry["usb"].partition(":")
            if how not in USB or not re.fullmatch(USB[how][0], what):
                raise Mistake(f"{kind}: usb = {entry['usb']!r}")
            if kind == "inverter":
                if make not in MAKES:
                    raise Mistake(f"inverter: make = {make!r}")
                entry["make"] = make
    inverters, batteries = config["inverter"], config["battery"]

    numbers = [i["number"] for i in inverters]
    if 1 not in numbers:
        raise Mistake("there must be an inverter 1: Home Assistant reads it")
    if not any(i["feeds_servers"] for i in inverters):
        raise Mistake("no inverter has feeds_servers = true, so nothing would shut the servers down safely")
    for what, values in (("inverter number", numbers), ("metrics_port", [i["metrics_port"] for i in inverters]),
                         ("usb", [e["usb"] for e in inverters + batteries])):
        if twice := [v for v, count in Counter(values).items() if count > 1]:
            raise Mistake(f"{what} used twice: {twice[0]}")
    for inverter in inverters:
        if inverter["number"] < 1 or not 1024 <= inverter["metrics_port"] <= 65535 or inverter["battery_kwh"] < 0:
            raise Mistake(f"inverter {inverter['number']}: a number is out of range")
        inverter["name"] = named("inverter", inverter["number"])
        inverter["unit"] = named("inverter-bridge", inverter["number"])
    for i, battery in enumerate(batteries, 1):
        if battery["inverter"] not in numbers:
            raise Mistake(f"battery {i}: there is no inverter {battery['inverter']}")
        if not 1 <= battery["packs"] <= 15:
            raise Mistake(f"battery {i}: packs = {battery['packs']}")
        battery["name"] = named("battery", i)
    return inverters, batteries


def names(inverters, batteries):
    """In the order of the container's dev0, dev1, ...: the first of each come first."""
    def place(entry):
        return int(entry["name"].partition("-")[2] or 1), "packs" in entry
    return [entry["name"] for entry in sorted(inverters + batteries, key=place)]


def env(inverter, mqtt):
    """MODE: on MQTT, and with the settings that may be changed."""
    mode = f"--make {inverter['make']} --control --password-file /run/credentials/{inverter['unit']}.service/mqtt"
    return (f"BROKER={mqtt['broker']}\nBROKER_PORT={mqtt['port']}\nMQTT_USER={mqtt['user']}\n"
            f"PREFIX={mqtt['prefix']}\nDISCOVERY={mqtt['discovery']}\n"
            f"PORT=/dev/{inverter['name']}\nNUMBER={inverter['number']}\n"
            f"METRICS_PORT={inverter['metrics_port']}\nCAPACITY={inverter['battery_kwh']}\nMODE={mode}\n")


def guard_env(inverters, mqtt, container):
    broker = mqtt["broker"]
    if broker == "127.0.0.1":  # as seen from Proxmox
        broker = container["address"].partition("/")[0]
    watched = " ".join(str(i["number"]) for i in inverters if i["feeds_servers"])
    return f"MQTT_HOST={broker}\nMQTT_PORT={mqtt['port']}\nMQTT_USER={mqtt['user']}\nPREFIX={mqtt['prefix']}\nINVERTERS={watched}\n"


def battery_env(batteries, port):
    return f"METRICS_PORT={port}\nCABLES=" + " ".join(f"--cable /dev/{b['name']} {b['packs']} {b['inverter']}" for b in batteries) + "\n"


def udev(inverters, batteries):
    """A chip matches any cable that has it, so those rules go last and leave alone what
    has a name already: an inverter's cable must never be taken for a battery's."""
    rules = []
    for entry in sorted(inverters + batteries, key=lambda e: e["usb"].startswith("chip:")):
        how, _, what = entry["usb"].partition(":")
        match = USB[how][1].format(what, *what.split(":"))
        rules.append(f'SUBSYSTEM=="tty", ENV{{HOMELAB_CABLE}}=="", {match}, ENV{{HOMELAB_CABLE}}="{entry["name"]}", '
                     f'SYMLINK+="{entry["name"]}", TAG+="systemd", ENV{{SYSTEMD_WANTS}}+="inverter-attach.service"\n')
    return "".join(rules)


def choices(inverters, batteries, text):
    """One line for each cable that is plugged in: what it is now, and the usb that fits it."""
    devices = [dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
               for block in re.split(r"\n\s*\n", text) if block.strip()]
    serials = Counter(d.get("ID_SERIAL_SHORT") for d in devices)
    names_ = {e["name"] for e in inverters + batteries}
    lines = []
    for d in devices:
        serial = d.get("ID_SERIAL_SHORT")
        # Cheap chips have no serial number, or all the same one, such as 0001.
        own = serial and serials[serial] == 1 and len(serial) > 4
        usb = f"serial:{serial}" if own else f"port:{d.get('ID_PATH', '?')}"
        used = [link.removeprefix("/dev/") for link in d.get("DEVLINKS", "").split()]
        now = next((name for name in used if name in names_), "not used")
        what = d.get("ID_MODEL_FROM_DATABASE") or d.get("ID_MODEL") or "unknown"
        lines.append(f"{d.get('DEVNAME', '?')}  {d.get('ID_VENDOR_ID', '?')}:{d.get('ID_MODEL_ID', '?')} {what}\n"
                     f'    now: {now}\n    usb = "{usb}"\n')
    return "".join(lines) or "no serial cable is plugged in\n"


def main(argv):
    try:
        text = FILE.read_text(encoding="utf-8")
        inverters, batteries = load(text)
        mqtt, container, port = settings(text)
    except (Mistake, OSError) as exc:
        return f"{FILE.name}: {exc}"
    match argv:
        case ["shell"]:
            out = shell(mqtt, container, port)
        case ["names"]:
            out = "".join(f"{name}\n" for name in names(inverters, batteries))
        case ["units"]:
            out = "".join(f"{i['unit']}\n" for i in inverters)
        case ["ports"]:
            out = "".join(f"{i['metrics_port']}\n" for i in inverters)
        case ["env", unit] if unit in (i["unit"] for i in inverters):
            out = env(next(i for i in inverters if i["unit"] == unit), mqtt)
        case ["guard-env"]:
            out = guard_env(inverters, mqtt, container)
        case ["battery-env"]:
            out = battery_env(batteries, port)
        case ["udev"]:
            out = udev(inverters, batteries)
        case ["choices"]:
            out = choices(inverters, batteries, sys.stdin.read())
        case _:
            return __doc__
    sys.stdout.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
