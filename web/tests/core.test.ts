import { describe as group, expect, it } from "vitest";
import { makeSite, type System } from "../src/core/config";
import { hintOf, labelOf, plain, shown, usable, warning } from "../src/core/control";
import { withMain } from "../src/core/live";
import type { Live } from "../src/core/system";
import { toCsv } from "../src/core/csv";
import { chargeOf, fill, holes } from "../src/core/format";
import { describeHouse } from "../src/core/house";
import { describe, levelsOf, toState } from "../src/core/state";
import { DAY, makeClock, nights } from "../src/core/time";
import { fullToday, withRoom } from "../src/core/fill";
import { hindsight, lookBack } from "../src/core/hindsight";
import { learnFrom, predict } from "../src/core/predict";
import type { Point, Readings, SiteConfig } from "../src/core/types";
import { drivers } from "../src/drivers";
import { batteryDrivers } from "../src/drivers/batteries";
import { growattSpf } from "../src/drivers/growatt-spf";
import { meter } from "../src/drivers/meter";
import { byMonth } from "../src/pages/Mains";
import { pages } from "../src/pages";
import { added, batteryAhead, lineOf, solarAhead, solarBefore } from "../src/pages/power";
import { daily, queries } from "../src/sources/victoria-metrics";
import demoConfig from "../public/config.json";

group("time", () => {
  const nairobi = makeClock("Africa/Nairobi"), berlin = makeClock("Europe/Berlin");
  it("finds midnights in a zone", () => {
    expect(nairobi.parse("2026-07-09")).toBe(Date.UTC(2026, 6, 8, 21) / 1000);
    expect(nairobi.midnight(nairobi.parse("2026-07-09") + 5000)).toBe(nairobi.parse("2026-07-09"));
    expect(nairobi.monthStart(nairobi.parse("2026-07-09"))).toBe(nairobi.parse("2026-07-01"));
  });
  it("knows that a day can have 23 or 25 hours", () => {
    const spring = berlin.parse("2026-03-29"), autumn = berlin.parse("2026-10-25");
    expect(berlin.addDays(spring, 1) - spring).toBe(23 * 3600);
    expect(berlin.addDays(autumn, 1) - autumn).toBe(25 * 3600);
    expect(daily([0, 1, 2].map(n => berlin.addDays(spring, n)))).toHaveLength(2);
  });
  it("shades the night between one day and the next", () => {
    const t = nairobi.parse("2026-12-29"), [night] = nights(nairobi, [-1.29, 36.82], t + DAY / 2, t + 1.5 * DAY);
    expect(nairobi.format(night![0], { hour: "2-digit", minute: "2-digit" })).toMatch(/^18:[34]/);
  });
});

group("csv", () => {
  it("writes plain numbers, and nothing for what is not known", () => expect(toCsv([["Day", "Used (kWh)"], ["2027-01-02", 1234.56789], ["2027-01-03", null], ["x", NaN], ["y", -0.5]])).toBe("Day,Used (kWh)\r\n2027-01-02,1234.568\r\n2027-01-03,\r\nx,\r\ny,-0.5\r\n"));
  it("quotes what would break a row", () => expect(toCsv([['The "big" one, upstairs', "two\nlines", "a;b"]])).toBe('"The ""big"" one, upstairs","two\nlines","a;b"\r\n'));
  it("does not let a name become a formula", () => expect(toCsv([["=1+1", "+a", "-a", "@a", "\ta", " =1", '=HYPERLINK("x","y")', "a=b"]])).toBe(`'=1+1,'+a,'-a,'@a,'\ta,' =1,"'=HYPERLINK(""x"",""y"")",a=b\r\n`));
  it("writes dates the same way in every zone and locale", () => {
    for (const clock of [makeClock("Africa/Nairobi", "ar-EG"), makeClock("America/Los_Angeles", "en-US")]) expect(clock.iso(clock.parse("2026-07-09"))).toBe("2026-07-09");
  });
});

