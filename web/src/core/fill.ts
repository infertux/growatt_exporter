import { IDLE } from "./state";
import type { Clock } from "./time";
import type { Point, State } from "./types";

/* Whether the battery gets full today, and when: the sun and the use still to be expected, step by step,
   through the battery. The README lists what it leaves out. */

/** What is left of the panels' power once it is in the battery, and of the battery's once it is in the house. */
export const STORED = .95, DELIVERED = .9;

/** Full at a time, or not today. `reach` is the highest charge in % it still charges to, or null when it only goes down. */
export type FullToday = { at: number } | { at: null; reach: number | null };

/** `solar` and `load` are W expected, each point at the end of its step. Only those after `t` and up to `end` count.
    null: the charge or the capacity is not known, or it is full already. `limited`: the charge current limit is for all of this power. */
export function fullToday(s: State, { solar, load, t, end, fullAt, limited = true }: { solar: Point[]; load: Point[]; t: number; end: number; fullAt: number; limited?: boolean }): FullToday | null {
  const { capacity, backAt, toGridAt, offAt, chargeAmps, batteryVolts, batteryFromGrid } = s.readings;
  if (s.charge == null || !capacity || capacity < 0 || s.charge >= fullAt) return null;
  const most = limited && chargeAmps && batteryVolts ? chargeAmps * batteryVolts : Infinity, use = new Map(load);
  // Only grid charging that is going on now is known of.
  const charging = s.gridUp ? batteryFromGrid ?? Math.min(s.battery - s.solar, s.grid) : 0, fromGrid = charging > IDLE ? charging : 0;
  let onGrid = s.gridUp && (fromGrid > 0 || s.grid > IDLE && s.grid > s.load / 2);
  // On the grid although the battery could take over: it was set so, and stays.
  const stays = onGrid && (backAt == null || s.charge >= backAt);

  let charge = s.charge, before = t, reach: number | null = null;
  for (const [at, sun] of solar) {
    if (at <= t) continue;
    if (at > end) break;
    if (s.gridUp && toGridAt != null && charge <= toGridAt) onGrid = true;
    else if (!stays && backAt != null && charge >= backAt) onGrid = false;
    const into = Math.min(most, sun * STORED + (onGrid ? fromGrid : -(use.get(at) ?? 0) / DELIVERED));
    const next = Math.max(Math.min(charge, s.gridUp ? 0 : offAt ?? 0), charge + into * (at - before) / 3.6e6 / capacity * 100);
    if (next >= fullAt) return { at: before + (at - before) * (fullAt - charge) / (next - charge) };
    if (next > charge) reach = Math.max(reach ?? 0, next);
    charge = next; before = at;
  }
  return { at: null, reach };
}

/** What the panels made, with the steps in which the battery was full raised to what they made at that time on the days
    it was not: a full battery turns sun away, and today's may have room for it. */
export function withRoom(made: Point[], charge: Point[], fullAt: number, clock: Clock): Point[] {
  const full = new Set(charge.filter(([, v]) => v >= fullAt).map(([t]) => t)), open = new Map<number, [sum: number, n: number]>();
  const slot = (t: number) => t - clock.midnight(t - 1);
  for (const [t, w] of made) if (!full.has(t)) { const [sum, n] = open.get(slot(t)) ?? [0, 0]; open.set(slot(t), [sum + w, n + 1]); }
  return made.map(([t, w]) => { const o = full.has(t) && open.get(slot(t)); return [t, o ? Math.max(w, o[0] / o[1]) : w]; });
}
