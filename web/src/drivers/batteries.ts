import type { BatteryDriver } from "../core/types";

/** Metrics named battery_pack_*, with the labels pack, cell and sensor. */
const batteryPack: BatteryDriver = {
  id: "battery-pack",
  up: "battery_pack_up",
  metrics: {
    charge: "battery_pack_state_of_charge", amps: "battery_pack_current", volts: "battery_pack_voltage", watts: "battery_pack_power",
    cycles: "battery_pack_cycles", leftAh: "battery_pack_remaining_ah", fullAh: "battery_pack_full_ah",
  },
  cellVolts: "battery_pack_cell_voltage",
  temperature: "battery_pack_temperature",
  labels: { pack: "pack", cell: "cell" },
  owner: { metric: "battery_pack_info", inverter: "inverter" },
};

export const batteryDrivers: BatteryDriver[] = [batteryPack];