group("state", () => {
  const at = (r: Readings, steady: number | null = null) => describe(toState({ capacity: 5, offAt: 15, toGridAt: 20, backAt: 30, gridVolts: 230, outputVolts: 230, ...r }, steady, 50), growattSpf, 200);
  it("says what the house runs on and when that changes", () => {
    const d = at({ loadPower: 500, batteryPower: -500, charge: 50 });
    expect(d.headline).toBe("Running on battery");
    expect(d.next).toEqual({ hours: 3, to: 20, what: "Moves to grid" });
  });
  it("counts down to switching off when the grid is out", () => {
    const d = at({ loadPower: 500, batteryPower: -500, charge: 50, gridVolts: 0 });
    expect(d.next).toMatchObject({ to: 15, what: "Power goes off" });
    expect(d.why).toBe("The grid is out.");
  });
  it("prefers the steady rate, unless the battery has just turned round", () => {
    expect(at({ loadPower: 1, batteryPower: -2000, charge: 50 }, -500).next!.hours).toBe(3);
    expect(at({ loadPower: 1, batteryPower: -500, charge: 50 }, 900).next!.hours).toBe(3);
  });
  it("lists three supplies with one and", () => expect(at({ loadPower: 900, solarPower: 300, batteryPower: -300, gridPower: 300, charge: 50 }).headline).toBe("Running on solar, battery and grid"));
  it("does not call a house idle because its supply is not reported", () => {
    expect(describe(toState({ loadPower: 500 }, null, 50), { ...growattSpf, notes: undefined }, 200)).toMatchObject({ headline: "The house has power", idle: false });
    expect(describe(toState({ loadPower: 0 }, null, 50), { ...growattSpf, notes: undefined }, 200).idle).toBe(true);
  });
  it("does without a battery or its levels", () => {
    const s = toState({ loadPower: 300, gridPower: 300 }, null, 50);
    expect(describe(s, { ...growattSpf, notes: undefined }, 200)).toMatchObject({ headline: "Running on grid", why: "", next: null });
    expect(levelsOf(growattSpf, {})).toEqual([]);
  });
});

group("names", () => {
  const system = (more: object) => makeSite({ title: "x", timeZone: "UTC", systems: [{ id: "a", name: "A", driver: "growatt-spf", source: { type: "victoria-metrics" }, ...more }] }).systems[0]!.driver;
  it("are Solar Assistant's unless the site says otherwise", () => {
    expect(system({})).toEqual(growattSpf);
    const d = system({ names: { metrics: "pv_", topic: "my_house" }, settingsNote: "" });
    expect(d.metrics).toMatchObject({ loadPower: "pv_load_power", solarPower1: "pv_pv_power_1" });
    expect(d.energy.used).toBe("pv_load_energy");
    expect(d.heartbeat).toBe('pv_message_total{topic="my_house_inverter_1"}');
    expect(d.settingsNote).toBe("");
    expect(JSON.stringify([d.metrics, d.energy, d.heartbeat])).not.toContain("solar_");
  });
  it("cannot carry a query", () => expect(() => system({ names: { topic: 'x"}' } })).toThrow());
});

group("several inverters under the same topics", () => {
  const site = (...systems: object[]) => makeSite({ title: "x", timeZone: "UTC", systems: systems.map((s, i) => ({ id: `s${i}`, name: "", driver: "growatt-spf", source: { type: "victoria-metrics" }, ...s })) });
  it("each read their own", () => {
    const [one, two, three] = site({ inverter: 1 }, { inverter: 2 }, { inverter: 3, names: { topic: "pv" } }).systems.map(s => s.driver);
    expect(one!.metrics.loadPower).toBe('solar_load_power{topic=~"solar_assistant_(inverter_1|battery_1|total|weather)"}');
    expect(two!.energy.solar).toBe('solar_pv_energy{topic=~"solar_assistant_(inverter_2|battery_2|total_2|weather)"}');
    expect(two!.heartbeat).toBe('solar_message_total{topic="solar_assistant_inverter_2"}');
    expect(three!.metrics.charge).toContain('"pv_(inverter_3|');
  });
  it("are not mixed up or counted twice", () => {
    expect(() => site({ inverter: 2 }, { inverter: 2 })).toThrow('reads the same series as "s0"');
    expect(() => site({}, { inverter: 2 })).toThrow('Give both an "inverter" number');
    expect(() => site({ inverter: 1, parallel: true })).toThrow("Leave one of them out");
    for (const inverter of [0, 1.5, '1"}' as never]) expect(() => site({ inverter })).toThrow("from 1");
  });
  it("only show the batteries that are not another's", () => {
    const ask = (inverter?: number) => queries({ driver: growattSpf, batteries: batteryDrivers[0]!, outVolts: 50, fullAt: 97, inverter });
    expect(ask(2).packs).toContain('(battery_pack_up unless on(pack) battery_pack_info{inverter!="2"})');
    expect(ask(2).packAverages).toContain('(avg_over_time(battery_pack_current[5m]) unless on(pack) battery_pack_info{inverter!="2"})');
    expect(ask().packs).not.toContain("unless");
  });
  it("add up, also where one has no reading", () => {
    expect(added([[[1, 10], [2, 20]], [[2, 5], [3, 7]], [[2, 1]]])).toEqual([[1, 10], [2, 26], [3, 7]]);
    expect(new Set(Array.from({ length: 8 }, (_, i) => JSON.stringify(lineOf(i)))).size).toBe(8);
  });
});

