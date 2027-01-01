import { useHere, type Site, type System } from "../core";
import { HereContext, type Live } from "../core/system";
import { ChargeBar } from "../components/BatteryBar";
import { Controls } from "../components/Controls";

/** Whether anything can be changed on this inverter from here. */
export const changeable = (site: Site, system: System) => site.config.control != null && system.config.inverter != null;

/** This inverter's settings that can be changed. */
export function Settings() {
  const { system, live } = useHere();
  return <>
    <h1>{system.config.name} settings</h1>
    <div className="settings"><Controls title="Change settings">{live?.state && !live.latest.stopped && <ChargeBar live={live} />}</Controls></div>
  </>;
}

/** Those of every inverter, side by side. */
export function AllSettings({ site, lives }: { site: Site; lives: (Live | null | undefined)[] | null }) {
  return <>
    <h1>Inverter settings</h1>
    <div className="grid cards settings">{site.systems.map((system, i) => {
      const live = lives?.[i] ?? null;
      return changeable(site, system) && <HereContext key={system.config.id} value={{ site: site.config, clock: site.clock, system, live, fail: console.error }}>
        <Controls title={<a href={`#${system.config.id}`}>{system.config.name}</a>}>{live?.state && !live.latest.stopped && <ChargeBar live={live} />}</Controls>
      </HereContext>;
    })}</div>
  </>;
}
