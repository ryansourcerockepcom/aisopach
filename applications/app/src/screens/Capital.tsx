// Release 5: the capital plan. The drilling schedule (rigs, pace, order of the undeveloped wells) and the budget
// (every project in the book, ranked, funded until the capital runs out).
import { useMemo, useState } from "react";
import { RANK_LABEL, type RankBy } from "../engine/analysis.ts";
import { boe, currencySymbol, getDisplay, pct, usd } from "../format.ts";
import { budgetOf, projectLines } from "../incremental.ts";
import { applySchedule, defaultSchedule, type DrillSchedule, planOf, undrilled } from "../schedule.ts";
import type { Book } from "../workbench.ts";
import { kindLabel } from "../wellprojects.ts";
import { ProspectCreator } from "./ProspectTools.tsx";

type SetBook = (f: (b: Book) => Book) => void;

export function CapitalScreen({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Capital plan</p>
          <h1>Drilling schedule and projects</h1>
          <p className="muted">
            Set the rigs and the pace, put the undeveloped wells in drilling order, and apply the dates to the wells. Then rank every
            workover, recompletion and new well in the project and see which ones the capital you have pays for.
          </p>
        </div>
      </section>
      <ScheduleSection book={book} setBook={setBook} onOpen={onOpen} />
      <ProspectCreator book={book} setBook={setBook} onOpen={onOpen} />
      <BudgetSection book={book} onOpen={onOpen} />
    </>
  );
}

