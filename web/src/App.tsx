import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ago, chargeOf, useEvery } from "./core";
import type { Site, System } from "./core/config";
import { readLive, withMain } from "./core/live";
import { HereContext, REFRESH, type Live } from "./core/system";
import type { Supply } from "./pages/Mains";
import { Overview } from "./pages/Overview";
import { pages as every } from "./pages";
import { AllAutomations } from "./pages/Automations";
import { AllSettings, changeable } from "./pages/Settings";

/* The address after the #: a page, or a system and a page, as in #workshop/totals. With several
   inverters, #all shows them together, and that is where the site opens; #all/settings has the settings of every one,
   and #all/automations the automations. */
const SHARED = ["settings", "automations"];
function useAddress(site: Site, pages: typeof every) {
  const read = () => {
    const parts = location.hash.slice(1).split("/"), system = site.systems.find(s => s.config.id === parts[0]), page = pages.find(p => p.id === parts[system ? 1 : 0])?.id;
    if (parts[0] === "all" && site.systems.length > 1) return { system: null, page: parts[1] };
    return { system: system ?? (page || site.systems.length < 2 ? site.systems[0]! : null), page };
  };
  const [address, setAddress] = useState(read);
  useEffect(() => { const go = () => setAddress(read()); addEventListener("hashchange", go); return () => removeEventListener("hashchange", go); }, []);
  const go = (system: System | null, page: string) => { location.hash = !system ? SHARED.includes(page) ? `all/${page}` : "all" : system === site.systems[0] ? page : `${system.config.id}/${page}`; };
  return { ...address, go };
}

export function App({ site }: { site: Site }) {
  const chosen = useMemo(() => site.config.pages ? site.config.pages.flatMap(id => every.find(p => p.id === id) ?? []) : every, [site]);
  const { system, page, go } = useAddress(site, chosen);
  const canChange = chosen.some(p => p.id === "settings") && site.systems.some(s => changeable(site, s));
  const tabs = SHARED.filter(id => id === "settings" ? canChange : chosen.some(p => p.id === id));
  if (!system) return <All site={site} page={tabs.find(t => t === page)} tabs={tabs} go={go} first={chosen[0]!.id} />;
  return <Shell key={system.config.id} site={site} system={system} pages={chosen.filter(p => p.shown?.(system, site) ?? true)} wanted={page} go={go} />;
}

function Header({ site, system, open, demo, status, tone, children }: { site: Site; system: System | null; open(system: System | null): void; demo: boolean; status: string; tone: "" | "old" | "live"; children?: ReactNode }) {
  return <><a className="skip" href="#main" onClick={e => { e.preventDefault(); document.getElementById("main")?.focus(); }}>Skip to the readings</a><header>
    <div className="brand">{site.config.title}
      {site.systems.length > 1 && <select aria-label="Inverter" value={system?.config.id ?? "all"} onChange={e => open(site.systems.find(x => x.config.id === e.target.value) ?? null)}>
        <option value="all">All inverters</option>{site.systems.map(x => <option key={x.config.id} value={x.config.id}>{x.config.name}</option>)}
      </select>}
    </div>
    {children}
    {demo && <span className="demo">Demo, not real readings</span>}
    <div id="fresh" className={tone}>{status}</div>
    {/* The seconds above change all the time. Only going quiet, or coming back, is worth reading out. */}
    <div className="sr" role="status">{tone === "old" ? status : tone ? "Readings are live" : ""}</div>
  </header></>;
}

/** What the browser's tab says, for when the page is not in view. */
function useTab(title: string, badge: string, bad: boolean) {
  useEffect(() => {
    document.title = badge ? `${badge} · ${title}` : title;
    const icon = document.getElementById("icon") as HTMLLinkElement;
    icon.href = icon.href.replace(/%23\w{6}/, `%23${bad ? "ba271c" : "c0840c"}`);
  }, [title, badge, bad]);
}

