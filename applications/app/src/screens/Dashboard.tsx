import { StackedYears } from "../charts.tsx";
import type { Dashboard } from "../engine/classification.ts";
import { boe, boeUnit, getDisplay, kpi, usd } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import type { Issue } from "../checks.ts";
import type { Book } from "../workbench.ts";
import type { Target } from "../workflow.ts";
import { NextSteps } from "./NextSteps.tsx";
import { Disclaimer } from "./Disclaimer.tsx";

const SECTION: Record<string, string> = {
  reserves: "Reserves",
  contingent: "Contingent resources",
  prospective: "Prospective resources",
};

export function DashboardScreen({
  book,
  dashboard: d,
  onOpen,
  onDemo,
  onImport,
  setBook,
  issues,
  onStep,
  fields = [],
  onField,
  onFields,
}: {
  /** Opens the project's fields and leases. */
  onFields?: () => void;
  /** The project's fields by proved PV10, to open one in the tree. */
  fields?: { id: string | null; name: string; wells: number; pv1p: number }[];
  onField?: (id: string | null) => void;
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  issues: Issue[];
  onStep: (t: Target) => void;
  dashboard: Dashboard;
  onOpen: (id: string) => void;
  onDemo: () => void;
  onImport: () => void;
}) {
  if (!book.cases.length) {
    // Home in a project with no wells yet: say what this project has and what to do next, in its own name.
    const nFields = book.fields?.length ?? 0;
    const nLeases = book.leases?.length ?? 0;
    const built = nFields + nLeases > 0;
    const has = [nFields && `${nFields} ${nFields === 1 ? "field" : "fields"}`, nLeases && `${nLeases} ${nLeases === 1 ? "lease" : "leases"}`]
      .filter(Boolean)
      .join(" and ");
    return (
      <section className="empty">
        <h1>No wells in this project yet</h1>
        <p className="lede">
          {built
            ? `It has ${has} set up. Add wells to them and Home will show what the project is worth, its fields, and the next step.`
            : "Add wells and Home will show what the project is worth, its fields, and the next step."}{" "}
          Production in CSV or Excel, ARIES exports, a project workbook, or reserve reports in PDF or Word.
        </p>
        <div className="row">
          <button type="button" className="primary" onClick={onImport}>
            Add wells
          </button>
          {onFields && (
            <button type="button" onClick={onFields}>
              {built ? "See the fields and leases" : "Set up fields and leases first"}
            </button>
          )}
        </div>
        {!built && (
          <p className="muted small">
            Just looking around?{" "}
            <button type="button" className="link" onClick={onDemo}>
              Fill this project with the demo wells
            </button>
            . You can undo it from History.
          </p>
        )}
      </section>
    );
  }
  const sec = d.mode === "sec";
  const k = (key: string) => d.kpis.find((x) => x.key === key)?.value ?? 0;
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">{sec ? "SEC reserves (Regulation S-X 4-10)" : "SPE-PRMS 2018"}</p>
          <h1>Your book, effective {d.asOf}</h1>
        </div>
        <p className="muted">
          {sec
            ? "Proved reserves must be disclosed; probable and possible may be. Resources are not disclosed."
            : "Each class is cumulative within itself and never added to another."}
        </p>
      </section>
      <Disclaimer what="These reserves and values" />
      <Answer>
        Your proved reserves are <b>{boe(k("1p_boe"))}</b>, worth <b>{usd(k("1p_pv10"))}</b> today (<Term k="PV10" />
        ). With probable added (<Term k="2P" />) they are worth <b>{usd(k("2p_pv10"))}</b>.
      </Answer>
      <NextSteps book={book} setBook={setBook} issues={issues} onGo={onStep} />

      <section className="kpis">
        {d.kpis.map((k) => (
          <div key={k.key} className="kpi">
            <span className="label">{k.label}</span>
            <span className="num">{kpi(k.value, k.unit)}</span>
          </div>
        ))}
      </section>

      {fields.length > 0 && (
        <section className="panel">
          <h2>Fields in this project (proved PV10)</h2>
          <table className="grid">
            <tbody>
              {fields.map((f) => (
                <tr key={f.id ?? "none"}>
                  <td>
                    <button type="button" className="link" onClick={() => onField?.(f.id)}>
                      {f.id ? f.name : "Not in a field yet"}
                    </button>
                  </td>
                  <td style={{ width: "45%" }}>
                    <span className="sharebar" style={{ width: `${Math.max(1, (f.pv1p / Math.max(1, ...fields.map((x) => x.pv1p))) * 100)}%` }} />
                  </td>
                  <td className="num">{f.wells} wells</td>
                  <td className="num">{usd(f.pv1p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="panel">
        <h2>Net production by year</h2>
        <StackedYears rows={d.annual} />
      </section>

      <div className="two">
        {d.report.sections.map((s) => (
          <section key={s.resourceClass} className="panel">
            <h2>{SECTION[s.resourceClass] ?? s.resourceClass}</h2>
            <table className="grid">
              <thead>
                <tr>
                  <th>Class</th>
                  <th>Cases</th>
                  <th>Net {boeUnit(getDisplay())}</th>
                  <th>PV10</th>
                  {s.resourceClass !== "reserves" && <th>Risked {boeUnit(getDisplay())}</th>}
                  {s.resourceClass !== "reserves" && <th>Risked PV10</th>}
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l) => (
                  <tr key={l.class}>
                    <td>{l.label}</td>
                    <td>{l.cases}</td>
                    <td>{boe(l.netBoe)}</td>
                    <td>{usd(l.pv10)}</td>
                    {s.resourceClass !== "reserves" && <td>{boe(l.riskedBoe)}</td>}
                    {s.resourceClass !== "reserves" && <td>{usd(l.riskedPv10)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}

        <section className="panel">
          <h2>Top cases by PV10</h2>
          <table className="grid">
            <thead>
              <tr>
                <th>Case</th>
                <th>Category</th>
                <th>Net {boeUnit(getDisplay())}</th>
                <th>PV10</th>
              </tr>
            </thead>
            <tbody>
              {d.topCases.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button type="button" className="link" onClick={() => onOpen(c.id)}>
                      {c.name}
                    </button>
                  </td>
                  <td>{c.category}</td>
                  <td>{boe(c.netBoe)}</td>
                  <td>{usd(c.pv10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {d.report.findings.length > 0 && (
          <section className="panel">
            <h2>Findings</h2>
            <ul className="findings">
              {d.report.findings.map((f) => (
                <li key={`${f.code}-${f.caseId ?? ""}`} className={f.severity}>
                  <span className="sev">{f.severity === "excluded" ? "Left out" : f.severity === "warning" ? "Check" : "Note"}</span>
                  {f.caseId ? (
                    <button type="button" className="link" onClick={() => onOpen(f.caseId as string)}>
                      {f.message}
                    </button>
                  ) : (
                    f.message
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
