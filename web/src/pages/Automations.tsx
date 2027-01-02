import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { DAY, DM, HM, learnFrom, now, useEvery, type Clock, type Colour, type Point, type Reading, type Site, type SiteConfig, type Source, type System } from "../core";
import { SignedOut, labelOf, shown, signedIn, warning, type ControlConfig } from "../core/control";
import { readAutomations, saveAutomations, type Done, type Kept } from "../core/automations";
import { EXAMPLES, SIGNALS, TARGETS, actText, find, fresh, idle, isCheck, readFlows, replay, say, steps, swap, targetText, timeValues, walk, type Act, type Check, type Flow, type Moment, type Signal, type Step, type Values } from "../core/flow";
import { REFRESH, useHere } from "../core/system";
import { ACT_LOOK, Decision, size } from "../components/Decision";
import { Icon } from "../components/icons";
import { Choices, Panel, css, tint } from "../components/ui";
import { lineOf, solarValues } from "./power";

const STEP = 300, KEY = "automations";
const OWN: [Signal, Reading][] = [["charge", "charge"], ["solarPower", "solarPower"], ["loadPower", "loadPower"], ["gridVolts", "gridVolts"]];
type Mains = Site["mains"];
const shared = (mains: Mains): [Signal, Source, Reading][] => mains ? [["mainVolts", mains.all.source, "gridVolts"], ["mainPower", mains.all.source, "loadPower"], ...(mains.part ? [["heavyPower", mains.part.source, "loadPower"] as [Signal, Source, Reading]] : [])] : [];

/** What every inverter and the main meter say now. Old readings are left out, so no flow acts on them. */
async function readNow(systems: System[], mains: Mains): Promise<Values[]> {
  const latest = (source: Source) => source.latest().then(l => l.stopped ? {} : l.readings, error => { console.error(error); return {}; }) as Promise<Record<string, number>>;
  const meters = new Map(await Promise.all([...new Set(shared(mains).map(([, source]) => source))].map(async s => [s, await latest(s)] as const)));
  const house = Object.fromEntries(shared(mains).map(([signal, source, id]) => [signal, meters.get(source)?.[id]]));
  return Promise.all(systems.map(async s => { const r = await latest(s.source); return { ...house, ...Object.fromEntries(OWN.map(([signal, id]) => [signal, r[id]])) }; }));
}
const foretold = (ask: Signal) => ask === "solarLeft" || ask === "solarTomorrow";
/** With what is still to come. Nothing is to be expected of an inverter that is silent at the moment. */
const withSolar = (values: Values, system: System, clock: Clock, made: Point[], at: number): Values => values.solarPower == null ? values : { ...values, ...solarValues(system, clock, made, at) };
/** The last 24 hours for every inverter, five minutes at a time, and what its panels made on the days to learn from.
    The solar still to come is what would have been said at each moment: nothing later goes into it. It is work, so only for `ahead`. */
export async function readDay(systems: System[], mains: Mains, clock: Clock, ahead: boolean, place?: [number, number]): Promise<{ day: Moment[][]; made: Point[][] }> {
  const t1 = Math.floor(now() / STEP) * STEP, span = { t0: t1 - DAY, t1, step: STEP }, times = Array.from({ length: DAY / STEP + 1 }, (_, i) => span.t0 + i * STEP);
  const line = (source: Source, id: Reading) => source.series(id, span).then(p => new Map(p), error => { console.error(error); return new Map(); }) as Promise<Map<number, Point[1]>>;
  const house = await Promise.all(shared(mains).map(async ([signal, source, id]) => [signal, await line(source, id)] as const)), sky = times.map(t => timeValues(clock, t, place));
  const made = Promise.all(systems.map(async s => {
    const last = ahead ? learnFrom(t1, clock, s.since) : null, first = learnFrom(span.t0, clock, s.since) ?? last;
    return first && last && s.driver.metrics.solarPower ? s.source.series("solarPower", { ...first, t1: last.t1 }).catch((error): Point[] => { console.error(error); return []; }) : [];
  }));
  const day = await Promise.all(systems.map(async (s, k) => {
    const own = await Promise.all(OWN.filter(([, id]) => s.driver.metrics[id]).map(async ([signal, id]) => [signal, await line(s.source, id)] as const));
    const past = (await made)[k]!;
    return times.map((at, i) => ({ at, values: withSolar({ ...sky[i], ...Object.fromEntries([...house, ...own].flatMap(([signal, points]) => points.has(at) ? [[signal, points.get(at)!]] : [])) }, s, clock, past, at) }));
  }));
  return { day, made: await made };
}

