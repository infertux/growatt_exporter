import type { ControlConfig } from "./control";

/* The vocabulary everything else speaks. Pages know these names only; a driver says
   where an inverter keeps each of them, and a source fetches them. */

/** Seconds since 1970, and a value. */
export type Point = [at: number, value: number];
export interface Span { t0: number; t1: number; step: number }

/** What the pages understand. A driver leaves out what its inverter does not report. */
export type CoreReading =
  | "loadPower"        // W the house uses. The one reading no driver can do without.
  | "solarPower"       // W from the panels
  | "gridPower"        // W taken from the grid
  | "gridVolts"        // V; how a power cut is seen
  | "batteryPower"     // W, above zero while charging
  | "charge"           // % the battery is full
  | "chargeTenths"     // the same with a decimal, when it is known
  | "outputVolts"      // V on the inverter's output
  | "temperature"      // °C of the inverter
  | "capacity"         // kWh the battery holds
  | "offAt"            // % at which the inverter switches off
  | "toGridAt"         // % at which the house moves to the grid
  | "backAt"           // % at which it moves back to the battery
  | "batteryVolts" | "batteryAmps"   // compared with the batteries' own readings
  | "forecastPower"    // W a forecast expects now
  | "forecastLeft";    // kWh a forecast still expects today
/** Any other name works too, in a driver's facts and notes. */
export type Reading = CoreReading | (string & {});
export type Readings = Partial<Record<Reading, number>>;

/** What inverters working in parallel each carry a part of. The rest, such as volts, they share. */
export const ADDED: ReadonlySet<Reading> = new Set(["loadPower", "loadApparent", "solarPower", "solarPower1", "solarPower2", "gridPower", "batteryPower", "fromBattery", "intoBattery", "batteryAmps", "batteryFromGrid"]);

/** The two ways of batteryPower, each its own reading that is never below zero: people should not have to know what a
    minus means. A source makes them from batteryPower, by these signs, before it averages. */
export const WAYS: Partial<Record<Reading, 1 | -1>> = { fromBattery: -1, intoBattery: 1 };
/** Whether this inverter reports it. */
export const reports = (driver: InverterDriver, id: Reading) => driver.metrics[WAYS[id] ? "batteryPower" : id] != null;

/** Counters in kWh that only go up, or restart from 0. */
export const ENERGIES = ["used", "solar", "grid", "into", "out"] as const;
export type Energy = (typeof ENERGIES)[number];
export type Energies = Partial<Record<Energy, number>>;

/** The colours in styles.css. */
export type Colour = "house" | "solar" | "grid" | "battery" | "battery-2" | "bad" | "good" | "ink" | "ink-2" | "panel" | "axis" | "line";

/** A series in the store: its name, with labels if it needs them, and what to multiply it by. */
export type Metric = string | { metric: string; scale: number };

/** A row on the Inverter page: a label, and text with readings in it as {name|unit|decimals}. */
export type Fact = [label: string, text: string];

/** A charge at which the inverter does something, marked on the battery bar. */
export interface Level { name: string; at: number; colour: Colour }

/** One kind of inverter. See docs/adding-an-inverter.md. */
export interface InverterDriver {
  id: string;
  name: string;
  metrics: { loadPower: Metric } & Partial<Record<Reading, Metric>>;
  energy: Partial<Record<Energy, Metric>>;
  /** A counter that rises with every message. When it stops, the readings are old even if the store still repeats them. */
  heartbeat?: string;
  /** Its load can stay the same for hours and be real, as on a wire that is mostly idle. Only the heartbeat then says that readings are old. */
  steady?: boolean;
  /** The label that tells inverters in parallel apart. */
  parallelLabel?: string;
  /** Used until the inverter reports its own. */
  defaults?: Readings;
  readings: Fact[];
  settings: Fact[];
  settingsNote?: string;
  /** Left out: made from offAt, toGridAt and backAt. */
  levels?(readings: Readings): Level[];
  /** Sentences about a state worth explaining, shown above the page. */
  notes?(state: State): string[];
}

/** What a battery's own electronics report, by pack. */
export interface BatteryDriver {
  id: string;
  /** 1 while the pack answers. */
  up: string;
  metrics: Record<PackReading, string>;
  cellVolts: string;
  temperature: string;
  labels: { pack: string; cell: string };
  /** Says which inverter each pack is on, in the label `inverter`. */
  owner?: { metric: string; inverter: string };
}
export type PackReading = "charge" | "amps" | "volts" | "watts" | "cycles" | "leftAh" | "fullAh";
export interface Pack { id: string; up: boolean; values: Partial<Record<PackReading, number>>; cells: number[]; temperatures: number[] }

export interface Latest { readings: Readings; age: number | null; stopped: boolean }

