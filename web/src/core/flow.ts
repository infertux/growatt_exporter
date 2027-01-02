/* Automations as decisions: a question with a yes and a no, each leading to another question or to
   something to do. This only works out what a flow would do. Nothing here can change an inverter.
   A flow is plain JSON and names no make of inverter. The site's server runs the same ones by the same
   rules, so a change here belongs there too: see README, Automations. */
import type { IconName } from "../components/icons";
import { labelOf, shown } from "./control";
import type { Clock } from "./time";
import { DAY, HM, sun } from "./time";
import type { Colour } from "./types";

export type Signal = "charge" | "solarPower" | "loadPower" | "gridVolts" | "mainVolts" | "mainPower" | "heavyPower" | "hour" | "daylight" | "solarLeft" | "solarTomorrow";
/** What is known at one moment. One that is missing is not known: a flow that needs it then does nothing. */
export type Values = Partial<Record<Signal, number>>;
export interface Check { id: string; ask: Signal; op: "above" | "below"; value: number; yes: Step; no: Step }
export interface Act { id: string; do: "nothing" | "alert" | "set"; /** For an alert. */ text?: string; /** For set. */ setting?: string; to?: string }
export type Step = Check | Act;
export interface Flow {
  id: string; name: string;
  /** "each" inverter by itself, or the id of one. */
  scope: string;
  /** Minutes the answer has to stay the same before it counts, so that a kettle does not set it off. */
  wait: number;
  /** Whether the server runs it. */
  on?: boolean;
  root: Step;
}
export const isCheck = (s: Step): s is Check => "ask" in s;

interface About { name: string; unit: string; icon: IconName; colour: Colour; max: number; step: number; house?: boolean }
export const SIGNALS: Record<Signal, About> = {
  charge: { name: "Battery", unit: "%", icon: "battery", colour: "battery", max: 100, step: 1 },
  solarPower: { name: "Solar", unit: " W", icon: "solar", colour: "solar", max: 5000, step: 50 },
  solarLeft: { name: "Solar still expected today", unit: " kWh", icon: "solar", colour: "solar", max: 30, step: .5 },
  solarTomorrow: { name: "Solar expected tomorrow", unit: " kWh", icon: "solar", colour: "solar", max: 30, step: .5 },
  loadPower: { name: "Load", unit: " W", icon: "house", colour: "house", max: 5000, step: 50 },
  gridVolts: { name: "Grid at the inverter", unit: " V", icon: "grid", colour: "grid", max: 260, step: 5 },
  mainVolts: { name: "Main grid", unit: " V", icon: "grid", colour: "grid", max: 260, step: 5, house: true },
  mainPower: { name: "Main grid use", unit: " W", icon: "plug", colour: "grid", max: 10000, step: 100, house: true },
  heavyPower: { name: "Cookers and showers", unit: " W", icon: "shower", colour: "house", max: 10000, step: 100, house: true },
  hour: { name: "Time", unit: "", icon: "clock", colour: "ink-2", max: 24, step: .5, house: true },
  daylight: { name: "Sun", unit: "", icon: "solar", colour: "solar", max: 1, step: 1, house: true },
};
export function say(signal: Signal, value: number | undefined): string {
  if (value == null) return "Not known";
  if (signal === "daylight") return value ? "Up" : "Down";
  if (signal === "hour") { const m = Math.round(value * 60); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; }
  const { unit } = SIGNALS[signal];
  return `${unit === " kWh" ? +value.toFixed(1) : Math.round(value).toLocaleString("en")}${unit}`;
}
export function question({ ask, op, value }: Check): string {
  if (ask === "daylight") return "Is the sun up?";
  return `${SIGNALS[ask].name} ${ask === "hour" ? op === "above" ? "after" : "before" : op} ${say(ask, value)}?`;
}

/** The settings a flow can ask for, with words every make understands. */
export const TARGETS: Record<string, string[] | null> = {
  output_source_priority: ["Solar/Battery/Utility", "Solar first", "Utility first"],
  charger_source_priority: ["Solar only", "Solar first", "Solar and utility simultaneously"],
  to_grid_battery_capacity: null, back_to_battery_capacity: null,
};
export const targetText = (setting: string, to: string) => shown({ name: setting, value: to, options: TARGETS[setting] ?? undefined }, to);
export const doing = (act: Act) => act.do === "nothing" ? "Do nothing" : act.do === "alert" ? "Send an alert" : labelOf(act.setting ?? "");
export const detail = (act: Act) => act.do === "nothing" ? "" : act.do === "alert" ? act.text || "No message yet" : targetText(act.setting ?? "", act.to ?? "");
export const actText = (act: Act) => [doing(act), detail(act)].filter(Boolean).join(": ");

/** The question's answer, or null when its reading is not known. */
export function answer({ ask, op, value }: Check, values: Values): boolean | null {
  const now = values[ask];
  return now == null ? null : ask === "daylight" ? now > 0 : op === "above" ? now >= value : now < value;
}
/** The way through: every question on it with its answer, and where it ends. No end: a reading was missing. */
export function walk(root: Step, values: Values): { answers: Map<string, boolean | null>; end: Act | null } {
  const answers = new Map<string, boolean | null>();
  for (let step = root; ; ) {
    if (!isCheck(step)) return { answers, end: step };
    const yes = answer(step, values);
    answers.set(step.id, yes);
    if (yes == null) return { answers, end: null };
    step = yes ? step.yes : step.no;
  }
}

export interface Moment { at: number; values: Values }
export interface Happening { at: number; act: Act }
/** What a flow would have done over these moments, in order: each time it settled on something else to do.
    What it was already doing at the start does not count, as it began before that. */
