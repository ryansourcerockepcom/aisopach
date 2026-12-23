// The charts on a company's Overview: SVG drawn at the width it is shown at, so the words stay readable on a phone. Colors
// are the --lr-s slots (styles.css), checked for color blindness in the order they are stacked. Each chart turns into a
// table, and hovering or tapping one shows the numbers.

import { type PointerEvent, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bridge, claimsAhead, dilutedParts, largest, overTime, payouts, propertyMonths, raisedByYear, type Row, saleCurve, type Series, seriesOf, type Step, vestingAhead } from "../../corestake/dash.ts";
import type { State } from "../../corestake/ledger.ts";
import type { Nav } from "../../corestake/modeling.ts";
import { type Ctx, N, pct, usd } from "./ui.tsx";

const color = (slot: number) => `var(--lr-s${slot})`;
const money = (n: number) => usd(n, 0);
/** $1.5M, 250K, 0.5%. */
const short = (n: number, unit: "$" | "%" | "" = "") => {
  const a = Math.abs(n);
  const cut = (x: number) => String(Number(x.toFixed(x < 100 ? 1 : 0)));
  const s = a >= 1e9 ? `${cut(a / 1e9)}B` : a >= 1e6 ? `${cut(a / 1e6)}M` : a >= 1e3 ? `${cut(a / 1e3)}K` : cut(a);
  return `${n < 0 ? "-" : ""}${unit === "$" ? "$" : ""}${s}${unit === "%" ? "%" : ""}`;
};
/** Round numbers from 0 to at least `max`, four or five of them. */
function scale(max: number, min = 0): number[] {
  const raw = (max - min) / 4 || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999)!;
  const out: number[] = [];
  for (let i = Math.floor(min / step); i * step < max + step * 0.999; i++) out.push(i * step);
  return out;
}

