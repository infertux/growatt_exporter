import { useState, type ReactNode } from "react";
import { ADDED, DM, ENERGIES, IDLE, W, ago, describeHouse, hours, kW, kwh, now, percent, watts, useHere, useLoad, type Colour, type Energies, type Energy, type Reading, type Site, type System } from "../core";
import { HereContext, type Live } from "../core/system";
import { BarChart, type Row } from "../components/BarChart";
import { Legend, type LegendEntry } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Flow } from "../components/Flow";
import { Icon, type IconName } from "../components/icons";
import { Choices, Panel, tint } from "../components/ui";
import { Mains, type Supply } from "./Mains";
import { POWER, added, lastDay, lineOf } from "./power";

type State = NonNullable<Live["state"]>;
const NOW: { name: string; colour: Colour; id: Reading; of(s: State): number; energy: Energy; say: string }[] = [
  { name: "Solar", colour: "solar", id: "solarPower", of: s => s.solar, energy: "solar", say: "made today" },
  { name: "Load", colour: "house", id: "loadPower", of: s => s.load, energy: "used", say: "used today" },
  { name: "Grid", colour: "grid", id: "gridPower", of: s => s.grid, energy: "grid", say: "today" },
];
const ICON: Record<string, IconName> = { Solar: "solar", Load: "house", Grid: "grid", Batteries: "battery" };
const report = (live: Live | null | undefined): State | null => live && !live.latest.stopped ? live.state : null;
const nothing = (error: unknown) => { console.error(error); return null; };

/** The sum of what is known. null: nothing is. */
const plus = (values: (number | null | undefined)[]) => { const known = values.filter(v => v != null); return known.length ? known.reduce((a, b) => a + b, 0) : null; };

/** Every inverter on one page: added up, one by one, side by side over the last day, and by day and month. */
export function Overview({ site, lives, supply }: { site: Site; lives: (Live | null)[] | null; supply: Supply | null }) {
  // The charts need the clock from here; none of it is about the first inverter.
  const here = { site: site.config, clock: site.clock, live: null, fail: console.error };
  const main = report(supply?.all), part = report(supply?.part), parts = lives?.flatMap((l, i) => { const state = report(l); return state ? [{ name: site.systems[i]!.config.name, state, next: l!.next }] : []; });
  const house = parts && describeHouse(parts, main, part && site.mains?.part ? { name: site.mains.part.config.name, watts: part.load } : null);
  return <HereContext value={{ ...here, system: site.systems[0]! }}>
    <h1>{house ? house.headline : "Loading"}</h1>
    <p className="says">{house?.says}</p>
    <div className="stack">
      <Together systems={site.systems} lives={lives} />
      <div className="grid cards">{site.systems.map((s, i) => <HereContext key={s.config.id} value={{ ...here, system: s }}><Card live={lives?.[i]} loading={!lives} mainOn={!!main?.gridUp} others={parts?.filter(p => p.state.load > IDLE && p.name !== s.config.name).map(p => p.name) ?? []} /></HereContext>)}</div>
      {site.mains && <Mains {...site.mains} supply={supply} />}
      <SideBySide systems={site.systems} />
      <Energy systems={site.systems} />
    </div>
  </HereContext>;
}

function Together({ systems, lives }: { systems: System[]; lives: (Live | null)[] | null }) {
  const { clock, site } = useHere();
  const today = useLoad(() => { const t = now(); return Promise.all(systems.map(s => s.source.energy(Math.max(60, t - clock.midnight(t)), t).catch(nothing))); });
  const states = lives?.map(report) ?? [], missing = systems.filter((_, i) => lives && !states[i]).map(s => s.config.name);
  const of = (id: Reading, value: (s: State) => number) => plus(states.map((s, i) => s && systems[i]!.driver.metrics[id] ? value(s) : null));
  const battery = of("batteryPower", s => s.battery);
  const tile = (name: string, colour: Colour, power: number | null, below: ReactNode) => {
    const [value, unit] = power == null ? ["–", ""] : watts(power);
    return <div key={name}><dt><Icon name={ICON[name] ?? "plug"} colour={colour} />{name}</dt><dd>{value} <small>{unit}</small></dd><p>{below}</p></div>;
  };
  return <Panel title="All together" className="clip">
    <dl className="today">
      {NOW.filter(n => systems.some(s => s.driver.metrics[n.id])).map(n => {
        const energy = plus(today?.map((e: Energies | null) => e?.[n.energy]) ?? []);
        return tile(n.name, n.colour, of(n.id, n.of), energy == null ? "" : `${kwh(energy)} kWh ${n.energy === "grid" && site.mains ? "to the inverters today" : n.say}`);
      })}
      {systems.some(s => s.driver.metrics.batteryPower) && tile("Batteries", "battery", battery == null ? null : Math.abs(battery), battery == null ? "" : battery > IDLE ? "Charging" : battery < -IDLE ? "In use" : "Resting")}
    </dl>
    {missing.length > 0 && <p className="note">Power now is without {missing.join(" and ")}, which {missing.length > 1 ? "are" : "is"} not reporting.</p>}
  </Panel>;
}