group("facts", () => {
  it("fills in readings, and a dash for what is missing", () => expect(fill("{a|W|0} ({b|%|0}), {c|V|1}", { a: 12.4, b: 3 })).toBe("12 W (3%), –"));
  it("never shows a minus for the battery", () => expect([-12.34, 12.34, -.04].map(batteryAmps => fill("{batteryAmps|A|1}", { batteryAmps }))).toEqual(["12.3 A in use", "12.3 A charging", "0.0 A"]));
});

group.each(drivers.map(d => [d.id, d] as const))("driver %s", (_, driver) => {
  it("only shows readings it has", () => {
    for (const id of [...driver.readings, ...driver.settings].flatMap(f => holes(f[1]))) expect(driver.metrics, id).toHaveProperty(id);
    for (const [label, text] of [...driver.readings, ...driver.settings]) expect(holes(text), `${label}: ${text}`).not.toHaveLength(0);
  });
  it("has its own id", () => expect(drivers.filter(d => d.id === driver.id)).toHaveLength(1));
});

group("queries", () => {
  const make = (metrics: object, more: object = {}) => queries({ ...more, driver: { ...growattSpf, metrics: { loadPower: "load", ...metrics }, energy: { used: { metric: "used_wh", scale: .001 } } }, batteries: null, outVolts: 50, fullAt: 97 });
  it("scales, and turns a sign round", () => {
    expect(make({ batteryPower: { metric: 'watts{unit="2"}', scale: -1 } }).average("batteryPower", 900)).toBe('avg(avg_over_time(watts{unit="2"}[900s])) * -1');
    expect(make({}).energy!(900)).toBe('union(label_set(sum(sum_over_time((delta(used_wh[5m]) >= 0 < 3000)[900s:5m])) * 0.001, "r", "used"))');
  });
  it("cuts the battery into its two ways before averaging, whichever sign the store has", () => {
    const q = make({ batteryPower: { metric: "watts", scale: -1 } });
    expect(q.average("fromBattery", 300)).toBe("avg(avg_over_time(clamp_min(watts * 1, 0)[300s:30s]))");
    expect(q.average("intoBattery", DAY)).toBe("avg(avg_over_time(clamp_min(watts * -1, 0)[86400s:300s]))");
    expect(make({ batteryPower: "watts" }, { parallel: true }).average("fromBattery", 300)).toBe("sum(avg(avg_over_time(clamp_min(watts * -1, 0)[300s:30s])) by (topic))");
  });
  it("picks one system out of a store of several", () => {
    const q = make({ gridVolts: 'volts{phase="1"}' }, { options: { type: "victoria-metrics", match: { site: "workshop" } } });
    expect(q.average("loadPower", 900)).toBe('avg(avg_over_time(load{site="workshop"}[900s]))');
    expect(q.outHours).toContain('volts{phase="1",site="workshop"}');
    expect(q.moving).toContain('inverter_1",site="workshop"}');
    expect(q.energy!(900)).toContain('used_wh{site="workshop"}[5m]');
    expect(q.latest).not.toMatch(/load\)/);
  });
  it("adds up the power of inverters in parallel, and only that", () => {
    const q = make({ gridVolts: "volts" }, { parallel: true });
    expect(q.average("loadPower", 900)).toBe("sum(avg(avg_over_time(load[900s])) by (topic))");
    expect(q.average("gridVolts", 900)).toBe("avg(avg_over_time(volts[900s]))");
    expect(q.peak("loadPower", 900)).toBe("max_over_time(sum(avg(max_over_time(load[1m])) by (topic))[900s:1m])");
  });
  it("asks nothing about what the inverter does not report", () => expect(make({})).toMatchObject({ outHours: undefined, gotFull: undefined, packs: null }));
});

