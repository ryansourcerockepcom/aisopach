// Two charts, drawn as SVG from the engine's numbers: yearly production stacked by resource group, and a
// well's decline (history and forecast) on a log axis. Colours are the validated dark categorical slots
// (dataviz palette, checked against the panel surface); every value is also in a table.
import { type PointerEvent, useId, useState, useSyncExternalStore } from "react";
import { boeUnit, getDisplay, int, rateUnit, tick, volumeScale } from "./format.ts";
import {
  CURVES,
  type CurveKey,
  type CurveStyle,
  DASH_ARRAY,
  DEFAULT_CURVES,
  type Dash,
  type GraphSetup,
  type Mark,
  type Plotted,
  SCALE_LABEL,
  type Scale,
  X_LABEL,
  type XAxis,
  applySetup,
  axisRange,
  axisTicks,
  currentSetup,
  deleteTemplate,
  plotted,
  saveTemplate,
  subscribe as subscribeGraphs,
  templates,
} from "./graphs.ts";
import { type ArpsParams, FORECAST_HORIZON_MONTHS, addMonths, rateAt } from "./engine/engine.ts";
import { dragStart, previewRate, solveDi } from "./curveedit.ts";
import { FLOW_REGIMES } from "./forecasttools.ts";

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

/** Production on the graph setup in use (see graphs.ts): semi-log, log-log or Cartesian, against date, months on
 * production or cumulative volume, each curve in its own style. The toolbar picks or saves a template. */
export type EditStream = "oil" | "gas" | "water";

/** Lets the person drag a well's forecast. `params` are each stream's Arps numbers measured from the forecast start
 * (month 0 is the first forecast month); null where the stream can't be dragged (segments, a ratio, no fit).
 * `off` says why nothing can be dragged at all. */
export interface CurveEdit {
  params: Partial<Record<EditStream, ArpsParams | null>>;
  commit: (stream: EditStream, p: ArpsParams) => void;
  off?: string;
  /** A curve being dragged in another graph of the same well, drawn here too so every pane moves together. */
  preview?: CurvePreview | null;
  /** Told while this graph's curve is dragged (null when let go), so the other panes can follow. */
  onPreview?: (p: CurvePreview | null) => void;
}
export interface CurvePreview {
  stream: EditStream;
  p: ArpsParams;
  /** How far out (forecast month) the end was pulled, when it was pulled sideways. */
  endJ?: number;
}

const STREAM_NAME: Record<EditStream, string> = { oil: "Oil", gas: "Gas", water: "Water" };

