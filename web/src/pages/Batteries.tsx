import { useState } from "react";
import { W, percent, wayOf, useHere, useLoad, type Colour, type Pack, type PackReading } from "../core";
import { Legend } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Chip, Choices, Facts, Panel, Part, css } from "../components/ui";
import { LINES as COLOURS, lastDay } from "./power";

/* A fifth pack has a panel and no line. */
const colourOf = (i: number) => COLOURS[i] ?? "ink-2";
/* What a battery gives and what it takes are never on one chart, so neither has to be below zero. */
const WAY = { "In use": -1, Charging: 1 } as const;
type Way = keyof typeof WAY;
/* The inverter measures the same current at its end, so the two should agree. It lags by
   several seconds after a change, so averages are compared, and this far apart is fine. */
const COMPARE: { name: string; pack: PackReading; inverter: string; unit: string; digits: number; sum?: boolean; apart?(v: number): number }[] = [
  { name: "Charge", pack: "charge", inverter: "charge", unit: "%", digits: 0, apart: () => 3 },
  { name: "Current", pack: "amps", inverter: "batteryAmps", unit: " A", digits: 1, sum: true, apart: v => Math.max(3, .15 * Math.abs(v)) },
  { name: "Power", pack: "watts", inverter: "batteryPower", unit: " W", digits: 0, sum: true },
  { name: "Voltage", pack: "volts", inverter: "batteryVolts", unit: " V", digits: 1, apart: () => .6 },
];

export function Batteries() {
  const { system: { source } } = useHere(), [way, setWay] = useState<Way>("In use");
  const packs = useLoad(() => source.packs(), [], 15);
  const sides = useLoad(async () => ({ packs: await source.packAverages(), inverter: await Promise.all(COMPARE.map(c => source.average(c.inverter, 300))) }), [], 15);
  const ids = packs?.map(p => p.id).slice(0, COLOURS.length).join(" ") ?? "";
  const day = useLoad(async () => {
    const span = lastDay(), read = (id: PackReading) => Promise.all((ids ? ids.split(" ") : []).map(async (pack, i) => ({ name: `Battery ${pack}`, colour: colourOf(i), dashed: i > 0, points: await source.packSeries(pack, id, span) })));
    return { span, amps: await read("amps"), charge: await read("charge") };
  }, [ids]);
  if (!packs) return null;
  if (!packs.length) return <p className="note" style={{ marginTop: 20 }}>No readings from the batteries. They come from the batteries' own electronics, not from the inverter.</p>;

  const up = packs.filter(p => p.up), rows = COMPARE.map((c, i) => {
    const values = up.flatMap(p => sides?.packs[p.id]?.[c.pack] ?? []), total = values.reduce((a, b) => a + b, 0);
    const mine = values.length ? c.sum ? total : total / values.length : null, theirs = sides?.inverter[i] ?? null, apart = mine != null && theirs != null ? Math.abs(mine - theirs) : null;
    return { ...c, mine, theirs, gap: apart, off: apart == null || !c.apart ? null : apart > c.apart(theirs!) };
  });
  const off = rows.filter(r => r.off).map(r => r.name.toLowerCase()), amount = (v: number | null, c: (typeof COMPARE)[number]) => v == null ? "–" : Math.abs(v).toFixed(c.digits) + c.unit, show = (v: number | null, c: (typeof COMPARE)[number]) => v != null && c.sum ? wayOf(v, amount(v, c)) : amount(v, c);
  const verdict = up.length < packs.length ? "A battery is missing, so the two sides cannot be compared." : rows.some(r => r.gap == null) ? "One side has no readings, so they cannot be compared."
    : off.length ? `They disagree on ${off.join(" and ")}. After a change in load that passes; if it stays, one of the two is wrong or something else is connected to the batteries.` : "They agree.";
  const legend = packs.slice(0, COLOURS.length).map((p, i) => [`Battery ${p.id}`, colourOf(i), ...i ? ["dash"] : []] as [string, Colour, "dash"?]);
  const span = day?.span ?? lastDay();
  return <div className="stack" style={{ marginTop: 20 }}>
    <div className="grid two">{packs.map((p, i) => <OnePack key={p.id} pack={p} colour={colourOf(i)} />)}</div>
    <Panel title="Batteries together, against the inverter">
      <div className="scroll" role="region" tabIndex={0} aria-label="Batteries against the inverter"><table><thead><tr><th>Last 5 minutes</th><th>Batteries</th><th>Inverter</th><th>Apart</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.name}><td>{r.name}</td><td>{show(r.mine, r)}</td><td>{show(r.theirs, r)}</td><td>{r.off != null && <Chip colour={r.off ? "bad" : "good"}>{r.off ? "✕" : "✓"}</Chip>}{amount(r.gap, r)}</td></tr>)}</tbody></table></div>
      <p className="note">{sides && verdict}</p>
    </Panel>
    <div className="grid two">
      <Panel title={`Current, ${way.toLowerCase()}`} side={<Legend name="packs" entries={legend} />}><Choices names={Object.keys(WAY) as Way[]} value={way} onChange={n => setWay(n)} />
        <LineChart {...span} series={day?.amps.map(s => ({ ...s, points: s.points.map(([t, v]): [number, number] => [t, Math.max(0, v * WAY[way])]) }))} height={190} format={v => `${v.toFixed(1)} A`} axis={v => `${v} A`} zero legend="packs" /></Panel>
      <Panel title="Charge" side={<Legend name="packs" entries={legend} />}><LineChart {...span} series={day?.charge} height={190} format={percent} lo={0} hi={100} legend="packs" /></Panel>
    </div>
  </div>;
}

function OnePack({ pack: { id, up, values: v, cells, temperatures }, colour }: { pack: Pack; colour: Colour }) {
  if (!up) return <Panel title={`Battery ${id}`} className="pack"><p className="note">It has not answered for over a minute.</p></Panel>;
  const amps = v.amps ?? 0, resting = Math.abs(amps) < .3, low = Math.min(...cells), high = Math.max(...cells), n = (x: number | undefined, digits: number) => x == null ? "–" : x.toFixed(digits);
  return <Panel title={`Battery ${id}`} side={<span className="unit">{resting ? "Resting" : `${amps > 0 ? "Charging" : "In use"}, ${W(Math.abs(v.watts ?? 0))}`}</span>} className="pack">
    <div className="bar"><b style={{ width: `${v.charge ?? 0}%`, background: css(colour) }} /></div>
    <Facts rows={[
      ["Charge", `${v.charge ?? "–"}%, ${n(v.leftAh, 1)} of ${n(v.fullAh, 1)} Ah`], ["Current", `${Math.abs(amps).toFixed(1)} A${resting ? "" : amps > 0 ? " in" : " out"}`], ["Voltage", `${n(v.volts, 2)} V`],
      ["Temperature", temperatures.length ? `${Math.min(...temperatures).toFixed(0)} to ${Math.max(...temperatures).toFixed(0)} °C` : "–"], ["Full cycles", v.cycles ?? "–"],
      ["Between highest and lowest cell", cells.length ? `${Math.round((high - low) * 1000)} mV` : "–"],
    ]} />
    <div className="cells">{cells.map((c, i) => <span key={i}><small>Cell {i + 1}</small>{c.toFixed(3)} V<Part colour={colour} percent={Math.round(8 + 92 * (c - low) / Math.max(.02, high - low))} /></span>)}</div>
  </Panel>;
}
