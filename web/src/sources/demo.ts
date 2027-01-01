import { DAY, now } from "../core/time";
import { ENERGIES, type Energies, type Energy, type Point, type Reading, type Readings, type Source, type Span } from "../core/types";
import type { SourceKind } from ".";

/* A made-up house, for working on the page without an inverter. The same seed always gives the same house. */
const STEP = 300, SPAN = 62, KWH = 5.1, OFF = 15, TO_GRID = 20, BACK = 30;
interface Moment extends Record<Energy, number> { loadPower: number; solarPower: number; gridPower: number; gridVolts: number; batteryPower: number; fromBattery: number; intoBattery: number; charge: number; temperature: number; forecastPower: number }

/** options: seed, a number; part, only the heavy loads of that house. */
export const demo: SourceKind = {
  id: "demo",
  make({ options, clock, outVolts, fullAt, batteries }): Source {
    const seed = Number(options.seed ?? 1), noise = (n: number) => { const x = Math.sin(n * 12.9898 + seed * 78.233) * 43758.5453; return x - Math.floor(x); };
    const start = clock.addDays(now(), -SPAN), made: Moment[] = [];
    let charge = 60, onGrid = false;
    /** Everything up to this moment. Each one follows from the one before, so they are made in order and kept. */
    const upTo = (t: number) => {
      for (let i = made.length, at = start + i * STEP; at <= Math.min(t, now()); i++, at += STEP) {
        const midnight = clock.midnight(at), hour = (at - midnight) / 3600, day = Math.round(midnight / DAY);
        const sunny = .45 + .55 * noise(day), clear = Math.max(0, Math.sin(Math.PI * (hour - 6.5) / 12)) * (hour > 6.5 && hour < 18.5 ? 1 : 0);
        const heavy = noise(i + .5) > .985 ? 1100 : 0, loadPower = options.part ? heavy : 220 + 130 * noise(i) + (hour > 18 && hour < 22 ? 260 : 0) + heavy;
        const up = !(noise(day + .25) > .8 && hour > 13 && hour < 13 + 5 * noise(day + .75));
        if (charge <= TO_GRID) onGrid = true; else if (charge >= BACK) onGrid = false;
        let solarPower = 1300 * clear * sunny * (.85 + .15 * noise(i + .1)), gridPower = 0, batteryPower = 0;
        if (onGrid && up) { gridPower = loadPower; batteryPower = solarPower; } else batteryPower = solarPower - loadPower;
        if (charge >= 100 && batteryPower > 0) { solarPower -= batteryPower; batteryPower = 0; }
        if (charge <= OFF && batteryPower < 0) batteryPower = 0;
        const h = STEP / 3600 / 1000;
        charge = Math.min(100, Math.max(0, charge + batteryPower * h / KWH * 100));
        made.push({ loadPower, solarPower, gridPower, batteryPower, fromBattery: Math.max(0, -batteryPower), intoBattery: Math.max(0, batteryPower), charge, gridVolts: up ? 228 + 10 * noise(i + .2) : 0, temperature: 30 + solarPower / 120 + 2 * noise(i + .3), forecastPower: 2600 * clear,
          used: loadPower * h, solar: solarPower * h, grid: gridPower * h, into: Math.max(0, batteryPower) * h, out: Math.max(0, -batteryPower) * h });
      }
    };
    /** The moments in (from, to], with their times. */
    const between = (from: number, to: number) => {
      upTo(to);
      const out: [number, Moment][] = [];
      for (let i = Math.max(0, Math.floor((from - start) / STEP) + 1); i < made.length && start + i * STEP <= to; i++) out.push([start + i * STEP, made[i]!]);
      return out;
    };
    const mean = (a: number[]) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    const steps = ({ t0, t1, step }: Span, value: (m: [number, Moment][]) => number | null) => {
      const out: Point[] = [];
      for (let t = t0; t <= t1; t += step) { const v = value(between(t - step, t)); if (v != null) out.push([t, v]); }
      return out;
    };
    const known = (id: Reading): id is keyof Moment => { upTo(now()); return id in made[0]!; };
    const average = (id: Reading, m: [number, Moment][]) => known(id) ? mean(m.map(x => x[1][id])) : null;
    const total = (m: [number, Moment][]) => Object.fromEntries(ENERGIES.map(e => [e, m.reduce((sum, x) => sum + x[1][e], 0)])) as Record<Energy, number>;
    const full = (from: number, to: number) => {
      const m = between(from - 3600, to), was = m.find(([at, x]) => at > from && x.charge >= fullAt)?.[0] ?? null;
      const got = m.find(([at, x], i) => at > from && x.charge >= fullAt && m.slice(Math.max(0, i - 12), i).every(y => y[1].charge < fullAt))?.[0] ?? null;
      return { got, was };
    };
    const share = (id: string) => id === "1" ? .51 : .49;

    return {
      async latest() {
        upTo(now());
        const m = made.at(-1)!, amps = m.batteryPower / 26;
        const readings: Readings = { ...m, charge: Math.round(m.charge), outputVolts: 230, outputHz: 50, gridHz: m.gridVolts ? 50 : 0, loadPercent: m.loadPower / 30, loadApparent: m.loadPower * 1.15,
          batteryVolts: 26, batteryAmps: amps, batteryFromGrid: 0, capacity: KWH, offAt: OFF, toGridAt: TO_GRID, backAt: BACK, chargeAmps: 80, gridChargeAmps: 20, absorptionVolts: 28.4, floatVolts: 27.6,
          solarPower1: m.solarPower, solarVolts1: m.solarPower ? 74 : 0 };
        return { readings, age: 5, stopped: false };
      },
      async series(id, span) { return steps(span, m => average(id, m)); },
      async average(id, seconds, at = now()) {
        return id === "batteryVolts" ? 26 : id === "batteryAmps" ? (average("batteryPower", between(at - seconds, at)) ?? 0) / 26 : average(id, between(at - seconds, at));
      },
      async peak(id, seconds, at) {
        if (!known(id)) return null;
        return between(at - seconds, at).reduce<Point | null>((best, [t, m]) => !best || m[id] > best[1] ? [t, m[id]] : best, null);
      },
      async energy(seconds, at): Promise<Energies> { return total(between(at - seconds, at)); },
      async energySteps(span) { return Object.fromEntries(ENERGIES.map(e => [e, steps(span, m => m.reduce((sum, x) => sum + x[1][e], 0))])); },
      async outageSteps(span) { return steps(span, m => m.some(x => x[1].gridVolts < outVolts) ? 1 : null).map(p => p[0]); },
      async outageHours(ends) { return new Map(ends.map(end => [end, between(end - DAY, end).filter(x => x[1].gridVolts < outVolts).length / 12])); },
      async lastOutage(at) {
        const m = between(at - 30 * DAY, at), end = m.findLastIndex(x => x[1].gridVolts < outVolts);
        if (end < 0) return null;
        const before = m.slice(0, end).findLast(x => x[1].gridVolts >= outVolts);
        return { end: m[end]![0], start: before?.[0] ?? null };
      },
      async full(seconds, at) { return full(at - seconds, at); },
      async days(ends) {
        const days = ends.map(end => [end, between(end - DAY, end)] as const).filter(d => d[1].length), totals = days.map(([end, m]) => [end, total(m)] as const), times = days.map(([end]) => [end, full(end - DAY, end)] as const);
        return {
          energy: Object.fromEntries(ENERGIES.map(e => [e, new Map(totals.map(([end, t]) => [end, t[e]]))])) as Record<Energy, Map<number, number>>,
          peak: new Map(days.map(([end, m]) => [end, Math.max(...m.map(x => x[1].loadPower))])),
          got: new Map(times.flatMap(([end, f]) => f.got == null ? [] : [[end, f.got] as const])), was: new Set(times.filter(d => d[1].was != null).map(d => d[0])), unusable: new Set(),
        };
      },
      async packs() {
        if (!batteries) return [];
        upTo(now());
        const m = made.at(-1)!;
        return ["1", "2"].map(id => ({ id, up: true, temperatures: [21, 24], cells: Array.from({ length: 8 }, (_, i) => 3.25 + noise(i + +id) * .006),
          values: { charge: Math.round(m.charge), watts: m.batteryPower * share(id), amps: m.batteryPower * share(id) / 26, volts: 26, cycles: 135, leftAh: m.charge, fullAh: 100 } }));
      },
      async packAverages() {
        const m = between(now() - 900, now()), watts = average("batteryPower", m) ?? 0;
        return batteries ? Object.fromEntries(["1", "2"].map(id => [id, { charge: average("charge", m) ?? 0, watts: watts * share(id), amps: watts * share(id) / 26, volts: 26 }])) : {};
      },
      async packSeries(pack, id, span) {
        return steps(span, m => id === "charge" ? average("charge", m) : id === "amps" ? (average("batteryPower", m) ?? 0) * share(pack) / 26 : null);
      },
    };
  },
};
