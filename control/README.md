# control

The service behind the page's [settings](../web/README.md#changing-settings) and [automations](../web/README.md#automations). Without it the page only shows readings.

- `solar_settings.py` passes a change on to the inverter over MQTT, and answers once the inverter reports the new value.
- `automations.py` runs the automations made on the page, day and night.
- `predict.py` works out the solar still to come, for automations that ask for it.
- `tokens.py` counts down the units on a prepaid grid meter, and warns before they run out.
- `silence.py` sends an alert when an inverter stops reporting.
- `automations.json` is what it starts with while nothing has been saved yet. It is off.

It needs [`inverter_bridge.py`](../reader) with `--control`, publishing to an MQTT broker. That program decides what can be changed, and to what.

## Run it

Python 3.13, with nothing to install: `python3 -I solar_settings.py`. It listens on port 8080. All settings are environment variables:

| | |
|---|---|
| `MQTT_ADDRESS`, `MQTT_USERNAME`, `MQTT_PASSWORD` | the broker, on port 1883 |
| `ORIGIN` | the page's address, such as `https://solar.example`. Changes from any other are refused |
| `AUTOMATIONS` | the file to keep the automations in, such as `/data/automations.json`. Put it where it survives a restart. `tokens.json` and `silence.json` are kept next to it |
| `TZ` | your time zone, for automations that ask for the hour |
| `PLACE` | optional, `latitude,longitude`, for sunrise and sunset |
| `HISTORY`, `SITE` | optional, both or neither: [solar still to come](#solar-still-to-come) |

Run only one: each would run the automations.

An automation changes one setting of an inverter at most 12 times in 24 hours, and tries at most every 5 minutes. After a try that fails it waits longer each time, up to an hour. Saving the automations ends that longer wait. The same alert comes at most every 30 minutes. If the disk is full, changes made on the page are refused, and the saved automations run on.

## Solar still to come

An automation can ask how much solar is still expected today and tomorrow. That is worked out from the last 14 days, as [on the page](../web/README.md#solar-still-to-come), and MQTT only says what is so now. So this one question needs the metrics store; nothing else here does.

| | |
|---|---|
| `HISTORY` | the store's API as seen from the service, such as `http://history:8428/api/v1/`. Only `query_range` is asked for, every 5 minutes |
| `SITE` | the page's own `config.json`, such as `/etc/solar/config.json`. It says which readings are whose, `timeZone`, `since` and `wrongClock`, so that both come to the same figure. Restart the service when it changes |

It works for each system in `config.json` with an `inverter` number and a `victoria-metrics` source. Without the two settings, or with a mistake in them, which is then in the log, everything else runs as before, and an automation that asks this cannot be turned on. One that is on does nothing while:

- there are fewer than three whole days of readings,
- the last reading in the store is more than half an hour old, also because the store does not answer,
- the inverter itself is silent.

**It does not know the weather.** Tomorrow's figure is a usual day of the last two weeks, and a cloudy day that is coming hardly changes it. Nothing that asks this is on, or even there, until you make it.

## When an inverter stops reporting

An automation does nothing without its readings, so when a reader dies or a cable comes out, the alert for a low battery goes quiet too. The service therefore sends an alert of its own on `sun/alert`, without an automation: "Inverter 2 stopped reporting", after 5 minutes without any reading of that inverter. It is `urgent`. A reader sends every 5 seconds and starts again after a minute without success, so 5 minutes leaves room for that and for a restart of its machine. It is `SILENT` in `silence.py`.

- There is one alert for a silence. Once readings have come for a minute there is a message that they are back, which is not `urgent`. A cable that only lets a reading through now and then is one silence.
- An inverter is watched from the first reading the service hears, and that is kept in `silence.json`. One that never reported is not missed. One that you take away is told once.
- After a restart of the service, or while it has lost the broker, silence is not counted. The 5 minutes start again when it is connected.

**It cannot tell you that the service itself or the broker is down.** Then no alert is sent at all, this one and those of automations alike, and the service does not make up for it later. The same goes for whatever passes `sun/alert` on to you, and for a power or network failure that takes them all. Only something outside can notice that: let a monitor on another machine ask the service's `/healthz`, and watch the broker as well, as `/healthz` also answers without it. A broker connection that drops every few minutes keeps it from ever counting to 5.

It also does not notice one reading that is missing while others of the inverter come, such as the battery's charge, nor a silent grid meter, nor an inverter that sends wrong numbers.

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

The rules of an automation are also in `web/src/core/flow.ts`, so that the page can show what one would do, and the solar still to come in `web/src/core/predict.ts`. Change them together. Both sides run the cases in `tests/solar_cases.json`.
