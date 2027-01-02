import { DAY, expected, fullToday, hindsight, learnFrom, lookBack, now, predict, reports, withRoom, type Ahead, type Clock, type Colour, type Energy, type FullToday, type Hindsight, type InverterDriver, type Point, type Reading, type Source, type Span, type State, type System } from "../core";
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
/** Whether the battery gets full today. `weather`: the sun is a weather forecast's. null: it has been full today, or too little is known. */
export async function batteryAhead(system: System, clock: Clock, state: State, t: number): Promise<FullToday & { weather: boolean } | null> {
  const { driver, source, since, wrongClock, fullAt, config } = system, span = driver.metrics.solarPower ? learnFrom(t, clock, since) : null;
  if (!span || state.charge == null || !state.readings.capacity) return null;
  const [made, used, charge, { got }, k, said] = await Promise.all([source.series("solarPower", span), source.series("loadPower", span), source.series("charge", span),
    source.full(Math.max(300, t - clock.midnight(t)), t), harvest(system), driver.metrics.forecastLeft ? source.average("forecastLeft", 300) : null]);
  if (got != null) return null;
  const ahead = (points: Point[]) => predict(points, t, clock, wrongDay(wrongClock));
  const sun = ahead(withRoom(made, charge, fullAt, clock)), plain = ahead(made), load = ahead(used);
  if (!sun || !plain || !load) return null;
  // The forecast gives only a sum. The days before say how it is spread over the day.
  const weather = k > 0 && said != null && plain.left > .05, scale = weather ? said * k / plain.left : 1;
  // The limit is each inverter's own, and it is not known here how many are in parallel.
  const answer = fullToday(state, { solar: sun.points.map(([at, w]) => [at, w * scale]), load: load.points, t, end: clock.addDays(t, 1), fullAt, limited: !config.parallel });
  return answer && { ...answer, weather };
}
/** How that has done on the last days. One read for all of them. null: there are no panels, or too few days to judge by. */
export async function solarBefore({ driver, source, since, wrongClock }: System, clock: Clock, t: number): Promise<Hindsight | null> {
  const span = driver.metrics.solarPower ? lookBack(t, clock, since) : null;
  return span && hindsight(await source.series("solarPower", span), t, clock, since, wrongDay(wrongClock));
}
/** The last 24 hours, up to the last whole step. */
export function lastDay(step = 300): Span { const t1 = Math.floor(now() / step) * step; return { t0: t1 - DAY, t1, step }; }
