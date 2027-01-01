import { describe as group, expect, it } from "vitest";
import { EXAMPLES, actText, automate, isCheck, question, readFlows, replay, say, steps, swap, timeValues, walk, type Check, type Flow, type Values } from "../src/core/flow";
import { prepared, understand } from "../src/core/automations";
import type { System } from "../src/core/config";
import { makeClock } from "../src/core/time";

const flow = (wait = 0): Flow => ({ id: "x", name: "x", scope: "each", wait, root: { id: "q", ask: "charge", op: "below", value: 30,
  yes: { id: "grid", ask: "mainVolts", op: "above", value: 200, yes: { id: "set", do: "set", setting: "charger_source_priority", to: "Solar first" }, no: { id: "tell", do: "alert", text: "Low" } },
  no: { id: "none", do: "nothing" } } });
const day = (charges: (number | undefined)[], more: Values = { mainVolts: 230 }) => charges.map((charge, i) => ({ at: i * 300, values: { ...more, charge } }));

group("a flow", () => {
  it("goes one way through the questions", () => {
    const { answers, end } = walk(flow().root, { charge: 29, mainVolts: 180 });
    expect([...answers]).toEqual([["q", true], ["grid", false]]);
    expect(end!.id).toBe("tell");
    expect(walk(flow().root, { charge: 30 }).end!.id).toBe("none");   // below 30 does not include 30
  });
  it("does nothing without the reading it asks for, and needs no others", () => {
    expect(walk(flow().root, {}).end).toBeNull();
    expect(walk(flow().root, { charge: 20 }).end).toBeNull();
    expect(walk(flow().root, { charge: 80 }).end!.id).toBe("none");
  });
  it("acts once the answer has held, and not again until it changes", () => {
    expect(replay(flow(10), day([50, 50, 50, 20, 20, 20, 20, 20])).happened.map(h => [h.at, h.act.id])).toEqual([[5 * 300, "set"]]);
    expect(replay(flow(10), day([50, 50, 50, 20, 20, 50, 20, 20])).happened).toEqual([]);   // never ten minutes
  });
  it("does not count what was already so at the start, or asking for the same setting again", () => {
    expect(replay(flow(), day([20, 20, 20])).happened).toEqual([]);
    expect(replay(flow(), day([50, 20, 50, 20])).happened).toHaveLength(1);
    expect(replay(flow(), day([50, 20, 50, 20], { mainVolts: 0 })).happened).toHaveLength(2);   // an alert is sent again
  });
  it("starts the wait again after a missing reading", () => expect(replay(flow(10), day([50, 50, 50, 20, undefined, 20, 20])).happened).toEqual([]));
  it("says it in words", () => {
    expect(question(flow().root as Check)).toBe("Battery below 30%?");
    expect(question({ id: "", ask: "hour", op: "above", value: 18.5, yes: flow().root, no: flow().root })).toBe("Time after 18:30?");
    expect([say("loadPower", 1234.4), say("daylight", 0), say("charge", undefined)]).toEqual(["1,234 W", "Down", "Not known"]);
    expect(actText({ id: "", do: "set", setting: "output_source_priority", to: "Utility first" })).toBe("Power source: Grid first");
  });
  it("replaces one box and leaves the rest", () => {
    const next = swap(flow().root, "grid", s => isCheck(s) ? s.no : s);
    expect(steps(next).map(s => s.id)).toEqual(["q", "tell", "none"]);
  });
  it("takes back what it kept, and nothing else", () => {
    expect(readFlows(JSON.stringify(EXAMPLES))).toEqual(EXAMPLES);
    const broken = (root: object) => readFlows(JSON.stringify([{ ...flow(), root }]));
    for (const root of [{ ...flow().root, ask: "moon" }, { ...flow().root, value: null }, { id: "a", do: "set", setting: "battery_type", to: "AGM" }, { ...flow().root, yes: undefined }]) expect(broken(root)).toBeNull();
    expect([readFlows(null), readFlows("{"), readFlows("{}")]).toEqual([null, null, null]);
  });
  it("knows the time and the sun where the house is", () => {
    const clock = makeClock("Africa/Nairobi"), noon = clock.parse("2027-01-01") + 12.5 * 3600;
    expect(timeValues(clock, noon, [-1.29, 36.82])).toEqual({ hour: 12.5, daylight: 1 });
    expect(timeValues(clock, noon + 9 * 3600, [-1.29, 36.82])).toEqual({ hour: 21.5, daylight: 0 });
    expect(timeValues(clock, noon)).toEqual({ hour: 12.5 });
  });
});
group("the server's automations", () => {
  const systems = [{ config: { id: "house", inverter: 1 } }, { config: { id: "srne", inverter: 2 } }] as System[], kept = (scope: unknown) => ({ version: 3, log: [], flows: [{ ...flow(), on: true, scope }] });
  it("go by the inverter's number there and by its name here", () => {
    for (const [there, here] of [["each", "each"], [2, "srne"], [7, "#7"]] as const) {
      const found = understand(kept(there), systems)!;
      expect(found.flows[0]!.scope).toBe(here);
      expect(prepared(found.flows, systems)).toEqual(kept(there).flows);
    }
  });
  it("are none when the service has none, or sends something else", () => expect([understand(undefined, systems), understand({ version: 1, flows: [{}] }, systems)]).toEqual([null, null]));
  it("begin as the setting is now, and turned off", () => {
    const f = automate("output_source_priority", "Utility first", "srne", 40);
    expect(f.on).toBe(false);
    for (const charge of [20, 80]) expect(walk(f.root, { charge }).end).toMatchObject({ do: "set", to: "Utility first" });
  });
});
