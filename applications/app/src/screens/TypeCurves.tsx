import { useMemo, useState } from "react";
import type { DerivedTypeCurve } from "../engine/analysis.ts";
import { type ArpsParams, rateAt } from "../engine/engine.ts";
import { getDisplay, int, oil, gas, rateUnit, volumeScale } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import {
  analogCandidates,
  applyTypeCurve,
  curveVolume,
  deriveFrom,
  type Percentile,
  saveTypeCurve,
  typeCurveTargets,
} from "../operators.ts";
import type { Book } from "../workbench.ts";

const PCTS: [Percentile, string][] = [
  ["p90", "P90 (low)"],
  ["p50", "P50 (middle)"],
  ["p10", "P10 (high)"],
];

export function TypeCurvesScreen({ book, setBook }: { book: Book; setBook: (f: (b: Book) => Book) => void }) {
  const analogs = useMemo(() => analogCandidates(book), [book]);
  const targets = useMemo(() => typeCurveTargets(book), [book]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(analogs.map((c) => c.id)));
  const [align, setAlign] = useState<"peak" | "first">("peak");
  const [name, setName] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const ids = analogs.filter((c) => picked.has(c.id)).map((c) => c.id);
  const derived = useMemo((): { d: DerivedTypeCurve | null; err: string | null } => {
    if (ids.length < 3) return { d: null, err: `Pick at least 3 producing wells (${ids.length} picked).` };
    try {
      return { d: deriveFrom(book, ids, align), err: null };
    } catch (e) {
      return { d: null, err: e instanceof Error ? e.message : String(e) };
    }
  }, [book, picked, align, analogs]);

  const saved = book.typeCurves ?? [];
  const [tcId, setTcId] = useState<string>("");
  const [which, setWhich] = useState<Percentile>("p50");
  const [apply, setApply] = useState<Set<string>>(() => new Set(targets.map((c) => c.id)));
  const current = saved.find((t) => t.id === tcId) ?? saved[saved.length - 1];

  const toggle = (set: Set<string>, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">New wells: type curves</p>
          <h1>Forecast new wells from the wells you already have</h1>
        </div>
        <p className="muted">
          Pick producing <Term k="Analog">analogs</Term>, check the curve, save it, then apply it to wells not yet drilled.
        </p>
      </section>

      {analogs.length < 3 ? (
        <p className="panel muted">A type curve needs at least three wells with three or more months of production.</p>
      ) : (
        <div className="two">
          <section className="panel">
            <h2>1. Analog wells</h2>
            <div className="row">
              <button type="button" className="link" onClick={() => setPicked(new Set(analogs.map((c) => c.id)))}>
                All
              </button>
              <button type="button" className="link" onClick={() => setPicked(new Set())}>
                None
              </button>
              <label className="field inline">
                <span>Line wells up at</span>
                <select value={align} onChange={(e) => setAlign(e.target.value as "peak" | "first")}>
                  <option value="peak">their peak month</option>
                  <option value="first">their first month</option>
                </select>
              </label>
            </div>
            <ul className="picks">
              {analogs.map((c) => (
                <li key={c.id}>
                  <label className="check">
                    <input type="checkbox" checked={picked.has(c.id)} onChange={() => setPicked((p) => toggle(p, c.id))} />
                    {c.name}
                    <span className="muted small">
                      {" "}
                      · {[c.lease, c.county].filter(Boolean).join(", ")} · {c.history.length} months
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel">
            <h2>2. The curve</h2>
            {derived.err || !derived.d ? (
              <p className="warn">{derived.err}</p>
            ) : (
              <>
                <Answer>
                  From {derived.d.wells} wells, the typical (<Term k="P50" />) new well makes{" "}
                  <b>{oil(curveVolume(derived.d.p50.oil))}</b> of oil and <b>{gas(curveVolume(derived.d.p50.gas))}</b> of
                  gas in 30 years (<Term k="EUR" />
                  ). Low case <b>{oil(curveVolume(derived.d.p90.oil))}</b>, high case{" "}
                  <b>{oil(curveVolume(derived.d.p10.oil))}</b>.
                </Answer>
                <CurveChart d={derived.d} />
                <div className="row">
                  <label className="field inline grow">
                    <span>Name</span>
                    <input
                      value={name}
                      placeholder="e.g. Midland Wolfcamp A, 10,000 ft"
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const d = derived.d;
                      if (!d) return;
                      setBook((b) => saveTypeCurve(b, name, d, new Date().toISOString().slice(0, 10)));
                      setTcId("");
                      setName("");
                      setDone("Saved. Apply it below.");
                    }}
                  >
                    Save type curve
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      <section className="panel">
        <h2>3. Apply to wells not yet drilled</h2>
        {!saved.length ? (
          <p className="muted">Save a type curve first.</p>
        ) : !targets.length ? (
          <p className="muted">Every case in this book has production; there are no undeveloped wells to apply it to.</p>
        ) : (
          <>
            <div className="row">
              <label className="field inline">
                <span>Type curve</span>
                <select value={current?.id ?? ""} onChange={(e) => setTcId(e.target.value)}>
                  {saved.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.wells.length} wells · {t.created}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="seg" aria-label="Which case">
                {PCTS.map(([k, label]) => (
                  <label key={k} className={which === k ? "on" : ""}>
                    <input type="radio" name="pct" checked={which === k} onChange={() => setWhich(k)} />
                    {label}
                  </label>
                ))}
              </fieldset>
            </div>
            <table className="grid">
              <thead>
                <tr>
                  <th className="pick" />
                  <th>Case</th>
                  <th>Category</th>
                  <th>Forecast now from</th>
                </tr>
              </thead>
              <tbody>
                {targets.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Apply to ${c.name}`}
                        checked={apply.has(c.id)}
                        onChange={() => setApply((a) => toggle(a, c.id))}
                      />
                    </td>
                    <td>{c.name}</td>
                    <td>{c.category}</td>
                    <td className="muted">{c.typeCurveName ?? (c.typeCurve ? "Its own type curve" : "Nothing yet")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={!current || !apply.size}
                onClick={() => {
                  if (!current) return;
                  const n = targets.filter((c) => apply.has(c.id)).length;
                  setBook((b) => applyTypeCurve(b, current.id, which, [...apply]));
                  setDone(
                    `${n} case${n === 1 ? "" : "s"} now forecast from ${current.name}, ${which.toUpperCase()}. The dashboard, scenarios and risk use it from now on.`,
                  );
                }}
              >
                Apply to {apply.size} case{apply.size === 1 ? "" : "s"}
              </button>
            </div>
          </>
        )}
        {done && (
          <p className="notes" role="status">
            {done}
          </p>
        )}
      </section>
    </>
  );
}

/** Daily oil rate over the first ten years: the band's P50 by month (dots), and the fitted P90, P50, P10. */
function CurveChart({ d }: { d: DerivedTypeCurve }) {
  const disp = getDisplay();
  const k = volumeScale("oil", disp);
  const [hover, setHover] = useState<number | null>(null);
  const months = 120;
  const W = 520;
  const H = 220;
  const pad = { l: 48, r: 10, t: 10, b: 26 };
  const curve = (p: ArpsParams) => Array.from({ length: months }, (_, t) => rateAt(p, t + 0.5) * k);
  const lines: [string, number[], string][] = [
    ["P10", curve(d.p10.oil), "6 4"],
    ["P50", curve(d.p50.oil), ""],
    ["P90", curve(d.p90.oil), "2 4"],
  ];
  const vals = [...lines.flatMap((l) => l[1]), ...d.bands.map((b) => b.oil.p50 * k)].filter((v) => v > 0);
  const lo = 10 ** Math.floor(Math.log10(Math.max(1e-3, Math.min(...vals))));
  const hi = 10 ** Math.ceil(Math.log10(Math.max(...vals)));
  const x = (t: number) => pad.l + (t / (months - 1)) * (W - pad.l - pad.r);
  const y = (v: number) =>
    pad.t + (H - pad.t - pad.b) * (1 - (Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
  const decades: number[] = [];
  for (let v = lo; v <= hi; v *= 10) decades.push(v);
  const band = hover == null ? null : d.bands.find((b) => b.t === hover);
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li>
            <i style={{ background: "var(--s1)" }} />
            Oil, {rateUnit("oil", disp)}: P10 dashed, P50 solid, P90 dotted
          </li>
          <li>
            <i style={{ background: "var(--fog)", borderRadius: "50%" }} />
            Wells' middle rate each month
          </li>
        </ul>
      </div>
      <div className="plot" onPointerLeave={() => setHover(null)}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Type curve oil rate by month"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - r.left) / r.width) * W;
            setHover(Math.max(0, Math.min(months - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (months - 1)))));
          }}
        >
          {decades.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="gridline" />
              <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
                {int(v)}
              </text>
            </g>
          ))}
          {[0, 24, 48, 72, 96].map((t) => (
            <text key={t} x={x(t)} y={H - 8} textAnchor="middle" className="tick">
              {t === 0 ? "Month 0" : `Yr ${t / 12}`}
            </text>
          ))}
          {d.bands.map((b) => (
            <circle key={b.t} cx={x(b.t)} cy={y(b.oil.p50 * k)} r={2.5} fill="var(--fog)" />
          ))}
          {lines.map(([label, v, dash]) => (
            <path
              key={label}
              className="fline"
              stroke="var(--s1)"
              strokeDasharray={dash || undefined}
              d={v.map((r, t) => `${t ? "L" : "M"}${x(t).toFixed(1)},${y(r).toFixed(1)}`).join("")}
            />
          ))}
          {hover != null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} className="cross" />}
        </svg>
        {hover != null && (
          <div className="tip" style={{ left: `${(x(hover) / W) * 100}%` }} role="status">
            <strong>Month {hover + 1}</strong>
            {lines.map(([label, v]) => (
              <div key={label}>
                {label} <b>{int(v[hover] ?? 0)}</b> {rateUnit("oil", disp)}
              </div>
            ))}
            {band && (
              <div className="muted">
                {band.n} wells, middle {int(band.oil.p50 * k)}
              </div>
            )}
          </div>
        )}
      </div>
    </figure>
  );
}