group("config", () => {
  const good = demoConfig as unknown as SiteConfig;
  it("takes the demo's", () => expect(makeSite(good).systems.map(s => s.config.id)).toEqual(["house", "workshop"]));
  it("says what is wrong", () => {
    expect(() => makeSite({ ...good, systems: [{ ...good.systems[0]!, driver: "nope" }] })).toThrow('there is no driver "nope". There is: growatt-spf, srne.');
    expect(() => makeSite({ ...good, systems: [good.systems[0]!, good.systems[0]!] })).toThrow("needs its own id");
    const two = (a: object, b: object) => makeSite({ ...good, systems: [a, b].map((source, i) => ({ id: `s${i}`, name: "", driver: i ? "srne" : "growatt-spf", source: { type: "victoria-metrics", ...source } })) });
    expect(() => two({}, {})).toThrow('reads the same series as "s0"');
    expect(two({ match: { site: "" } }, { match: { site: "b" } }).systems).toHaveLength(2);
  });
});

group("the charge", () => {
  it("has a decimal only when that is known", () => {
    const say = (r: Readings) => chargeOf(toState({ charge: 24, ...r }, null, 50));
    expect([say({}), say({ chargeTenths: 24.8 }), say({ chargeTenths: 24 })]).toEqual(["24%", "24.8%", "24.0%"]);
  });
});

group("the house in words", () => {
  const grid = (loadPower: number, gridVolts = 230) => toState({ loadPower, gridVolts }, null, 50);
  const srne = toState({ loadPower: 300, batteryPower: -310, charge: 80, gridVolts: 0 }, null, 50);
  it("says what all of it runs on, with what goes past the inverters", () => {
    expect(describeHouse([toState({ loadPower: 0, gridVolts: 236 }, null, 50), srne], grid(0))).toBe("The house is running on battery");
    expect(describeHouse([srne], grid(6000))).toBe("The house is running on battery and grid");
  });
  it("tells an inverter without grid from an outage, only while the main meter reports", () => {
    const live = (gridVolts: number, stopped = false): Live => ({ latest: { readings: {}, age: 5, stopped }, state: toState({ loadPower: 1, gridVolts }, null, 50), levels: [], next: null, headline: "", why: "The grid is out.", idle: false });
    expect(withMain(live(0), live(230))).toMatchObject({ noInput: true, why: "The grid is on, but none of it reaches this inverter." });
    for (const main of [live(0), live(230, true), null]) expect(withMain(live(0), main).noInput).toBeUndefined();
    expect(withMain(live(230), live(230)).noInput).toBeUndefined();
  });
  it("does without any inverter", () => expect(describeHouse([], grid(0))).toBe("No inverter is reporting"));
});

group("the main grid meter", () => {
  const site = (mains: object) => makeSite({ ...(demoConfig as unknown as SiteConfig), mains: { name: "Main grid", topic: "meters_mains", source: { type: "demo" }, ...mains } });
  it("reads its own topic", () => {
    const q = queries({ driver: meter("meters_mains", "pv_"), batteries: null, outVolts: 50, fullAt: 97 });
    expect(q.latest).toContain('avg(pv_meter_power{topic="meters_mains"})');
    expect(q.energy!(900)).toContain('pv_meter_energy{topic="meters_mains"}[5m]');
    expect(q.moving).toContain('pv_message_total{topic="meters_mains"}');
  });
  it("is old when no message comes, not when its load stays the same", () => {
    const q = queries({ driver: meter("meters_mains"), batteries: null, outVolts: 50, fullAt: 97 });
    expect(q.stuck(1200)).toBe('(sum(increase(solar_message_total{topic="meters_mains"}[10m])) == 0)');
    expect(queries({ driver: growattSpf, batteries: null, outVolts: 50, fullAt: 97 }).stuck(1200)).toContain("changes(");
  });
  it("can be left out, and is checked", () => {
    expect(makeSite({ ...(demoConfig as unknown as SiteConfig), mains: undefined }).mains).toBeNull();
    expect(site({}).mains).toMatchObject({ all: { config: { name: "Main grid" } }, part: null });
    for (const wrong of [{ topic: 'x"}' }, { topic: undefined }, { name: "" }, { prefix: "a-b" }, { source: { type: "nope" } }, { part: { name: "x", topic: "" } }]) expect(() => site(wrong), JSON.stringify(wrong)).toThrow("config.json, mains");
  });
  it("adds up months without making up what is not known", () => {
    const days = [{ at: 1, all: 2, part: null }, { at: 2, all: null, part: null }, { at: 11, all: null, part: null }, { at: 12, all: 3, part: 1 }];
    expect(byMonth(days, at => at - at % 10)).toEqual([{ at: 0, all: 2, part: null }, { at: 10, all: 3, part: 1 }]);
  });
  it("has a demo whose part is never more than the whole", async () => {
    const { all, part } = makeSite(demoConfig as unknown as SiteConfig).mains!, end = Math.floor(Date.now() / 1000), [a, b] = await Promise.all([all, part!].map(m => m.source.energy(DAY, end)));
    expect(b!.used).toBeLessThan(a!.used!);
  });
});

