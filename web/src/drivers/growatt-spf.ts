import type { InverterDriver } from "../core/types";
import { IDLE } from "../core/state";
import { solarAssistant } from "./solar-assistant";

/** Growatt SPF off-grid inverters, tested on an SPF 3000TL HVM-24. */
export const growattSpf: InverterDriver = {
  id: "growatt-spf",
  name: "Growatt SPF",
  ...solarAssistant,
  metrics: {
    ...solarAssistant.metrics,
    solarPower1: "solar_pv_power_1", solarVolts1: "solar_pv_voltage_1",
    solarPower2: "solar_pv_power_2", solarVolts2: "solar_pv_voltage_2",
    chargeAmps: "solar_max_charge_current", gridChargeAmps: "solar_max_grid_charge_current",
    absorptionVolts: "solar_battery_absorption_charge_voltage", floatVolts: "solar_battery_float_charge_voltage",
  },
  defaults: { offAt: 15, toGridAt: 20, backAt: 30 },
  readings: [
    ["Load", "{loadPower|W|0} ({loadPercent|%|0})"],
    ["Apparent load", "{loadApparent|VA|0}"],
    ["Output", "{outputVolts|V|1}, {outputHz|Hz|1}"],
    ["Grid", "{gridVolts|V|1}, {gridHz|Hz|1}"],
    ["Battery", "{batteryVolts|V|1}, {batteryAmps|A|1}"],
    ["Battery charging from grid", "{batteryFromGrid|W|0}"],
    ["Solar input 1", "{solarPower1|W|0}, {solarVolts1|V|1}"],
    ["Solar input 2", "{solarPower2|W|0}, {solarVolts2|V|1}"],
    ["Temperature", "{temperature|°C|1}"],
  ],
  settings: [
    ["Move to grid at", "{toGridAt|%|0}"],
    ["Back to battery at", "{backAt|%|0}"],
    ["Shut down at", "{offAt|%|0}"],
    ["Most charge current", "{chargeAmps|A|0}"],
    ["Most charge current from grid", "{gridChargeAmps|A|0}"],
    ["Absorption voltage", "{absorptionVolts|V|1}"],
    ["Float voltage", "{floatVolts|V|1}"],
    ["Battery size", "{capacity|kWh|1}"],
  ],
  settingsNote: "Settings can only be changed in Home Assistant, and there only the two priorities.",
  notes(s) {
    /* The inverter's mode is text, which a metrics store cannot hold, so this is read off the
       flows: above the back-to-battery level only Utility first leaves the house on the grid. */
    const back = s.readings.backAt;
    return s.gridUp && s.charge != null && back != null && s.charge > back && s.battery > -IDLE && s.grid > IDLE && s.grid > s.load / 2
      ? ["The grid is carrying the house although the battery is charged: the inverter is putting the grid first, as it can be set to for heavy loads."] : [];
  },
};
