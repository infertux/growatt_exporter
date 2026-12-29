import { DAY, DM, HM, lasted, now, useHere, useLoad } from "../core";
import { css } from "./ui";

/** One column a day for 30 days: how much of it the grid was out. And the last time it was. */
export function GridMonth() {
  const { system: { source }, clock } = useHere();
  const got = useLoad(async () => {
    const t = now(), days = Array.from({ length: 30 }, (_, i) => clock.addDays(t, i - 29));
    const [hours, last] = await Promise.all([source.outageHours(days.map(d => clock.addDays(d, 1))), source.lastOutage(t)]);
    return { t, last, days: days.map(d => ({ at: d, hours: hours.get(clock.addDays(d, 1)) })) };
  });
  if (!got) return <><h2>Grid, last 30 days</h2><div className="month" /><p className="note">&nbsp;</p></>;
  const { t, last, days } = got, full = { weekday: "short", ...DM, ...HM } as const;
  const say = () => {
    if (!last) return "No grid outage in the last 30 days.";
    const { start, end } = last, on = t - end < 180;
    if (start == null) return on ? "The grid has been out for more than 30 days." : `Last outage ended ${clock.format(end, full)}.`;
    return on ? `Grid out since ${clock.format(start, full)}, ${lasted(t - start)} so far.`
      : `Last out ${clock.format(start, full)} to ${clock.format(end, clock.midnight(start) === clock.midnight(end) ? HM : full)}, ${lasted(end - start)}.`;
  };
  return <>
    <h2>Grid, last 30 days</h2>
    <div className="month" role="img" aria-label={`The grid was out on ${days.filter(d => d.hours).length} of the last 30 days`}>
      {days.map(({ at, hours: h }) => <i key={at} className={h == null ? "none" : ""} title={`${clock.format(at, DM)}: ${h == null ? "no readings" : h > 0 ? `out ${lasted(h * 3600)}` : "on all day"}`}>
        {h != null && h > 0 && <b style={{ height: `${Math.max(15, Math.min(100, h * 3600 / DAY * 100))}%`, background: css("bad") }} />}
      </i>)}
    </div>
    <p className="note" style={{ marginTop: 0 }}>{say()}</p>
  </>;
}