group("demo", () => {
  it("adds up", async () => {
    const site = makeSite(demoConfig as unknown as SiteConfig), { source } = site.systems[0]!, end = site.clock.midnight(Date.now() / 1000);
    const day = await source.energy(DAY, end), days = await source.days([end]), { readings } = await source.latest();
    expect(days.energy.used.get(end)).toBeCloseTo(day.used!);
    expect(day.used! + day.into!).toBeCloseTo(day.solar! + day.grid! + day.out!, 1);
    expect(readings.charge).toBeGreaterThan(10);
  });
});

group("predicting solar", () => {
  const clock = makeClock("Africa/Nairobi"), today = clock.parse("2026-07-20"), noon = today + DAY / 2;
  /** A day of 1000 W from 6 to 18, times `k`: 12 kWh. */
  const day = (n: number, k = 1, until = DAY): Point[] => Array.from({ length: until / 900 }, (_, i): Point => { const s = (i + 1) * 900; return [clock.addDays(today, n) + s, s > 6 * 3600 && s <= 18 * 3600 ? 1000 * k : 0]; });
  const past = (n: number, k: (i: number) => number = () => 1) => Array.from({ length: n }, (_, i) => day(i - n, k(i))).flat();
  it("expects a usual day when today is usual", () => {
    const a = predict([...past(14), ...day(0, 1, DAY / 2)], noon, clock)!;
    expect(a).toMatchObject({ days: 14, range: [12, 12] });
    expect(a.left).toBeCloseTo(6);
    expect(a.tomorrow).toBeCloseTo(12);
    expect([a.points[0]![0], a.points.at(-1)![0]]).toEqual([noon + 900, clock.addDays(today, 2)]);
  });
  it("expects less after a dark morning, and no more than the panels have made after a bright one", () => {
    expect(predict([...past(14), ...day(0, .5, DAY / 2)], noon, clock)!.left).toBeCloseTo(4);   // (3 + 3) / (6 + 3)
    expect(predict([...past(14), ...day(0, 2, DAY / 2)], noon, clock)!.left).toBeCloseTo(6);
  });
  it("counts only what is left of the step it is in, and nothing at night", () => {
    expect(predict([...past(14), ...day(0, 1, DAY / 2)], noon + 450, clock)!.left).toBeCloseTo(5.875);
    expect(predict([...past(14), ...day(0, 1, 20 * 3600)], today + 20 * 3600, clock)!.left).toBe(0);
  });
  it("leaves out days with holes and days it is told to, and then may not know", () => {
    const holed = [...past(3), ...day(0, 1, DAY / 2)].filter(([t]) => t < today - DAY || t > today - DAY / 2);
    expect(predict([...past(3), ...day(0, 1, DAY / 2)], noon, clock)!.days).toBe(3);
    expect(predict(holed, noon, clock)).toBeNull();
    expect(predict(past(4), noon, clock, d => d === clock.addDays(today, -1))!.days).toBe(3);
  });
  it("does not take a gap today for clouds", () => {
    const gap = day(0, 1, DAY / 2).filter(([t]) => t < today + 7 * 3600 || t > today + 10 * 3600);
    expect(predict([...past(14), ...gap], noon, clock)!.left).toBeCloseTo(6);
  });
  it("gives the range without the strangest day at each end", () => expect(predict(past(14, i => i === 0 ? 0 : i === 1 ? 3 : 1), noon, clock)!.range).toEqual([12, 12]));
  it("has panels that never made anything make nothing", () => expect(predict(past(5, () => 0), noon, clock)).toMatchObject({ left: 0, tomorrow: 0 }));
  it("keeps the time of day when the clock changes", () => {
    const berlin = makeClock("Europe/Berlin"), t = berlin.parse("2026-03-30") + 900, from = berlin.addDays(t, -5), made: Point[] = [];
    for (let at = from + 900; at <= t; at += 900) made.push([at, 100]);
    expect(predict(made, t, berlin)!.days).toBe(5);
  });
  it("reads whole steps from midnight, and only since there are readings", () => {
    expect(learnFrom(noon + 100, clock, today - 60 * DAY)).toEqual({ t0: today - 14 * DAY + 900, t1: noon, step: 900 });
    expect(learnFrom(noon, clock, today - 5 * DAY)!.t0).toBe(today - 5 * DAY + 900);
    expect(learnFrom(noon, clock, today - 2 * DAY)).toBeNull();
  });
  it("works on the demo", async () => {
    const site = makeSite(demoConfig as unknown as SiteConfig), a = await solarAhead(site.systems[0]!, site.clock, Math.floor(Date.now() / 1000));
    expect(a!.days).toBe(14);
    expect(a!.tomorrow).toBeGreaterThanOrEqual(a!.range[0]);
    expect(a!.tomorrow).toBeLessThanOrEqual(a!.range[1]);
  });
});

