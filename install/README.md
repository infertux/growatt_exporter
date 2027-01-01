# Your own solar page

Reads a Growatt SPF or SRNE inverter over USB, keeps every reading, and shows them on a [web page](../README.md#solar-page). It runs on one small machine, such as a Raspberry Pi:

```
inverter ──USB── inverter_bridge.py ─┐
batteries ─USB── battery_reader.py ──┴─ VictoriaMetrics ── nginx with the page, port 8080
```

| Way | When |
|---|---|
| [Docker](#docker) | The machine has Docker already |
| [Linux](#linux) | Debian, Ubuntu or Raspberry Pi OS, without Docker |
| [Proxmox container](#proxmox-container) | You have a Proxmox server |
| [Kubernetes](#kubernetes) | You have a cluster, and a history that the readings go to already |

CI follows the Docker, Linux and Kubernetes steps on every change here, the first two with a serial port that has no inverter on it. The Proxmox steps are not checked that way.

**Before you start**

- It reads Growatt SPF inverters, SRNE inverters of one phase with one PV input, and SRNE batteries. The batteries' cable is optional.
- SRNE inverters are new here, tried on one HF2440S130-H. See [SRNE](#srne).
- Only one program can read an inverter. Stop Solar Assistant, `growatt_exporter` or anything else that uses the cable.
- Plug the cable in and find its name with `ls -l /dev/serial/by-id/`. If two cables have the same name there, use `/dev/serial/by-path/`, and from then on leave each in its own port.
- The page has no login. Keep it on your own network.

## Docker

```bash
git clone --depth 1 https://github.com/eduuh/inverter-view solar
cd solar/install
cp env.example .env
```

Put your cable in `.env`, and your time zone in `config.json`. Then:

```bash
docker compose up -d --build
```

Open `http://<the machine>:8080`. If it says that the readings have stopped, `docker compose logs inverter-1` says why.

- **Batteries with a cable of their own:** set the three lines for them in `.env`, add `"batteries": "battery-pack"` to the inverter in `config.json`, and run the last command again.
- **A cable that was unplugged:** `docker compose up -d --force-recreate`. Docker does not start a container whose cable is missing.
- **Update:** `git pull`, then `docker compose build --pull --no-cache` and `docker compose up -d`. Your changes to `config.json` can make `git pull` stop; keep them with `git stash` before and `git stash pop` after.

## Linux

As root. This puts the programs in `/opt/solar`, the page in `/opt/solar-page` and your settings in `/etc/solar`.

<!-- linux: CI runs the blocks from here on -->
```bash
apt-get update
apt-get install -y python3 nginx curl git
git clone --depth 1 https://github.com/eduuh/inverter-view /opt/solar
git clone --depth 1 -b web-dist https://github.com/eduuh/inverter-view /opt/solar-page
curl -fsSL "https://github.com/VictoriaMetrics/VictoriaMetrics/releases/download/v1.159.0/victoria-metrics-linux-$(dpkg --print-architecture)-v1.159.0.tar.gz" | tar xz -C /usr/local/bin
```

That download is for 64-bit systems, `amd64` and `arm64`.

Your settings, with your own cable on the `PORT` line:

```bash
mkdir -p /etc/solar
cp /opt/solar/install/config.json /etc/solar/
sed -E 's/(inverter-[0-9]+|batteries):/127.0.0.1:/' /opt/solar/install/scrape.yaml > /etc/solar/scrape.yaml
cat > /etc/solar/inverter-1.env <<'EOF'
PORT=/dev/serial/by-id/usb-your-inverter-cable
BATTERY_KWH=5.1
METRICS_PORT=9105
MORE=
EOF
```

Put your time zone in `/etc/solar/config.json`. Then start it:

```bash
cp /opt/solar/install/*.service /etc/systemd/system/
sed -e 's|http://history:|http://127.0.0.1:|' -e 's|/usr/share/nginx/html|/opt/solar-page|' /opt/solar/install/nginx.conf > /etc/nginx/conf.d/solar.conf
systemctl daemon-reload
systemctl enable --now solar-history solar-bridge@1
systemctl reload-or-restart nginx
```
<!-- /linux -->

Open `http://<the machine>:8080`. If it says that the readings have stopped, `journalctl -u solar-bridge@1` says why.

- **Batteries with a cable of their own:** write the cable, how many batteries are linked on it and the number of their inverter to `/etc/solar/batteries.env`, as `CABLES=--cable /dev/serial/by-id/usb-your-battery-cable 2 1`. Add `"batteries": "battery-pack"` to the inverter in `/etc/solar/config.json`, and run `systemctl enable --now solar-batteries`.
- **Update:** `git -C /opt/solar pull`, `git -C /opt/solar-page pull`, then `systemctl restart solar-bridge@1`.

## Proxmox container

An unprivileged Debian container that gets the USB cable, with the [Linux](#linux) steps inside it. Handing over a device with `--dev0` needs Proxmox 8.2 or newer.

On Proxmox, with an id and a storage of yours:

```bash
pveam update
pveam available --section system | grep debian-12-standard     # use the name it shows below
pveam download local debian-12-standard_12.12-1_amd64.tar.zst
pct create 120 local:vztmpl/debian-12-standard_12.12-1_amd64.tar.zst --hostname solar \
  --unprivileged 1 --features nesting=1 --cores 1 --memory 512 --rootfs local-lvm:8 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1
pct set 120 --dev0 /dev/serial/by-id/usb-your-inverter-cable,gid=20
pct start 120
pct enter 120
```

`gid=20` is Debian's group `dialout`, which the programs read the cable as. The cable has the same name inside, so use it on the `PORT` line. A battery cable is `--dev1`. Then follow [Linux](#linux), inside the container.

- **A cable that was unplugged:** `pct reboot 120`. Proxmox does not start a container whose cable is missing; `pct set 120 --delete dev0` lets it start without.
- **A VM that takes the cable:** one with a USB device set by vendor and product ID can take it first. Set that device by its port instead.

[eduuh/homelab](https://github.com/eduuh/homelab/blob/main/network/deploy-inverter-lxc.sh) does this with a script run from another computer. It also installs an MQTT broker, and gives cables back to the container by itself when they are plugged in again.

## Kubernetes

Only the page and its web server. The readers stay on the machine that has the cables, and VictoriaMetrics is yours to run: `scrape.yaml` shows what it has to collect.

In a namespace for it, such as `solar`:

1. Your settings: `kubectl -n solar create configmap solar-config --from-file=config.json`
2. Your VictoriaMetrics, under the name `history`: `kubectl -n solar create service externalname history --external-name <service>.<namespace>.svc.cluster.local`. Its port has to be 8428.
3. The page and the web server:

   ```bash
   kubectl apply --server-side -n solar -k "https://github.com/eduuh/inverter-view?ref=web-dist"
   kubectl apply --server-side -n solar -k "https://github.com/eduuh/inverter-view//install?ref=master"
   ```

Then point your ingress at the Service `solar-view`, port 80. It has no login.

To follow every change here by itself, let Flux pull both: [eduuh/homelab](https://github.com/eduuh/homelab/blob/main/cluster/monitoring/solar-view.yaml) does.

## More inverters

Number them 1, 2, 3. For inverter 2:

| | Docker | Linux and Proxmox |
|---|---|---|
| Read it | Copy `inverter-1` in `compose.yaml` to `inverter-2`, with its own device variable, `--number 2` and port `9107` | Copy `inverter-1.env` to `inverter-2.env`, with its own `PORT` and `METRICS_PORT=9107`, then `systemctl enable --now solar-bridge@2` |
| Keep it | Add `- inverter-2:9107` to `scrape.yaml` | Add `- 127.0.0.1:9107` to `/etc/solar/scrape.yaml` |
| Show it | Copy the entry in `config.json`, with its own `id` and `name`, and `"inverter": 2` | The same, in `/etc/solar/config.json` |
| Restart | `docker compose up -d --force-recreate` | `systemctl restart solar-history` |

The page then opens on all of them added up, with a button for each one. Everything else that `config.json` can hold is in the [page's README](../web/README.md#configjson).

## SRNE

**Inverter:** the same steps, with two changes.

- Tell the reader: `MORE=--make srne` in `inverter-1.env`, or `--make, srne` in the `command` in `compose.yaml`.
- Tell the page: `"driver": "srne"` in `config.json`.

Its registers come from SRNE's protocol and other open readers, tried on one HF2440S130-H. So compare once with the inverter's own screen, with the reader stopped:

```bash
python3 reader/inverter_bridge.py --make srne --port /dev/serial/by-id/usb-your-inverter-cable --once
```

`battery_1/current` must be above zero while the battery charges. `inverter_1/grid_power` is volts times amps, so a little high. While the inverter reports that it does not hear from the battery (fault 58), no charge is published, because it is a guess then. `--dump` prints the raw registers.

**Batteries:** most answer as they are. The 280 Ah SR-EOS08B-24 needs `--protocol modbus` in front of `--cable`.

## Home Assistant

`inverter_bridge.py` also publishes to an MQTT broker, and Home Assistant finds the readings there by itself. Give it `--broker <address> --user <user> --password-file <file>`:

- **Docker:** add them to the `command` of `inverter-1`, and the file to its `volumes`.
- **Linux and Proxmox:** put the password in `/etc/solar/mqtt.pass`, readable by root only. Run `systemctl edit solar-bridge@1` and add `[Service]` and `LoadCredential=mqtt:/etc/solar/mqtt.pass`. In `inverter-1.env`, set `MORE=--broker <address> --user <user> --password-file /run/credentials/solar-bridge@1.service/mqtt`, and restart it.

It only reads. With `--control` as well, Home Assistant, or anything else that may use the broker, can change the output and charging priority, and the charges at which it switches off (5 to 15%), moves to the grid and goes back to the battery. On a Growatt the charges need a lithium battery. Nothing else can be written. **Changing the output priority can cut the power for a moment.**
