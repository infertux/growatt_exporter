import { DAY, W, now, type Colour, type Energy, type InverterDriver, type Point, type Reading, type Source, type Span, type System } from "../core";
import type { Series } from "../components/LineChart";
import type { LegendEntry } from "../components/Legend";

/** The four flows, on every chart and in every table in this order and these colours. */
export const POWER: [name: string, colour: Colour, id: Reading][] = [["Load", "house", "loadPower"], ["Solar", "solar", "solarPower"], ["Grid", "grid", "gridPower"], ["Battery", "battery", "batteryPower"]];
/** For lines that are batteries or inverters, by their order. */
export const LINES: Colour[] = ["battery", "battery-2", "house", "solar"];
/** One for each of any number of inverters. After the fourth the colours come round again, dashed. */
export const lineOf = (i: number): { colour: Colour; dashed: boolean } => ({ colour: LINES[i % LINES.length]!, dashed: i >= LINES.length });
/** Adds up lines that share their times. Where one has no point, the others still count. */
export function added(lines: Point[][]): Point[] {
  const sum = new Map<number, number>();
  for (const [t, v] of lines.flat()) sum.set(t, (sum.get(t) ?? 0) + v);
  return [...sum].sort((a, b) => a[0] - b[0]);
}
/** Those of them this inverter reports. */
export const powerOf = (driver: InverterDriver) => POWER.filter(([, , id]) => driver.metrics[id]);
export const powerLegend = (driver: InverterDriver) => powerOf(driver).map(([name, colour]): LegendEntry => [name === "Battery" ? "Battery, below 0 in use" : name, colour]);
const ENERGY_BARS: [Energy, string, Colour][] = [["used", "Used", "house"], ["solar", "Solar made", "solar"], ["grid", "From grid", "grid"], ["out", "From battery", "battery"]];
export const barsOf = (driver: InverterDriver) => ENERGY_BARS.filter(([key]) => driver.energy[key]);
export const energyLegend = (driver: InverterDriver) => barsOf(driver).map(([, name, colour]): LegendEntry => [name, colour]);

export const powerFormat = (v: number, name: string) => name !== "Battery" || Math.abs(v) < 1 ? W(v) : `${W(Math.abs(v))} ${v > 0 ? "charging" : "in use"}`;
export const readSeries = (source: Source, span: Span, list: [string, Colour, Reading][]): Promise<Series[]> =>
  Promise.all(list.map(async ([name, colour, id]) => ({ name, colour, points: await source.series(id, span) })));

/* A forecast is often for an array of another size, and the inverter only takes what the
   house and battery can use. So scale it by what the panels really made against it over
   the last 14 days. 0: there is no forecast. */
export async function harvest({ driver, source, demo }: System): Promise<number> {
  if (!demo && !driver.metrics.forecastPower) return 0;
  const [made, said] = await Promise.all([source.average("solarPower", 14 * DAY), source.average("forecastPower", 14 * DAY)]);
  return made && said && made > 0 ? Math.min(1.2, +(made / said).toFixed(3)) : 0;
}
/** The last 24 hours, up to the last whole step. */
export function lastDay(step = 300): Span { const t1 = Math.floor(now() / step) * step; return { t0: t1 - DAY, t1, step }; }
