/* The solar still to come, as automations are told it: by the cases that the server's version is held to as well
   (control/tests/test_solar_predict.py), and in the playback of the last 24 hours. */
import { readFileSync } from "node:fs";
import { afterEach, describe as group, expect, it, vi } from "vitest";
import { makeSite, type System } from "../src/core/config";
import { readFlows, walk, type Step, type Values } from "../src/core/flow";
import { expected } from "../src/core/predict";
import { DAY, makeClock } from "../src/core/time";
import type { Point, SiteConfig, Span } from "../src/core/types";
import { readDay } from "../src/pages/Automations";
import { solarAhead } from "../src/pages/power";

interface Case { name: string; zone: string; at: number; last?: number; days: [midnight: number, shape: string, times: number][]; holes?: [number, number][]; since?: string; wrongClock?: [string, string][]; expect: { solarLeft: number; solarTomorrow: number } | null }
const shared = JSON.parse(readFileSync(new URL("../../control/tests/solar_cases.json", import.meta.url), "utf8")) as {
  shapes: Record<string, number[]>; cases: Case[]; reads: { at: number; site: SiteConfig; asked: Record<string, { query: string; start: number; end: number; step: number }> }; walks: { root: Step; ends: [Values, string | null][] };
};
function points(c: Case): Point[] {
  const clock = makeClock(c.zone), out: Point[] = [];
  for (const [midnight, shape, times] of c.days)
    for (let at = midnight + 900; at <= Math.min(clock.addDays(midnight, 1), c.last ?? c.at); at += 900)
      if (!c.holes?.some(([a, b]) => at > a && at <= b)) out.push([at, shared.shapes[shape]![Math.min(23, Math.floor((at - 900 - midnight) / 3600))]! * times]);
  return out;
}

group("what the server must say too", () => {
  for (const c of shared.cases) it(c.name, () => {
    const clock = makeClock(c.zone), wrong = (c.wrongClock ?? []).map(span => span.map(clock.parse));
    const found = expected(points(c), c.at, clock, c.since ? clock.parse(c.since) : 0, day => wrong.some(([a, b]) => day >= a! && day < b!));
    if (!c.expect) return expect(found).toBeNull();
    expect(found!.left).toBeCloseTo(c.expect.solarLeft, 6);
    expect(found!.tomorrow).toBeCloseTo(c.expect.solarTomorrow, 6);
  });
  it("goes the same way through a flow", () => {
    const { root, ends } = shared.walks;
    expect(readFlows(JSON.stringify([{ id: "x", name: "x", scope: "each", wait: 0, root }]))).not.toBeNull();
    for (const [values, end] of ends) expect(walk(root, values).end?.id ?? null).toBe(end);
  });
  it("reads the same", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string) => { asked.push(url); return Promise.resolve(new Response('{"data":{"result":[]}}')); });
    const { at, site, asked: wanted } = shared.reads, { clock, systems } = makeSite(site);
    for (const s of systems) await solarAhead(s, clock, at);
    expect(asked.map(url => { const p = new URL(url, "http://x/").searchParams; return { query: p.get("query"), start: +p.get("start")!, end: +p.get("end")!, step: +p.get("step")! }; })).toEqual(Object.values(wanted));
  });
});

group("the playback", () => {
  const clock = makeClock("Africa/Nairobi"), today = clock.parse("2026-07-20"), noon = today + DAY / 2;
  /** Every day 1000 W from 6 to 18, but `later` after noon today or yesterday. */
  const house = (changed: number, later: number, silent = Infinity) => ({
    since: 0, wrongClock: [], driver: { metrics: { solarPower: "x" } },
    source: { series: (_: string, { t0, t1, step }: Span) => {
      const out: Point[] = [];
      for (let t = t0; t <= t1; t += step) { const h = (t - clock.midnight(t - 1)) / 3600, usual = h > 6 && h <= 18 ? 1000 : 0; if (t <= silent) out.push([t, t > changed ? later : usual]); }
      return Promise.resolve(out);
    } },
  }) as unknown as System;
  const play = async (s: System) => { vi.useFakeTimers({ now: noon * 1000 }); return (await readDay([s], null, clock, true)).day[0]!; };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("knows at each moment only what was known then", async () => {
    const cut = today - 6 * 3600, usual = await play(house(Infinity, 0)), other = await play(house(cut, 5000));   // from 18:00 yesterday
    const before = (m: typeof usual) => m.filter(x => x.at <= cut).map(x => x.values);
    expect(before(usual)).toHaveLength(73);
    expect(before(other)).toEqual(before(usual));
    expect(other.at(-1)!.values).not.toEqual(usual.at(-1)!.values);
    expect(usual[0]!.values.solarLeft).toBeCloseTo(6);
    expect(usual.find(m => m.at === today + 300)!.values.solarLeft).toBeCloseTo(12);
    expect(usual.every(m => Math.abs(m.values.solarTomorrow! - 12) < 1e-6)).toBe(true);
  });
  it("knows nothing while the inverter is silent", async () => {
    const day = await play(house(Infinity, 0, today));
    expect(day.filter(m => m.at <= today).every(m => m.values.solarLeft != null)).toBe(true);
    expect(day.filter(m => m.at > today).some(m => "solarLeft" in m.values || "solarTomorrow" in m.values)).toBe(false);
  });
});
