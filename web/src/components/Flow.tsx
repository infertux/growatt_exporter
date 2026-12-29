import type { ReactNode } from "react";
import { IDLE, W, useHere, type State } from "../core";
import { css } from "./ui";

type Node = "solar" | "grid" | "house" | "battery";
const NODES: Record<Node, { at: [number, number]; wire: string; /** x, y, turn from pointing down */ arrow: [number, number, number]; icon: ReactNode }> = {
  solar: { at: [220, 48], wire: "M220 80V152", arrow: [220, 116, 0], icon: <><circle r="6" /><path d="M0-11v-3M0 11v3M-11 0h-3M11 0h3M-8-8l-2-2M8 8l2 2M-8 8l-2 2M8-8l2-2" /></> },
  grid: { at: [62, 178], wire: "M94 178H194", arrow: [144, 178, -90], icon: <path d="M-9 14L-3-13H3L9 14M-7 5L5-4M7 5L-5-4M-11-6H11" /> },
  house: { at: [378, 178], wire: "M246 178H346", arrow: [296, 178, -90], icon: <path d="M-13 1L0-11 13 1M-9-2V12H9V-2M-3 12V4H3V12" /> },
  battery: { at: [220, 292], wire: "M220 260V204", arrow: [220, 232, 180], icon: <><rect x="-8" y="-10" width="16" height="23" rx="2.5" /><path d="M-3-13H3" /></> },
};
const CHARGING = "M220 204V260";

function Label({ x, y, name, anchor = "middle", children }: { x: number; y: number; name: string; anchor?: "start" | "middle" | "end"; children: ReactNode }) {
  return <><text className="w" x={x} y={y} style={{ textAnchor: anchor }}>{children}</text><text className="n" x={x} y={y + 18} style={{ textAnchor: anchor }}>{name}</text></>;
}

/** Where power is flowing. What the inverter does not report is left out, rather than drawn as 0 W. */
export function Flow({ state: s }: { state: State | null }) {
  const { metrics } = useHere().system.driver, has: Record<Node, boolean> = { solar: !!metrics.solarPower, grid: !!(metrics.gridPower ?? metrics.gridVolts), house: true, battery: s?.charge != null };
  if (!s) return <svg id="flow" viewBox="0 0 440 336" role="img" aria-label="Where power is flowing" />;
  const power: Record<Node, number> = { solar: s.solar, grid: s.grid, house: s.load, battery: Math.abs(s.battery) }, charging = s.battery > 0;
  const nodes = (Object.keys(NODES) as Node[]).filter(n => has[n]), on = nodes.filter(n => power[n] > IDLE);
  return <svg id="flow" viewBox="0 0 440 336" role="img" aria-label="Where power is flowing">
    {nodes.map(n => <path key={n} className="wire" d={NODES[n].wire} />)}
    {on.map(n => <path key={n} className="run" d={n === "battery" && charging ? CHARGING : NODES[n].wire} stroke={css(n)} style={{ animationDuration: `${Math.min(14, Math.max(2.5, 3500 / power[n])).toFixed(1)}s` }} />)}
    {/* The moving dots show direction too, but not with reduced motion. */}
    {on.map(n => { const [x, y, turn] = NODES[n].arrow; return <path key={n} className="arrow" d="M-5-3L0 3 5-3" transform={`translate(${x} ${y}) rotate(${n === "battery" && charging ? 0 : turn})`} stroke={css(n)} />; })}
    <rect x="194" y="152" width="52" height="52" rx="11" fill="var(--panel)" stroke="var(--axis)" strokeWidth="2" /><path className="icon" d="M208 184c4-14 8-14 12-6s8 8 12-6" />
    {nodes.map(n => { const [x, y] = NODES[n].at; return <g key={n}>
      <circle className="node" cx={x} cy={y} r="32" stroke={css(n === "grid" && !s.gridUp ? "bad" : on.includes(n) ? n : "axis")} /><g className="icon" transform={`translate(${x} ${y})`}>{NODES[n].icon}</g>
    </g>; })}
    {has.solar && <Label x={264} y={44} name="Solar" anchor="start">{W(s.solar)}</Label>}
    {has.grid && <Label x={62} y={234} name="Grid">{!s.gridUp ? "Out" : metrics.gridPower ? W(s.grid) : "On"}</Label>}
    <Label x={378} y={234} name="Load">{W(s.load)}</Label>
    {s.charge != null && <>
      <Label x={264} y={290} name={`Battery${s.battery > IDLE ? ", charging" : s.battery < -IDLE ? ", in use" : ", resting"}`} anchor="start">{W(Math.abs(s.battery))}</Label>
      <Label x={176} y={290} name="Charge" anchor="end">{s.charge}%</Label>
    </>}
  </svg>;
}
