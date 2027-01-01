import { useId, useState, type ReactNode } from "react";
import { change, hintOf, labelOf, readChangeable, shown, signedIn, SignedOut, usable, warning, type Changeable, type ControlConfig, type Setting } from "../core/control";
import { useEvery, useHere } from "../core";
import { TARGETS, automate } from "../core/flow";
import { begin } from "../pages/Automations";
import { Panel } from "./ui";

/** The settings of this inverter that can be changed here. Nothing at all where the site has no service for it. */
export function Controls({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const { site: { control }, system: { config: { inverter, controlNote, id } } } = useHere();
  return control && inverter != null ? <Change control={control} inverter={inverter} note={controlNote} title={title} id={id}>{children}</Change> : null;
}

function Change({ control, inverter, note, title, id, children }: { control: ControlConfig; inverter: number; id: string; note?: string; title: ReactNode; children?: ReactNode }) {
  const [found, setFound] = useState<Changeable | null>(), [user, setUser] = useState<boolean>(), [busy, setBusy] = useState(false);
  const load = () => Promise.all([readChangeable(control, inverter).then(setFound), signedIn(control).then(setUser)])
    .catch(error => { console.error(error); setFound(null); });
  useEvery(30, () => { if (!busy) void load(); }, []);

  if (found === undefined) return <Panel title={title}>{children}<p className="note">Loading</p></Panel>;
  const off = !found ? "Settings cannot be changed right now: the service that does it does not answer, or not for this inverter." : !found.online ? "Settings cannot be changed while the inverter is not being read." : "";
  return <Panel title={title} side={user === false && !off ? <a href={control.signIn + encodeURIComponent(location.href)}>Sign in to change</a> : undefined}>
    {children}
    {off ? <p className="note">{off}</p> : <div className="controls">{found!.settings.map(s =>
      <Row key={s.name} setting={s} locked={!user || busy} automated={s.name in TARGETS && s.value != null ? () => begin(automate(s.name, s.value!, id, +(found!.settings.find(x => x.name === "back_to_battery_capacity")?.value ?? 30)), id) : undefined} apply={async value => {
        setBusy(true);
        try { await change(control, inverter, s.name, value); }
        catch (error) { if (error instanceof SignedOut) setUser(false); throw error; }
        finally { await load(); setBusy(false); }
      }} />)}</div>}
    {note && !off && <p className="note">{note}</p>}
  </Panel>;
}

function Row({ setting, locked, automated, apply }: { setting: Setting; locked: boolean; /** Starts an automation of it. */ automated?(): void; apply(value: string): Promise<void> }) {
  const { name, value: now, options, min, max } = setting, label = labelOf(name), id = useId(), hint = hintOf(name);
  /* wanted: what was picked and not yet sent. null: nothing, so the row follows the inverter. */
  const [wanted, setWanted] = useState<string | null>(null), [sure, setSure] = useState(false), [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const value = wanted ?? now ?? "", ready = usable(setting, value), warn = warning(name, value);
  const pick = (v: string) => { setWanted(v === now ? null : v); setSure(false); setSaid(null); };
  const send = async () => {
    setSure(false);
    setSaid({ text: "Asking the inverter. This can take up to a minute." });
    try { await apply(value); setSaid({ text: `Done. The inverter reports ${shown(setting, value)}.` }); }
    catch (error) { setSaid({ text: error instanceof Error ? error.message : String(error), bad: true }); }
    setWanted(null);
  };
  return <div className="control">
    <div><label htmlFor={id}>{label}</label>{hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}{automated && <button className="link" aria-label={`Automate ${label}`} onClick={automated}>Automate</button>}</div>
    {options
      ? <select id={id} aria-describedby={`${id}-hint`} value={value} disabled={locked} onChange={e => pick(e.target.value)}>
        {now == null && <option value="" disabled>{shown(setting, null)}</option>}
        {options.map(o => <option key={o} value={o}>{shown(setting, o)}</option>)}
      </select>
      : <span className="amount"><input id={id} aria-describedby={`${id}-hint`} type="number" inputMode="numeric" min={min} max={max} step={1} value={value} disabled={locked} onChange={e => pick(e.target.value)} /> %</span>}
    {wanted != null && !sure && !locked && (ready
      ? <div className="ask"><button className="main" onClick={() => setSure(true)}>Change</button><button onClick={() => pick(now ?? "")}>Cancel</button></div>
      : <p className="ask">{options ? "" : `A whole number from ${min} to ${max}.`}</p>)}
    {sure && !locked && <div className="ask" role="alertdialog" aria-label={`Change ${label}?`}>
      <p>Change “{label}” from {shown(setting, now)} to <b>{shown(setting, value)}</b>? {warn}</p>
      <button className="main" autoFocus onClick={send}>Yes, change it</button><button onClick={() => pick(now ?? "")}>Cancel</button>
    </div>}
    {said && <p className={`ask ${said.bad ? "bad" : ""}`} role="status">{said.text}</p>}
  </div>;
}
