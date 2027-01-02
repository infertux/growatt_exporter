import { HM, IDLE, chargeOf, hours, now, useHere } from "../core";
import type { Live } from "../core/system";
import { useSwitches } from "../core/switches";
import { Toggle } from "./Legend";
import { css, tint } from "./ui";

/** How full the battery is, where it is heading, and the charges at which the inverter changes over.
    `today`: whether it gets full today. It counts on the sun and the use to come, so it stands in for the time at the rate of now. */
export function BatteryBar({ today }: { today?: string }) {
  const { live, clock } = useHere(), on = useSwitches(), s = live?.state;
  if (live && s?.charge == null) return null;
  const charge = s?.charge ?? 0, next = live?.next, levels = live?.levels ?? [], t = now();
  const about = next && Math.round((t + next.hours * 3600) / 900) * 900;   // no better than a quarter of an hour
  return <section className="panel" id="hero">
    <div className="heading">
      <div>{s && <><b>{chargeOf(s)}</b><small>{charge >= 99 ? "Full" : s.battery > IDLE ? "Charging" : s.battery < -IDLE ? "In use" : "Resting"}</small></>}</div>
      <div id="h-next">{next && about && !(today && next.what === "Full") && <><b title="At the rate of the last 15 minutes">{clock.format(about, clock.midnight(about) === clock.midnight(t) ? HM : { weekday: "short", ...HM })}</b><small>{next.what} in about {hours(next.hours)}</small></>}</div>
    </div>
    <div className="bar">
      <b style={{ width: `${charge}%` }} />
      {/* Dots run from the charge to where it is heading: on through the empty part, or back through the full one. */}
      {next && <svg style={{ left: `${Math.min(charge, next.to)}%`, width: `${Math.abs(next.to - charge)}%` }}><path d={next.to > charge ? "M8 6H3000" : "M3000 6H5"} stroke={css(next.to > charge ? "battery" : "panel")} /></svg>}
      {levels.filter(l => on("level", l.name)).map(l => <span key={l.name} style={{ left: `${l.at}%`, ...tint(l.colour) }} />)}
    </div>
    <div className="levels">{levels.map(l => <Toggle key={l.name} legend="level" name={l.name} style={tint(l.colour)}>{l.name}<b>{l.at}%</b></Toggle>)}</div>
    {today && <p className="note">{today}</p>}
  </section>;
}

/** The same, small: for a card. The marks are where the inverter changes over. */
export function ChargeBar({ live: { state, levels } }: { live: Live }) {
  if (state?.charge == null) return null;
  return <div className="charge"><div className="bar" role="img" aria-label={`Battery ${chargeOf(state)}. ${levels.map(l => `${l.name} at ${l.at}%.`).join(" ")}`}><b style={{ width: `${state.charge}%` }} />
    {levels.map(l => <span key={l.name} title={`${l.name} at ${l.at}%`} style={{ left: `${l.at}%`, ...tint(l.colour) }} />)}</div><b>{chargeOf(state)}</b></div>;
}
