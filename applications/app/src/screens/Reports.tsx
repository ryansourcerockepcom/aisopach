import { useMemo, useRef, useState } from "react";
import { DeclineChart } from "../charts.tsx";
import { validateMetric } from "../engine/analysis.ts";
import { arpsOf, isSegmented, RESOURCE_CATEGORY_LABEL, type ResourceCategory, type StreamModel } from "../engine/engine.ts";
import { boe, gas, getDisplay, oil, pct, usd } from "../format.ts";
import { Answer } from "../help.tsx";
import { GROUP_FIELDS } from "../operators.ts";
import {
  annualCashFlow,
  ariesFiles,
  assumptions,
  backupJson,
  buildReport,
  cellText,
  COLUMNS,
  DEFAULT_SPEC,
  engineCsv,
  headerOf,
  type Kind,
  oneLinePerWell,
  type Period,
  PERIOD_LABEL,
  phdwinFiles,
  readBackup,
  type ReportSpec,
  type ReportTable,
  reportedCategories,
  reservesSummary,
  standardizedMeasure,
  tableCsv,
  tableSheet,
  totalsOf,
} from "../reports.ts";
import { type Book, type CaseRun, declineSeries, newId, withDefaults } from "../workbench.ts";
import { xlsx } from "../xlsx.ts";
import { scenarioBook, scenariosOf } from "../scenarios.ts";
import { buildMore, MORE_REPORTS, type MoreId, type MoreOpts, type ReportBatch } from "../morereports.ts";
import { deckPoints } from "../decks.ts";
import { addMonths } from "../engine/engine.ts";
import { evaluate, runOne } from "../workbench.ts";
import { Disclaimer } from "./Disclaimer.tsx";

type Props = {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
};

