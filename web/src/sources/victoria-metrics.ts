import { DAY } from "../core/time";
import { ADDED, ENERGIES, WAYS, reports, type Energies, type Energy, type Metric, type Pack, type PackReading, type Point, type Reading, type Readings, type Source } from "../core/types";
import type { SourceContext, SourceKind } from ".";

type Result = { metric: Record<string, string>; value: [number, string]; values: [number, string][] }[];

const scale = (m: Metric) => typeof m === "string" ? 1 : m.scale;
const times = (m: Metric) => scale(m) === 1 ? "" : ` * ${scale(m)}`;

/* A counter's step of this many kWh or more in five minutes is no reading (no house inverter can make
   it): it is the counter changing publisher, and increase() would count it as a day's sun.
   A step down is a restart from 0. Both are left out. */
const MAX_STEP_KWH = 3;

/** Seconds to wait for the store. What is shown as live is asked for every 5, so it has to be known soon that it does not come. */
const PATIENCE = { live: 10, history: 60 };

/** The queries, apart from the fetching so that they can be tested. */
export function queries({ driver, batteries, outVolts, fullAt, parallel, inverter, options }: Pick<SourceContext, "driver" | "batteries" | "outVolts" | "fullAt" | "parallel" | "inverter"> & { options?: SourceContext["options"] }) {
  /** A metric with the labels that pick out this system, and any others. */
  const pick = (metric: string, more: Record<string, string> = {}) => {
    const labels = Object.entries({ ...options?.match, ...more }).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(",");
    return !labels ? metric : metric.endsWith("}") ? `${metric.slice(0, -1)},${labels}}` : `${metric}{${labels}}`;
  };
  const name = (m: Metric) => pick(typeof m === "string" ? m : m.metric);
  /* Averages, as one inverter can have two series for a moment while its exporter restarts. */
  const together = (id: Reading, q: string) => !parallel || !ADDED.has(id) ? `avg(${q})` : driver.parallelLabel ? `sum(avg(${q}) by (${driver.parallelLabel}))` : `sum(${q})`;
  const of = (id: Reading) => driver.metrics[id]!;
  /* One way of the battery. Cut at zero reading by reading and only then averaged: an average over hours that
     hold both would take the one from the other. */
  const mean = (id: Reading, seconds: number) => {
    const way = WAYS[id];
    if (!way) return `${together(id, `avg_over_time(${name(of(id))}[${seconds}s])`)}${times(of(id))}`;
    const m = of("batteryPower"), every = Math.max(30, Math.min(300, Math.round(seconds / 60)));
    return together(id, `avg_over_time(clamp_min(${name(m)} * ${scale(m) * way}, 0)[${seconds}s:${every}s])`);
  };
  /* The most of the sum is not the sum of the mosts. So: the most of each within a minute, added up. */
  const top = (f: "max" | "tmax", id: Reading, seconds: number) => parallel && ADDED.has(id) ? `${f}_over_time(${together(id, `max_over_time(${name(of(id))}[1m])`)}[${seconds}s:1m])` : `max(${f}_over_time(${name(of(id))}[${seconds}s]))`;
  const load = name(driver.metrics.loadPower), volts = driver.metrics.gridVolts, charge = driver.metrics.charge;
  /* A reader sometimes hangs and repeats its last reading, for 84 hours once. A load above
     zero that does not move at all for an hour is not real. */
  const stuck = (span: number) => driver.steady && driver.heartbeat ? `(sum(increase(${pick(driver.heartbeat)}[10m])) == 0)` : `(sum(changes(${load}[${span}s])) == 0 and sum(max_over_time(${load}[${span}s])) > 0)`;
  const all = (parts: [string, string][]) => `union(${parts.map(([id, q]) => `label_set(${q}, "r", "${id}")`).join(", ")})`;
  /* Leaves out the packs of other inverters, rather than keeping its own: so a store that does not say
     which is whose yet still shows them. */
  const owned = (q: string) => batteries?.owner && inverter != null ? `(${q} unless on(${batteries.labels.pack}) ${pick(`${batteries.owner.metric}{${batteries.owner.inverter}!="${inverter}"}`)})` : q;
  const energies = ENERGIES.filter(e => driver.energy[e]);
  return {
    stuck,
    latest: all(Object.entries(driver.metrics).map(([id, m]) => [id, `${together(id, name(m!))}${times(m!)}`])),
    age: `min(time() - timestamp(${load}))`,
    moving: driver.heartbeat && `sum(increase(${pick(driver.heartbeat)}[3m]))`,
    series: (id: Reading, step: number) => `${mean(id, step)} unless ${stuck(Math.max(step, 3600))}`,
    average: mean,
    peak: (id: Reading, seconds: number) => `${top("max", id, seconds)}${times(of(id))}`,
    peakAt: (id: Reading, seconds: number) => top("tmax", id, seconds),
    // Sums of five-minute steps rather than increase(). All counters in one query: the store answers few at a time.
    energy: energies.length ? (seconds: number) => all(energies.map(e => { const m = driver.energy[e]!; return [e, `sum(sum_over_time((delta(${name(m)}[5m]) >= 0 < ${MAX_STEP_KWH / scale(m)})[${seconds}s:5m]))${times(m)}`]; })) : null,
    outSteps: volts && ((step: number) => `min(min_over_time(${name(volts)}[${step}s]))${times(volts)} < ${outVolts} unless ${stuck(3600)}`),
    outHours: volts && `sum_over_time((max(${name(volts)})${times(volts)} < bool ${outVolts})[1d:5m]) / 12`,
    last: volts ? (sign: "<" | ">") => `max(tlast_over_time((${name(volts)}${times(volts)} ${sign} ${outVolts})[30d:1m]))` : undefined,
    /* Getting full takes an hour below it first: around 97% the reading flickers, and a
       battery still full from the night before has not got full again. */
    gotFull: charge && ((seconds: number) => `min(tfirst_over_time((max(${name(charge)}) >= ${fullAt} and max(max_over_time(${name(charge)}[1h] offset 5m)) < ${fullAt})[${seconds}s:5m]))`),
    wasFull: charge && ((seconds: number) => `min(tfirst_over_time((max(${name(charge)}) >= ${fullAt})[${seconds}s:5m]))`),
    stuckHours: `count_over_time(${stuck(3600)}[1d:1h])`,
    packs: batteries && all(([["up", batteries.up], ["cell", batteries.cellVolts], ["temperature", batteries.temperature], ...Object.entries(batteries.metrics)] as [string, string][]).map(([id, m]) => [id, owned(pick(m))])),
    packAverages: batteries && all((["charge", "amps", "volts", "watts"] as const).map(id => [id, owned(`avg_over_time(${pick(batteries.metrics[id])}[5m])`)])),
    packSeries: batteries && ((pack: string, id: PackReading, step: number) => `avg(avg_over_time(${pick(batteries.metrics[id], { [batteries.labels.pack]: pack })}[${step}s]))`),
  };
}