group("whether the battery gets full today", () => {
  const clock = makeClock("Africa/Nairobi"), today = clock.parse("2026-07-20"), noon = today + DAY / 2, end = today + DAY;
  const flat = (watts: number, until = 18): Point[] => Array.from({ length: 96 }, (_, i) => [today + (i + 1) * 900, i < until * 4 ? watts : 0]);
  const ask = (r: Readings, solar: Point[], load: Point[] = flat(0), more = {}) =>
    fullToday(toState({ capacity: 10, charge: 50, gridVolts: 230, offAt: 15, toGridAt: 20, backAt: 30, ...r }, null, 50), { solar, load, t: noon, end, fullAt: 97, ...more });
  const reach = (...a: Parameters<typeof ask>) => (ask(...a) as { reach: number | null }).reach;

  it("says when, with the losses on the way in", () => {
    // 47% of 10 kWh is 4.7 kWh, at 1.9 kW.
    expect(ask({}, flat(2000))!.at).toBeCloseTo(noon + 4.7 / 1.9 * 3600);
  });
  it("says what it reaches instead, and that it only goes down", () => {
    expect(ask({}, flat(1000), flat(450))).toMatchObject({ at: null });
    expect(reach({}, flat(1000), flat(450, 24))).toBeCloseTo(50 + 6 * (.95 - .5) * 10);   // not the lower charge at midnight
    expect(ask({}, flat(0), flat(450))).toEqual({ at: null, reach: null });
  });
  it("does not take the charge before the night is used up for what it reaches", () => {
    const load = flat(900, 24), sun = flat(0).map(([t]): Point => [t, t > noon + 2 * 3600 && t <= noon + 3 * 3600 ? 2000 : 0]);
    expect(reach({}, sun, load)).toBeCloseTo(50 - 20 + 9);
  });
  it("counts the use by the time of day", () => {
    const late = flat(0).map(([t]): Point => [t, t > today + 16 * 3600 ? 2000 : 0]);
    expect(ask({}, flat(2000), late)!.at).toBe(ask({}, flat(2000))!.at);
    expect(ask({}, flat(2000), flat(900))!.at).toBeCloseTo(noon + 4.7 / .9 * 3600);
  });
  it("starts within a step", () => expect(ask({}, flat(2000), flat(0), { t: noon + 450 })!.at).toBeCloseTo(noon + 450 + 4.7 / 1.9 * 3600));
  it("keeps to the charge current, where it is known and for this inverter alone", () => {
    expect(ask({ chargeAmps: 20, batteryVolts: 50 }, flat(2000))!.at).toBeCloseTo(noon + 4.7 * 3600);
    for (const r of [{ chargeAmps: 20 }, { batteryVolts: 50 }]) expect(ask(r, flat(2000))).toEqual(ask({}, flat(2000)));
    expect(ask({ chargeAmps: 20, batteryVolts: 50 }, flat(2000), flat(0), { limited: false })).toEqual(ask({}, flat(2000)));
  });
  it("leaves the use to the grid until the battery is back", () => {
    const on = { loadPower: 900, gridPower: 900 }, sun = flat(1000), use = flat(900);
    expect(reach({ ...on, charge: 15 }, sun, use)).toBeLessThan(33);
    expect(reach({ ...on, charge: 15 }, sun, use)).toBeGreaterThan(30);
    expect(reach({ ...on, charge: 35 }, sun, use)).toBeCloseTo(35 + 6 * 9.5);   // kept on the grid by its settings
  });
  it("counts grid charging only while it is on", () => {
    const on = { loadPower: 500, gridPower: 2500, batteryPower: 2000 };
    expect(ask(on, flat(0))!.at).toBeCloseTo(noon + 4.7 / 2 * 3600);
    expect(ask({ ...on, batteryFromGrid: 1000 }, flat(0))!.at).toBeCloseTo(noon + 4.7 * 3600);
    expect(ask({ loadPower: 500, gridPower: 500 }, flat(0))).toEqual({ at: null, reach: null });
    expect(reach({ ...on, charge: 25 }, flat(0))).toBeCloseTo(30);
  });
  it("switches off, and does not go to the grid, while that is out", () => {
    const use = flat(900, 15), sun = flat(0).map(([t]): Point => [t, t > today + 15 * 3600 && t <= today + 16 * 3600 ? 1000 : 0]);
    expect(reach({ gridVolts: 0, charge: 20 }, sun, use)).toBeCloseTo(15 + 9.5);
  });
  it("says nothing when it does not know, or the battery is full", () => {
    for (const r of [{ charge: undefined }, { capacity: undefined }, { capacity: 0 }, { charge: 97 }] as Readings[]) expect(ask(r, flat(2000))).toBeNull();
  });
  it("gives back the sun that a full battery turned away", () => {
    const at = (n: number) => today - n * DAY + 9 * 3600, made: Point[] = [[at(3), 1000], [at(2), 800], [at(1), 200]];
    expect(withRoom(made, [[at(3), 60], [at(2), 70], [at(1), 98]], 97, clock)).toEqual([[at(3), 1000], [at(2), 800], [at(1), 900]]);
    expect(withRoom(made, made.map(([t]) => [t, 98]), 97, clock)).toEqual(made);
  });

  const t = Math.floor(Date.now() / 1000), site = makeSite(demoConfig as unknown as SiteConfig);
  const state = (more: Readings = {}) => toState({ capacity: 5, charge: 50, gridVolts: 230, ...more }, null, 50);
  const never = (system: System): System => ({ ...system, source: { ...system.source, full: async () => ({ got: null, was: null }) } });
  it("works on each inverter of the demo", async () => {
    for (const system of site.systems) expect(await batteryAhead(never(system), site.clock, state(), t), system.config.id).toMatchObject({ weather: false });
  });
  it("does not say it again once it got full, nor without a size or enough days", async () => {
    const system = never(site.systems[0]!);
    expect(await batteryAhead({ ...system, source: { ...system.source, full: async () => ({ got: t - 60, was: t - 60 }) } }, site.clock, state(), t)).toBeNull();
    expect(await batteryAhead(system, site.clock, state({ capacity: undefined as never }), t)).toBeNull();
    expect(await batteryAhead({ ...system, since: t - DAY }, site.clock, state(), t)).toBeNull();
  });
  it("takes the sun from a weather forecast where there is one", async () => {
    const system = never(site.systems[0]!), midday = site.clock.midnight(t) - DAY / 2, average = system.source.average;
    const given = (left: number) => batteryAhead({ ...system, source: { ...system.source, average: async (id, s, at) => id === "forecastLeft" ? left : average(id, s, at) } }, site.clock, state(), midday);
    expect(await given(100)).toMatchObject({ weather: true, at: expect.any(Number) });
    expect(await given(0)).toMatchObject({ weather: true, at: null, reach: null });
  });
});

