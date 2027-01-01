import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { DAY, HM, now, useEvery, type Clock, type Colour, type Point, type Reading, type Site, type SiteConfig, type Source, type System } from "../core";
import { labelOf } from "../core/control";
import { EXAMPLES, SIGNALS, TARGETS, actText, find, fresh, idle, isCheck, readFlows, replay, say, swap, targetText, timeValues, walk, type Act, type Check, type Flow, type Moment, type Signal, type Step, type Values } from "../core/flow";
import { REFRESH, useHere } from "../core/system";
import { ACT_LOOK, Decision, size } from "../components/Decision";
import { Icon } from "../components/icons";
import { Choices, Panel, css, tint } from "../components/ui";
import { lineOf } from "./power";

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
/** The last 24 hours for every inverter, five minutes at a time. */
async function readDay(systems: System[], mains: Mains, clock: Clock, place?: [number, number]): Promise<Moment[][]> {
  const t1 = Math.floor(now() / STEP) * STEP, span = { t0: t1 - DAY, t1, step: STEP }, times = Array.from({ length: DAY / STEP + 1 }, (_, i) => span.t0 + i * STEP);
  const line = (source: Source, id: Reading) => source.series(id, span).then(p => new Map(p), error => { console.error(error); return new Map(); }) as Promise<Map<number, Point[1]>>;
  const house = await Promise.all(shared(mains).map(async ([signal, source, id]) => [signal, await line(source, id)] as const)), sky = times.map(t => timeValues(clock, t, place));
  return Promise.all(systems.map(async s => {
    const own = await Promise.all(OWN.filter(([, id]) => s.driver.metrics[id]).map(async ([signal, id]) => [signal, await line(s.source, id)] as const));
    return times.map((at, i) => ({ at, values: { ...sky[i], ...Object.fromEntries([...house, ...own].flatMap(([signal, points]) => points.has(at) ? [[signal, points.get(at)!]] : [])) } }));
  }));
}

/** This inverter's own flows, and those for every one. */
export function Automations() {
  const { system, site, clock, mains } = useHere();
  return <Flows systems={[system]} site={site} clock={clock} mains={mains ?? null} />;
}
export const AllAutomations = ({ site }: { site: Site }) => <Flows systems={site.systems} site={site.config} clock={site.clock} mains={site.mains} />;