/** The width a chart is shown at. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const o = new ResizeObserver(() => setW(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Data {
  head: string[];
  rows: (string | number)[][];
}
function Card({ title, sub, legend, data, more, tools, children }: { title: string; sub: string; legend?: { label: string; slot: number }[]; data: Data; more?: [string, () => void]; tools?: ReactNode; children: ReactNode }) {
  const [table, setTable] = useState(false);
  return (
    <figure className="panel lrcard lrchart">
      <h2>{title}</h2>
      <div className="lrcharthead">
        <figcaption className="lrdim">{sub}</figcaption>
        {tools}
        <button type="button" className="lrlink" onClick={() => setTable(!table)}>
          {table ? "Show chart" : "Show table"}
        </button>
        {more && (
          <button type="button" className="lrlink" onClick={more[1]}>
            {more[0]}
          </button>
        )}
      </div>
      {table ? (
        <div className="lrscroll">
          <table className="grid">
            <thead>
              <tr>
                {data.head.map((h, i) => (
                  <th key={h} className={i ? "num" : ""}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={`${i} ${r[0]}`}>
                  {r.map((c, j) => (
                    <td key={data.head[j]} className={j ? "num" : ""}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          {legend && legend.length > 1 && (
            <ul className="legend">
              {legend.map((l) => (
                <li key={l.label}>
                  <i style={{ background: color(l.slot) }} />
                  {l.label}
                </li>
              ))}
            </ul>
          )}
          {children}
        </>
      )}
    </figure>
  );
}
function Tip({ x, w, title, lines, foot }: { x: number; w: number; title: string; lines: { slot?: number; label: string; value: string }[]; foot?: string }) {
  // Kept inside the chart at both ends.
  const side = x < w * 0.3 ? "0" : x > w * 0.7 ? "-100%" : "-50%";
  return (
    <div className="tip lrtip" style={{ left: x, transform: `translateX(${side})` }} role="status">
      <strong>{title}</strong>
      {lines.map((l) => (
        <div key={l.label}>
          {l.slot != null && <i style={{ background: color(l.slot) }} />}
          <span>{l.label}</span>
          <b>{l.value}</b>
        </div>
      ))}
      {foot && <small>{foot}</small>}
    </div>
  );
}
const PAD = { l: 48, r: 14, t: 12, b: 26 };
const Grid = ({ ticks, y, w, unit }: { ticks: number[]; y: (v: number) => number; w: number; unit: "$" | "%" | "" }) => (
  <>
    {ticks.map((t) => (
      <g key={t}>
        <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? "lraxis" : "gridline"} />
        <text x={PAD.l - 7} y={y(t) + 4} textAnchor="end" className="tick">
          {short(t, unit)}
        </text>
      </g>
    ))}
  </>
);
const spread = <T,>(list: T[], most: number): T[] => {
  const k = Math.max(1, Math.ceil(list.length / Math.max(1, most)));
  return list.filter((_, i) => i % k === 0);
};
/** A bar with its far end rounded. */
const bar = (x: number, y: number, w: number, h: number, r: number) => {
  const q = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + q}Q${x},${y} ${x + q},${y}H${x + w - q}Q${x + w},${y} ${x + w},${y + q}V${y + h}Z`;
};

// ---------- the kinds of chart ----------

function Donut({ parts, middle, under }: { parts: { label: string; slot: number; value: number }[]; middle: string; under: string }) {
  const [over, setOver] = useState<string | null>(null);
  const all = parts.reduce((a, p) => a + p.value, 0);
  const [R, r, C] = [92, 60, 100];
  let turn = 0;
  const on = parts.find((p) => p.label === over);
  return (
    <div className="lrdonut">
      <svg viewBox="0 0 200 200" role="img" aria-label={parts.map((p) => `${p.label} ${pct((100 * p.value) / all)}`).join(", ")}>
        {parts.map((p) => {
          const share = p.value / all;
          const [a, b] = [turn, turn + share];
          turn = b;
          const xy = (t: number, d: number) => `${C + d * Math.sin(2 * Math.PI * t)},${C - d * Math.cos(2 * Math.PI * t)}`;
          const big = share > 0.5 ? 1 : 0;
          const d = share > 0.9999 ? `M${xy(0, R)}A${R},${R} 0 1 1 ${xy(0.5, R)}A${R},${R} 0 1 1 ${xy(0, R)}M${xy(0, r)}A${r},${r} 0 1 0 ${xy(0.5, r)}A${r},${r} 0 1 0 ${xy(0, r)}Z` : `M${xy(a, R)}A${R},${R} 0 ${big} 1 ${xy(b, R)}L${xy(b, r)}A${r},${r} 0 ${big} 0 ${xy(a, r)}Z`;
          return <path key={p.label} d={d} fill={color(p.slot)} className={`lrslice${over && over !== p.label ? " back" : ""}`} onPointerEnter={() => setOver(p.label)} onPointerLeave={() => setOver(null)} />;
        })}
        <text x="100" y="99" textAnchor="middle" className="lrbig">
          {on ? pct((100 * on.value) / all) : middle}
        </text>
        <text x="100" y="117" textAnchor="middle" className="lrsmall">
          {on ? short(on.value) : under}
        </text>
      </svg>
      <ul>
        {parts.map((p) => (
          <li key={p.label} className={over === p.label ? "on" : ""} onPointerEnter={() => setOver(p.label)} onPointerLeave={() => setOver(null)}>
            <i style={{ background: color(p.slot) }} />
            <span>{p.label}</span>
            <b>{pct((100 * p.value) / all)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bars({ rows, max, show, open }: { rows: { id: string; label: string; value: number; slot?: number; note?: string }[]; max?: number; show: (n: number) => string; open?: (id: string) => void }) {
  const top = max ?? Math.max(...rows.map((r) => r.value));
  return (
    <ul className="lrbars">
      {rows.map((r) => (
        <li key={r.id || r.label}>
          <span className="who">
            {open && r.id ? (
              <button type="button" className="lrlink" onClick={() => open(r.id)}>
                {r.label}
              </button>
            ) : (
              r.label
            )}
            {r.note && <small>{r.note}</small>}
          </span>
          <span className={max ? "track full" : "track"} aria-hidden="true">
            <i style={{ width: `${top ? (100 * r.value) / top : 0}%`, background: color(r.slot ?? 1) }} />
          </span>
          <b>{show(r.value)}</b>
        </li>
      ))}
    </ul>
  );
}

/** Bands stacked on one another. `step`: each value holds until the next, as a ledger does; else straight lines between. */
function Bands({ xs, rows, ss, step, unit, ticksX, title, show, label }: { xs: number[]; rows: number[][]; ss: Series[]; step?: boolean; unit: "$" | "%" | ""; ticksX: { x: number; label: string }[]; title: (i: number) => string; show: (n: number) => string; label: string }) {
  const [ref, w] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const H = 240;
  const sums = rows.map((r) => r.reduce((a, b) => a + b, 0));
  const ticks = unit === "%" ? [0, 25, 50, 75, 100] : scale(Math.max(...sums));
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / ticks.at(-1)!);
  const [x0, x1] = [xs[0]!, xs.at(-1)!];
  const x = (v: number) => PAD.l + ((w - PAD.l - PAD.r) * (v - x0)) / (x1 - x0 || 1);
  const used = ss.map((s, j) => ({ s, j })).filter(({ j }) => rows.some((r) => (r[j] ?? 0) > 0));
  const upTo = (i: number, j: number) => rows[i]!.slice(0, j + 1).reduce((a, b) => a + b, 0);
  const edge = (f: (i: number) => number) => {
    const p: [number, number][] = [];
    xs.forEach((v, i) => {
      if (step && i) p.push([x(v), y(f(i - 1))]);
      p.push([x(v), y(f(i))]);
    });
    return p;
  };
  const path = (p: [number, number][]) => p.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join("L");
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const v = x0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.l) / (w - PAD.l - PAD.r)) * (x1 - x0);
    let i = xs.findLastIndex((q) => q <= v);
    if (!step && i >= 0 && i < xs.length - 1 && xs[i + 1]! - v < v - xs[i]!) i++;
    setAt(Math.max(0, i));
  };
  return (
    <div className="plot" ref={ref}>
      {w > 0 && (
        <svg viewBox={`0 0 ${w} ${H}`} height={H} role="img" aria-label={label} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
          <Grid ticks={ticks} y={y} w={w} unit={unit} />
          {used.map(({ s, j }) => {
            const top = edge((i) => upTo(i, j));
            const low = edge((i) => (j ? upTo(i, j - 1) : 0)).reverse();
            return <path key={s.key} d={`M${path(top)}L${path(low)}Z`} fill={color(s.slot)} className="lrband" />;
          })}
          {ticksX.map((t) => (
            <text key={t.label} x={x(t.x)} y={H - 8} textAnchor={x(t.x) > w - 34 ? "end" : "middle"} className="tick">
              {t.label}
            </text>
          ))}
          {at != null && <line x1={x(xs[at]!)} x2={x(xs[at]!)} y1={PAD.t} y2={H - PAD.b} className="lrcross" />}
          <rect x={PAD.l} y={0} width={Math.max(0, w - PAD.l - PAD.r)} height={H - PAD.b} fill="transparent" />
        </svg>
      )}
      {at != null && <Tip x={x(xs[at]!)} w={w} title={title(at)} lines={[...used].reverse().filter(({ j }) => rows[at]![j]! > 0).map(({ s, j }) => ({ slot: s.slot, label: s.label, value: show(rows[at]![j]!) }))} foot={unit === "%" ? undefined : `${show(sums[at]!)} in all`} />}
    </div>
  );
}

/** Columns, stacked in one or side by side. */
function Columns({ rows, ss, beside, unit, show, label, total = "in all" }: { rows: Row[]; ss: { label: string; slot: number }[]; beside?: boolean; unit: "$" | ""; show: (n: number) => string; label: string; total?: string }) {
  const [ref, w] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const H = 240;
  const top = rows.map((r) => (beside ? Math.max(...r.parts) : r.parts.reduce((a, b) => a + b, 0)));
  const ticks = scale(Math.max(...top, 1));
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / ticks.at(-1)!);
  const band = (w - PAD.l - PAD.r) / rows.length;
  const n = beside ? ss.length : 1;
  const bw = Math.max(2, Math.min(24, (band * 0.72 - (n - 1) * 2) / n));
  const names = spread(rows.map((r, i) => ({ i, label: r.label })), Math.floor((w - PAD.l - PAD.r) / 62));
  return (
    <div className="plot" ref={ref}>
      {w > 0 && (
        <svg viewBox={`0 0 ${w} ${H}`} height={H} role="img" aria-label={label} onPointerLeave={() => setAt(null)}>
          <Grid ticks={ticks} y={y} w={w} unit={unit} />
          {rows.map((r, i) => {
            const mid = PAD.l + band * (i + 0.5);
            const left = mid - (n * bw + (n - 1) * 2) / 2;
            let acc = 0;
            const last = r.parts.findLastIndex((p) => p > 0);
            return (
              <g key={r.label} className={at != null && at !== i ? "back" : ""}>
                {r.parts.map((p, j) => {
                  if (p <= 0) return null;
                  if (beside) return <path key={ss[j]!.label} d={bar(left + j * (bw + 2), y(p), bw, y(0) - y(p), 4)} fill={color(ss[j]!.slot)} />;
                  const low = y(acc) - (acc ? 2 : 0);
                  acc += p;
                  return <path key={ss[j]!.label} d={bar(left, y(acc), bw, Math.max(1, low - y(acc)), j === last ? 4 : 0)} fill={color(ss[j]!.slot)} />;
                })}
                <rect x={PAD.l + band * i} y={0} width={band} height={H - PAD.b} fill="transparent" onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} />
              </g>
            );
          })}
          {names.map((t) => (
            <text key={t.label} x={PAD.l + band * (t.i + 0.5)} y={H - 8} textAnchor="middle" className="tick">
              {t.label}
            </text>
          ))}
        </svg>
      )}
      {at != null && rows[at] && (
        <Tip
          x={PAD.l + band * (at + 0.5)}
          w={w}
          title={rows[at].label}
          lines={rows[at].parts.flatMap((p, j) => (p > 0 || beside || ss.length === 1 ? [{ slot: ss[j]!.slot, label: ss[j]!.label, value: show(p) }] : []))}
          foot={beside ? `${show(rows[at].parts[0]! - rows[at].parts[1]!)} left after costs` : ss.length > 1 ? `${show(top[at]!)} ${total}` : undefined}
        />
      )}
    </div>
  );
}

/** What adds up to the net, one step at a time. */
function Bridge({ steps }: { steps: Step[] }) {
  const [ref, w] = useWidth();
  const H = 240;
  const ends = steps.flatMap((s) => [s.from, s.to]);
  const ticks = scale(Math.max(...ends, 1) * 1.08, Math.min(0, ...ends));
  const [lo, hi] = [ticks[0]!, ticks.at(-1)!];
  const y = (v: number) => PAD.t + 8 + (H - PAD.t - 8 - PAD.b) * (1 - (v - lo) / (hi - lo));
  const band = (w - PAD.l - PAD.r) / steps.length;
  const bw = Math.min(64, band * 0.6);
  return (
    <div className="plot" ref={ref}>
      {w > 0 && (
        <svg viewBox={`0 0 ${w} ${H}`} height={H} role="img" aria-label={steps.map((s) => `${s.label} ${money(s.to - s.from)}`).join(", ")}>
          <Grid ticks={ticks} y={y} w={w} unit="$" />
          {steps.map((s, i) => {
            const mid = PAD.l + band * (i + 0.5);
            const [a, b] = [Math.max(s.from, s.to), Math.min(s.from, s.to)];
            const next = steps[i + 1];
            return (
              <g key={s.label}>
                <rect x={mid - bw / 2} y={y(a)} width={bw} height={Math.max(1, y(b) - y(a))} rx={3} fill={s.total ? color(1) : s.to < s.from ? "var(--lr-down)" : "var(--lr-up)"} />
                {next && <line x1={mid + bw / 2} x2={mid + band - bw / 2} y1={y(s.to)} y2={y(s.to)} className="lraxis" />}
                <text x={mid} y={y(a) - 6} textAnchor="middle" className="lrval">
                  {short(s.to - s.from, "$")}
                </text>
                <text x={mid} y={H - 8} textAnchor="middle" className="tick">
                  {s.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ---------- the dashboard ----------

const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
export function Charts({ c, st, v }: { c: Ctx; st: State; v: Nav | null }) {
  const { book, on } = c;
  const [share, setShare] = useState(true);
  const ss = useMemo(() => seriesOf(book), [book.classes]);
  const now = useMemo(() => dilutedParts(book, st, ss), [book, st, ss]);
  const time = useMemo(() => overTime(book, on, ss), [book.entries, book.classes, book.plans, on, ss]);
  const raised = useMemo(() => raisedByYear(st, ss), [st, ss]);
  const sale = useMemo(() => saleCurve(book, st, on, ss, v?.net ?? 0), [book.classes, st, on, ss, v?.net]);
  const vest = useMemo(() => vestingAhead(st, on), [st, on]);
  const held = largest(book, st);
  const claims = claimsAhead(book, st, on);
  const months = propertyMonths(book);
  const pay = payouts(book);
  const full = now.reduce((a, b) => a + b, 0);
  const key = (rows: number[][]) => ss.filter((_, j) => rows.some((r) => (r[j] ?? 0) > 0));
  const wide = (rows: Row[], show: (n: number) => string, first: string): Data => {
    const cols = ss.map((s, j) => ({ s, j })).filter(({ j }) => rows.some((r) => r.parts[j]! > 0));
    return { head: [first, ...cols.map(({ s }) => s.label), "In all"], rows: rows.map((r) => [r.label, ...cols.map(({ j }) => show(r.parts[j]!)), show(r.parts.reduce((a, b) => a + b, 0))]) };
  };
  if (!full && !claims.length && !months.length && !pay.length) return null;
  const parts = ss.map((s, j) => ({ label: s.label, slot: s.slot, value: now[j]! })).filter((p) => p.value > 0);
  const timeRows = share ? time.map((r) => { const t = r.parts.reduce((a, b) => a + b, 0); return r.parts.map((p) => (100 * p) / t); }) : time.map((r) => r.parts);
  const years = time.length > 1 ? Array.from({ length: Number(on.slice(0, 4)) - Number(time[0]!.label.slice(0, 4)) + 1 }, (_, i) => String(Number(time[0]!.label.slice(0, 4)) + i)).filter((y) => `${y}-01-01` >= time[0]!.label) : [];
  const flow = [{ label: "Revenue", slot: 2 }, { label: "Costs", slot: 3 }];
  const top = sale.at(-1)?.value ?? 0;
  return (
    <div className="lrdash">
      {full > 0 && (
        <>
          <Card title="Ownership by class" sub="Fully diluted, preferred as converted" more={["Cap table", () => c.go("cap")]} data={{ head: ["Class", "Shares", "Share"], rows: parts.map((p) => [p.label, N(p.value), pct((100 * p.value) / full)]) }}>
            <Donut parts={parts} middle={short(full)} under="fully diluted" />
          </Card>
          <Card title="Largest holders" sub="Percent of the fully diluted total" more={["All holders", () => c.go("holders")]} data={{ head: ["Holder", "Share"], rows: held.map((h) => [h.label, pct(h.percent)]) }}>
            <Bars rows={held.map((h) => ({ id: h.id, label: h.label, value: h.percent, slot: h.id ? 1 : 0 }))} show={(n) => pct(n)} open={(holder) => c.go("holders", { holder })} />
          </Card>
        </>
      )}
      {time.length > 1 && (
        <Card
          title="Ownership over time"
          sub={share ? "How each issue and grant diluted the rest" : "Fully diluted shares"}
          legend={key(time.map((r) => r.parts))}
          more={["Ledger", () => c.go("ledger")]}
          data={wide(time, (n) => N(Math.round(n)), "Date")}
          tools={
            <span className="lrchips" role="group" aria-label="Measure">
              <button type="button" aria-pressed={share} className={share ? "on" : ""} onClick={() => setShare(true)}>
                Percent
              </button>
              <button type="button" aria-pressed={!share} className={share ? "" : "on"} onClick={() => setShare(false)}>
                Shares
              </button>
            </span>
          }
        >
          <Bands step xs={time.map((r) => day(r.label))} rows={timeRows} ss={ss} unit={share ? "%" : ""} ticksX={spread(years.map((y) => ({ x: day(`${y}-01-01`), label: y })), 7)} title={(i) => time[i]!.label} show={share ? (n) => pct(n) : (n) => N(Math.round(n))} label="Ownership by class since the first issue" />
        </Card>
      )}
      {raised.length > 0 && (
        <Card title="Money raised" sub={`By year, ${money(raised.reduce((a, r) => a + r.parts.reduce((x, y) => x + y, 0), 0))} since the start`} legend={key(raised.map((r) => r.parts))} more={["Securities", () => c.go("securities")]} data={wide(raised, money, "Year")}>
          <Columns rows={raised} ss={ss} unit="$" show={money} label="Money raised by year" />
        </Card>
      )}
      {sale.length > 0 && (
        <Card title="What a sale would pay" sub="Who gets what, by sale price after debt" legend={key(sale.map((r) => r.parts))} more={["Model a sale", () => c.go("modeling")]} data={wide(sale.filter((_, i) => i % 5 === 0).map((r) => ({ label: money(r.value), parts: r.parts })), money, "Sale price")}>
          <Bands xs={sale.map((r) => r.value)} rows={sale.map((r) => r.parts)} ss={ss} unit="$" ticksX={scale(top).filter((t) => t <= top).map((t) => ({ x: t, label: short(t, "$") }))} title={(i) => `At ${money(sale[i]!.value)}`} show={money} label="Sale proceeds by class for a range of prices" />
        </Card>
      )}
      {claims.length > 0 && (
        <Card title="Paid before common" sub={`${money(claims.reduce((a, x) => a + x.amount, 0))} in all, first in line at the top`} more={["Banks and loans", () => c.go("banks")]} data={{ head: ["Claim", "Amount"], rows: claims.map((x) => [x.label, money(x.amount)]) }}>
          <Bars rows={claims.map((x) => ({ id: "", label: x.label, value: x.amount }))} show={(n) => short(n, "$")} />
        </Card>
      )}
      {v && (v.net !== 0 || v.debt > 0) && (
        <Card title="Net asset value" sub="What it owns, less what it owes" more={["Modeling", () => c.go("modeling")]} data={{ head: ["Step", "Amount"], rows: bridge(v).map((s) => [s.label, money(s.to - s.from)]) }}>
          <Bridge steps={bridge(v)} />
        </Card>
      )}
      {months.length > 0 && (
        <Card title="Wells: revenue and costs" sub="Every property together, by month" legend={flow} more={["Oil and gas interests", () => c.go("interests")]} data={{ head: ["Month", "Revenue", "Costs", "Left"], rows: months.map((m) => [m.label, money(m.parts[0]!), money(m.parts[1]!), money(m.parts[0]! - m.parts[1]!)]) }}>
          <Columns beside rows={months} ss={flow} unit="$" show={money} label="Monthly revenue and costs" />
        </Card>
      )}
      {pay.length > 0 && (
        <Card title="Progress to payout" sub="Reversionary interests begin at 100%" more={["Oil and gas interests", () => c.go("interests")]} data={{ head: ["Property", "Recovered", "Left"], rows: pay.map((p) => [p.label, pct(p.percent), money(p.left)]) }}>
          <Bars rows={pay.map((p) => ({ id: p.id, label: p.label, value: p.percent, note: p.left ? `${money(p.left)} to go` : "Paid out" }))} max={100} show={(n) => pct(n)} open={(property) => c.go("interests", { property })} />
        </Card>
      )}
      {vest.length > 0 && (
        <Card title="Vesting ahead" sub="Options, warrants and RSUs, by quarter" more={["Securities", () => c.go("securities")]} data={{ head: ["Quarter", "Vesting"], rows: vest.map((r) => [r.label, N(r.parts[0]!)]) }}>
          <Columns rows={vest} ss={[{ label: "Vesting", slot: ss.find((s) => s.key === "options")!.slot }]} unit="" show={N} label="Shares vesting each quarter" />
        </Card>
      )}
    </div>
  );
}
