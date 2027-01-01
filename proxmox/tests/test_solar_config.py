"""solar_config.py and inverter-attach.sh, for the house in house.toml."""

import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PROXMOX = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROXMOX))
import solar_config as sc  # noqa: E402

REAL = Path(__file__).with_name("house.toml").read_text(encoding="utf-8")
ONE = re.sub(r"\[\[inverter\]\]\nnumber = 2\n.*?\n\n", "", REAL, flags=re.S)  # without the SRNE
SECOND = """
[[inverter]]
number = 2
usb = "serial:0f1e2d3c"
metrics_port = 9107
battery_kwh = 0
feeds_servers = false

[[battery]]
inverter = 2
usb = "port:pci-0000:00:14.0-usb-0:4:1.0"
packs = 1

[[battery]]
inverter = 1
usb = "port:pci-0000:00:14.0-usb-0:5:1.0"
packs = 3
"""


class TheList(unittest.TestCase):
    def test_the_cables_in_use_keep_their_names(self):
        inverters, batteries = sc.load(REAL)
        self.assertEqual(sc.names(inverters, batteries)[:2], ["inverter", "battery"])
        self.assertEqual(inverters[0]["unit"], "inverter-bridge")

    def test_several(self):
        inverters, batteries = sc.load(ONE + SECOND)
        self.assertEqual(sc.names(inverters, batteries), ["inverter", "battery", "inverter-2", "battery-2", "battery-3"])
        self.assertEqual([i["unit"] for i in inverters], ["inverter-bridge", "inverter-bridge-2"])
        self.assertEqual(sc.env(inverters[1], sc.settings(REAL)[0]),
                         "BROKER=127.0.0.1\nBROKER_PORT=1883\nMQTT_USER=solar\nPREFIX=solar_assistant\n"
                         "DISCOVERY=homeassistant\nPORT=/dev/inverter-2\nNUMBER=2\nMETRICS_PORT=9107\nCAPACITY=0\n"
                         "MODE=--make growatt-spf --control --password-file /run/credentials/inverter-bridge-2.service/mqtt\n")
        self.assertEqual(sc.battery_env(batteries, 9106),
                         "METRICS_PORT=9106\nCABLES=--cable /dev/battery 2 1 --cable /dev/battery-2 1 2 --cable /dev/battery-3 3 1\n")

    def test_mistakes(self):
        for old, new in (("number = 2", "number = 1"), ("number = 2", "number = true"), ("9107", "9105"), ("9107", "80"),
                         ("inverter = 2", "inverter = 3"), ("packs = 1", "packs = 0"), ("packs = 1", "pack = 1"),
                         ("serial:0f1e2d3c", "0f1e2d3c"), ("serial:0f1e2d3c", 'serial:x\\", RUN+=\\"y'),
                         ("0:5:1.0", "0:4:1.0"), ("[[inverter]]", "[[invertor]]"), ("number = 2", "number =")):
            with self.subTest(new), self.assertRaises(sc.Mistake):
                sc.load(ONE + SECOND.replace(old, new, 1))
        with self.assertRaises(sc.Mistake):
            sc.load("")


class Srne(unittest.TestCase):
    def test_the_guard_and_the_page_reach_it_over_mqtt(self):
        srne = sc.load(REAL)[0][1]
        self.assertIn("MODE=--make srne --control --password-file /run/credentials/inverter-bridge-2.service/mqtt\n",
                      sc.env(srne, sc.settings(REAL)[0]))
        self.assertIn("INVERTERS=1 2\n", sc.guard_env(sc.load(REAL)[0], *sc.settings(REAL)[:2]))

    def test_mistakes(self):
        with self.assertRaises(sc.Mistake):
            sc.load(REAL.replace('"srne"', '"other"', 1))


