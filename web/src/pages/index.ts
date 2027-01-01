import type { ComponentType } from "react";
import type { Site, System } from "../core";
import { Automations } from "./Automations";
import { Batteries } from "./Batteries";
import { Charts } from "./Charts";
import { Inverter } from "./Inverter";
import { Now } from "./Now";
import { Settings, changeable } from "./Settings";
import { Totals } from "./Totals";

export interface Page {
  /** In the address, after the #. */
  id: string;
  title: string;
  View: ComponentType;
  /** Whether this inverter has it. Left out: yes. */
  shown?(system: System, site: Site): boolean;
}

/** Every page, in the order of the tabs. config.json can pick from them. */
export const pages: Page[] = [
  { id: "now", title: "Now", View: Now },
  { id: "charts", title: "Charts", View: Charts },
  { id: "totals", title: "Totals", View: Totals },
  { id: "batteries", title: "Batteries", View: Batteries, shown: s => s.batteries != null },
  { id: "inverter", title: "Inverter", View: Inverter },
  { id: "settings", title: "Settings", View: Settings, shown: (system, site) => changeable(site, system) },
  { id: "automations", title: "Automations", View: Automations },
];