/** One inverter: its animation, its battery and what happens next. `mainOn`: the main meter says the grid is on. `others`: the inverters that carry load. */
function Card({ live, loading, mainOn, others }: { live: Live | null | undefined; loading: boolean; mainOn: boolean; others: string[] }) {
  const { system: { config, driver } } = useHere(), s = live?.state, ok = !!report(live), next = live?.next, noInput = mainOn && !!s && !s.gridUp;
  // An idle inverter is a fault in a house with one. Here another may just be doing the work.
  const standby = ok && !!live?.idle && others.length > 0;
  const why = standby ? `On standby${s?.outputVolts ? `, with its output on at ${Math.round(s.outputVolts)} V` : ""}: ${others.join(" and ")} ${others.length > 1 ? "carry" : "carries"} the house.` : live?.why && noInput ? live.why.replace("The grid is out.", "The grid is on, but none of it reaches this inverter.") : live?.why;
  return <Panel className={ok || loading ? "" : "failed"} title={<a href={`#${config.id}`}>{config.name}</a>} side={<span className="unit">{driver.name}</span>}>
    <p className="note" style={{ margin: 0 }}>{loading ? "Loading" : !live ? "Its readings cannot be reached." : !s || !ok ? `${live.headline}. ${live.why}` : `${standby ? "On standby" : live.headline}. ${ago(live.latest.age ?? 0)}.`}</p>
    {(loading || ok) && <Flow state={s ?? null} noInput={noInput} />}
    {ok && s && <>
      {s.charge != null && <div className="charge"><div className="bar" role="img" aria-label={`Battery ${percent(s.charge)}`}><b style={{ width: `${s.charge}%` }} />
        {live!.levels.map(l => <span key={l.name} title={`${l.name} at ${l.at}%`} style={{ left: `${l.at}%`, ...tint(l.colour) }} />)}</div><b>{percent(s.charge)}</b></div>}
      {next && <p className="next">{next.what} in about <b>{hours(next.hours)}</b>{next.to < 100 && `, at ${next.to}%`}</p>}
      {why && <p className="note">{why}</p>}
    </>}
  </Panel>;
}
const ALL = "All together";
const COMPARE: Record<string, Reading> = { ...Object.fromEntries(POWER.map(([name, , id]) => [name, id])), Charge: "charge" };

function SideBySide({ systems }: { systems: System[] }) {
  const names = Object.keys(COMPARE).filter(n => systems.some(s => s.driver.metrics[COMPARE[n]!])), [picked, pick] = useState(names.includes("Solar") ? "Solar" : names[0]!), id = COMPARE[picked]!;
  const shown = systems.map((s, i) => ({ s, ...lineOf(i) })).filter(x => x.s.driver.metrics[id]), sums = ADDED.has(id) && shown.length > 1;
  const got = useLoad(async () => {
    const span = lastDay();
    return { id, span, series: await Promise.all(shown.map(async ({ s, colour, dashed }) => ({ name: s.config.name, colour, dashed, points: await s.source.series(id, span).catch(nothing) ?? [] }))) };
  }, [id]);
  const charge = id === "charge", lines = got?.id === id ? got.series : undefined;
  return <Panel title="Side by side, last 24 hours" side={<Legend name="inverters" entries={[...sums ? [[ALL, "ink"] as LegendEntry] : [], ...shown.map((x): LegendEntry => [x.s.config.name, x.colour, x.dashed ? "dash" : undefined])]} />}>
    <Choices names={names} value={picked} onChange={pick} />
    {/* Not the reading from before while another one loads: its axis would be wrong. */}
    <LineChart {...got?.span ?? lastDay()} series={lines && sums ? [{ name: ALL, colour: "ink", points: added(lines.map(l => l.points)) }, ...lines] : lines} height={250} format={charge ? percent : W} axis={charge ? undefined : kW} lo={charge ? 0 : undefined} hi={charge ? 100 : undefined} zero={!charge} legend="inverters" />
  </Panel>;
}

