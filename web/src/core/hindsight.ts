import { ENOUGH, LEARN, PACE, byDay, isWhole, learnFrom, predict, sumOf } from "./predict";
import type { Clock } from "./time";
import type { Point, Span } from "./types";

/* How good the prediction has been: it is made again for each past day as it was the evening before,
   from the readings there were then. So nothing has to be kept, and the days from before this existed count too. */

/** The most days to look back on. */
export const CHECKED = 14;

/** kWh expected for a day the evening before, and made on it. The day is given by its midnight. */
export interface Checked { day: number; expected: number; made: number }
export interface Hindsight {
  days: Checked[];
  /** kWh between expected and made, on average, whichever was more. */
  off: number;
}

/** `made` is as for predict(), over the span of lookBack(). null: too few days to judge by. */
export function hindsight(made: Point[], t: number, clock: Clock, since: number, skip: (midnight: number) => boolean = () => false): Hindsight | null {
  const all = byDay(made, clock), days: Checked[] = [];
  for (let n = -CHECKED; n < 0; n++) {
    const day = clock.addDays(t, n), slots = all.get(day);
    if (!slots || skip(day) || !isWhole(day, slots, clock)) continue;
    const evening = day - PACE, known = learnFrom(evening, clock, since);
    const said = known && predict(made.filter(([at]) => at >= known.t0 && at <= known.t1), evening, clock, skip);
    if (said) days.push({ day, expected: said.tomorrow, made: sumOf(slots) });
  }
  return days.length < ENOUGH ? null : { days, off: days.reduce((sum, d) => sum + Math.abs(d.expected - d.made), 0) / days.length };
}

/** The one span to read for all of those days: up to last midnight, from the first day that the first of them learns from. */
export function lookBack(t: number, clock: Clock, since: number): Span | null {
  // The evening before the third day to judge, the prediction has to have had its own days.
  if (since > clock.addDays(t, -(ENOUGH + 1 + ENOUGH))) return null;
  return { t0: Math.max(clock.addDays(t, -(CHECKED + 1 + LEARN)), since) + PACE, t1: clock.midnight(t), step: PACE };
}