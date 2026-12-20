import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { dropSection, patchForVersion, SECTION_LABEL, SECTIONS, versionFor, viewWell } from "../qualifiers.ts";
import { SegmentGraph } from "./SegmentGraph.tsx";
import { fitDuong, fitSedm, logLogSlope, type ModelFit, parseRates, ratePoints, segmentFromFit } from "../forecasttools.ts";
import { fieldFromLease } from "../org.ts";
import { type Zone, wellOf, zoneReady, zonesBelow } from "../zones.ts";
import { type CurveEdit, MoneyChart, type Overlay } from "../charts.tsx";
import { LayoutSwitch, WellGraphs } from "./WellGraphs.tsx";
import { fromStart } from "../curveedit.ts";
import {
  addMonths,
  type ArpsForm,
  daysInMonth,
  type ArpsParams,
  arpsOf,
  DEFAULT_ECON_LIMIT,
  DEFAULT_INCOME_TAX,
  IRR_CEILING,
  isSegmented,
  type Market,
  type CostStep,
  type MarketStep,
  type PriceStep,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABEL,
  type ResourceCategory,
  resourceClass,
  type Segment,
  type SegmentedStream,
  type StreamModel,
  type Trend,
  FORECAST_HORIZON_MONTHS,
} from "../engine/engine.ts";
import { STATE_SEVERANCE } from "../engine/severance.ts";
import { StreamsEditor } from "./TaxModels.tsx";
import { ChildPanel, RiskTreePanel } from "./ProspectTools.tsx";
import { PopOut } from "./PopOut.tsx";
import type { LinkKind } from "../prospects.ts";
import {
  boe,
  boeUnit,
  currencySymbol,
  getDisplay,
  oil,
  pct,
  priceFromDisplay,
  priceToDisplay,
  type PriceKind,
  priceUnit,
  rateUnit,
  usd,
  volumeScale,
} from "../format.ts";
import { annualCashFlow } from "../reports.ts";
import {
  type Book,
  type CaseRun,
  declineSeries,
  INTEREST_LABEL,
  type Interest,
  REVERSION_LABEL,
  type Reversion,
  isCostFree,
  type StreamMethod,
  type WellCase,
  type WellEcon,
  type WellForecast,
  areaFor,
  marketFor,
  runOne,
  type Investment,
} from "../workbench.ts";
import { EconLimitFields } from "./EconLimitFields.tsx";
import { ReportView } from "./Reports.tsx";
import { ProjectsTab } from "./WellProjects.tsx";
import { MARKET_BLANK, MARKET_FIELDS } from "./Settings.tsx";
import { LocationPanel } from "./WellLocation.tsx";
import { UnitPanel } from "./UnitPanel.tsx";
import { DailyPanel, GraphNotesPanel, IdCodesPanel, MemoPanel, TestsPanel, WellborePanel } from "./CaseForms.tsx";
import { fillTitle } from "../casedata.ts";
import { nriWarning } from "../casedata.ts";
import { graphPrefs, intangibleFor, investCatsOf, subcategoriesOf, subscribeGraphPrefs } from "../prefs.ts";
import { gelRuns, membersOf, runsAsMembers, unitStatus } from "../units.ts";
import { withStart } from "../wells.ts";
import type { GraphAnnot } from "../charts.tsx";

type Tab = "forecast" | "facts" | "interest" | "costs" | "overtime" | "projects" | "cashflow" | "history";
const TABS: [Tab, string][] = [
  ["forecast", "Forecast"],
  ["interest", "Category and interest"],
  ["costs", "Costs, prices and taxes"],
  ["overtime", "Changes over time"],
  ["projects", "Projects"],
  ["cashflow", "Cash flow"],
  ["history", "Production history"],
  ["facts", "Well facts"],
];