const KWH: Record<string, Energy> = { "Solar made": "solar", Used: "used", "From grid": "grid", "Into battery": "into", "Out of battery": "out" };
interface Whole { at: number; end: number; today: boolean; /** By inverter, in the order of the systems. null: no usable readings. */ energy: (Energies | null)[] }

/** kWh by day and by month: every inverter's own, and what they come to. */
function Energy({ systems }: { systems: System[] }) {
  const { clock } = useHere(), names = Object.keys(KWH).filter(n => systems.some(s => s.driver.energy[KWH[n]!]));
  const [picked, pick] = useState(names[0] ?? ""), [by, setBy] = useState<"Days" | "Months">("Days"), key = KWH[picked]!;
  const days = useLoad(async (): Promise<Whole[]> => {
    const t = now(), today = clock.midnight(t), first = Math.min(...systems.map(s => s.since)), ends: number[] = [];
    for (let d = first; d < today; d = clock.addDays(d, 1)) ends.push(clock.addDays(d, 1));
    const each = await Promise.all(systems.map(async s => {
      const mine = ends.filter(end => end > s.since);
      const [past, so] = await Promise.all([s.source.days(mine).catch(nothing), s.source.energy(Math.max(60, t - today), t).catch(nothing)]);
      return { so, on: (end: number): Energies | null => !past || end <= s.since || past.unusable.has(end) ? null : Object.fromEntries(ENERGIES.flatMap(e => { const v = past.energy[e].get(end); return v == null ? [] : [[e, v]]; })) };
    }));
    return [...ends.map(end => ({ at: clock.addDays(end, -1), end, today: false, energy: each.map(x => x.on(end)) })), { at: today, end: clock.addDays(today, 1), today: true, energy: each.map(x => x.so) }];
  }, [], 900);
  if (!names.length) return null;

  const add = (list: Whole[]) => systems.map((_, i) => plus(list.map(d => d.energy[i]?.[key])));
  const row = (label: string, long: string, values: (number | null)[]): Row => ({ label, long, values: Object.fromEntries(systems.map((s, i) => [s.config.id, values[i]])) });
  const month = (d: Whole) => clock.format(d.at, { month: "long", year: "numeric" });
  const rows = days && (by === "Days" ? days.slice(-30).map(d => row(clock.format(d.at, DM), clock.format(d.at, { weekday: "short", ...DM }), add([d])))
    : [...new Set(days.map(month))].map(name => [name, days.filter(d => month(d) === name)] as const).map(([name, list]) => row(clock.format(list[0]!.at, { month: "short" }), name, add(list))));
  const shown = systems.map((s, i) => ({ s, i, ...lineOf(i) })).filter(x => x.s.driver.energy[key]);
  const spans: [string, (number | null)[]][] | undefined = days && [["Today", add(days.slice(-1))], ["Yesterday", add(days.slice(-2, -1))], ["This month", add(days.filter(d => month(d) === month(days.at(-1)!)))],
    [`Since ${clock.format(days[0]!.at, { ...DM, year: "numeric" })}`, add(days)]];
  return <Panel title={`${picked} by ${by === "Days" ? "day, last 30 days" : "month"}, kWh`} side={<Legend name="inverters" entries={shown.map((x): LegendEntry => [x.s.config.name, x.colour])} />}>
    <div className="top"><Choices names={names} value={picked} onChange={pick} /><Choices names={["Days", "Months"] as const} value={by} onChange={n => setBy(n)} /></div>
    <BarChart rows={rows} bars={shown.map(x => [x.s.config.id, x.s.config.name, x.colour, x.dashed])} height={250} format={v => `${v.toFixed(1)} kWh`} legend="inverters" sum={ALL} />
    {spans && <div className="scroll" role="region" tabIndex={0} aria-label={`${picked}, kWh`}><table>
      <thead><tr><th>kWh</th>{spans.map(([name]) => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{shown.map(x => <tr key={x.s.config.id}><td>{x.s.config.name}</td>{spans.map(([name, v]) => <td key={name}>{kwh(v[x.i])}</td>)}</tr>)}
        <tr className="sum"><td>{ALL}</td>{spans.map(([name, v]) => <td key={name}>{kwh(plus(v))}</td>)}</tr></tbody>
    </table></div>}
    <p className="note">Days without usable readings are left out.</p>
  </Panel>;
}
