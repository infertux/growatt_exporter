// @vitest-environment happy-dom
/* The page itself, on a store and a settings service that are made up: what it says when they are slow, fail or change. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { makeSite } from "../src/core/config";
import type { SiteConfig } from "../src/core/types";
import demoConfig from "../public/config.json";

const config = (more: Partial<SiteConfig> = {}): SiteConfig => ({
  title: "Solar", timeZone: "Africa/Nairobi",
  systems: [["house", "House", 1], ["shop", "Workshop", 2]].map(([id, name, inverter]) => ({ id, name, inverter, driver: "growatt-spf", source: { type: "victoria-metrics" }, since: "2026-12-20" })),
  ...more,
} as SiteConfig);

const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const found = (rows: Record<string, number>) => reply({ data: { result: Object.entries(rows).map(([r, v]) => ({ metric: { r }, value: [0, String(v)], values: [] })) } });
const fails = () => reply({}, 503);
/** As fetch does it: nothing, until it is called off. */
const hangs = (signal?: AbortSignal | null) => new Promise<Response>((_, no) => signal?.addEventListener("abort", () => no(new Error("timed out"))));
const second = (query: string) => query.includes("inverter_2");

let store: (query: string, signal?: AbortSignal | null) => Promise<Response> | undefined;
let service: { version: number; flows: object[]; posted: { version: number; flows: { name: string; on: boolean }[] }[] };
let tokens: { version: number; left: number | null; [more: string]: unknown } | undefined, bought: object[];
let load: number, open: number, root: Root, host: HTMLElement;

