import { useRef } from "react";
import { DM, kwh, now, useHere, useLoad, type Colour, type Hindsight } from "../core";
import { BarChart } from "../components/BarChart";
import { Legend } from "../components/Legend";
import { Panel } from "../components/ui";
import { solarBefore } from "./power";

const BARS: [key: string, name: string, colour: Colour, faint?: boolean][] = [["expected", "Expected", "solar", true], ["made", "Made", "solar"]];

/** What was expected of the last days beside what the panels made. Nothing, when there are too few days to judge by. */
export function SolarCheck() {
  const { system, clock } = useHere(), kept = useRef<{ today: number; past: Hindsight | null }>(null);
  const past = useLoad(async () => {
    const t = now(), today = clock.midnight(t);
    // Whole days change only at midnight, and this is a month of readings.
    if (kept.current?.today !== today) kept.current = { today, past: await solarBefore(system, clock, t) };
    return kept.current.past;
  });
  if (!past) return null;
  const rows = past.days.map(({ day, expected, made }) => ({ label: clock.format(day, DM), long: clock.format(day, { weekday: "short", ...DM }), values: { expected, made } }));
  return <Panel title="Solar expected and made, kWh" side={<Legend name="check" entries={[["Expected", "solar", "band"], ["Made", "solar"]]} />}>
    <BarChart rows={rows} bars={BARS} height={200} format={v => `${kwh(v)} kWh`} legend="check" />
    <p className="note"><b>{kwh(past.off)} kWh</b> off on average, over {past.days.length} whole days. Expected is as of the evening before.</p>
  </Panel>;
}