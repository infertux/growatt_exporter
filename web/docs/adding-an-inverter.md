# Adding an inverter

A driver says where an inverter's readings are kept and what its settings are. It does not read the inverter: something else must already put the readings in the store, such as `reader/inverter_bridge.py`, Solar Assistant or a script of your own.

Growatt SPF and SRNE are there already, for inverters read through Solar Assistant. It uses the same topics for every make, so a driver for another make read through it is short: copy `src/drivers/srne.ts`, which starts from `...solarAssistant`, and change the id, the name and the rows.

The example below is for an inverter read some other way. "Acme" and its metric names are made up; use the names in your store. In VictoriaMetrics, `{__name__=~"acme_.+"}` lists them.

## 1. Write the driver

`src/drivers/acme.ts`:

```ts
import type { InverterDriver } from "../core/types";

export const acme: InverterDriver = {
  id: "acme",
  name: "Acme",
  metrics: {
    loadPower: "acme_load_watts",
    solarPower: "acme_pv_watts",
    gridPower: "acme_grid_watts",
    gridVolts: "acme_grid_volts",
    // This page has the battery above zero while charging. Turn it round if yours is the other way.
    batteryPower: { metric: "acme_battery_watts", scale: -1 },
    batteryVolts: "acme_battery_volts",
    charge: "acme_battery_soc",
    outputVolts: "acme_output_volts",
    temperature: "acme_temperature",
    // Any name of your own works too, for the lists below.
    busVolts: "acme_bus_volts",
  },
  energy: {
    // Counters in kWh. These two are in Wh.
    used: { metric: "acme_load_wh_total", scale: 0.001 },
    solar: { metric: "acme_pv_wh_total", scale: 0.001 },
  },
  // The Inverter page: {reading|unit|decimals}
  readings: [
    ["Load", "{loadPower|W|0}"],
    ["Grid", "{gridVolts|V|1}"],
    ["Internal bus", "{busVolts|V|0}"],
  ],
  settings: [],
  // Charges at which it changes over, marked on the battery bar.
  levels: () => [{ name: "Moves to grid", at: 25, colour: "grid" }],
};
```

Only `loadPower` is required. Leave out what the inverter does not report, and the parts of the page that need it are left out too.

## 2. List it

In `src/drivers/index.ts`:

```ts
export const drivers: InverterDriver[] = [growattSpf, srne, acme];
```

`npm test` now checks it too: every reading it shows must be one it has.

## 3. Use it

In `config.json`, by itself or next to another inverter:

```json
{ "id": "workshop", "name": "Workshop", "driver": "acme", "source": { "type": "victoria-metrics" }, "defaults": { "capacity": 5.1 } }
```

`capacity`, in kWh, is needed for "Full in about 2 hours". Give it in `defaults` if the inverter does not report it.

The name is what the page shows, so call it after the place, not the make.

## Two inverters of the same make

They share the driver. Tell their series apart with `match`: see [Several inverters](../README.md#several-inverters).

## What the numbers must be

| Reading | Meaning |
|---|---|
| `loadPower`, `solarPower`, `gridPower` | W, never below zero |
| `batteryPower`, `batteryAmps` | above zero while charging, below it in use. The page never shows the minus: it draws "From battery" and "Into battery" as two lines, and says "charging" or "in use" beside an amount |
| `charge`, `offAt`, `toGridAt`, `backAt` | %, from 0 to 100 |
| `gridVolts` | below 50 V counts as a power cut; change that with `gridVolts` in `config.json` |
| `energy` | counters that only rise, or start again from 0 |

## Things a driver can add

- `heartbeat`: a counter of messages. When it stops, the page says so, even if the store still repeats the last reading.
- `parallelLabel`: the label that differs between inverters in parallel, for `"parallel": true`.
- `notes`: sentences about an odd state. `growatt-spf.ts` explains when the inverter is putting the grid first.
- `defaults`: values to use until the inverter reports its own.
