import { useEffect, useMemo, useState } from "react";
import { scenariosAsync } from "../analysis-client.ts";
import { Answer, CaseSetPicker, Term } from "../help.tsx";
import { boe, boeUnit, getDisplay, pct, priceText, usd } from "../format.ts";
import { STRESS_HH, STRESS_WTI } from "../engine/engine.ts";
import { bookCases, CASE_SET_LABEL, type CaseSet, caseSetCounts, type ScenarioResult } from "../operators.ts";
import type { Book } from "../workbench.ts";

/** The bank downside's description in the evaluator's own currency and units. */
function what(r: ScenarioResult): string {
  if (r.key !== "bank") return r.what;
  const d = getDisplay();
  return `Oil capped at ${priceText("per_bbl", STRESS_WTI, d)} and gas at ${priceText("per_mmbtu", STRESS_HH, d)}, the screening deck lenders use.`;
}

export function ScenariosScreen({
  book,
  set,
  setSet,
}: {
  book: Book;
  set: CaseSet;
  setSet: (s: CaseSet) => void;
}) {
  const counts = useMemo(() => caseSetCounts(book), [book]);
  const prepared = useMemo(() => bookCases(book, set), [book, set]);
  const [rows, setRows] = useState<ScenarioResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setRows(null);
    setError(null);
    if (!prepared.cases.length) return;
    scenariosAsync(prepared.cases).then(
      (r) => live && setRows(r),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [prepared]);

  const base = rows?.find((r) => r.key === "base");
  const bank = rows?.find((r) => r.key === "bank");
  const max = Math.max(1, ...(rows ?? []).map((r) => Math.abs(r.pv10)));
  const change = (r: ScenarioResult) => (base && base.pv10 !== 0 ? r.pv10 / base.pv10 - 1 : 0);

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Scenarios</p>
          <h1>What the book is worth if things change</h1>
        </div>
        <CaseSetPicker value={set} onChange={setSet} mode={book.settings.mode} counts={counts} />
      </section>

      {!prepared.cases.length ? (
        <p className="panel muted">There are no {CASE_SET_LABEL[set]} cases in this book yet.</p>
      ) : error ? (
        <p className="panel warn">{error}</p>
      ) : !rows || !base ? (
        <p className="panel muted">Running {prepared.cases.length} cases through each scenario…</p>
      ) : (
        <>
          <Answer>
            Your {set} is worth <b>{usd(base.pv10)}</b> (<Term k="PV10" />
            ). {bank && (
              <>
                In the bank downside it is worth <b>{usd(bank.pv10)}</b>, {pct(Math.abs(change(bank)))}{" "}
                {bank.pv10 < base.pv10 ? "less" : "more"}.
              </>
            )}
          </Answer>
          <section className="panel">
            <table className="grid scen">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>
                    <Term k="PV10" />
                  </th>
                  <th className="barcol" aria-hidden="true" />
                  <th>Change</th>
                  <th>
                    Net <Term k={boeUnit(getDisplay())} />
                  </th>
                  <th>
                    <Term k="Net cash flow" />
                  </th>
                  <th>Wells with value</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className={r.key === "base" ? "base" : ""}>
                    <td>
                      <b>{r.label}</b>
                      <div className="muted small">{what(r)}</div>
                    </td>
                    <td className="num">{usd(r.pv10)}</td>
                    <td className="barcol">
                      <span
                        className={`hbar ${r.pv10 < 0 ? "neg" : ""}`}
                        style={{ width: `${(Math.abs(r.pv10) / max) * 100}%` }}
                      />
                    </td>
                    <td className="num">
                      {r.key === "base" ? "—" : `${change(r) >= 0 ? "+" : "−"}${pct(Math.abs(change(r)))}`}
                    </td>
                    <td className="num">{boe(r.netBoe)}</td>
                    <td className="num">{usd(r.netCf)}</td>
                    <td className="num">
                      {r.economic} of {r.cases}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {prepared.skipped.length > 0 && (
              <p className="muted small">
                Left out because the engine could not forecast them: {prepared.skipped.map((s) => s.name).join(", ")}.
              </p>
            )}
          </section>
        </>
      )}
    </>
  );
}