export function DeclineChart({
  history: hist,
  forecast: fc,
  edit,
  setup: fixed,
  compact,
}: {
  history: DeclinePoint[];
  forecast: DeclinePoint[];
  edit?: CurveEdit;
  /** A setup for this graph alone (a pane of the four-graph view); the shared template otherwise. */
  setup?: GraphSetup;
  /** A small pane: no template bar, a shorter legend, a squatter plot. */
  compact?: boolean;
}) {
  const shared = useSyncExternalStore(subscribeGraphs, currentSetup);
  const setup = fixed ?? shared;
  const [hover, setHover] = useState<number | null>(null);
  const [sel, setSel] = useState<EditStream | null>(null);
  const [drag, setDrag] = useState<{ which: "start" | "end"; p: ArpsParams; end?: { j: number; v: number } } | null>(null);
  // How many forecast months are drawn: 20 years past the history unless a drag carried the curve further out.
  const [showN, setShowN] = useState<number | null>(null);
  // While a curve is being adjusted the rate axis holds still, so a dropped handle stays where it was let go.
  const [lock, setLock] = useState<[number, number] | null>(null);
  const clip = `clip${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const disp = getDisplay();
  const ko = volumeScale("oil", disp);
  const kg = volumeScale("gas", disp);
  const scale = (p: DeclinePoint) => ({ month: p.month, oil: p.oil * ko, gas: p.gas * kg, water: (p.water ?? 0) * ko });
  const anchor = hist.at(-1)?.month ?? (fc[0] ? addMonths(fc[0].month, -1) : "");
  const defN = fc.filter((p) => p.month <= addMonths(anchor, 240)).length;
  const nShown = Math.min(fc.length, Math.max(defN, showN ?? 0));
  const rows = plotted(hist.map(scale), fc.slice(0, nShown).map(scale), setup.x);
  if (!rows.length) return <p className="muted">No production or forecast to draw.</p>;
  const W = 760;
  const H = compact ? 380 : 300;
  const pad = compact ? { l: 70, r: 14, t: 12, b: 44 } : { l: 58, r: 14, t: 12, b: 34 };
  const logY = setup.scale !== "cartesian";
  const logX = setup.scale === "loglog";
  const shown = CURVES.filter((c) => setup.curves[c.key].show);
  const valueOf = (r: Plotted, k: CurveKey, stream: "oil" | "gas" | "water") => (k.endsWith("Hist") ? r.hist : r.fc)?.[stream] ?? 0;
  const ys = rows.flatMap((r) => shown.map((c) => valueOf(r, c.key, c.stream))).filter((v) => v > 0);
  if (!ys.length) return <p className="muted">No production or forecast to draw.</p>;
  const auto = axisRange(ys, logY);
  const [ylo, yhi] = sel && lock ? lock : auto;
  // ---- dragging a forecast: which curve, and room past its end to pull it further out ----
  const editable = (k: EditStream) => !!edit && !edit.off && !!edit.params[k];
  const axisOk = setup.x === "date" || setup.x === "months";
  const canEdit = !!edit && !edit.off && axisOk && (["oil", "gas", "water"] as const).some(editable);
  const active = canEdit && sel && editable(sel) ? sel : null;
  const fcRows = rows.filter((r) => r.fc && !r.hist);
  const extra = active && fcRows.length ? Math.max(0, Math.min(Math.max(24, Math.round(fcRows.length * 0.25)), FORECAST_HORIZON_MONTHS - nShown)) : 0;
  const xs = rows.map((r) => r.at);
  if (extra) xs.push((xs.at(-1) ?? 0) + extra);
  const [xlo, xhi] = logX ? axisRange(xs, true) : setup.x === "date" ? [0, Math.max(1, rows.length - 1 + extra)] : axisRange(xs, false);
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const x = (v: number) =>
    pad.l + iw * (logX ? (Math.log10(Math.max(v, xlo)) - Math.log10(xlo)) / (Math.log10(xhi) - Math.log10(xlo)) : (v - xlo) / (xhi - xlo || 1));
  const y = (v: number) =>
    pad.t + ih * (1 - (logY ? (Math.log10(Math.max(v, ylo)) - Math.log10(ylo)) / (Math.log10(yhi) - Math.log10(ylo)) : (v - ylo) / (yhi - ylo || 1)));
  const yTicks = axisTicks(ylo, yhi, logY);
  const xTicks: { v: number; label: string }[] =
    setup.x === "date"
      ? (() => {
          const last = rows.length - 1;
          const monthAt = (i: number) => (i <= last ? (rows[i]?.month ?? "") : addMonths(rows[last]?.month ?? "", i - last));
          const years = Array.from({ length: rows.length + extra }, (_, i) => ({ m: monthAt(i), i })).filter(({ m }) => m.endsWith("-01"));
          const step = Math.ceil(years.length / 10) || 1;
          return years.filter((_, i) => i % step === 0).map(({ m, i }) => ({ v: i, label: m.slice(0, 4) }));
        })()
      : axisTicks(xlo, xhi, logX).map((v) => ({ v, label: tick(v) }));
  const series = (k: CurveKey, stream: "oil" | "gas" | "water") =>
    rows.filter((r) => valueOf(r, k, stream) > 0 && (!logX || r.at > 0)).map((r) => ({ px: x(r.at), py: y(valueOf(r, k, stream)) }));
  const base = active ? (edit?.params[active] ?? null) : null;
  const live = drag?.p ?? base;
  // Forecast month j sits at t = j + 0.5 on the curve and at fcRows[0].at + j along the bottom.
  const at0 = fcRows[0]?.at ?? 0;
  const drawnOf = (k: EditStream | null, j: number) => (k ? (fcRows[j]?.fc?.[k] ?? 0) : 0);
  const drawnAt = (j: number) => drawnOf(active, j);
  const lastPos = (() => {
    let k = -1;
    fcRows.forEach((_, j) => {
      if (drawnAt(j) > 0) k = j;
    });
    return k;
  })();
  const maxJ = fcRows.length - 1 + extra;
  // The drawn curve carries interest, risk and the limit: the ratio of drawn to Arps rate at a month (the last drawn
  // month's ratio past the end) turns a point on the graph into an Arps rate and back.
  const factor = (j: number) => {
    const jj = j <= lastPos && drawnAt(j) > 0 ? j : lastPos;
    const a = base && jj >= 0 ? rateAt(base, jj + 0.5) : 0;
    return a > 0 ? drawnAt(jj) / a : 0;
  };
  const shownAt = (j: number) =>
    !base || !live ? drawnAt(j) : j <= lastPos ? previewRate(drawnAt(j), base, live, j + 0.5) : factor(j) * rateAt(live, j + 0.5);
  const yInv = (py: number) => {
    const f = 1 - (Math.min(Math.max(py, pad.t - 40), H - pad.b + 40) - pad.t) / ih;
    return logY ? 10 ** (Math.log10(ylo) + f * (Math.log10(yhi) - Math.log10(ylo))) : ylo + f * (yhi - ylo);
  };
  const xInv = (px: number) => {
    const f = (Math.min(Math.max(px, pad.l), W - pad.r) - pad.l) / iw;
    return logX ? 10 ** (Math.log10(xlo) + f * (Math.log10(xhi) - Math.log10(xlo))) : xlo + f * (xhi - xlo);
  };
  const svgPt = (e: PointerEvent<SVGElement>) => {
    const svg = (e.currentTarget as SVGElement).ownerSVGElement ?? (e.currentTarget as SVGSVGElement);
    const m = svg.getScreenCTM();
    if (m) return new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const b = svg.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H };
  };
  const grab = (which: "start" | "end") => (e: PointerEvent<SVGCircleElement>) => {
    if (!base) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!lock) setLock([ylo, yhi]);
    setDrag({ which, p: base, end: which === "end" ? { j: lastPos, v: drawnAt(lastPos) } : undefined });
    if (active) edit?.onPreview?.({ stream: active, p: base });
  };
  const pull = (e: PointerEvent<SVGCircleElement>) => {
    if (!drag || !base) return;
    const pt = svgPt(e);
    const v = yInv(pt.y);
    if (!(v > 0)) return;
    if (drag.which === "start") {
      const p = dragStart(base, drawnAt(0), v);
      setDrag({ ...drag, p });
      if (active) edit?.onPreview?.({ stream: active, p });
      return;
    }
    // The end goes up or down (the decline) and sideways (how far out the curve runs); the curve passes through it.
    const j = Math.max(1, Math.min(maxJ, Math.round(xInv(pt.x) - at0)));
    const k = factor(j);
    if (!(k > 0)) return;
    const p = solveDi(base, j + 0.5, v / k);
    setDrag({ ...drag, p, end: { j, v } });
    if (active) edit?.onPreview?.({ stream: active, p, endJ: j });
  };
  const drop = () => {
    if (drag && active) {
      edit?.commit(active, drag.p);
      if (drag.end && drag.end.j >= nShown - 1) setShowN(Math.min(FORECAST_HORIZON_MONTHS, drag.end.j + 13));
    }
    setDrag(null);
    edit?.onPreview?.(null);
  };
  // What to draw as the moving curve: this graph's own drag, or one going on in another pane of the same well.
  const ghost: CurvePreview | null =
    drag && active ? { stream: active, p: drag.p } : canEdit && edit?.preview && editable(edit.preview.stream) ? edit.preview : null;
  const ghostBase = ghost ? (edit?.params[ghost.stream] ?? null) : null;
  // This graph's own drag draws through its handles (and past the end when pulled sideways); another pane's drag is
  // redrawn here from the same Arps numbers, as far out as that pane carried it.
  const ghostPoints: { j: number; v: number }[] = (() => {
    if (!ghost || !ghostBase) return [];
    if (drag && active) return Array.from({ length: Math.max(lastPos, drag.end?.j ?? 0, drag.which === "end" ? maxJ : 0) + 1 }, (_, j) => ({ j, v: shownAt(j) }));
    const k = ghost.stream;
    let last = -1;
    fcRows.forEach((_, j) => {
      if (drawnOf(k, j) > 0) last = j;
    });
    if (last < 0) return [];
    const ratio = (() => {
      const a = rateAt(ghostBase, last + 0.5);
      return a > 0 ? drawnOf(k, last) / a : 0;
    })();
    return Array.from({ length: Math.max(last, ghost.endJ ?? 0) + 1 }, (_, j) => ({
      j,
      v: j <= last ? previewRate(drawnOf(k, j), ghostBase, ghost.p, j + 0.5) : ratio * rateAt(ghost.p, j + 0.5),
    }));
  })();
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - b.left) / b.width) * W;
    let best = 0;
    let gap = Infinity;
    rows.forEach((r, i) => {
      const d = Math.abs(x(r.at) - px);
      if (d < gap) {
        gap = d;
        best = i;
      }
    });
    setHover(best);
  };
  const guides = (() => {
    if (!(logX && setup.x === "months")) return [];
    const stream = (["oil", "gas"] as const).find((k) => rows.some((r) => (r.hist?.[k] ?? 0) > 0));
    if (!stream) return [];
    const last = [...rows].reverse().find((r) => (r.hist?.[stream] ?? 0) > 0 && r.at > 0);
    if (!last) return [];
    const q = last.hist?.[stream] ?? 0;
    return FLOW_REGIMES.map((g) => ({
      label: g.label,
      x1: Math.max(xlo, last.at / 4),
      y1: q * (Math.max(xlo, last.at / 4) / last.at) ** g.slope,
      x2: xhi,
      y2: q * (xhi / last.at) ** g.slope,
    }));
  })();
  const hr = hover == null ? undefined : rows[hover];
  const volUnit = (s: "oil" | "gas") => `thousand ${rateUnit(s, disp).replace("/d", "")}`;
  const xTitle = setup.x === "cumOil" ? `Cumulative oil, ${volUnit("oil")}` : setup.x === "cumGas" ? `Cumulative gas, ${volUnit("gas")}` : X_LABEL[setup.x];
  return (
    <figure className={`chart${compact ? " compact" : ""}`}>
      {!fixed && <GraphToolbar setup={setup} />}
      {edit && (!compact || active) && (
        <div className={`editbar${active ? " on" : ""}`}>
          {edit.off ? (
            <span className="muted small">{edit.off}</span>
          ) : !axisOk ? (
            <span className="muted small">To drag a forecast, pick Date or Months along the bottom.</span>
          ) : !canEdit ? (
            <span className="muted small">No fitted oil, gas or water decline to drag on this well.</span>
          ) : (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!active}
                  onChange={(e) => {
                    setSel(e.target.checked ? ((["oil", "gas", "water"] as const).find(editable) ?? null) : null);
                    if (!e.target.checked) setLock(null);
                  }}
                />
                Adjust by hand
              </label>
              {active && (
                <fieldset className="seg" aria-label="Curve to adjust">
                  {(["oil", "gas", "water"] as const).filter(editable).map((k) => (
                    <label key={k} className={active === k ? "on" : ""}>
                      <input type="radio" checked={active === k} onChange={() => setSel(k)} />
                      {STREAM_NAME[k]}
                    </label>
                  ))}
                </fieldset>
              )}
              {active && live ? (
                <>
                  <NumBox
                    label={`qi, ${rateUnit(active === "gas" ? "gas" : "oil", disp)}`}
                    value={live.qi * (active === "gas" ? kg : ko)}
                    digits={1}
                    step={1}
                    min={0.01}
                    onCommit={(v) => edit.commit(active, { ...live, qi: v / (active === "gas" ? kg : ko) })}
                  />
                  <NumBox
                    label="Di, %/yr"
                    title="Initial decline, nominal per year"
                    value={live.di * 100}
                    digits={1}
                    step={1}
                    min={0.1}
                    onCommit={(v) => edit.commit(active, { ...live, di: v / 100 })}
                  />
                  <NumBox
                    label="b"
                    value={live.b}
                    digits={2}
                    step={0.05}
                    min={0}
                    max={2}
                    onCommit={(v) => edit.commit(active, { ...live, b: v, form: undefined })}
                  />
                  <span className="muted small">
                    Drag the left handle to move the start rate. Drag the end of the curve up or down to change the decline, or sideways to carry it further out. Click a curve to switch.
                  </span>
                </>
              ) : (
                <span className="muted small">Or click the oil or gas forecast line.</span>
              )}
            </>
          )}
        </div>
      )}
      <div className="chart-head">
        <ul className="legend">
          {shown.map((c) => (
            <li key={c.key}>
              <CurveSwatch style={setup.curves[c.key]} />
              {c.label}
            </li>
          ))}
          <li className="muted">
            Oil and water {rateUnit("oil", disp)}, gas {rateUnit("gas", disp)}
          </li>
        </ul>
      </div>
      <div className="plot" onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${setup.name}: production rates, ${SCALE_LABEL[setup.scale]}`} onPointerMove={onMove}>
          {yTicks.map((d) => (
            <g key={`y${d}`}>
              <line x1={pad.l} x2={W - pad.r} y1={y(d)} y2={y(d)} className="gridline" />
              <text x={pad.l - 8} y={y(d) + 4} textAnchor="end" className="tick">
                {tick(d)}
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <g key={`x${t.v}`}>
              <line x1={x(t.v)} x2={x(t.v)} y1={pad.t} y2={H - pad.b} className="gridline" />
              <text x={x(t.v)} y={H - pad.b + (compact ? 19 : 14)} textAnchor="middle" className="tick">
                {t.label}
              </text>
            </g>
          ))}
          <text x={pad.l + iw / 2} y={H - 4} textAnchor="middle" className="tick">
            {xTitle}
          </text>
          <defs>
            <clipPath id={clip}>
              <rect x={pad.l} y={pad.t - 4} width={iw + 8} height={ih + 8} />
            </clipPath>
          </defs>
          {/* Flow-regime guides on a log-log rate vs months plot: slopes of -1/4, -1/2 and -1 through the last month of history. */}
          {guides.map((g) => (
            <g key={g.label} clipPath={`url(#${clip})`} className="regime">
              <line x1={x(g.x1)} y1={y(g.y1)} x2={x(g.x2)} y2={y(g.y2)} className="regime-line" stroke="#8a8f98" strokeWidth={1} strokeDasharray="4 4" />
              <text x={x(g.x2) - 4} y={y(g.y2) - 4} textAnchor="end" className="tick regime-label">
                {g.label}
              </text>
            </g>
          ))}
          {[...shown].reverse().map((c) => {
            const st = setup.curves[c.key];
            const pts = series(c.key, c.stream);
            return (
              <g key={c.key} clipPath={`url(#${clip})`}>
                {st.mark !== "points" && pts.length > 1 && (
                  <path
                    d={pts.map((p, i) => `${i ? "L" : "M"}${p.px.toFixed(1)},${p.py.toFixed(1)}`).join("")}
                    className="fline"
                    stroke={st.color}
                    strokeWidth={st.width}
                    strokeDasharray={DASH_ARRAY[st.dash]}
                  />
                )}
                {st.mark !== "line" &&
                  pts.map((p, i) => <circle key={i} cx={p.px} cy={p.py} r={1 + st.width} fill={st.color} className="dot" />)}
              </g>
            );
          })}
          {hr && !drag && <line x1={x(hr.at)} x2={x(hr.at)} y1={pad.t} y2={H - pad.b} className="cross" />}
          {canEdit &&
            (["water", "gas", "oil"] as const).filter(editable).map((k) => {
              const pts = series(`${k}Fc` as CurveKey, k);
              if (pts.length < 2) return null;
              const d = pts.map((p, i) => `${i ? "L" : "M"}${p.px.toFixed(1)},${p.py.toFixed(1)}`).join("");
              return (
                <g key={`hit-${k}`}>
                  {active === k && <path d={d} className="legsel" />}
                  <path d={d} className="hitline" onClick={() => setSel(k)}>
                    <title>{`Adjust the ${k} forecast by hand`}</title>
                  </path>
                </g>
              );
            })}
          {ghost && ghostBase && (
            <path
              clipPath={`url(#${clip})`}
              className="dragline"
              stroke={setup.curves[`${ghost.stream}Fc` as CurveKey].color}
              d={ghostPoints
                .filter(({ v }) => v > 0)
                .map(({ j, v }, i) => `${i ? "L" : "M"}${x(at0 + j).toFixed(1)},${y(v).toFixed(1)}`)
                .join("")}
            />
          )}
          {active &&
            base &&
            lastPos >= 0 &&
            (
              [
                ["start", 0, shownAt(0)],
                ["end", drag?.end?.j ?? lastPos, drag?.end?.v ?? shownAt(lastPos)],
              ] as const
            )
              .filter(([w, j]) => w === "start" || j > 0)
              .map(([w, j, v]) => (
                <circle
                  key={w}
                  cx={x(at0 + j)}
                  cy={y(v)}
                  r={7}
                  className={`handle${w === "end" ? " end" : ""}${drag?.which === w ? " held" : ""}`}
                  stroke={setup.curves[`${active}Fc` as CurveKey].color}
                  onPointerDown={grab(w)}
                  onPointerMove={pull}
                  onPointerUp={drop}
                  onPointerCancel={() => {
                    setDrag(null);
                    edit?.onPreview?.(null);
                  }}
                >
                  <title>
                    {w === "start"
                      ? "Drag up or down to set the starting rate (qi)"
                      : "The end of the curve: drag up or down to change the decline, or sideways to carry it further out"}
                  </title>
                </circle>
              ))}
          {drag?.end && active && (
            <text x={Math.min(x(at0 + drag.end.j) + 10, W - pad.r - 4)} y={Math.max(y(drag.end.v) - 10, pad.t + 10)} className="tick handletip" textAnchor={x(at0 + drag.end.j) > W - 120 ? "end" : "start"}>
              {`${addMonths(fcRows[0]?.month ?? "", drag.end.j)} · ${int(drag.end.v)}`}
            </text>
          )}
        </svg>
        {hr && !drag && (
          <div className="tip" style={{ left: `${(x(hr.at) / W) * 100}%` }} role="status">
            <strong>{hr.month}</strong>
            {(["oil", "gas", "water"] as const).map((s) => {
              const p = hr.hist ?? hr.fc;
              const v = p?.[s] ?? 0;
              if (!v) return null;
              return (
                <div key={s}>
                  <i style={{ background: setup.curves[`${s}${hr.hist ? "Hist" : "Fc"}` as CurveKey].color }} /> <b>{int(v)}</b>{" "}
                  {rateUnit(s === "gas" ? "gas" : "oil", disp)} {s}
                </div>
              );
            })}
            <div className="muted">
              {hr.hist ? "history" : "forecast"}
              {setup.x === "cumOil" || setup.x === "cumGas" ? `, cumulative ${tick(hr.at)}` : ""}
            </div>
          </div>
        )}
      </div>
    </figure>
  );
}

