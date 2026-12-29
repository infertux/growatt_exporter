import { useState, type ReactNode } from "react";
import { IDLE, W, ago, kW, kwh, now, percent, watts, useHere, useLoad, type Colour, type Energies, type Energy, type Reading, type Site, type System } from "../core";
import { HereContext, type Live } from "../core/system";
import { Legend } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Choices, Facts, Panel, css } from "../components/ui";
import { LINES, POWER, lastDay } from "./power";

type State = NonNullable<Live["state"]>;
const NOW: { name: string; colour: Colour; id: Reading; of(s: State): number; energy: Energy; say: string }[] = [
  { name: "Solar", colour: "solar", id: "solarPower", of: s => s.solar, energy: "solar", say: "made today" },
  { name: "Load", colour: "house", id: "loadPower", of: s => s.load, energy: "used", say: "used today" },
  { name: "Grid", colour: "grid", id: "gridPower", of: s => s.grid, energy: "grid", say: "today" },
];
const report = (live: Live | null | undefined): State | null => live && !live.latest.stopped ? live.state : null;
const nothing = (error: unknown) => { console.error(error); return null; };

/** Every inverter on one page: added up, one by one, and side by side over the last day. */
export function Overview({ site, lives }: { site: Site; lives: (Live | null)[] | null }) {
  // The charts need the clock from here; none of it is about the first inverter.
  return <HereContext value={{ site: site.config, clock: site.clock, system: site.systems[0]!, live: null, fail: console.error }}>
    <div className="stack" style={{ marginTop: 20 }}>
      <Together systems={site.systems} lives={lives} />
      <div className="grid cards">{site.systems.map((s, i) => <Card key={s.config.id} system={s} live={lives?.[i]} loading={!lives} />)}</div>
      <SideBySide systems={site.systems} />
    </div>
  </HereContext>;
}

function Together({ systems, lives }: { systems: System[]; lives: (Live | null)[] | null }) {
  const { clock } = useHere();
  const today = useLoad(() => { const t = now(); return Promise.all(systems.map(s => s.source.energy(Math.max(60, t - clock.midnight(t)), t).catch(nothing))); });
  const states = lives?.map(report) ?? [], missing = systems.filter((_, i) => lives && !states[i]).map(s => s.config.name);
  const sum = (values: (number | null | undefined)[]) => { const known = values.filter(v => v != null); return known.length ? known.reduce((a, b) => a + b, 0) : null; };
  const of = (id: Reading, value: (s: State) => number) => sum(states.map((s, i) => s && systems[i]!.driver.metrics[id] ? value(s) : null));
  const battery = of("batteryPower", s => s.battery);
  const tile = (name: string, colour: Colour, power: number | null, below: ReactNode) => {
    const [value, unit] = power == null ? ["–", ""] : watts(power);
    return <div key={name}><dt><i className="dot" style={{ background: css(colour) }} />{name}</dt><dd>{value} <small>{unit}</small></dd><p>{below}</p></div>;
  };
  return <Panel title="All together" className="clip">
    <dl className="today">
      {NOW.filter(n => systems.some(s => s.driver.metrics[n.id])).map(n => {
        const energy = sum(today?.map((e: Energies | null) => e?.[n.energy]) ?? []);
        return tile(n.name, n.colour, of(n.id, n.of), energy == null ? "" : `${kwh(energy)} kWh ${n.say}`);
      })}
      {systems.some(s => s.driver.metrics.batteryPower) && tile("Batteries", "battery", battery == null ? null : Math.abs(battery), battery == null ? "" : battery > IDLE ? "Charging" : battery < -IDLE ? "In use" : "Resting")}
    </dl>
    {missing.length > 0 && <p className="note">Power now is without {missing.join(" and ")}, which {missing.length > 1 ? "are" : "is"} not reporting.</p>}
  </Panel>;
}

function Card({ system: { config, driver }, live, loading }: { system: System; live: Live | null | undefined; loading: boolean }) {
  const s = live?.state, ok = !!report(live), m = driver.metrics;
  const rows: [string, ReactNode][] = !s ? [] : [
    ...m.solarPower ? [["Solar", W(s.solar)] as [string, ReactNode]] : [], ["Load", W(s.load)],
    ...m.gridPower || m.gridVolts ? [["Grid", !s.gridUp ? <span style={{ color: css("bad") }}>Out</span> : m.gridPower ? W(s.grid) : "On"] as [string, ReactNode]] : [],
    ...m.batteryPower ? [["Battery", `${W(Math.abs(s.battery))}${s.battery > IDLE ? ", charging" : s.battery < -IDLE ? ", in use" : ""}`] as [string, ReactNode]] : [],
  ];
  return <Panel className={ok || loading ? "" : "failed"} title={<a href={`#${config.id}`}>{config.name}</a>} side={<span className="unit">{driver.name}</span>}>
    <p className="note" style={{ margin: 0 }}>{loading ? "Loading" : !live ? "Its readings cannot be reached." : !s || !ok ? `${live.headline}. ${live.why}` : `${live.headline}. ${ago(live.latest.age ?? 0)}.`}</p>
    {ok && s && <>
      {s.charge != null && <div className="charge"><div className="bar"><b style={{ width: `${s.charge}%` }} /></div><b>{percent(s.charge)}</b></div>}
      <Facts rows={rows} />
      {live!.why && <p className="note">{live!.why}</p>}
    </>}
  </Panel>;
}

const COMPARE: Record<string, Reading> = { ...Object.fromEntries(POWER.map(([name, , id]) => [name, id])), Charge: "charge" };

function SideBySide({ systems }: { systems: System[] }) {
  const names = Object.keys(COMPARE).filter(n => systems.some(s => s.driver.metrics[COMPARE[n]!])), [picked, pick] = useState(names.includes("Solar") ? "Solar" : names[0]!), id = COMPARE[picked]!;
  const shown = systems.map((s, i) => ({ s, colour: LINES[i] ?? "ink-2" as Colour })).filter(x => x.s.driver.metrics[id]);
  const got = useLoad(async () => {
    const span = lastDay();
    return { id, span, series: await Promise.all(shown.map(async ({ s, colour }) => ({ name: s.config.name, colour, points: await s.source.series(id, span).catch(nothing) ?? [] }))) };
  }, [id]);
  const charge = id === "charge";
  return <Panel title="Side by side, last 24 hours" side={<Legend name="inverters" entries={shown.map(x => [x.s.config.name, x.colour])} />}>
    <Choices names={names} value={picked} onChange={pick} />
    {/* Not the reading from before while another one loads: its axis would be wrong. */}
    <LineChart {...got?.span ?? lastDay()} series={got?.id === id ? got.series : undefined} height={250} format={charge ? percent : W} axis={charge ? undefined : kW} lo={charge ? 0 : undefined} hi={charge ? 100 : undefined} zero={!charge} legend="inverters" />
  </Panel>;
}
