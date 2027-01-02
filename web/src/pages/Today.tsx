import type { ReactNode } from "react";
import { DAY, HM, W, kW, kwh, now, useHere, useLoad, watts, type Colour, type Energies, type Energy, type InverterDriver, type Point, type SiteConfig } from "../core";
import { BarChart } from "../components/BarChart";
import { Legend } from "../components/Legend";
import { LineChart } from "../components/LineChart";
import { Chip, Panel, Part, tint } from "../components/ui";
import { SolarCheck } from "./SolarCheck";
import { barsOf, energyLegend, harvest, solarAhead } from "./power";

type Total = Energy | "free";
const TOTALS: [key: Total, name: string, colour: Colour][] = [["used", "Used", "house"], ["solar", "Solar made", "solar"], ["grid", "From grid", "grid"], ["into", "Into battery", "battery"], ["out", "From battery", "battery"], ["free", "Without grid", "ink-2"]];
/* More sun and less grid are good; what goes through the battery is neither. */
const GOOD: Partial<Record<Total, 1 | -1>> = { solar: 1, free: 1, used: -1, grid: -1 };
const STEP = 900;

/** kWh the grid did not have to supply, or null when too little was used to say. */
export const free = (e: Energies) => e.used != null && e.used > .05 && e.grid != null ? Math.max(0, e.used - e.grid) : null;
/** Whether that can be said for this inverter at all. */
export const knowsFree = (driver: InverterDriver) => !!(driver.energy.used && driver.energy.grid);
/** What that would have cost from the grid, at the one price the site has. null: not known. */
export const saved = (e: Energies, { tariff }: SiteConfig) => { const f = free(e); return f == null || !tariff ? null : f * tariff.perKwh; };
export const money = (v: number | null, { locale }: SiteConfig) => v == null ? "–" : Math.round(v).toLocaleString(locale ?? "en-GB");
/** Power used without the grid, in % of what was used. */
export const share = (e: Energies) => { const f = free(e); return f == null ? null : f / e.used! * 100; };

