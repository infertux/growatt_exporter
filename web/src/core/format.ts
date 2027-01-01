import type { Reading, Readings, State } from "./types";

export const watts = (w: number): [string, string] => Math.abs(w) >= 999.5 ? [(w / 1000).toFixed(2), "kW"] : [String(Math.round(w)), "W"];
export const W = (w: number) => watts(w).join(" ");
/** For an axis: 0, 0.5 kW, 1 kW */
export const kW = (v: number) => v === 0 ? "0" : `${+(v / 1000).toFixed(2)} kW`;
export const kwh = (v: number | null | undefined) => v == null ? "–" : v.toFixed(1);
export const percent = (v: number) => `${Math.round(v)}%`;
/** The charge now, with a decimal when that is known. */
export const chargeOf = (s: State) => s.charge == null ? "–" : `${s.readings.chargeTenths == null ? s.charge : s.charge.toFixed(1)}%`;
export const lasted = (s: number) => s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, "0")} min`;
export const ago = (s: number) => s < 90 ? `${Math.max(1, Math.round(s))} s ago` : `${Math.round(s / 60)} min ago`;
export const hours = (h: number) => h < 1 ? `${Math.max(5, Math.round(h * 12) * 5)} minutes` : h < 1.25 ? "an hour" : `${Math.round(h * 2) / 2} hours`;

/** An amount of power or current of a battery, said in words instead of with a minus. */
export const wayOf = (v: number, said: string) => /[1-9]/.test(said) ? `${said} ${v > 0 ? "charging" : "in use"}` : said;
const SIGNED: ReadonlySet<Reading> = new Set(["batteryPower", "batteryAmps"]);

const HOLE = /\{(\w+)\|([^|}]*)\|(\d+)\}/g;
/** "{gridVolts|V|1}, {gridHz|Hz|1}" -> "231.0 V, 50.0 Hz". What a battery gives or takes comes out as "12.0 A in use". */
export const fill = (text: string, readings: Readings) => text.replace(HOLE, (_, id: string, unit: string, digits: string) => {
  const v = readings[id];
  if (v == null) return "–";
  const say = (v: number) => v.toFixed(+digits) + (unit === "%" ? "" : " ") + unit;
  return SIGNED.has(id) ? wayOf(v, say(Math.abs(v))) : say(v);
});
export const holes = (text: string) => [...text.matchAll(HOLE)].map(m => m[1]!);
