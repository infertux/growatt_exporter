# Solar view

A web page for a home solar system: what is flowing where, today against yesterday, charts, totals, batteries and the inverter's settings. React and TypeScript, with no other libraries. One page can show several inverters of different makes.

## Try it

```bash
cd web
npm ci
npm run dev      # a made-up house, so no inverter is needed
npm test
```

To work on it with a real site's readings:

```bash
SOLAR_SITE=https://solar.example npm run dev
```

## Inverters it knows

| Make | `driver` | Read through | State |
|---|---|---|---|
| Growatt SPF | `growatt-spf` | [our reader](../install/README.md), or Solar Assistant | in daily use, on an SPF 3000TL HVM-24 |
| SRNE HF, HT, HFP, HEV, HESP | `srne` | [our reader](../install/README.md#srne) for one phase and one PV input, or Solar Assistant | in daily use, on an HF2440S130-H with our reader |

The make is a setting in `config.json`, not a choice on the page.

## How it fits together

```
config.json ─> system ─┬─ driver   what this make of inverter calls things   src/drivers
                       └─ source   where the readings are kept               src/sources
                              │
                        named readings, such as loadPower and charge         src/core/types.ts
                              │
                            pages                                            src/pages
```

Pages know only the names in `src/core/types.ts`. They never see a metric name, a query or a make of inverter, so a new inverter needs no change to them.

| To add | Write | List it in |
|---|---|---|
| An inverter | a driver, one file: [the guide](docs/adding-an-inverter.md) | `src/drivers/index.ts` |
| A store other than VictoriaMetrics | a `Source`; `demo.ts` is the simplest example | `src/sources/index.ts` |
| A battery that reports for itself | its metric names | `src/drivers/batteries.ts` |
| A tab | a component; see below | `src/pages/index.ts` |
| A chart of one more reading | one line | `SMALL` in `src/pages/Charts.tsx` |

The types say what each of these must have, and `npm run check` tells you what is missing.

### A tab

```tsx
import { W, useHere, useLoad } from "../core";
import { Facts, Panel } from "../components/ui";

export function Week() {
  const { system } = useHere();                                          // the chosen inverter
  const load = useLoad(() => system.source.average("loadPower", 7 * 86400));   // reads now and every two minutes
  return <Panel title="This week"><Facts rows={[["Average load", load == null ? "–" : W(load)]]} /></Panel>;
}
```

Then, in `src/pages/index.ts`: `{ id: "week", title: "Week", View: Week }`.

## config.json

Read when the page opens, so a site is set up without building anything. `public/config.json` is the demo's; put your own next to the built files. Every option is described in `SiteConfig` and `SystemConfig` in `src/core/types.ts`. A small one:

```json
{
  "title": "Solar",
  "timeZone": "Africa/Nairobi",
  "place": [-1.29, 36.82],
  "tariff": { "symbol": "KSh", "perKwh": 28 },
  "systems": [
    { "id": "house", "name": "House", "driver": "growatt-spf", "source": { "type": "victoria-metrics", "url": "api/v1/" }, "since": "2026-07-09" }
  ]
}
```

When your metrics or MQTT topics do not start as Solar Assistant's do, say so in the system's entry, and replace the note under the settings if it is not true for you:

```json
"names": { "metrics": "pv_", "topic": "my_house" }, "settingsNote": "Settings are changed on the inverter."
```

### Changing settings

With `control`, each inverter gets a Settings page, and All gets one with every inverter on it. The page has no rights of its own: it asks a service on the same site, which you provide. Put a login in front of it.

```json
"control": { "url": "settings", "signIn": "/login?next=" }
```

| Request | Answer |
|---|---|
| `GET settings` | `{"inverters": {"2": {"online": true, "settings": [...]}}}`, each setting with `name`, `value` and either `options` or `min` and `max` |
| `GET settings/change` | 200 when signed in, 401 when not |
| `POST settings/change` with `{"inverter": 2, "setting": "...", "value": "..."}` | 200 once the inverter reports the new value, or `{"error": "why not"}` |

The system needs its `inverter` number. [control](../control/README.md) is that service, for our reader over MQTT.

### Automations
A page of decisions: a question about a reading, with a yes and a no that each lead to another question or to something
to do. Every inverter is a moving line through them, and the last 24 hours can be played back to see what a flow would
have done.

With `control` in `config.json` they are real: the service that changes the settings keeps them, runs them day and night,
and says what they did. Each has to be turned on, and Automate on the settings page makes one from a setting as it is now.
Without it, as in the demo, they are examples in the browser that change nothing.

`src/core/flow.ts` has the rules, so that the page can show what a flow would do. The service has the same ones, in
[automations.py](../control/automations.py): change them together. Its `GET {url}` has `automations` with `version`, `flows` and `log`, and `POST {url}/change` takes
`{"automations": {"version", "flows"}}`. There a flow's `scope` is `"each"` or the inverter's number. A flow names readings
and settings, never a make. When a reading it needs is missing or old, it does nothing.
When an inverter stops reporting altogether, the service [sends an alert](../control/README.md#when-an-inverter-stops-reporting) by itself.

A flow can ask how much solar is still expected today, and tomorrow, in kWh from that inverter's panels. This is the
figure of [Solar still to come](#solar-still-to-come), never a weather forecast. So "charge from the grid tonight if tomorrow looks poor" means
"if the last two weeks were poor": **tomorrow's figure hardly moves for a cloudy day that is coming.** After midnight, tomorrow is the day after,
and the day that has begun is "today". Playing back the last 24 hours shows what would have been expected at each moment.
To run such a flow the service has to read the same store: [how](../control/README.md#solar-still-to-come). Until it can, the flow cannot be turned on.

### Solar still to come

The Now page says how much solar to expect for the rest of today and for tomorrow. It works this out in `src/core/predict.ts` from what the panels made at each time of day on the last 14 days, and for today also from how today has gone so far. It needs three whole days of readings, no forecast service, and asks nobody outside the site.

It does not know the weather, so a sudden change in it is a surprise. It expects what the panels were *used* for: when the battery is often full by noon, the sun that was then turned away is not counted. Where Solar Assistant gives a weather forecast, "Solar still to come today" uses that instead; automations never do.

The service that runs the automations has the same in [predict.py](../control/predict.py): change them together. `control/tests/solar_cases.json` holds both to the same figures.

"Solar expected and made" shows whether to trust it: for up to 14 whole days, what the page expected the evening before beside what the panels made, and how far off that was on average. Nothing is kept for it. `src/core/hindsight.ts` makes the same prediction again for each day, from only the readings there were by that evening. It leaves out the days that the prediction leaves out, and is not there until three days can be judged, which takes a week of readings.

### Whether the battery gets full today

Under the battery's charge, the Now page says at about what time it is likely to be full, or what charge it should reach instead. `src/core/fill.ts` takes the solar expected for the rest of today and the house's usual use at each time of day, more or less of it by how today has gone, and runs them through the battery in quarter hours. "Full" is the system's `fullAt`, 97% unless the site says otherwise.

It is an estimate, and it does not know the weather, except where Solar Assistant gives a forecast. It says nothing once the battery got full today, or without a charge, a battery size (`capacity`, from the inverter or `defaults`) or three whole days of solar and use. It simplifies:

- **Losses** are fixed: 95% of the solar is stored, and 90% of what leaves the battery reaches the house. What the inverter itself uses is not counted.
- **The charge current limit** counts when the inverter reports it, at the battery's voltage now. It does not count for inverters read as one with `parallel`. That charging slows down near full is not counted.
- **The grid** is taken to stay as it is now, on or out. On it, the house uses nothing from the battery and all the solar goes into it, until the charge is back at "Back to battery at". Grid charging counts only if it is going on now, at the same power, and until then too.
- **Sun turned away**: in quarter hours when the battery was full, the solar is taken from the days when it was not. So this can count on more sun than "Solar still to come today". If it was full at that time on all of the days, the solar is as low as it was used, and the answer is too cautious.

### Savings, and totals as a file

With a `tariff`, Now and Totals say what the power that did not come from the grid would have cost. There is one price, so past days and months are at today's price too. Totals leaves out days it does not know both the power used and the grid power of.

Download CSV on Totals gives the days or months in its table, oldest first: dates as `2027-01-02` or `2027-01`, numbers without separators, units in the headings, and an empty cell where there are no usable readings.

### The main grid

An inverter only sees the grid power that goes through it. With a meter on the house's supply, `mains` adds a Main grid section to All: the power now, the last day, and kWh by day and month with their cost. All is there when the site has several inverters.

```json
"mains": {
  "name": "Main grid", "topic": "meters_mains", "since": "2027-01-02", "source": { "type": "victoria-metrics" },
  "part": { "name": "Cookers and showers", "topic": "meters_cookers" }
}
```

`part` is optional, and is one share of it that is counted by itself. Each publishes one JSON message to MQTT, here to `meters/mains` and `meters/cookers`, at least every minute, and mqtt-exporter makes series of it:

```json
{ "meter_power": 5980, "meter_energy": 12.34, "meter_volts": 228, "meter_amps": 26.2 }
```

Volts and amps can be left out. Publish 0 volts when the grid is out: that is how the page knows. When the messages stop, the page says so and does not show the last power as the power now. An example for Home Assistant is [automations-meters.yaml](https://github.com/eduuh/homelab/tree/main/network/homeassistant) in eduuh/homelab.

#### Prepaid units

With `control` as well, All gets Grid tokens: the units left on a prepaid meter (KPLC tokens), the day they run out, and where to put in what you buy. Nothing reads the utility's meter. You say once what it shows, and the service counts down from there with `meter_energy`, as [control](../control/README.md#prepaid-units) says. Put in what the meter shows again now and then, as two meters never agree to the last unit.

## Several inverters

Give each its own entry in `systems`, of any make. There can be any number. The site then opens on All: the house in a sentence, their power added up, a card for each with its power flowing, a chart of them side by side with their sum, and the solar made, power used and so on by day and month, for each and together. The menu next to the title opens each one's own pages, with the names you gave them.

Inverters that publish to one broker as `inverter_1`, `inverter_2` and so on, as our reader does, are told apart by `inverter`. Its batteries and totals go with it:

```json
"systems": [
  { "id": "house", "name": "House", "driver": "growatt-spf", "source": { "type": "victoria-metrics" }, "inverter": 1, "batteries": "battery-pack" },
  { "id": "workshop", "name": "Workshop", "driver": "growatt-spf", "source": { "type": "victoria-metrics" }, "inverter": 2, "batteries": "battery-pack", "since": "2027-01-15" }
]
```

`since` is the first full day of that inverter's readings.

When they share a store but not a broker, `match` says which series are whose. An empty value means "without that label":

```json
"systems": [
  { "id": "house", "name": "House", "driver": "growatt-spf", "source": { "type": "victoria-metrics", "match": { "site": "" } } },
  { "id": "workshop", "name": "Workshop", "driver": "srne", "source": { "type": "victoria-metrics", "match": { "site": "workshop" } }, "defaults": { "capacity": 5.1 } }
]
```

The label comes from whatever collects the readings, such as `labels` on a Prometheus scrape target. The page refuses to start when two entries would read the same series.

Inverters in parallel that feed one house and are read by one Solar Assistant can also be one entry, with `"parallel": true`. Their power is added up, and none is shown by itself.

The `victoria-metrics` source uses functions that plain Prometheus lacks. The web server has to pass `api/v1/query` and `api/v1/query_range` on to the store, and should pass nothing else: the store's other paths can delete.

## Deploying

A merge to `master` builds the page and puts the files on the branch `web-dist`. Serve them with any web server, or let Flux pull that branch: it holds a `kustomization.yaml` that makes a ConfigMap, `solar-page`, of them. The web server for that is in [install](../install/README.md#kubernetes).

## Accessibility

- Every chart can be reached with Tab and read with the left and right arrow keys, Home and End. A screen reader hears the lowest, highest and last value first.
- The flow pictures say their numbers in words. Colour never says something alone: there is always a word or a shape with it.
- With reduced motion, the dots stand still and the arrows still show the direction.

## Look

The colours, type and shapes copy the blog's theme, `build-log-theme` in eduuh/wira360. The four power colours are the page's own: every two of them can be told apart with any common colour blindness, in both themes.

The fonts are the Latin variable files of Inter, Space Grotesk and JetBrains Mono from Fontsource 5.2.8, each under the [SIL Open Font License 1.1](https://openfontlicense.org).
