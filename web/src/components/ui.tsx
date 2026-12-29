import type { CSSProperties, ReactNode } from "react";
import type { Colour } from "../core";

export const css = (colour: Colour) => `var(--${colour})`;
/** Sets --c, the colour a bar, chip or mark is drawn in. */
export const tint = (colour: Colour) => ({ "--c": css(colour) }) as CSSProperties;

export function Panel({ title, side, className = "", children }: { title?: ReactNode; side?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`panel ${className}`}>
    {side ? <div className="top"><h2>{title}</h2>{side}</div> : title && <h2 style={{ marginBottom: 8 }}>{title}</h2>}
    {children}
  </section>;
}
export function Facts({ rows }: { rows: [label: ReactNode, value: ReactNode][] }) {
  return <dl className="facts">{rows.map(([a, b], i) => <div key={i}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>;
}
export function Choices<T extends string>({ names, value, onChange }: { names: readonly T[]; value: NoInfer<T>; onChange(name: T): void }) {
  return <div>{names.map(n => <button key={n} aria-pressed={n === value} onClick={() => onChange(n)}>{n}</button>)}</div>;
}
/** How much of something, from 0 to 100. */
export function Part({ percent, colour, title }: { percent: number; colour: Colour; title?: string }) {
  return <span className="part" style={{ ...tint(colour) }} title={title}><b style={{ width: `${percent}%` }} /></span>;
}
export function Chip({ colour, children }: { colour: Colour; children: ReactNode }) {
  return <span className="chip" style={tint(colour)}>{children}</span>;
}
