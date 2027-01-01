import { IDLE } from "./state";
import type { State } from "./types";

const list = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join("");

/** What the whole house runs on, in words. `parts` are the inverters that are reporting, and `main` is the meter on the grid supply. */
export function describeHouse(parts: State[], main: State | null): string {
  if (!parts.length) return "No inverter is reporting";
  const sum = (of: (s: State) => number) => parts.reduce((a, p) => a + of(p), 0);
  const from = [sum(s => s.solar) > IDLE && "solar", parts.some(p => p.battery < -IDLE) && "battery", (main && main.gridUp ? main.load : sum(s => s.grid)) > IDLE && "grid"].filter(Boolean) as string[];
  return from.length ? `The house is running on ${list(from)}` : parts.some(p => p.load > IDLE) ? "The house has power" : "The house is using almost nothing";
}
