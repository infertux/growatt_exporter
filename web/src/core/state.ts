import type { Colour, InverterDriver, Latest, Level, Readings, State } from "./types";

/** Flows this small are noise, in watts. */
export const IDLE = 20;

export function toState(readings: Readings, steady: number | null, outVolts: number): State {
  const battery = readings.batteryPower ?? 0, volts = readings.gridVolts ?? null;
  return {
    solar: readings.solarPower ?? 0, load: readings.loadPower ?? 0, grid: readings.gridPower ?? 0,
    // Fall back to this instant when the average points the other way, as just after the battery turns round.
    battery, rate: steady != null && Math.abs(steady) > IDLE && steady * battery > 0 ? steady : battery,
    charge: readings.charge ?? null,
    gridVolts: volts, gridUp: volts == null || volts > outVolts, outputVolts: readings.outputVolts ?? null, readings,
  };
}

export function levelsOf(driver: InverterDriver, readings: Readings): Level[] {
  const known: { name: string; at?: number; colour: Colour }[] = [
    { name: "Power goes off", at: readings.offAt, colour: "bad" },
    { name: "Moves to grid", at: readings.toGridAt, colour: "grid" },
    { name: "Back to battery", at: readings.backAt, colour: "ink" },
  ];
  return (driver.levels?.(readings) ?? known.filter((l): l is Level => l.at != null)).sort((a, b) => a.at - b.at);
}

/** The battery's next change: in how many hours, at what charge, and what happens. */
export interface Next { hours: number; to: number; what: string }
export interface Description { headline: string; why: string; idle: boolean; next: Next | null }

export function describe(s: State, driver: InverterDriver, lowVolts: number): Description {
  const { offAt, toGridAt, backAt, capacity } = s.readings;
  const from = [s.solar > IDLE && "solar", s.battery < -IDLE && "battery", s.grid > IDLE && "grid"].filter(Boolean) as string[];
  // Load with no supply: the driver does not report where it comes from.
  const idle = !from.length && s.load <= IDLE;
  let headline = from.length ? `Running on ${from.length > 2 ? `${from.slice(0, -1).join(", ")} and ${from.at(-1)}` : from.join(" and ")}` : s.load > IDLE ? "The house has power" : "Nothing is running through the inverter";
  if (from.length && s.battery > IDLE) headline += ", charging the battery";

  let next: Next | null = null;
  if (s.charge != null && capacity) {
    const charge = s.charge, reach = (to: number) => (to - charge) / 100 * capacity * 1000 / s.rate, floor = s.gridUp ? toGridAt : offAt;
    if (s.battery > IDLE && charge < 99) next = { hours: reach(100), to: 100, what: "Full" };
    else if (s.battery < -IDLE && floor != null && charge > floor) next = { hours: reach(floor), to: floor, what: s.gridUp ? "Moves to grid" : "Power goes off" };
  }

  const why: string[] = [];
  if (!s.gridUp) why.push("The grid is out.");
  if (s.gridUp && s.grid > IDLE && s.charge != null && backAt != null && s.charge < backAt) why.push(`The house can go back to the battery at ${backAt}%.`);
  why.push(...driver.notes?.(s) ?? []);
  // No load at all on a live output is not an idle house: the fridge never stops.
  if (idle && s.outputVolts != null) why.push(s.outputVolts > 50
    ? `Its output is on at ${Math.round(s.outputVolts)} V but carries no load, so the house is switched off at the inverter or fed past it, as by a bypass or changeover switch. Solar and battery go unused until it is back.`
    : "Its output is off.");
  if (s.gridUp && s.gridVolts != null && s.gridVolts < lowVolts) why.push(`Grid voltage is low, ${Math.round(s.gridVolts)} V.`);
  return { headline, why: why.join(" "), idle, next };
}

export const withDefaults = (latest: Latest, ...defaults: (Readings | undefined)[]): Latest =>
  ({ ...latest, readings: Object.assign({}, ...defaults, latest.readings) });
