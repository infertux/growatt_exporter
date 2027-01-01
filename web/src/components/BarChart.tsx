import type { Colour } from "../core";
import { useSwitches } from "../core/switches";
import { Empty, LEFT, Plot, RIGHT, scaleY, useWidth } from "./chart";
import { css } from "./ui";

export interface Row { label: string; long: string; values: Partial<Record<string, number | null>> }

/** Bars for every row, the latest rows that fit: side by side, or on top of each other with `sum`, the name of what they add up to. */
export function BarChart({ rows, bars, height, format, legend, sum }: { rows: Row[] | undefined; bars: [key: string, name: string, colour: Colour, faint?: boolean][]; height: number; format(v: number): string; legend?: string; sum?: string }) {
  const on = useSwitches(), [box, width] = useWidth();
  if (!rows) return <Empty box={box} height={height} />;
  const keys = bars.filter(k => on(legend, k[1]));
  if (!keys.length) return <Empty box={box} height={height}>Everything is switched off in the legend</Empty>;
  const shown = rows.slice(-Math.max(5, Math.floor((width - 54) / 24)));
  if (!shown.length) return <Empty box={box} height={height}>No readings in this period</Empty>;
  const total = (r: Row, n = keys.length) => keys.slice(0, n).reduce((a, k) => a + (r.values[k[0]] ?? 0), 0), across = sum ? 1 : keys.length;
  const hi = Math.max(.2, ...shown.flatMap(r => sum ? total(r) : keys.map(k => r.values[k[0]] ?? 0))) * 1.05, y = scaleY(height, 0, hi), band = (width - LEFT - RIGHT) / shown.length;
  const each = Math.min(16, Math.max(3, (band * .76 - (across - 1) * 2) / across)), group = across * each + (across - 1) * 2, nth = Math.ceil(62 / band);
  return <Plot label={`${keys.map(k => k[1]).join(", ")}, from ${shown[0]!.long} to ${shown.at(-1)!.long}.`} box={box} width={width} height={height} lo={0} hi={hi} count={5} axis={v => v} tipAt={px => {
    const i = Math.floor((px - LEFT) / band), r = shown[i];
    return r ? { x: LEFT + (i + .5) * band, head: r.long, rows: [...sum && keys.length > 1 && keys.length === bars.length ? [[sum, "ink", keys.some(k => r.values[k[0]] != null) ? format(total(r)) : "no readings"] as [string, Colour, string]] : [], ...keys.map(([k, name, colour]): [string, Colour, string] => [name, colour, r.values[k] == null ? "no readings" : format(r.values[k])])] } : null;
  }}>
    {shown.map((r, i) => {
      const middle = LEFT + (i + .5) * band;
      return <g key={r.long}>
        {keys.map(([k, , colour, faint], j) => {
          const v = r.values[k]; if (!v) return null;
          const under = sum ? total(r, j) : 0, x = middle - group / 2 + (sum ? 0 : j * (each + 2)), z = y(under), top = y(under + v), q = Math.max(0, Math.min(3, each / 2, z - top));
          return <path key={k} d={`M${x} ${z}V${top + q}q0 ${-q} ${q} ${-q}h${each - 2 * q}q${q} 0 ${q} ${q}V${z}Z`} fill={css(colour)} opacity={faint ? .5 : undefined} stroke={sum && css("panel")} />;
        })}
        {(shown.length - 1 - i) % nth === 0 && <text x={middle} y={height - 5} textAnchor="middle">{r.label}</text>}
      </g>;
    })}
  </Plot>;
}