/** A store with everything in order. */
function answer(query: string) {
  if (query.startsWith("union(") && query.includes('"loadPower")')) return found({ loadPower: load, solarPower: 900, gridPower: 0, gridVolts: 230, batteryPower: 400, charge: 70, outputVolts: 230 });
  if (query.startsWith("union(") && query.includes('"used")')) return found({ used: 6, solar: 4, grid: 2, into: 1, out: 1 });
  if (query.startsWith("min(time()")) return found({ "": 3 });
  if (query.startsWith("sum(increase(")) return found({ "": 30 });
  return found({});
}
function settings(init?: RequestInit) {
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body)), asked = body.automations;
    if (body.tokens) {
      bought.push(body.tokens);
      if (body.tokens.version !== tokens!.version) return reply({ error: "The tokens were changed meanwhile. Look at them again first." }, 409);
      tokens = { ...tokens!, version: tokens!.version + 1, left: body.tokens.left ?? (tokens!.left ?? 0) + (body.tokens.add ?? 0), warn: body.tokens.warn ?? tokens!.warn };
      return reply({ tokens });
    }
    service.posted.push(asked);
    if (asked.version !== service.version) return reply({ error: "The automations were changed somewhere else. Load the page again." }, 409);
    service.version++; service.flows = asked.flows;
  }
  return reply({ user: "me", inverters: {}, tokens, automations: { version: service.version, flows: service.flows, log: [] } });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 2, 12) });
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });  // on the same clock
  vi.spyOn(console, "error").mockImplementation(() => {});
  Element.prototype.scrollIntoView = () => {};
  store = () => undefined; load = 500; open = 0; tokens = undefined; bought = [];
  service = { version: 1, posted: [], flows: [{ id: "a", name: "Weak grid", scope: "each", wait: 10, on: true, root: { id: "r", do: "nothing" } }] };
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://x/"), query = url.searchParams.get("query") ?? "";
    if (url.pathname.startsWith("/settings")) return settings(init);
    open++;
    return (store(query, init?.signal) ?? answer(query)).finally(() => { open--; });
  });
  sessionStorage.clear(); localStorage.clear();
  document.head.innerHTML = '<link id="icon" href="data:image/svg+xml,%23c0840c">';
  start();
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function start() { host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
const pass = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
async function show(hash: string, site = config()) { location.hash = hash; act(() => root.render(<App site={makeSite(site)} />)); await pass(.1); }
const status = () => document.getElementById("fresh")!.textContent, text = () => host.textContent!;
const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent === name);
const press = async (name: string) => { act(() => button(name)!.click()); await pass(.1); };
function rename(name: string) {
  const input = host.querySelector<HTMLInputElement>("input.title")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("does not call readings live when the store hangs, and does not pile up requests", async () => {
  await show("#house");
  expect(status()).toBe("Live, 3 s ago");
  store = (_, signal) => hangs(signal);
  await pass(16);
  expect(status()).toBe("Cannot reach the readings");
  await pass(300);
  expect(open).toBeLessThan(30);
  store = () => undefined;
  await pass(16);
  expect(status()).toBe("Live, 3 s ago");
});

it("keeps the other inverters going when one hangs", async () => {
  await show("#all");
  expect(status()).toBe("2 live");
  store = (query, signal) => second(query) ? hangs(signal) : undefined;
  load = 3000;
  await pass(6);
  expect(host.querySelector(".cards")!.textContent).toMatch(/3\.0|3,?000/);
  await pass(10);
  expect(status()).toBe("1 of 2 not reporting");
});

it("shows the inverters that answer while another has yet to, from the start", async () => {
  store = (query, signal) => second(query) ? hangs(signal) : undefined;
  await show("#all");
  const cards = [...host.querySelectorAll(".cards > *")].map(c => c.textContent);
  expect(cards[0]).not.toContain("Loading");
  expect(cards[1]).toContain("Loading");
  expect(status()).toBe("Loading");
});

it("waits for the main meter before it speaks of an outage", async () => {
  store = (query, signal) => query.includes("meters_mains") ? hangs(signal) : undefined;
  await show("#house", config({ mains: { name: "Main grid", topic: "meters_mains", source: { type: "victoria-metrics" } } }));
  expect(status()).toBe("Loading");
  await pass(11);
  expect(status()).toMatch(/^Live/);
});

it("says which inverter a sum is without", async () => {
  await show("#all");
  expect(text()).toContain("12.0 kWh");
  expect(text()).not.toContain("could not be read");
  store = query => second(query) && query.includes('"used")') ? fails() : undefined;
  await pass(125);
  expect(text()).toContain("Today's kWh is without Workshop, which could not be read.");
});

const control = { control: { url: "settings", signIn: "/login?to=" } };

it("saves automations", async () => {
  await show("#house/automations", config(control));
  rename("Other");
  await press("Save");
  expect(service.posted).toMatchObject([{ version: 1, flows: [{ name: "Other", on: true }] }]);
  expect(text()).toContain("Saved.");
  rename("Third");
  await press("Save");
  expect(service.posted[1]!.version).toBe(2);
});

/** Turned off on another device. */
const elsewhere = () => { service.version++; service.flows = service.flows.map(f => ({ ...f, on: false })); };

it("does not undo what another device changed meanwhile", async () => {
  await show("#house/automations", config(control));
  rename("Other");
  elsewhere();
  await pass(11);
  expect(text()).toContain("Someone else changed the automations");
  expect(button("Save")).toBeUndefined();
  await press("Undo changes");
  expect(host.querySelector<HTMLInputElement>("input.title")!.value).toBe("Weak grid");
  expect(button("Turn on")).toBeDefined();
  expect(service.posted).toEqual([]);
});

it("nor when it has not heard of it yet, or was loaded again", async () => {
  await show("#house/automations", config(control));
  rename("Other");
  elsewhere();
  await press("Save");
  expect(service.posted[0]!.version).toBe(1);
  expect(service.flows).toMatchObject([{ name: "Weak grid", on: false }]);
  act(() => root.unmount());
  start();
  await show("#house/automations", config(control));
  expect(host.querySelector<HTMLInputElement>("input.title")!.value).toBe("Other");
  expect(text()).toContain("Someone else changed the automations");
});

const grid = { ...control, mains: { name: "Main grid", topic: "meters_mains", source: { type: "victoria-metrics" } } };
const counted = { version: 4, left: 21.5, perDay: 7, emptyAt: Date.UTC(2027, 0, 5, 14) / 1000, level: 0, warn: 3, last: null, counted: Date.UTC(2027, 0, 2, 12) / 1000 };
async function put(label: string, value: string, name: string) {
  const input = document.getElementById([...host.querySelectorAll("label")].find(l => l.textContent === label)!.htmlFor) as HTMLInputElement;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  if (button(name)) await press(name);
}

it("shows the grid tokens, and adds what was bought once", async () => {
  tokens = counted;
  await show("#all", config(grid));
  expect(text()).toMatch(/21\.5 kWh.*3 days.*Until Tue,? 5 Jan/);
  await put("Units bought", "50.4", "Add");
  expect(bought).toEqual([{ version: 4, add: 50.4 }]);
  expect(text()).toContain("71.9 kWh");
  expect(text()).toContain("50.4 kWh added.");
  await put("Warn me before they run out", "5", "Change");
  expect(bought[1]).toEqual({ version: 5, warn: 5 });
  expect(text()).toContain("You will hear of it 5 days before.");
  expect(button("Change")).toBeUndefined();
  tokens = { ...tokens, version: 9 };   // on another device
  await put("Units bought", "50.4", "Add");
  expect(text()).toContain("The tokens were changed meanwhile.");
});

it("asks what the meter shows first, and says when nothing is counted", async () => {
  tokens = { ...counted, left: null, perDay: null, emptyAt: null };
  await show("#all", config(grid));
  expect(text()).not.toContain("Units bought");
  await put("The meter shows", "-1", "Set");
  expect(bought).toEqual([]);
  await put("The meter shows", "0", "Set");
  expect(bought).toEqual([{ version: 4, left: 0 }]);
  expect(text()).toContain("These should be used up.");
  await pass(1000);
  expect(text()).toContain("Not counting: the main grid meter has not been heard since");
});

it("has no grid tokens where the service does not count them", async () => {
  await show("#all", config(grid));
  expect(text()).not.toContain("Grid tokens");
});

it("says what solar to expect, and nothing of it when there are too few readings", async () => {
  await show("#house", demoConfig as unknown as SiteConfig);
  expect(text()).toContain("Solar today and tomorrow");
  expect(text()).toMatch(/Solar still to come today\d/);
  expect(text()).toMatch(/Solar expected tomorrow\d/);
  expect(text()).toMatch(/Solar expected and made, kWh.*\d\.\d kWh off on average, over 14 whole days/);
  act(() => root.unmount());
  start();
  await show("#house");
  expect(text()).toContain("Most solar today");
  expect(text()).not.toMatch(/Solar today and tomorrow|expected tomorrow|expected and made/);
});

it("reads the days before only once a day", async () => {
  let reads = 0;
  store = query => { if (query.startsWith("avg(avg_over_time(") && query.includes("pv_power") && query.includes("[900s]")) reads++; return undefined; };
  await show("#house", { ...config(), systems: config().systems.map(s => ({ ...s, since: "2026-11-01" })) });
  const first = reads;
  expect(first).toBe(2);   // the prediction, and how good it was
  await pass(600);
  expect(reads).toBe(first + 5);   // the prediction only
});

it("asks about the solar still to come, and waits when it is not known", async () => {
  const t = Date.now() / 1000, whole = Array.from({ length: 13 * 96 }, (_, i) => [t - i * 900, "1000"]).reverse();
  const site = config({ control: { url: "settings", signIn: "/login?next=" } });
  service.flows = [{ id: "a", name: "Dull", scope: 1, wait: 0, on: false, root: { id: "r", ask: "solarTomorrow", op: "below", value: 24.5, yes: { id: "y", do: "alert", text: "Dull" }, no: { id: "n", do: "nothing" } } }];
  store = query => query.includes("solar_pv_power") && query.includes("[900s]") ? reply({ data: { result: [{ metric: {}, values: whole }] } }) : undefined;
  await show("#house/automations", site); await pass(1);
  expect(text()).toContain("Solar expected tomorrow below 24.5 kWh?");
  expect(host.querySelector(".outcome")!.textContent).toBe("HouseSend an alert: Dull");
  expect(host.querySelector(".told")!.textContent).toBe("24 kWh");
  store = query => query.includes("solar_pv_power") && query.includes("[900s]") ? fails() : undefined;
  await pass(300);
  expect(host.querySelector(".outcome")!.textContent).toContain("a reading is missing");
});

it("says whether the battery gets full today, and not also when it would at the rate of now", async () => {
  // 5 kWh, charging at 15:00 in Nairobi, after days of 1 kW from 6 to 18 and a house that uses 200 W.
  const now = { loadPower: 200, solarPower: 1000, gridPower: 0, gridVolts: 230, batteryPower: 800, charge: 40, outputVolts: 230 };
  let latest: Record<string, number> = { ...now, capacity: 5 };
  vi.stubGlobal("fetch", (input: string) => {
    const url = new URL(input, "http://x/"), query = url.searchParams.get("query") ?? "", load = query.startsWith("avg(avg_over_time(solar_load_power");
    if (query.startsWith("union(") && query.includes('"loadPower")')) return found(latest);
    if (!url.pathname.endsWith("query_range") || !load && !query.startsWith("avg(avg_over_time(solar_pv_power{")) return answer(query);
    const [start, end, step] = ["start", "end", "step"].map(k => +url.searchParams.get(k)!) as [number, number, number], values: [number, string][] = [];
    for (let at = start; at <= end; at += step) { const hour = (at + 3 * 3600 - 1) % 86400 / 3600; values.push([at, String(load ? 200 : hour >= 6 && hour < 18 ? 1000 : 0)]); }
    return reply({ data: { result: [{ metric: {}, values }] } });
  });
  await show("#house");
  await pass(.1);
  const hero = () => host.querySelector("#hero")!.textContent!;
  expect(hero()).toContain("Not expected to be full today: it should reach about 83%, going by the days before.");   // 3 h * (950 - 222) W
  expect(hero()).not.toContain("Full in about");
  latest = { ...latest, charge: 80 };
  await pass(6); await pass(120);
  expect(hero()).toMatch(/Likely full at about 16:\d\d, going by the days before\./);
  latest = { ...latest, charge: 98 };
  await pass(6);
  expect(hero()).not.toMatch(/Likely full|Not expected/);
  latest = { ...now };   // no battery size
  await pass(6); await pass(120);
  expect(hero()).not.toMatch(/Likely full|Not expected/);
});

const demo = demoConfig as unknown as SiteConfig, tariff = { symbol: "KSh", perKwh: 28 };
const table = () => [...host.querySelectorAll('[aria-label="Totals table"] tr')].map(r => [...r.children].map(c => c.textContent));
const column = (name: string) => { const [head, ...rows] = table(), i = head!.indexOf(name); return i < 0 ? undefined : rows.map(r => r[i]); };
/** Presses Download CSV. The file's name, and its rows by heading. */
async function file() {
  let blob: Blob | undefined, name = "";
  vi.spyOn(URL, "createObjectURL").mockImplementation(b => { blob = b as Blob; return "blob:x"; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { name = this.download; });
  await press("Download CSV");
  const [head, ...rows] = (await blob!.text()).replace(/^\uFEFF/, "").trimEnd().split("\r\n").map(l => l.split(","));
  return { name, head: head!, rows: rows.map(r => Object.fromEntries(head!.map((h, i) => [h, r[i]]))) };
}

/** Whole days in a store: what each day's end says, for the days since 20 December. The last one is stuck. */
function history(grid: (day: number) => number | null) {
  const first = Date.UTC(2026, 11, 20, 21) / 1000, days = Array.from({ length: 13 }, (_, i) => first + i * 86400);
  const line = (r: string, v: (day: number) => number | null) => ({ metric: { r }, values: days.flatMap((t, i) => v(i) == null ? [] : [[t, String(v(i))]]) });
  vi.stubGlobal("fetch", (input: string) => {
    const url = new URL(input, "http://x/"), query = url.searchParams.get("query") ?? "";
    if (!url.pathname.endsWith("query_range")) return answer(query);
    return reply({ data: { result: query.includes('"used")') ? [line("used", () => 10), line("grid", grid)] : query.startsWith("count_over_time") ? [line("", i => i === 12 ? 5 : 0)] : [] } });
  });
}

it("says the same saved this month on Totals as on Now", async () => {
  vi.setSystemTime(Date.UTC(2027, 0, 20, 12));
  await show("#house", demo);
  const [, today, month] = text().match(/Saved todayKSh ([\d,]+)\s*KSh ([\d,]+) this month/)!;
  await show("#house/totals", demo);
  expect(column("Saved")![0]).toBe(`KSh ${today}`);
  await press("Months");
  expect(column("Saved")![0]).toBe(`KSh ${month}`);
  expect(text()).toContain("Saved is at today's price, KSh 28 a unit.");
});

it("counts no saving for days without usable readings, or without the grid's", async () => {
  history(day => day === 3 ? null : 4);
  await show("#house/totals", config({ tariff }));
  const days = column("Saved")!;   // newest first: today, the stuck day, then the whole ones
  expect(days.slice(0, 3)).toEqual(["KSh 112", "–", "KSh 168"]);
  expect(days.filter(d => d === "–")).toHaveLength(2);
  await press("Months");
  expect(column("Saved")).toEqual(["KSh 112", `KSh ${(11 * 6 * 28).toLocaleString("en-GB")}`]);
  expect(column("Without grid")).toEqual(["67%", "60%"]);
  const { rows, name } = await file();
  expect(name).toBe("house-months-2027-01-02.csv");
  expect(rows.map(r => [r.Month, r["Used (kWh)"], r["Saved at today's price (KSh)"]])).toEqual([["2026-12", "120", "1848"], ["2027-01", "6", "112"]]);
  await press("Days");
  const stuck = (await file()).rows.find(r => r.Day === "2027-01-01")!;
  expect(Object.values(stuck).filter(Boolean)).toEqual(["2027-01-01", "House"]);
});

it("has no savings without a tariff", async () => {
  await show("#house/totals");
  expect(column("Without grid")).toBeDefined();
  expect(column("Saved")).toBeUndefined();
  expect(text()).not.toContain("today's price");
  expect((await file()).head.join()).not.toContain("Saved");
});

it("downloads the demo's totals, with a name that is no formula", async () => {
  await show("#house/totals", { ...demo, systems: demo.systems.map(s => ({ ...s, name: `=${s.name}` })) });
  const { head, rows, name } = await file();
  expect(name).toBe("house-days-2027-01-02.csv");
  expect(head).toEqual(["Day", "Inverter", "Used (kWh)", "Solar made (kWh)", "From grid (kWh)", "Without grid (%)", "Saved at today's price (KSh)", "Into battery (kWh)", "From battery (kWh)", "Battery full (time)", "Highest load (W)"]);
  expect(rows).toHaveLength(table().length - 1);
  expect(rows.at(-1)).toMatchObject({ Day: "2027-01-02", Inverter: "'=House" });
  for (const r of rows) for (const [h, v] of Object.entries(r)) if (/\((kWh|%|KSh|W)\)/.test(h)) expect(v).toMatch(/^\d+(\.\d{1,3})?$/);
});
