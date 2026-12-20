import { useEffect, useMemo, useState } from "react";
import { monteCarloAsync, tornadoAsync } from "../analysis-client.ts";
import type { MCResult, TornadoRow } from "../engine/analysis.ts";
import { usd } from "../format.ts";
import { Answer, CaseSetPicker, Term } from "../help.tsx";
import {
  bookCases,
  CASE_SET_LABEL,
  type CaseSet,
  caseSetCounts,
  MC_VAR_LABEL,
  mcConfig,
} from "../operators.ts";
import type { Book } from "../workbench.ts";
import { Disclaimer } from "./Disclaimer.tsx";

const TRIALS = [100, 300, 1000];

export function RiskScreen({ book, set, setSet }: { book: Book; set: CaseSet; setSet: (s: CaseSet) => void }) {
  const counts = useMemo(() => caseSetCounts(book), [book]);
  const prepared = useMemo(() => bookCases(book, set), [book, set]);
  const [tor, setTor] = useState<{ base: number; rows: TornadoRow[] } | null>(null);
  const [torErr, setTorErr] = useState<string | null>(null);
  const [mc, setMc] = useState<MCResult | null>(null);
  const [mcErr, setMcErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [trials, setTrials] = useState(300);

  useEffect(() => {
    let live = true;
    setTor(null);
    setTorErr(null);
    setMc(null);
    setMcErr(null);
    if (!prepared.cases.length) return;
    tornadoAsync(prepared.cases).then(
      (r) => live && setTor(r),
      (e: Error) => live && setTorErr(e.message),
    );
    return () => {
      live = false;
    };
  }, [prepared]);

  const simulate = () => {
    setRunning(true);
    setMcErr(null);
    monteCarloAsync(prepared.cases, mcConfig(trials, 7)).then(
      (r) => {
        setMc(r);
        setRunning(false);
      },
      (e: Error) => {
        setMcErr(e.message);
        setRunning(false);
      },
    );
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Risk</p>
          <h1>What moves the value, and how far</h1>
        </div>
        <CaseSetPicker value={set} onChange={setSet} mode={book.settings.mode} counts={counts} />
      </section>
      <Disclaimer what="Risk and probability results" />

      {!prepared.cases.length ? (
        <p className="panel muted">There are no {CASE_SET_LABEL[set]} cases in this book yet.</p>
      ) : (
        <div className="two">
          <section className="panel">
            <h2>
              Biggest drivers (<Term k="Tornado">tornado</Term>)
            </h2>
            {torErr ? (
              <p className="warn">{torErr}</p>
            ) : !tor ? (
              <p className="muted">Moving each input on its own…</p>
            ) : (
              <>
                <Answer>
                  <b>{tor.rows[0]?.label}</b> matters most: it moves <Term k="PV10" /> between{" "}
                  <b>{usd(Math.min(tor.rows[0]?.low ?? 0, tor.rows[0]?.high ?? 0))}</b> and{" "}
                  <b>{usd(Math.max(tor.rows[0]?.low ?? 0, tor.rows[0]?.high ?? 0))}</b>.
                </Answer>
                <Tornado base={tor.base} rows={tor.rows} />
              </>
            )}
          </section>

          <section className="panel">
            <h2>
              Range of outcomes (<Term k="Monte Carlo">Monte Carlo</Term>)
            </h2>
            <p className="muted small">
              Prices, volumes, decline, operating cost and capital are drawn together within the engine's standard
              ranges, with oil and gas prices moving together.
            </p>
            <div className="row">
              <label className="field inline">
                <span>Trials</span>
                <select value={trials} onChange={(e) => setTrials(Number(e.target.value))}>
                  {TRIALS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="primary" onClick={simulate} disabled={running}>
                {running ? "Running…" : mc ? "Run again" : "Run the simulation"}
              </button>
            </div>
            {mcErr && <p className="warn">{mcErr}</p>}
            {mc && <MonteCarloView mc={mc} />}
          </section>
        </div>
      )}
    </>
  );
}

function Tornado({ base, rows }: { base: number; rows: TornadoRow[] }) {
  const lo = Math.min(base, ...rows.map((r) => Math.min(r.low, r.high)));
  const hi = Math.max(base, ...rows.map((r) => Math.max(r.low, r.high)));
  const span = hi - lo || 1;
  const x = (v: number) => ((v - lo) / span) * 100;
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li>
            <i style={{ background: "var(--s2)" }} />
            Worse than your case
          </li>
          <li>
            <i style={{ background: "var(--s1)" }} />
            Better than your case
          </li>
        </ul>
      </div>
      <div className="tornado" role="table" aria-label="PV10 at each input's low and high value">
        {rows.map((r) => {
          const down = Math.min(r.low, r.high);
          const up = Math.max(r.low, r.high);
          const downLabel = r.low <= r.high ? r.lowLabel : r.highLabel;
          const upLabel = r.low <= r.high ? r.highLabel : r.lowLabel;
          return (
            <div key={r.key} className="trow" role="row">
              <span role="rowheader" className="tlabel">
                {r.label}
              </span>
              <span role="cell" className="ttrack">
                <span
                  className="tseg down"
                  style={{ left: `${x(down)}%`, width: `${Math.max(0.5, x(base) - x(down))}%` }}
                  title={`${downLabel}: ${usd(down)}`}
                />
                <span
                  className="tseg up"
                  style={{ left: `${x(base)}%`, width: `${Math.max(0.5, x(up) - x(base))}%` }}
                  title={`${upLabel}: ${usd(up)}`}
                />
                <span className="tbase" style={{ left: `${x(base)}%` }} />
              </span>
              <span role="cell" className="tval muted small">
                {downLabel} {usd(down)} · {upLabel} {usd(up)}
              </span>
            </div>
          );
        })}
      </div>
      <p className="muted small">The line is your case: {usd(base)}.</p>
    </figure>
  );
}

function MonteCarloView({ mc }: { mc: MCResult }) {
  const pv = mc.metrics.pv10;
  const [hover, setHover] = useState<number | null>(null);
  const W = 520;
  const H = 200;
  const pad = { l: 8, r: 8, t: 10, b: 26 };
  const bins = mc.histogram;
  const lo = bins[0]?.lo ?? 0;
  const hi = bins[bins.length - 1]?.hi ?? 1;
  const maxN = Math.max(1, ...bins.map((b) => b.n));
  const x = (v: number) => pad.l + ((v - lo) / (hi - lo || 1)) * (W - pad.l - pad.r);
  const y = (n: number) => pad.t + (H - pad.t - pad.b) * (1 - n / maxN);
  const marks: [string, number][] = [
    ["P90", pv.p90],
    ["P50", pv.p50],
    ["P10", pv.p10],
  ];
  const hb = hover == null ? null : bins[hover];
  return (
    <>
      <Answer>
        <Term k="P90" />: at least <b>{usd(pv.p90)}</b>. <Term k="P50" />: <b>{usd(pv.p50)}</b>.{" "}
        <Term k="P10" />: <b>{usd(pv.p10)}</b>.
      </Answer>
      <figure className="chart">
        <div className="plot" onPointerLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`PV10 across ${mc.iterations} trials`}>
            <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="gridline" />
            {bins.map((b, i) => {
              const x0 = x(b.lo) + 1;
              const w = Math.max(1, x(b.hi) - x(b.lo) - 2);
              const top = y(b.n);
              const h = y(0) - top;
              const r = Math.min(4, w / 2, h);
              return (
                <g key={b.lo} className={hover === i ? "lift" : ""}>
                  {b.n > 0 && (
                    <path
                      d={`M${x0},${y(0)}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + w - r}Q${x0 + w},${top} ${x0 + w},${top + r}V${y(0)}Z`}
                      fill="var(--s1)"
                    />
                  )}
                  <rect
                    x={x(b.lo)}
                    y={pad.t}
                    width={Math.max(1, x(b.hi) - x(b.lo))}
                    height={H - pad.t - pad.b}
                    fill="transparent"
                    onPointerEnter={() => setHover(i)}
                  />
                </g>
              );
            })}
            {marks.map(([k, v]) => (
              <g key={k}>
                <line x1={x(v)} x2={x(v)} y1={pad.t} y2={y(0)} className="cross" />
                <text x={x(v)} y={H - 8} textAnchor="middle" className="tick">
                  {k}
                </text>
              </g>
            ))}
          </svg>
          {hb && hover != null && (
            <div className="tip" style={{ left: `${(((x(hb.lo) + x(hb.hi)) / 2) / W) * 100}%` }} role="status">
              <strong>
                {usd(hb.lo)} to {usd(hb.hi)}
              </strong>
              <div>
                <b>{hb.n}</b> of {mc.iterations} trials
              </div>
            </div>
          )}
        </div>
      </figure>
      <h3 className="sub">What drives the spread</h3>
      <table className="grid">
        <thead>
          <tr>
            <th>Input</th>
            <th>Link to value</th>
          </tr>
        </thead>
        <tbody>
          {[...mc.drivers]
            .sort((a, b) => Math.abs(b.rankCorr) - Math.abs(a.rankCorr))
            .map((d) => (
              <tr key={d.key}>
                <td>{MC_VAR_LABEL[d.key] ?? d.label}</td>
                <td>
                  <span className="hbar" style={{ width: `${Math.abs(d.rankCorr) * 55}%` }} />{" "}
                  <span className="muted small">
                    {Math.abs(d.rankCorr) >= 0.5 ? "strong" : Math.abs(d.rankCorr) >= 0.2 ? "moderate" : "weak"},{" "}
                    {d.rankCorr >= 0 ? "higher is better" : "higher is worse"}
                  </span>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      <p className="muted small">
        {mc.iterations} trials, mean {usd(pv.mean)}, your case {usd(pv.base)}. Same seed, same answer every run.
      </p>
    </>
  );
}