group("how good the prediction was", () => {
  const clock = makeClock("Africa/Nairobi"), today = clock.parse("2026-07-20"), noon = today + DAY / 2, ago = (n: number) => clock.addDays(today, -n), old = ago(60);
  /** 12 kWh a day, times `k` of how many days ago it was. */
  const past = (n: number, k: (ago: number) => number = () => 1) => Array.from({ length: n }, (_, i) => n - i).flatMap(a => Array.from({ length: 96 }, (_, i): Point => [ago(a) + (i + 1) * 900, i >= 24 && i < 72 ? 1000 * k(a) : 0]));
  const uneven = (a: number) => .5 + a * 7 % 10 / 10;
  it("sets what was expected beside what was made, and says how far off that was", () => {
    const h = hindsight(past(29, a => a === 1 ? .5 : a === 2 ? 1.5 : 1), noon, clock, old)!;
    expect(h.days).toHaveLength(14);
    expect(h.days[0]!.day).toBe(ago(14));
    expect(h.days.at(-1)).toMatchObject({ day: ago(1), made: 6, expected: 12 });   // nobody knew of the day before yet
    expect(h.days.at(-2)).toMatchObject({ made: 18, expected: 12 });
    expect(h.off).toBeCloseTo(12 / 14);   // too much and too little do not make up for each other
  });
  it("expects what the page said that evening", () => {
    const made = past(29, uneven);
    for (const { day, expected } of hindsight(made, noon, clock, old)!.days) {
      const evening = day - 3 * 3600, { t0, t1 } = learnFrom(evening, clock, old)!;
      expect(expected).toBe(predict(made.filter(([at]) => at >= t0 && at <= t1), evening, clock)!.tomorrow);
    }
  });
  it("knows nothing of the day itself or what came after", () => {
    const before = hindsight(past(29, uneven), noon, clock, old)!.days;
    for (const [i, { day, expected }] of before.entries()) {
      const after = hindsight(past(29, uneven).map(([at, w]): Point => [at, at > day ? w * 3 + 50 : w]), noon, clock, old)!.days[i]!;
      expect(after.expected).toBe(expected);
      expect(after.made).toBeGreaterThan(before[i]!.made);
    }
  });
  it("leaves out days with holes or a wrong clock, and does not learn from them", () => {
    const made = past(29, a => a === 5 || a === 8 ? 9 : 1).filter(([at]) => at <= ago(5) + DAY / 3 || at > ago(5) + DAY / 2);
    const h = hindsight(made, noon, clock, old, d => d === ago(8))!;
    expect(h.days.map(d => d.day)).toEqual([14, 13, 12, 11, 10, 9, 7, 6, 4, 3, 2, 1].map(ago));
    expect(h.off).toBeCloseTo(0);
  });
  it("says nothing until three days can be judged", () => {
    expect(lookBack(noon, clock, ago(6))).toBeNull();
    expect(lookBack(noon, clock, ago(7))).toEqual({ t0: ago(7) + 900, t1: today, step: 900 });
    expect(hindsight(past(7), noon, clock, ago(7))!.days).toHaveLength(3);
    expect(hindsight(past(6), noon, clock, ago(6))).toBeNull();
    expect(lookBack(noon, clock, old)!.t0).toBe(ago(29) + 900);
  });
  it("keeps to whole days when the clock changes", () => {
    const berlin = makeClock("Europe/Berlin"), t = berlin.parse("2026-04-02") + 900, span = lookBack(t, berlin, 0)!, made: Point[] = [];
    for (let at = span.t0; at <= span.t1; at += 900) made.push([at, 100]);
    const h = hindsight(made, t, berlin, 0)!;
    expect(h.days.map(d => +d.made.toFixed(1))).toEqual(h.days.map(d => d.day === berlin.parse("2026-03-29") ? 2.3 : 2.4));
    expect(h.days).toHaveLength(14);
  });
  it("reads the history once, and works on the demo", async () => {
    const site = makeSite(demoConfig as unknown as SiteConfig), system = site.systems[0]!, series = system.source.series;
    let reads = 0;
    system.source.series = (...a) => { reads++; return series(...a); };
    const h = await solarBefore(system, site.clock, Math.floor(Date.now() / 1000));
    expect(h!.days).toHaveLength(14);
    expect(h!.off).toBeGreaterThan(0);
    expect(reads).toBe(1);
  });
});

