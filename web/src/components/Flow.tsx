import { useId, type ReactNode } from "react";
import { IDLE, W, chargeOf, useHere, type Colour, type State } from "../core";
import { ICONS } from "./icons";
import { css } from "./ui";

type Node = "solar" | "grid" | "house" | "battery";
const NODES: Record<Node, { at: [number, number]; wire: string; /** x, y, turn from pointing down */ arrow: [number, number, number] }> = {
  solar: { at: [220, 48], wire: "M220 80V152", arrow: [220, 116, 0] },
  grid: { at: [62, 178], wire: "M94 178H194", arrow: [144, 178, -90] },
  house: { at: [378, 178], wire: "M246 178H346", arrow: [296, 178, -90] },
  battery: { at: [220, 292], wire: "M220 260V204", arrow: [220, 232, 180] },
};
const CHARGING = "M220 204V260";

function Label({ x, y, name, anchor = "middle", children }: { x: number; y: number; name: string; anchor?: "start" | "middle" | "end"; children: ReactNode }) {
  return <><text className="w" x={x} y={y} style={{ textAnchor: anchor }}>{children}</text><text className="n" x={x} y={y + 18} style={{ textAnchor: anchor }}>{name}</text></>;
}
/** A wire with dots that run faster the more power there is. The arrow shows direction too, for when motion is off. */
function Wire({ d, power, colour, arrow: [x, y, turn] }: { d: string; power: number; colour: Colour; arrow: [number, number, number] }) {
  return <><path className="wire" d={d} />{power > IDLE && <>
    <path className="run" d={d} stroke={css(colour)} style={{ animationDuration: `${Math.min(14, Math.max(2.5, 3500 / power)).toFixed(1)}s` }} />
    <path className="arrow" d="M-5-3L0 3 5-3" transform={`translate(${x} ${y}) rotate(${turn})`} stroke={css(colour)} />
  </>}</>;
}

/** Where power is flowing. What the inverter does not report is left out, rather than drawn as 0 W.
    `noInput`: the grid is on, and this inverter gets none of it. */
export function Flow({ state: s, noInput = false }: { state: State | null; noInput?: boolean }) {
  const { metrics } = useHere().system.driver, clip = useId(), has: Record<Node, boolean> = { solar: !!metrics.solarPower, grid: !!(metrics.gridPower ?? metrics.gridVolts), house: true, battery: s?.charge != null };
  if (!s) return <svg className="flow" viewBox="0 0 440 336" role="img" aria-label="Where power is flowing" />;
  const power: Record<Node, number> = { solar: s.solar, grid: s.grid, house: s.load, battery: Math.abs(s.battery) }, charging = s.battery > 0;
  const nodes = (Object.keys(NODES) as Node[]).filter(n => has[n]), on = nodes.filter(n => power[n] > IDLE);
  const grid = noInput ? "No input" : !s.gridUp ? "Out" : metrics.gridPower ? W(s.grid) : "On", doing = s.battery > IDLE ? "charging" : s.battery < -IDLE ? "in use" : "resting";
  const said = [has.solar && `Solar ${W(s.solar)}`, has.grid && `Grid ${grid}`, `Load ${W(s.load)}`, s.charge != null && `Battery ${chargeOf(s)}, ${doing}, ${W(Math.abs(s.battery))}`].filter(Boolean).join(". ");
  return <svg className="flow" viewBox="0 0 440 336" role="img" aria-label={`Where power is flowing. ${said}.`}>
    {nodes.map(n => <Wire key={n} d={n === "battery" && charging ? CHARGING : NODES[n].wire} power={power[n]} colour={n} arrow={n === "battery" && charging ? [220, 232, 0] : NODES[n].arrow} />)}
    <rect x="194" y="152" width="52" height="52" rx="11" fill="var(--panel)" stroke="var(--axis)" strokeWidth="2" /><path className="icon" d="M208 184c4-14 8-14 12-6s8 8 12-6" />
    {nodes.map(n => { const [x, y] = NODES[n].at; return <g key={n}>
      <circle className="node" cx={x} cy={y} r="32" stroke={css(n === "grid" && !s.gridUp && !noInput ? "bad" : on.includes(n) ? n : "axis")} />
      {/* The battery fills up like a glass. */}
      {n === "battery" && <><clipPath id={clip}><rect x={x - 32} y={y + 31 - 62 * s.charge! / 100} width="64" height="64" /></clipPath><circle cx={x} cy={y} r="30" fill={css("battery")} opacity=".4" clipPath={`url(#${clip})`} /></>}
      <g className="icon" transform={`translate(${x} ${y})`}>{ICONS[n]}</g>
    </g>; })}
    {has.solar && <Label x={264} y={44} name="Solar" anchor="start">{W(s.solar)}</Label>}
    {has.grid && <Label x={62} y={234} name="Grid">{grid}</Label>}
    <Label x={378} y={234} name="Load">{W(s.load)}</Label>
    {s.charge != null && <>
      <Label x={264} y={290} name={`Battery, ${doing}`} anchor="start">{W(Math.abs(s.battery))}</Label>
      <Label x={176} y={290} name="Charge" anchor="end">{chargeOf(s)}</Label>
    </>}
  </svg>;
}

/** The main grid supply, and where it goes. null: not known. */
export function MainsFlow({ all, part, partName, colour }: { all: State | null; part: number | null; partName: string; colour: Colour }) {
  const out = all != null && !all.gridUp, rest = all && part != null ? Math.max(0, all.load - part) : null, say = (v: number | null) => v == null ? "–" : W(v);
  const total = !all ? "–" : out ? "Out" : W(all.load);
  return <svg className="flow" viewBox="0 0 456 268" role="img" aria-label={`Where the main grid goes. Grid ${all ? total : "not known"}. ${partName} ${part == null ? "not known" : W(part)}. Everything else ${rest == null ? "not known" : W(rest)}.`}>
    <Wire d="M94 116H174" power={all?.load ?? 0} colour="grid" arrow={[134, 116, -90]} />
    <Wire d="M226 104C280 104 280 42 346 42" power={part ?? 0} colour={colour} arrow={[281, 68, -132]} />
    <Wire d="M226 128C280 128 280 176 346 176" power={rest ?? 0} colour="grid" arrow={[281, 156, -45]} />
    <rect x="174" y="90" width="52" height="52" rx="11" fill="var(--panel)" stroke="var(--axis)" strokeWidth="2" /><path className="icon" d="M186 124a14 14 0 0 1 28 0M200 124l6-9" />
    {([["grid", 62, 116, out ? "bad" : (all?.load ?? 0) > IDLE ? "grid" : "axis"], ["shower", 378, 42, (part ?? 0) > IDLE ? colour : "axis"], ["plug", 378, 176, (rest ?? 0) > IDLE ? "grid" : "axis"]] as const).map(([icon, x, y, ring]) => <g key={icon}>
      <circle className="node" cx={x} cy={y} r="32" stroke={css(ring)} /><g className="icon" transform={`translate(${x} ${y})`}>{ICONS[icon]}</g>
    </g>)}
    <Label x={62} y={172} name="Main grid">{total}</Label><Label x={378} y={96} name={partName}>{say(part)}</Label><Label x={378} y={230} name="Everything else">{say(rest)}</Label>
  </svg>;
}
