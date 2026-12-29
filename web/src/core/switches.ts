import { useSyncExternalStore } from "react";

/* Each legend entry shows or hides its part of every chart with that legend. The
   choice is kept in this browser, as "legend:name". */
const read = (): string[] => { try { return JSON.parse(localStorage.getItem("off") ?? "[]"); } catch { return []; } };
let off = new Set(read());
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export function flip(legend: string, name: string) {
  const id = `${legend}:${name}`;
  off = new Set(off);
  if (!off.delete(id)) off.add(id);
  try { localStorage.setItem("off", JSON.stringify([...off])); } catch { /* private window: lasts until reload */ }
  listeners.forEach(f => f());
}
/** Whether a legend's entry is switched on. */
export function useSwitches() {
  const now = useSyncExternalStore(subscribe, () => off);
  return (legend: string | undefined, name: string) => !now.has(`${legend}:${name}`);
}
