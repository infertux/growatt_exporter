#!/usr/bin/env bash
#
#   deploy.sh solar.toml          create or update the container
#   deploy.sh --list solar.toml   the serial cables plugged into Proxmox, and what to put in
#                                 solar.toml for each; changes nothing
#
# Create (once) and update the inverter container from another computer: inverter_bridge.py
# for each inverter in solar.toml, the batteries' battery_reader.py and the MQTT broker, in a
# Proxmox LXC. Everything about your house is in solar.toml. Idempotent. It downloads only
# mosquitto, once. Safe before a cable is moved; the container then waits for it. README.md.
#
# From the environment:
#   PVE          who to log in to Proxmox as, root@192.168.1.2. Its host key must be known.
#   PVE_KEY      optional, the SSH key
#   KNOWN_HOSTS  optional, a file with the host key, instead of your own known_hosts

set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
READERS="$SRC/../reader"

list=
if [ "${1:-}" = --list ]; then list=1; shift; fi
[ $# -eq 1 ] || { echo "usage: ${0##*/} [--list] <solar.toml>" >&2; exit 2; }
export SOLAR_TOML=$1
: "${PVE:?set PVE to user@host of your Proxmox}"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o LogLevel=ERROR)
if [ -n "${PVE_KEY:-}" ]; then SSH_OPTS+=(-o IdentitiesOnly=yes -i "$PVE_KEY"); fi
if [ -n "${KNOWN_HOSTS:-}" ]; then SSH_OPTS+=(-o "UserKnownHostsFile=$KNOWN_HOSTS"); fi
pve() { ssh "${SSH_OPTS[@]}" "$PVE" "$@"; }
put() { # put <local file> <path in the container>
  pve "pct exec $INVERTER_CTID -- sh -c 'cat > $2'" <"$1"
}

solar() { python3 "$SRC/solar_config.py" "$@"; }

if [ -n "$list" ]; then
  pve 'for dev in /dev/ttyUSB* /dev/ttyACM*; do
    [ -c "$dev" ] && udevadm info -q property -n "$dev" && echo
  done; true' | solar choices
  exit
fi

# First, so that a mistake in solar.toml stops it before anything is touched.
settings=$(solar shell)
eval "$settings"
names=$(solar names)
units=$(solar units)
ports=$(solar ports)

echo "==> container $INVERTER_CTID"
pve bash -s -- "$INVERTER_CTID" "$INVERTER_HOST" "$INVERTER_ADDRESS" "$INVERTER_GATEWAY" \
  "$INVERTER_NAMESERVER" "$INVERTER_BRIDGE" "$INVERTER_STORAGE" <<'REMOTE'
set -euo pipefail
ctid=$1 ip=$2 address=$3 gateway=$4 nameserver=$5 bridge=$6 storage=$7
if pct config "$ctid" >/dev/null 2>&1; then
  pct config "$ctid" | grep -qx 'hostname: inverter' ||
    { echo "guest $ctid exists and is not the inverter container" >&2; exit 1; }
  [ "$(pct status "$ctid")" = "status: running" ] || pct start "$ctid"
else
  if ping -c2 -W1 "$ip" >/dev/null 2>&1 || ip neigh show "$ip" | grep -q lladdr; then
    echo "$ip is already in use" >&2; exit 1
  fi
  template=$(pveam list local | awk '/debian-12-standard/ {print $1}' | sort -V | tail -1)
  [ -n "$template" ] || { echo "no debian-12-standard template in local" >&2; exit 1; }
  # nesting: systemd needs it for DynamicUser and LoadCredential.
  pct create "$ctid" "$template" --hostname inverter --unprivileged 1 --features nesting=1 \
    --cores 1 --memory 128 --swap 128 --rootfs "$storage:2" \
    --net0 "name=eth0,bridge=$bridge,ip=$address,gw=$gateway" --nameserver "$nameserver" \
    --onboot 1 --startup order=3 --start 1
fi
for _ in $(seq 30); do
  pct exec "$ctid" -- test -d /run/systemd/system && exit 0
  sleep 1
done
echo "the container did not boot" >&2; exit 1
REMOTE

# From Proxmox straight into the container; it never reaches this machine.
pve "pct exec $INVERTER_CTID -- sh -c 'umask 077; cat > /etc/inverter-bridge.pass' < $MQTT_PASS_FILE"

