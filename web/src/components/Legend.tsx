import type { CSSProperties, ReactNode } from "react";
import type { Colour } from "../core";
import { flip, useSwitches } from "../core/switches";
import { css } from "./ui";

/** The part of the label before a comma is the name of the series it switches. */
export type LegendEntry = [label: string, colour: Colour, kind?: "line" | "dash" | "band"];

export function Toggle({ legend, name, style, children }: { legend: string; name: string; style?: CSSProperties; children: ReactNode }) {
  return <button className="toggle" aria-pressed={useSwitches()(legend, name)} title="Show or hide" style={style} onClick={() => flip(legend, name)}>{children}</button>;
}

/** Switches for every chart that is given the same `name` as its legend. */
export function Legend({ name, entries }: { name: string; entries: LegendEntry[] }) {
  return <div className="legend">{entries.map(([label, colour, kind]) =>
    <Toggle key={label} legend={name} name={label.split(",")[0]!}>
      <i style={kind === "dash" || kind === "line" ? { height: 0, borderRadius: 0, borderTop: `2px ${kind === "dash" ? "dashed" : "solid"} ${css(colour)}`, verticalAlign: "middle" } : { background: css(colour), opacity: kind ? .4 : 1 }} />{label}
    </Toggle>)}</div>;
}
