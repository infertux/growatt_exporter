import { useState } from "react";
import { DAY, W, kW, now, percent, reports, useHere, useLoad, type Colour, type Reading, type Span } from "../core";
import { Legend } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Choices, Panel } from "../components/ui";
import { POWER, powerLegend, powerOf, readSeries } from "./power";

/* span 0: everything there is */
const RANGES = { "24 hours": [DAY, 300, "5-minute"], "7 days": [7 * DAY, 1800, "half-hour"], "30 days": [30 * DAY, 7200, "2-hour"], "All": [0, DAY, "daily"] } as const;
type Range = keyof typeof RANGES;

const BATTERY = POWER.filter(([, colour]) => colour === "battery");
/** One chart per reading. Add a line to show another; a chart whose reading the driver lacks is left out. */
const SMALL: { title: string; name: string; colour: Colour; id: Reading; format(v: number): string; axis?: (v: number) => string; lo?: number; hi?: number; area?: boolean }[] = [
  { title: "Battery charge", name: "Battery", colour: "battery", id: "charge", format: percent, lo: 0, hi: 100, area: true },
  { title: "Grid voltage", name: "Grid", colour: "grid", id: "gridVolts", format: v => `${Math.round(v)} V`, lo: 0 },
  { title: "Inverter temperature", name: "Inverter", colour: "ink-2", id: "temperature", format: v => `${Math.round(v)} °C` },
];

export function Charts() {
  const { system: { source, since, driver }, clock } = useHere(), [picked, pick] = useState<Range>("24 hours"), small = SMALL.filter(c => reports(driver, c.id)), battery = BATTERY.filter(([, , id]) => reports(driver, id)).map(b => b[0]);
  const got = useLoad(async () => {
    const [length, step, name] = RANGES[picked], t = now(), t1 = step === DAY ? clock.midnight(t) : Math.floor(t / step) * step;
    const span: Span = { t0: step === DAY ? clock.addDays(since, 1) : t1 - length, t1, step };
    const [power, ...rest] = await Promise.all([readSeries(source, span, powerOf(driver)), ...small.map(c => source.series(c.id, span))]);
    return { span, name, power, rest };
  }, [picked]);
  const span = got?.span ?? { t0: 0, t1: DAY, step: 300 };
  return <>
    <div className="top" style={{ margin: "20px 0 12px" }}><Choices names={Object.keys(RANGES) as Range[]} value={picked} onChange={n => pick(n as Range)} /><span className="note" style={{ margin: 0 }}>{got && `${got.name} averages`}</span></div>
    <div className="stack">
      <Panel title="Power" side={<Legend name="power" entries={powerLegend(driver)} />}><LineChart {...span} series={got?.power} height={280} format={W} axis={kW} zero area="From battery" legend="power" /></Panel>
      <div className="grid two">{battery.length > 0 && <Panel title="Battery power" side={<Legend name="battery" entries={powerLegend(driver).filter(([name]) => battery.includes(name))} />}>
        <LineChart {...span} series={got?.power.filter(s => battery.includes(s.name))} height={190} format={W} axis={kW} zero area="From battery" legend="battery" /></Panel>}
        {small.map(({ title, name, colour, id, ...rest }, i) =>
        <Panel key={id} title={title}><LineChart {...span} {...rest} height={190} series={got && [{ name, colour, points: got.rest[i]! }]} /></Panel>)}</div>
    </div>
  </>;
}