/** Where readings come from. To read something other than VictoriaMetrics, write one of these. */
export interface Source {
  latest(): Promise<Latest>;
  /** Averages, one per step. Answers the two in WAYS too. A point stands at the end of its step. Stretches that are no real reading are left out. */
  series(id: Reading, span: Span): Promise<Point[]>;
  average(id: Reading, seconds: number, at?: number): Promise<number | null>;
  /** The highest value over the seconds before `at`, and when it was. */
  peak(id: Reading, seconds: number, at: number): Promise<Point | null>;
  /** kWh added over the seconds before `at`. */
  energy(seconds: number, at: number): Promise<Energies>;
  energySteps(span: Span): Promise<Partial<Record<Energy, Point[]>>>;
  /** Steps in which the grid was out for a moment or more. */
  outageSteps(span: Span): Promise<number[]>;
  /** The latest outage in the 30 days before `at`. No start: it began before that. */
  lastOutage(at: number): Promise<{ start: number | null; end: number } | null>;
  /** When the battery got full in the seconds before `at`, and when it first was full, which it may still have been from before. */
  full(seconds: number, at: number): Promise<{ got: number | null; was: number | null }>;
  /** The same questions for whole days, each given by the moment it ends. */
  days(ends: number[]): Promise<Days>;
  outageHours(ends: number[]): Promise<Map<number, number>>;
  packs(): Promise<Pack[]>;
  /** Five-minute averages, by pack. */
  packAverages(): Promise<Record<string, Pack["values"]>>;
  packSeries(pack: string, id: PackReading, span: Span): Promise<Point[]>;
}
/** Every map is by the end of the day. */
export interface Days {
  energy: Record<Energy, Map<number, number>>;
  peak: Map<number, number>;
  got: Map<number, number>;
  was: Set<number>;
  /** Days with too few real readings to add up. */
  unusable: Set<number>;
}

/** The moment, worked out from the readings. */
export interface State {
  solar: number; load: number; grid: number;
  /** Above zero while charging. `rate` is steadier: the average of 15 minutes. */
  battery: number; rate: number;
  /** null on a system without a battery. */
  charge: number | null;
  gridVolts: number | null; gridUp: boolean; outputVolts: number | null;
  readings: Readings;
}

/* ---- config.json ---- */
export interface SourceConfig {
  type: string;
  /** Labels that pick this system out of a store that holds several, such as {"site": "workshop"}. "" is: without that label. */
  match?: Record<string, string>;
  [option: string]: unknown;
}
export interface SystemConfig {
  id: string;
  name: string;
  /** An id from src/drivers. */
  driver: string;
  source: SourceConfig;
  /** Which inverter this is, from 1, when several publish under the same topics as inverter_1, inverter_2 and so on.
      Each then has an entry here, and is shown by itself. */
  inverter?: number;
  /** Several inverters work in parallel here and are read as one: their power is added up. */
  parallel?: boolean;
  /** An id from src/drivers/batteries.ts, when the batteries are read by themselves. */
  batteries?: string;
  /** First full day of readings, as 2026-07-09. Left out: 60 days ago. */
  since?: string;
  /** % from which the battery counts as full. */
  fullAt?: number;
  /** Below `out` the grid is out, below `low` it is weak. */
  gridVolts?: { out: number; low: number };
  /** Spans whose times of day are wrong, from the first day up to the last: [["2026-09-11", "2026-11-30"]]. */
  wrongClock?: [string, string][];
  /** Stand in for readings the inverter does not give, such as {"capacity": 5.1}. */
  defaults?: Readings;
  /** What the metrics and topics start with, when not as Solar Assistant's: {"metrics": "solar_", "topic": "solar_assistant"}. */
  names?: { metrics?: string; topic?: string };
  /** Said under the settings on the Inverter page, in place of the driver's own note. "" is: nothing. */
  settingsNote?: string;
  /** Said under the settings that can be changed here. */
  controlNote?: string;
  /** What to look at when the readings stop. */
  stoppedHint?: string;
  /** Extra panels on the Inverter page. A value that starts with https:// is a link. */
  connect?: { title: string; facts: { label: string; value: string; code?: boolean }[]; note?: string }[];
  /** Said under the table on the Totals page. */
  totalsNote?: string;
}
/** A meter that publishes meter_power (W), meter_energy (kWh), and if it has them meter_volts and meter_amps. */
export interface MeterConfig {
  name: string;
  /** Its `topic` label in the store: meters_mains for the MQTT topic meters/mains. */
  topic: string;
}
/** The meter on the house's main grid supply, in front of everything. */
export interface MainsConfig extends MeterConfig {
  source: SourceConfig;
  /** First day of readings, as 2026-07-09. Left out: 60 days ago. */
  since?: string;
  /** What the metrics start with. Left out: solar_. */
  prefix?: string;
  /** Below `out` the grid is out, below `low` it is weak. */
  gridVolts?: { out: number; low: number };
  /** A part of it that is counted by itself, in the same store. */
  part?: MeterConfig;
  /** What to look at when the readings stop. */
  stoppedHint?: string;
}
export interface SiteConfig {
  title: string;
  timeZone: string;
  locale?: string;
  /** Latitude and longitude, for sunrise and sunset. */
  place?: [number, number];
  tariff?: { symbol: string; perKwh: number };
  /** The service that changes settings, for systems with an `inverter` number. Left out: nothing can be changed here. */
  control?: ControlConfig;
  /** The main grid meter, shown on All, so only with several inverters. */
  mains?: MainsConfig;
  /** Ids from src/pages, in order. Left out: all of them. */
  pages?: string[];
  systems: SystemConfig[];
}
