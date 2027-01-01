import { useState, type ReactNode } from "react";
import { DM, W, kW, kwh, now, useHere, useLoad, watts, type Colour, type System } from "../core";
import type { Live } from "../core/system";
import { BarChart } from "../components/BarChart";
import { Legend, type LegendEntry } from "../components/Legend";
import { LineChart, type Band } from "../components/LineChart";
import { MainsFlow } from "../components/Flow";
import { Icon, type IconName } from "../components/icons";
import { Chip, Choices, Panel } from "../components/ui";
import { lastDay } from "./power";

/** The meters' latest readings. null: they could not be reached. */
export interface Supply { all: Live | null; part: Live | null }

const PART: Colour = "battery-2", REST = "Everything else";
const nothing = (error: unknown) => { console.error(error); return null; };
const fresh = (live: Live | null | undefined) => live && !live.latest.stopped ? live.state : null;

/** Days as one row each, or added up by month. What no day knows stays unknown. */
export interface Used { at: number; all: number | null; part: number | null }
export function byMonth(days: Used[], monthOf: (at: number) => number): Used[] {
  const out = new Map<number, Used>(), plus = (a: number | null, b: number | null) => a == null ? b : b == null ? a : a + b;
  for (const d of days) { const at = monthOf(d.at), m = out.get(at); out.set(at, { at, all: plus(m?.all ?? null, d.all), part: plus(m?.part ?? null, d.part) }); }
  return [...out.values()];
}

