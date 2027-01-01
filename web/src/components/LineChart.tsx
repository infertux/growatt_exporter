import { DAY, DM, HM, useHere, type Colour, type Level, type Point, type Span } from "../core";
import { useSwitches } from "../core/switches";
import { BOTTOM, Empty, LEFT, Plot, RIGHT, TOP, scaleY, timeTicks, useWidth } from "./chart";
import { css } from "./ui";

export interface Series { name: string; colour: Colour; points: Point[]; dashed?: boolean }
/** A stretch shaded behind the lines. */
export interface Band { name: string; from: number; to: number; colour: Colour; opacity: number }

interface Props extends Span {
  /** undefined while loading. A gap longer than 2.5 steps breaks a line. */
  series: Series[] | undefined;
  height: number;
  /** A value in the box under the pointer, and on the axis when that differs. */
  format(value: number, name: string): string;
  axis?(value: number): string | number;
  /** The ends of the axis. Left out: from the readings. */
  lo?: number; hi?: number;
  /** Fill under every line, or under the one with this name. */
  area?: boolean | string;
  /** Always show zero. It is the floor when nothing is below it. */
  zero?: boolean;
  /** One dot per point and no line. */
  dots?: boolean;
  bands?: Band[];
  /** About how many lines across. */
  count?: number;
  /** The legend whose switches apply. */
  legend?: string;
  levels?: Level[];
  marks?: { at: number; value: number; label: string; colour: Colour }[];
}

export function LineChart({ series, height, t0, t1, step, format, axis, lo, hi, area, zero, dots, bands = [], count, legend, levels = [], marks = [] }: Props) {
  const { clock } = useHere(), on = useSwitches(), [box, width] = useWidth();
  if (!series) return <Empty box={box} height={height} />;
  const shown = series.filter(s => on(legend, s.name)), all = shown.flatMap(s => s.points.map(p => p[1]));
  if (!shown.length) return <Empty box={box} height={height}>Everything is switched off in the legend</Empty>;
  if (!all.length) return <Empty box={box} height={height}>No readings in this period</Empty>;

  const ends = zero ? [0] : [];
  let a = lo ?? all.reduce((x, v) => Math.min(x, v), ends[0] ?? Infinity), b = hi ?? all.reduce((x, v) => Math.max(x, v), ends[0] ?? -Infinity);
  if (lo == null && !(zero && a === 0)) a -= (b - a) * .08;
  if (hi == null) b += (b - a || 1) * .08;
  const x = (t: number) => LEFT + (t - t0) / (t1 - t0) * (width - LEFT - RIGHT), y = scaleY(height, a, b), foot = y(Math.max(a, Math.min(b, 0)));

  const tipAt = (px: number) => {
    const t = t0 + (px - LEFT) / (width - LEFT - RIGHT) * (t1 - t0);
    const near = shown.flatMap(s => {
      const p = nearest(s.points, t);
      return p && Math.abs(p[0] - t) <= step * 1.5 ? [{ at: p[0], row: [s.name, s.colour, format(p[1], s.name)] as [string, Colour, string] }] : [];
    });
    if (!near.length) return null;
    const at = near[0]!.at;
    return { x: x(at), rows: near.map(n => n.row), head: step >= DAY ? clock.format(at - 1, { weekday: "short", ...DM }) : clock.format(at, { ...DM, ...HM }) };
  };
  const label = shown.flatMap(s => { const v = s.points.map(p => p[1]); return v.length ? [`${s.name}: lowest ${format(v.reduce((m, x) => Math.min(m, x)), s.name)}, highest ${format(v.reduce((m, x) => Math.max(m, x)), s.name)}, last ${format(v.at(-1)!, s.name)}.`] : []; }).join(" ");
  return <Plot label={label} box={box} width={width} height={height} lo={a} hi={b} count={count ?? (height > 200 ? 5 : 4) + (zero && a < 0 ? 2 : 0)} axis={axis ?? (v => format(v, ""))} tipAt={tipAt}
    under={bands.filter(z => on(legend, z.name) && z.to > t0 && z.from < t1).map((z, i) => {
      const from = x(Math.max(t0, z.from)), to = x(Math.min(t1, z.to));
      return <rect key={i} x={from} y={TOP} width={to - from} height={height - TOP - BOTTOM} fill={css(z.colour)} opacity={z.opacity} />;
    })}>
    {levels.filter(l => on("level", l.name)).map(l => <line key={l.name} x1={LEFT} x2={width - RIGHT} y1={y(l.at)} y2={y(l.at)} stroke={css(l.colour)} strokeWidth="1.5" strokeDasharray="6 4" />)}
    {timeTicks(clock, t0, t1, width - LEFT).filter(([t]) => x(t) < width - 18).map(([t, label]) => <text key={t} x={x(t)} y={height - 5} textAnchor="middle">{label}</text>)}
    {shown.map(s => dots ? s.points.map(([t, v]) => <circle key={`${s.name}${t}`} cx={x(t)} cy={y(v)} r="3" fill={css(s.colour)} />)
      : pieces(s.points, step).map((piece, i) => {
        const d = piece.map(([t, v], j) => `${j ? "L" : "M"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join("");
        return <g key={`${s.name}${i}`}>
          {(area === true || area === s.name) && <path d={`${d}L${x(piece.at(-1)![0])} ${foot}L${x(piece[0]![0])} ${foot}Z`} fill={css(s.colour)} opacity=".14" />}
          <path d={d} fill="none" stroke={css(s.colour)} strokeWidth={s.dashed ? 1.5 : 2} strokeDasharray={s.dashed ? "5 4" : undefined} strokeLinejoin="round" strokeLinecap="round" />
        </g>;
      }))}
    {marks.filter(m => m.at > t0 && m.at < t1).map(m => <g key={m.at}>
      <circle cx={x(m.at)} cy={y(m.value)} r="5" fill={css(m.colour)} stroke={css("panel")} strokeWidth="2" />
      <text x={x(m.at)} y={y(m.value) + 20} textAnchor={x(m.at) > width - 60 ? "end" : x(m.at) < LEFT + 40 ? "start" : "middle"} style={{ fill: css("ink"), fontWeight: 600 }}>{m.label}</text>
    </g>)}
  </Plot>;
}
function pieces(points: Point[], step: number): Point[][] {
  const out: Point[][] = [];
  let before = -Infinity;
  for (const p of points) { if (p[0] - before > step * 2.5) out.push([]); out.at(-1)!.push(p); before = p[0]; }
  return out;
}
function nearest(points: Point[], t: number): Point | undefined {
  let i = 0, j = points.length - 1;
  while (j - i > 1) { const m = (i + j) >> 1; if (points[m]![0] < t) i = m; else j = m; }
  const a = points[i], b = points[j];
  return a && b && Math.abs(a[0] - t) < Math.abs(b[0] - t) ? a : b;
}
