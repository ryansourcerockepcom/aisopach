import { useMemo, useState } from "react";
import type { DerivedTypeCurve } from "../engine/analysis.ts";
import { type ArpsParams, rateAt } from "../engine/engine.ts";
import { getDisplay, int, oil, gas, rateUnit, volumeScale, boe, tick } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import { analogCandidates, curveVolume, GROUP_FIELDS, type GroupField, type Percentile, typeCurveTargets } from "../operators.ts";
import {
  addTypeCurve,
  type AnalogFilter,
  applyCurve,
  copyTypeCurve,
  deleteTypeCurve,
  deriveNormalized,
  filterAnalogs,
  firstProdYear,
  manualTypeCurve,
  NO_FILTER,
  type Probit,
  probit,
  saveDerived,
  updateTypeCurve,
  usesOf,
} from "../typecurves.ts";
import { tipCorner } from "../charts.tsx";
import { attrOf } from "../operators.ts";
import { trumpet } from "../graphtools.ts";
import type { Book, CaseRun, SavedTypeCurve } from "../workbench.ts";

const PCTS: [Percentile, string][] = [
  ["p90", "P90 (low)"],
  ["p50", "P50 (middle)"],
  ["p10", "P10 (high)"],
];
const today = () => new Date().toISOString().slice(0, 10);
const r2 = (v: number) => Math.round(v * 100) / 100;

type Props = { book: Book; setBook: (f: (b: Book) => Book) => void; runs: Map<string, CaseRun> };