function Flows({ systems, site, clock, mains }: { systems: System[]; site: SiteConfig; clock: Clock; mains: Mains }) {
  const [flows, setFlows] = useState(() => { try { return readFlows(localStorage.getItem(KEY)) ?? EXAMPLES; } catch { return EXAMPLES; } });
  const keep = (next: Flow[]) => { setFlows(next); try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private window: it lasts until the page closes */ } };
  const mine = flows.filter(f => f.scope === "each" || systems.some(s => s.config.id === f.scope)), [picked, pick] = useState<string | null>(null), flow = mine.find(f => f.id === picked) ?? mine[0];
  const [live, setLive] = useState<Values[] | null>(null), [day, setDay] = useState<Moment[][] | null>(null), [at, setAt] = useState<number | null>(null), [playing, play] = useState(false), [chosen, choose] = useState<string | null>(null);
  useEvery(REFRESH * 2, () => { readNow(systems, mains).then(setLive); }, []);
  useEvery(STEP, () => { readDay(systems, mains, clock, site.place).then(setDay); }, []);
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
  const sky = timeValues(clock, now(), site.place);
  const travellers = moving.map(({ system, i, colour }) => ({ name: system.config.name, colour, values: at != null && day ? day[i]![at]!.values : { ...sky, ...live?.[i] } }));
  const past = useMemo(() => flow && day ? moving.map(({ i }) => replay(flow, day[i]!)) : null, [flow, day]);
  const time = (t: number) => clock.format(t, HM), change = (next: Partial<Flow>) => flow && keep(flows.map(f => f.id === flow.id ? { ...flow, ...next } : f));
  const open = (id: string) => { pick(id); choose(null); };
  const add = () => { const f: Flow = { id: fresh(), name: "New automation", scope: systems.length > 1 ? "each" : systems[0]!.config.id, wait: 10, root: { id: fresh(), ask: "charge", op: "below", value: 30, yes: { id: fresh(), do: "alert", text: "The battery is below 30%." }, no: idle() } }; keep([...flows, f]); open(f.id); };
  const happened = past?.flatMap((p, k) => p.happened.map(h => ({ ...h, who: travellers[k]!.name, colour: travellers[k]!.colour }))).sort((a, b) => a.at - b.at) ?? [];
  const jump = (t: number) => { play(false); setAt(Math.round((t - day![0]![0]!.at) / STEP)); };
  const step = flow ? find(flow.root, chosen) : null;

  return <>
    <h1>Automations</h1>
    <p className="says">Decisions on your real readings. <b className="trial">Trial only</b> They show what they would do, and nothing is sent to an inverter or a phone.</p>
    <div className="picks" role="group" aria-label="Automations">
      {mine.map(f => <button key={f.id} aria-pressed={f.id === flow?.id} onClick={() => open(f.id)}>{f.name}<small>{f.scope === "each" ? "Every inverter" : systems.find(s => s.config.id === f.scope)?.config.name}</small></button>)}
      <button className="new" onClick={add}>+ New automation</button>
    </div>
    {!flow ? <Panel><p className="note" style={{ margin: 0 }}>No automations here yet. Start with a new one.</p></Panel> : <div className="stack">
      <Panel className="canvas" title={<input className="title" aria-label="Name" value={flow.name} onChange={e => change({ name: e.target.value })} />}
        side={<div className="who">{travellers.map(t => <Outcome key={t.name} name={t.name} colour={t.colour} end={walk(flow.root, t.values).end} loading={at == null && !live} />)}</div>}>
        <Decision root={flow.root} travellers={at == null && !live ? [] : travellers} chosen={chosen} choose={id => choose(chosen === id ? null : id)} />
      </Panel>
      {step ? <div ref={editor}><Edit key={step.id} step={step} flow={flow} signals={known(site, mains)} done={() => choose(null)} save={(next, then) => { change({ root: swap(flow.root, step.id, () => next) }); if (then !== undefined) choose(then); }} /></div> :
        <Panel className="options">
          <label>For <select value={flow.scope} onChange={e => change({ scope: e.target.value })}><option value="each">Every inverter, each by itself</option>{systems.map(s => <option key={s.config.id} value={s.config.id}>{s.config.name} only</option>)}</select></label>
          <label>Once the answer has held for <input type="number" min={0} max={240} step={5} value={flow.wait} onChange={e => change({ wait: Math.min(240, Math.max(0, +e.target.value || 0)) })} /> minutes</label>
          <span className="hint">Choose a box above to change it.</span>
          <span className="tools"><button onClick={() => { const copy = { ...flow, id: fresh(), name: `${flow.name}, copy` }; keep([...flows, copy]); open(copy.id); }}>Copy</button><button onClick={() => { keep(flows.filter(f => f.id !== flow.id)); open(""); }}>Remove</button></span>
        </Panel>}
      <Panel title="The last 24 hours" side={<div className="clock" aria-live={playing ? "off" : "polite"}>{at == null ? "Now" : clock.format(day![0]![at]!.at, { weekday: "short", ...HM })}</div>}>
        {!day || !past ? <p className="note">Loading</p> : <>
          <p className="note" style={{ margin: "0 0 12px" }}>Drag to go back, and watch the decisions above change.</p>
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
          {happened.length > 12 && <p className="note">The latest 12 are shown.</p>}
        </>}
      </Panel>
      <p className="note">Kept in this browser only. <button className="link" onClick={() => { keep(EXAMPLES); open(EXAMPLES[0]!.id); }}>Put the examples back</button></p>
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
  const START: Partial<Record<Signal, number>> = { charge: 30, solarPower: 500, loadPower: 900, gridVolts: 200, mainVolts: 200, mainPower: 2000, heavyPower: 1000, hour: 18, daylight: 1 };
  return <Panel className="options" title="The question" side={<button onClick={done}>Done</button>}>
    <label>Is <select value={step.ask} onChange={e => { const ask = e.target.value as Signal; set({ ask, value: START[ask]!, ...(ask === "daylight" && { op: "above" }) }); }}>{signals.map(s => <option key={s} value={s}>{SIGNALS[s].name.toLowerCase()}</option>)}</select></label>
    {step.ask === "daylight" ? <span>up?</span> : <>
      <select aria-label="Compared with" value={step.op} onChange={e => set({ op: e.target.value as Check["op"] })}><option value="above">{step.ask === "hour" ? "after" : "above"}</option><option value="below">{step.ask === "hour" ? "before" : "below"}</option></select>
      <span className="slide"><input type="range" aria-label={name} min={0} max={max} step={by} value={step.value} aria-valuetext={say(step.ask, step.value)} onChange={e => set({ value: +e.target.value })} /><b>{say(step.ask, step.value)}</b></span></>}
    <span className="tools"><button onClick={() => save({ ...step, yes: step.no, no: step.yes })}>Swap yes and no</button><button onClick={() => save(step.yes, null)}>Remove, keep Yes</button><button onClick={() => save(step.no, null)}>Remove, keep No</button></span>
  </Panel>;
}