/* ---- where the flows are kept ---- */
const DRAFT = "automations-draft";
/** kept: what the server has. draft: with your changes, not yet saved. It survives the way to the sign-in and back.
    version: what the changes were made to. Saved as any newer one, they would undo what someone else changed since. */
interface Draft { version: number; flows: Flow[] }
function readDraft(): Draft | null {
  try { const found = JSON.parse(sessionStorage.getItem(DRAFT) ?? "null"), flows = readFlows(JSON.stringify(found?.flows ?? null)); return flows && Number.isInteger(found.version) ? { version: found.version, flows } : null; } catch { return null; }
}
function keepDraft(draft: Draft | null) { try { if (draft) sessionStorage.setItem(DRAFT, JSON.stringify(draft)); else sessionStorage.removeItem(DRAFT); } catch { /* private window */ } }
/** One begun on the settings page. */
let begun: Flow | null = null;
export function begin(flow: Flow, system: string) { begun = flow; location.hash = location.hash.startsWith("#all") ? "all/automations" : `${system}/automations`; }

interface Shelf { flows: Flow[]; keep(flows: Flow[]): void; server?: Server }
interface Server { log: Done[]; changed: boolean; /** Someone else saved since these changes were begun. */ behind: boolean; user: boolean | undefined; busy: boolean; said: { text: string; bad?: boolean } | null; signIn: string; save(flows: Flow[]): Promise<void>; drop(): void }

/** In the browser, for the demo and a site whose server runs none. */
function useBrowser(): Shelf {
  const [flows, setFlows] = useState(() => { try { return readFlows(localStorage.getItem(KEY)) ?? EXAMPLES; } catch { return EXAMPLES; } });
  return { flows, keep: next => { setFlows(next); try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private window: it lasts until the page closes */ } } };
}
/** On the server, which runs them. undefined while loading, null when it has none or does not answer. */
function useServer(control: ControlConfig, all: System[]): Shelf | null | undefined {
  const [kept, setKept] = useState<Kept | null>(), [draft, setDraft] = useState(readDraft), [user, setUser] = useState<boolean>(), [busy, setBusy] = useState(false), [said, say] = useState<Server["said"]>(null);
  const load = () => readAutomations(control, all).then(setKept, error => { console.error(error); setKept(k => k ?? null); });
  useEvery(10, () => { if (!busy) void load(); }, []);
  useEvery(60, () => { signedIn(control).then(setUser, console.error); }, []);
  useEffect(() => { if (!said || said.bad) return; const timer = setTimeout(() => say(null), 4000); return () => clearTimeout(timer); }, [said]);
  if (!kept) return kept;
  const version = draft?.version ?? kept.version, edit = (flows: Flow[] | null) => { const next = flows && { version, flows }; setDraft(next); keepDraft(next); };
  return { flows: draft?.flows ?? kept.flows, keep: next => { edit(next); say(null); }, server: { log: kept.log, changed: draft != null, behind: version !== kept.version, user, busy, said, signIn: control.signIn + encodeURIComponent(location.href),
    drop: () => { edit(null); say(null); },
    save: async next => {
      setBusy(true); say(null);
      try { setKept(await saveAutomations(control, version, next, all)); edit(null); say({ text: "Saved." }); }
      catch (error) { edit(next); if (error instanceof SignedOut) setUser(false); say({ text: error instanceof Error ? error.message : String(error), bad: true }); void load(); }
      setBusy(false);
    } } };
}

/** This inverter's own flows, and those for every one. */
export function Automations() {
  const { system, site, clock, mains, all } = useHere();
  return <Where systems={[system]} all={all ?? [system]} site={site} clock={clock} mains={mains ?? null} />;
}
export const AllAutomations = ({ site }: { site: Site }) => <Where systems={site.systems} all={site.systems} site={site.config} clock={site.clock} mains={site.mains} />;

