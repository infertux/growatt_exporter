# control

The service behind the page's [settings](../web/README.md#changing-settings) and [automations](../web/README.md#automations). Without it the page only shows readings.

- `solar_settings.py` passes a change on to the inverter over MQTT, and answers once the inverter reports the new value.
- `automations.py` runs the automations made on the page, day and night.
- `automations.json` is what it starts with while nothing has been saved yet. It is off.

It needs [`inverter_bridge.py`](../reader) with `--control`, publishing to an MQTT broker. That program decides what can be changed, and to what.

## Run it

Python 3.13, with nothing to install: `python3 -I solar_settings.py`. It listens on port 8080. All settings are environment variables:

| | |
|---|---|
| `MQTT_ADDRESS`, `MQTT_USERNAME`, `MQTT_PASSWORD` | the broker, on port 1883 |
| `ORIGIN` | the page's address, such as `https://solar.example`. Changes from any other are refused |
| `AUTOMATIONS` | the file to keep the automations in, such as `/data/automations.json`. Put it where it survives a restart |
| `TZ` | your time zone, for automations that ask for the hour |
| `PLACE` | optional, `latitude,longitude`, for sunrise and sunset |

Run only one: each would run the automations.

An automation changes one setting of an inverter at most 12 times in 24 hours, and tries at most every 5 minutes. After a try that fails it waits longer each time, up to an hour. Saving the automations ends that longer wait. The same alert comes at most every 30 minutes. If the disk is full, changes made on the page are refused, and the saved automations run on.

## In front of it

**It has no login of its own.** It believes the header `X-authentik-username`, so only your proxy may be able to reach it, and the proxy has to:

- pass `/settings` and `/settings/change` on, on the page's own address. `/settings` can be open: it changes nothing.
- ask for a sign-in on `/settings/change`, answer 401 without one, and set that header itself, in place of any that was sent.

Then add `control` to the page's [config.json](../web/README.md#changing-settings).

## Kubernetes

`kustomization.yaml` makes a ConfigMap, `solar-control`, of the files. The Deployment is yours, because it holds the broker's password. Pin a commit rather than follow `master`, so that a change here cannot reach that password before you have read it. [eduuh/homelab](https://github.com/eduuh/homelab/blob/main/cluster/monitoring/solar-settings.yaml) does all this with Flux, ingress-nginx and Authentik.

## Tests

```bash
python3 -m unittest discover -s control/tests
```

The rules of an automation are also in `web/src/core/flow.ts`, so that the page can show what one would do. Change them together.
