# inverter-view

See what your solar inverters and batteries are doing, now and over time. The parts:

- [**Solar page**](#solar-page): a web page of your readings.
- [**reader**](reader): reads Growatt SPF and SRNE inverters and SRNE batteries over USB, for the page, Prometheus and Home Assistant. Python, with nothing to install.
- [**control**](control): changes the inverters' settings from the page, and runs its automations.
- [**proxmox**](proxmox): runs the readers in a Proxmox container, for any number of inverters and batteries.
- [**growatt_exporter**](#growatt_exporter): works without the others. A small C program that reads a Growatt inverter for Prometheus and Home Assistant. This repo is a fork of [infertux/growatt_exporter](https://github.com/infertux/growatt_exporter), where it comes from.

## Run it

[The install guide](install/README.md) sets up the page with an inverter on a USB cable: on Docker, on plain Linux, or in a Proxmox container. It reads the inverter with `reader`, not with `growatt_exporter`, whose metrics the page does not know.

To only look at the page, with made-up readings: [Try it](web/README.md#try-it).

## Solar page

[web](web/README.md) shows the readings of one inverter or several, each by itself and all added up, for Growatt SPF and other makes.
These pictures are of its demo, a made-up house with two inverters. [Try it](web/README.md#try-it) yourself: no inverter is needed.

**All inverters**: with more than one, the page opens on all of them: their power added up, and where it flows in each. Below that are the main grid meter, if you have one, and the inverters side by side.

![Overview of all inverters: power added up, and the power flow and battery of each](doc/solar-page-all.png)

**Now**: the power flowing between the panels, grid, battery and house, the last 24 hours, and the grid's outages over 30 days. Below that is today against yesterday.

![Now tab: battery charge, power flow and the last 24 hours](doc/solar-page-now.png)

**Charts**: power, battery charge, grid voltage and inverter temperature, over a day, a week, a month or everything.

![Charts tab: power, battery, grid voltage and inverter temperature](doc/solar-page-charts.png)

**Totals**: energy used, made, and taken from the grid and battery by day or month, what that saved, the highest load, and when the battery got full. The table can be downloaded as CSV.

![Totals tab: energy by day, highest load and when the battery got full](doc/solar-page-totals.png)

**Batteries**: each battery's charge, current, temperature, cycles and cell voltages, checked against what the inverter says.

![Batteries tab: two batteries, their cells, and a comparison with the inverter](doc/solar-page-batteries.png)

**Inverter**: its readings and settings.

![Inverter tab: readings and settings](doc/solar-page-inverter.png)

**Settings**: change each inverter's everyday settings. This needs [control](control), and the demo does not have it.

![Settings page: the power source, charging and battery limits of two inverters](doc/solar-page-settings.png)

**Automations**: decisions about the readings that change a setting or send an alert, and what each would have done in the last 24 hours. With [control](control) they run day and night. Without it they are only a trial.

![Automations tab: a low-battery automation as a tree of decisions, and its last 24 hours](doc/solar-page-automations.png)

## growatt_exporter

growatt_exporter is a standalone program written in C that can query [Growatt](https://www.growattenergy.com/) solar inverters and output metrics compatible with Prometheus, Grafana, MQTT and Home Assistant.
This allows to monitor PV production, battery status, etc. on a nice Grafana interface.

This has been tested extensively on the [SPF 5000 ES](https://www.growattenergy.com/product/growatt-spf-5000-es-off-grid/) but should work with any product offering a RS485 interface.

### Screenshots

![PV Production](doc/pv-production.png)
![Inverter Output](doc/inverter-output.png)
![Home Assistant](doc/home-assistant.png)

The complete list of sensors can be found in [growatt.h](src/growatt.h).

### Build

#### From source

```bash
apt install clang libbsd-dev libconfig-dev libmodbus-dev libmosquitto-dev mosquitto mosquitto-clients
make
```

#### Using Docker

```bash
./docker-build.sh
```

### Install

1. Install runtime dependencies:

`apt install libconfig11 libmodbus5 libmosquitto1`

2. Copy binary:

`cp growatt_exporter /opt/growatt-exporter`

3. Create config file `/etc/growatt-exporter.conf`:

```
device_or_uri = "/dev/ttyUSB0"

prometheus = {
  port = 1234
}

mqtt = {
  host = "10.0.0.1"
  port = 1883
  username = "homeassistant"
  password = "foobar"
}
```

If you enable MQTT, set `host`, `port`, `username`, and `password`. Only `id` is optional.

4. Create systemd service file `/etc/systemd/system/growatt-exporter.service`:

```systemd
[Unit]
After=network.target

[Service]
ExecStart=/opt/growatt-exporter /etc/growatt-exporter.conf
Restart=on-failure
RestartSec=10
PrivateTmp=true
ProtectHome=true
ProtectProc=invisible
ProtectSystem=full

[Install]
WantedBy=multi-user.target
```

5. Enable and start systemd service:

`systemctl enable --now growatt-exporter`

#### Inverter clock

The exporter only reads from the inverter by default.
Add `sync_clock = true` to also correct the inverter clock at startup and once a day.
It uses the local time zone of the machine running the exporter, so make sure that is right (check with `timedatectl`).

## Kudos

The "Growatt OffGrid SPF5000 Modbus RS485 RTU Protocol" PDF document has been a very valuable resource. A copy of it is included in this Git repository. Thank you to the original author for their work.

## Other brands

Would like to monitor Epever/Epsolar Tracer solar charge controllers instead? Here is a sister repository for that: https://github.com/infertux/epever_exporter

## Other approaches

- Blog post: https://www.splitbrain.org/blog/2023-11/03-growatt_and_home_assistant
- Reading Modbus registers via Home Assistant: https://github.com/home-assistant/core/issues/94149
- https://github.com/rspring/Esphome-Growatt

## License

AGPLv3+
