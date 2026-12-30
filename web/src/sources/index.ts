import type { Clock } from "../core/time";
import type { BatteryDriver, InverterDriver, Source, SourceConfig } from "../core/types";
import { demo } from "./demo";
import { victoriaMetrics } from "./victoria-metrics";

export interface SourceContext {
  /** The "source" of the system in config.json. */
  options: SourceConfig;
  driver: InverterDriver;
  batteries: BatteryDriver | null;
  /** Add up inverters in parallel. */
  parallel?: boolean;
  /** Which of several inverters it is. The driver's metrics already say so; the batteries' do not. */
  inverter?: number;
  clock: Clock;
  /** Volts below which the grid is out, and % from which the battery is full. */
  outVolts: number;
  fullAt: number;
}
export interface SourceKind { id: string; make(context: SourceContext): Source }

/** Every kind of place readings can come from. config.json picks one by its id. */
export const sources: SourceKind[] = [victoriaMetrics, demo];