export function NumberField({
  label,
  value,
  onChange,
  placeholder,
  step = "any",
  hint,
}: {
  label: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  placeholder?: string;
  step?: string;
  hint?: string;
}) {
  // While typing, the box shows what was typed: a value shown rounded (a percent to 2 places) would otherwise
  // round the number under the cursor. The full value typed is what is saved.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        step={step}
        placeholder={placeholder}
        title={hint}
        value={draft ?? (value == null || Number.isNaN(value) ? "" : value)}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(e.target.value === "" ? null : Number(e.target.value));
        }}
        onBlur={() => setDraft(null)}
      />
    </label>
  );
}
function TextField({ label, value, onChange, placeholder, list }: { label: string; value: string | undefined | null; onChange: (v: string) => void; placeholder?: string; list?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input value={value ?? ""} placeholder={placeholder} list={list} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
/** A decline (fraction per year) shown and typed as a percent. */
const toPct = (v: number | undefined | null) => (v == null ? null : r2(v * 100));
const fromPct = (v: number | null) => (v == null ? null : v / 100);

export function WellDetail({
  book,
  c,
  run,
  back,
  backLabel,
  save,
  remove,
  copy,
  position,
  openWell,
  addZoneHere,
  addChild,
}: {
  book: Book;
  c: WellCase;
  run: CaseRun | undefined;
  position?: { at: number; of: number; prev: () => void; next: () => void; prevName: string; nextName: string };
  back: () => void;
  /** What "back" returns to, e.g. "Spraberry Trend"; all wells when not given. */
  backLabel?: string;
  openWell?: (id: string) => void;
  addZoneHere?: () => void;
  /** Make an incremental child case of this one, with the kinds of data kept linked. */
  addChild?: (linked: LinkKind[]) => void;
  save: (c: WellCase) => void;
  remove: () => void;
  copy: () => void;
}) {
  // While the forms float in their own window, the next case opens on the same section.
  const [tab, setTabState] = useState<Tab>(() => (floatingForms ? floatingTab : "forecast"));
  const setTab = (t: Tab) => {
    floatingTab = t;
    setTabState(t);
  };
  // Which version of the inputs is being edited ("" = the base inputs); see qualifiers.ts.
  const [editing, setEditing] = useState("");
  // Other cases and other versions of this one drawn on the same graphs (PHDWin's related cases and qualifiers).
  const [compare, setCompare] = useState<string[]>([]);
  const gp = useSyncExternalStore(subscribeGraphPrefs, graphPrefs);
  const overlays = useMemo(() => {
    const out = overlaysFor(book, c, compare);
    // With "cut at the economic limit" off, the forecast carries on past the limit as a dotted line.
    if (!gp.cutAtLimit && !c.unit) {
      const lim = runOne(c, { ...book.settings, econLimit: { ...(book.settings.econLimit ?? {}), mode: "none" } });
      const last = run?.econ?.lastMonth;
      const past = declineSeries(c, lim, FORECAST_HORIZON_MONTHS).forecast.filter((p) => !last || p.month >= last);
      if (past.length > 1) out.push({ label: "Past the economic limit", history: [], forecast: past });
    }
    return out;
  }, [book, c, compare, gp.cutAtLimit, run]);
  const well = c;
  const versionRun = useMemo(
    () => (editing ? runOne(viewWell(well, editing), { ...book.settings, qualifiers: null }) : null),
    [editing, well, book.settings],
  );
  // While a version is edited, the tabs show and change it; the run and graph show that version too.
  c = editing ? viewWell(well, editing) : well;
  if (versionRun) run = versionRun;
  const econ = run?.econ;
  const set = (patch: Partial<WellCase>) => save({ ...well, ...patchForVersion(well, editing, patch) });
  // A well with behind-pipe zones is drawn whole: the producing zone's history, then every zone's forecast added up.
  const top = wellOf(book, c);
  const chain = [top, ...zonesBelow(book, top.id)];
  // A group run as its members (GEL, income tax) has no curve of its own: draw its members added up.
  const memberGroup = !!c.unit && (runsAsMembers(c.unit.type) || c.unit.type === "sumPlot");
  const { history, forecast } = memberGroup
    ? groupSeries(book, membersOf(book, c.unit!))
    : chain.length > 1
      ? wellSeries(book, chain)
      : declineSeries(c, run, FORECAST_HORIZON_MONTHS);
  const edit = memberGroup
    ? { ...curveEdit(c, run, set, false), off: "This group draws its members added up; open a member to adjust its forecast." }
    : curveEdit(c, run, set, chain.length > 1);
  const tabShown: Tab = memberGroup ? "facts" : tab;
  // The forms can float in a window of their own (one per open case), live on the same project.
  // It stays floating from case to case until brought back or closed.
  const [popped, setPoppedState] = useState(() => floatingForms);
  const setPopped = (f: boolean | ((x: boolean) => boolean)) =>
    setPoppedState((x) => {
      const next = typeof f === "function" ? f(x) : f;
      floatingForms = next;
      return next;
    });
  // What the graph shows besides the curves: titles, report date, economic limit, tests, notes and lines.
  const fill = { name: c.name, field: c.field, lease: c.lease, operator: c.operator, county: c.county, state: c.state, asOf: book.settings.asOf };
  const gTitles = c.graph?.titles ?? { top: ["{name}", "{field} · {county}, {state}"], bottom: [] };
  const annot: GraphAnnot = {
    titles: { top: gTitles.top.map((t) => fillTitle(t, fill).replace(/^[\s·,]+|[\s·,]+$/g, "")), bottom: gTitles.bottom.map((t) => fillTitle(t, fill)) },
    reportMonth: book.settings.asOf,
    eclMonth: econ?.lastMonth ?? null,
    tests: (c.tests ?? []).map((t) => ({ month: t.date.slice(0, 7), oil: t.oil, gas: t.gas, water: t.water })),
    notes: c.graph?.notes,
    refs: c.graph?.refs,
    watermark: c.unit && unitStatus(book, c) !== "compiled" ? "Unresolved" : null,
  };
  // A gas well's first graph runs along cumulative gas; an oil well's along cumulative oil.
  const gasWell = econ ? econ.eur.gas / 6 > econ.eur.oil : (c.forecast?.gas ?? null) != null && !(c.forecast?.oil ?? null);
  // [ and ] step through the wells, Esc goes back to the list (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector(".palette")) return;
      if (e.key === "[" && position) position.prev();
      else if (e.key === "]" && position) position.next();
      else if (e.key === "Escape") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [position, back]);
  return (
    <>
      <section className="wellribbon" aria-label="This well">
        <div className="ribbonrow">
          <button type="button" className="link" onClick={back} title="Back to the list (Esc)">
            ← {backLabel ?? "All wells"}
          </button>
          <h1>{c.name}</h1>
          <p className="meta">
            {[c.api, c.lease, c.operator, c.county && `${c.county} ${c.state ?? ""}`, c.basin, c.formation, c.typeCurveName && `Type curve: ${c.typeCurveName}`, c.source]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <span className="grow" />
          {position && position.of > 1 && (
            <div className="stepper">
              <button type="button" onClick={position.prev} title={`${position.prevName} ( [ )`}>
                ‹ Previous
              </button>
              <span className="small">
                {position.at} of {position.of}
              </span>
              <button type="button" onClick={position.next} title={`${position.nextName} ( ] )`}>
                Next ›
              </button>
            </div>
          )}
        </div>
        <div className="ribbongroups">
          <RibbonGroup caption="Forecast">
            {(["oil", "gas", "water"] as const).map((k) => {
              const p = edit.params[k];
              const fc = c.forecast?.[k];
              return (
                <div key={k} className={`rstream ${k}`}>
                  <b>{k === "oil" ? "Oil" : k === "gas" ? "Gas" : "Water"}</b>
                  {p ? (
                    <span>
                      qi {(p.qi * (k === "gas" ? volumeScale("gas", getDisplay()) : volumeScale("oil", getDisplay()))).toFixed(1)} · Di {(p.di * 100).toFixed(1)}% · b {p.b.toFixed(2)}
                    </span>
                  ) : (
                    <span className="dim">{fc === "segments" ? "segments" : fc === "ratio" ? "ratio" : "no decline"}</span>
                  )}
                </div>
              );
            })}
          </RibbonGroup>
          {econ && (
            <RibbonGroup caption="Value">
              <div className="rkpi">
                <span>Net {boeUnit(getDisplay())}</span>
                <b>{boe(econ.net.boe)}</b>
              </div>
              <div className="rkpi">
                <span>PV10</span>
                <b>{usd(econ.pv["10"] ?? 0)}</b>
              </div>
              <div className="rkpi">
                <span>Return (IRR)</span>
                <b>{econ.irr == null || econ.irr >= IRR_CEILING ? "n/a" : pct(econ.irr)}</b>
              </div>
              <div className="rkpi">
                <span>EUR oil</span>
                <b>{oil(econ.eur.oil)}</b>
              </div>
            </RibbonGroup>
          )}
          <RibbonGroup caption="Graphs">
            <LayoutSwitch />
          </RibbonGroup>
        </div>
      </section>

      {run?.error && <p className="warn panel">{run.error}</p>}

      {c.unit && <UnitPanel book={book} c={c} set={set} openWell={openWell} />}
      {!c.unit && <ZoneStrip book={book} c={c} openWell={openWell} addZoneHere={addZoneHere} />}
      {c.zone && <ZoneSettings book={book} c={c} set={set} />}

      <section className="panel">
        <CompareBar book={book} c={c} value={compare} onChange={setCompare} />
        <WellGraphs name={c.name} series={{ history, forecast }} edit={edit} gasWell={gasWell} annot={annot} overlays={overlays} />
        {run?.forecast?.notes.length ? (
          <ul className="notes">
            {run.forecast.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
            {econ?.limitReason && <li>Economic limit: {econ.limitReason}</li>}
            {econ?.reversionMonth && <li>Interest changes in {econ.reversionMonth}.</li>}
            {econ?.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        ) : null}
      </section>

      {econ && econ.rows.length > 0 && (
        <details className="panel">
          <summary>Revenue and expense by year</summary>
          <MoneyChart rows={econ.rows} />
        </details>
      )}

      <GraphNotesPanel c={c} set={set} />

      <VersionBar book={book} well={well} editing={editing} setEditing={setEditing} save={save} />

      <FormsHost popped={popped} title={`${c.name}: ${TABS.find(([k]) => k === tabShown)?.[1] ?? ""}`} unpop={() => setPopped(false)}>
      <nav className="subtabs" aria-label="Well sections">
        {TABS.filter(([k]) => !memberGroup || k === "facts").map(([k, label]) => (
          <button key={k} type="button" className={tabShown === k ? "on" : ""} aria-current={tabShown === k ? "page" : undefined} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
        <span className="grow" />
        <button
          type="button"
          onClick={() => setPopped((x) => !x)}
          title={popped ? "Put the forms back on this page" : "Open the forms in a window of their own, beside the graphs (PHDWin's floating forms)"}
        >
          {popped ? "Bring the forms back" : "Forms in their own window"}
        </button>
        <button type="button" onClick={copy} title="A copy with a new id, for an offset location">
          Copy well
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => {
            if (confirm(`Delete ${c.name}? This cannot be undone (back up the book first if unsure).`)) remove();
          }}
        >
          Delete well
        </button>
      </nav>

      {memberGroup && (
        <p className="muted small panel">
          {c.unit?.type === "sumPlot"
            ? "A sum plot draws its members added up. Their forecasts, costs and interests are set on each member: open one to change it."
            : "This group runs as its members: their forecasts, costs and interests are set on each member, and the group panel above sets the shared limit. Open a member to change it."}
        </p>
      )}
      {tabShown === "forecast" && <ForecastTab c={c} run={run} set={set} />}
      {tabShown === "facts" && <FactsTab book={book} c={c} set={set} />}
      {tabShown === "interest" && (
        <>
          <InterestTab c={c} set={set} mode={book.settings.mode} subs={subcategoriesOf(book)} />
          <ChildPanel book={book} c={c} set={set} addChild={addChild} openWell={openWell} />
          <RiskTreePanel c={c} set={set} />
        </>
      )}
      {tabShown === "costs" && <CostsTab book={book} c={c} set={set} />}
      {tabShown === "overtime" && <OverTimeTab book={book} c={c} set={set} />}
      {tabShown === "projects" && <ProjectsTab book={book} c={c} set={set} />}
      {tabShown === "cashflow" && <CashFlowTab book={book} c={c} run={run} />}
      {tabShown === "history" && (
        <>
          <HistoryTab c={c} set={set} />
          <TestsPanel c={c} set={set} />
          <DailyPanel c={c} set={set} />
        </>
      )}
      </FormsHost>
    </>
  );
}

let floatingForms = false;
let floatingTab: Tab = "forecast";

/** The case's forms on the page, or in a window of their own with a note left on the page. */
function FormsHost({ popped, title, unpop, children }: { popped: boolean; title: string; unpop: () => void; children: ReactNode }) {
  if (!popped) return <>{children}</>;
  return (
    <>
      <p className="panel row">
        The forms are open in their own window.
        <button type="button" onClick={unpop}>
          Bring them back
        </button>
      </p>
      <PopOut title={title} name="case-forms" onClose={unpop} keep={() => floatingForms}>
        <div className="popforms">{children}</div>
      </PopOut>
    </>
  );
}

/** A labelled group of the well's ribbon, the caption underneath like a desktop ribbon. */
function RibbonGroup({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="rgroup">
      <div className="rbody">{children}</div>
      <div className="rcap">{caption}</div>
    </div>
  );
}

/** Pick which version of the well's inputs to edit, see what it holds, and what the project runs. */
function VersionBar({
  book,
  well,
  editing,
  setEditing,
  save,
}: {
  book: Book;
  well: WellCase;
  editing: string;
  setEditing: (q: string) => void;
  save: (c: WellCase) => void;
}) {
  const [adding, setAdding] = useState("");
  const names = [...new Set([...(book.settings.qualifiers?.names ?? []), ...Object.keys(well.versions ?? {})])];
  const mine = editing ? well.versions?.[editing] ?? {} : {};
  const runsOn = SECTIONS.map((s) => [s, versionFor(well, s, book.settings.qualifiers)] as const);
  const usesVersions = runsOn.some(([, q]) => q);
  if (!names.length && !editing)
    return (
      <div className="versionbar muted small">
        Inputs: base.{" "}
        <AddVersion value={adding} onChange={setAdding} onAdd={(n) => (setEditing(n), setAdding(""))} />
      </div>
    );
  return (
    <section className={`panel versionbar${editing ? " editing" : ""}`}>
      <div className="row">
        <label className="field inline">
          <span>Editing</span>
          <select value={editing} onChange={(e) => setEditing(e.target.value)}>
            <option value="">Base inputs</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
                {well.versions?.[n] ? ` (has ${Object.keys(well.versions[n]).length} of 4 sections)` : " (nothing changed yet)"}
              </option>
            ))}
          </select>
        </label>
        <AddVersion value={adding} onChange={setAdding} onAdd={(n) => (setEditing(n), setAdding(""))} />
        <span className="muted small grow">
          {usesVersions
            ? `The project runs this well on ${runsOn.map(([s, q]) => `${SECTION_LABEL[s].toLowerCase()} ${q || "base"}`).join(", ")}.`
            : "The project runs the base inputs."}
        </span>
      </div>
      {editing && (
        <p className="small">
          Changes go into <strong>{editing}</strong>; the base stays as it is. The first change to a section copies that section here.{" "}
          {SECTIONS.filter((s) => mine[s]).map((s) => (
            <span key={s} className="chip">
              {SECTION_LABEL[s]}{" "}
              <button type="button" className="link" title="Remove this section from the version, so it falls back to the base" onClick={() => save({ ...well, ...dropSection(well, editing, s) })}>
                ✕
              </button>
            </span>
          ))}
          {!SECTIONS.some((s) => mine[s]) && <span className="muted">Nothing changed in this version yet.</span>}
        </p>
      )}
    </section>
  );
}

function AddVersion({ value, onChange, onAdd }: { value: string; onChange: (v: string) => void; onAdd: (name: string) => void }) {
  const name = value.trim();
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (name) onAdd(name);
      }}
    >
      <input aria-label="New version name" placeholder="New version, e.g. YE 2026" value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="submit" disabled={!name}>
        Add version
      </button>
    </form>
  );
}

// ---------- forecast ----------

const fitted = (s: StreamModel | null | undefined): (ArpsParams & { r2?: number; months?: number; shift?: number }) | null => {
  if (!s || isSegmented(s)) return null;
  const a = arpsOf(s);
  return a.refused ? null : a;
};

type Stream = "oil" | "gas" | "water";
/** Twelve significant figures: drops float noise, keeps every digit that means anything. */
const sig12 = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : x);

/** A stream's Arps numbers from the forecast start: what the graph drags and what "by hand" starts from. */
const fromForecastStart = (run: CaseRun | undefined, stream: Stream): ArpsParams | null => {
  const fit = fitted(run?.forecast?.[stream]);
  if (!fit) return null;
  return fromStart(fit, (run?.forecast?.tStart ?? 0) - (fit.shift ?? 0));
};

/** What the decline graph may drag: oil, gas and water when each is a fit or set by hand (not segments or a ratio).
 * A drop saves the stream as "by hand" with the new numbers. */
function curveEdit(c: WellCase, run: CaseRun | undefined, set: (p: Partial<WellCase>) => void, zones: boolean): CurveEdit {
  const f: WellForecast = c.forecast ?? {};
  const pick = (s: Stream): ArpsParams | null => {
    if (f[s] === "segments" || f[s] === "ratio") return null;
    if (s === "water") return f.water === "manual" && f.waterManual ? f.waterManual : fromForecastStart(run, s);
    return fromForecastStart(run, s);
  };
  return {
    off: zones ? "This graph adds up every zone, so open a zone to drag its forecast." : run?.forecast ? undefined : "Run the forecast first.",
    params: { oil: pick("oil"), gas: pick("gas"), water: pick("water") },
    commit: (s, p) => {
      // Full precision, as PHDWin keeps it: rounding here moved the forecast a little on every edit.
      const v = { qi: sig12(p.qi), di: sig12(p.di), b: sig12(p.b), dmin: sig12(p.dmin) };
      if (s === "water") set({ forecast: { ...f, water: "manual", waterManual: v } });
      else set({ forecast: { ...f, [s]: "manual" }, [s === "oil" ? "oilOverride" : "gasOverride"]: v });
    },
  };
}