/** A number box that only sends a value once it is a whole number, so typing "1." does not jump the curve. */
function NumBox({
  label,
  title,
  value,
  digits,
  step,
  min,
  max,
  onCommit,
}: {
  label: string;
  title?: string;
  value: number;
  digits: number;
  step: number;
  min: number;
  max?: number;
  onCommit: (v: number) => void;
}) {
  const shown = value.toFixed(digits);
  const [text, setText] = useState(shown);
  const [was, setWas] = useState(shown);
  if (shown !== was) {
    setWas(shown);
    setText(shown);
  }
  const send = (t: string) => {
    const v = Number(t);
    if (t.trim() === "" || !Number.isFinite(v) || v < min || (max != null && v > max)) return;
    if (v.toFixed(digits) !== shown) onCommit(v);
  };
  return (
    <label className="field inline num" title={title}>
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        value={text}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          setText(e.target.value);
          if ((e.nativeEvent as InputEvent).inputType == null) send(e.target.value);
        }}
        onBlur={(e) => send(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") send(e.currentTarget.value);
        }}
      />
    </label>
  );
}

function CurveSwatch({ style }: { style: CurveStyle }) {
  return (
    <svg width="22" height="10" aria-hidden="true" className="swatch">
      {style.mark !== "points" && (
        <line x1="1" x2="21" y1="5" y2="5" stroke={style.color} strokeWidth={style.width} strokeDasharray={DASH_ARRAY[style.dash]} />
      )}
      {style.mark !== "line" && <circle cx="11" cy="5" r={1 + style.width} fill={style.color} />}
    </svg>
  );
}

