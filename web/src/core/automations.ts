/* The automations of a site whose server runs them: the same service that changes the settings keeps them,
   decides on them by the rules of flow.ts, and says what they did. */
import { ask, type ControlConfig } from "./control";
import { readFlows, type Flow } from "./flow";
import type { System } from "./config";

/** Something one of them did, or could not do. */
export interface Done { at: number; flow: string; inverter: number; do: "set" | "alert"; setting?: string; to?: string; was?: string | null; text?: string; ok: boolean; error?: string }
/** version: has to be the same when they are saved, or someone else changed them meanwhile. */
export interface Kept { version: number; flows: Flow[]; log: Done[] }

/* The server knows inverters by number, the page by the id of their system. "#3" is one this page does not show. */
const toPage = (scope: unknown, systems: System[]) => typeof scope === "number" ? systems.find(s => s.config.inverter === scope)?.config.id ?? `#${scope}` : scope;
const toServer = (scope: string, systems: System[]) => scope === "each" ? scope : scope.startsWith("#") ? +scope.slice(1) : systems.find(s => s.config.id === scope)?.config.inverter;

export function understand(found: unknown, systems: System[]): Kept | null {
  const kept = found as { version: number; flows: { scope: unknown }[]; log: Done[] } | undefined;
  if (!kept || !Array.isArray(kept.flows)) return null;
  const flows = readFlows(JSON.stringify(kept.flows.map(f => ({ ...f, scope: toPage(f.scope, systems) }))));
  return flows && { version: kept.version, flows, log: kept.log };
}
export const prepared = (flows: Flow[], systems: System[]) => flows.map(f => ({ ...f, scope: toServer(f.scope, systems) }));

/** null: this site's service does not have them yet. */
export const readAutomations = async ({ url }: ControlConfig, systems: System[]) => understand((await ask(url))?.automations, systems);
export async function saveAutomations({ url }: ControlConfig, version: number, flows: Flow[], systems: System[]): Promise<Kept> {
  const body = await ask(`${url}/change`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ automations: { version, flows: prepared(flows, systems) } }) });
  const kept = understand(body?.automations, systems);
  if (!kept) throw new Error("The server's answer is not understood. Load the page again.");
  return kept;
}