/** The house's grid supply, from the meter in front of everything: now, the last day, and by day and month with its cost. */
export function Mains({ all, part, supply }: { all: System; part: System | null; supply: Supply | null }) {
  const { clock, site } = useHere(), [by, setBy] = useState<"Days" | "Months">("Days"), { name } = all.config, partName = part?.config.name ?? "";
  const meters = part ? [all, part] : [all];

  const day = useLoad(async () => {
    const span = lastDay(), [out, ...lines] = await Promise.all([all.source.outageSteps(span).catch(nothing), ...meters.map(m => m.source.series("loadPower", span).catch(nothing))]), bands: Band[] = [];
    for (const t of out ?? []) { const b = bands.at(-1); if (b && t - b.to <= span.step) b.to = t; else bands.push({ name: "Grid out", from: t - span.step, to: t, colour: "bad", opacity: .16 }); }
    return { span, bands, series: lines.map((points, i) => ({ name: meters[i]!.config.name, colour: i ? PART : "grid" as Colour, points: points ?? [] })) };
  });
  const days = useLoad(async (): Promise<Used[]> => {
    const t = now(), today = clock.midnight(t), ends: number[] = [];
    for (let d = all.since; d < today; d = clock.addDays(d, 1)) ends.push(clock.addDays(d, 1));
    const [a, b] = await Promise.all(meters.map(async m => {
      const [past, so] = await Promise.all([ends.length ? m.source.days(ends).catch(nothing) : null, m.source.energy(Math.max(60, t - today), t).catch(nothing)]);
      // A day on which the readings stopped for a while still counts: the meter goes on counting.
      return (end: number | null) => (end == null ? so?.used : past?.energy.used.get(end)) ?? null;
    }));
    return [...ends, null].map(end => ({ at: end == null ? today : clock.addDays(end, -1), all: a!(end), part: b?.(end) ?? null }));
  }, [], 300);

  const s = fresh(supply?.all), p = fresh(supply?.part), months = days && byMonth(days, clock.monthStart), today = days?.at(-1), month = months?.at(-1);
  const cost = (v: number | null | undefined) => site.tariff && v != null ? `${site.tariff.symbol} ${Math.round(v * site.tariff.perKwh).toLocaleString(site.locale ?? "en-GB")}` : "";
  const tile = (title: string, [value, unit]: [string, string], below: ReactNode, icon: IconName, colour: Colour = "ink-2") =>
    <div key={title}><dt><Icon name={icon} colour={colour} />{title}</dt><dd>{value} <small>{unit}</small></dd><p>{below}</p></div>;
  const power = (v: number | undefined): [string, string] => v == null ? ["–", ""] : watts(v), energy = (v: number | null | undefined): [string, string] => v == null ? ["–", ""] : [kwh(v), "kWh"];
  const [status, tone]: [string, Colour] = !supply ? ["Loading", "ink-2"] : !s ? ["Not reporting", "bad"] : !s.gridUp ? ["Grid out", "bad"] : s.gridVolts != null && s.gridVolts < all.gridVolts.low ? ["Grid on, weak", "bad"] : ["Grid on", "good"];
  const wire = s && [s.gridVolts != null && `${Math.round(s.gridVolts)} V`, s.readings.amps != null && `${s.readings.amps.toFixed(1)} A`].filter(Boolean).join(", ");

  const rows = (by === "Days" ? days : months)?.map(d => ({
    ...d, label: clock.format(d.at, by === "Days" ? DM : { month: "short" }), long: clock.format(d.at, by === "Days" ? { weekday: "short", ...DM } : { month: "long", year: "numeric" }),
    values: { part: d.part, rest: d.all == null ? null : Math.max(0, d.all - (d.part ?? 0)) },
  }));
  const bars: [string, string, Colour][] = part ? [["rest", REST, "grid"], ["part", partName, PART]] : [["rest", name, "grid"]];
  return <Panel title={name} side={<Chip colour={tone}>{status}</Chip>} className="clip">
    <dl className="today">
      {tile("Power now", power(s?.load), wire, "grid", "grid")}
      {part && tile(partName, power(p?.load), today?.part == null ? "" : `${kwh(today.part)} kWh today`, "shower", PART)}
      {tile("From the grid today", energy(today?.all), cost(today?.all), "money")}
      {tile("This month", energy(month?.all), cost(month?.all), "calendar")}
    </dl>
    {supply && !s && <p className="note">{supply.all ? "The meter has stopped reporting, so the power now is not known." : "The meter's readings cannot be reached."} {all.config.stoppedHint}</p>}
    {supply && s && part && !p && <p className="note">{partName} cannot be worked out right now: not every reading it needs is there.</p>}

    <div className={part ? "grid supply" : ""}>{part && <MainsFlow all={s ?? null} part={p?.load ?? null} partName={partName} colour={PART} />}<div>
    <div className="top" style={{ marginTop: part ? 0 : 20 }}><h3>Last 24 hours</h3><Legend name="mains" entries={[...meters.map((m, i): LegendEntry => [m.config.name, i ? PART : "grid"]), ["Grid out", "bad", "band"]]} /></div>
    <LineChart {...day?.span ?? lastDay()} series={day?.series} bands={day?.bands} height={220} format={W} axis={kW} zero legend="mains" /></div></div>

    <div className="top" style={{ marginTop: 20 }}><h3>{by === "Days" ? "By day, last 30 days" : "By month"}, kWh</h3>{part && <Legend name="mains-energy" entries={bars.map(([, title, colour]): LegendEntry => [title, colour])} />}</div>
    <Choices names={["Days", "Months"] as const} value={by} onChange={n => setBy(n)} />
    <BarChart rows={by === "Days" ? rows?.slice(-30) : rows} bars={bars} height={200} format={v => `${v.toFixed(1)} kWh`} legend={part ? "mains-energy" : undefined} sum={name} />
    {rows && <div className="scroll" role="region" style={{ maxHeight: 300 }} tabIndex={0} aria-label={`${name}, kWh`}><table>
      <thead><tr><th>{by === "Days" ? "Day" : "Month"}</th><th>kWh</th>{part && <th>{partName}</th>}{site.tariff && <th>Cost</th>}</tr></thead>
      <tbody>{rows.toReversed().map(r => <tr key={r.at}><td>{r.long}</td><td>{kwh(r.all)}</td>{part && <td>{kwh(r.part)}</td>}{site.tariff && <td>{cost(r.all) || "–"}</td>}</tr>)}</tbody>
    </table></div>}
    <p className="note">{site.tariff && `Cost is at ${site.tariff.symbol} ${site.tariff.perKwh} a unit. `}Counted since {clock.format(all.since, { ...DM, year: "numeric" })}.</p>
  </Panel>;
}