function All({ site, page, tabs, go, first }: { site: Site; /** One of SHARED. Left out: the overview. */ page?: string; tabs: string[]; go(system: System | null, page: string): void; first: string }) {
  const { systems } = site, [lives, setLives] = useState<(Live | null)[] | null>(null), [supply, setSupply] = useState<Supply | null>(null);
  // Each by itself: a store that does not answer must not hide the other inverters.
  const ask = (s: System | null) => s && readLive(s).catch(error => { console.error(error); return null; });
  useEvery(REFRESH, () => {
    Promise.all(systems.map(ask)).then(setLives);
    if (site.mains) Promise.all([ask(site.mains.all), ask(site.mains.part)]).then(([all, part]) => setSupply({ all: all ?? null, part: part ?? null }));
  }, []);
  const silent = lives?.filter(l => !l?.state || l.latest.stopped).length ?? 0;
  // The main meter knows best: an inverter that is not connected to the grid always reads it as out.
  const main = supply?.all, out = main?.state && !main.latest.stopped ? !main.state.gridUp : lives?.some(l => l?.state && !l.state.gridUp) ?? false;
  useTab(site.config.title, silent ? `${silent} not reporting` : out ? "Grid out" : "", silent > 0 || out);
  return <div className="wrap">
    <Header site={site} system={null} open={x => go(x, page ?? first)} demo={systems.every(s => s.demo)} tone={!lives ? "" : silent ? "old" : "live"}
      status={!lives ? "Loading" : silent ? `${silent} of ${systems.length} not reporting` : `${systems.length} live`}>
      {tabs.length > 0 && <nav aria-label="Pages">{[undefined, ...tabs].map(id => <button key={id ?? ""} aria-current={id === page ? "page" : undefined} onClick={() => go(null, id ?? first)}>{id ? every.find(p => p.id === id)!.title : "Overview"}</button>)}</nav>}
    </Header>
    <main id="main" tabIndex={-1} aria-label={page ? `${every.find(p => p.id === page)!.title}, all inverters` : "All inverters"}>{page === "settings" ? <AllSettings site={site} lives={lives} /> : page === "automations" ? <AllAutomations site={site} /> : <Overview site={site} lives={lives} supply={supply} />}</main>
  </div>;
}

function Shell({ site, system, pages, wanted, go }: { site: Site; system: System; pages: typeof every; wanted: string | undefined; go(system: System | null, page: string): void }) {
  const [live, setLive] = useState<Live | null>(null), [failed, setFailed] = useState(false);
  const page = pages.find(p => p.id === wanted) ?? pages[0]!;
  const fail = useCallback((error: unknown) => { console.error(error); setFailed(true); }, []);
  useEvery(REFRESH, () => {
    Promise.all([readLive(system), site.mains && readLive(site.mains.all).catch(error => { console.error(error); return null; })]).then(([l, main]) => { setFailed(false); setLive(withMain(l, main)); }, fail);
  }, []);

  const s = live?.state, stopped = live?.latest.stopped, gridUp = !!s?.gridUp || !!live?.noInput;
  useTab(site.config.title, !live ? "" : !s ? "No readings" : stopped ? "Stopped" : `${s.charge == null ? "" : chargeOf(s)}${gridUp ? "" : `${s.charge == null ? "G" : ", g"}rid out`}`,
    failed || !!live && (stopped || !gridUp));

  // On a phone not every tab fits.
  useEffect(() => { document.querySelector("nav [aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [page]);
  const View = page.View;
  return <HereContext value={{ site: site.config, clock: site.clock, system, mains: site.mains, all: site.systems, live, fail }}>
    <div className="wrap">
      <Header site={site} system={system} open={x => go(x, page.id)} demo={system.demo} tone={!live && !failed ? "" : failed || stopped ? "old" : "live"}
        status={failed ? "Cannot reach the readings" : !live ? "Loading" : stopped ? "Readings have stopped" : `Live, ${ago(live.latest.age ?? 0)}`}>
        <nav aria-label="Pages">{pages.map(p => <button key={p.id} aria-current={p === page ? "page" : undefined} onClick={() => go(system, p.id)}>{p.title}</button>)}</nav>
      </Header>
      <main id="main" tabIndex={-1} aria-label={`${system.config.name}, ${page.title}`}><View /></main>
    </div>
  </HereContext>;
}