/** Pick a graph template, change its scale, bottom axis and curve styles, and save it under a name. */
function GraphToolbar({ setup }: { setup: GraphSetup }) {
  const list = useSyncExternalStore(subscribeGraphs, templates);
  const gid = useId();
  const [styling, setStyling] = useState(false);
  const [name, setName] = useState("");
  const set = (patch: Partial<GraphSetup>) => applySetup({ ...setup, ...patch, id: "custom", name: "Custom", builtIn: undefined });
  const setCurve = (k: CurveKey, patch: Partial<CurveStyle>) => set({ curves: { ...setup.curves, [k]: { ...setup.curves[k], ...patch } } });
  const known = list.some((t) => t.id === setup.id);
  return (
    <div className="graphbar">
      <div className="row">
        <label className="field inline">
          <span>Graph template</span>
          <select
            value={known ? setup.id : ""}
            onChange={(e) => {
              const t = list.find((x) => x.id === e.target.value);
              if (t) applySetup(t);
            }}
          >
            {!known && <option value="">Custom (not saved)</option>}
            {list.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.builtIn ? "" : " (yours)"}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="seg" aria-label="Scale">
          {(Object.keys(SCALE_LABEL) as Scale[]).map((s) => (
            <label key={s} className={setup.scale === s ? "on" : ""}>
              <input type="radio" name={`scale-${gid}`} checked={setup.scale === s} onChange={() => set({ scale: s })} />
              {SCALE_LABEL[s]}
            </label>
          ))}
        </fieldset>
        <label className="field inline">
          <span>Along the bottom</span>
          <select value={setup.x} onChange={(e) => set({ x: e.target.value as XAxis })}>
            {(Object.keys(X_LABEL) as XAxis[]).map((k) => (
              <option key={k} value={k}>
                {X_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <button type="button" aria-expanded={styling} onClick={() => setStyling((v) => !v)}>
          Curve styles
        </button>
      </div>
      {styling && (
        <div className="curvestyles">
          <table className="grid">
            <thead>
              <tr>
                <th>Curve</th>
                <th>Show</th>
                <th>Colour</th>
                <th>Draw as</th>
                <th>Line</th>
                <th>Width</th>
              </tr>
            </thead>
            <tbody>
              {CURVES.map((c) => {
                const st = setup.curves[c.key];
                return (
                  <tr key={c.key}>
                    <td>
                      <CurveSwatch style={st} /> {c.label}
                    </td>
                    <td>
                      <input type="checkbox" aria-label={`Show ${c.label}`} checked={st.show} onChange={(e) => setCurve(c.key, { show: e.target.checked })} />
                    </td>
                    <td>
                      <input type="color" aria-label={`${c.label} colour`} value={st.color} onChange={(e) => setCurve(c.key, { color: e.target.value })} />
                    </td>
                    <td>
                      <select aria-label={`${c.label} drawn as`} value={st.mark} onChange={(e) => setCurve(c.key, { mark: e.target.value as Mark })}>
                        <option value="points">Points</option>
                        <option value="line">Line</option>
                        <option value="both">Line and points</option>
                      </select>
                    </td>
                    <td>
                      <select aria-label={`${c.label} line`} value={st.dash} onChange={(e) => setCurve(c.key, { dash: e.target.value as Dash })}>
                        <option value="solid">Solid</option>
                        <option value="dash">Dashed</option>
                        <option value="dot">Dotted</option>
                      </select>
                    </td>
                    <td>
                      <select aria-label={`${c.label} width`} value={st.width} onChange={(e) => setCurve(c.key, { width: Number(e.target.value) })}>
                        {[1, 1.5, 2, 3, 4].map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="row">
            <label className="field inline">
              <span>Save this setup as</span>
              <input value={name} placeholder={setup.builtIn ? "My semi-log" : setup.name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button
              type="button"
              className="primary"
              onClick={() => {
                saveTemplate(name || (setup.builtIn ? "My graph" : setup.name));
                setName("");
              }}
            >
              Save template
            </button>
            {!setup.builtIn && known && (
              <button type="button" className="danger" onClick={() => deleteTemplate(setup.id)}>
                Delete "{setup.name}"
              </button>
            )}
            <button type="button" className="link" onClick={() => set({ curves: DEFAULT_CURVES })}>
              Reset curve styles
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