interface Around { systems: System[]; site: SiteConfig; clock: Clock; mains: Mains }
const Where = ({ all, ...around }: Around & { all: System[] }) => around.site.control ? <OnServer control={around.site.control} all={all} {...around} /> : <InBrowser {...around} />;
const InBrowser = (around: Around) => <Flows {...around} shelf={useBrowser()} />;
function OnServer({ control, all, ...around }: Around & { control: ControlConfig; all: System[] }) {
  const shelf = useServer(control, all);
  return shelf ? <Flows {...around} shelf={shelf} /> : <><h1>Automations</h1><p className="says">{shelf === undefined ? "Loading" : "The automations cannot be read right now: the service that runs them does not answer."}</p></>;
}

function Flows({ systems, site, clock, mains, shelf: { flows, keep, server } }: Around & { shelf: Shelf }) {
  const mine = flows.filter(f => f.scope === "each" || systems.some(s => s.config.id === f.scope)), [picked, pick] = useState<string | null>(null), [sure, setSure] = useState(false), flow = mine.find(f => f.id === picked) ?? mine[0];
  const [live, setLive] = useState<Values[] | null>(null), [day, setDay] = useState<Moment[][] | null>(null), [made, setMade] = useState<Point[][]>([]), [at, setAt] = useState<number | null>(null), [playing, play] = useState(false), [chosen, choose] = useState<string | null>(null);
  useEvery(REFRESH * 2, () => { readNow(systems, mains).then(setLive); }, []);
  const ahead = mine.some(f => steps(f.root).some(s => isCheck(s) && foretold(s.ask))), wanted = useRef(ahead);
  wanted.current = ahead;
  useEvery(STEP, () => { readDay(systems, mains, clock, ahead, site.place).then(r => { if (wanted.current === ahead) { setDay(r.day); setMade(r.made); } }); }, [ahead]);
  useEffect(() => { if (begun) { const f = begun; begun = null; keep([...flows, f]); pick(f.id); if (isCheck(f.root)) choose(f.root.yes.id); } }, []);
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => { editor.current?.scrollIntoView({ block: "nearest" }); }, [chosen]);
  const last = (day?.[0]?.length ?? 1) - 1;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setAt(t => t == null || t >= last ? null : t + 1), 90);
    return () => clearInterval(timer);
  }, [playing, last]);
  useEffect(() => { if (at == null) play(false); }, [at]);

  const moving = systems.map((system, i) => ({ system, i, colour: systems.length > 1 ? lineOf(i).colour : "battery" as Colour })).filter(({ system }) => flow?.scope === "each" || flow?.scope === system.config.id);
  const sky = timeValues(clock, now(), site.place), present = useMemo(() => live?.map((values, i) => withSolar(values, systems[i]!, clock, made[i] ?? [], now())), [live, made]);
  const travellers = moving.map(({ system, i, colour }) => ({ name: system.config.name, colour, values: at != null && day ? day[i]![at]!.values : { ...sky, ...present?.[i] } }));
  const past = useMemo(() => flow && day ? moving.map(({ i }) => replay(flow, day[i]!)) : null, [flow, day]);
  const time = (t: number) => clock.format(t, HM), when = (t: number) => clock.format(t, t > now() - DAY / 2 ? HM : { ...DM, ...HM }), nameOf = (n: number) => systems.find(s => s.config.inverter === n)?.config.name ?? `Inverter ${n}`, change = (next: Partial<Flow>) => { setSure(false); if (flow) keep(flows.map(f => f.id === flow.id ? { ...flow, ...next } : f)); };
  const open = (id: string) => { pick(id); choose(null); setSure(false); };
  const turn = (on: boolean) => { setSure(false); void server!.save(flows.map(f => f.id === flow!.id ? { ...f, on } : f)); };
  const warnings = flow ? [...new Set(steps(flow.root).flatMap(s => !isCheck(s) && s.do === "set" ? warning(s.setting!, s.to!) || [] : []))] : [];
  const add = () => { const f: Flow = { id: fresh(), name: "New automation", scope: systems.length > 1 ? "each" : systems[0]!.config.id, wait: 10, on: false, root: { id: fresh(), ask: "charge", op: "below", value: 30, yes: { id: fresh(), do: "alert", text: "The battery is below 30%." }, no: idle() } }; keep([...flows, f]); open(f.id); };
  const happened = past?.flatMap((p, k) => p.happened.map(h => ({ ...h, who: travellers[k]!.name, colour: travellers[k]!.colour }))).sort((a, b) => a.at - b.at) ?? [];
  const jump = (t: number) => { play(false); setAt(Math.round((t - day![0]![0]!.at) / STEP)); };
  const step = flow ? find(flow.root, chosen) : null;

  return <>
    <h1>Automations</h1>
    <p className="says">{server ? "One that is on changes the real inverter, even with this page closed."
      : <><b className="trial">Trial only</b> Nothing is sent to an inverter or a phone.</>}</p>
    <div className="picks" role="group" aria-label="Automations">
      {mine.map(f => <button key={f.id} aria-pressed={f.id === flow?.id} onClick={() => open(f.id)}>{f.name}<small>{server && <b className={f.on ? "state on" : "state"}>{f.on ? "On" : "Off"}</b>}{f.scope === "each" ? "Every inverter" : systems.find(s => s.config.id === f.scope)?.config.name}</small></button>)}
      <button className="new" onClick={add}>+ New automation</button>
    </div>
    {server && (server.changed || server.said || server.user === false) && <div className="save" role="status">
      <span className={server.said?.bad || server.behind ? "bad" : ""}>{server.busy ? "Saving" : server.behind ? "Someone else changed the automations meanwhile, so yours cannot be saved. Undo your changes to see theirs." : server.said?.text ?? (server.changed ? "Not saved. The old ones still run." : "Sign in to change these.")}</span>
      {server.user === false ? <a href={server.signIn}>Sign in</a> : server.changed && !server.behind && !server.busy && <button className="main" onClick={() => server.save(flows)}>Save</button>}
      {server.changed && !server.busy && <button onClick={server.drop}>Undo changes</button>}
    </div>}
    {!flow ? <Panel><p className="note" style={{ margin: 0 }}>No automations yet.</p></Panel> : <div className="stack">
      <Panel className="canvas" title={<input className="title" aria-label="Name" value={flow.name} onChange={e => change({ name: e.target.value })} />}
        side={<div className="who">{travellers.map(t => <Outcome key={t.name} name={t.name} colour={t.colour} end={walk(flow.root, t.values).end} loading={at == null && !live} />)}</div>}>
        {server && <div className="power"><b className={flow.on ? "state on" : "state"}>{flow.on ? "On" : "Off"}</b>
          {sure ? <div role="alertdialog" aria-label="Turn it on?"><p>It will act on {moving.map(m => m.system.config.name).join(" and ")} by itself from now on. {warnings.join(" ")}</p><button className="main" autoFocus onClick={() => turn(true)}>Yes, turn it on</button><button onClick={() => setSure(false)}>Cancel</button></div>
            : <button className={flow.on ? "" : "main"} disabled={!server.user || server.busy || server.behind} onClick={() => flow.on ? turn(false) : setSure(true)}>{flow.on ? "Turn off" : "Turn on"}</button>}</div>}
        <Decision root={flow.root} travellers={at == null && !live ? [] : travellers} chosen={chosen} choose={id => choose(chosen === id ? null : id)} />
      </Panel>
      {step ? <div ref={editor}><Edit key={step.id} step={step} flow={flow} signals={known(site, mains)} done={() => choose(null)} save={(next, then) => { change({ root: swap(flow.root, step.id, () => next) }); if (then !== undefined) choose(then); }} /></div> :
        <Panel className="options">
          <label>For <select value={flow.scope} onChange={e => change({ scope: e.target.value })}><option value="each">Each inverter by itself</option>{systems.map(s => <option key={s.config.id} value={s.config.id}>{s.config.name} only</option>)}</select></label>
          <label>After it holds for <input type="number" min={0} max={240} step={5} value={flow.wait} onChange={e => change({ wait: Math.min(240, Math.max(0, +e.target.value || 0)) })} /> minutes</label>
          <span className="hint">Choose a box to change it.</span>
          <span className="tools"><button onClick={() => { const copy = { ...flow, on: false, id: fresh(), name: `${flow.name}, copy` }; keep([...flows, copy]); open(copy.id); }}>Copy</button><button onClick={() => { keep(flows.filter(f => f.id !== flow.id)); open(""); }}>Remove</button></span>
        </Panel>}
      {server && <Panel title="What they did">{server.log.length === 0 ? <p className="note" style={{ margin: 0 }}>Nothing yet.</p> : <ol className="happened did">{server.log.slice(0, 12).map((d, i) => <li key={i}>
        <b>{when(d.at)}</b><span>{nameOf(d.inverter)}</span><span><Icon name={ACT_LOOK[d.do].icon} colour={d.ok ? ACT_LOOK[d.do].colour : "bad"} />{d.do === "alert" ? d.text : `${labelOf(d.setting!)}: ${d.was == null ? "" : `${shown({ name: d.setting!, value: null, options: TARGETS[d.setting!] ?? undefined }, d.was)} → `}${targetText(d.setting!, d.to!)}`}</span>
        <small>{d.ok ? d.flow : <em className="bad">Did not work. {d.error}</em>}</small></li>)}</ol>}</Panel>}
      <Panel title={server ? "Try it on the last 24 hours" : "The last 24 hours"} side={<div className="clock" aria-live={playing ? "off" : "polite"}>{at == null ? "Now" : clock.format(day![0]![at]!.at, { weekday: "short", ...HM })}</div>}>
        {!day || !past ? <p className="note">Loading</p> : <>
          <div className="rewind">
            <button className="play" onClick={() => { if (!playing && at == null) setAt(0); play(!playing); }}>{playing ? "Pause" : "Play the day"}</button>
            <div className="tracks">
              {past.map((p, k) => <div key={travellers[k]!.name} className="track"><span>{travellers[k]!.name}</span><Strip ends={p.ends} /></div>)}
              <input type="range" min={0} max={last} value={at ?? last} aria-label="Time in the last 24 hours" onChange={e => { play(false); setAt(+e.target.value >= last ? null : +e.target.value); }}
                aria-valuetext={`${at == null ? "Now" : time(day[0]![at]!.at)}. ${travellers.map(t => { const end = walk(flow.root, t.values).end; return `${t.name}: ${end ? actText(end) : "a reading is missing"}`; }).join(". ")}`} />
              <div className="hours" aria-hidden="true">{[0, .25, .5, .75].map(x => <span key={x}>{time(day[0]![Math.round(last * x)]!.at)}</span>)}<span>Now</span></div>
            </div>
            <button onClick={() => setAt(null)} disabled={at == null}>Back to now</button>
          </div>
          <div className="key">{(["set", "alert", "nothing"] as const).map(d => <span key={d}><i className="dot" style={{ background: css(ACT_LOOK[d].colour) }} />{{ set: "Change a setting", alert: "Send an alert", nothing: "Do nothing" }[d]}</span>)}<span><i className="dot gap" />A reading was missing</span></div>
          <h3 style={{ marginTop: 18 }}>{happened.length ? `It would have acted ${happened.length === 1 ? "once" : `${happened.length} times`}` : past.every(p => p.ends.every(e => !e)) ? "Too few readings to say what it would have done" : "It would not have acted"}</h3>
          {happened.length > 0 && <ol className="happened">{happened.slice(-12).map((h, i) => <li key={i}><button onClick={() => jump(h.at)}><b>{time(h.at)}</b><i className="dot" style={{ background: css(h.colour) }} />{h.who}<span><Icon name={ACT_LOOK[h.act.do].icon} colour={ACT_LOOK[h.act.do].colour} />{actText(h.act)}</span></button></li>)}</ol>}
          {happened.length > 12 && <p className="note">Latest 12.</p>}
        </>}
      </Panel>
      {!server && <p className="note">Kept in this browser only. <button className="link" onClick={() => { keep(EXAMPLES); open(EXAMPLES[0]!.id); }}>Put the examples back</button></p>}
    </div>}
  </>;
}