/** Day ends -> runs of days that are all 24 hours apart. Only a clock change breaks one. */
export function daily(ends: number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const at of ends) { const r = runs.at(-1); if (r && at - r[1] === DAY) r[1] = at; else runs.push([at, at]); }
  return runs;
}

/** options: url, the store's API, by default next to the page; match, see SourceConfig. */
export const victoriaMetrics: SourceKind = {
  id: "victoria-metrics",
  make(context): Source {
    const { driver, batteries } = context, q = queries(context), url = String(context.options.url ?? "api/v1/");
    async function api(path: string, params: Record<string, string | number>, seconds = PATIENCE.history): Promise<Result> {
      const r = await fetch(`${url}${path}?` + new URLSearchParams({ nocache: "1", ...params } as Record<string, string>), { signal: AbortSignal.timeout(seconds * 1000) });
      if (!r.ok) throw new Error(`${path}: ${r.status}`);
      return (await r.json()).data.result;
    }
    const instant = (query: string, at?: number, seconds?: number) => api("query", at ? { query, time: at } : { query }, seconds);
    const one = async (query: string, at?: number, seconds?: number) => { const r = await instant(query, at, seconds); return r.length ? +r[0]!.value[1] : null; };
    /** Points by the label r, or by "" when the query has none. */
    async function ranges(query: string, start: number, end: number, step: number): Promise<Record<string, Point[]>> {
      // The store refuses a five-minute subquery over more than 347 days, so long spans go in parts.
      const split = start + 300 * DAY;
      if (end >= split) {
        const [a, b] = [await ranges(query, start, split - step, step), await ranges(query, split, end, step)];
        return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, [...a[k] ?? [], ...b[k] ?? []]]));
      }
      return Object.fromEntries((await api("query_range", { query, start, end, step })).map(r => [r.metric.r ?? "", r.values.map(([t, v]): Point => [t, +v])]));
    }
    const range = async (query: string, start: number, end: number, step: number) => (await ranges(query, start, end, step))[""] ?? [];
    async function perDay(query: string | undefined, ends: number[]): Promise<Record<string, Point[]>> {
      const out: Record<string, Point[]> = {};
      if (query) for (const [a, b] of daily(ends)) for (const [k, points] of Object.entries(await ranges(query, a, b, DAY))) (out[k] ??= []).push(...points);
      return out;
    }
    const has = (id: Reading) => reports(driver, id);

    return {
      async latest() {
        const [all, age, moving, frozen] = await Promise.all([instant(q.latest, undefined, PATIENCE.live), one(q.age, undefined, PATIENCE.live), q.moving ? one(q.moving, undefined, PATIENCE.live) : 1, instant(q.stuck(1200), undefined, PATIENCE.live)]);
        const readings: Readings = Object.fromEntries(all.map(r => [r.metric.r!, +r.value[1]]));
        return { readings, age, stopped: age == null || age > 180 || !(moving && moving > 0) || frozen.length > 0 || readings.loadPower == null };
      },
      async series(id, { t0, t1, step }) { return has(id) ? range(q.series(id, step), t0, t1, step) : []; },
      async average(id, seconds, at) { return has(id) ? one(q.average(id, seconds), at, PATIENCE.live) : null; },
      async peak(id, seconds, at) {
        if (!has(id)) return null;
        const [value, when] = await Promise.all([one(q.peak(id, seconds), at), one(q.peakAt(id, seconds), at)]);
        return value != null && when != null ? [when, value] : null;
      },
      async energy(seconds, at) { return q.energy ? Object.fromEntries((await instant(q.energy(seconds), at)).map(r => [r.metric.r, +r.value[1]])) as Energies : {}; },
      async energySteps({ t0, t1, step }) { return q.energy ? ranges(q.energy(step), t0, t1, step) : {}; },
      async outageSteps({ t0, t1, step }) { return q.outSteps ? (await range(q.outSteps(step), t0, t1, step)).map(p => p[0]) : []; },
      async outageHours(ends) { return new Map((await perDay(q.outHours, ends))[""]); },
      async lastOutage(at) {
        const end = q.last ? await one(q.last("<"), at) : null;
        return end == null ? null : { end, start: await one(q.last!(">"), end) };
      },
      async full(seconds, at) {
        const [got, was] = q.gotFull && q.wasFull ? await Promise.all([one(q.gotFull(seconds), at), one(q.wasFull(seconds), at)]) : [null, null];
        return { got, was };
      },
      async days(ends) {
        const [energy, peak, got, was, bad] = await Promise.all([perDay(q.energy?.(DAY), ends), perDay(q.peak("loadPower", DAY), ends),
          perDay(q.gotFull && q.gotFull(DAY), ends), perDay(q.wasFull && q.wasFull(DAY), ends), perDay(q.stuckHours, ends)]);
        return {
          energy: Object.fromEntries(ENERGIES.map(e => [e, new Map(energy[e])])) as Record<Energy, Map<number, number>>,
          peak: new Map(peak[""]), got: new Map(got[""]), was: new Set((was[""] ?? []).map(p => p[0])),
          unusable: new Set((bad[""] ?? []).filter(p => p[1] > 2).map(p => p[0])),
        };
      },
      async packs() {
        if (!q.packs || !batteries) return [];
        const { pack, cell } = batteries.labels, all = await instant(q.packs);
        const of = (r: string, id: string) => all.filter(x => x.metric.r === r && x.metric[pack] === id);
        return all.filter(x => x.metric.r === "up").map((u): Pack => {
          const id = u.metric[pack]!;
          return { id, up: +u.value[1] === 1, temperatures: of("temperature", id).map(x => +x.value[1]),
            cells: of("cell", id).sort((a, b) => +a.metric[cell]! - +b.metric[cell]!).map(x => +x.value[1]),
            values: Object.fromEntries(Object.keys(batteries.metrics).flatMap(k => of(k, id).map(x => [k, +x.value[1]]))) };
        }).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
      },
      async packAverages() {
        const out: Record<string, Pack["values"]> = {};
        if (q.packAverages) for (const r of await instant(q.packAverages)) (out[r.metric[batteries!.labels.pack]!] ??= {})[r.metric.r as PackReading] = +r.value[1];
        return out;
      },
      async packSeries(pack, id, { t0, t1, step }) { return q.packSeries ? range(q.packSeries(pack, id, step), t0, t1, step) : []; },
    };
  },
};
