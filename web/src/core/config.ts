import { drivers } from "../drivers";
import { batteryDrivers } from "../drivers/batteries";
import { meter } from "../drivers/meter";
import { numbered, renamed } from "../drivers/solar-assistant";
import { sources } from "../sources";
import { makeClock, now, type Clock } from "./time";
import type { BatteryDriver, InverterDriver, MainsConfig, MeterConfig, SiteConfig, Source, SystemConfig } from "./types";

/** One inverter, ready to use. */
export interface System {
  config: SystemConfig;
  driver: InverterDriver;
  batteries: BatteryDriver | null;
  source: Source;
  demo: boolean;
  since: number;
  fullAt: number;
  gridVolts: { out: number; low: number };
  /** Whether a day, given by its midnight, has wrong times. */
  wrongClock: [number, number][];
}
export interface Site { config: SiteConfig; clock: Clock; systems: System[]; mains: { all: System; part: System | null } | null }

function pick<T extends { id: string }>(list: T[], id: unknown, what: string, where: string): T {
  const found = list.find(x => x.id === id);
  if (!found) throw new Error(`${where}: there is no ${what} "${id}". There is: ${list.map(x => x.id).join(", ")}.`);
  return found;
}

/** A meter, in the shape of an inverter so that the same sources and charts can read it. */
function makeMeter(clock: Clock, mains: MainsConfig, { name, topic }: MeterConfig, id: string): System {
  const where = `config.json, mains "${name}"`;
  if (!name || !/^[\w-]+$/.test(topic ?? "") || !/^[a-zA-Z_]\w*$/.test(mains.prefix ?? "solar_")) throw new Error(`${where}: it needs a name, a topic such as meters_mains, and if any a prefix such as solar_.`);
  const driver = meter(topic, mains.prefix), gridVolts = mains.gridVolts ?? { out: 50, low: 200 }, fullAt = 97, kind = pick(sources, mains.source?.type, "source", where);
  const options = id === "part" ? { ...mains.source, part: true } : mains.source;   // for the demo
  return {
    config: { id, name, driver: driver.id, source: options, stoppedHint: mains.stoppedHint }, driver, batteries: null, gridVolts, fullAt, demo: kind.id === "demo",
    source: kind.make({ options, driver, batteries: null, clock, outVolts: gridVolts.out, fullAt }),
    since: mains.since ? clock.parse(mains.since) : clock.addDays(now(), -59), wrongClock: [],
  };
}

export function makeSite(config: SiteConfig): Site {
  if (!config?.timeZone) throw new Error("config.json needs a timeZone, such as Africa/Nairobi.");
  if (!config.systems?.length) throw new Error("config.json needs at least one entry in systems.");
  const clock = makeClock(config.timeZone, config.locale);
  const ids = new Set(["all"]), read = new Map<string, string>(), numbers = new Map<string, SystemConfig>();
  const systems = config.systems.map((c): System => {
    const where = `config.json, system "${c.id}"`;
    if (!/^[\w-]+$/.test(c.id ?? "") || ids.has(c.id)) throw new Error(`${where}: every system needs its own id, of letters, digits and dashes, and not "all".`);
    ids.add(c.id);
    if (c.inverter != null && c.parallel) throw new Error(`${where}: "inverter" is for one inverter and "parallel" for several read as one. Leave one of them out.`);
    const named = renamed(pick(drivers, c.driver, "driver", where), c.names), made = c.inverter == null ? named : numbered(named, c.inverter, c.names?.topic), driver = { ...made, settingsNote: c.settingsNote ?? made.settingsNote };
    const batteries = c.batteries ? pick(batteryDrivers, c.batteries, "battery driver", where) : null;
    const gridVolts = c.gridVolts ?? { out: 50, low: 200 }, fullAt = c.fullAt ?? 97;
    const kind = pick(sources, c.source?.type, "source", where);
    // Two inverters that read the same series would both show the average of the two.
    const same = JSON.stringify([named.metrics.loadPower, c.source, c.inverter]), other = read.get(same);
    if (other != null && kind.id !== "demo") throw new Error(`${where}: it reads the same series as "${other}". Give each its own "inverter" number, or a "match" in its source with labels that tell them apart.`);
    read.set(same, c.id);
    // One without a number reads every inverter there is, so the others would be counted twice.
    const store = JSON.stringify([named.metrics.loadPower, c.source]), before = numbers.get(store);
    if (before && (before.inverter == null) !== (c.inverter == null) && kind.id !== "demo") throw new Error(`${where}: "${before.id}" reads the same store. Give both an "inverter" number.`);
    numbers.set(store, c);
    return {
      config: c, driver, batteries, gridVolts, fullAt, demo: kind.id === "demo",
      source: kind.make({ options: c.source, driver, batteries, clock, parallel: c.parallel, inverter: c.inverter, outVolts: gridVolts.out, fullAt }),
      since: c.since ? clock.parse(c.since) : clock.addDays(now(), -59),
      wrongClock: (c.wrongClock ?? []).map(([a, b]) => [clock.parse(a), clock.parse(b)]),
    };
  });
  const m = config.mains;
  return { config, clock, systems, mains: m ? { all: makeMeter(clock, m, m, "mains"), part: m.part ? makeMeter(clock, m, m.part, "part") : null } : null };
}

export async function loadSite(): Promise<Site> {
  const r = await fetch("config.json", { cache: "no-cache" });
  if (!r.ok) throw new Error(`config.json: ${r.status}`);
  return makeSite(await r.json());
}