/** Hand the browser a file to save. */
export function download(name: string, data: string | Uint8Array, mime: string) {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const FIELD_IDS = COLUMNS.filter((c) => c.kind !== "text").map((c) => c.id);
const slug = (s: string) => s.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "report";

type Ready = "summary" | "oneline" | "combograph" | "annual" | "monthly" | "stdmeasure" | "assumptions" | "pages";
const READY: [Ready, string, string][] = [
  ["summary", "Reserves summary", "Volumes, cash flow and PV10 by category, with 1P, 2P and 3P totals"],
  ["oneline", "One line per well", "Every well on one line: interest, volumes, value, return, payout"],
  ["annual", "Cash flow by year", "The book, a category, or one well, year by year"],
  ["monthly", "Cash flow by month", "Month by month for one well or the whole book"],
  ["stdmeasure", "Standardized measure", "The ASC 932 table for proved reserves"],
  ["assumptions", "Assumptions", "Prices, differentials, taxes and costs behind the numbers"],
  ["combograph", "Combo graph", "One line per well; click a well's name to see its graph beside the list"],
  ["pages", "Forecast pages (graphs only)", "One printable page per well: the curve, its parameters and value"],
];

export function ReportsScreen({ book, setBook, runs, onOpen }: Props) {
  const d = getDisplay();
  const [ready, setReady] = useState<Ready>("summary");
  const [scope, setScope] = useState<string>("all"); // "all", a category, or a well id
  const [msg, setMsg] = useState<string | null>(null);
  const [graphId, setGraphId] = useState<string | null>(null);
  const cats = reportedCategories(book);
  const wells = book.cases.filter((c) => runs.get(c.id)?.econ && cats.includes(c.category));

  const readyTable = useMemo((): ReportTable | null => {
    const isCat = (cats as string[]).includes(scope);
    const caseId = !isCat && scope !== "all" ? scope : null;
    const scopeCats = isCat ? [scope as ResourceCategory] : null;
    switch (ready) {
      case "summary":
        return reservesSummary(book, runs);
      case "oneline":
      case "combograph":
        return oneLinePerWell(book, runs, scopeCats);
      case "annual":
        return annualCashFlow(book, runs, { cats: scopeCats, caseId, by: "year" });
      case "monthly":
        return annualCashFlow(book, runs, { cats: scopeCats, caseId, by: "month" });
      case "stdmeasure":
        return standardizedMeasure(book);
      case "assumptions":
        return assumptions(book);
      default:
        return null;
    }
  }, [book, runs, ready, scope]);

  /** Every ready-made table in one workbook, one sheet each, plus each well's annual cash flow. */
  const packageXlsx = () => {
    const sheets = [
      reservesSummary(book, runs),
      oneLinePerWell(book, runs),
      annualCashFlow(book, runs, { by: "year" }),
      ...(book.settings.mode === "sec" || cats.includes("PDP") ? [standardizedMeasure(book)] : []),
      assumptions(book),
      ...wells.map((c) => ({ ...annualCashFlow(book, runs, { caseId: c.id, by: "year" }), title: c.name })),
    ].map((t) => tableSheet(t, d, brandLines(book)));
    download(`${slug(book.brand?.company || "aisopach")}-reserves-${book.settings.asOf}.xlsx`, xlsx(sheets), XLSX_MIME);
  };

  const scoped = ready === "oneline" || ready === "annual" || ready === "monthly" || ready === "pages";

  return (
    <>
      <section className="head noprint">
        <div>
          <p className="eyebrow">Reports</p>
          <h1>Print, export and build your own reports</h1>
          <p className="muted">
            Every report prints to PDF from your browser and exports to Excel with live totals. Exports to ARIES and
            PHDWin keep you free to move.
          </p>
        </div>
        <div className="row">
          <button type="button" className="primary" onClick={packageXlsx} disabled={!wells.length}>
            Download the full package (Excel)
          </button>
        </div>
      </section>
      <Disclaimer what="Reports" />

      {!wells.length && <p className="panel muted noprint">Add wells (or load the demo book) to see reports.</p>}

      <Brand book={book} setBook={setBook} />

      <section className="panel noprint">
        <h2>Ready-made reports</h2>
        <div className="cards">
          {READY.map(([k, label, hint]) => (
            <button key={k} type="button" className={`card${ready === k ? " on" : ""}`} onClick={() => setReady(k)} aria-pressed={ready === k}>
              <b>{label}</b>
              <small>{hint}</small>
            </button>
          ))}
        </div>
        {scoped && (
          <label className="field inline">
            <span>Covering</span>
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">All reported categories</option>
              <optgroup label="One category">
                {cats.map((k) => (
                  <option key={k} value={k}>
                    {k}: {RESOURCE_CATEGORY_LABEL[k]}
                  </option>
                ))}
              </optgroup>
              {ready !== "oneline" && (
                <optgroup label="One well">
                  {wells.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        )}
      </section>

      {ready === "combograph" && readyTable ? (
        <div className="combograph">
          <ReportView book={book} table={readyTable} onOpen={setGraphId} />
          <ComboGraphPane book={book} runs={runs} id={graphId ?? wells[0]?.id ?? null} onOpen={onOpen} />
        </div>
      ) : ready === "pages" ? (
        <ForecastPages book={book} runs={runs} ids={wells.filter((c) => scope === "all" || c.id === scope || c.category === scope).map((c) => c.id)} />
      ) : (
        readyTable && <ReportView book={book} table={readyTable} onOpen={onOpen} />
      )}

      <MoreReports book={book} setBook={setBook} runs={runs} onOpen={onOpen} />

      <Builder book={book} setBook={setBook} runs={runs} onOpen={onOpen} />

      <section className="panel noprint">
        <h2>Export to other software, and back up</h2>
        <p className="muted small">
          ARIES and PHDWin files carry each well's forecast, interest and start as those programs read them. The
          backup is the whole book (wells, settings, type curves, bookings, reports) as one file.
        </p>
        <div className="row">
          <button
            type="button"
            disabled={!wells.length}
            onClick={() => {
              const a = ariesFiles(book, runs);
              download(`aries-ac_property-${book.settings.asOf}.csv`, a.property, "text/csv");
              download(`aries-ac_economic-${book.settings.asOf}.csv`, a.economic, "text/csv");
              download("aries-readme.txt", a.readme, "text/plain");
            }}
          >
            ARIES (AC_PROPERTY and AC_ECONOMIC)
          </button>
          <button
            type="button"
            disabled={!wells.length}
            onClick={() => {
              const p = phdwinFiles(book, runs);
              download(`phdwin-import-${book.settings.asOf}.csv`, p.table, "text/csv");
              download("phdwin-readme.txt", p.readme, "text/plain");
            }}
          >
            PHDWin import table
          </button>
          <button type="button" disabled={!wells.length} onClick={() => download(`engine-report-${book.settings.asOf}.csv`, engineCsv(book, runs), "text/csv")}>
            Engine report (CSV)
          </button>
          <button type="button" onClick={() => download(`aisopach-book-${book.settings.asOf}.json`, backupJson(book), "application/json")}>
            Back up the book
          </button>
          <label className="button">
            Restore a backup
            <input
              type="file"
              accept=".json,application/json"
              className="sr"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const b = withDefaults(readBackup(await f.text()));
                  if (!confirm(`Replace this book (${book.cases.length} wells) with the backup (${b.cases.length} wells)?`)) return;
                  setBook(() => b);
                  setMsg(`Restored ${b.cases.length} wells from ${f.name}.`);
                } catch (err) {
                  setMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            />
          </label>
        </div>
        {msg && (
          <p className="notes" role="status">
            {msg}
          </p>
        )}
      </section>
    </>
  );
}

const brandLines = (book: Book) => (book.brand?.company ? [`Prepared by ${book.brand.company}`] : []);

/** Company name and logo, printed at the top of every report. */
function Brand({ book, setBook }: { book: Book; setBook: Props["setBook"] }) {
  const b = book.brand ?? { company: "", logo: null };
  const set = (patch: Partial<typeof b>) => setBook((x) => ({ ...x, brand: { ...b, ...patch } }));
  return (
    <>
      <div className="printhead">
        {b.logo && <img src={b.logo} alt="" />}
        <b>{b.company || "AIsopach Forecast"}</b>
        <span>Evaluator's analysis. Not a reserves report until signed by a qualified reserves evaluator.</span>
      </div>
      <details className="panel noprint">
        <summary>Your company name and logo on reports</summary>
        <div className="row">
          <label className="field inline grow">
            <span>Company</span>
            <input value={b.company} placeholder="Your company" onChange={(e) => set({ company: e.target.value })} />
          </label>
          <label className="button">
            {b.logo ? "Change logo" : "Add logo"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/svg+xml"
              className="sr"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f || f.size > 300_000) return;
                const r = new FileReader();
                r.onload = () => set({ logo: String(r.result) });
                r.readAsDataURL(f);
              }}
            />
          </label>
          {b.logo && (
            <>
              <img src={b.logo} alt="Logo" className="logo-preview" />
              <button type="button" className="link" onClick={() => set({ logo: null })}>
                Remove logo
              </button>
            </>
          )}
        </div>
        <p className="muted small">PNG, JPEG or SVG under 300 KB. Kept with the book.</p>
      </details>
    </>
  );
}

/** One report on screen, with its print and export buttons. */
export function ReportView({ book, table: t, onOpen }: { book: Book; table: ReportTable; onOpen?: (id: string) => void }) {
  const d = getDisplay();
  const tot = t.total ? totalsOf(t) : null;
  const numeric = (k: Kind) => k !== "text";
  return (
    <section className="panel report">
      <div className="report-head">
        <div>
          <h2>{t.title}</h2>
          {t.subtitle && <p className="muted small">{t.subtitle}</p>}
        </div>
        <div className="row noprint">
          <button type="button" onClick={() => window.print()}>
            Print or save as PDF
          </button>
          <button type="button" onClick={() => download(`${slug(t.title)}.xlsx`, xlsx([tableSheet(t, d, brandLines(book))]), XLSX_MIME)}>
            Excel
          </button>
          <button type="button" onClick={() => download(`${slug(t.title)}.csv`, tableCsv(t, d), "text/csv")}>
            CSV
          </button>
        </div>
      </div>
      <div className="scroll">
        <table className="grid report-table">
          <thead>
            <tr>
              {t.cols.map((c) => (
                <th key={c.key} className={numeric(c.kind) ? "num" : ""}>
                  {headerOf(c, d)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, i) => (
              <tr key={`${r._id ?? ""}${i}`} className={r._sub ? "sub-total" : ""}>
                {t.cols.map((c, j) => (
                  <td key={c.key} className={numeric(c.kind) ? "num" : ""}>
                    {j === 0 && r._id && onOpen ? (
                      <button type="button" className="link" onClick={() => onOpen(r._id as string)}>
                        {cellText(c.kind, r[c.key] ?? null, d)}
                      </button>
                    ) : (
                      cellText(c.kind, r[c.key] ?? null, d)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {tot && (
            <tfoot>
              <tr>
                {t.cols.map((c, j) => (
                  <td key={c.key} className={numeric(c.kind) ? "num" : ""}>
                    {j === 0 ? "Total" : c.sum ? cellText(c.kind, tot[c.key] ?? null, d) : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!t.rows.length && <p className="muted">Nothing to show for this selection.</p>}
      {t.notes?.map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
    </section>
  );
}

const paramText = (s: StreamModel | null | undefined, unit: string) => {
  if (!s) return "none";
  if (isSegmented(s)) return `${s.segments.length} segments (${s.segments.map((x) => x.kind).join(", ")})`;
  const a = arpsOf(s);
  if (a.refused) return "not fitted";
  return `qi ${Math.round(a.qi)} ${unit}, Di ${(a.di * 100).toFixed(1)}%/yr, b ${a.b.toFixed(2)}, terminal ${((a.dmin ?? 0) * 100).toFixed(1)}%/yr`;
};

/** One page per well: curve, parameters and the headline numbers. */
function ForecastPages({ book, runs, ids }: { book: Book; runs: Map<string, CaseRun>; ids: string[] }) {
  const [limit, setLimit] = useState(12);
  const shown = ids.slice(0, limit);
  return (
    <>
      <section className="panel noprint">
        <div className="row">
          <Answer>
            {ids.length} forecast page{ids.length === 1 ? "" : "s"}. Print to get one well per page.
          </Answer>
          <button type="button" onClick={() => window.print()}>
            Print or save as PDF
          </button>
          {ids.length > limit && (
            <button type="button" onClick={() => setLimit(ids.length)}>
              Show all {ids.length} (slower)
            </button>
          )}
        </div>
      </section>
      {shown.map((id) => {
        const c = book.cases.find((x) => x.id === id);
        const run = runs.get(id);
        if (!c || !run?.econ) return null;
        const e = run.econ;
        const { history, forecast } = declineSeries(c, run);
        return (
          <section key={id} className="panel page-break">
            <h2>{c.name}</h2>
            <p className="muted small">
              {[c.api, c.lease, c.operator, c.county && `${c.county} ${c.state ?? ""}`, c.formation, `${c.category}: ${RESOURCE_CATEGORY_LABEL[c.category]}`]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <DeclineChart history={history} forecast={forecast} />
            <table className="grid">
              <tbody>
                <tr>
                  <td>Oil forecast</td>
                  <td>{paramText(run.forecast?.oil, "bbl/d")}</td>
                </tr>
                <tr>
                  <td>Gas forecast</td>
                  <td>{paramText(run.forecast?.gas, "mcf/d")}</td>
                </tr>
                <tr>
                  <td>Interest</td>
                  <td>
                    WI {pct(c.wi)} · NRI {pct(c.nri)}
                  </td>
                </tr>
                <tr>
                  <td>Net reserves</td>
                  <td>
                    {boe(e.net.boe)} · gross EUR oil {oil(e.eur.oil)}, gas {gas(e.eur.gas)}
                  </td>
                </tr>
                <tr>
                  <td>Value</td>
                  <td>
                    PV10 {usd(e.pv["10"] ?? 0)} · net cash flow {usd(e.netCf)} · capital {usd(e.capex)} · IRR{" "}
                    {e.irr == null || e.irr >= 20 ? "n/a" : pct(e.irr)} · life {e.lifeMonths} months
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        );
      })}
    </>
  );
}

/** The report builder: pick rows, columns, period and filters; add formulas; save. */
function Builder({ book, setBook, runs, onOpen }: Props) {
  const saved = book.reports ?? [];
  const [spec, setSpec] = useState<ReportSpec>(() => saved[0] ?? DEFAULT_SPEC());
  const [open, setOpen] = useState(false);
  const built = useMemo(() => (open ? buildReport(book, runs, spec) : null), [book, runs, spec, open]);
  const set = (patch: Partial<ReportSpec>) => setSpec((s) => ({ ...s, ...patch }));
  const cats = reportedCategories(book);
  const years = useMemo(() => {
    const y0 = Number(book.settings.asOf.slice(0, 4));
    return Array.from({ length: 10 }, (_, i) => String(y0 + i + (book.settings.asOf.endsWith("12") ? 1 : 0)));
  }, [book.settings.asOf]);
  const groups = [...new Set(COLUMNS.map((c) => c.group))];
  const nameRef = useRef<HTMLInputElement>(null);
  const toggleCol = (id: string) => set({ columns: spec.columns.includes(id) ? spec.columns.filter((x) => x !== id) : [...spec.columns, id] });
  const save = (asNew: boolean) => {
    const id = asNew || !spec.id ? newId() : spec.id;
    const next = { ...spec, id };
    setSpec(next);
    setBook((b) => {
      const list = b.reports ?? [];
      return { ...b, reports: list.some((r) => r.id === id) ? list.map((r) => (r.id === id ? next : r)) : [...list, next] };
    });
  };
  return (
    <section className="panel noprint-when-closed">
      <div className="report-head noprint">
        <div>
          <h2>Build your own report</h2>
          <p className="muted small">
            Rows by well or by any field, any columns, your own formulas, any period. Saved reports stay with the book.
          </p>
        </div>
        <button type="button" className={open ? "" : "primary"} onClick={() => setOpen((x) => !x)}>
          {open ? "Close the builder" : "Open the report builder"}
        </button>
      </div>
      {open && (
        <>
          <div className="noprint">
            <div className="row">
              <label className="field inline">
                <span>Saved reports</span>
                <select
                  value={spec.id}
                  onChange={(e) => setSpec(saved.find((r) => r.id === e.target.value) ?? { ...DEFAULT_SPEC() })}
                >
                  <option value="">New report</option>
                  {saved.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field inline grow">
                <span>Name</span>
                <input ref={nameRef} value={spec.name} onChange={(e) => set({ name: e.target.value })} />
              </label>
              <button type="button" className="primary" onClick={() => save(false)}>
                {spec.id ? "Save" : "Save report"}
              </button>
              {spec.id && (
                <>
                  <button type="button" onClick={() => save(true)}>
                    Save as new
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setBook((b) => ({ ...b, reports: (b.reports ?? []).filter((r) => r.id !== spec.id) }));
                      setSpec(DEFAULT_SPEC());
                    }}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
            <div className="row">
              <label className="field inline">
                <span>One row per</span>
                <select value={spec.rowsBy} onChange={(e) => set({ rowsBy: e.target.value as ReportSpec["rowsBy"] })}>
                  <option value="well">Well</option>
                  {GROUP_FIELDS.map(([f, label]) => (
                    <option key={f} value={f}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field inline">
                <span>Period</span>
                <select value={spec.period} onChange={(e) => set({ period: e.target.value as Period })}>
                  {(["life", "ntm", "5y", ...years.map((y) => `y${y}`)] as Period[]).map((p) => (
                    <option key={p} value={p}>
                      {PERIOD_LABEL(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field inline grow">
                <span>Only wells matching</span>
                <input value={spec.filter} placeholder="name, API, lease, operator, county, basin, formation" onChange={(e) => set({ filter: e.target.value })} />
              </label>
              <label className="field inline">
                <span>Sort by</span>
                <select
                  value={spec.sort?.col ?? ""}
                  onChange={(e) => set({ sort: e.target.value ? { col: e.target.value, desc: spec.sort?.desc ?? true } : null })}
                >
                  <option value="">As listed</option>
                  <option value="name">Name</option>
                  {spec.columns.map((id) => (
                    <option key={id} value={id}>
                      {COLUMNS.find((c) => c.id === id)?.label ?? spec.formulas.find((f) => `f:${f.id}` === id)?.name ?? id}
                    </option>
                  ))}
                </select>
              </label>
              {spec.sort && (
                <button type="button" onClick={() => set({ sort: spec.sort && { ...spec.sort, desc: !spec.sort.desc } })}>
                  {spec.sort.desc ? "Largest first" : "Smallest first"}
                </button>
              )}
            </div>
            <fieldset className="checks">
              <legend>Categories</legend>
              <label className="check">
                <input type="checkbox" checked={!spec.cats} onChange={() => set({ cats: spec.cats ? null : [...cats] })} />
                All reported
              </label>
              {cats.map((k) => (
                <label key={k} className="check">
                  <input
                    type="checkbox"
                    checked={!spec.cats || spec.cats.includes(k)}
                    onChange={() => {
                      const cur = spec.cats ?? [...cats];
                      set({ cats: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] });
                    }}
                  />
                  {k}
                </label>
              ))}
            </fieldset>
            {groups.map((g) => (
              <fieldset key={g} className="checks">
                <legend>{g}</legend>
                {COLUMNS.filter((c) => c.group === g).map((c) => (
                  <label key={c.id} className="check" title={c.wellOnly ? "Shown when rows are wells" : undefined}>
                    <input type="checkbox" checked={spec.columns.includes(c.id)} onChange={() => toggleCol(c.id)} />
                    {c.label}
                  </label>
                ))}
              </fieldset>
            ))}
            <fieldset className="checks formulas">
              <legend>Your formulas</legend>
              <p className="muted small">
                Use any column's id: {COLUMNS.filter((c) => c.kind !== "text").map((c) => c.id).join(", ")}. Functions: min, max,
                abs, round, sqrt, pow, if, safediv. Example: <code>pv10 / netBoe</code> or <code>capex / (netBoe / 1000)</code>.
              </p>
              {spec.formulas.map((f, i) => {
                const err = f.expression.trim() ? (validateMetric(f.expression, FIELD_IDS).error ?? null) : "Empty";
                const id = `f:${f.id}`;
                const upd = (patch: Partial<typeof f>) =>
                  set({ formulas: spec.formulas.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                return (
                  <div key={f.id} className="row">
                    <label className="check">
                      <input type="checkbox" checked={spec.columns.includes(id)} onChange={() => toggleCol(id)} />
                      show
                    </label>
                    <label className="field inline">
                      <span>Name</span>
                      <input value={f.name} onChange={(e) => upd({ name: e.target.value })} />
                    </label>
                    <label className="field inline grow">
                      <span>Formula</span>
                      <input value={f.expression} onChange={(e) => upd({ expression: e.target.value })} aria-invalid={!!err} />
                    </label>
                    <label className="field inline">
                      <span>Shown as</span>
                      <select value={f.kind} onChange={(e) => upd({ kind: e.target.value as Kind })}>
                        <option value="num">Number</option>
                        <option value="money">Money</option>
                        <option value="pct">Percent</option>
                        <option value="boe">BOE</option>
                        <option value="int">Whole number</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      className="link"
                      onClick={() => set({ formulas: spec.formulas.filter((_, j) => j !== i), columns: spec.columns.filter((x) => x !== id) })}
                    >
                      Remove
                    </button>
                    {err && <span className="warn small">{err}</span>}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  const id = newId();
                  set({
                    formulas: [...spec.formulas, { id, name: "New formula", expression: "netCf / netBoe", kind: "num" }],
                    columns: [...spec.columns, `f:${id}`],
                  });
                }}
              >
                Add a formula
              </button>
            </fieldset>
          </div>
          {built && (
            <>
              {built.errors.map((e) => (
                <p key={e} className="warn small">
                  {e}
                </p>
              ))}
              <ReportView book={book} table={built.table} onOpen={onOpen} />
            </>
          )}
        </>
      )}
    </section>
  );
}

// ---------- PHDWin's other reports, and report batches ----------

const READY_IDS: Record<string, string> = {
  "ready:summary": "Reserves summary",
  "ready:oneline": "One line per well",
  "ready:annual": "Cash flow by year",
  "ready:stdmeasure": "Standardized measure",
  "ready:assumptions": "Assumptions",
};
const itemLabel = (id: string) => READY_IDS[id] ?? MORE_REPORTS.find((m) => `more:${m.id}` === id)?.label ?? id;

/** Runs per scenario for the Scenario report: every named scenario (scenarios.ts), then each price deck. */
function deckRuns(book: Book, runs: Map<string, CaseRun>) {
  const start = addMonths(book.settings.asOf, 1);
  const named = scenariosOf(book);
  const sets =
    named.length > 1
      ? named.map((sc) => ({ name: sc.name, runs: evaluate(scenarioBook(book, sc, true)).runs }))
      : [{ name: "As run", runs }];
  for (const deck of book.settings.priceDecks ?? []) {
    const pts = deckPoints(deck, start);
    const m = new Map<string, CaseRun>();
    for (const c of book.cases) m.set(c.id, runOne(c, book.settings, { deck: pts }));
    sets.push({ name: `Deck: ${deck.name}`, runs: m });
  }
  return sets;
}

function tableFor(id: string, book: Book, runs: Map<string, CaseRun>, o: MoreOpts): ReportTable | null {
  switch (id) {
    case "ready:summary":
      return reservesSummary(book, runs);
    case "ready:oneline":
      return oneLinePerWell(book, runs);
    case "ready:annual":
      return annualCashFlow(book, runs, { by: "year" });
    case "ready:stdmeasure":
      return standardizedMeasure(book);
    case "ready:assumptions":
      return assumptions(book);
  }
  const m = id.startsWith("more:") ? (id.slice(5) as MoreId) : null;
  if (!m) return null;
  return buildMore(m, book, runs, m === "scenarios" ? { ...o, scenarioRuns: deckRuns(book, runs) } : o);
}

const PIE_COLORS = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)", "#8a8f98", "#b0b4ba"];
function Pie({ t }: { t: ReportTable }) {
  const rows = t.rows.filter((r) => Number(r.pvShare) > 0);
  if (!rows.length) return null;
  let a = -Math.PI / 2;
  const R = 90;
  return (
    <figure className="chart pie">
      <svg viewBox="0 0 420 200" role="img" aria-label="Share of PV10">
        {rows.map((r, i) => {
          const f = Number(r.pvShare);
          const a2 = a + f * Math.PI * 2;
          const big = f > 0.5 ? 1 : 0;
          const d =
            f >= 0.9999
              ? `M100,${100 - R}A${R},${R} 0 1 1 99.99,${100 - R}Z`
              : `M100,100L${100 + R * Math.cos(a)},${100 + R * Math.sin(a)}A${R},${R} 0 ${big} 1 ${100 + R * Math.cos(a2)},${100 + R * Math.sin(a2)}Z`;
          a = a2;
          return (
            <path key={i} d={d} fill={PIE_COLORS[i % PIE_COLORS.length]} stroke="var(--panel, #fff)" strokeWidth={1}>
              <title>{`${r.slice}: ${(f * 100).toFixed(1)}%`}</title>
            </path>
          );
        })}
        {rows.slice(0, 8).map((r, i) => (
          <g key={`l${i}`}>
            <rect x={215} y={20 + i * 20} width={12} height={12} fill={PIE_COLORS[i % PIE_COLORS.length]} />
            <text x={233} y={30 + i * 20} className="tick">
              {`${r.slice} ${(Number(r.pvShare) * 100).toFixed(1)}%`}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="muted small">Share of PV10</figcaption>
    </figure>
  );
}

function MoreReports({ book, setBook, runs, onOpen }: Props) {
  const d = getDisplay();
  const [id, setId] = useState<MoreId>("waterfall");
  const [o, setO] = useState<MoreOpts>({ by: "category", capitalBy: "year", bins: 10, loan: { principal: 1_000_000, ratePct: 8, share: 0.7 }, basis: null });
  const t = useMemo(() => tableFor(`more:${id}`, book, runs, o), [id, book, runs, o]);
  const batches = book.reportBatches ?? [];
  const [batchId, setBatchId] = useState<string>(batches[0]?.id ?? "");
  const batch = batches.find((b) => b.id === batchId) ?? null;
  const [printAll, setPrintAll] = useState<ReportTable[] | null>(null);
  const bookings = book.bookings ?? [];
  const putBatch = (b: ReportBatch) => setBook((x) => ({ ...x, reportBatches: [...(x.reportBatches ?? []).filter((y) => y.id !== b.id), b] }));
  const allItems = [...Object.keys(READY_IDS), ...MORE_REPORTS.map((m) => `more:${m.id}`)];
  const runBatch = (b: ReportBatch, how: "xlsx" | "print") => {
    const tables = b.items.map((i) => tableFor(i, book, runs, o)).filter((x): x is ReportTable => !!x);
    if (how === "print") return setPrintAll(tables);
    download(`${slug(b.name)}-${book.settings.asOf}.xlsx`, xlsx(tables.map((x) => tableSheet(x, d, brandLines(book)))), XLSX_MIME);
  };
  const lo = o.loan ?? { principal: 1_000_000, ratePct: 8, share: 0.7 };
  return (
    <>
      <section className="panel noprint">
        <h2>More reports</h2>
        <div className="cards">
          {MORE_REPORTS.map((m) => (
            <button key={m.id} type="button" className={`card${id === m.id ? " on" : ""}`} onClick={() => setId(m.id)} aria-pressed={id === m.id}>
              <b>{m.label}</b>
              <small>{m.what}</small>
            </button>
          ))}
        </div>
        <div className="row">
          {id === "shares" && (
            <label className="field inline">
              <span>Split by</span>
              <select value={o.by} onChange={(e) => setO({ ...o, by: e.target.value as MoreOpts["by"] })}>
                {GROUP_FIELDS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {id === "capital" && (
            <label className="field inline">
              <span>By</span>
              <select value={o.capitalBy} onChange={(e) => setO({ ...o, capitalBy: e.target.value as "year" | "month" })}>
                <option value="year">Year</option>
                <option value="month">Month</option>
              </select>
            </label>
          )}
          {id === "histogram" && (
            <label className="field inline">
              <span>Ranges</span>
              <input type="number" min={3} max={30} value={o.bins} onChange={(e) => setO({ ...o, bins: Math.max(3, Math.min(30, Number(e.target.value) || 10)) })} />
            </label>
          )}
          {id === "loan" && (
            <>
              <label className="field inline">
                <span>Loan amount</span>
                <input type="number" value={lo.principal} onChange={(e) => setO({ ...o, loan: { ...lo, principal: Number(e.target.value) || 0 } })} />
              </label>
              <label className="field inline">
                <span>Interest, %/yr</span>
                <input type="number" step={0.25} value={lo.ratePct} onChange={(e) => setO({ ...o, loan: { ...lo, ratePct: Number(e.target.value) || 0 } })} />
              </label>
              <label className="field inline">
                <span>Share of cash flow paid, %</span>
                <input type="number" value={Math.round(lo.share * 100)} onChange={(e) => setO({ ...o, loan: { ...lo, share: Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100 } })} />
              </label>
            </>
          )}
          {id === "depletion" && (
            <label className="field inline">
              <span>Cost basis (blank: each well's tangible capital)</span>
              <input type="number" value={o.basis ?? ""} onChange={(e) => setO({ ...o, basis: e.target.value === "" ? null : Number(e.target.value) })} />
            </label>
          )}
          {(id === "variance" || id === "migration") && (
            <label className="field inline">
              <span>Compared with booking</span>
              <select value={o.bookingId ?? ""} onChange={(e) => setO({ ...o, bookingId: e.target.value || null })}>
                <option value="">The latest</option>
                {bookings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.asOf})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>
      {id === "shares" && t && <Pie t={t} />}
      {t && <ReportView book={book} table={t} onOpen={onOpen} />}

      <section className="panel noprint">
        <h2>Report batches</h2>
        <p className="muted small">A batch runs a saved set of reports together: one Excel workbook with a sheet each, or all of them on screen to print.</p>
        <div className="row">
          <select value={batchId} onChange={(e) => setBatchId(e.target.value)} aria-label="Batch">
            <option value="">Pick a batch…</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.items.length})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              const name = prompt("Name of the new batch", "Year-end package");
              if (!name?.trim()) return;
              const b = { id: newId(), name: name.trim(), items: ["ready:summary", "ready:oneline", "more:waterfall", "more:capital"] };
              putBatch(b);
              setBatchId(b.id);
            }}
          >
            New batch
          </button>
          {batch && (
            <>
              <button type="button" className="primary" onClick={() => runBatch(batch, "xlsx")} disabled={!batch.items.length}>
                Run to Excel
              </button>
              <button type="button" onClick={() => runBatch(batch, "print")} disabled={!batch.items.length}>
                Show all to print
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (!confirm(`Delete the batch ${batch.name}?`)) return;
                  setBook((x) => ({ ...x, reportBatches: (x.reportBatches ?? []).filter((y) => y.id !== batch.id) }));
                  setBatchId("");
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
        {batch && (
          <ul className="checks cols3">
            {allItems.map((i) => (
              <li key={i}>
                <label>
                  <input
                    type="checkbox"
                    checked={batch.items.includes(i)}
                    onChange={(e) => putBatch({ ...batch, items: e.target.checked ? [...batch.items, i] : batch.items.filter((x) => x !== i) })}
                  />
                  {itemLabel(i)}
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>
      {printAll && (
        <section className="printall">
          <div className="row noprint">
            <b>{printAll.length} reports</b>
            <button type="button" onClick={() => window.print()}>
              Print or save as PDF
            </button>
            <button type="button" className="link" onClick={() => setPrintAll(null)}>
              Close
            </button>
          </div>
          {printAll.map((x, i) => (
            <div key={i} className="pagebreak">
              <ReportView book={book} table={x} onOpen={onOpen} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}

/** The graph beside the Combo graph report: the well clicked in the list. */
function ComboGraphPane({ book, runs, id, onOpen }: { book: Book; runs: Map<string, CaseRun>; id: string | null; onOpen: (id: string) => void }) {
  const c = id ? book.cases.find((x) => x.id === id) : null;
  if (!c) return <section className="panel muted">Click a well's name in the list to see its graph.</section>;
  const run = runs.get(c.id);
  const { history, forecast } = declineSeries(c, run);
  return (
    <section className="panel combopane">
      <h2>
        <button type="button" className="link" onClick={() => onOpen(c.id)} title="Open the well">
          {c.name}
        </button>
      </h2>
      <DeclineChart history={history} forecast={forecast} />
      {run?.econ && (
        <p className="small">
          Net {boe(run.econ.net.boe)} · PV10 {usd(run.econ.pv["10"] ?? 0)} · life {Math.round(run.econ.lifeMonths / 12)} years
        </p>
      )}
    </section>
  );
}