# With the one user and password that the bridges, Home Assistant and the rest use. The names
# of its files stay: a second file with the same listener would stop a broker that is installed.
if [ "$MQTT_BROKER" = 127.0.0.1 ]; then
echo "==> broker"
sed "s/^listener .*/listener $MQTT_PORT/" "$SRC/mosquitto.conf" | put /dev/stdin /etc/mosquitto-homelab.conf
pve "pct exec $INVERTER_CTID -- bash -s -- $MQTT_USER" <<'REMOTE'
set -euo pipefail
user=$1
command -v mosquitto >/dev/null || {
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mosquitto >/dev/null
}
install -m 644 /etc/mosquitto-homelab.conf /etc/mosquitto/conf.d/homelab.conf
rm /etc/mosquitto-homelab.conf
# Rewritten only when the user or password changed.
old=$(cat /etc/mosquitto/passwd.from 2>/dev/null || true)
new=$({ echo "$user"; cat /etc/inverter-bridge.pass; } | sha256sum)
if [ "$old" != "$new" ]; then
  : > /etc/mosquitto/passwd
  mosquitto_passwd -b /etc/mosquitto/passwd "$user" "$(cat /etc/inverter-bridge.pass)"
  chown mosquitto: /etc/mosquitto/passwd && chmod 600 /etc/mosquitto/passwd
  printf '%s' "$new" > /etc/mosquitto/passwd.from
fi
systemctl enable -q mosquitto
systemctl restart mosquitto
REMOTE
fi

echo "==> bridges"
put "$READERS/inverter_bridge.py" /opt/inverter_bridge.py
for unit in $units; do
  put "$SRC/inverter-bridge.service" "/etc/systemd/system/$unit.service"
  solar env "$unit" | put /dev/stdin "/etc/$unit.env"
done
# Those of inverters that are no longer listed go. The others start again.
# shellcheck disable=SC2086 # one argument for each unit
pve "pct exec $INVERTER_CTID -- bash -s --" $units <<'REMOTE'
set -euo pipefail
for file in /etc/systemd/system/inverter-bridge*.service; do
  unit=$(basename "$file" .service)
  [[ " $* " == *" $unit "* ]] && continue
  systemctl disable -q --now "$unit"
  rm -f "$file" "/etc/$unit.env"
done
systemctl daemon-reload
systemctl enable -q "$@"
systemctl restart "$@"
REMOTE

echo "==> battery reader"
put "$READERS/battery_reader.py" /opt/battery_reader.py
put "$SRC/battery-reader.service" /etc/systemd/system/battery-reader.service
solar battery-env | put /dev/stdin /etc/battery-reader.env
pve "pct exec $INVERTER_CTID -- sh -c 'systemctl daemon-reload && systemctl enable -q battery-reader && systemctl restart battery-reader'"

echo "==> USB cable rules on $PVE"
printf '%s\n' "$names" | pve 'cat > /etc/inverter-cables'
pve 'install -m 755 /dev/stdin /usr/local/bin/inverter-attach' <"$SRC/inverter-attach.sh"
solar udev | pve 'cat > /etc/udev/rules.d/99-inverter.rules'
# After pve-guests, so that at boot the container is not started twice at once.
pve 'cat > /etc/systemd/system/inverter-attach.service' <<EOF
[Unit]
Description=Give the inverters' and batteries' USB cables to container $INVERTER_CTID
After=pve-guests.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/inverter-attach $INVERTER_CTID
EOF
# Proxmox refuses to start a container with a missing device, and the broker is in
# this one. So at boot a cable that is not there goes; inverter-attach puts it back.
pve 'cat > /etc/systemd/system/inverter-detach.service' <<EOF
[Unit]
Description=Let container $INVERTER_CTID start without its USB cables
After=pve-cluster.service
Before=pve-guests.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/inverter-attach $INVERTER_CTID drop-missing
[Install]
WantedBy=multi-user.target
EOF
pve 'systemctl enable -q inverter-detach'
pve 'systemctl daemon-reload && udevadm control --reload && udevadm trigger -s tty -c add && udevadm settle
  while read -r name; do
    if [ -c "/dev/$name" ]; then systemctl start inverter-attach; break; fi
  done </etc/inverter-cables'

check() { # <metrics port> <a line it serves when it is reading> <what it reads>
  echo "==> checking http://$INVERTER_HOST:$1/metrics"
  pve python3 - "http://$INVERTER_HOST:$1/metrics" "'$2'" "'$3'" <<'REMOTE'
import sys, time, urllib.request
url, reading, what = sys.argv[1:]
text = None
for _ in range(30):
    try:
        text = urllib.request.urlopen(url, timeout=2).read().decode()
    except OSError:
        pass
    if text and "\n" + reading in text:
        sys.exit(print(f"    reading the {what}"))
    time.sleep(1)
if text is None:
    sys.exit(f"nothing answers on {url}")
print(f"    running, waiting for the {what}")
REMOTE
}
for port in $ports; do check "$port" 'inverter_up 1' "inverter"; done
check "$BATTERY_METRICS_PORT" 'battery_pack_up{pack="1"} 1' 'first battery'
if pve "grep -qE '^usb[0-9]+:.*host=10c4:ea60' /etc/pve/qemu-server/*.conf"; then
  echo "==> BEFORE moving the cable: pin Home Assistant's Zigbee stick to its port,"
  echo "    see \"Moving a cable to Proxmox\" in proxmox/README.md"
fi
