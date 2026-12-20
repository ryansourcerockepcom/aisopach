// PHDWin's scenarios: named sets of dates, discounting, deck, versions, hurdles and cases. Pick the one the project
// runs on, edit each one's settings, case selection and links, and compare them in a multi-scenario run.
import { useMemo, useState } from "react";
import { useLabel } from "../qualifiers.ts";
import {
  activeScenario,
  DEFAULT_SCENARIO_ID,
  dropScenario,
  inScenario,
  MULTI_MODE_LABEL,
  type MultiMode,
  multiScenario,
  newScenario,
  putScenario,
  type Scenario,
  scenarioBook,
  scenarioSummary,
  scenariosOf,
} from "../scenarios.ts";
import { type Book, evaluate } from "../workbench.ts";
import { ReportView } from "./Reports.tsx";

type SetBook = (f: (b: Book) => Book) => void;

export function ScenarioSetsScreen({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen?: (id: string) => void }) {
  const all = scenariosOf(book);
  const active = activeScenario(book);
  const [editId, setEditId] = useState<string>(active.id);
  const sc = all.find((s) => s.id === editId) ?? active;
  const put = (s: Scenario) => setBook((b) => putScenario(b, s));
  const isDefault = sc.id === DEFAULT_SCENARIO_ID;
  const [caseQ, setCaseQ] = useState("");
  // A scenario just added opens with its name selected, ready to type over.
  const [fresh, setFresh] = useState<string | null>(null);

  const add = (from: Scenario | null) => {
    // Named in the Name box that opens with it (no browser pop-up).
    const taken = new Set(all.map((x) => x.name));
    let name = from ? `${from.name} copy` : "New scenario";
    for (let k = 2; taken.has(name); k++) name = from ? `${from.name} copy ${k}` : `New scenario ${k}`;
    const s = newScenario(book, name, from);
    setBook((b) => putScenario(b, s));
    setEditId(s.id);
    setFresh(s.id);
  };

  // ---------- multi-scenario run ----------
  const [picked, setPicked] = useState<string[]>([]);
  const [mults, setMults] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<MultiMode>("separate");
  const [table, setTable] = useState<ReturnType<typeof multiScenario> | null>(null);
  const run = () => {
    const sets = picked
      .map((id) => all.find((s) => s.id === id))
      .filter((s): s is Scenario => !!s)
      .map((s) => ({ id: s.id, name: s.name, mult: mults[s.id] ?? 1, runs: evaluate(scenarioBook(book, s, true)).runs }));
    setTable(multiScenario(book, sets, mode));
  };

  const decks = book.settings.priceDecks ?? [];
  const shownCases = useMemo(() => {
    const q = caseQ.trim().toLowerCase();
    return book.cases.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.api ?? "").includes(q));
  }, [book.cases, caseQ]);
  const ids = sc.caseIds ?? null;
  const setCases = (next: string[] | null) => put({ ...sc, caseIds: next });

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Scenarios</p>
          <h1>Scenarios</h1>
          <p className="muted">
            A scenario is a named set of dates, discounting and chosen inputs, as in PHDWin. The one in use sets how the whole project runs.
            The Default scenario holds every case and runs on the project's own settings.
          </p>
        </div>
      </section>

      <section className="panel">
        <h2>The project runs on</h2>
        <div className="row">
          <select
            aria-label="Scenario in use"
            value={active.id}
            onChange={(e) => setBook((b) => ({ ...b, scenarioId: e.target.value === DEFAULT_SCENARIO_ID ? null : e.target.value }))}
          >
            {all.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <span className="muted small">{scenarioSummary(book, active)}</span>
        </div>
        <table className="grid">
          <thead>
            <tr>
              <th>Scenario</th>
              <th>What it sets</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {all.map((s) => (
              <tr key={s.id} className={s.id === sc.id ? "on" : undefined}>
                <td>
                  <button type="button" className="link" onClick={() => setEditId(s.id)}>
                    {s.name}
                  </button>
                  {s.id === active.id && <span className="badge"> in use</span>}
                </td>
                <td className="small">{scenarioSummary(book, s)}</td>
                <td className="row">
                  <button type="button" className="mini" onClick={() => add(s)}>
                    Duplicate
                  </button>
                  <button
                    type="button"
                    className="mini danger"
                    disabled={s.id === DEFAULT_SCENARIO_ID}
                    title={s.id === DEFAULT_SCENARIO_ID ? "The Default scenario can't be deleted" : undefined}
                    onClick={() => {
                      if (!confirm(`Delete the scenario ${s.name}? Its settings and case list go; the wells stay.`)) return;
                      setBook((b) => dropScenario(b, s.id));
                      setEditId(DEFAULT_SCENARIO_ID);
                    }}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" onClick={() => add(null)}>
          Add a scenario
        </button>
      </section>

      <section className="panel">
        <h2>{sc.name}</h2>
        {isDefault ? (
          <p className="muted">The Default scenario uses the project settings and every case. Change those in Project settings and Versions.</p>
        ) : (
          <>
            <label className="field inline">
              <span>Name</span>
              <input
                key={sc.id}
                value={sc.name}
                autoFocus={fresh === sc.id}
                onFocus={(e) => fresh === sc.id && e.currentTarget.select()}
                onChange={(e) => put({ ...sc, name: e.target.value })}
              />
            </label>
            <h3>Settings</h3>
            <div className="row">
              <label className="field inline">
                <span>Share settings with</span>
                <select value={sc.linkSettings ?? ""} onChange={(e) => put({ ...sc, linkSettings: e.target.value || null })}>
                  <option value="">Its own</option>
                  {all
                    .filter((x) => x.id !== sc.id)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <fieldset disabled={!!sc.linkSettings} className="row">
              <label className="field inline">
                <span>Report date (blank: the project's, {book.settings.asOf})</span>
                <input type="month" value={sc.asOf ?? ""} onChange={(e) => put({ ...sc, asOf: e.target.value || null })} />
              </label>
              <label className="field inline">
                <span>Maximum life, years (blank: the project's)</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={sc.maxLifeMonths ? Math.round(sc.maxLifeMonths / 12) : ""}
                  onChange={(e) => put({ ...sc, maxLifeMonths: e.target.value ? Math.max(1, Number(e.target.value)) * 12 : null })}
                />
              </label>
              <label className="field inline">
                <span>Discounting</span>
                <select value={sc.discount ?? ""} onChange={(e) => put({ ...sc, discount: (e.target.value || null) as Scenario["discount"] })}>
                  <option value="">The project's</option>
                  <option value="midMonth">Mid-month</option>
                  <option value="endMonth">End of month</option>
                  <option value="continuous">Continuous (PHDWin)</option>
                </select>
              </label>
              <label className="field inline">
                <span>Discount date</span>
                <input type="date" value={sc.discountDate ?? ""} onChange={(e) => put({ ...sc, discountDate: e.target.value || null })} />
              </label>
              <label className="field inline">
                <span>Prices</span>
                <select value={sc.deckId ?? "~"} onChange={(e) => put({ ...sc, deckId: e.target.value === "~" ? null : e.target.value })}>
                  <option value="~">The project's</option>
                  <option value="">Flat prices</option>
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <div className="row">
              <span className="small">Versions (qualifiers): {sc.qualifiers ? useLabel(sc.qualifiers) : "the project's"}</span>
              <button type="button" className="mini" disabled={!!sc.linkSettings} onClick={() => put({ ...sc, qualifiers: book.settings.qualifiers ?? { names: [], use: {} } })}>
                Take the versions set on Versions now
              </button>
              {sc.qualifiers && (
                <button type="button" className="mini" onClick={() => put({ ...sc, qualifiers: null })}>
                  Use the project's
                </button>
              )}
              <span className="small">Hurdles: {sc.hurdles ? "its own" : "the project's"}</span>
              <button type="button" className="mini" disabled={!!sc.linkSettings} onClick={() => put({ ...sc, hurdles: sc.hurdles ? null : { ...(book.settings.hurdles ?? {}) } })}>
                {sc.hurdles ? "Use the project's" : "Copy the project's to edit"}
              </button>
            </div>
            {sc.hurdles && !sc.linkSettings && (
              <div className="row">
                {(
                  [
                    ["minIrr", "Minimum IRR, %", 100],
                    ["minPvRatio", "Minimum PV10 / capital", 1],
                    ["maxPayoutYears", "Longest payout, years", 1],
                    ["minPv10", "Minimum PV10, $", 1],
                  ] as const
                ).map(([k, label, f]) => (
                  <label key={k} className="field inline">
                    <span>{label}</span>
                    <input
                      type="number"
                      value={sc.hurdles?.[k] != null ? +(Number(sc.hurdles[k]) * f).toFixed(4) : ""}
                      onChange={(e) => put({ ...sc, hurdles: { ...sc.hurdles, [k]: e.target.value === "" ? null : Number(e.target.value) / f } })}
                    />
                  </label>
                ))}
              </div>
            )}

            <h3>Cases</h3>
            <div className="row">
              <label className="field inline">
                <span>Share the case list of</span>
                <select value={sc.linkCases ?? ""} onChange={(e) => put({ ...sc, linkCases: e.target.value || null })}>
                  <option value="">Its own</option>
                  {all
                    .filter((x) => x.id !== sc.id)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                </select>
              </label>
              {!sc.linkCases && (
                <>
                  <button type="button" className="mini" onClick={() => setCases(null)}>
                    Every case
                  </button>
                  <button type="button" className="mini" onClick={() => setCases([])}>
                    None
                  </button>
                  <input placeholder="Find a case" value={caseQ} onChange={(e) => setCaseQ(e.target.value)} aria-label="Find a case" />
                </>
              )}
            </div>
            {!sc.linkCases && (
              <div className="checklist" style={{ maxHeight: 260, overflow: "auto" }}>
                {shownCases.map((c) => {
                  const on = inScenario(book, sc, c);
                  return (
                    <label key={c.id} className="check">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const cur = ids ?? book.cases.map((x) => x.id);
                          setCases(on ? cur.filter((x) => x !== c.id) : [...cur, c.id]);
                        }}
                      />
                      {c.name}
                      <span className="muted small"> {c.category}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <h2>Multi-scenario run</h2>
        <p className="muted small">
          Tick two or more scenarios. Show them side by side, summed, or summed only on the total line. A multiplier of -1 on one of two scenarios gives the
          difference between them.
        </p>
        <table className="grid">
          <thead>
            <tr>
              <th />
              <th>Scenario</th>
              <th>Multiplier</th>
            </tr>
          </thead>
          <tbody>
            {all.map((s) => (
              <tr key={s.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Run ${s.name}`}
                    checked={picked.includes(s.id)}
                    onChange={() => setPicked((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))}
                  />
                </td>
                <td>{s.name}</td>
                <td>
                  <input
                    type="number"
                    step={0.1}
                    value={mults[s.id] ?? 1}
                    aria-label={`Multiplier for ${s.name}`}
                    onChange={(e) => setMults((m) => ({ ...m, [s.id]: Number(e.target.value) }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <select value={mode} onChange={(e) => setMode(e.target.value as MultiMode)} aria-label="How to show the scenarios">
            {(Object.keys(MULTI_MODE_LABEL) as MultiMode[]).map((k) => (
              <option key={k} value={k}>
                {MULTI_MODE_LABEL[k]}
              </option>
            ))}
          </select>
          <button type="button" className="primary" disabled={picked.length < 2} onClick={run} title={picked.length < 2 ? "Tick two scenarios or more" : undefined}>
            Run
          </button>
        </div>
      </section>
      {table && <ReportView book={book} table={table} onOpen={onOpen} />}
    </>
  );
}
