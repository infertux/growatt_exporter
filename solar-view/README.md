# Solar view

The page at `sun.eduuh.com` (home network only): battery, solar, grid and house load, in the style of Solar Assistant.
It is one static file, `index.html`, with no build step.

It reads `/api/v1/query` and `/api/v1/query_range` on its own host, in the Prometheus format, and expects `solar_*` and `battery_pack_*` series.

## Deploying

Merge to `master`. Flux in [eduuh/homelab](https://github.com/eduuh/homelab) pulls this folder and the page changes within a few minutes.
The web server, its config, the data store and the address are in homelab, in `cluster/monitoring/solar-view.yaml`.

## What is worked out, not read

- **Solar forecast**: Solar Assistant's, scaled by what the panels really made against it over 14 days (about a third).
- **"The inverter is putting the grid first"**: read off the power flows, because the exporter drops text readings such as the inverter's mode.
- **Money saved**: uses `KES_PER_KWH` at the top of the page's script.
- **When the battery got full**: the first moment of the day at `FULL` (97%) or more after an hour below it. It is left out from 11 September to 29 November 2026, when the readings were stored with a clock about 12 hours wrong (`WRONG_CLOCK`). Every other time of day in that stretch is wrong as well.

The page also leaves out hours in which Solar Assistant was stuck repeating one value.
