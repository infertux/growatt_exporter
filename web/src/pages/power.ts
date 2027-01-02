import { DAY, expected, hindsight, learnFrom, lookBack, now, predict, reports, type Ahead, type Clock, type Colour, type Energy, type Hindsight, type InverterDriver, type Point, type Reading, type Source, type Span, type System } from "../core";
import type { Series } from "../components/LineChart";
import type { LegendEntry } from "../components/Legend";

/** The flows, on every chart and in every table in this order and these colours. None is ever below zero:
    the battery's two ways are two lines. */
export const POWER: [name: string, colour: Colour, id: Reading, dashed?: boolean][] = [["Load", "house", "loadPower"], ["Solar", "solar", "solarPower"], ["Grid", "grid", "gridPower"], ["From battery", "battery", "fromBattery"], ["Into battery", "battery", "intoBattery", true]];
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
export const powerOf = (driver: InverterDriver) => POWER.filter(([, , id]) => reports(driver, id));
export const powerLegend = (driver: InverterDriver) => powerOf(driver).map(([name, colour, , dashed]): LegendEntry => [name, colour, dashed ? "dash" : undefined]);
const ENERGY_BARS: [Energy, string, Colour][] = [["used", "Used", "house"], ["solar", "Solar made", "solar"], ["grid", "From grid", "grid"], ["out", "From battery", "battery"]];
export const barsOf = (driver: InverterDriver) => ENERGY_BARS.filter(([key]) => driver.energy[key]);
export const energyLegend = (driver: InverterDriver) => barsOf(driver).map(([, name, colour]): LegendEntry => [name, colour]);

export const readSeries = (source: Source, span: Span, list: typeof POWER): Promise<Series[]> =>
  Promise.all(list.map(async ([name, colour, id, dashed]) => ({ name, colour, dashed, points: await source.series(id, span) })));

/* A forecast is often for an array of another size, and the inverter only takes what the
   house and battery can use. So scale it by what the panels really made against it over
   the last 14 days. 0: there is no forecast. */
export async function harvest({ driver, source, demo }: System): Promise<number> {
  if (!demo && !driver.metrics.forecastPower) return 0;
  const [made, said] = await Promise.all([source.average("solarPower", 14 * DAY), source.average("forecastPower", 14 * DAY)]);
  return made && said && made > 0 ? Math.min(1.2, +(made / said).toFixed(3)) : 0;
}
const wrongDay = (wrongClock: System["wrongClock"]) => (day: number) => wrongClock.some(([a, b]) => day >= a && day < b);
/** What the panels should still make today and tomorrow, with what they have made today. null: there are no panels, or too few days to go by. */
export async function solarAhead({ driver, source, since, wrongClock }: System, clock: Clock, t: number): Promise<Ahead & { made: Point[] } | null> {
  const span = driver.metrics.solarPower ? learnFrom(t, clock, since) : null;
  if (!span) return null;
  const made = await source.series("solarPower", span), today = clock.midnight(t);
  const ahead = predict(made, t, clock, wrongDay(wrongClock));
  return ahead && { ...ahead, made: made.filter(([at]) => at > today) };
}
/** The same for an automation, at any moment up to the end of `made`. */
export function solarValues({ since, wrongClock }: System, clock: Clock, made: Point[], t: number): { solarLeft?: number; solarTomorrow?: number } {
  const ahead = expected(made, t, clock, since, wrongDay(wrongClock));
  return ahead ? { solarLeft: ahead.left, solarTomorrow: ahead.tomorrow } : {};
}
/** How that has done on the last days. One read for all of them. null: there are no panels, or too few days to judge by. */
export async function solarBefore({ driver, source, since, wrongClock }: System, clock: Clock, t: number): Promise<Hindsight | null> {
  const span = driver.metrics.solarPower ? lookBack(t, clock, since) : null;
  return span && hindsight(await source.series("solarPower", span), t, clock, since, wrongDay(wrongClock));
}
/** The last 24 hours, up to the last whole step. */
export function lastDay(step = 300): Span { const t1 = Math.floor(now() / step) * step; return { t0: t1 - DAY, t1, step }; }