function Outcome({ name, colour, end, loading }: { name: string; colour: Colour; end: Act | null; loading: boolean }) {
  return <div className="outcome" style={tint(colour)}><span><i className="dot" style={{ background: css(colour) }} />{name}</span><b>{loading ? "Loading" : end ? actText(end) : "Waiting, a reading is missing"}</b></div>;
}

/** What it ended on, from left to right. */
function Strip({ ends }: { ends: (Act | null)[] }) {
  const runs: { from: number; n: number; act: Act | null }[] = [];
  ends.forEach((act, i) => { const r = runs.at(-1); if (r && r.act?.id === act?.id) r.n++; else runs.push({ from: i, n: 1, act }); });
  return <div className="strip" aria-hidden="true">{runs.map(r => <i key={r.from} className={r.act ? "" : "gap"} title={r.act ? actText(r.act) : "A reading was missing"} style={{ flexGrow: r.n, ...(r.act && { background: css(ACT_LOOK[r.act.do].colour) }) } as CSSProperties} />)}</div>;
}

const known = (site: SiteConfig, mains: Mains) => (Object.keys(SIGNALS) as Signal[]).filter(s => s === "daylight" ? site.place : s === "heavyPower" ? mains?.part : s === "mainVolts" || s === "mainPower" ? mains : true);

