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

/** The driver for a site whose metrics or topics start with something else. */
export function renamed(driver: InverterDriver, { metrics = "solar_", topic = "solar_assistant" }: { metrics?: string; topic?: string } = {}): InverterDriver {
  if (![metrics, topic].every(x => /^\w+$/.test(x))) throw new Error("names may only have letters, digits and _.");
  const name = (m: string) => m.replace(/^solar_/, metrics);
  const all = <T extends object>(list: T) => Object.fromEntries(Object.entries(list).map(([id, m]: [string, Metric]) => [id, typeof m === "string" ? name(m) : { ...m, metric: name(m.metric) }])) as T;
  return { ...driver, metrics: all(driver.metrics), energy: all(driver.energy), heartbeat: driver.heartbeat && name(driver.heartbeat).replace('"solar_assistant_', `"${topic}_`) };
}
