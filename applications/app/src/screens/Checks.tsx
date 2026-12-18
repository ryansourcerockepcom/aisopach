// Data-quality checks over the whole book: what to fix before the numbers go out, with the mechanical
// fixes one click away and every other finding a click from the well.
import { useState } from "react";
import { AREAS, type Area, type Issue, SEVERITY_LABEL, type Severity } from "../checks.ts";
import type { Book } from "../workbench.ts";

export function ChecksScreen({
  book,
  setBook,
  issues,
  onOpen,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  issues: Issue[];
  onOpen: (id: string) => void;
}) {
  const [sev, setSev] = useState<Severity | "all">("all");
  const [area, setArea] = useState<Area | "all">("all");
  const count = (k: Severity) => issues.filter((i) => i.severity === k).length;
  const shown = issues.filter((i) => (sev === "all" || i.severity === sev) && (area === "all" || i.area === area));
  const fixable = shown.filter((i) => i.fix && i.caseId);
  const applyFix = (list: Issue[]) =>
    setBook((b) => ({
      ...b,
      cases: b.cases.map((c) => list.filter((i) => i.caseId === c.id && i.fix).reduce((w, i) => (i.fix ? i.fix.apply(w) : w), c)),
    }));
  const clean = !count("error") && !count("warning");
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Checks</p>
          <h1>{clean ? "Nothing to fix before this goes out" : `${count("error")} to fix and ${count("warning")} to check before this goes out`}</h1>
          <p className="muted">
            Interests, production, forecasts, categories and economics across all {book.cases.length} wells, checked every
            time the book changes.
          </p>
        </div>
      </section>
      <div className="kpis compact four">
        {(["error", "warning", "info"] as Severity[]).map((k) => (
          <button key={k} type="button" className={`kpi${sev === k ? " on" : ""}`} onClick={() => setSev(sev === k ? "all" : k)}>
            <span className="label">{SEVERITY_LABEL[k]}</span>
            <span className="num">{count(k)}</span>
          </button>
        ))}
        <div className="kpi">
          <span className="label">Wells with a finding</span>
          <span className="num">{new Set(issues.filter((i) => i.caseId && i.severity !== "info").map((i) => i.caseId)).size}</span>
        </div>
      </div>
      <section className="panel">
        <div className="report-head">
          <div className="row">
            <label className="field inline">
              <span>Show</span>
              <select value={sev} onChange={(e) => setSev(e.target.value as Severity | "all")}>
                <option value="all">Everything</option>
                {(["error", "warning", "info"] as Severity[]).map((k) => (
                  <option key={k} value={k}>
                    {SEVERITY_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field inline">
              <span>Area</span>
              <select value={area} onChange={(e) => setArea(e.target.value as Area | "all")}>
                <option value="all">All areas</option>
                {AREAS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {fixable.length > 0 && (
            <button type="button" className="primary" onClick={() => applyFix(fixable)}>
              Apply all {fixable.length} suggested fixes shown
            </button>
          )}
        </div>
        {shown.length ? (
          <ul className="findings">
            {shown.map((i, k) => (
              <li key={`${i.code}-${i.caseId ?? ""}-${k}`} className={i.severity === "error" ? "excluded" : i.severity}>
                <span className="sev">{SEVERITY_LABEL[i.severity]}</span>
                <span className="muted small">{i.area}</span>
                <span className="grow">
                  {i.caseId ? (
                    <button type="button" className="link" onClick={() => onOpen(i.caseId as string)}>
                      {i.well}
                    </button>
                  ) : null}
                  {i.caseId ? ": " : ""}
                  {i.message}
                </span>
                {i.fix && (
                  <button type="button" onClick={() => applyFix([i])}>
                    {i.fix.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing here.</p>
        )}
      </section>
    </>
  );
}