function ScheduleSection({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  const sch: DrillSchedule = book.schedule ?? defaultSchedule(book);
  const setSch = (patch: Partial<DrillSchedule>) => setBook((b) => ({ ...b, schedule: { ...(b.schedule ?? defaultSchedule(b)), ...patch } }));
  const plan = useMemo(() => planOf(book, sch), [book, sch]);
  const pool = book.cases.filter(undrilled);
  const left = pool.filter((c) => !sch.order.includes(c.id));
  const names = new Map(book.cases.map((c) => [c.id, c.name]));
  const move = (i: number, by: number) => {
    const o = [...sch.order];
    const j = i + by;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    setSch({ order: o });
  };
  const changed = plan.wells.filter((w) => w.current !== w.firstProd).length;
  const [done, setDone] = useState<string | null>(null);
  return (
    <section className="panel">
      <h2>Drilling schedule</h2>
      {pool.length === 0 ? (
        <p className="muted">No undeveloped wells in this project. Add a location (a well with no production) to schedule it.</p>
      ) : (
        <>
          <div className="row">
            <label className="field inline">
              <span>Rigs</span>
              <input type="number" min={1} step={1} value={sch.rigs} onChange={(e) => setSch({ rigs: Math.max(1, Number(e.target.value) || 1) })} />
            </label>
            <label className="field inline">
              <span>First spud</span>
              <input type="date" value={sch.firstSpud} onChange={(e) => e.target.value && setSch({ firstSpud: e.target.value })} />
            </label>
            <label className="field inline">
              <span>Rig days a well</span>
              <input type="number" min={1} value={sch.daysPerWell} onChange={(e) => setSch({ daysPerWell: Math.max(1, Number(e.target.value) || 1) })} />
            </label>
            <label className="field inline">
              <span>Spud to first production, days</span>
              <input
                type="number"
                min={0}
                value={sch.spudToFirstProdDays}
                onChange={(e) => setSch({ spudToFirstProdDays: Math.max(0, Number(e.target.value) || 0) })}
              />
            </label>
          </div>
          <div className="scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Well</th>
                  <th>Rig</th>
                  <th>Spud</th>
                  <th>Rig release</th>
                  <th>First production</th>
                  <th>Now</th>
                  <th className="num">Capital, net</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {plan.wells.map((w, i) => (
                  <tr key={w.wellId}>
                    <td>{i + 1}</td>
                    <td>
                      <button type="button" className="link" onClick={() => onOpen(w.wellId)}>
                        {w.name}
                      </button>
                    </td>
                    <td>{w.rig}</td>
                    <td>{w.spud}</td>
                    <td>{w.rigRelease}</td>
                    <td>{w.firstProd}</td>
                    <td className={w.current !== w.firstProd ? "warn" : "muted"}>{w.current ?? "not set"}</td>
                    <td className="num">{usd(w.netCapex)}</td>
                    <td className="rowacts">
                      <button type="button" aria-label={`Move ${w.name} up`} onClick={() => move(sch.order.indexOf(w.wellId), -1)}>
                        ↑
                      </button>
                      <button type="button" aria-label={`Move ${w.name} down`} onClick={() => move(sch.order.indexOf(w.wellId), 1)}>
                        ↓
                      </button>
                      <button type="button" onClick={() => setSch({ order: sch.order.filter((x) => x !== w.wellId) })}>
                        Leave out
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {left.length > 0 && (
            <div className="row">
              <span className="muted small">Not scheduled:</span>
              {left.map((c) => (
                <button key={c.id} type="button" onClick={() => setSch({ order: [...sch.order, c.id] })}>
                  + {names.get(c.id)}
                </button>
              ))}
            </div>
          )}
          {plan.capexByYear.length > 0 && (
            <>
              <h3>Capital by year</h3>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Year</th>
                    <th className="num">Wells spud</th>
                    <th className="num">Gross capital</th>
                    <th className="num">Net capital</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.capexByYear.map((y) => (
                    <tr key={y.year}>
                      <td>{y.year}</td>
                      <td className="num">{y.wells}</td>
                      <td className="num">{usd(y.gross)}</td>
                      <td className="num">{usd(y.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={changed === 0}
              onClick={() => {
                setBook((b) => ({ ...b, schedule: sch, cases: applySchedule(b, planOf(b, sch)) }));
                setDone(`Dates applied to ${changed} well${changed === 1 ? "" : "s"}.`);
              }}
            >
              Apply dates to {changed} well{changed === 1 ? "" : "s"}
            </button>
            <button type="button" onClick={() => setBook((b) => ({ ...b, schedule: defaultSchedule(b) }))}>
              Start over
            </button>
            {plan.lastRelease && <span className="muted small">Last rig released {plan.lastRelease}.</span>}
            {done && <span className="small">{done}</span>}
          </div>
          <p className="muted small">
            Applying sets each well's first production month and moves its capital so the first dollar is spent in its spud month.
          </p>
        </>
      )}
    </section>
  );
}

function BudgetSection({ book, onOpen }: { book: Book; onOpen: (id: string) => void }) {
  const disp = getDisplay();
  const per = disp.perUsd > 0 ? disp.perUsd : 1;
  const lines = useMemo(() => projectLines(book), [book]);
  const totalNet = lines.reduce((a, l) => a + l.inc.netCapex, 0);
  const [limit, setLimit] = useState<number | null>(null);
  const [rankBy, setRankBy] = useState<RankBy>("pir");
  const cap = limit ?? totalNet;
  const budget = useMemo(() => budgetOf(lines, cap, rankBy), [lines, cap, rankBy]);
  return (
    <section className="panel">
      <h2>Projects and the capital budget</h2>
      {lines.length === 0 ? (
        <p className="muted">
          No projects yet. Open a well and add a workover, recompletion, refrac or lift change on its Projects tab; they show here, ranked.
        </p>
      ) : (
        <>
          <div className="row">
            <label className="field inline">
              <span>Capital to spend ({currencySymbol(disp.currency)}, net)</span>
              <input
                type="number"
                step="any"
                value={Math.round(cap * per)}
                onChange={(e) => setLimit(e.target.value === "" ? null : Number(e.target.value) / per)}
              />
            </label>
            <label className="field inline">
              <span>Rank by</span>
              <select value={rankBy} onChange={(e) => setRankBy(e.target.value as RankBy)}>
                {(Object.keys(RANK_LABEL) as RankBy[]).map((k) => (
                  <option key={k} value={k}>
                    {RANK_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted small">
              Funded: {budget.funded.count} for {usd(budget.funded.capex)}, adding {usd(budget.funded.riskedPv10)} risked PV-10. Not funded:{" "}
              {budget.unfunded.count}.
            </span>
          </div>
          <div className="scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th />
                  <th>Project</th>
                  <th>Well</th>
                  <th className="num">Net capital</th>
                  <th className="num">Running total</th>
                  <th className="num">Chance</th>
                  <th className="num">Risked PV-10</th>
                  <th className="num">PV-10 if it works</th>
                  <th className="num">IRR</th>
                  <th className="num">PV per $</th>
                  <th className="num">Added reserves</th>
                </tr>
              </thead>
              <tbody>
                {budget.rows.map((r) => {
                  const l = lines.find((x) => `${x.wellId}/${x.project.id}` === r.id);
                  return (
                    <tr key={r.id} className={r.funded ? "" : "muted"}>
                      <td>{r.funded ? "Funded" : r.marginal ? "Next in line" : "Not funded"}</td>
                      <td>
                        {r.name} {kindLabel(r.kind) !== r.name && <span className="muted small">{kindLabel(r.kind)}</span>}
                      </td>
                      <td>
                        <button type="button" className="link" onClick={() => l && onOpen(l.wellId)}>
                          {r.caseName}
                        </button>
                      </td>
                      <td className="num">{usd(r.netCapex)}</td>
                      <td className="num">{usd(r.cumCapex)}</td>
                      <td className="num">{pct(r.risk)}</td>
                      <td className="num">{usd(r.riskedPv10)}</td>
                      <td className="num">{usd(r.pv10)}</td>
                      <td className="num">{r.irr == null ? "n/a" : pct(r.irr)}</td>
                      <td className="num">{r.pir == null ? "n/a" : r.pir.toFixed(2)}</td>
                      <td className="num">{boe(l?.inc.netBoe ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Each project is valued as the difference it makes to its well. Projects are funded in rank order while the capital lasts; one
            that is worth nothing (or under 10% IRR, ranking by IRR) is not funded.
          </p>
        </>
      )}
    </section>
  );
}
