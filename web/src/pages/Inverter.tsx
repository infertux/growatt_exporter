import { fill, useHere } from "../core";
import { Facts, Panel } from "../components/ui";

export function Inverter() {
  const { site, system: { driver, config }, live } = useHere(), readings = live?.latest.readings ?? {};
  return <>
    <div className="grid two" style={{ marginTop: 20 }}>
      <Panel title="Readings" side={<span className="unit">{driver.name}</span>}><Facts rows={driver.readings.map(([label, text]) => [label, fill(text, readings)])} /></Panel>
      <Panel title="Settings" side={site.control && config.inverter != null && <a href={`#${config.id}/settings`}>Change</a>}><Facts rows={driver.settings.map(([label, text]) => [label, fill(text, readings)])} />{driver.settingsNote && <p className="note">{driver.settingsNote}</p>}</Panel>
    </div>
    {config.connect && <div className="grid two">{config.connect.map(c => <Panel key={c.title} title={c.title}>
      <Facts rows={c.facts.map(f => [f.label, f.code ? <code>{f.value}</code> : f.value.startsWith("https://") ? <a href={f.value}>{f.value.slice(8)}</a> : f.value])} />
      {c.note && <p className="note">{c.note}</p>}
    </Panel>)}</div>}
  </>;
}