function ForecastTab({ c, run, set }: { c: WellCase; run: CaseRun | undefined; set: (p: Partial<WellCase>) => void }) {
  const f: WellForecast = c.forecast ?? {};
  const setF = (patch: Partial<WellForecast>) => set({ forecast: { ...f, ...patch } });
  const undeveloped = !c.history.some((h) => h.oil > 0 || h.gas > 0);
  return (
    <>
      {!undeveloped && (
        <section className="panel">
          <h2>How the fit is done</h2>
          <div className="row">
            <label className="field inline">
              <span>Decline shape</span>
              <select value={f.form ?? ""} onChange={(e) => setF({ form: (e.target.value || null) as ArpsForm | null })}>
                <option value="">Let the fit choose (hyperbolic, b fitted)</option>
                <option value="exponential">Exponential (b = 0)</option>
                <option value="hyperbolic">Hyperbolic</option>
                <option value="harmonic">Harmonic (b = 1)</option>
              </select>
            </label>
            <label className="field inline">
              <span>Fit from (after a workover or choke change)</span>
              <input type="month" value={f.fitFrom ?? ""} onChange={(e) => setF({ fitFrom: e.target.value || null })} />
            </label>
            <p className="muted small grow">
              Every stream with "Fitted to history" refits when these change. Months before "fit from" stay as history but are not
              used.
            </p>
          </div>
        </section>
      )}
      <div className="three">
        <StreamCard c={c} run={run} set={set} stream="oil" />
        <StreamCard c={c} run={run} set={set} stream="gas" />
        <StreamCard c={c} run={run} set={set} stream="water" />
      </div>
      <section className="panel">
        <h2>NGL yield</h2>
        <p className="muted small">Barrels of NGL per million cubic feet of gas; blank uses the book's yield from Settings.</p>
        <TrendEditor
          unit="bbl/MMcf"
          trend={f.ratios?.nglYield ?? null}
          onChange={(t) => setF({ ratios: { ...(f.ratios ?? {}), nglYield: t } })}
        />
      </section>
    </>
  );
}

const METHOD_LABEL: Record<StreamMethod, string> = {
  fit: "Fitted to history",
  manual: "Set by hand",
  segments: "Segments (flat, ramp, decline…)",
  ratio: "Ratio to oil",
};

