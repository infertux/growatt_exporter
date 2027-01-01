import type { InverterDriver } from "../core/types";

/** A meter on a wire, such as the one on the main grid supply. Not an inverter, but read the same way, so it is a
    driver too: loadPower is what goes through it, and `used` its kWh. It is not in the list an inverter picks from. */
export function meter(topic: string, prefix = "solar_"): InverterDriver {
  const of = (name: string) => `${prefix}meter_${name}{topic="${topic}"}`;
  return {
    id: "meter", name: "Meter", metrics: { loadPower: of("power"), gridVolts: of("volts"), amps: of("amps") }, energy: { used: of("energy") },
    heartbeat: `${prefix}message_total{topic="${topic}"}`, steady: true, readings: [], settings: [],
  };
}
