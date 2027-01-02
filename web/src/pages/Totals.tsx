import { useState } from "react";
import { DAY, DM, ENERGIES, W, downloadCsv, kW, kwh, now, useHere, useLoad, type Energies, type Energy, type Field } from "../core";
import { BarChart, type Row } from "../components/BarChart";
import { Legend } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Choices, Panel, Part } from "../components/ui";
import { barsOf, energyLegend } from "./power";
import { knowsFree, money, saved, share } from "./Today";

/** full: hours after midnight; null when it was full at no known time; undefined when it was not.
    both: used and grid, of the days that know both. A day without its grid would look as if it took none. */
interface Line extends Row { at: number; end: number; values: Record<Energy, number | null> & { peak: number | null }; full?: number | null; fullDays?: number; both: Energies }
/** A heading of the file, with its unit, and what stands under it. */
type Column = [heading: string, of: (r: Line) => Field];

export function Totals() {
  const { system: { source, since, wrongClock, fullAt, driver, config }, clock, site } = useHere(), [by, setBy] = useState<"Days" | "Months">("Days");
  const days = useLoad(async () => {
    const t = now(), today = clock.midnight(t), ends: number[] = [];
    for (let d = since; d < today; d = clock.addDays(d, 1)) ends.push(clock.addDays(d, 1));
    const so = Math.max(60, t - today), [past, energy, peak, full] = await Promise.all([source.days(ends), source.energy(so, t), source.peak("loadPower", so, t), source.full(Math.max(300, so), t)]);
    const line = (at: number, end: number, e: Partial<Record<Energy, number | null>>, top: number | null, got: number | null, was: boolean): Line => {
      const known = got != null && !wrongClock.some(([a, b]) => at >= a && at < b);
      return { at, end, both: e.used != null && e.grid != null ? { used: e.used, grid: e.grid } : {}, label: clock.format(at, DM), long: clock.format(at, { weekday: "short", ...DM }), full: known ? (got - at) / 3600 : got != null || was ? null : undefined,
        values: { ...Object.fromEntries(ENERGIES.map(k => [k, e[k] ?? null])) as Record<Energy, number | null>, peak: top } };
    };
    return [...ends.map(end => {
      const at = clock.addDays(end, -1);
      return past.unusable.has(end) ? line(at, end, {}, null, null, false)
        : line(at, end, Object.fromEntries(ENERGIES.map(k => [k, past.energy[k].get(end)])), past.peak.get(end) ?? null, past.got.get(end) ?? null, past.was.has(end));
    }), line(today, clock.addDays(today, 1), energy, peak?.[1] ?? null, full.got, full.was != null)];
  });

  const last = days?.at(-1)?.end ?? since + DAY, hour = (h: number) => `${String(Math.floor(h + 1e-6)).padStart(2, "0")}:${String(Math.round((h + 1e-6) % 1 * 60) % 60).padStart(2, "0")}`;
  const dots = days?.flatMap(d => d.full == null ? [] : [[d.end, d.full] as [number, number]]) ?? [];
  const lo = Math.min(8, ...dots.map(p => Math.floor(p[1]))), hi = Math.max(18, ...dots.map(p => Math.ceil(p[1])));
  const rows = by === "Months" ? days && months(days) : days, columns = ENERGIES.filter(k => driver.energy[k]), battery = driver.metrics.charge != null, bars = barsOf(driver), freed = knowsFree(driver);
  /* What the house used and where from, then the share without grid, then what went through the battery. */
  const through = columns.filter(k => k === "into" || k === "out"), supply = columns.filter(k => k !== "into" && k !== "out");

  function months(list: Line[]): Line[] {
    const out = new Map<string, Line>();
    for (const d of list) {
      const id = clock.format(d.at, { month: "long", year: "numeric" }), m = out.get(id) ?? { ...d, label: clock.format(d.at, { month: "short" }), long: id, values: { ...Object.fromEntries(ENERGIES.map(k => [k, null])) as Record<Energy, null>, peak: null }, fullDays: 0, both: {} };
      for (const k of ENERGIES) if (d.values[k] != null) m.values[k] = (m.values[k] ?? 0) + d.values[k];
      if (d.both.used != null) m.both = { used: (m.both.used ?? 0) + d.both.used, grid: (m.both.grid ?? 0) + d.both.grid! };
      if (d.values.peak != null) m.values.peak = Math.max(m.values.peak ?? 0, d.values.peak);
      if (d.full !== undefined) m.fullDays!++;
      out.set(id, m);
    }
    const all = [...out.values()];
    if (clock.monthStart(since) !== since) all[0]!.long += `, from ${clock.format(since, DM)}`;
    all.at(-1)!.long += ", so far";
    return all;
  }
  const without = (e: Energies) => {
    const s = share(e); if (s == null) return "–";
    const n = Math.round(s);
    return <><Part percent={n} colour="good" />{n}%</>;
  };
  const full = (r: Line) => by === "Months" ? r.fullDays ? `${r.fullDays} ${r.fullDays === 1 ? "day" : "days"}` : "–" : r.full === undefined ? "–" : r.full === null ? "Yes" : hour(r.full);
  const HEAD: Record<Energy, string> = { used: "Used", solar: "Solar made", grid: "From grid", into: "Into battery", out: "From battery" }, { tariff } = site, priced = freed && tariff;

  /** The table as a file, oldest first. */
  function download(list: Line[]) {
    const day = by === "Days", usable = (r: Line) => r.values.peak != null, several = site.systems.length > 1;
    const energy = (k: Energy): Column => [`${HEAD[k]} (kWh)`, r => r.values[k]];
    const fields: Column[] = [
      [day ? "Day" : "Month", r => clock.iso(r.at).slice(0, day ? 10 : 7)], ...several ? [["Inverter", () => config.name] as Column] : [], ...supply.map(energy),
      ...freed ? [["Without grid (%)", r => share(r.both)] as Column] : [], ...priced ? [[`Saved at today's price (${priced.symbol})`, r => saved(r.both, site)] as Column] : [], ...through.map(energy),
      ...battery ? [(day ? ["Battery full (time)", r => r.full != null ? hour(r.full) : r.full === null ? "Yes" : usable(r) ? "No" : null] : ["Battery full (days)", r => r.fullDays || (usable(r) ? 0 : null)]) as Column] : [],
      ["Highest load (W)", r => r.values.peak],
    ];
    downloadCsv(`${config.id}-${by.toLowerCase()}-${clock.iso(now())}.csv`, [fields.map(f => f[0]), ...list.map(r => fields.map(f => f[1](r)))]);
  }

  return <>
    <div className="top" style={{ margin: "20px 0 12px" }}><Choices names={["Days", "Months"] as const} value={by} onChange={n => setBy(n)} /></div>
    <div className="stack">
      {bars.length > 0 && <Panel title={by === "Months" ? "Energy by month, kWh" : "Energy by day, last 30 days, kWh"} side={<Legend name="energy" entries={energyLegend(driver)} />}>
        <BarChart rows={by === "Months" ? rows : rows?.slice(-30)} bars={bars} height={270} format={v => `${v.toFixed(1)} kWh`} legend="energy" /></Panel>}
      {/* A day's point sits at its end, where the daily charts put theirs. */}
      <Panel title="Highest load each day"><LineChart t0={since} t1={last} step={DAY} height={190} format={W} axis={kW} lo={0} area
        series={days && [{ name: "Highest load", colour: "house", points: days.flatMap(d => d.values.peak == null ? [] : [[d.end, d.values.peak]]) }]} /></Panel>
      {battery && <Panel title="When the battery got full each day"><LineChart t0={since} t1={last} step={DAY} height={190} format={hour} lo={lo} hi={hi} dots count={(hi - lo) / (hi - lo > 14 ? 5 : 2)}
        series={days && [{ name: "Got full", colour: "battery", points: dots }]} bands={wrongClock.map(([from, to]) => ({ name: "Wrong clock", from, to, colour: "ink-2", opacity: .12 }))} />
        <p className="note">Full is {fullAt}% or more.{wrongClock.length > 0 && " Shaded: the clock was wrong, so no times."}</p></Panel>}
      <Panel title={by === "Months" ? "Totals by month" : "Totals by day"} side={<div className="tools">{rows && <button onClick={() => download(rows)}>Download CSV</button>}</div>}><div className="scroll" role="region" tabIndex={0} aria-label="Totals table"><table>
        <thead><tr><th>{by === "Months" ? "Month" : "Day"}</th>{supply.map(k => <th key={k}>{HEAD[k]}</th>)}{freed && <th>Without grid</th>}{priced && <th>Saved</th>}{through.map(k => <th key={k}>{HEAD[k]}</th>)}{battery && <th>Battery full</th>}<th>Highest load</th></tr></thead>
        <tbody>{rows?.toReversed().map(r => <tr key={r.at}><td>{r.long}</td>{supply.map(k => <td key={k}>{kwh(r.values[k])}</td>)}{freed && <td>{without(r.both)}</td>}{priced && <td>{saved(r.both, site) == null ? "–" : `${priced.symbol} ${money(saved(r.both, site), site)}`}</td>}{through.map(k => <td key={k}>{kwh(r.values[k])}</td>)}
          {battery && <td>{full(r)}</td>}<td>{r.values.peak == null ? "–" : W(r.values.peak)}</td></tr>)}</tbody>
      </table></div><p className="note">– means no usable readings.{by === "Months" && " Months leave out days without them."}{priced && ` Saved is at today's price, ${priced.symbol} ${priced.perKwh} a unit.`} {config.totalsNote}</p></Panel>
    </div>
  </>;
}
