import { useLayoutEffect, useState, type Dispatch, type KeyboardEvent, type PointerEvent, type ReactNode, type SetStateAction } from "react";
import { DAY, DM, HM, type Clock, type Colour } from "../core";
import { css } from "./ui";

export const LEFT = 46, RIGHT = 8, TOP = 8, BOTTOM = 24;

export type Box = Dispatch<SetStateAction<HTMLDivElement | null>>;
/** A ref for a chart's box, and how wide it is. The box may be replaced, as when loading ends. */
export function useWidth(): [Box, number] {
  const [element, box] = useState<HTMLDivElement | null>(null), [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setWidth(element.clientWidth), seen = new ResizeObserver(measure);
    measure(); seen.observe(element);
    return () => seen.disconnect();
  }, [element]);
  return [box, width];
}

export function ticks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n || 1, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find(m => m * mag >= raw)! * mag, out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(6));
  return out;
}
export function timeTicks(clock: Clock, t0: number, t1: number, width: number): [number, string][] {
  const span = t1 - t0, want = Math.max(3, Math.floor(width / 62)), hour = 3600;
  const step = [hour, 2 * hour, 3 * hour, 4 * hour, 6 * hour, 12 * hour, DAY, 2 * DAY, 5 * DAY, 7 * DAY, 14 * DAY, 30 * DAY].find(s => span / s <= want) ?? 60 * DAY, out: number[] = [];
  if (step >= DAY) for (let t = clock.midnight(t0); t <= t1; t = clock.addDays(t, step / DAY)) out.push(t);
  else for (let day = clock.midnight(t0); day <= t1; day = clock.addDays(day, 1)) for (let t = day; t < clock.addDays(day, 1) && t <= t1; t += step) out.push(t);
  return out.filter(t => t >= t0).map(t => [t, step < DAY && t !== clock.midnight(t) ? clock.format(t, HM) : clock.format(t, DM)]);
}

export interface Tip { x: number; head: string; rows: [name: string, colour: Colour, value: string][] }

/** The box around a chart: its lines across with their labels, and what is under the pointer. */
export function Plot({ box, width, height, lo, hi, count, axis, under, children, tipAt, label }: {
  /** What a screen reader says of it. */
  label: string;
  box: Box; width: number; height: number; lo: number; hi: number; count: number; axis(v: number): ReactNode;
  under?: ReactNode; children: ReactNode; tipAt(x: number): Tip | null;
}) {
  const [at, setAt] = useState<number | null>(null), y = scaleY(height, lo, hi);
  const [keys, setKeys] = useState(false);   // the values are read out only when it is moved by keyboard
  const tip = at == null ? null : tipAt(at), move = (e: PointerEvent) => { setKeys(false); setAt(e.clientX - e.currentTarget.getBoundingClientRect().left); };
  const press = (e: KeyboardEvent) => {
    const end = width - RIGHT - 1, by = (end - LEFT) / 48, from = at ?? end;
    const to = ({ ArrowLeft: at == null ? end : from - by, ArrowRight: from + by, Home: LEFT + 1, End: end } as Record<string, number>)[e.key];
    if (e.key === "Escape") setAt(null);
    if (to == null) return;
    e.preventDefault(); setKeys(true); setAt(Math.min(end, Math.max(LEFT + 1, to)));
  };
  return <div className="chart" ref={box} style={{ height }} tabIndex={0} role="group" aria-roledescription="chart" aria-label={`${label} Use the left and right arrow keys to read values.`}
    onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={press} onBlur={() => setAt(null)}>
    <div className="sr" role="status">{keys && tip && `${tip.head}: ${tip.rows.map(r => `${r[0]} ${r[2]}`).join(", ")}`}</div>
    {width > 0 && <svg aria-hidden="true" height={height} viewBox={`0 0 ${width} ${height}`}>
      {under}
      {ticks(lo, hi, count).map(v => <g key={v}>
        <line x1={LEFT} x2={width - RIGHT} y1={y(v)} y2={y(v)} stroke={css(v === 0 ? "axis" : "line")} />
        <text x={LEFT - 8} y={y(v) + 4} textAnchor="end">{axis(v)}</text>
      </g>)}
      {children}
      {tip && <line x1={tip.x} x2={tip.x} y1={TOP} y2={height - BOTTOM} stroke={css("axis")} />}
    </svg>}
    {tip && <div className="tip" aria-hidden="true" style={tip.x > width / 2 ? { right: width - tip.x + 12 } : { left: tip.x + 12 }}>
      <span style={{ color: css("ink-2") }}>{tip.head}</span>
      {tip.rows.map(([name, colour, value]) => <div key={name}><span><i style={{ background: css(colour) }} />{name}</span><b>{value}</b></div>)}
    </div>}
  </div>;
}
export const scaleY = (height: number, lo: number, hi: number) => (v: number) => TOP + (hi - v) / (hi - lo) * (height - TOP - BOTTOM);

export function Empty({ box, height, children }: { box: Box; height: number; children?: ReactNode }) {
  return <div className="chart" ref={box} style={{ height }}>{children && <div className="empty" style={{ height: "100%" }}>{children}</div>}</div>;
}
