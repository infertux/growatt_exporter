import { useEffect, useRef } from "react";
import type { Act, Check, Step, Values } from "../core/flow";
import { SIGNALS, answer, detail, doing, isCheck, question, say, steps, walk } from "../core/flow";
import type { Colour } from "../core";
import { ICONS, type IconName } from "./icons";
import { css } from "./ui";

/** One inverter going through the flow, in its own colour. */
export interface Traveller { name: string; colour: Colour; values: Values }
const W = 208, H = 104, GAP = 20, RISE = 78, TOP = 46;
export const ACT_LOOK: Record<Act["do"], { icon: IconName; colour: Colour }> = { nothing: { icon: "pause", colour: "axis" }, alert: { icon: "bell", colour: "bad" }, set: { icon: "tune", colour: "solar" } };

interface Spot { step: Step; x: number; y: number }
function layOut(root: Step): { spots: Spot[]; width: number; height: number } {
  const spots: Spot[] = [];
  let leaves = 0, deepest = 0;
  const put = (step: Step, depth: number): number => {
    deepest = Math.max(deepest, depth);
    const spot: Spot = { step, x: 0, y: TOP + depth * (H + RISE) };
    spots.push(spot);
    return spot.x = isCheck(step) ? (put(step.yes, depth + 1) + put(step.no, depth + 1)) / 2 : leaves++ * (W + GAP) + W / 2;
  };
  put(root, 0);
  return { spots, width: Math.max(leaves * (W + GAP) - GAP, W), height: TOP + deepest * (H + RISE) + H };
}

/** A flow as a tree of decisions. Every traveller's way is a moving line, side by side where they go together. */
export function Decision({ root, travellers, chosen, choose }: { root: Step; travellers: Traveller[]; chosen: string | null; choose(id: string): void }) {
  const { spots, width, height } = layOut(root), at = new Map(spots.map(s => [s.step.id, s])), ways = travellers.map(t => walk(root, t.values));
  // Wider than a phone: begin where the flow does.
  const box = useRef<HTMLDivElement>(null), middle = at.get(root.id)!.x;
  useEffect(() => { const el = box.current; if (el) el.scrollLeft = middle - el.clientWidth / 2; }, [middle]);
  const side = (i: number) => (i - (travellers.length - 1) / 2) * 8;
  const wire = (from: Spot, to: Spot, dx = 0) => `M${from.x + dx} ${from.y + H}C${from.x + dx} ${from.y + H + 44} ${to.x + dx} ${to.y - 44} ${to.x + dx} ${to.y}`;
  const edges = spots.flatMap(from => isCheck(from.step) ? [[from, at.get(from.step.yes.id)!, true] as const, [from, at.get(from.step.no.id)!, false] as const] : []);
  const visits = (id: string) => travellers.filter((_, i) => ways[i]!.answers.has(id) || ways[i]!.end?.id === id);
  return <div ref={box} className="tree" role="group" aria-label="The decisions. Choose one to change it."><div style={{ width, height }}>
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      {edges.map(([from, to]) => <path key={to.step.id} className="wire" d={wire(from, to)} />)}
      {travellers.map((t, i) => <g key={t.name} style={{ stroke: css(t.colour) }}>
        <path className="run" d={`M${at.get(root.id)!.x + side(i)} 18V${TOP}`} />
        {edges.map(([from, to, yes]) => ways[i]!.answers.get(from.step.id) === yes && <path key={to.step.id} className="run" d={wire(from, to, side(i))} />)}
      </g>)}
      {edges.map(([from, to, yes]) => { const x = (from.x + to.x) / 2, y = (from.y + H + to.y) / 2, on = ways.some(w => w.answers.get(from.step.id) === yes);
        return <g key={to.step.id} className={on ? "answer on" : "answer"} transform={`translate(${x} ${y})`}><rect x="-21" y="-12" width="42" height="24" rx="12" /><text y="4.5">{yes ? "Yes" : "No"}</text></g>; })}
    </svg>
    <b className="start" style={{ left: at.get(root.id)!.x }}>Start</b>
    {spots.map(({ step, x, y }) => {
      const here = visits(step.id), place = { left: x - W / 2, top: y, width: W, height: H }, on = here.length > 0, check = isCheck(step);
      const look = check ? SIGNALS[step.ask] : ACT_LOOK[step.do], title = check ? question(step) : doing(step);
      const told = check ? here.map(t => `${t.name}: ${say(step.ask, t.values[step.ask])}, ${reply(step, t.values)}`) : [detail(step), here.length ? `${here.map(t => t.name).join(" and ")} ${here.length > 1 ? "end" : "ends"} here` : ""].filter(Boolean);
      return <button key={step.id} className={`step ${check ? "check" : "act"}${on ? " on" : ""}`} style={{ ...place, "--c": css(look.colour) } as React.CSSProperties} aria-pressed={chosen === step.id} onClick={() => choose(step.id)}
        aria-label={`${check ? "Question" : "Action"}: ${title}${check ? "" : "."} ${told.join(". ")}`}>
        {check && <svg className="shape" viewBox={`0 0 ${W} ${H}`} aria-hidden="true"><path d={`M26 1.5H${W - 26}L${W - 1.5} ${H / 2}L${W - 26} ${H - 1.5}H26L1.5 ${H / 2}Z`} /></svg>}
        <svg className="sign" viewBox="-16 -16 32 32" aria-hidden="true">{ICONS[look.icon]}</svg>
        <strong>{title}</strong>
        {check ? <span className="told">{here.map(t => <i key={t.name} style={{ "--t": css(t.colour) } as React.CSSProperties}>{say(step.ask, t.values[step.ask])}</i>)}</span>
          : <span className="told">{detail(step) && <em>{detail(step)}</em>}</span>}
        {!check && on && <span className="ends">{here.map(t => <i key={t.name} style={{ "--t": css(t.colour) } as React.CSSProperties}>{t.name}</i>)}</span>}
      </button>;
    })}
  </div></div>;
}
const reply = (check: Check, values: Values) => { const a = answer(check, values); return a == null ? "so it stops here" : a ? "yes" : "no"; };
export const size = (root: Step) => steps(root).length;