group("changing settings", () => {
  const source = { name: "charger_source_priority", value: "Solar first", options: ["Solar first", "Solar only", "Utility first"] };
  const level = { name: "to_grid_battery_capacity", value: "30", min: 10, max: 80 };
  it("sends only another value that the inverter takes", () => {
    expect(["Solar only", "Solar first", "Grid first", ""].map(v => usable(source, v))).toEqual([true, false, false, false]);
    expect(["10", "80", "30", "9", "81", "", "4.5", "-20", "1e1"].map(v => usable(level, v))).toEqual([true, true, false, false, false, false, false, false, false]);
  });
  it("uses the page's words, and the inverter's for a mode it does not know", () => {
    expect(shown(source, "Utility first")).toBe("Grid first");
    expect(shown(source, "Solar only")).toBe("Solar only");
    expect(shown(source, null)).toBe("Not known");
    expect(shown(level, "30")).toBe("30%");
    expect(plain("13% must be at least 5 above shutdown_battery_capacity, 12%")).toBe("13% must be at least 5 above “Switch off at”, 12%");
  });
  it("has a page only where something can be changed", () => {
    const page = pages.find(p => p.id === "settings")!, site = (more: object, inverter?: number) => makeSite({ title: "x", timeZone: "UTC", ...more, systems: [{ id: "a", name: "A", driver: "srne", source: { type: "demo" }, inverter }] });
    const control = { url: "settings", signIn: "/" };
    expect([site({ control }, 2), site({ control }), site({}, 2)].map(s => page.shown!(s.systems[0]!, s))).toEqual([true, false, false]);
  });
  it("says what each setting does", () => { for (const name of ["output_source_priority", "charger_source_priority", "to_grid_battery_capacity", "back_to_battery_capacity", "shutdown_battery_capacity"]) expect(hintOf(name), labelOf(name)).not.toBe(""); });
  it("warns that power can be lost", () => expect(warning("output_source_priority", "Solar first")).toContain("cut out"));
});
