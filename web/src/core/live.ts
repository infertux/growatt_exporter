import type { System } from "./config";
import { chargeOf } from "./format";
import { describe, levelsOf, toState, withDefaults } from "./state";
import type { Live } from "./system";

/** An inverter's latest readings, and what they mean. */
export async function readLive({ source, driver, config, gridVolts }: System): Promise<Live> {
  const [raw, steady] = await Promise.all([source.latest(), source.average("batteryPower", 900)]);
  const latest = withDefaults(raw, driver.defaults, config.defaults);
  const state = raw.readings.loadPower != null ? toState(latest.readings, steady, gridVolts.out) : null;
  const d = state && describe(state, driver, gridVolts.low);
  const stopped = latest.stopped, before = d && `The last ones said: ${d.headline.toLowerCase()}${state.charge == null ? "" : `, battery at ${chargeOf(state)}`}.`;
  return { latest, state, levels: levelsOf(driver, latest.readings), next: stopped ? null : d?.next ?? null, idle: stopped || !d || d.idle,
    headline: !d ? "No readings" : stopped ? "Readings have stopped" : d.headline,
    why: !d ? "Nothing has arrived in the last few minutes." : stopped ? [before, config.stoppedHint].filter(Boolean).join(" ") : d.why };
}

/** The same, knowing what the meter on the main grid says. */
export function withMain(live: Live, main: Live | null | undefined): Live {
  if (!live.state || live.state.gridUp || live.latest.stopped || !main?.state?.gridUp || main.latest.stopped) return live;
  return { ...live, noInput: true, why: live.why.replace("The grid is out.", "The grid is on, but none of it reaches this inverter.") };
}
