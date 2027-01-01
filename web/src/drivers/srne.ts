import type { InverterDriver } from "../core/types";
import { solarAssistant } from "./solar-assistant";

/** SRNE inverters (HF, HT, HFP, HEV, HESP) read through Solar Assistant, or reader/inverter_bridge.py
    with --make srne. Tried on an HF2440S130-H, with the reader. Through Solar Assistant it is not: a row
    that stays at – on the Inverter page has another name there. */
export const srne: InverterDriver = {
  id: "srne",
  name: "SRNE",
  ...solarAssistant,
  metrics: { ...solarAssistant.metrics, chargeTenths: "solar_state_of_charge_estimate" },
  readings: [
    ["Load", "{loadPower|W|0} ({loadPercent|%|0})"],
    ["Apparent load", "{loadApparent|VA|0}"],
    ["Output", "{outputVolts|V|1}, {outputHz|Hz|1}"],
    ["Solar", "{solarPower|W|0}"],
    ["Grid", "{gridPower|W|0}, {gridVolts|V|1}, {gridHz|Hz|1}"],
    ["Battery", "{batteryVolts|V|1}, {batteryAmps|A|1}"],
    ["Temperature", "{temperature|°C|1}"],
  ],
  /* No defaults: where it changes over depends on how it was set up. Until it reports these, a site
     can give them in config.json, and the battery bar then marks them. */
  settings: [
    ["Move to grid at", "{toGridAt|%|0}"],
    ["Back to battery at", "{backAt|%|0}"],
    ["Shut down at", "{offAt|%|0}"],
    ["Battery size", "{capacity|kWh|1}"],
  ],
};
