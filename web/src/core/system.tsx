import { createContext, use, useEffect, useRef, useState } from "react";
import type { Clock } from "./time";
import type { Level, Next, State } from "./index";
import type { Site, System } from "./config";
import type { Latest, SiteConfig } from "./types";

/** Seconds between two looks at the moment, as often as the reader reads an inverter. */
export const REFRESH = 5;

/** The moment, refreshed every 5 seconds. state is null until readings have come. */
export interface Live { latest: Latest; state: State | null; levels: Level[]; next: Next | null; headline: string; why: string; idle: boolean;
  /** The main meter says the grid is on, and this inverter gets none of it. So it is no outage. */
  noInput?: boolean }

export interface Here {
  site: SiteConfig;
  clock: Clock;
  system: System;
  /** The meter on the main grid, if there is one. */
  mains?: Site["mains"];
  /** Every inverter of the site. */
  all?: System[];
  live: Live | null;
  /** Tell the header that something could not be read. */
  fail(error: unknown): void;
}
export const HereContext = createContext<Here | null>(null);
/** The site, the chosen inverter and its latest readings, for any component. */
export function useHere(): Here {
  const here = use(HereContext);
  if (!here) throw new Error("useHere needs a HereContext around it");
  return here;
}

/** Runs `tick` now, every so many seconds while the page is in view, and when it comes back into view. */
export function useEvery(seconds: number, tick: () => void, deps: unknown[]) {
  const latest = useRef(tick);
  useEffect(() => { latest.current = tick; });
  useEffect(() => {
    const go = () => { if (!document.hidden) latest.current(); };
    latest.current();
    const timer = setInterval(go, seconds * 1000);
    document.addEventListener("visibilitychange", go);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", go); };
  }, deps);
}

/** Asks each of these every so many seconds, and hands on what it said, or null when it could not say.
    Each by itself: one that is slow holds up no other, and is not asked again before it has answered. */
export function useAnswers<T>(seconds: number, asks: (() => Promise<T>)[], got: (i: number, answer: T | null) => void) {
  const waiting = useRef(new Set<number>());
  useEvery(seconds, () => asks.forEach((ask, i) => {
    if (waiting.current.has(i)) return;
    waiting.current.add(i);
    void ask().catch(error => { console.error(error); return null; }).then(answer => { waiting.current.delete(i); got(i, answer); });
  }), []);
}

/** What `load` gives, loaded again when `deps` change and every so many seconds. Until the new one is there it keeps the old. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = [], seconds = 120): T | undefined {
  const { fail } = useHere(), [value, setValue] = useState<T>(), turn = useRef(0);
  useEvery(seconds, () => {
    const mine = ++turn.current;
    load().then(v => { if (mine === turn.current) setValue(() => v); }, fail);
  }, deps);
  useEffect(() => () => { turn.current++; }, []);
  return value;
}
export type { Site };
