export const DAY = 86400;
export const HM = { hour: "2-digit", minute: "2-digit" } as const;
export const DM = { day: "numeric", month: "short" } as const;
export const now = () => Math.floor(Date.now() / 1000);

/** Days, months and times of day in one time zone. All times are seconds since 1970. */
export function makeClock(timeZone: string, locale = "en-GB") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const known = new Map<number, number>();   // quarter of an hour -> offset; no zone changes within one
  const offset = (t: number) => {
    const quarter = Math.floor(t / 900);
    let o = known.get(quarter);
    if (o == null) {
      const p = Object.fromEntries(parts.formatToParts(quarter * 900_000).map(x => [x.type, +x.value]));
      known.set(quarter, o = Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second) / 1000 - quarter * 900);
    }
    return o;
  };
  const start = (year: number, month: number, day: number) => { const u = Date.UTC(year, month, day) / 1000; return u - offset(u - offset(u)); };
  const local = (t: number) => new Date((t + offset(t)) * 1000);
  const addDays = (t: number, n: number) => { const d = local(t); return start(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n); };
  const formats = new Map<string, Intl.DateTimeFormat>();
  return {
    /** The midnight `n` days from the one that began the day of `t`. */
    addDays,
    midnight: (t: number) => addDays(t, 0),
    monthStart: (t: number) => { const d = local(t); return start(d.getUTCFullYear(), d.getUTCMonth(), 1); },
    /** "2026-07-09" -> its midnight */
    parse: (date: string) => { const [y, m, d] = date.split("-").map(Number); return start(y!, m! - 1, d!); },
    /** "2026-07-09", in any locale. */
    iso: (t: number) => local(t).toISOString().slice(0, 10),
    format: (t: number, options: Intl.DateTimeFormatOptions) => {
      const key = JSON.stringify(options);
      let f = formats.get(key);
      if (!f) formats.set(key, f = new Intl.DateTimeFormat(locale, { timeZone, ...options }));
      return f.format(t * 1000);
    },
  };
}
export type Clock = ReturnType<typeof makeClock>;

/** Sunrise and sunset of the day whose local noon is given, from the sunrise equation. */
export function sun(noon: number, [lat, lon]: [number, number]): [number, number] {
  const rad = Math.PI / 180, J0 = 2451545, unix = 2440587.5;
  const n = Math.round(noon / DAY + unix - J0 + lon / 360), js = J0 + .0009 + n - lon / 360;
  const M = (357.5291 + .98560028 * (js - J0)) % 360 * rad, C = 1.9148 * Math.sin(M) + .02 * Math.sin(2 * M) + .0003 * Math.sin(3 * M);
  const L = (M / rad + 102.9372 + C + 180) % 360 * rad, transit = js + .0053 * Math.sin(M) - .0069 * Math.sin(2 * L);
  const dec = Math.asin(Math.sin(L) * Math.sin(23.44 * rad));
  const cos = (Math.sin(-.83 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  const half = Math.acos(Math.min(1, Math.max(-1, cos))) / rad / 360;   // clamped: inside the polar circles the sun may not set
  return [(transit - half - unix) * DAY, (transit + half - unix) * DAY];
}
/** The nights that touch a span. */
export function nights(clock: Clock, place: [number, number], t0: number, t1: number): [number, number][] {
  const out: [number, number][] = [];
  for (let d = clock.addDays(t0, -1); d < t1; d = clock.addDays(d, 1)) {
    const from = sun(d + DAY / 2, place)[1], to = sun(clock.addDays(d, 1) + DAY / 2, place)[0];
    if (to > t0 && from < t1 && to > from) out.push([from, to]);
  }
  return out;
}
