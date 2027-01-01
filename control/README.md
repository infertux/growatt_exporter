# control

The service behind the page's [settings](../web/README.md#changing-settings) and [automations](../web/README.md#automations). Without it the page only shows readings.

- `solar_settings.py` passes a change on to the inverter over MQTT, and answers once the inverter reports the new value.
- `automations.py` runs the automations made on the page, day and night.
- `tokens.py` counts down the units on a prepaid grid meter, and warns before they run out.
- `automations.json` is what it starts with while nothing has been saved yet. It is off.

It needs [`inverter_bridge.py`](../reader) with `--control`, publishing to an MQTT broker. That program decides what can be changed, and to what.

## Run it

Python 3.13, with nothing to install: `python3 -I solar_settings.py`. It listens on port 8080. All settings are environment variables:

| | |
|---|---|
| `MQTT_ADDRESS`, `MQTT_USERNAME`, `MQTT_PASSWORD` | the broker, on port 1883 |
| `ORIGIN` | the page's address, such as `https://solar.example`. Changes from any other are refused |
| `AUTOMATIONS` | the file to keep the automations in, such as `/data/automations.json`. Put it where it survives a restart. `tokens.json` is kept next to it |
| `TZ` | your time zone, for automations that ask for the hour |
| `PLACE` | optional, `latitude,longitude`, for sunrise and sunset |

Run only one: each would run the automations.

An automation changes one setting of an inverter at most 12 times in 24 hours, and tries at most every 5 minutes. After a try that fails it waits longer each time, up to an hour. Saving the automations ends that longer wait. The same alert comes at most every 30 minutes. If the disk is full, changes made on the page are refused, and the saved automations run on.

## Prepaid units

It needs the [main grid meter](../web/README.md#the-main-grid) with `meter_energy`, a kWh counter that only goes up. After a restart it catches up from that counter.

How long the units last is what is left over the use a day of the last whole days, at most seven, so the first answer comes after a day. It warns on `sun/alert` 3 days before they run out, or as many as you choose on the page, and again on the last day or at 5 kWh. Each comes once until you put in units. Both are `urgent`. While the meter is silent nothing is counted, and the page says so, but no alert does.

`POST /settings/change` takes `{"tokens": {"version": 3, "add": 50}}`, or `left` for what the meter shows, or `warn` for the days. `GET /settings` has them under `tokens`, and is open: whoever can see the page sees the units left. Never send it the 20 digits of a token.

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
