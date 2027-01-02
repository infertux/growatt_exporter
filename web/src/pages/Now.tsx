import { DAY, HM, W, kW, nights, now, percent, useHere, useLoad } from "../core";
import { BatteryBar } from "../components/BatteryBar";
import { Flow } from "../components/Flow";
import { GridMonth } from "../components/GridMonth";
import { Legend, type LegendEntry } from "../components/Legend";
import { LineChart, type Band } from "../components/LineChart";
import { Today } from "./Today";
import { batteryAhead, harvest, lastDay, powerLegend, powerOf, readSeries } from "./power";

export function Now() {
  const { live, system } = useHere(), grid = system.driver.metrics.gridVolts != null;
  return <>
    {/* A fault is said in words. Otherwise the pictures say it, and this is for screen readers. */}
    {live && <h1 id="headline" className={live.idle ? "" : "sr"}>{live.headline}</h1>}
    <p id="why">{live?.why}</p>
    <BatteryBar today={useFullToday()} />
    <div className="grid now">
      <section className="panel flowing"><Flow state={live?.state ?? null} noInput={live?.noInput} />{grid && <GridMonth />}</section>
      <LastDay />
    </div>
    <Today />
  </>;
}

/** Whether the battery gets full today, in words. Nothing when that cannot be said, or it has been. */
function useFullToday(): string | undefined {
  const { live, system, clock } = useHere(), state = live && !live.latest.stopped ? live.state : null;
  const got = useLoad(async () => state && batteryAhead(system, clock, state, now()), [!state]);
  if (!got || state?.charge == null || state.charge >= system.fullAt) return;
  const by = `going by ${got.weather ? "the forecast" : "the days before"}`;
  // No better than a quarter of an hour, and never in the past.
  if (got.at != null) return `Likely full at about ${clock.format(Math.ceil(got.at / 900) * 900, HM)}, ${by}.`;
  return `Not expected to be full today${got.reach == null ? "" : `: it should reach about ${Math.floor(got.reach)}%`}, ${by}.`;
}

function LastDay() {
  const { system, clock, site, live } = useHere(), { source, driver } = system, battery = driver.metrics.charge != null;
  const got = useLoad(async () => {
    const span = lastDay(), [k, out, power, charge] = await Promise.all([harvest(system), source.outageSteps(span), readSeries(source, span, powerOf(driver)), source.series("charge", span)]);
    const forecast = k ? (await source.series("forecastPower", span)).map(([t, v]): [number, number] => [t, v * k]) : null;
    const bands: Band[] = site.place ? nights(clock, site.place, span.t0, span.t1).map(([from, to]) => ({ name: "Night", from, to, colour: "ink-2", opacity: .09 })) : [];
    for (const t of out) { const b = bands.at(-1); if (b?.name === "Grid out" && t - b.to <= span.step) b.to = t; else bands.push({ name: "Grid out", from: t - span.step, to: t, colour: "bad", opacity: .16 }); }
    return { span, bands, charge, power: forecast ? [...power, { name: "Solar forecast", colour: "solar" as const, points: forecast, dashed: true }] : power, forecast: !!forecast };
  });
  const full = useLoad(async () => {
    const t = now(), start = clock.midnight(t), [today, before] = await Promise.all([source.full(Math.max(300, t - start), t), source.full(DAY, start)]);
    return { t, ...today, before: before.got };
  });
  const said = () => {
    if (!full) return "";
    const { t, got, was, before } = full;
    if ([got, before].some(at => at != null && at > t - DAY)) return "";   // it is on the chart
    return (got ? `Got full today at ${clock.format(got, HM)}.` : was ? "Still full from yesterday." : "Not full yet today.") + (before ? ` Yesterday at ${clock.format(before, HM)}.` : "");
  };
  const span = got?.span ?? lastDay();
  return <section className="panel">
    <div className="top"><h2>Last 24 hours</h2><Legend name="now" entries={[...powerLegend(driver), ...got?.forecast ? [["Solar forecast", "solar", "dash"] as const] : [], ...site.place ? [["Night", "ink-2", "band"] as const] : [], ...driver.metrics.gridVolts ? [["Grid out", "bad", "band"] as const] : []].map(e => [...e] as LegendEntry)} /></div>
    <LineChart {...span} series={got?.power} bands={got?.bands} height={270} format={W} axis={kW} zero area="From battery" legend="now" />
    {battery && <>
      <div className="top" style={{ marginTop: 18 }}><h2>Battery charge</h2><span className="note" style={{ margin: 0 }}>{said()}</span></div>
      <LineChart {...span} series={got && [{ name: "Charge", colour: "battery", points: got.charge }]} bands={got?.bands} height={130} format={percent} lo={0} hi={100} area legend="now" levels={live?.levels}
        marks={[full?.before, full?.got].flatMap(at => at ? [{ at, value: system.fullAt, label: `Full ${clock.format(at, HM)}`, colour: "battery" as const }] : [])} />
    </>}
  </section>;
}