class TheHouse(unittest.TestCase):
    def test_the_example_is_complete(self):
        example = (PROXMOX / "solar.example.toml").read_text(encoding="utf-8")
        self.assertEqual([len(cables) for cables in sc.load(example)], [1, 1])
        self.assertEqual([set(part) for part in sc.settings(example)[:2]], [set(part) for part in sc.settings(REAL)[:2]])
        choices = re.sub(r"^# (?=\[\[|\w+ = )", "", example, flags=re.M)  # with the second ones switched on
        self.assertEqual([len(cables) for cables in sc.load(choices)], [2, 2])

    def test_the_guard_watches_what_the_servers_run_on(self):
        mqtt, container, _ = sc.settings(REAL)
        for second, watched in ((SECOND, "1"), (SECOND.replace("feeds_servers = false", "feeds_servers = true"), "1 2")):
            self.assertIn(f"INVERTERS={watched}\n", sc.guard_env(sc.load(ONE + second)[0], mqtt, container))
        self.assertIn("MQTT_HOST=broker.lan\n", sc.guard_env(sc.load(REAL)[0], {**mqtt, "broker": "broker.lan"}, container))
        for wrong in ("false", "1"):
            with self.assertRaises(sc.Mistake):
                sc.load(ONE.replace("feeds_servers = true", f"feeds_servers = {wrong}"))

    def test_shell(self):
        lines = sc.shell(*sc.settings(REAL)).splitlines()
        for line in ("INVERTER_CTID=120", "INVERTER_HOST=192.168.1.50", "INVERTER_ADDRESS=192.168.1.50/24", "MQTT_USER=solar"):
            self.assertIn(line, lines)

    def test_mistakes(self):
        for old, new in (("port = 1883", 'port = "1883"'), ('"solar"', '"a b"'), ('"solar"', '"$(reboot)"'),
                         ("192.168.1.50/24", "192.168.1.50"), ("192.168.1.50/24", "192.168.1.999/24"), ('gateway = "192.168.1.1"', 'gateway = "10.0.0.1"'),
                         ("battery_metrics_port = 9106", "battery_metrics_port = 9105"), ("battery_metrics_port = 9106", ""),
                         ('storage = "local-lvm"', ""), ("[mqtt]", "[mqqt]")):
            with self.subTest(new), self.assertRaises(sc.Mistake):
                sc.settings(REAL.replace(old, new, 1))


class Udev(unittest.TestCase):
    def test_a_chip_never_takes_a_cable_that_is_asked_for(self):
        rules = sc.udev(*sc.load(ONE + SECOND)).splitlines()
        self.assertEqual(len(rules), 5)
        self.assertIn('ENV{ID_VENDOR_ID}=="1a86", ENV{ID_MODEL_ID}=="7523"', rules[-1])
        for rule in rules:
            self.assertTrue(rule.startswith('SUBSYSTEM=="tty", ENV{HOMELAB_CABLE}=="", '), rule)
        self.assertIn('ENV{ID_PATH}=="pci-0000:00:14.0-usb-0:4:1.0", ENV{HOMELAB_CABLE}="battery-2", SYMLINK+="battery-2"',
                      "\n".join(rules))


class Choices(unittest.TestCase):
    PLUGGED = """DEVNAME=/dev/ttyUSB0
DEVLINKS=/dev/serial/by-id/x /dev/inverter
ID_SERIAL_SHORT=0123456789abcdef
ID_VENDOR_ID=10c4
ID_MODEL_ID=ea60
ID_PATH=pci-0000:00:14.0-usb-0:2:1.0

DEVNAME=/dev/ttyUSB1
ID_VENDOR_ID=1a86
ID_MODEL_ID=7523
ID_PATH=pci-0000:00:14.0-usb-0:4:1.0

DEVNAME=/dev/ttyUSB2
ID_SERIAL_SHORT=0001
ID_VENDOR_ID=10c4
ID_MODEL_ID=ea60
ID_PATH=pci-0000:00:14.0-usb-0:5:1.0

"""

    def test_what_to_write(self):
        text = sc.choices(*sc.load(REAL), self.PLUGGED)
        self.assertEqual(re.findall("now: (.*)", text), ["inverter", "not used", "not used"])
        found = re.findall('usb = "(.*)"', text)
        self.assertEqual(found, ["serial:0123456789abcdef", "port:pci-0000:00:14.0-usb-0:4:1.0",
                                 "port:pci-0000:00:14.0-usb-0:5:1.0"])
        for usb in found[1:]:  # and it is accepted
            sc.load(REAL.replace("chip:1a86:7523", usb))

    def test_nothing_plugged_in(self):
        self.assertIn("no serial cable", sc.choices(*sc.load(REAL), "\n"))