function StreamCard({ c, run, set, stream }: { c: WellCase; run: CaseRun | undefined; set: (p: Partial<WellCase>) => void; stream: Stream }) {
  const d = getDisplay();
  const f: WellForecast = c.forecast ?? {};
  const undeveloped = !c.history.some((h) => h.oil > 0 || h.gas > 0);
  const override = stream === "oil" ? c.oilOverride : stream === "gas" ? c.gasOverride : null;
  const stored = f[stream];
  const method: StreamMethod = stored ?? (override && Object.keys(override).length ? "manual" : "fit");
  const k = volumeScale(stream === "gas" ? "gas" : "oil", d);
  const unit = rateUnit(stream === "gas" ? "gas" : "oil", d);
  const model = run?.forecast?.[stream] ?? null;
  const fit = fitted(model);
  const start = fromForecastStart(run, stream);
  const setF = (patch: Partial<WellForecast>) => set({ forecast: { ...f, ...patch } });
  const options: StreamMethod[] =
    stream === "oil" ? ["fit", "manual", "segments"] : stream === "gas" ? ["fit", "manual", "segments", "ratio"] : ["fit", "manual", "segments", "ratio"];
  const title = { oil: "Oil", gas: "Gas", water: "Water" }[stream];
  const tcStream = stream === "water" ? null : c.typeCurve?.[stream];

  const choose = (m: StreamMethod) => {
    const patch: Partial<WellCase> = { forecast: { ...f, [stream]: m } };
    // Switching to "by hand" starts from the fitted numbers, so nothing jumps.
    if (m === "manual" && start && stream !== "water" && !override)
      patch[stream === "oil" ? "oilOverride" : "gasOverride"] = { qi: sig12(start.qi), di: sig12(start.di), b: sig12(start.b), dmin: sig12(start.dmin) };
    if (m === "manual" && stream === "water" && !f.waterManual)
      patch.forecast = { ...f, water: m, waterManual: start ? { qi: sig12(start.qi), di: sig12(start.di), b: sig12(start.b), dmin: sig12(start.dmin) } : { qi: 100, di: 0.5, b: 0.8, dmin: 0.06 } };
    if (m === "segments" && !f.segments?.[stream]?.segments.length) {
      const q0 = fit?.qi ?? tcStream?.qi ?? 100;
      patch.forecast = {
        ...(patch.forecast ?? f),
        [stream]: m,
        segments: { ...(f.segments ?? {}), [stream]: { segments: [{ kind: "flat", months: 6, qi: r2(q0) }, { kind: "arps", di: 0.6, b: 0.9, dmin: 0.07 }] } },
      };
    }
    if (m === "ratio" && !f.ratios?.[stream === "gas" ? "gor" : "wor"]?.length) {
      const h = c.history.slice(-6);
      const o = h.reduce((a, x) => a + x.oil, 0);
      const v = h.reduce((a, x) => a + (stream === "gas" ? x.gas : (x.water ?? 0)), 0);
      // GOR in scf per barrel (the engine's unit); WOR in barrels per barrel.
      const ratio = o > 0 ? (stream === "gas" ? Math.round((v / o) * 1000) : r2(v / o)) : stream === "gas" ? 2000 : 1;
      patch.forecast = { ...(patch.forecast ?? f), [stream]: m, ratios: { ...(f.ratios ?? {}), [stream === "gas" ? "gor" : "wor"]: [{ value: ratio }] } };
    }
    set(patch);
  };

  const arpsFields = (p: Partial<ArpsParams> | null | undefined, base: ArpsParams | null, onSet: (key: keyof ArpsParams, v: number | null) => void) => (
    <>
      <NumberField label={`Initial rate qi, ${unit}`} value={p?.qi != null ? r2(p.qi * k) : base ? r2(base.qi * k) : null} onChange={(v) => onSet("qi", v == null ? null : v / k)} />
      <NumberField label="Initial decline Di, % a year (nominal)" value={toPct(p?.di ?? base?.di)} onChange={(v) => onSet("di", fromPct(v))} />
      <NumberField
        label="or effective, % a year (tangent, as PHDWin)"
        hint="1 − e^(−Di): the share of the rate lost in the first year. PHDWin's decline input."
        value={(() => {
          const di = p?.di ?? base?.di;
          return di == null ? null : Math.round((1 - Math.exp(-di)) * 1e6) / 1e4;
        })()}
        onChange={(v) => onSet("di", v == null ? null : -Math.log(1 - Math.min(99.9999, Math.max(0, v)) / 100))}
      />
      <NumberField label="b-factor (0 exponential, 1 harmonic)" value={p?.b ?? (base ? r4(base.b) : null)} onChange={(v) => onSet("b", v)} />
      <NumberField label="Terminal decline, % a year" value={toPct(p?.dmin ?? base?.dmin)} onChange={(v) => onSet("dmin", fromPct(v))} />
    </>
  );

  return (
    <section className="panel">
      <h2>{title}</h2>
      <label className="field">
        <span>Method</span>
        <select value={method} onChange={(e) => choose(e.target.value as StreamMethod)}>
          {options.map((m) => (
            <option key={m} value={m}>
              {m === "fit" && undeveloped && stream !== "water" ? "Type curve" : m === "ratio" ? (stream === "gas" ? "Ratio to oil (GOR)" : "Ratio to oil (WOR)") : METHOD_LABEL[m]}
            </option>
          ))}
        </select>
      </label>
      {undeveloped && stream !== "water" && method === "fit" ? (
        <>
          <p className="muted small">Not yet drilled: the type curve sets this stream from first production.</p>
          {tcStream &&
            arpsFields(tcStream, null, (key, v) =>
              c.typeCurve && set({ typeCurve: { ...c.typeCurve, [stream]: { ...tcStream, [key]: v ?? 0 } } }),
            )}
          {stream === "oil" && (
            <>
              <NumberField
                label="Share of the type curve (risk or spacing factor)"
                value={c.typeCurveFactor ?? 1}
                onChange={(v) => set({ typeCurveFactor: v })}
                hint="1 is the curve as built; 0.8 is 80% of its volumes"
              />
              {c.zone ? (
                <p className="muted small">First production follows the zone above: set it under "Opening this zone".</p>
              ) : (
                <label className="field">
                  <span>First production</span>
                  <input type="month" value={c.startMonth ?? ""} onChange={(e) => set(withStart(c, e.target.value))} />
                </label>
              )}
              {!c.zone && c.capex.length > 0 && (
                <p className="muted small">Its investments move with first production, keeping their spacing.</p>
              )}
            </>
          )}
        </>
      ) : null}
      {method === "fit" && !(undeveloped && stream !== "water") && (
        fit ? (
          <table className="grid compact-grid">
            <tbody>
              <tr>
                <td>qi</td>
                <td className="num">
                  {r2(fit.qi * k)} {unit}
                </td>
              </tr>
              <tr>
                <td>Di</td>
                <td className="num">{r2(fit.di * 100)}% a year</td>
              </tr>
              <tr>
                <td>b</td>
                <td className="num">{r4(fit.b)}</td>
              </tr>
              <tr>
                <td>Terminal</td>
                <td className="num">{r2(fit.dmin * 100)}% a year</td>
              </tr>
              {fit.r2 != null && (
                <tr>
                  <td>Fit quality (R²)</td>
                  <td className={`num${fit.r2 < 0.6 ? " warn" : ""}`}>
                    {r2(fit.r2)} {fit.r2 < 0.6 ? "(poor: check it)" : fit.r2 > 0.85 ? "(good)" : ""}
                  </td>
                </tr>
              )}
              {fit.months != null && (
                <tr>
                  <td>Months fitted</td>
                  <td className="num">{fit.months}</td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <p className="muted small">{stream === "water" ? "No water history to fit; water is not forecast." : "Not enough history to fit (three producing months needed). Set it by hand."}</p>
        )
      )}
      {method === "manual" &&
        (stream === "water"
          ? arpsFields(f.waterManual ?? null, null, (key, v) =>
              set({ forecast: { ...f, waterManual: { ...(f.waterManual ?? { qi: 100, di: 0.5, b: 0.8, dmin: 0.06 }), [key]: v ?? 0 } } }),
            )
          : arpsFields(override ?? null, fit, (key, v) => {
              const o = { ...(override ?? {}) } as Record<string, number>;
              if (v == null) delete o[key];
              else o[key] = v;
              set({ [stream === "oil" ? "oilOverride" : "gasOverride"]: Object.keys(o).length ? o : null });
            }))}
      {method === "manual" && (
        <p className="muted small">From the forecast start. Leave qi blank to start at today's rate.</p>
      )}
      {method === "segments" && (
        <ModelFitBar c={c} run={run} stream={stream} k={k} unit={unit} onFit={(seg) => setF({ segments: { ...(f.segments ?? {}), [stream]: { segments: [seg] } } })} />
      )}
      {method === "segments" && (f.segments?.[stream]?.segments.length ?? 0) > 0 && (
        <SegmentGraph
          value={f.segments![stream]!}
          onChange={(sg) => setF({ segments: { ...(f.segments ?? {}), [stream]: sg } })}
          history={c.history}
          stream={stream}
          startMonth={run?.forecast ? addMonths(run.forecast.firstProdMonth, run.forecast.tStart) : c.startMonth ?? addMonths(c.history.at(-1)?.month ?? "2026-01", 1)}
          k={k}
          unit={unit}
          minor={stream !== (c.majorPhase ?? "oil")}
        />
      )}
      {method === "segments" && (
        <SegmentEditor
          unit={unit}
          k={k}
          value={f.segments?.[stream] ?? { segments: [] }}
          onChange={(s) => setF({ segments: { ...(f.segments ?? {}), [stream]: s } })}
        />
      )}
      {method === "ratio" && (
        <TrendEditor
          unit={stream === "gas" ? "scf per bbl (GOR)" : "bbl water per bbl oil (WOR)"}
          trend={f.ratios?.[stream === "gas" ? "gor" : "wor"] ?? null}
          onChange={(t) => setF({ ratios: { ...(f.ratios ?? {}), [stream === "gas" ? "gor" : "wor"]: t } })}
        />
      )}
    </section>
  );
}

const SEG_KIND: Record<Segment["kind"], string> = {
  flat: "Flat",
  ramp: "Ramp to",
  linear: "Straight line",
  arps: "Decline (Arps)",
  sedm: "Stretched exponential (SEDM)",
  duong: "Duong",
  table: "Monthly rates typed in",
};

/** Fit SEDM or Duong to the well's history, and read its flow regime from the log-log slope. */
function ModelFitBar({
  c,
  run,
  stream,
  k,
  unit,
  onFit,
}: {
  c: WellCase;
  run: CaseRun | undefined;
  stream: Stream;
  k: number;
  unit: string;
  onFit: (s: Segment) => void;
}) {
  const pts = useMemo(() => ratePoints(c.history, stream, c.forecast?.fitFrom ?? null), [c.history, stream, c.forecast?.fitFrom]);
  const slope = useMemo(() => logLogSlope(pts), [pts]);
  const [last, setLast] = useState<ModelFit | null>(null);
  if (pts.length < 4) return null;
  const tStart = run?.forecast?.tStart ?? pts.length;
  const go = (kind: "sedm" | "duong") => {
    const f = kind === "sedm" ? fitSedm(pts) : fitDuong(pts);
    if (!f) return;
    setLast(f);
    onFit(segmentFromFit(f, tStart));
  };
  return (
    <div className="row fitbar">
      <button type="button" onClick={() => go("sedm")} title="Stretched exponential, often a better fit than Arps for shale wells in transient flow">
        Fit SEDM to history
      </button>
      <button type="button" onClick={() => go("duong")} title="Duong's model for fracture-dominated flow in tight and shale wells">
        Fit Duong to history
      </button>
      {last && (
        <span className="small">
          {last.kind === "sedm" ? `SEDM: tau ${r2(last.tau ?? 0)} months, n ${r4(last.n ?? 0)}` : `Duong: a ${r4(last.a ?? 0)}, m ${r4(last.m ?? 0)}`}, qi {r2(last.qi * k)} {unit},
          r² {last.r2.toFixed(3)} on {last.points} months
        </span>
      )}
      {slope && (
        <span className="muted small grow" title="Slope of log rate against log time over the last 12 months of history">
          Flow regime now: {slope.regime} (log-log slope {slope.slope.toFixed(2)})
        </span>
      )}
    </div>
  );
}

/** Segments in order from the forecast start: a flat or ramp period, then a decline. The last runs to the end. */
function SegmentEditor({ value, onChange, unit, k }: { value: SegmentedStream; onChange: (s: SegmentedStream) => void; unit: string; k: number }) {
  const segs = value.segments;
  const upd = (i: number, patch: Partial<Segment>) => onChange({ ...value, segments: segs.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const n = (v: string) => (v === "" ? undefined : Number(v));
  return (
    <div className="segments">
      {segs.map((s, i) => (
        <div key={i} className="segment">
          <div className="row">
            <b>{i + 1}.</b>
            <select value={s.kind} onChange={(e) => upd(i, { kind: e.target.value as Segment["kind"] })} aria-label="Segment kind">
              {(Object.keys(SEG_KIND) as Segment["kind"][]).map((x) => (
                <option key={x} value={x}>
                  {SEG_KIND[x]}
                </option>
              ))}
            </select>
            <button type="button" className="link" onClick={() => onChange({ ...value, segments: segs.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
          <div className="row">
            <label className="field inline">
              <span>{i === segs.length - 1 ? "Months (last runs on)" : "Months"}</span>
              <input type="number" value={s.months ?? ""} onChange={(e) => upd(i, { months: n(e.target.value) })} disabled={i === segs.length - 1} />
            </label>
            <label className="field inline">
              <span>Start rate, {unit}</span>
              <input
                type="number"
                step="any"
                placeholder={i ? "carry on" : ""}
                value={s.qi != null ? r2(s.qi * k) : ""}
                onChange={(e) => upd(i, { qi: e.target.value === "" ? undefined : Number(e.target.value) / k })}
              />
            </label>
            {s.kind === "ramp" && (
              <label className="field inline">
                <span>End rate, {unit}</span>
                <input type="number" step="any" value={s.qEnd != null ? r2(s.qEnd * k) : ""} onChange={(e) => upd(i, { qEnd: e.target.value === "" ? undefined : Number(e.target.value) / k })} />
              </label>
            )}
            {s.kind === "linear" && (
              <label className="field inline">
                <span>Change per month, {unit}</span>
                <input type="number" step="any" value={s.slope != null ? r2(s.slope * k) : ""} onChange={(e) => upd(i, { slope: e.target.value === "" ? undefined : Number(e.target.value) / k })} />
              </label>
            )}
            {s.kind === "sedm" && (
              <>
                <label className="field inline">
                  <span>tau, months</span>
                  <input type="number" step="any" value={s.tau ?? ""} onChange={(e) => upd(i, { tau: n(e.target.value) })} />
                </label>
                <label className="field inline">
                  <span>n (0 to 1)</span>
                  <input type="number" step="any" value={s.n ?? ""} onChange={(e) => upd(i, { n: n(e.target.value) })} />
                </label>
              </>
            )}
            {s.kind === "duong" && (
              <>
                <label className="field inline">
                  <span>a</span>
                  <input type="number" step="any" value={s.a ?? ""} onChange={(e) => upd(i, { a: n(e.target.value) })} />
                </label>
                <label className="field inline">
                  <span>m (above 1)</span>
                  <input type="number" step="any" value={s.m ?? ""} onChange={(e) => upd(i, { m: n(e.target.value) })} />
                </label>
              </>
            )}
            {(s.kind === "sedm" || s.kind === "duong") && (
              <>
                <label className="field inline">
                  <span>Months on the curve at start</span>
                  <input type="number" step="any" value={s.t0 ?? ""} placeholder="0" onChange={(e) => upd(i, { t0: n(e.target.value) })} />
                </label>
                <label className="field inline">
                  <span>Terminal % a year</span>
                  <input type="number" step="any" value={toPct(s.dmin) ?? ""} onChange={(e) => upd(i, { dmin: fromPct(e.target.value === "" ? null : Number(e.target.value)) ?? undefined })} />
                </label>
              </>
            )}
            {s.kind === "table" && (
              <label className="field inline grow">
                <span>Rates, {unit}, one a month (paste a column from a spreadsheet)</span>
                <textarea
                  rows={2}
                  defaultValue={(s.rates ?? []).map((x) => r2(x * k)).join(", ")}
                  onBlur={(e) => {
                    const rates = parseRates(e.target.value).map((x) => x / k);
                    upd(i, { rates, months: rates.length || undefined });
                  }}
                />
              </label>
            )}
            {s.note && <span className="muted small">{s.note}</span>}
            {s.kind === "arps" && (
              <>
                <label className="field inline">
                  <span>Di % a year</span>
                  <input type="number" step="any" value={toPct(s.di) ?? ""} onChange={(e) => upd(i, { di: fromPct(e.target.value === "" ? null : Number(e.target.value)) ?? undefined })} />
                </label>
                <label className="field inline">
                  <span>b</span>
                  <input type="number" step="any" value={s.b ?? ""} onChange={(e) => upd(i, { b: n(e.target.value) })} />
                </label>
                <label className="field inline">
                  <span>Terminal % a year</span>
                  <input type="number" step="any" value={toPct(s.dmin) ?? ""} onChange={(e) => upd(i, { dmin: fromPct(e.target.value === "" ? null : Number(e.target.value)) ?? undefined })} />
                </label>
              </>
            )}
          </div>
        </div>
      ))}
      <button type="button" onClick={() => onChange({ ...value, segments: [...segs, { kind: "arps", di: 0.4, b: 0.9, dmin: 0.07, months: undefined }] })}>
        Add a segment
      </button>
      {!segs.length && <p className="warn small">Add at least one segment, or pick another method.</p>}
    </div>
  );
}

/** A ratio over time: a value, optionally moving to an end value over some months, then the next step. */
function TrendEditor({ trend, onChange, unit }: { trend: Trend | null; onChange: (t: Trend | null) => void; unit: string }) {
  const t = trend ?? [];
  const upd = (i: number, patch: Partial<Trend[number]>) => onChange(t.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const n = (v: string) => (v === "" ? undefined : Number(v));
  return (
    <div className="segments">
      {t.map((s, i) => (
        <div key={i} className="row">
          <label className="field inline">
            <span>{unit}</span>
            <input type="number" step="any" value={s.value} onChange={(e) => upd(i, { value: Number(e.target.value) })} />
          </label>
          <label className="field inline">
            <span>Moving to</span>
            <input type="number" step="any" placeholder="same" value={s.endValue ?? ""} onChange={(e) => upd(i, { endValue: n(e.target.value) })} />
          </label>
          <label className="field inline">
            <span>Over months</span>
            <input type="number" placeholder={i === t.length - 1 ? "to the end" : ""} value={s.months ?? ""} onChange={(e) => upd(i, { months: n(e.target.value) })} />
          </label>
          <button type="button" className="link" onClick={() => onChange(t.length > 1 ? t.filter((_, j) => j !== i) : null)}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...t, { value: t.at(-1)?.endValue ?? t.at(-1)?.value ?? 1 }])}>
        {t.length ? "Add a step" : "Set a ratio"}
      </button>
    </div>
  );
}

// ---------- facts ----------

function FactsTab({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const leaseField = fieldFromLease(book, c);
  return (
    <div className="two">
      <datalist id="org-leases">
        {(book.leases ?? []).map((l) => (
          <option key={l.id} value={l.name} />
        ))}
      </datalist>
      <datalist id="org-fields">
        {(book.fields ?? []).map((f) => (
          <option key={f.id} value={f.name} />
        ))}
      </datalist>
      <section className="panel">
        <h2>Identity</h2>
        <TextField label="Name" value={c.name} onChange={(v) => set({ name: v })} />
        <TextField label="API or UWI" value={c.api} onChange={(v) => set({ api: v })} placeholder="42-329-41001 or 100/01-02-003-04W5/00" />
        {/* Typing a new name makes that field or lease in the project (Fields, leases and wells). */}
        <TextField label="Lease or unit" value={c.lease} onChange={(v) => set({ lease: v })} list="org-leases" />
        {leaseField ? (
          <label className="field">
            <span>Field</span>
            <input value={c.field ?? ""} readOnly title="Set by the lease. Move the lease to another field on Fields, leases and wells." />
            <small className="muted">From its lease, {c.lease}</small>
          </label>
        ) : (
          <TextField label="Field" value={c.field} onChange={(v) => set({ field: v })} list="org-fields" />
        )}
        <TextField label="Operator" value={c.operator} onChange={(v) => set({ operator: v })} />
        <label className="field">
          <span>Notes</span>
          <textarea rows={4} value={c.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
        </label>
      </section>
      <section className="panel">
        <h2>Location and completion</h2>
        <TextField label="County, parish or district" value={c.county} onChange={(v) => set({ county: v })} />
        <TextField label="State or province (two letters)" value={c.state} onChange={(v) => set({ state: v.toUpperCase() })} />
        <TextField label="Country" value={c.country} onChange={(v) => set({ country: v })} />
        <TextField label="Basin" value={c.basin} onChange={(v) => set({ basin: v })} />
        <TextField label="Formation or landing zone" value={c.formation} onChange={(v) => set({ formation: v })} list="reservoir-list" />
        <datalist id="reservoir-list">
          {[...new Set([...(book.settings.reservoirs ?? []), ...book.cases.map((x) => x.formation ?? "")])]
            .filter(Boolean)
            .sort()
            .map((r) => (
              <option key={r} value={r} />
            ))}
        </datalist>
        <NumberField label="Lateral length, ft" value={c.lateralFt} onChange={(v) => set({ lateralFt: v })} />
        <p className="muted small">Source: {c.source}</p>
      </section>
      <LocationPanel c={c} set={set} />
      <IdCodesPanel book={book} c={c} set={set} />
      <WellborePanel c={c} set={set} />
      <MemoPanel c={c} set={set} />
    </div>
  );
}

// ---------- interest ----------

function InterestTab({ c, set, mode, subs = [] }: { c: WellCase; set: (p: Partial<WellCase>) => void; mode: string; subs?: string[] }) {
  const rc = resourceClass(c.category);
  const r = c.reversion;
  return (
    <div className="two">
      <section className="panel">
        <h2>Category</h2>
        <label className="field">
          <span>Category</span>
          <select value={c.category} onChange={(e) => set({ category: e.target.value as ResourceCategory })}>
            {RESOURCE_CATEGORIES.map((k) => (
              <option key={k} value={k}>
                {k}: {RESOURCE_CATEGORY_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Subcategory</span>
          <input list="subcats" value={c.subcategory ?? ""} placeholder="e.g. Horizontal, Infill, Waterflood" onChange={(e) => set({ subcategory: e.target.value || null })} />
          <datalist id="subcats">
            {subs.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
        {c.category === "PUD" && (
          <label className="field">
            <span>First booked as PUD (SEC five-year rule)</span>
            <input type="month" value={c.meta.bookedMonth ?? ""} onChange={(e) => set({ meta: { ...c.meta, bookedMonth: e.target.value || null } })} />
          </label>
        )}
        {rc !== "reserves" && (
          <>
            <NumberField
              label="Chance of development, %"
              value={toPct(c.meta.chanceOfDevelopment)}
              onChange={(v) => set({ meta: { ...c.meta, chanceOfDevelopment: fromPct(v) } })}
            />
            {rc === "prospective" && (
              <NumberField
                label="Chance of discovery, %"
                value={toPct(c.meta.chanceOfDiscovery)}
                onChange={(v) => set({ meta: { ...c.meta, chanceOfDiscovery: fromPct(v) } })}
              />
            )}
            <label className="field">
              <span>Project maturity sub-class</span>
              <select value={c.meta.subclass ?? ""} onChange={(e) => set({ meta: { ...c.meta, subclass: e.target.value || null } })}>
                <option value="">(not set)</option>
                {(rc === "contingent"
                  ? ["Development Pending", "Development on Hold", "Development Unclarified", "Development Not Viable"]
                  : ["Prospect", "Lead", "Play"]
                ).map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            {mode === "sec" && <p className="muted small">Left out of SEC reports: resources are not disclosed.</p>}
          </>
        )}
        {rc === "reserves" && (
          <label className="field">
            <span>PRMS project maturity</span>
            <select value={c.meta.subclass ?? ""} onChange={(e) => set({ meta: { ...c.meta, subclass: e.target.value || null } })}>
              <option value="">(not set)</option>
              {["On Production", "Approved for Development", "Justified for Development"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        )}
      </section>
      <section className="panel">
        <h2>Interest</h2>
        <label className="field">
          <span>What is owned</span>
          <select
            value={c.interest ?? "wi"}
            onChange={(e) => {
              const interest = e.target.value as Interest;
              set(interest === "wi" ? { interest, wi: c.wi || 1 } : { interest, deductions: c.deductions ?? "bears" });
            }}
          >
            {(Object.keys(INTEREST_LABEL) as Interest[]).map((k) => (
              <option key={k} value={k}>
                {INTEREST_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        {isCostFree(c) ? (
          <>
            <NumberField label="Decimal interest (paid on this share of production)" value={c.nri} onChange={(v) => set({ nri: v ?? 0 })} />
            <fieldset className="seg" aria-label="Post-production costs">
              {(
                [
                  ["bears", "Pays gathering and transport"],
                  ["free", "Free of deductions"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className={(c.deductions ?? "bears") === k ? "on" : ""}>
                  <input type="radio" name={`ded-${c.id}`} checked={(c.deductions ?? "bears") === k} onChange={() => set({ deductions: k })} />
                  {label}
                </label>
              ))}
            </fieldset>
            <NumberField label="Net mineral or royalty acres" value={c.netAcres} onChange={(v) => set({ netAcres: v })} />
          </>
        ) : (
          <>
            <div className="row">
              <NumberField label="Working interest, %" value={toPct(c.wi)} onChange={(v) => set({ wi: fromPct(v) ?? 0 })} />
              <NumberField label="Net revenue interest, %" value={toPct(c.nri)} onChange={(v) => set({ nri: fromPct(v) ?? 0 })} />
              <NumberField label="Lease NRI, % (optional)" value={toPct(c.leaseNri)} onChange={(v) => set({ leaseNri: fromPct(v) })} />
            </div>
            {nriWarning(c) && (
              <p className="warn small">
                {nriWarning(c)}{" "}
                <button type="button" className="link" onClick={() => set({ nri: Math.round(c.wi * (c.leaseNri ?? 0) * 1e8) / 1e8 })}>
                  Set NRI to WI × lease NRI
                </button>
              </p>
            )}
            <details className="more" open={c.nriGas != null || c.nriNgl != null}>
              <summary>Different interests in gas and NGL</summary>
              <div className="row">
                <NumberField label="Gas NRI, % (blank: same as above)" value={toPct(c.nriGas)} onChange={(v) => set({ nriGas: fromPct(v) })} />
                <NumberField label="NGL NRI, % (blank: same as above)" value={toPct(c.nriNgl)} onChange={(v) => set({ nriNgl: fromPct(v) })} />
              </div>
            </details>
            <label className="field">
              <span>Interest changes</span>
              <select
                value={r?.trigger ?? ""}
                onChange={(e) =>
                  set({
                    reversion: e.target.value
                      ? {
                          trigger: e.target.value as Reversion["trigger"],
                          payoutMultiple: r?.payoutMultiple ?? 1,
                          month: r?.month ?? null,
                          irrHurdle: r?.irrHurdle ?? 0.15,
                          cumBoe: r?.cumBoe ?? null,
                          wi: r?.wi ?? c.wi,
                          nri: r?.nri ?? c.nri,
                        }
                      : null,
                  })
                }
              >
                <option value="">Never (same interest for life)</option>
                {(Object.keys(REVERSION_LABEL) as Reversion["trigger"][]).map((k) => (
                  <option key={k} value={k}>
                    {REVERSION_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            {r && (
              <div className="row">
                {r.trigger === "payout" ? (
                  <>
                    <NumberField label="Payout at (times capital)" value={r.payoutMultiple ?? 1} onChange={(v) => set({ reversion: { ...r, payoutMultiple: v } })} />
                    <label className="field inline">
                      <span>Payout on</span>
                      <select value={r.payoutBasis ?? "net"} onChange={(ev) => set({ reversion: { ...r, payoutBasis: ev.target.value === "gross" ? "gross" : null } })}>
                        <option value="net">Net cash flow (this interest)</option>
                        <option value="gross">Gross cash flow (8/8)</option>
                      </select>
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={r.payoutInvest !== false} onChange={(ev) => set({ reversion: { ...r, payoutInvest: ev.target.checked ? null : false } })} />
                      Include investments
                    </label>
                    <NumberField label="Interest on the unpaid balance, % a year" value={toPct(r.payoutInterest)} onChange={(v) => set({ reversion: { ...r, payoutInterest: fromPct(v) } })} />
                    <NumberField label="Discount rate, % a year" value={toPct(r.payoutDisc)} onChange={(v) => set({ reversion: { ...r, payoutDisc: fromPct(v) } })} />
                  </>
                ) : r.trigger === "irr" ? (
                  <NumberField
                    label="Return to earn first, % a year"
                    value={toPct(r.irrHurdle ?? 0.15)}
                    hint="The interest changes in the month the cash flow so far, discounted at this rate, is worth at least nothing."
                    onChange={(v) => set({ reversion: { ...r, irrHurdle: fromPct(v) } })}
                  />
                ) : r.trigger === "volume" ? (
                  <NumberField
                    label="After this many BOE produced (8/8, from the forecast start)"
                    value={r.cumBoe}
                    onChange={(v) => set({ reversion: { ...r, cumBoe: v } })}
                  />
                ) : (
                  <label className="field">
                    <span>Month</span>
                    <input type="month" value={r.month ?? ""} onChange={(e) => set({ reversion: { ...r, month: e.target.value || null } })} />
                  </label>
                )}
                <NumberField label="WI after, %" value={toPct(r.wi)} onChange={(v) => set({ reversion: { ...r, wi: fromPct(v) ?? 0 } })} />
                <NumberField label="NRI after, %" value={toPct(r.nri)} onChange={(v) => set({ reversion: { ...r, nri: fromPct(v) ?? 0 } })} />
                {(c.nriGas != null || c.nriNgl != null || r.nriGas != null || r.nriNgl != null) && (
                  <>
                    <NumberField label="Gas NRI after, %" value={toPct(r.nriGas)} onChange={(v) => set({ reversion: { ...r, nriGas: fromPct(v) } })} />
                    <NumberField label="NGL NRI after, %" value={toPct(r.nriNgl)} onChange={(v) => set({ reversion: { ...r, nriNgl: fromPct(v) } })} />
                  </>
                )}
              </div>
            )}
          </>
        )}
        <label className="field">
          <span>Lease ends{c.interest === "orri" ? " (an ORRI stops here)" : ", if it does"}</span>
          <input type="month" value={c.leaseEnd ?? ""} onChange={(e) => set({ leaseEnd: e.target.value || null })} />
        </label>
      </section>
    </div>
  );
}

// ---------- costs, prices and taxes ----------

function CostsTab({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const money = (vUsd: number | null | undefined) => (vUsd == null ? null : Math.round(vUsd * disp.perUsd * 100) / 100);
  const unmoney = (v: number | null) => (v == null ? null : v / (disp.perUsd > 0 ? disp.perUsd : 1));
  const e: WellEcon = c.econ ?? {};
  const setE = (patch: Partial<WellEcon>) => set({ econ: { ...e, ...patch } });
  const sev = e.severance;
  const stateRow = sev?.state ? STATE_SEVERANCE[sev.state] : null;
  const costFree = isCostFree(c);
  const shown = (kind: string | null, v: number) => (kind === "pct" ? r2(v * 100) : kind ? r2(priceToDisplay(kind as never, v, disp)) : v);
  const stored = (kind: string | null, v: number) => (kind === "pct" ? v / 100 : kind ? priceFromDisplay(kind as never, v, disp) : v);
  const tax = e.tax;
  return (
    <>
      <div className="two">
        {!costFree && (
          <section className="panel">
            <h2>Operating costs and capital</h2>
            <NumberField label={`Fixed LOE, ${sym} per month (8/8)`} value={money(c.loeFixed)} onChange={(v) => set({ loeFixed: unmoney(v) ?? 0 })} />
            <NumberField
              label={`Variable LOE, ${priceUnit("per_boe", disp)}`}
              value={r2(priceToDisplay("per_boe", c.loeVarBoe, disp))}
              onChange={(v) => set({ loeVarBoe: priceFromDisplay("per_boe", v ?? 0, disp) })}
            />
            <div className="row">
              <NumberField
                label={`Oil LOE, ${priceUnit("per_bbl", disp)}`}
                value={e.loeOilBbl == null ? null : r2(priceToDisplay("per_bbl", e.loeOilBbl, disp))}
                onChange={(v) => setE({ loeOilBbl: v == null ? null : priceFromDisplay("per_bbl", v, disp) })}
              />
              <NumberField
                label={`Gas LOE, ${priceUnit("per_mcf", disp)}`}
                value={e.loeGasMcf == null ? null : r2(priceToDisplay("per_mcf", e.loeGasMcf, disp))}
                onChange={(v) => setE({ loeGasMcf: v == null ? null : priceFromDisplay("per_mcf", v, disp) })}
              />
            </div>
            <NumberField label={`Overhead (COPAS), ${sym} per month`} value={money(e.overheadPerMonth)} onChange={(v) => setE({ overheadPerMonth: unmoney(v) })} />
            <div className="row">
              <NumberField label={`Plugging and abandonment, ${sym} (8/8)`} value={money(e.aroUsd)} onChange={(v) => setE({ aroUsd: unmoney(v) })} />
              <NumberField label={`Salvage, ${sym}`} value={money(e.salvageUsd)} onChange={(v) => setE({ salvageUsd: unmoney(v) })} />
            </div>
            <p className="muted small">Capital is entered under Investments, below.</p>
            <h3>Multipliers</h3>
            <p className="muted small">The case multiplier counts identical wells (volumes, costs and capital); volume multipliers scale one product.</p>
            <div className="row">
              {(["case", "oil", "gas", "water"] as const).map((k) => (
                <NumberField
                  key={k}
                  label={k === "case" ? "Case multiplier" : `${k[0]!.toUpperCase()}${k.slice(1)} volumes ×`}
                  value={e.multipliers?.[k] ?? null}
                  onChange={(v) => {
                    const next = { ...(e.multipliers ?? {}), [k]: v };
                    const any = Object.values(next).some((x) => x != null && x !== 1);
                    setE({ multipliers: any ? next : null });
                  }}
                />
              ))}
            </div>
          </section>
        )}
        <section className="panel">
          <h2>When the well stops</h2>
          <p className="muted small">
            {e.econLimit ? "This well has its own limit." : "This well uses the project's limit (Project settings)."}{" "}
            {e.econLimit && (
              <button type="button" className="link" onClick={() => setE({ econLimit: null })}>
                Use the project's limit
              </button>
            )}
          </p>
          <EconLimitFields
            value={e.econLimit}
            base={{ ...DEFAULT_ECON_LIMIT, ...(book.settings.econLimit ?? {}) }}
            onChange={(v) => setE({ econLimit: v })}
          />
          <h3>Income tax</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={!!tax && tax.enabled !== false}
              onChange={(ev) => setE({ tax: ev.target.checked ? { enabled: true } : null })}
            />
            Run after-tax economics for this well (depletion, IDC, MACRS)
          </label>
          {tax && tax.enabled !== false && (
            <div className="row">
              <NumberField label="Federal rate, %" value={toPct(tax.federalRate ?? DEFAULT_INCOME_TAX.federalRate)} onChange={(v) => setE({ tax: { ...tax, federalRate: fromPct(v) ?? 0 } })} />
              <NumberField label="State rate, %" value={toPct(tax.stateRate ?? DEFAULT_INCOME_TAX.stateRate)} onChange={(v) => setE({ tax: { ...tax, stateRate: fromPct(v) ?? 0 } })} />
              <NumberField label="Intangible share of capital, %" value={toPct(tax.idcPct ?? DEFAULT_INCOME_TAX.idcPct)} onChange={(v) => setE({ tax: { ...tax, idcPct: fromPct(v) ?? 0 } })} />
              <label className="field">
                <span>Depletion</span>
                <select
                  value={tax.depletionMethod ?? DEFAULT_INCOME_TAX.depletionMethod}
                  onChange={(ev) => setE({ tax: { ...tax, depletionMethod: ev.target.value as "cost" | "percentage" | "greater" } })}
                >
                  <option value="greater">Greater of cost and percentage</option>
                  <option value="cost">Cost</option>
                  <option value="percentage">Percentage (15%)</option>
                </select>
              </label>
            </div>
          )}
        </section>
      </div>
      {!costFree && (
        <section className="panel">
          <h2>Investments</h2>
          <InvestmentsGrid book={book} c={c} set={set} />
        </section>
      )}
      <section className="panel">
        <h2>Prices, differentials and production taxes for this well</h2>
        <p className="muted small">Blank uses the book's value from Settings (shown faintly). Fill in only what differs for this well.</p>
        <label className="field">
          <span>Price deck</span>
          <select value={e.deckId ?? ""} onChange={(ev) => setE({ deckId: ev.target.value || null })}>
            <option value="">The book's ({(book.settings.priceDecks ?? []).find((x) => x.id === book.settings.deckId)?.name ?? "flat prices in Settings"})</option>
            {(book.settings.priceDecks ?? []).map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Differential area</span>
          <select value={e.areaId ?? ""} onChange={(ev) => setE({ areaId: ev.target.value || null })}>
            <option value="">
              Automatic ({(() => {
                const a = areaFor({ ...c, econ: { ...e, areaId: null } }, book.settings);
                return a ? a.name : "no area matches; the book's terms";
              })()})
            </option>
            <option value="none">None: the book's terms</option>
            {(book.settings.areas ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {book.settings.mode === "sec" && e.deckId && (
          <p className="warn small">Under the SEC every well uses the flat average prices; this deck applies under SPE-PRMS and NI 51-101.</p>
        )}
        <div className="fieldgrid">
          {MARKET_FIELDS.map(([key, label, kind]) => {
            const own = e.market?.[key];
            const unit = kind === "pct" ? "" : kind ? `, ${priceUnit(kind, disp)}` : "";
            return (
              <label key={key} className="field">
                <span>
                  {label}
                  {unit}
                </span>
                <input
                  type="number"
                  step="any"
                  placeholder={String(shown(kind, (marketFor(c, book.settings)[key] as number | null | undefined) ?? MARKET_BLANK[key] ?? 0))}
                  value={own == null ? "" : shown(kind, own)}
                  onChange={(ev) => {
                    const m = { ...(e.market ?? {}) } as Partial<Market>;
                    if (ev.target.value === "") delete m[key];
                    else (m as Record<string, number>)[key] = stored(kind, Number(ev.target.value));
                    setE({ market: m });
                  }}
                />
              </label>
            );
          })}
        </div>
        <details>
          <summary>Streams: which interest taxes and costs are figured on{e.streams ? " (set for this well)" : ""}</summary>
          <StreamsEditor v={e.streams} set={(next) => setE({ streams: next })} inherit={book.settings.streams ?? null} />
        </details>
        <div className="row">
          <label className="field inline">
            <span>Severance from a state's table</span>
            <select value={sev?.state ?? ""} disabled={!!e.taxModelId} onChange={(ev) => setE({ severance: ev.target.value ? { state: ev.target.value, incentive: null } : null })}>
              <option value="">No: use the rates above</option>
              {Object.values(STATE_SEVERANCE).map((s) => (
                <option key={s.state} value={s.state}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          {(book.settings.taxModels ?? []).length > 0 && (
            <label className="field inline">
              <span>Or a tax model (Project settings)</span>
              <select value={e.taxModelId ?? ""} onChange={(ev) => setE({ taxModelId: ev.target.value || null })}>
                <option value="">None</option>
                {(book.settings.taxModels ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {stateRow && sev && (
            <>
              <label className="field inline">
                <span>Exemption or incentive</span>
                <select value={sev.incentive ?? ""} onChange={(ev) => setE({ severance: { ...sev, incentive: ev.target.value || null } })}>
                  <option value="">None (statutory rate)</option>
                  {Object.entries(stateRow.incentives).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
              {sev.incentive && (
                <label className="field inline">
                  <span>Until</span>
                  <input type="month" value={sev.until ?? ""} onChange={(ev) => setE({ severance: { ...sev, until: ev.target.value || null } })} />
                </label>
              )}
              <p className="muted small grow">{stateRow.base.note}</p>
            </>
          )}
        </div>
      </section>
    </>
  );
}

// ---------- changes over time (release 2) ----------

type CostKey = "loeFixed" | "loeVarBoe" | "loeOilBbl" | "loeGasMcf" | "overheadPerMonth" | "waterPerBbl";
const COST_COLS: [CostKey, string, PriceKind | "money"][] = [
  ["loeFixed", "Fixed LOE / month (8/8)", "money"],
  ["loeVarBoe", "LOE per BOE", "per_boe"],
  ["loeOilBbl", "LOE per bbl oil", "per_bbl"],
  ["loeGasMcf", "LOE per mcf gas", "per_mcf"],
  ["overheadPerMonth", "Overhead / month", "money"],
  ["waterPerBbl", "Water per bbl", "per_bbl"],
];

/** Costs, market terms and prices that change by date; escalation; a net profits interest. */
function OverTimeTab({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const e: WellEcon = c.econ ?? {};
  const setE = (patch: Partial<WellEcon>) => set({ econ: { ...e, ...patch } });
  const costFree = isCostFree(c);
  const toShow = (kind: PriceKind | "money" | "pct" | null, v: number | null | undefined) =>
    v == null ? null : kind === "pct" ? r2(v * 100) : kind === "money" ? r2(v * disp.perUsd) : kind ? r2(priceToDisplay(kind, v, disp)) : v;
  const toStore = (kind: PriceKind | "money" | "pct" | null, v: number | null) =>
    v == null ? null : kind === "pct" ? v / 100 : kind === "money" ? v / (disp.perUsd > 0 ? disp.perUsd : 1) : kind ? priceFromDisplay(kind, v, disp) : v;
  const firstMonth = addMonths(book.settings.asOf, 1);
  const costSteps = e.costSteps ?? [];
  const marketSteps = e.marketSteps ?? [];
  const priceSteps = e.priceSteps ?? [];
  const npi = e.npi;
  const setCost = (i: number, patch: Partial<CostStep>) => setE({ costSteps: costSteps.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setPrice = (i: number, patch: Partial<PriceStep>) => setE({ priceSteps: priceSteps.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  // Each market row edits one term; the engine merges rows of the same month.
  const termOf = (st: MarketStep) => (Object.keys(st.market)[0] ?? "oil_diff") as keyof Market;
  const kindOf = (k: keyof Market) => MARKET_FIELDS.find((f) => f[0] === k)?.[2] ?? null;
  const setTerm = (i: number, key: keyof Market, value: number | null) =>
    setE({ marketSteps: marketSteps.map((x, j) => (j === i ? { ...x, market: { [key]: value } } : x)) });
  return (
    <>
      <section className="panel">
        <h2>Changes over time</h2>
        <p className="muted small">
          Set values that change from a month on: costs that step up after a workover, a new gathering contract, a fixed-price sale, a
          tax holiday ending. Each row holds until the next one. Blank cells keep the value before. Dated costs are in money of their own
          month, then escalate.
        </p>
      </section>
      {!costFree && (
        <section className="panel">
          <h3>Operating costs by date</h3>
          {costSteps.length > 0 && (
            <div className="scroll">
              <table className="grid steps">
                <thead>
                  <tr>
                    <th>From</th>
                    {COST_COLS.map(([k, label, kind]) => (
                      <th key={k} className="num">
                        {label}
                        <span className="muted small">
                          {" "}
                          {kind === "money" ? sym : priceUnit(kind, disp)}
                        </span>
                      </th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {costSteps.map((st, i) => (
                    <tr key={i}>
                      <td>
                        <input type="month" aria-label="From month" value={st.from} onChange={(ev) => setCost(i, { from: ev.target.value })} />
                      </td>
                      {COST_COLS.map(([k, label, kind]) => (
                        <td key={k}>
                          <input
                            type="number"
                            step="any"
                            aria-label={label}
                            placeholder="same"
                            value={toShow(kind, st[k]) ?? ""}
                            onChange={(ev) => setCost(i, { [k]: toStore(kind, ev.target.value === "" ? null : Number(ev.target.value)) })}
                          />
                        </td>
                      ))}
                      <td>
                        <button type="button" className="link" onClick={() => setE({ costSteps: costSteps.filter((_, j) => j !== i) })}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button type="button" onClick={() => setE({ costSteps: [...costSteps, { from: costSteps.at(-1)?.from ?? firstMonth }] })}>
            Add a cost change
          </button>
        </section>
      )}
      <section className="panel">
        <h3>Market terms by date</h3>
        <p className="muted small">Differentials, fees, shrink, yields and tax rates that change from a month on.</p>
        {marketSteps.map((st, i) => {
          const key = termOf(st);
          const kind = kindOf(key);
          return (
            <div className="row" key={i}>
              <label className="field inline">
                <span>From</span>
                <input
                  type="month"
                  value={st.from}
                  onChange={(ev) => setE({ marketSteps: marketSteps.map((x, j) => (j === i ? { ...x, from: ev.target.value } : x)) })}
                />
              </label>
              <label className="field inline grow">
                <span>Term</span>
                <select value={key} onChange={(ev) => setTerm(i, ev.target.value as keyof Market, null)}>
                  {MARKET_FIELDS.map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field inline">
                <span>Value{kind === "pct" ? ", %" : kind ? `, ${priceUnit(kind, disp)}` : ""}</span>
                <input
                  type="number"
                  step="any"
                  value={toShow(kind, st.market[key] as number | null | undefined) ?? ""}
                  onChange={(ev) => setTerm(i, key, toStore(kind, ev.target.value === "" ? null : Number(ev.target.value)))}
                />
              </label>
              <button type="button" className="link" onClick={() => setE({ marketSteps: marketSteps.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          );
        })}
        <button type="button" onClick={() => setE({ marketSteps: [...marketSteps, { from: firstMonth, market: { oil_diff: null } }] })}>
          Add a market change
        </button>
      </section>
      <section className="panel">
        <h3>Fixed prices (contracts)</h3>
        <p className="muted small">The price you are paid, after differentials, for a period. Leave a product blank to keep the deck for it.</p>
        {priceSteps.map((st, i) => (
          <div className="row" key={i}>
            <label className="field inline">
              <span>From</span>
              <input type="month" value={st.from} onChange={(ev) => setPrice(i, { from: ev.target.value })} />
            </label>
            <label className="field inline">
              <span>To (blank: to the end)</span>
              <input type="month" value={st.to ?? ""} onChange={(ev) => setPrice(i, { to: ev.target.value || null })} />
            </label>
            <label className="field inline">
              <span>Oil, {priceUnit("per_bbl", disp)}</span>
              <input type="number" step="any" value={toShow("per_bbl", st.oil) ?? ""} onChange={(ev) => setPrice(i, { oil: toStore("per_bbl", ev.target.value === "" ? null : Number(ev.target.value)) })} />
            </label>
            <label className="field inline">
              <span>Gas, {priceUnit("per_mcf", disp)}</span>
              <input type="number" step="any" value={toShow("per_mcf", st.gas) ?? ""} onChange={(ev) => setPrice(i, { gas: toStore("per_mcf", ev.target.value === "" ? null : Number(ev.target.value)) })} />
            </label>
            <label className="field inline">
              <span>NGL, {priceUnit("per_bbl", disp)}</span>
              <input type="number" step="any" value={toShow("per_bbl", st.ngl) ?? ""} onChange={(ev) => setPrice(i, { ngl: toStore("per_bbl", ev.target.value === "" ? null : Number(ev.target.value)) })} />
            </label>
            <button type="button" className="link" onClick={() => setE({ priceSteps: priceSteps.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setE({ priceSteps: [...priceSteps, { from: firstMonth, to: null }] })}>
          Add a fixed price
        </button>
      </section>
      <div className="two">
        <section className="panel">
          <h3>Escalation</h3>
          <p className="muted small">
            Blank uses the project's: costs {r2(book.settings.costEscPct * 100)}% a year
            {book.settings.capexEscPct != null ? `, capital ${r2(book.settings.capexEscPct * 100)}%` : ", capital the same"}, from{" "}
            {book.settings.escStart || "the first forecast month"}.
          </p>
          <div className="row">
            <NumberField label="Capital escalation, % a year" value={toPct(e.capexEscPct)} onChange={(v) => setE({ capexEscPct: fromPct(v) })} />
            <label className="field">
              <span>Escalation starts</span>
              <input type="month" value={e.escStart ?? ""} onChange={(ev) => setE({ escStart: ev.target.value || null })} />
            </label>
          </div>
        </section>
        {!costFree && (
          <section className="panel">
            <h3>Net profits interest paid</h3>
            <p className="muted small">The holder takes a share of profit once earlier losses (and capital, if ticked) are made good.</p>
            <div className="row">
              <NumberField
                label="Share of net profits, %"
                value={toPct(npi?.pct)}
                onChange={(v) => setE({ npi: v ? { recoverCapex: true, ...(npi ?? {}), pct: fromPct(v) ?? 0 } : null })}
              />
              {npi && (
                <label className="field">
                  <span>Starts (blank: from the start)</span>
                  <input type="month" value={npi.from ?? ""} onChange={(ev) => setE({ npi: { ...npi, from: ev.target.value || null } })} />
                </label>
              )}
            </div>
            {npi && (
              <label className="check">
                <input type="checkbox" checked={npi.recoverCapex !== false} onChange={(ev) => setE({ npi: { ...npi, recoverCapex: ev.target.checked } })} />
                Capital is recovered before profits are shared
              </label>
            )}
          </section>
        )}
      </div>
    </>
  );
}

// ---------- cash flow and history ----------

function CashFlowTab({ book, c, run }: { book: Book; c: WellCase; run: CaseRun | undefined }) {
  const [by, setBy] = useState<"year" | "month">("year");
  if (!run?.econ) return <p className="panel warn">{run?.error ?? "The engine could not run this well."}</p>;
  const runs = new Map([[c.id, run]]);
  const t = annualCashFlow({ ...book, cases: [c], settings: { ...book.settings, mode: "prms" } }, runs, { caseId: c.id, by });
  return (
    <>
      <fieldset className="seg" aria-label="Period">
        {(["year", "month"] as const).map((k) => (
          <label key={k} className={by === k ? "on" : ""}>
            <input type="radio" name="cfby" checked={by === k} onChange={() => setBy(k)} />
            {k === "year" ? "By year" : "By month"}
          </label>
        ))}
      </fieldset>
      <ReportView book={book} table={t} />
    </>
  );
}

function HistoryTab({ c, set }: { c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const d = getDisplay();
  const ko = volumeScale("oil", d);
  const kg = volumeScale("gas", d);
  const [newMonth, setNewMonth] = useState("");
  const rows = [...c.history].reverse();
  const upd = (month: string, key: "oil" | "gas" | "water" | "days", v: number) =>
    set({ history: c.history.map((h) => (h.month === month ? { ...h, [key]: v } : h)) });
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Monthly production, gross</h2>
          <p className="muted small">
            {c.history.length} months. Edit a figure to correct it; the forecast refits. Newest first.
          </p>
        </div>
        <div className="row">
          <label className="field inline">
            <span>Add a month</span>
            <input type="month" value={newMonth} onChange={(e) => setNewMonth(e.target.value)} />
          </label>
          <button
            type="button"
            disabled={!newMonth || c.history.some((h) => h.month === newMonth)}
            onClick={() => {
              set({ history: [...c.history, { month: newMonth, oil: 0, gas: 0, water: 0, days: 0 }].sort((a, b) => a.month.localeCompare(b.month)) });
              setNewMonth("");
            }}
          >
            Add
          </button>
        </div>
      </div>
      {!rows.length ? (
        <p className="muted">No production recorded. Add a month, or import production on Add data.</p>
      ) : (
        <div className="scroll tall">
          <table className="grid">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Oil ({d.units === "metric" ? "m³" : "bbl"})</th>
                <th className="num">Gas ({d.units === "metric" ? "e³m³" : "mcf"})</th>
                <th className="num">Water ({d.units === "metric" ? "m³" : "bbl"})</th>
                <th className="num">Days on</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.month}>
                  <td>{h.month}</td>
                  {(["oil", "gas", "water"] as const).map((k) => (
                    <td key={k} className="num">
                      <input
                        className="cell"
                        type="number"
                        step="any"
                        aria-label={`${k} ${h.month}`}
                        value={r2((h[k] ?? 0) * (k === "gas" ? kg : ko))}
                        onChange={(e) => upd(h.month, k, Number(e.target.value) / (k === "gas" ? kg : ko))}
                      />
                    </td>
                  ))}
                  <td className="num">
                    <input className="cell short" type="number" aria-label={`days ${h.month}`} value={h.days ?? 0} onChange={(e) => upd(h.month, "days", Number(e.target.value))} />
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => set({ history: c.history.filter((x) => x.month !== h.month) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------- behind-pipe zones ----------

/** The well's zones in order, the one on screen highlighted, each a click away, and the button to add one. */
function ZoneStrip({ book, c, openWell, addZoneHere }: { book: Book; c: WellCase; openWell?: (id: string) => void; addZoneHere?: () => void }) {
  const top = wellOf(book, c);
  const chain = [top, ...zonesBelow(book, top.id)];
  const ready = zoneReady(book);
  if (chain.length < 2 && !c.history.length) return null;
  return (
    <section className="panel zones">
      <div className="report-head">
        <div>
          <h2>Zones in this well</h2>
          <p className="muted small">
            {chain.length < 2
              ? "One zone. Add a behind-pipe zone for reserves in another zone, opened when this one is done."
              : "Each zone opens when the one above it reaches its economic limit; the well is plugged after the last."}
          </p>
        </div>
        {addZoneHere && (
          <button type="button" className={chain.length < 2 ? "" : "primary"} onClick={addZoneHere}>
            + Add a behind-pipe zone
          </button>
        )}
      </div>
      {chain.length > 1 && (
        <ol className="zonechain">
          {chain.map((z, i) => {
            const e = ready.runs.get(z.id)?.econ;
            const st = ready.starts.get(z.id);
            const when = i === 0 ? (e?.lastMonth ? `producing to ${e.lastMonth}` : "producing") : st?.start ? `opens ${st.start}${e?.lastMonth ? `, to ${e.lastMonth}` : ""}` : `waiting: ${st?.why ?? ""}`;
            return (
              <li key={z.id} className={z.id === c.id ? "on" : ""}>
                <button type="button" onClick={() => openWell?.(z.id)} disabled={z.id === c.id}>
                  <span className="zn">{i === 0 ? "Producing zone" : `Zone ${i + 1}`}</span>
                  <b>{z.name}</b>
                  <span className="muted small">
                    {z.category} · {when}
                  </span>
                  <span className="small">
                    {e ? `${boe(e.net.boe)} · ${usd(e.pv["10"] ?? 0)}` : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** When a behind-pipe zone opens and what opening it costs. */
function ZoneSettings({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const z = c.zone as Zone;
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const st = zoneReady(book).starts.get(c.id);
  const setZ = (patch: Partial<Zone>) => set({ zone: { ...z, ...patch } });
  return (
    <section className="panel">
      <h2>Opening this zone</h2>
      <div className="fieldgrid">
        <label className="field">
          <span>Opens</span>
          <select value={z.start} onChange={(e) => setZ({ start: e.target.value as Zone["start"], month: z.month ?? addMonths(book.settings.asOf, 12) })}>
            <option value="after">When the zone above reaches its limit</option>
            <option value="date">On a date</option>
          </select>
        </label>
        {z.start === "date" && (
          <label className="field">
            <span>First production</span>
            <input type="month" value={z.month ?? ""} onChange={(e) => setZ({ month: e.target.value || null })} />
          </label>
        )}
        <label className="field">
          <span>Months from the zone above stopping to first production</span>
          <input type="number" min={0} step={1} value={z.delayMonths} onChange={(e) => setZ({ delayMonths: Math.max(0, Math.round(Number(e.target.value))) })} />
        </label>
        <label className="field">
          <span>Recompletion cost, 8/8, {sym}</span>
          <input
            type="number"
            step="any"
            value={Math.round(z.recompleteUsd * disp.perUsd)}
            onChange={(e) => setZ({ recompleteUsd: Number(e.target.value) / (disp.perUsd > 0 ? disp.perUsd : 1) })}
          />
        </label>
      </div>
      <p className={st?.start ? "muted small" : "warn small"}>
        {st?.start ? `Opens ${st.start}, ${st.why}; the recompletion is paid ${st.spend}.` : `Not opening within the forecast: ${st?.why ?? "unknown"}.`} Set this zone's
        decline on the Forecast tab; its category and interest on the next tab.
      </p>
    </section>
  );
}

/** History of the producing zone and the forecast of every zone of the well, added up month by month, whole life. */
/** Members' history and forecast added up (as daily rates), each member's forecast cut where the group stops. */
function groupSeries(book: Book, members: WellCase[]) {
  const ready = zoneReady(book);
  const runs = gelRuns(book, ready.runs).runs;
  const add = (into: Map<string, { month: string; oil: number; gas: number; water: number }>, xs: { month: string; oil: number; gas: number; water: number }[]) => {
    for (const r of xs) {
      const a = into.get(r.month) ?? { month: r.month, oil: 0, gas: 0, water: 0 };
      into.set(r.month, { month: r.month, oil: a.oil + r.oil, gas: a.gas + r.gas, water: a.water + r.water });
    }
  };
  const hist = new Map<string, { month: string; oil: number; gas: number; water: number }>();
  const fc = new Map<string, { month: string; oil: number; gas: number; water: number }>();
  for (const m of members.filter((x) => !x.unit)) {
    const s = declineSeries(m, runs.get(m.id), FORECAST_HORIZON_MONTHS);
    add(hist, s.history);
    add(fc, s.forecast);
  }
  const sorted = (x: typeof hist) => [...x.values()].sort((a, b) => a.month.localeCompare(b.month));
  return { history: sorted(hist), forecast: sorted(fc) };
}

function wellSeries(book: Book, chain: WellCase[]) {
  const ready = zoneReady(book);
  const top = chain[0] as WellCase;
  const { history } = declineSeries(top, ready.runs.get(top.id));
  const sum = new Map<string, { month: string; oil: number; gas: number; water: number }>();
  for (const z of chain)
    for (const r of ready.runs.get(z.id)?.econ?.rows ?? []) {
      if (r.oil + r.gas + r.water <= 0) continue;
      const d = daysInMonth(r.month);
      const a = sum.get(r.month) ?? { month: r.month, oil: 0, gas: 0, water: 0 };
      sum.set(r.month, { month: r.month, oil: a.oil + r.oil / d, gas: a.gas + r.gas / d, water: a.water + r.water / d });
    }
  return { history, forecast: [...sum.values()].sort((a, b) => a.month.localeCompare(b.month)) };
}

/** PHDWin's Investments form: description, category, date, tangible and intangible amounts, multiplier. */
function InvestmentsGrid({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const money = (vUsd: number) => Math.round(vUsd * disp.perUsd * 100) / 100;
  const unmoney = (v: number) => v / (disp.perUsd > 0 ? disp.perUsd : 1);
  const tax = c.econ?.tax?.idcPct ?? DEFAULT_INCOME_TAX.idcPct;
  const split = (x: Investment) => {
    const idc = intangibleFor(x, book.settings) ?? tax;
    return { tan: x.usd * (1 - idc), intan: x.usd * idc };
  };
  const patch = (i: number, p: Partial<Investment>) => set({ capex: c.capex.map((y, j) => (j === i ? { ...y, ...p } : y)) });
  const setSplit = (i: number, tan: number, intan: number) => {
    const usd = Math.max(0, tan) + Math.max(0, intan);
    patch(i, { usd, intangiblePct: usd > 0 ? Math.max(0, intan) / usd : null });
  };
  const total = c.capex.reduce((a, x) => a + x.usd * (x.mult ?? 1), 0);
  return (
    <>
      {c.capex.length > 0 && (
        <div className="tablewrap">
          <table className="grid compact invest">
            <thead>
              <tr>
                <th>Description</th>
                <th>Category</th>
                <th>Month</th>
                <th className="num">Tangible, {sym}</th>
                <th className="num">Intangible, {sym}</th>
                <th className="num">×</th>
                <th className="num" title="Days after it is spent that it goes into service; its tangible part depreciates from then">In service, days</th>
                <th className="num" title="This investment's own working interest; blank uses the case's">Interest, %</th>
                <th className="num">Total, {sym}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {c.capex.map((x, i) => {
                const { tan, intan } = split(x);
                return (
                  <tr key={i}>
                    <td>
                      <input value={x.note ?? ""} placeholder="Drill and complete" aria-label="Description" onChange={(ev) => patch(i, { note: ev.target.value })} />
                    </td>
                    <td>
                      <select value={x.category ?? ""} aria-label="Category" onChange={(ev) => patch(i, { category: ev.target.value || null })}>
                        <option value="">—</option>
                        {investCatsOf(book.settings).map((k) => (
                          <option key={k.name}>{k.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input type="month" value={x.month} aria-label="Month" onChange={(ev) => patch(i, { month: ev.target.value })} />
                    </td>
                    <td className="num">
                      <input type="number" step="any" aria-label="Tangible" value={money(tan)} onChange={(ev) => setSplit(i, unmoney(Number(ev.target.value)), intan)} />
                    </td>
                    <td className="num">
                      <input type="number" step="any" aria-label="Intangible" value={money(intan)} onChange={(ev) => setSplit(i, tan, unmoney(Number(ev.target.value)))} />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        step="any"
                        aria-label="Multiplier"
                        value={x.mult ?? 1}
                        onChange={(ev) => patch(i, { mult: ev.target.value === "" || Number(ev.target.value) === 1 ? null : Number(ev.target.value) })}
                      />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        min={0}
                        aria-label="In-service days"
                        value={x.inServiceDays ?? ""}
                        onChange={(ev) => patch(i, { inServiceDays: ev.target.value === "" ? null : Math.max(0, Number(ev.target.value)) })}
                      />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        step="any"
                        aria-label="Custom interest"
                        placeholder="case"
                        value={x.wi != null ? +(x.wi * 100).toFixed(6) : ""}
                        onChange={(ev) => patch(i, { wi: ev.target.value === "" ? null : Math.max(0, Number(ev.target.value)) / 100 })}
                      />
                    </td>
                    <td className="num">{money(x.usd * (x.mult ?? 1)).toLocaleString()}</td>
                    <td>
                      <button type="button" className="link" onClick={() => set({ capex: c.capex.filter((_, j) => j !== i) })}>
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={8}>Total (8/8)</td>
                <td className="num">{money(total).toLocaleString()}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <button type="button" onClick={() => set({ capex: [...c.capex, { month: c.startMonth ?? book.settings.asOf, usd: 0, category: "Drilling" }] })}>
        Add an investment
      </button>
    </>
  );
}

/** The graph overlays picked: "w:<id>" another case, "v:<name>" a version of this one ("v:" the base inputs). */
function overlaysFor(book: Book, c: WellCase, picks: string[]): Overlay[] {
  const out: Overlay[] = [];
  for (const p of picks) {
    if (p.startsWith("w:")) {
      const o = book.cases.find((x) => x.id === p.slice(2));
      if (!o) continue;
      out.push({ label: o.name, ...declineSeries(o, runOne(o, book.settings)) });
    } else if (p.startsWith("v:")) {
      const q = p.slice(2);
      const v = viewWell(c, q);
      out.push({ label: q ? `Version: ${q}` : "Base inputs", ...declineSeries(v, runOne(v, { ...book.settings, qualifiers: null })) });
    }
  }
  return out;
}

function CompareBar({ book, c, value, onChange }: { book: Book; c: WellCase; value: string[]; onChange: (v: string[]) => void }) {
  const versions = [...new Set([...(book.settings.qualifiers?.names ?? []), ...Object.keys(c.versions ?? {})])];
  const near = book.cases.filter((x) => x.id !== c.id && !x.zone && (x.field === c.field || x.lease === c.lease || x.formation === c.formation));
  const rest = book.cases.filter((x) => x.id !== c.id && !x.zone && !near.includes(x));
  const name = (p: string) => (p.startsWith("w:") ? (book.cases.find((x) => x.id === p.slice(2))?.name ?? "?") : p === "v:" ? "Base inputs" : `Version: ${p.slice(2)}`);
  return (
    <div className="row comparebar noprint">
      <label className="field inline">
        <span>Compare with</span>
        <select
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (v && !value.includes(v)) onChange([...value, v].slice(-5));
          }}
        >
          <option value="">Add a case or version to the graphs…</option>
          {versions.length > 0 && (
            <optgroup label="Versions of this case">
              <option value="v:">Base inputs</option>
              {versions.map((q) => (
                <option key={q} value={`v:${q}`}>
                  {q}
                </option>
              ))}
            </optgroup>
          )}
          {near.length > 0 && (
            <optgroup label="Same field, lease or formation">
              {near.map((x) => (
                <option key={x.id} value={`w:${x.id}`}>
                  {x.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Other cases">
            {rest.map((x) => (
              <option key={x.id} value={`w:${x.id}`}>
                {x.name}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {value.map((p) => (
        <button key={p} type="button" className="mini" onClick={() => onChange(value.filter((x) => x !== p))} title="Take it off the graphs">
          {name(p)} ✕
        </button>
      ))}
    </div>
  );
}

