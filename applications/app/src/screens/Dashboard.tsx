import { StackedYears } from "../charts.tsx";
import type { Dashboard } from "../engine/classification.ts";
import { boe, boeUnit, getDisplay, kpi, usd } from "../format.ts";
import type { Book } from "../workbench.ts";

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
}: {
  book: Book;
  dashboard: Dashboard;
  onOpen: (id: string) => void;
  onDemo: () => void;
  onImport: () => void;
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
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">{sec ? "SEC reserves (Regulation S-X 4-10)" : "SPE-PRMS 2018"}</p>
          <h1>Effective {d.asOf}</h1>
        </div>
        <p className="muted">
          {sec
            ? "Proved reserves must be disclosed; probable and possible may be. Resources are not disclosed."
            : "Each class is cumulative within itself and never added to another."}
        </p>
      </section>

      <section className="kpis">
        {d.kpis.map((k) => (
          <div key={k.key} className="kpi">
            <span className="label">{k.label}</span>
            <span className="num">{kpi(k.value, k.unit)}</span>
          </div>
        ))}
      </section>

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
