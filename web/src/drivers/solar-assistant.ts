import type { InverterDriver, Metric } from "../core/types";

/* Solar Assistant's MQTT topics, as mqtt-exporter turns them into metrics. Solar Assistant
   uses the same topics for every make of inverter, so a driver for one that is read through
   it, or through a bridge that copies it, starts from these and adds what is its own. */
export const solarAssistant = {
  metrics: {
    loadPower: "solar_load_power", loadPercent: "solar_load_percentage", loadApparent: "solar_load_apparent_power",
    solarPower: "solar_pv_power",
    gridPower: "solar_grid_power", gridVolts: "solar_grid_voltage", gridHz: "solar_grid_frequency",
    batteryPower: "solar_battery_power", batteryVolts: "solar_battery_voltage", batteryAmps: "solar_battery_current", batteryFromGrid: "solar_battery_power_from_ac",
    charge: "solar_state_of_charge", capacity: "solar_capacity",
    outputVolts: "solar_ac_output_voltage", outputHz: "solar_ac_output_frequency",
    temperature: "solar_temperature",
    offAt: "solar_shutdown_battery_capacity", toGridAt: "solar_to_grid_battery_capacity", backAt: "solar_back_to_battery_capacity",
    forecastPower: "solar_pv_power_predicted", forecastLeft: "solar_pv_energy_remaining_today",
  },
  energy: { used: "solar_load_energy", solar: "solar_pv_energy", grid: "solar_grid_energy_in", into: "solar_battery_energy_in", out: "solar_battery_energy_out" },
  parallelLabel: "topic",
  heartbeat: 'solar_message_total{topic="solar_assistant_inverter_1"}',
} satisfies Partial<InverterDriver>;

const each = (driver: InverterDriver, change: (metric: string) => string): InverterDriver => {
  const all = <T extends object>(list: T) => Object.fromEntries(Object.entries(list).map(([id, m]: [string, Metric]) => [id, typeof m === "string" ? change(m) : { ...m, metric: change(m.metric) }])) as T;
  return { ...driver, metrics: all(driver.metrics), energy: all(driver.energy) };
};

/** The driver for a site whose metrics or topics start with something else. */
export function renamed(driver: InverterDriver, { metrics = "solar_", topic = "solar_assistant" }: { metrics?: string; topic?: string } = {}): InverterDriver {
  if (![metrics, topic].every(x => /^\w+$/.test(x))) throw new Error("names may only have letters, digits and _.");
  const name = (m: string) => m.replace(/^solar_/, metrics);
  return { ...each(driver, name), heartbeat: driver.heartbeat && name(driver.heartbeat).replace('"solar_assistant_', `"${topic}_`) };
}

/** The driver for one of several inverters under the same topics. The first one's totals are in "total", the
    second's in "total_2". The weather forecast is for the place, so they share it. */
export function numbered(driver: InverterDriver, n: number, topic = "solar_assistant"): InverterDriver {
  if (!Number.isInteger(n) || n < 1) throw new Error("inverter is a number, from 1.");
  const mine = `{topic=~"${topic}_(${n === 1 ? "inverter_1|battery_1|total" : `inverter_${n}|battery_${n}|total_${n}`}|weather)"}`;
  return { ...each(driver, m => m + mine), heartbeat: driver.heartbeat?.replace(/_inverter_1"/, `_inverter_${n}"`) };
}
