// Two charts, drawn as SVG from the engine's numbers: yearly production stacked by resource group, and a
// well's decline (history and forecast) on a log axis. Colours are the validated dark categorical slots
// (dataviz palette, checked against the panel surface); every value is also in a table.
import { type PointerEvent, useState } from "react";
import { boeUnit, getDisplay, int, rateUnit, tick, volumeScale } from "./format.ts";

export const GROUPS = [
  { key: "proved", label: "Proved", color: "var(--s1)", cats: ["PDP", "PDNP", "PUD"] },
  { key: "probable", label: "Probable", color: "var(--s2)", cats: ["PROB"] },
  { key: "possible", label: "Possible", color: "var(--s3)", cats: ["POSS"] },
  { key: "contingent", label: "Contingent", color: "var(--s4)", cats: ["C1", "C2", "C3"] },
  { key: "prospective", label: "Prospective", color: "var(--s5)", cats: ["U1", "U2", "U3"] },
] as const;

export interface YearRow {
  year: string;
  boe: Record<string, number>;
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** Yearly net BOE stacked by resource group. */
export function StackedYears({ rows, years = 25 }: { rows: YearRow[]; years?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const data = rows.slice(0, years).map((r) => {
    const parts = GROUPS.map((g) => g.cats.reduce((a, c) => a + (r.boe[c] ?? 0), 0));
    return { year: r.year, parts, total: parts.reduce((a, b) => a + b, 0) };
  });
  const present = GROUPS.map((_, i) => data.some((d) => (d.parts[i] ?? 0) > 0));
  const k = volumeScale("boe", getDisplay());
  const vol = (v: number) => int(v * k);
  if (!data.length) return <p className="muted">No production yet.</p>;
  const W = 760;
  const H = 260;
  const pad = { l: 64, r: 12, t: 12, b: 28 };
  // Round the axis in the units shown, so metric ticks land on round numbers too.
  const max = niceMax(Math.max(...data.map((d) => d.total)) * k) / k;
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const h = hover == null ? null : data[hover];
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li className="unit">Net {boeUnit(getDisplay())} per year</li>
          {GROUPS.map((g, i) =>
            present[i] ? (
              <li key={g.key}>
                <i style={{ background: g.color }} />
                {g.label}
              </li>
            ) : null,
          )}
        </ul>
        <button type="button" className="link" onClick={() => setTable((t) => !t)}>
          {table ? "Show chart" : "Show table"}
        </button>
      </div>
      {table ? (
        <table className="grid">
          <thead>
            <tr>
              <th>Year</th>
              {GROUPS.map((g, i) => (present[i] ? <th key={g.key}>{g.label}</th> : null))}
              <th>Total, {boeUnit(getDisplay())}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.year}>
                <td>{d.year}</td>
                {d.parts.map((p, i) => (present[i] ? <td key={GROUPS[i]?.key}>{int(p)}</td> : null))}
                <td>{int(d.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="plot" onPointerLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Net BOE per year by resource group">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="gridline" />
                <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="tick">
                  {tick(t * k)}
                </text>
              </g>
            ))}
            {data.map((d, i) => {
              let acc = 0;
              const x = pad.l + i * bw + 2;
              const w = Math.max(2, bw - 4);
              return (
                <g key={d.year} className={hover === i ? "lift" : ""}>
                  {d.parts.map((p, j) => {
                    if (p <= 0) return null;
                    const y0 = y(acc);
                    acc += p;
                    const y1 = y(acc);
                    const top = d.parts.slice(j + 1).every((q) => q <= 0);
                    const bottom = d.parts.slice(0, j).every((q) => q <= 0);
                    // A 2px surface gap between stacked segments; the lowest sits on the baseline.
                    const hgt = Math.max(0, y0 - y1 - (bottom ? 0 : 2));
                    const r = top ? Math.min(4, w / 2, hgt) : 0;
                    // Only the data end is rounded; the segment sits square on the baseline or the one below.
                    const d0 = `M${x},${y1 + hgt}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y1 + hgt}Z`;
                    return <path key={GROUPS[j]?.key} d={d0} fill={GROUPS[j]?.color} />;
                  })}
                  {(i % Math.ceil(data.length / 12) === 0 || i === data.length - 1) && (
                    <text x={x + w / 2} y={H - 8} textAnchor="middle" className="tick">
                      {d.year}
                    </text>
                  )}
                  <rect
                    x={pad.l + i * bw}
                    y={pad.t}
                    width={bw}
                    height={H - pad.t - pad.b}
                    fill="transparent"
                    onPointerEnter={() => setHover(i)}
                  />
                </g>
              );
            })}
          </svg>
          {h && hover != null && (
            <div
              className="tip"
              style={{ left: `${((pad.l + (hover + 0.5) * bw) / W) * 100}%` }}
              role="status"
            >
              <strong>{h.year}</strong>
              {GROUPS.map((g, i) =>
                (h.parts[i] ?? 0) > 0 ? (
                  <div key={g.key}>
                    <i style={{ background: g.color }} /> <b>{vol(h.parts[i] ?? 0)}</b> {g.label}
                  </div>
                ) : null,
              )}
              <div className="muted">
                <b>{vol(h.total)}</b> {boeUnit(getDisplay())} total
              </div>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}

export interface DeclinePoint {
  month: string;
  oil: number;
  gas: number;
  water?: number;
}

/** History (dots) and forecast (line), oil and gas, as daily rates on a log axis. */
export function DeclineChart({ history: hist, forecast: fc }: { history: DeclinePoint[]; forecast: DeclinePoint[] }) {
  const [hover, setHover] = useState<string | null>(null);
  const disp = getDisplay();
  const ko = volumeScale("oil", disp);
  const kg = volumeScale("gas", disp);
  const scale = (p: DeclinePoint) => ({ month: p.month, oil: p.oil * ko, gas: p.gas * kg, water: (p.water ?? 0) * ko });
  const history = hist.map(scale);
  const forecast = fc.map(scale);
  const all = [...history, ...forecast].sort((a, b) => a.month.localeCompare(b.month));
  if (!all.length) return <p className="muted">No production or forecast to draw.</p>;
  const months = [...new Set(all.map((p) => p.month))].sort();
  const W = 760;
  const H = 280;
  const pad = { l: 56, r: 12, t: 12, b: 28 };
  const showWater = all.some((p) => p.water > 0);
  const vals = all.flatMap((p) => [p.oil, p.gas, ...(showWater ? [p.water] : [])]).filter((v) => v > 0);
  const lo = 10 ** Math.floor(Math.log10(Math.max(1, Math.min(...vals))));
  const hi = 10 ** Math.ceil(Math.log10(Math.max(10, ...vals)));
  const xi = new Map(months.map((m, i) => [m, i]));
  const x = (m: string) => pad.l + ((xi.get(m) ?? 0) / Math.max(1, months.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) =>
    pad.t + (H - pad.t - pad.b) * (1 - (Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
  const decades: number[] = [];
  for (let d = lo; d <= hi; d *= 10) decades.push(d);
  const path = (k: "oil" | "gas" | "water") =>
    forecast
      .filter((p) => p[k] > 0)
      .map((p, i) => `${i ? "L" : "M"}${x(p.month).toFixed(1)},${y(p[k]).toFixed(1)}`)
      .join("");
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const f = (px - pad.l) / (W - pad.l - pad.r);
    const i = Math.round(f * (months.length - 1));
    setHover(months[Math.max(0, Math.min(months.length - 1, i))] ?? null);
  };
  const at = (list: DeclinePoint[]) => list.find((p) => p.month === hover);
  const hH = at(history);
  const hF = at(forecast);
  const yearTicks = months.filter((m) => m.endsWith("-01"));
  const step = Math.ceil(yearTicks.length / 10);
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li>
            <i style={{ background: "var(--s1)" }} />
            Oil, {rateUnit("oil", disp)}
          </li>
          <li>
            <i style={{ background: "var(--s2)" }} />
            Gas, {rateUnit("gas", disp)}
          </li>
          {showWater && (
            <li>
              <i style={{ background: "var(--s3)" }} />
              Water, {rateUnit("oil", disp)}
            </li>
          )}
          <li className="muted">dots history, line forecast</li>
        </ul>
      </div>
      <div className="plot" onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Decline curve, log scale" onPointerMove={onMove}>
          {decades.map((d) => (
            <g key={d}>
              <line x1={pad.l} x2={W - pad.r} y1={y(d)} y2={y(d)} className="gridline" />
              <text x={pad.l - 8} y={y(d) + 4} textAnchor="end" className="tick">
                {int(d)}
              </text>
            </g>
          ))}
          {yearTicks
            .filter((_, i) => i % step === 0)
            .map((m) => (
              <text key={m} x={x(m)} y={H - 8} textAnchor="middle" className="tick">
                {m.slice(0, 4)}
              </text>
            ))}
          {showWater && <path d={path("water")} className="fline" stroke="var(--s3)" />}
          <path d={path("gas")} className="fline" stroke="var(--s2)" />
          <path d={path("oil")} className="fline" stroke="var(--s1)" />
          {history.map((p) => (
            <g key={p.month}>
              {showWater && p.water > 0 && <circle cx={x(p.month)} cy={y(p.water)} r={2.5} fill="var(--s3)" className="dot" />}
              {p.gas > 0 && <circle cx={x(p.month)} cy={y(p.gas)} r={3} fill="var(--s2)" className="dot" />}
              {p.oil > 0 && <circle cx={x(p.month)} cy={y(p.oil)} r={3} fill="var(--s1)" className="dot" />}
            </g>
          ))}
          {hover && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} className="cross" />}
        </svg>
        {hover && (hH || hF) && (
          <div className="tip" style={{ left: `${(x(hover) / W) * 100}%` }} role="status">
            <strong>{hover}</strong>
            {[
              ["Oil", (hH ?? hF)?.oil ?? 0, "var(--s1)", rateUnit("oil", disp)],
              ["Gas", (hH ?? hF)?.gas ?? 0, "var(--s2)", rateUnit("gas", disp)],
              ...(showWater ? [["Water", (hH ?? hF)?.water ?? 0, "var(--s3)", rateUnit("oil", disp)]] : []),
            ].map(([k, v, c, u]) => (
              <div key={k as string}>
                <i style={{ background: c as string }} /> <b>{int(v as number)}</b> {u} {k}
              </div>
            ))}
            <div className="muted">{hH ? "history" : "forecast"}</div>
          </div>
        )}
      </div>
    </figure>
  );
}
