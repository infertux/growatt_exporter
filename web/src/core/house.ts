import { W, hours } from "./format";
import { IDLE, type Next } from "./state";
import type { State } from "./types";

/** One inverter that is reporting. */
export interface Part { name: string; state: State; next: Next | null }
const list = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join("");

/** The whole house in words: what it runs on, who carries it, how the batteries stand and whether the grid is on.
    `main` is the meter on the grid supply, and `part` what it says goes past the inverters. */
export function describeHouse(parts: Part[], main: State | null, part: { name: string; watts: number } | null): { headline: string; says: string } {
  if (!parts.length) return { headline: "No inverter is reporting", says: main ? `The main grid is ${main.gridUp ? "on" : "out"}.` : "" };
  const sum = (of: (s: State) => number) => parts.reduce((a, p) => a + of(p.state), 0), heavy = part && part.watts > IDLE ? part : null;
  const from = [sum(s => s.solar) > IDLE && "solar", parts.some(p => p.state.battery < -IDLE) && "battery", (main && main.gridUp ? main.load : sum(s => s.grid)) > IDLE && "grid"].filter(Boolean) as string[];
  const carry = parts.filter(p => p.state.load > IDLE), filling = parts.filter(p => p.state.battery > IDLE).map(p => p.name);
  const headline = from.length ? `The house is running on ${list(from)}` : carry.length ? "The house has power" : "The house is using almost nothing";

  const says: string[] = [];
  if (carry.length) says.push(`${list(carry.map(p => `${p.name} carries ${W(p.state.load)}`))}.`);
  if (heavy) says.push(`${heavy.name}: ${W(heavy.watts)}, straight from the grid.`);
  if (filling.length) says.push(`${list(filling)} ${filling.length > 1 ? "are" : "is"} charging.`);
  // Only the one that runs down first: the rest is on the cards.
  const soonest = parts.filter(p => p.next && p.state.battery < -IDLE).sort((a, b) => a.next!.hours - b.next!.hours)[0];
  if (soonest) says.push(`${soonest.name}'s battery is at ${soonest.state.charge}%, and ${soonest.next!.what === "Moves to grid" ? "moves to the grid" : "its power goes off"} in about ${hours(soonest.next!.hours)}.`);
  if (main) says.push(`The main grid is ${main.gridUp ? "on" : "out"}.`);
  else if (parts.every(p => !p.state.gridUp)) says.push("The grid is out.");
  return { headline, says: says.join(" ") };
}