export function replay(flow: Flow, moments: Moment[]): { ends: (Act | null)[]; happened: Happening[] } {
  const ends = moments.map(m => walk(flow.root, m.values).end), happened: Happening[] = [];
  let settled: string | null = null, since = 0, known = false;
  const asked = new Map<string, string>();
  ends.forEach((end, i) => {
    if (i === 0 || end?.id !== ends[i - 1]?.id) since = i;
    if (!end || end.id === settled || moments[i]!.at - moments[since]!.at < flow.wait * 60) return;
    // Asking again for what it asked for last changes nothing.
    const again = end.do === "set" && asked.get(end.setting!) === end.to;
    if (end.do === "set") asked.set(end.setting!, end.to!);
    if (known && end.do !== "nothing" && !again) happened.push({ at: moments[i]!.at, act: end });
    settled = end.id; known = true;
  });
  return { ends, happened };
}

export function timeValues(clock: Clock, at: number, place?: [number, number]): Values {
  const [h, m] = clock.format(at, { ...HM, hourCycle: "h23" }).split(":").map(Number), day = place && sun(clock.midnight(at) + DAY / 2, place);
  return { hour: h! + m! / 60, ...(day && { daylight: at >= day[0] && at < day[1] ? 1 : 0 }) };
}

/* ---- changing one ---- */
export const fresh = () => Math.random().toString(36).slice(2, 9);
export const idle = (): Act => ({ id: fresh(), do: "nothing" });
export function swap(root: Step, id: string, by: (step: Step) => Step): Step {
  if (root.id === id) return by(root);
  return isCheck(root) ? { ...root, yes: swap(root.yes, id, by), no: swap(root.no, id, by) } : root;
}
export function find(root: Step, id: string | null): Step | null {
  return root.id === id ? root : isCheck(root) ? find(root.yes, id) ?? find(root.no, id) : null;
}
/** In the order they are drawn. */
export const steps = (root: Step): Step[] => isCheck(root) ? [root, ...steps(root.yes), ...steps(root.no)] : [root];

function soundStep(s: unknown, ids: Set<string>, depth = 0): s is Step {
  const x = s as (Partial<Check> & Partial<Act>) | null;
  if (!x || typeof x !== "object" || typeof x.id !== "string" || ids.has(x.id) || depth > 8) return false;
  ids.add(x.id);
  if (x.ask !== undefined) return x.ask in SIGNALS && (x.op === "above" || x.op === "below") && Number.isFinite(x.value) && soundStep(x.yes, ids, depth + 1) && soundStep(x.no, ids, depth + 1);
  return x.do === "nothing" || x.do === "alert" && typeof x.text === "string" || x.do === "set" && typeof x.setting === "string" && x.setting in TARGETS && typeof x.to === "string";
}
/** What was kept in the browser, or null when it is not a list of flows. */
export function readFlows(text: string | null): Flow[] | null {
  try {
    const list = JSON.parse(text ?? "null") as Flow[] | null;
    return Array.isArray(list) && list.every(f => typeof f?.id === "string" && typeof f.name === "string" && typeof f.scope === "string" && Number.isFinite(f.wait) && (f.on === undefined || typeof f.on === "boolean") && soundStep(f.root, new Set())) ? list : null;
  } catch { return null; }
}

/** A flow for one setting of one inverter, from what it is now. It changes nothing until you say what else it should be. */
export const automate = (setting: string, now: string, scope: string, charge: number): Flow => ({
  id: fresh(), name: `${labelOf(setting)}, by battery`, scope, wait: 10, on: false,
  root: { id: fresh(), ask: "charge", op: "below", value: charge, yes: { id: fresh(), do: "set", setting, to: now }, no: { id: fresh(), do: "set", setting, to: now } },
});

/** For the demo, to start from. */
export const EXAMPLES: Flow[] = [
  { id: "low", name: "Look after a low battery", scope: "each", wait: 10, root:
    { id: "a", ask: "charge", op: "below", value: 35,
      yes: { id: "b", ask: "mainVolts", op: "above", value: 200,
        yes: { id: "c", do: "set", setting: "charger_source_priority", to: "Solar and utility simultaneously" },
        no: { id: "d", do: "alert", text: "The battery is low and the grid is no help. Switch something off." } },
      no: { id: "e", ask: "charge", op: "above", value: 60,
        yes: { id: "f", do: "set", setting: "charger_source_priority", to: "Solar only" },
        no: { id: "g", do: "nothing" } } } },
  { id: "heavy", name: "Let the grid carry heavy loads", scope: "each", wait: 5, root:
    { id: "a", ask: "loadPower", op: "above", value: 900,
      yes: { id: "b", ask: "gridVolts", op: "above", value: 210,
        yes: { id: "c", do: "set", setting: "output_source_priority", to: "Utility first" },
        no: { id: "d", do: "nothing" } },
      no: { id: "e", ask: "loadPower", op: "below", value: 600,
        yes: { id: "f", do: "set", setting: "output_source_priority", to: "Solar/Battery/Utility" },
        no: { id: "g", do: "nothing" } } } },
  { id: "spare", name: "Tell me when there is sun to spare", scope: "each", wait: 15, root:
    { id: "a", ask: "daylight", op: "above", value: 1,
      yes: { id: "b", ask: "charge", op: "above", value: 90,
        yes: { id: "c", do: "alert", text: "The battery is nearly full. A good time for the washing machine." },
        no: { id: "d", do: "nothing" } },
      no: { id: "e", ask: "charge", op: "below", value: 40,
        yes: { id: "f", do: "alert", text: "The sun is down and the battery is already below 40%." },
        no: { id: "g", do: "nothing" } } } },
];