export function TypeCurvesScreen({ book, setBook, runs }: Props) {
  const all = useMemo(() => analogCandidates(book), [book]);
  const [filter, setFilter] = useState<AnalogFilter>(NO_FILTER);
  const analogs = useMemo(() => filterAnalogs(all, filter), [all, filter]);
  const targets = useMemo(() => typeCurveTargets(book), [book]);
  const [unpicked, setUnpicked] = useState<Set<string>>(() => new Set());
  const [align, setAlign] = useState<"peak" | "first">("peak");
  const [lateral, setLateral] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const ids = analogs.filter((c) => !unpicked.has(c.id)).map((c) => c.id);
  const withLateral = analogs.filter((c) => !unpicked.has(c.id) && c.lateralFt).length;
  const derived = useMemo((): { d: DerivedTypeCurve | null; err: string | null } => {
    if (ids.length < 3) return { d: null, err: `Pick at least 3 producing wells (${ids.length} picked).` };
    try {
      return { d: deriveNormalized(book, ids, align, lateral), err: null };
    } catch (e) {
      return { d: null, err: e instanceof Error ? e.message : String(e) };
    }
  }, [book, ids.join(","), align, lateral]);
  const spread = useMemo(() => probit(book, runs, ids), [book, runs, ids.join(",")]);

  const saved = book.typeCurves ?? [];
  const [tcId, setTcId] = useState<string>("");
  const [which, setWhich] = useState<Percentile>("p50");
  const [risk, setRisk] = useState(100);
  const [byLateral, setByLateral] = useState(false);
  const [apply, setApply] = useState<Set<string>>(() => new Set(targets.map((c) => c.id)));
  const current = saved.find((t) => t.id === tcId) ?? saved[saved.length - 1];

  const toggle = (set: Set<string>, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  };
  const values = filter.field ? [...new Set(all.map((c) => attrOf(c, filter.field as GroupField)))].sort() : [];
  const years = all.map(firstProdYear).filter((y): y is number => y != null);

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">New wells: type curves</p>
          <h1>Forecast new wells from the wells you already have</h1>
        </div>
        <p className="muted">
          Pick producing <Term k="Analog">analogs</Term>, check the curve and its spread, save it (or type one in), then apply it
          to wells not yet drilled.
        </p>
      </section>

      {all.length < 3 ? (
        <p className="panel muted">A type curve from analogs needs at least three wells with three or more months of production. You can still build one by hand below.</p>
      ) : (
        <div className="two">
          <section className="panel">
            <h2>1. Analog wells</h2>
            <div className="row">
              <label className="field inline">
                <span>Only wells where</span>
                <select value={filter.field} onChange={(e) => setFilter({ ...filter, field: e.target.value as GroupField | "", value: "" })}>
                  <option value="">(any)</option>
                  {GROUP_FIELDS.filter(([f]) => f !== "class").map(([f, label]) => (
                    <option key={f} value={f}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {filter.field && (
                <label className="field inline">
                  <span>is</span>
                  <select value={filter.value} onChange={(e) => setFilter({ ...filter, value: e.target.value })}>
                    <option value="">(any)</option>
                    {values.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="field inline">
                <span>First production from</span>
                <input
                  type="number"
                  placeholder={years.length ? String(Math.min(...years)) : ""}
                  value={filter.fromYear ?? ""}
                  onChange={(e) => setFilter({ ...filter, fromYear: e.target.value ? Number(e.target.value) : null })}
                />
              </label>
              <label className="field inline">
                <span>to</span>
                <input
                  type="number"
                  placeholder={years.length ? String(Math.max(...years)) : ""}
                  value={filter.toYear ?? ""}
                  onChange={(e) => setFilter({ ...filter, toYear: e.target.value ? Number(e.target.value) : null })}
                />
              </label>
            </div>
            <div className="row">
              <button type="button" className="link" onClick={() => setUnpicked(new Set())}>
                All
              </button>
              <button type="button" className="link" onClick={() => setUnpicked(new Set(all.map((c) => c.id)))}>
                None
              </button>
              <label className="field inline">
                <span>Line wells up at</span>
                <select value={align} onChange={(e) => setAlign(e.target.value as "peak" | "first")}>
                  <option value="peak">their peak month</option>
                  <option value="first">their first month</option>
                </select>
              </label>
              <label className="field inline">
                <span>Normalise to a lateral of (ft)</span>
                <input
                  type="number"
                  placeholder="no normalising"
                  value={lateral ?? ""}
                  onChange={(e) => setLateral(e.target.value ? Number(e.target.value) : null)}
                />
              </label>
            </div>
            {lateral ? (
              <p className="muted small">
                {withLateral} of {ids.length} picked wells have a lateral length; their rates are scaled to {int(lateral)} ft. Wells
                without one are used as they are (set it under Wells, Well facts).
              </p>
            ) : null}
            <ul className="picks">
              {analogs.map((c) => (
                <li key={c.id}>
                  <label className="check">
                    <input type="checkbox" checked={!unpicked.has(c.id)} onChange={() => setUnpicked((p) => toggle(p, c.id))} />
                    {c.name}
                    <span className="muted small">
                      {" "}
                      · {[c.formation, c.lease, c.county, c.lateralFt ? `${int(c.lateralFt)} ft` : null, firstProdYear(c)].filter(Boolean).join(", ")} ·{" "}
                      {c.history.length} months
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
                  From {derived.d.wells} wells{lateral ? `, normalised to ${int(lateral)} ft` : ""}, the typical (<Term k="P50" />) new
                  well makes <b>{oil(curveVolume(derived.d.p50.oil))}</b> of oil and <b>{gas(curveVolume(derived.d.p50.gas))}</b> of gas
                  in 30 years (<Term k="EUR" />
                  ). Low case <b>{oil(curveVolume(derived.d.p90.oil))}</b>, high case <b>{oil(curveVolume(derived.d.p10.oil))}</b>.
                </Answer>
                <CurveChart d={derived.d} />
                <div className="row">
                  <label className="field inline grow">
                    <span>Name</span>
                    <input value={name} placeholder="e.g. Midland Wolfcamp A, 10,000 ft" onChange={(e) => setName(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const d = derived.d;
                      if (!d) return;
                      setBook((b) => saveDerived(b, name, d, today()));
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

      {spread && <ProbitPanel p={spread} />}

      <SavedCurves book={book} setBook={setBook} />

      <ManualCurve setBook={setBook} onSaved={(m) => setDone(m)} />

      <section className="panel">
        <h2>Apply to wells not yet drilled</h2>
        {!saved.length ? (
          <p className="muted">Save a type curve first.</p>
        ) : !targets.length ? (
          <p className="muted">Every case in this book has production; there are no undeveloped wells to apply it to. Add one under Wells.</p>
        ) : (
          <>
            <div className="row">
              <label className="field inline">
                <span>Type curve</span>
                <select value={current?.id ?? ""} onChange={(e) => setTcId(e.target.value)}>
                  {saved.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.source === "manual" ? "by hand" : `${t.wells.length} wells`} · {t.created}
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
              <label className="field inline">
                <span>Risk factor, % of the curve's volumes</span>
                <input type="number" value={risk} onChange={(e) => setRisk(Number(e.target.value) || 0)} />
              </label>
              <label className="check" title={current?.lateralFt ? undefined : "The curve has no lateral length to scale from"}>
                <input type="checkbox" checked={byLateral} disabled={!current?.lateralFt} onChange={(e) => setByLateral(e.target.checked)} />
                Scale to each well's lateral{current?.lateralFt ? ` (curve is ${int(current.lateralFt)} ft)` : ""}
              </label>
            </div>
            <table className="grid">
              <thead>
                <tr>
                  <th className="pick" />
                  <th>Case</th>
                  <th>Category</th>
                  <th>Lateral</th>
                  <th>Forecast now from</th>
                </tr>
              </thead>
              <tbody>
                {targets.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <input type="checkbox" aria-label={`Apply to ${c.name}`} checked={apply.has(c.id)} onChange={() => setApply((a) => toggle(a, c.id))} />
                    </td>
                    <td>{c.name}</td>
                    <td>{c.category}</td>
                    <td>{c.lateralFt ? `${int(c.lateralFt)} ft` : "not set"}</td>
                    <td className="muted">
                      {c.typeCurveName ?? (c.typeCurve ? "Its own type curve" : "Nothing yet")}
                      {c.typeCurveFactor != null && c.typeCurveFactor !== 1 ? ` × ${r2(c.typeCurveFactor * 100)}%` : ""}
                    </td>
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
                  setBook((b) => applyCurve(b, current.id, which, [...apply], { risk: risk / 100, byLateral }));
                  setDone(
                    `${n} case${n === 1 ? "" : "s"} now forecast from ${current.name}, ${which.toUpperCase()}${risk !== 100 ? ` at ${risk}%` : ""}${byLateral ? ", scaled to lateral" : ""}. The dashboard, scenarios and risk use it from now on.`,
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

/** Analogs' EURs on lognormal probability axes: a straight line means the spread is lognormal, as it usually is. */
function ProbitPanel({ p }: { p: Probit }) {
  const W = 760;
  const H = 260;
  const pad = { l: 64, r: 16, t: 12, b: 34 };
  const zs = [-2.326, -1.645, -1.2816, -0.674, 0, 0.674, 1.2816, 1.645, 2.326];
  const zLabel = ["P99", "P95", "P90", "P75", "P50", "P25", "P10", "P5", "P1"];
  const xz = (z: number) => pad.l + ((z + 2.6) / 5.2) * (W - pad.l - pad.r);
  const k = volumeScale("boe", getDisplay());
  const vals = [...p.points.map((x) => x.eur), p.p90, p.p10];
  const lo = 10 ** Math.floor(Math.log10(Math.min(...vals) * k));
  const hi = 10 ** Math.ceil(Math.log10(Math.max(...vals) * k));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (Math.log10(Math.max(v * k, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
  const decades: number[] = [];
  for (let v = lo; v <= hi; v *= 10) decades.push(v);
  const line = (z: number) => Math.exp(p.mu + z * p.sigma);
  return (
    <section className="panel">
      <h2>Spread of outcomes (probit plot)</h2>
      <Answer>
        Analog EURs run from <b>{boe(p.p90)}</b> (P90) through <b>{boe(p.p50)}</b> (P50) to <b>{boe(p.p10)}</b> (P10). The P10/P90 ratio is{" "}
        <b>{r2(p.ratio)}</b>
        {p.ratio > 4 ? ": a wide spread; consider splitting the analogs by area or vintage." : p.ratio < 2 ? ": a tight spread." : ", typical for a resource play."}
      </Answer>
      <figure className="chart">
        <div className="chart-head">
          <ul className="legend">
            <li className="unit">Gross EUR, {getDisplay().units === "metric" ? "m³OE" : "BOE"}, log scale</li>
            <li>
              <i style={{ background: "var(--s1)", borderRadius: "50%" }} />
              Each analog
            </li>
            <li>
              <i style={{ background: "var(--s2)" }} />
              Lognormal fit
            </li>
          </ul>
        </div>
        <div className="plot">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Probit plot of analog EURs">
            {decades.map((v) => (
              <g key={v}>
                <line x1={pad.l} x2={W - pad.r} y1={y(v / k)} y2={y(v / k)} className="gridline" />
                <text x={pad.l - 8} y={y(v / k) + 4} textAnchor="end" className="tick">
                  {tick(v)}
                </text>
              </g>
            ))}
            {zs.map((z, i) => (
              <g key={z}>
                <line x1={xz(z)} x2={xz(z)} y1={pad.t} y2={H - pad.b} className="gridline" />
                <text x={xz(z)} y={H - 10} textAnchor="middle" className="tick">
                  {zLabel[i]}
                </text>
              </g>
            ))}
            <path className="fline" stroke="var(--s2)" d={`M${xz(-2.6)},${y(line(-2.6))}L${xz(2.6)},${y(line(2.6))}`} />
            {p.points.map((pt) => (
              <circle key={pt.id} cx={xz(pt.z)} cy={y(pt.eur)} r={4} fill="var(--s1)">
                <title>
                  {pt.name}: {boe(pt.eur)}
                </title>
              </circle>
            ))}
          </svg>
        </div>
      </figure>
      <p className="muted small">
        Larger EURs to the right. {p.points.length} wells, Hazen plotting positions, SPEE Monograph 5 convention (P10 is the high case).
        Mean {boe(p.mean)}; Swanson's mean {boe(p.swanson)}.
      </p>
      <TrumpetPlot eurs={p.points.map((x) => x.eur)} />
    </section>
  );
}

/** The trumpet plot: P90, P50 and P10 of the average EUR of a program of n wells, drawn from these analogs. */
function TrumpetPlot({ eurs }: { eurs: number[] }) {
  const t = useMemo(() => trumpet(eurs, 100), [eurs]);
  if (t.length < 2) return null;
  const W = 760;
  const H = 240;
  const pad = { l: 64, r: 16, t: 12, b: 36 };
  const k = volumeScale("boe", getDisplay());
  const lo = Math.min(...t.map((r) => r.p90)) * 0.9;
  const hi = Math.max(...t.map((r) => r.p10)) * 1.05;
  const nMax = t.at(-1)!.n;
  const x = (n: number) => pad.l + ((Math.log10(n) - 0) / Math.log10(nMax)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo || 1));
  const path = (key: "p90" | "p50" | "p10") => t.map((r, i) => `${i ? "L" : "M"}${x(r.n).toFixed(1)},${y(r[key]).toFixed(1)}`).join("");
  const at = (n: number) => t.find((r) => r.n === n) ?? t.at(-1)!;
  const ten = at(10);
  return (
    <figure className="chart">
      <h3>Trumpet plot: average EUR by number of wells</h3>
      <p className="muted small">
        One well could come in anywhere from {boe(t[0]!.p90)} to {boe(t[0]!.p10)}; the average of {ten.n} wells runs {boe(ten.p90)} to {boe(ten.p10)}. Drawn
        from the analogs (1,500 draws per point).
      </p>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Trumpet plot of average EUR against number of wells">
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const v = lo + f * (hi - lo);
            return (
              <g key={f}>
                <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="gridline" />
                <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="tick">
                  {tick(v * k)}
                </text>
              </g>
            );
          })}
          {t.map((r) => (
            <text key={r.n} x={x(r.n)} y={H - pad.b + 14} textAnchor="middle" className="tick">
              {r.n}
            </text>
          ))}
          <text x={pad.l + (W - pad.l - pad.r) / 2} y={H - 4} textAnchor="middle" className="tick">
            Number of wells (log scale)
          </text>
          <path className="fline" stroke="var(--s2)" strokeDasharray="6 4" d={path("p10")} />
          <path className="fline" stroke="var(--s1)" strokeWidth={2} d={path("p50")} />
          <path className="fline" stroke="var(--s2)" strokeDasharray="2 3" d={path("p90")} />
        </svg>
      </div>
      <p className="muted small">Average EUR per well: P10 dashed, P50 solid, P90 dotted.</p>
    </figure>
  );
}

const STREAMS: ["oil" | "gas", string][] = [
  ["oil", "Oil"],
  ["gas", "Gas"],
];

/** Every saved curve: compare, rename, edit the numbers, copy or delete. */
function SavedCurves({ book, setBook }: { book: Book; setBook: Props["setBook"] }) {
  const saved = book.typeCurves ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  if (!saved.length) return null;
  const disp = getDisplay();
  const ko = volumeScale("oil", disp);
  const kg = volumeScale("gas", disp);
  return (
    <section className="panel">
      <h2>Saved type curves</h2>
      <CompareChart curves={saved} />
      <table className="grid">
        <thead>
          <tr>
            <th>Name</th>
            <th>Built from</th>
            <th>Lateral</th>
            <th className="num">P90 oil EUR</th>
            <th className="num">P50 oil EUR</th>
            <th className="num">P10 oil EUR</th>
            <th>Used by</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {saved.map((t) => (
            <tr key={t.id}>
              <td>{t.name}</td>
              <td>{t.source === "manual" ? "Typed in" : `${t.wells.length} wells`}, {t.created}</td>
              <td>{t.lateralFt ? `${int(t.lateralFt)} ft` : "as drilled"}</td>
              <td className="num">{oil(curveVolume(t.p90.oil))}</td>
              <td className="num">{oil(curveVolume(t.p50.oil))}</td>
              <td className="num">{oil(curveVolume(t.p10.oil))}</td>
              <td>{usesOf(book, t)} wells</td>
              <td>
                <div className="row">
                  <button type="button" className="link" onClick={() => setEditing(editing === t.id ? null : t.id)}>
                    {editing === t.id ? "Done" : "Edit"}
                  </button>
                  <button type="button" className="link" onClick={() => setBook((b) => copyTypeCurve(b, t.id, today()))}>
                    Copy
                  </button>
                  <button
                    type="button"
                    className="link danger"
                    onClick={() => {
                      if (confirm(`Delete ${t.name}? Wells that use it keep their forecast.`)) setBook((b) => deleteTypeCurve(b, t.id));
                    }}
                  >
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {saved
        .filter((t) => t.id === editing)
        .map((t) => {
          const upd = (next: SavedTypeCurve) => setBook((b) => updateTypeCurve(b, next));
          return (
            <div key={t.id} className="editor">
              <div className="row">
                <label className="field inline grow">
                  <span>Name</span>
                  <input value={t.name} onChange={(e) => upd({ ...t, name: e.target.value })} />
                </label>
                <label className="field inline">
                  <span>Lateral, ft</span>
                  <input type="number" value={t.lateralFt ?? ""} onChange={(e) => upd({ ...t, lateralFt: e.target.value ? Number(e.target.value) : null })} />
                </label>
                <label className="field inline grow">
                  <span>Notes</span>
                  <input value={t.notes ?? ""} onChange={(e) => upd({ ...t, notes: e.target.value })} />
                </label>
              </div>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Stream</th>
                    <th>qi ({rateUnit("oil", disp)} / {rateUnit("gas", disp)})</th>
                    <th>Di, % a year</th>
                    <th>b</th>
                    <th>Terminal, % a year</th>
                  </tr>
                </thead>
                <tbody>
                  {PCTS.flatMap(([pk, pl]) =>
                    STREAMS.map(([sk, sl]) => {
                      const a = t[pk][sk];
                      const kk = sk === "gas" ? kg : ko;
                      const set = (patch: Partial<ArpsParams>) => upd({ ...t, [pk]: { ...t[pk], [sk]: { ...a, ...patch } } });
                      return (
                        <tr key={`${pk}${sk}`}>
                          <td>{pl}</td>
                          <td>{sl}</td>
                          <td>
                            <input className="cell" type="number" step="any" value={r2(a.qi * kk)} onChange={(e) => set({ qi: Number(e.target.value) / kk })} />
                          </td>
                          <td>
                            <input className="cell" type="number" step="any" value={r2(a.di * 100)} onChange={(e) => set({ di: Number(e.target.value) / 100 })} />
                          </td>
                          <td>
                            <input className="cell" type="number" step="any" value={r2(a.b)} onChange={(e) => set({ b: Number(e.target.value) })} />
                          </td>
                          <td>
                            <input className="cell" type="number" step="any" value={r2(a.dmin * 100)} onChange={(e) => set({ dmin: Number(e.target.value) / 100 })} />
                          </td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
              <p className="muted small">Wells already on this curve keep the numbers they were given; apply it again to update them.</p>
            </div>
          );
        })}
    </section>
  );
}

/** Each saved curve's P50 oil rate over ten years, on one log chart. */
function CompareChart({ curves }: { curves: SavedTypeCurve[] }) {
  const disp = getDisplay();
  const k = volumeScale("oil", disp);
  const months = 120;
  const W = 760;
  const H = 220;
  const pad = { l: 56, r: 12, t: 10, b: 26 };
  const colors = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];
  const series = curves.slice(-5).map((c) => Array.from({ length: months }, (_, t) => rateAt(c.p50.oil, t + 0.5) * k));
  const vals = series.flat().filter((v) => v > 0);
  if (!vals.length) return null;
  const lo = 10 ** Math.floor(Math.log10(Math.max(1e-3, Math.min(...vals))));
  const hi = 10 ** Math.ceil(Math.log10(Math.max(...vals)));
  const x = (t: number) => pad.l + (t / (months - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
  const decades: number[] = [];
  for (let v = lo; v <= hi; v *= 10) decades.push(v);
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li className="unit">P50 oil, {rateUnit("oil", disp)}</li>
          {curves.slice(-5).map((c, i) => (
            <li key={c.id}>
              <i style={{ background: colors[i] }} />
              {c.name}
            </li>
          ))}
        </ul>
      </div>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Saved type curves compared">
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
          {series.map((s, i) => (
            <path key={i} className="fline" stroke={colors[i]} d={s.map((r, t) => `${t ? "L" : "M"}${x(t).toFixed(1)},${y(r).toFixed(1)}`).join("")} />
          ))}
        </svg>
      </div>
    </figure>
  );
}

/** A curve typed in from a consultant's report, an offset operator's deck, or judgement. */
function ManualCurve({ setBook, onSaved }: { setBook: Props["setBook"]; onSaved: (m: string) => void }) {
  const disp = getDisplay();
  const ko = volumeScale("oil", disp);
  const kg = volumeScale("gas", disp);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [lat, setLat] = useState<number | null>(10000);
  const [o, setO] = useState<ArpsParams>({ qi: 800, di: 0.85, b: 1.1, dmin: 0.07 });
  const [g, setG] = useState<ArpsParams>({ qi: 2400, di: 0.8, b: 1.1, dmin: 0.07 });
  const [high, setHigh] = useState(150);
  const [low, setLow] = useState(60);
  const fields = (p: ArpsParams, set: (p: ArpsParams) => void, kk: number, unit: string) => (
    <div className="row">
      <label className="field inline">
        <span>qi, {unit}</span>
        <input type="number" step="any" value={r2(p.qi * kk)} onChange={(e) => set({ ...p, qi: Number(e.target.value) / kk })} />
      </label>
      <label className="field inline">
        <span>Di, % a year</span>
        <input type="number" step="any" value={r2(p.di * 100)} onChange={(e) => set({ ...p, di: Number(e.target.value) / 100 })} />
      </label>
      <label className="field inline">
        <span>b</span>
        <input type="number" step="any" value={p.b} onChange={(e) => set({ ...p, b: Number(e.target.value) })} />
      </label>
      <label className="field inline">
        <span>Terminal, % a year</span>
        <input type="number" step="any" value={r2(p.dmin * 100)} onChange={(e) => set({ ...p, dmin: Number(e.target.value) / 100 })} />
      </label>
    </div>
  );
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Build a type curve by hand</h2>
          <p className="muted small">From a consultant's report, an offset operator's deck, or your own judgement.</p>
        </div>
        <button type="button" className={open ? "" : "primary"} onClick={() => setOpen((x) => !x)}>
          {open ? "Close" : "Build one by hand"}
        </button>
      </div>
      {open && (
        <>
          <div className="row">
            <label className="field inline grow">
              <span>Name</span>
              <input value={name} placeholder="e.g. Consultant P50, Wolfcamp B" onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field inline">
              <span>Lateral, ft</span>
              <input type="number" value={lat ?? ""} onChange={(e) => setLat(e.target.value ? Number(e.target.value) : null)} />
            </label>
          </div>
          <h3>Middle case (P50): oil</h3>
          {fields(o, setO, ko, rateUnit("oil", disp))}
          <h3>Middle case (P50): gas</h3>
          {fields(g, setG, kg, rateUnit("gas", disp))}
          <div className="row">
            <label className="field inline">
              <span>High case (P10), % of P50 rate</span>
              <input type="number" value={high} onChange={(e) => setHigh(Number(e.target.value))} />
            </label>
            <label className="field inline">
              <span>Low case (P90), % of P50 rate</span>
              <input type="number" value={low} onChange={(e) => setLow(Number(e.target.value))} />
            </label>
            <Answer>
              P50 makes <b>{oil(curveVolume(o))}</b> of oil and <b>{gas(curveVolume(g))}</b> of gas in 30 years.
            </Answer>
          </div>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setBook((b) => addTypeCurve(b, manualTypeCurve(name, { oil: o, gas: g }, { high: high / 100, low: low / 100 }, today(), lat)));
              onSaved(`Saved ${name || "the type curve"}. Apply it below.`);
              setOpen(false);
              setName("");
            }}
          >
            Save type curve
          </button>
        </>
      )}
    </section>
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
          <div className="tip corner" style={tipCorner(x(hover), W, pad)} role="status">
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