@unittest.skipIf(os.name == "nt", "needs bash and character devices")
class Attach(unittest.TestCase):
    """inverter-attach.sh with a Proxmox made of files."""

    PCT = """#!/usr/bin/env bash
conf=ROOT/pve/lxc/104.conf
echo "$*" >>ROOT/log
case $1 in
  status) echo "status: $(cat ROOT/state)" ;;
  shutdown) echo stopped >ROOT/state ;;
  start) echo running >ROOT/state; cp "$conf" ROOT/started ;;
  set) if [ "$3" = --delete ]; then sed -i "/^$4:/d" "$conf"
       else
         for dev in $(grep -oE "^dev[0-9]+: [^,]+" "$conf" | cut -d" " -f2); do
           [ -e "$dev" ] || { echo "Device $dev does not exist" >&2; exit 2; }
         done
         sed -i "/^${3#--}:/d" "$conf"; echo "${3#--}: $4" >>"$conf"; fi ;;
  exec) shift 3; [ "$1" = true ] && exit
        name=${!#}; grep -q ": $name," ROOT/started && stat -Lc '%t:%T' "$name" ;;
esac
"""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name in ("dev", "bin", "pve/lxc", "pve/qemu-server"):
            (self.root / name).mkdir(parents=True)
        self.conf = self.root / "pve/lxc/104.conf"
        self.conf.write_text("hostname: inverter\n")
        (self.root / "pve/qemu-server/102.conf").write_text("usb0: host=1-3\n")
        (self.root / "state").write_text("running\n")
        (self.root / "started").write_text("")
        self.tool("pct", self.PCT)
        self.tool("udevadm", "#!/bin/sh\necho ID_VENDOR_ID=0403\necho ID_MODEL_ID=6001\n")
        self.names("inverter", "battery", "inverter-2", "battery-2")
        script = (PROXMOX / "inverter-attach.sh").read_text(encoding="utf-8")
        for real in ("/etc/pve", "/etc/inverter-cables", "/dev/"):
            self.assertIn(real, script)
        script = script.replace("/etc/pve", f"{self.root}/pve").replace("/etc/inverter-cables", f"{self.root}/cables")
        (self.root / "attach").write_text(re.sub(r"/dev/(?!null)", f"{self.root}/dev/", script))

    def tool(self, name, text):
        path = self.root / "bin" / name
        path.write_text(text.replace("ROOT", str(self.root)))
        path.chmod(0o755)

    def names(self, *names):
        (self.root / "cables").write_text("".join(f"{name}\n" for name in names))

    def plug(self, *names):
        for name in names:
            (self.root / "dev" / name).symlink_to("/dev/null")

    def run_it(self, *mode):
        env = {**os.environ, "PATH": f"{self.root}/bin:{os.environ['PATH']}"}
        return subprocess.run(["bash", str(self.root / "attach"), "104", *mode], env=env, capture_output=True, text=True)

    def devices(self):
        return dict(re.findall(rf"^(dev\d+): {self.root}/dev/([\w-]+),gid=20$", self.conf.read_text(), re.M))

    def restarts(self):
        log = self.root / "log"
        return log.read_text().count("start 104") if log.exists() else 0

    def test_those_plugged_in_are_attached_once(self):
        self.plug("inverter", "battery", "battery-2")
        for _ in range(2):  # the second time there is nothing to do
            done = self.run_it()
            self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.devices(), {"dev0": "inverter", "dev1": "battery", "dev3": "battery-2"})
        self.assertEqual(self.restarts(), 1)

        self.plug("inverter-2")
        self.assertEqual(self.run_it().returncode, 0)
        self.assertEqual(self.devices()["dev2"], "inverter-2")
        self.assertEqual(self.restarts(), 2)

    def test_boot_without_some_cables(self):
        """Proxmox does not start a container whose device is missing, and the broker is in it."""
        self.plug("inverter", "battery", "inverter-2", "battery-2")
        self.run_it()
        (self.root / "dev/battery").unlink()
        self.names("inverter", "battery")  # and the second pair was taken off the list
        self.assertEqual(self.run_it("drop-missing").returncode, 0)
        self.assertEqual(self.devices(), {"dev0": "inverter"})
        self.assertIn("hostname: inverter", self.conf.read_text())

    def test_a_cable_gets_another_name(self):
        """On 2027-01-01 the battery became inverter 2, and the container stayed off."""
        self.plug("inverter", "battery")
        self.run_it()
        (self.root / "dev/battery").unlink()
        self.plug("inverter-2")
        done = self.run_it()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.devices(), {"dev0": "inverter", "dev2": "inverter-2"})
        self.assertEqual((self.root / "state").read_text(), "running\n")

    def test_a_vm_that_could_take_a_cable_stops_it(self):
        self.plug("inverter-2")
        (self.root / "pve/qemu-server/102.conf").write_text("usb0: host=0403:6001\n")
        done = self.run_it()
        self.assertEqual(done.returncode, 1)
        self.assertIn("0403:6001", done.stderr)
        self.assertEqual(self.devices(), {})


if __name__ == "__main__":
    unittest.main()