/** Today against yesterday, hour by hour, and what it saved. */
export function Today() {
  const { system, clock, site } = useHere(), { source, driver } = system;
  const got = useLoad(async () => {
    const t = now(), start = clock.midnight(t), before = clock.addDays(t, -1), span = Math.max(60, t - start);
    const [today, then, all, month, load, sun, left, k, ahead, steps] = await Promise.all([source.energy(span, t), source.energy(span, before + span), source.energy(start - before, start), source.energy(Math.max(60, t - clock.monthStart(t)), t),
      source.peak("loadPower", span, t), source.peak("solarPower", span, t), driver.metrics.forecastLeft ? source.average("forecastLeft", 300) : null, harvest(system), solarAhead(system, clock, t),
      source.energySteps({ t0: before + STEP, t1: Math.floor((t - before) / STEP) * STEP + before, step: STEP })]);
    // A weather forecast knows more than the days before do.
    const forecast = k && left != null ? left * k : null;
    return { t, start, before, today, then, all, month, load, sun, ahead, forecast, coming: forecast ?? ahead?.left ?? null, steps };
  });

  const totals = TOTALS.filter(([k]) => k === "free" ? knowsFree(driver) : driver.energy[k]), bars = barsOf(driver);
  /* Quarter-hour increases added up from each midnight. */
  const climb = (key: Energy, from: number): Point[] => {
    let sum = 0;
    return [[from, 0], ...(got!.steps[key] ?? []).filter(([t]) => t > from && t <= from + DAY).map(([t, v]): Point => [t, sum += v])];
  };
  const climbFree = (from: number): Point[] => {
    const grid = new Map(climb("grid", from));
    return climb("used", from).filter(([t, used]) => used > .05 && grid.has(t)).map(([t, used]) => [t, Math.max(0, used - grid.get(t)!) / used * 100]);
  };
  const cell = ([key, name, colour]: (typeof TOTALS)[number]) => {
    const pct = key === "free", unit = pct ? "%" : "kWh";
    if (!got) return <div key={key} style={tint(colour)}><dt>{name}</dt><dd>&nbsp;</dd><p>&nbsp;</p><LineChart series={undefined} t0={0} t1={DAY} step={STEP} height={130} format={String} /></div>;
    const { t, start, before } = got, of = (e: Energies) => pct ? share(e) : e[key] ?? null, a = of(got.today), b = of(got.then), whole = of(got.all);
    const say = (v: number | null) => v == null ? "–" : pct ? `${Math.round(v)}` : kwh(v), change = a == null || b == null ? null : pct ? Math.round(a) - Math.round(b) : +(+a.toFixed(1) - +b.toFixed(1)).toFixed(1);
    const good = GOOD[key] ?? 0, tone: Colour = !change || !good ? "ink-2" : change * good > 0 ? "good" : "bad";
    const mine = pct ? climbFree(start) : climb(key, start);
    // Yesterday is drawn a day later, so the two lines share the clock.
    const theirs = (pct ? climbFree(before) : climb(key, before)).map(([at, v]): Point => [at + start - before, v]);
    if (a != null && (mine.at(-1)?.[0] ?? 0) < t) mine.push([t, a]);
    return <div key={key} style={tint(colour)}>
      <dt>{name}</dt><dd>{say(a)} <small>{pct && a == null ? "" : unit}</small></dd>
      {/* Yesterday is given up to this time of day first: against a whole day, today looks poor until evening. */}
      <p title={`Yesterday: ${say(b)} ${unit} by now, ${say(whole)} ${unit} by midnight`}>{change != null && <><Chip colour={tone}>{change > 0 ? "▲" : change < 0 ? "▼" : "="} {change ? `${Math.abs(change)}${pct ? " points" : ""}` : "level"}</Chip></>}</p>
      <LineChart series={[{ name: "Today", colour, points: mine }, { name: "Yesterday", colour: "ink-2", points: theirs, dashed: true }]} t0={start} t1={clock.addDays(start, 1)} step={STEP} height={130}
        lo={0} hi={pct ? 100 : undefined} area="Today" legend="today" format={v => pct ? `${Math.round(v)}%` : `${v.toFixed(1)} kWh`} axis={v => pct ? `${v}%` : v} />
    </div>;
  };

  const hourly = got && Array.from({ length: Math.ceil((got.t - got.start) / 3600) }, (_, i) => got.start + i * 3600).map(h => ({
    label: clock.format(h, HM), long: `${clock.format(h, HM)} to ${clock.format(h + 3600, HM)}`,
    values: Object.fromEntries(bars.map(([key]) => [key, (got.steps[key] ?? []).reduce((sum, [t, v]) => t > h && t <= h + 3600 ? sum + v : sum, 0)])),
  }));
  return <>
    {totals.length > 0 && <Panel title="Today so far, against yesterday" side={<Legend name="today" entries={[["Today", "ink", "line"], ["Yesterday", "ink-2", "dash"]]} />}><dl className="multi">{totals.map(cell)}</dl></Panel>}
    {bars.length > 0 && <Panel title="Hour by hour today, kWh" side={<Legend name="energy" entries={energyLegend(driver)} />}><BarChart rows={hourly} bars={bars} height={200} format={v => `${v.toFixed(2)} kWh`} legend="energy" /></Panel>}
    {got?.ahead && <Panel title="Solar today and tomorrow" side={<Legend name="ahead" entries={[["Solar", "solar", "line"], ["Expected", "solar", "dash"]]} />}>
      <LineChart series={[{ name: "Solar", colour: "solar", points: got.ahead.made }, { name: "Expected", colour: "solar", points: got.ahead.points, dashed: true }]} t0={got.start} t1={clock.addDays(got.start, 2)} step={STEP}
        height={200} format={W} axis={kW} zero area="Solar" legend="ahead" />
      <p className="note">Expected from what the panels made on the last {got.ahead.days} whole days, not from the weather.</p>
    </Panel>}
    <SolarCheck />
    <section className="panel clip"><dl className="today">{got && <>
      {site.tariff && knowsFree(driver) && <Cell name="Saved today" value={<><small>{site.tariff.symbol}</small> {money(saved(got.today, site), site)}</>}>{site.tariff.symbol} {money(saved(got.month, site), site)} this month</Cell>}
      <Highest name="Highest load today" peak={got.load} />{driver.metrics.solarPower && <Highest name="Most solar today" peak={got.sun} />}
      {got.coming != null && got.today.solar != null && <Cell name="Solar still to come today" value={kwh(got.coming)} unit="kWh">
        <Part colour="solar" percent={100 * got.today.solar / Math.max(.01, got.today.solar + got.coming)} title={got.forecast != null ? "The forecast, scaled to what the panels really make" : "From the days before, and how today has gone so far"} />{kwh(got.today.solar)} of {kwh(got.today.solar + got.coming)} kWh made
      </Cell>}
      {got.ahead && <Cell name="Solar expected tomorrow" value={kwh(got.ahead.tomorrow)} unit="kWh">{kwh(got.ahead.range[0])} to {kwh(got.ahead.range[1])} kWh on most days</Cell>}
    </>}</dl></section>
  </>;
}
function Cell({ name, value, unit = "", children }: { name: string; value: ReactNode; unit?: string; children?: ReactNode }) {
  return <div><dt>{name}</dt><dd>{value} <small>{unit}</small></dd><p>{children}</p></div>;
}
function Highest({ name, peak }: { name: string; peak: Point | null }) {
  const { clock } = useHere();
  if (!peak || peak[1] <= 0) return <Cell name={name} value="–" />;
  const [value, unit] = watts(peak[1]);
  return <Cell name={name} value={value} unit={unit}>at {clock.format(peak[0], HM)}</Cell>;
}
