/* Changing an inverter's settings, through a small service on the site's own server. What can be
   changed, and to what, comes from there. The demo and a site without `control` have none. */

export interface Setting { name: string; /** null: not known, or a mode without a name. */ value: string | null; options?: string[]; min?: number; max?: number }
export interface Changeable { online: boolean; settings: Setting[] }
export interface ControlConfig {
  /** Gives the settings. Under it, /change says whether you are signed in, and takes a change. */
  url: string;
  /** Where to sign in. The page's own address is put after it. */
  signIn: string;
}

const LABELS: Record<string, string> = {
  output_source_priority: "Power source",
  charger_source_priority: "Charge the battery from",
  to_grid_battery_capacity: "Move to grid at",
  back_to_battery_capacity: "Back to battery at",
  shutdown_battery_capacity: "Switch off at",
};
export const labelOf = (name: string) => LABELS[name] ?? name.replaceAll("_", " ");

/** What a setting does, under its name. */
const HINTS: Record<string, string> = {
  output_source_priority: "What the house is fed from first, while there is a choice.",
  charger_source_priority: "Solar only keeps the grid out of the battery.",
  to_grid_battery_capacity: "At this charge the house moves from the battery to the grid, when there is one.",
  back_to_battery_capacity: "The battery has to fill up to this before it feeds the house again.",
  shutdown_battery_capacity: "With no grid, the inverter stops at this charge to protect the battery.",
};
export const hintOf = (name: string) => HINTS[name] ?? "";

const VALUES: Record<string, Record<string, string>> = {
  output_source_priority: { "Solar/Battery/Utility": "Solar, battery, then grid", "Utility first": "Grid first" },
  charger_source_priority: { "Utility first": "Grid first", "Solar and utility simultaneously": "Solar and grid together" },
};
export const shown = ({ name, options }: Setting, value: string | null) => value == null ? "Not known" : options ? VALUES[name]?.[value] ?? value : `${value}%`;

/** What to think of before saying yes. */
export function warning(name: string, value: string): string {
  switch (name) {
    case "output_source_priority": return "The power can cut out for a moment when this changes. It has restarted computers before.";
    case "charger_source_priority": return value === "Solar only" ? "The grid will not charge the battery, not even when it is nearly empty." : "";
    case "shutdown_battery_capacity": return "With no grid, everything on this inverter loses power at this charge.";
    default: return "";
  }
}

/** Whether `value` can be sent: another one than now, and in range. */
export function usable({ value: now, options, min = 0, max = 100 }: Setting, value: string): boolean {
  return value !== now && (options ? options.includes(value) : /^\d{1,3}$/.test(value) && +value >= min && +value <= max);
}

/** The server's reason with the names used on the page. */
export const plain = (reason: string) => Object.entries(LABELS).reduce((text, [name, label]) => text.replaceAll(name, `“${label}”`), reason);

export class SignedOut extends Error {}

export async function ask(url: string, init?: RequestInit) {
  const r = await fetch(url, { cache: "no-store", ...init });
  if (r.status === 401) throw new SignedOut("Sign in first.");
  const body = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (!r.ok) throw new Error(typeof body?.error === "string" ? plain(body.error) : `The server answered ${r.status}.`);
  return body;
}

export const readChangeable = async ({ url }: ControlConfig, inverter: number) => ((await ask(url))?.inverters as Record<string, Changeable> | undefined)?.[inverter] ?? null;
export const signedIn = ({ url }: ControlConfig) => ask(`${url}/change`).then(() => true, error => { if (error instanceof SignedOut) return false; throw error; });
/** Returns once the inverter itself reports the new value, which takes up to a minute. */
export const change = ({ url }: ControlConfig, inverter: number, setting: string, value: string) =>
  ask(`${url}/change`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inverter, setting, value }) });