function Edit({ step, flow, signals, save, done }: { step: Step; flow: Flow; signals: Signal[]; /** then: the box to choose next. */ save(step: Step, then?: string | null): void; done(): void }) {
  const id = useId();
  if (!isCheck(step)) {
    const set = (next: Partial<Act>) => save({ ...step, ...next });
    const ask = () => { const check: Check = { id: fresh(), ask: "loadPower", op: "above", value: 900, yes: step, no: idle() }; save(check, check.id); };
    const aim = (setting: string) => set({ do: "set", setting, to: TARGETS[setting]?.[0] ?? "30" });
    return <Panel className="options" title="What to do here" side={<button onClick={done}>Done</button>}>
      <Choices names={["Do nothing", "Send an alert", "Change a setting"]} value={step.do === "nothing" ? "Do nothing" : step.do === "alert" ? "Send an alert" : "Change a setting"}
        onChange={n => n === "Do nothing" ? save({ id: step.id, do: "nothing" }) : n === "Send an alert" ? save({ id: step.id, do: "alert", text: step.text ?? "" }) : aim("charger_source_priority")} />
      {step.do === "alert" && <label className="wide" htmlFor={id}>Message <input id={id} value={step.text ?? ""} maxLength={140} onChange={e => set({ text: e.target.value })} /></label>}
      {step.do === "set" && <><label>Setting <select value={step.setting} onChange={e => aim(e.target.value)}>{Object.keys(TARGETS).map(s => <option key={s} value={s}>{labelOf(s)}</option>)}</select></label>
        <label>To {TARGETS[step.setting!] ? <select value={step.to} onChange={e => set({ to: e.target.value })}>{TARGETS[step.setting!]!.map(o => <option key={o} value={o}>{targetText(step.setting!, o)}</option>)}</select>
          : <><input type="number" min={10} max={100} value={step.to} onChange={e => set({ to: e.target.value })} /> %</>}</label></>}
      <span className="tools"><button onClick={ask} disabled={size(flow.root) > 24}>Ask a question first</button></span>
    </Panel>;
  }
  const { name, max, step: by } = SIGNALS[step.ask], set = (next: Partial<Check>) => save({ ...step, ...next });
  const START: Partial<Record<Signal, number>> = { charge: 30, solarPower: 500, solarLeft: 3, solarTomorrow: 5, loadPower: 900, gridVolts: 200, mainVolts: 200, mainPower: 2000, heavyPower: 1000, hour: 18, daylight: 1 };
  return <Panel className="options" title="The question" side={<button onClick={done}>Done</button>}>
    <label>Is <select value={step.ask} onChange={e => { const ask = e.target.value as Signal; set({ ask, value: START[ask]!, ...(ask === "daylight" && { op: "above" }) }); }}>{signals.map(s => <option key={s} value={s}>{SIGNALS[s].name.toLowerCase()}</option>)}</select></label>
    {step.ask === "daylight" ? <span>up?</span> : <>
      <select aria-label="Compared with" value={step.op} onChange={e => set({ op: e.target.value as Check["op"] })}><option value="above">{step.ask === "hour" ? "after" : "above"}</option><option value="below">{step.ask === "hour" ? "before" : "below"}</option></select>
      <span className="slide"><input type="range" aria-label={name} min={0} max={max} step={by} value={step.value} aria-valuetext={say(step.ask, step.value)} onChange={e => set({ value: +e.target.value })} /><b>{say(step.ask, step.value)}</b></span></>}
    {foretold(step.ask) && <span className="hint">From what the panels made in the last two weeks, not from the weather: it does not see a cloudy day coming.{step.ask === "solarTomorrow" && " After midnight, tomorrow is the day after."}</span>}
    <span className="tools"><button onClick={() => save({ ...step, yes: step.no, no: step.yes })}>Swap yes and no</button><button onClick={() => save(step.yes, null)}>Remove, keep Yes</button><button onClick={() => save(step.no, null)}>Remove, keep No</button></span>
  </Panel>;
}