import type { ReactNode } from "react";
import type { Colour } from "../core";
import { css } from "./ui";

/** Line drawings around 0,0, about 28 wide. */
export const ICONS = {
  solar: <><circle r="6" /><path d="M0-11v-3M0 11v3M-11 0h-3M11 0h3M-8-8l-2-2M8 8l2 2M-8 8l-2 2M8-8l2-2" /></>,
  grid: <path d="M-9 14L-3-13H3L9 14M-7 5L5-4M7 5L-5-4M-11-6H11" />,
  house: <path d="M-13 1L0-11 13 1M-9-2V12H9V-2M-3 12V4H3V12" />,
  battery: <><rect x="-8" y="-10" width="16" height="23" rx="2.5" /><path d="M-3-13H3" /></>,
  shower: <path d="M-10 13V-7a5 5 0 0 1 10 0M-6-2a6 6 0 0 1 12 0ZM-4 3v1M0 3v1M4 3v1M-5 8v1M0 8v1M5 8v1" />,
  plug: <path d="M-4-12v6M4-12v6M-8-6H8V0a8 8 0 0 1-16 0ZM0 8v6" />,
  money: <><circle r="12" /><path d="M0-7V7M4-4C2-6-4-6-4-3S4 0 4 3-2 6-4 4" /></>,
  calendar: <path d="M-11-8H11V12H-11ZM-11-2H11M-5-12v6M5-12v6" />,
  clock: <><circle r="12" /><path d="M0-7V0L5 4" /></>,
  bell: <path d="M-9 7C-6 4-7-1-7-4a7 7 0 0 1 14 0C7-1 6 4 9 7ZM-3 11a3 3 0 0 0 6 0" />,
  tune: <path d="M-12-6H1M9-6H12M-12 6H-9M-1 6H12M5-10v8M-5 2v8" />,
  pause: <><circle r="12" /><path d="M-5 0H5" /></>,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof ICONS;

/** Next to words that say the same, so hidden from screen readers. */
export function Icon({ name, colour }: { name: IconName; colour: Colour }) {
  return <svg className="sign" viewBox="-16 -16 32 32" aria-hidden="true" style={{ stroke: css(colour) }}>{ICONS[name]}</svg>;
}
