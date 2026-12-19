import { StackedYears } from "../charts.tsx";
import type { Dashboard } from "../engine/classification.ts";
import { boe, boeUnit, getDisplay, kpi, usd } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import type { Issue } from "../checks.ts";
import type { Book } from "../workbench.ts";
import type { Target } from "../workflow.ts";
import { NextSteps } from "./NextSteps.tsx";

/** Where people usually go next, in their words. */
const TASKS: [string, string, string][] = [
  ["scenarios", "What if prices fall?", "Your book under lower prices, higher costs or delays"],
  ["groups", "Where is the value?", "By county, operator or lease, down to the well"],
  ["deal", "What should I pay?", "Price an acquisition of wells, minerals or royalties"],
  ["bank", "How much can I borrow?", "Your borrowing base on a bank's prices"],
  ["typecurves", "Forecast new wells", "Build a type curve from wells you already have"],
  ["import", "Add more data", "New production, reports or exports"],
];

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
  onGo,
  setBook,
  issues,
  onStep,
  fields = [],
  onField,
}: {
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
  onGo: (section: string) => void;
}) {
  if (!book.cases.length)
    return (
      <section className="empty">
        <p className="eyebrow">Start here</p>
        <h1>Drop in your data, or try the demo book</h1>
        <p className="lede">
          Production in CSV, Excel, ARIES or PHDWin exports, reserve reports in PDF or Word. The engine fits every
          well, runs the economics and books each case to its category under SEC or SPE-PRMS.
        </p>
        <ol className="steps">
          <li>
            <b>Add your data.</b> Drop files in; the app finds the wells and months for you.
          </li>
          <li>
            <b>Check the wells.</b> Each one gets a forecast you can adjust.
          </li>
          <li>
            <b>Read the answer.</b> What it is worth, what could change it, and what to pay or borrow.
          </li>
        </ol>
        <div className="row">
          <button type="button" className="primary" onClick={onImport}>
            Import files
          </button>
          <button type="button" onClick={onDemo}>
            Load the demo book
          </button>
        </div>
      </section>
    );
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

      <section className="tasks" aria-label="Questions you can ask">
        {TASKS.map(([key, title, line]) => (
          <button key={key} type="button" className="task" onClick={() => onGo(key)}>
            <b>{title}</b>
            <span>{line}</span>
          </button>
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
