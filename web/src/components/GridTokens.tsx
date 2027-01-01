import { useId, useState, type ReactNode } from "react";
import { DAY, DM, HM, hours, kwh, now, useEvery, useHere, type Colour } from "../core";
import { SignedOut, signedIn, type ControlConfig } from "../core/control";
import { changeTokens, readTokens, type TokenChange, type Tokens } from "../core/tokens";
import { Icon, type IconName } from "./icons";
import { Chip, Panel } from "./ui";

/** Seconds without the meter's counter after which the page says that nothing is being counted. */
const QUIET = 900;
const STATUS: Record<Tokens["level"], [string, Colour]> = { 0: ["Enough", "good"], 1: ["Buy soon", "bad"], 2: ["Buy now", "bad"] };
const days = (seconds: number) => { const d = Math.round(seconds / DAY); return d < 2 ? hours(seconds / 3600) : `${d} days`; };

/** The prepaid units on the grid meter: what is left, until when, and where to put in what you buy. */
export function GridTokens({ control }: { control: ControlConfig }) {
  const { clock, site } = useHere(), [found, setFound] = useState<Tokens | null>(null), [user, setUser] = useState<boolean>(), [busy, setBusy] = useState(false);
  const load = () => Promise.all([readTokens(control).then(setFound), signedIn(control).then(setUser)]).catch(console.error);
  useEvery(60, () => { if (!busy) void load(); }, []);
  if (!found) return null;

  const { left, perDay, emptyAt, level, warn, last, counted } = found, t = now(), known = left != null;
  const send = async (change: TokenChange) => {
    setBusy(true);
    try { setFound(await changeTokens(control, found.version, change)); }
    catch (error) { if (error instanceof SignedOut) setUser(false); else await load(); throw error; }
    finally { setBusy(false); }
  };
  const tile = (title: string, value: string, unit: string, below: string, icon: IconName, colour: Colour = "ink-2") =>
    <div key={title}><dt><Icon name={icon} colour={colour} />{title}</dt><dd>{value} <small>{unit}</small></dd><p>{below}</p></div>;
  const cost = perDay != null && site.tariff ? `About ${site.tariff.symbol} ${Math.round(perDay * site.tariff.perKwh).toLocaleString(site.locale ?? "en-GB")} a day` : "";
  const [status, tone] = STATUS[level], row = { locked: !user || busy, send };
  return <Panel title="Grid tokens" className="clip" side={known ? <Chip colour={tone}>{status}</Chip> : undefined}>
    {known && <dl className="today">
      {tile("Left on the meter", kwh(Math.max(0, left)), "kWh", last ? `${last.add == null ? "Meter read" : `${kwh(last.add)} kWh bought`} ${clock.format(last.at, DM)}` : "", "grid", "grid")}
      {tile("Lasts about", emptyAt == null ? "–" : days(emptyAt - t), "", emptyAt == null ? left > 0 ? "Known after a day of counting" : "" : `Until ${clock.format(emptyAt, { weekday: "short", ...DM })}`, "calendar")}
      {tile("Used a day", kwh(perDay), perDay == null ? "" : "kWh", cost, "money")}
    </dl>}
    {known && left <= 0 && <p className="note">These should be used up. Put in what the meter shows now.</p>}
    {known && (counted == null || t - counted > QUIET) && <p className="note">Not counting: the main grid meter has {counted == null ? "not been heard yet" : `not been heard since ${clock.format(counted, { ...DM, ...HM })}`}.</p>}
    <div className="controls" style={{ marginTop: known ? 16 : 0 }}>
      {known && <Row {...row} label="Units bought" hint="Add them once the token is in the meter." unit="kWh" min={.1} max={10000} step={.1} button="Add" make={add => ({ add })} done={v => `${kwh(v)} kWh added.`} />}
      <Row {...row} label="The meter shows" hint={known ? "To put it right when the meter says otherwise." : "Read the units left on the meter. From there they are counted down."} unit="kWh" min={0} max={100000} step={.01} button="Set" make={left => ({ left })} done={() => "Counting from there."} />
      {known && <Row {...row} label="Warn me before they run out" hint="And again on the last day." unit="days" min={1} max={30} step={1} button="Change" start={String(warn)} make={warn => ({ warn })} done={v => `You will hear of it ${v === 1 ? "a day" : `${v} days`} before.`} />}
    </div>
    {user === false && <p className="note"><a href={control.signIn + encodeURIComponent(location.href)}>Sign in to change</a></p>}
  </Panel>;
}

function Row({ label, hint, unit, min, max, step, button, start = "", locked, make, send, done }: {
  label: string; hint: ReactNode; unit: string; min: number; max: number; step: number; button: string; start?: string; locked: boolean;
  make(value: number): TokenChange; send(change: TokenChange): Promise<void>; done(value: number): string;
}) {
  /* typed: null while it was left alone, so the row follows the service. */
  const id = useId(), [typed, setTyped] = useState<string | null>(null), text = typed ?? start, [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const value = Number(text), ready = text.trim() !== "" && text !== start && value >= min && value <= max && (step < 1 || Number.isInteger(value));
  const go = async () => {
    setSaid(null);
    try { await send(make(value)); setTyped(null); setSaid({ text: done(value) }); }
    catch (error) { setSaid({ text: error instanceof Error ? error.message : String(error), bad: true }); }
  };
  return <form className="control" onSubmit={e => { e.preventDefault(); if (ready && !locked) void go(); }} noValidate>
    <div><label htmlFor={id}>{label}</label><p className="hint" id={`${id}-hint`}>{hint}</p></div>
    <span className="amount"><input id={id} aria-describedby={`${id}-hint`} type="number" inputMode="decimal" min={min} max={max} step={step} value={text} disabled={locked} onChange={e => { setTyped(e.target.value); setSaid(null); }} /> {unit}</span>
    {text !== start && !locked && <div className="ask">{ready ? <button className="main">{button}</button> : <p>{step < 1 ? "A number" : "A whole number"} from {min} to {max}.</p>}</div>}
    {said && <p className={`ask ${said.bad ? "bad" : ""}`} role="status">{said.text}</p>}
  </form>;
}
