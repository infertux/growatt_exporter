import type { Clock } from "./time";
import type { Point, Span } from "./types";

/* What the panels will make, from what they made on the days before. It knows nothing of the
   weather: today is a usual day, made larger or smaller by how today has gone so far, and
   tomorrow is a usual day. In return it needs no forecast service, it is right about shade and
   the way the panels face, and it counts only what the house and battery leave room for. */

/** Days to learn from, and the fewest that will do. */
export const LEARN = 14, ENOUGH = 3;
/** Seconds between two points. */
export const PACE = 900;
/** Seconds after the last reading from which an automation is not told what to expect. */
export const OLD = 1800;
/** How much of a usual day today's sun is weighed against: a dark first hour says little about the afternoon. */
const DOUBT = .25;

export interface Ahead {
  /** W expected from now to the end of today and through tomorrow, each at the end of its step. */
  points: Point[];
  /** kWh expected from now to midnight, and tomorrow. */
  left: number; tomorrow: number;
  /** kWh made on the days it learned from, lowest and highest, without the one most out of line at each end when there are many. */
  range: [low: number, high: number];
  /** How many days those are. */
  days: number;
}

const kWh = (watts: number, seconds = PACE) => watts * seconds / 3.6e6;

/** W by step of the day, for each day by its midnight. */
export function byDay(made: Point[], clock: Clock) {
  const days = new Map<number, Map<number, number>>();
  let day = 0, end = 0;   // they come in order, so a day is looked up once
  for (const [at, watts] of made) {
    if (at <= day || at > end) end = clock.addDays(day = clock.midnight(at - 1), 1);
    const slot = Math.round((at - day) / PACE);   // a point at midnight ends the day before
    if (!days.has(day)) days.set(day, new Map());
    days.get(day)!.set(slot, Math.max(0, watts));
  }
  return days;
}
/** A day with a hole in it would pass for a dark one. */
export const isWhole = (day: number, slots: Map<number, number>, clock: Clock) => slots.size >= .95 * (clock.addDays(day, 1) - day) / PACE;
export const sumOf = (slots: Map<number, number>) => kWh([...slots.values()].reduce((a, b) => a + b, 0));

/** `made` is W from the panels in steps of PACE, each point at the end of its step, from some days ago up to `t`.
    null: too few whole days to say. `skip` leaves out a day, given by its midnight. */
export function predict(made: Point[], t: number, clock: Clock, skip: (midnight: number) => boolean = () => false): Ahead | null {
  const today = clock.midnight(t), days = byDay(made.filter(([at]) => at <= t), clock);
  const so = days.get(today) ?? new Map<number, number>();
  const whole = [...days].filter(([day, slots]) => day < today && !skip(day) && isWhole(day, slots, clock)).map(d => d[1]);
  if (whole.length < ENOUGH) return null;

  const usual = (slot: number) => { const v = whole.flatMap(d => d.get(slot) ?? []); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
  const most = (slot: number) => Math.max(0, ...whole.map(d => d.get(slot) ?? 0));
  const totals = whole.map(sumOf).sort((a, b) => a - b), cut = totals.length >= 7 ? 1 : 0;
  const doubt = DOUBT * totals.reduce((a, b) => a + b, 0) / totals.length;
  // Only the steps that today has are compared, so that a gap in its readings is not taken for clouds.
  let got = 0, usually = 0;
  for (const [slot, watts] of so) { got += kWh(watts); usually += kWh(usual(slot)); }
  const scale = usually + doubt > 0 ? (got + doubt) / (usually + doubt) : 1;

  const points: Point[] = [], tomorrow = clock.addDays(t, 1);
  let left = 0, next = 0;
  for (let at = today + PACE; at <= tomorrow; at += PACE) {
    if (at <= t) continue;
    // A bright morning does not lift the panels over the most they have made at that time of day.
    const slot = Math.round((at - today) / PACE), watts = Math.min(usual(slot) * scale, most(slot));
    points.push([at, watts]);
    left += kWh(watts, Math.min(PACE, at - t));
  }
  for (let at = tomorrow + PACE, end = clock.addDays(t, 2); at <= end; at += PACE) {
    const watts = usual(Math.round((at - tomorrow) / PACE));
    points.push([at, watts]);
    next += kWh(watts);
  }
  return { points, left, tomorrow: next, range: [totals[cut]!, totals.at(-1 - cut)!], days: whole.length };
}

/** The span to read for it: whole steps, from the first day to learn from up to now. null: the readings, which
    began on the day `since`, are not old enough yet. */
export function learnFrom(t: number, clock: Clock, since: number): Span | null {
  if (since > clock.addDays(t, -ENOUGH)) return null;
  const first = Math.max(clock.addDays(t, -LEARN), since);
  return { t0: first + PACE, t1: first + Math.floor((t - first) / PACE) * PACE, step: PACE };
}

/** What an automation may go by at the moment `t`, from no later reading, so that it can also be asked about a
    moment that has passed. null: too few days, or the last reading is old. The server has the same in
    control/predict.py, and control/tests/solar_cases.json holds both to it. */
export function expected(made: Point[], t: number, clock: Clock, since: number, skip?: (midnight: number) => boolean): Ahead | null {
  const span = learnFrom(t, clock, since), known = span ? made.filter(([at, watts]) => at >= span.t0 && at <= span.t1 && Number.isFinite(watts)) : [];
  return known.length && t - known.at(-1)![0] <= OLD ? predict(known, t, clock, skip) : null;
}
