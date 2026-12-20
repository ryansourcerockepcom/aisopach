// PHDWin projects read from PHDWin's own database. PHDWin 3 keeps each project in a SQL Server database (the
// .phz3 transfer file is encrypted, so we never read that). tools/phdwin-export/Export-PhdwinProject.ps1 reads the
// project's tables on the evaluator's own PC, read-only, into one JSON file:
//   { kind: "phdwin-db", version: 1, database, exportedAt, tables: { "Schema.Table": { columns, rows } } }
// This module turns that file into a project (a Book): cases, ID codes, history, forecasts, ownership, prices,
// costs, investments, categories, scenarios, incrementals, recompletions, group cases, prospects and risk.
// It also keeps PHDWin's own results for each case (Eco.Aggregates), so the app can show where it agrees.
//
// PHDWin conventions, decoded from a practice project (December 2026) and checked against PHDWin's results:
//  - Rates are a month of 30.4375 days (Qi 1,000 = 1,000 bbl a month); declines are nominal, a year of 365.25 days;
//    segment lengths are in seconds; Dmin is the nominal terminal decline (0: none).
//  - Dates are LinkDate rows; 1799-12-31 means "not set". A projection starts on its own date, which can be
//    before the report date (a curve fitted to history): we move the curve on to the forecast start.
//  - Money in investments is in thousands of dollars; fixed costs are dollars a month.
//  - The report date (1 December) is the start of the first forecast month: the app's effective month is the one
//    before it (November).
import { addMonths, type CostStep, type EconLimit, type Market, PHDWIN_CONVENTIONS, type PriceStep, type ProdMonth, type ResourceCategory, type Segment } from "./engine/engine.ts";
import type { DevProject, RiskNode } from "./prospects.ts";
import type { Scenario } from "./scenarios.ts";
import type { UnitType } from "./units.ts";
import { type Book, defaultSettings, type Investment, newId, type Reversion, type TaxModel, type WellCase } from "./workbench.ts";

export const PHDWIN_DB_KIND = "phdwin-db";
const DAYS = 30.4375;
const SEC_PER_MONTH = 86_400 * DAYS;

type Cell = string | number | boolean | null;
export interface PhdwinDb {
  kind: typeof PHDWIN_DB_KIND;
  version: number;
  database: string;
  exportedAt?: string;
  tables: Record<string, { columns: string[]; rows: Cell[][] }>;
}

/** The file as a PHDWin database export, or null when it is not one. */
export function parsePhdwinDb(text: string): PhdwinDb | null {
  let j: unknown;
  try {
    j = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  const d = j as Partial<PhdwinDb> | null;
  if (!d || d.kind !== PHDWIN_DB_KIND || typeof d.tables !== "object" || !d.tables) return null;
  return { kind: PHDWIN_DB_KIND, version: Number(d.version ?? 1), database: String(d.database ?? "PHDWin"), exportedAt: d.exportedAt, tables: d.tables };
}

type Row = Record<string, Cell>;
const tableRows = (db: PhdwinDb, name: string): Row[] => {
  const t = db.tables[name];
  if (!t) return [];
  return t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i] ?? null])));
};
const num = (v: Cell | undefined): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: Cell | undefined): string => (v == null ? "" : String(v).trim());
const bool = (v: Cell | undefined) => v === true || v === 1 || v === "1" || v === "True" || v === "true";
/** A PHDWin date as YYYY-MM-DD, or null for "not set" (1799-12-31, 1900-01-01) or blank. */
const dateOf = (v: Cell | undefined): string | null => {
  const s = str(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const y = Number(s.slice(0, 4));
  return y <= 1900 ? null : s;
};
const dayNo = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;
const daysBetween = (a: string, b: string) => dayNo(b) - dayNo(a);
const blankish = (s: string) => !s || /^unknown$/i.test(s);

/** PHDWin's own results for a case in a scenario (Eco.Aggregates), in barrels, mcf and dollars. */
export interface PhdwinResult {
  scenario: string;
  oilRemaining: number;
  gasRemaining: number;
  netCf: number;
  pv: number;
  /** The rate PHDWin discounted at (the scenario's primary rate). */
  rate: number;
  /** Last month of production (the month before PHDWin's ECL date), or null. */
  lastMonth: string | null;
}

export interface PhdwinImport {
  name: string;
  book: Book;
  /** PHDWin's results by the app's case id, for the Default scenario (and others by name). */
  results: Map<string, PhdwinResult[]>;
  /** What was read, and what was left behind or guessed, in plain words. */
  notes: string[];
}

const PRODUCT = { gas: 1, oil: 2, water: 3, wells: 4, daysOn: 5, ngl: 11 } as const;
const STREAM_LABEL: Record<number, string> = { 0: "Base", 1: "Shrunk volume", 2: "Revenue", 3: "Operating cost", 4: "Transport cost", 5: "Other cost", 6: "Well cost", 7: "Fixed cost", 8: "Production tax", 9: "Local tax" };
export const TEXAS_MODEL: TaxModel = { id: "phdwin-tx", name: "Texas (as PHDWin figures it)", oil: 0.046, gas: 0.075, local: 0.025, localAfterSev: true };
const UNIT_BY_CODE: Record<number, UnitType> = { 1: "gel", 20: "aggregate", 23: "sumPlot", 25: "projection", 26: "nonGel" };

/** A decline segment moved on by `months` along its own curve: its rate and decline where it then stands. */
export function advanceSegment(s: Segment, months: number): Segment | null {
  if (months <= 0) return s;
  const len = s.months ?? Infinity;
  if (months >= len) return null;
  const left = Number.isFinite(len) ? len - months : undefined;
  if (s.kind === "flat" || s.kind === "table") {
    if (s.kind === "table") return { ...s, rates: (s.rates ?? []).slice(Math.floor(months)), months: left };
    return { ...s, months: left };
  }
  if (s.kind !== "arps") return { ...s, months: left };
  const qi = s.qi ?? 0;
  const di = s.di ?? 0;
  const b = s.b ?? 0;
  const dmin = s.dmin ?? 0;
  const t = months / 12;
  let q: number;
  let d: number;
  if ((dmin > 0 && di <= dmin) || b <= 0.001) {
    const k = dmin > 0 && di <= dmin ? dmin : di;
    q = qi * Math.exp(-k * t);
    d = di;
  } else {
    const tStar = dmin > 0 ? (di / dmin - 1) / (b * di) : Infinity;
    if (t <= tStar) {
      q = qi / (1 + b * di * t) ** (1 / b);
      d = di / (1 + b * di * t);
    } else {
      const qStar = qi / (1 + b * di * tStar) ** (1 / b);
      q = qStar * Math.exp(-dmin * (t - tStar));
      d = dmin;
    }
  }
  return { ...s, qi: q, di: d, ...(left != null ? { months: left } : {}) };
}

/** Segments moved on by `months` (whole segments that have run out are dropped). */
export function advanceSegments(xs: Segment[], months: number): Segment[] {
  let m = months;
  const out: Segment[] = [];
  for (let i = 0; i < xs.length; i++) {
    const s = xs[i]!;
    const last = i === xs.length - 1;
    const len = last ? Infinity : (s.months ?? Infinity);
    if (m <= 0) {
      out.push(s);
      continue;
    }
    if (m >= len) {
      m -= len;
      continue;
    }
    const a = advanceSegment(last ? { ...s, months: undefined } : s, m);
    if (a) out.push(last && s.months != null ? { ...a, months: Math.max(0, s.months - m) } : a);
    m = 0;
  }
  return out;
}

const CLASS: Record<string, ResourceCategory> = { PB: "PROB", PS: "POSS", C1: "C1", C2: "C2", C3: "C3", LE: "U1", BE: "U2", HE: "U3" };
function categoryOf(classAbbr: string, catAbbr: string): ResourceCategory {
  if (classAbbr === "PV" || classAbbr === "NA" || !classAbbr) {
    if (catAbbr === "UD") return "PUD";
    if (catAbbr === "PD" || catAbbr === "NA" || !catAbbr) return "PDP";
    return "PDNP";
  }
  return CLASS[classAbbr] ?? "PDP";
}

const FLAT_MARKET: Market = {
  oil_diff: 0,
  gas_diff: 0,
  btu_factor: 1,
  ngl_pct_wti: 0,
  ngl_yield_bbl_per_mmcf: 0,
  gathering_per_mcf: 0,
  transport_per_bbl: 0,
  sev_tax_oil_pct: 0,
  sev_tax_gas_pct: 0,
  ad_val_pct: 0,
  water_disposal_per_bbl: 0,
};

/** A PHDWin project, as a project here. */
export function readPhdwinDb(db: PhdwinDb, opts: { qualifier?: number } = {}): PhdwinImport {
  const notes: string[] = [];
  const qual = opts.qualifier ?? 1;
  const t = (n: string) => tableRows(db, n);
  const linkDates = new Map(t("Corp.LinkDate").map((r) => [num(r.LinkDateId), r]));
  const dateOfLink = (id: Cell | undefined) => dateOf(linkDates.get(num(id))?.LinkDate);

  // ---- scenarios and the project's dates ----
  const scenLabels = new Map(t("Corp.Scenario").map((r) => [num(r.CorpScenarioId), str(r.Label)]));
  const scenSettings = t("Corp.ScenarioSettings").sort((a, b) => num(a.CorpScenarioId) - num(b.CorpScenarioId));
  const first = scenSettings.find((r) => num(r.CorpScenarioId) === 1) ?? scenSettings[0];
  const reportDate = dateOf(first?.ReportDate) ?? `${new Date().toISOString().slice(0, 7)}-01`;
  const asOfOf = (d: string) => addMonths(d.slice(0, 7), -1);
  const asOf = asOfOf(reportDate);
  const forecastStart = `${addMonths(asOf, 1)}-01`;
  const discountOf = (m: number): "continuous" | "endMonth" | "midMonth" => (m === 2 ? "continuous" : m === 1 ? "endMonth" : "midMonth");
  const primary = (r: Row | undefined) => (r ? num(r.PrimaryDiscount) : 0.1);
  if (first && num(first.DiscountingMethod) !== 2)
    notes.push(`PHDWin's discounting method ${num(first.DiscountingMethod)} was read as ${discountOf(num(first.DiscountingMethod))} (only method 2, continuous, is confirmed).`);

  const settings = defaultSettings(asOf);
  settings.market = { ...FLAT_MARKET };
  settings.conventions = { ...PHDWIN_CONVENTIONS, discount: discountOf(num(first?.DiscountingMethod ?? 2)), discountDate: dateOf(first?.DiscountDate) ?? reportDate };
  const maxYears = num(first?.MaxEcoYears) || 50;
  settings.econLimit = { mode: "cashflow", lossUsd: 0, consecutiveMonths: 1, cut: "max", maxLifeMonths: Math.round(maxYears * 12) };
  settings.pwRates = [...new Set(scenSettings.map(primary).filter((x) => x > 0))];
  settings.costEscPct = 0;

  // ---- lookups ----
  const rsvClass = new Map(t("Corp.RsvClass").map((r) => [num(r.RsvClassSortNumber), str(r.Abbr)]));
  const rsvCat = new Map(t("Corp.RsvCategory").map((r) => [num(r.RsvCatSortNumber), str(r.Abbr)]));
  const idCodeName = new Map(t("Corp.IdCodes").map((r) => [num(r.CorpIdCodeId), str(r.Label)]));
  const invCat = new Map(t("Corp.InvestmentCat").map((r) => [num(r.InvestmentCatId), str(r.Label)]));

  // ---- cases ----
  const rawCases = t("Cases.Cases").sort((a, b) => num(a.CaseCaseId) - num(b.CaseCaseId));
  const idOf = new Map<number, string>();
  const cases = new Map<number, WellCase>();
  for (const r of rawCases) {
    const pid = num(r.CaseCaseId);
    const id = newId();
    idOf.set(pid, id);
    const lat = num(r.Latitude);
    const lon = num(r.Longitude);
    const major = num(r.MajorPhaseId);
    const c: WellCase = {
      id,
      name: str(r.Label) || `Case ${pid}`,
      api: str(r.BaseApiCode),
      lease: "",
      operator: str(r.OperatorName),
      category: "PDP",
      wi: 1,
      nri: 0.875,
      history: [],
      capex: [],
      loeFixed: 0,
      loeVarBoe: 0,
      meta: {},
      source: `PHDWin ${db.database}`,
      ...(blankish(str(r.Field)) ? {} : { field: str(r.Field) }),
      ...(blankish(str(r.Reservoir)) ? {} : { formation: str(r.Reservoir) }),
      ...(str(r.County) ? { county: str(r.County) } : {}),
      ...(str(r.State) ? { state: str(r.State) } : {}),
      ...(str(r.Country) ? { country: str(r.Country) } : {}),
      ...(lat && lon ? { lat, lon, location: { system: "EPSG:4326", x: lon, y: lat } } : {}),
      ...(num(r.LateralLength) > 0 ? { lateralFt: num(r.LateralLength) } : {}),
      ...(major === 1 ? { majorPhase: "gas" as const } : major === 2 ? { majorPhase: "oil" as const } : {}),
    } as WellCase;
    cases.set(pid, c);
  }
  const at = (pid: Cell | undefined) => cases.get(num(pid));

  // ID codes (the API number among them).
  for (const r of t("Cases.IdCodeEntry")) {
    const c = at(r.CaseCaseId);
    const name = idCodeName.get(num(r.CorpIdCodeId));
    const v = str(r.StringValue) || (r.DoubleValue != null ? str(r.DoubleValue) : "") || (dateOf(r.DateValue) ?? "");
    if (!c || !name || !v) continue;
    c.idCodes = { ...(c.idCodes ?? {}), [name]: v };
    if (name === "API_Number" && !c.api) c.api = v;
  }

  // Categories.
  for (const r of t("Cases.PRMSQualifier")) {
    if (num(r.QualifierId) !== qual) continue;
    const c = at(r.CaseId);
    if (c) c.category = categoryOf(rsvClass.get(num(r.RsvClassSortNumber)) ?? "", rsvCat.get(num(r.RsvCatSortNumber)) ?? "");
  }

  // Ownership: the first line is the starting interest; a later line is a reversion.
  const own = t("Cases.Ownership")
    .filter((r) => num(r.CorpQualifierId) === qual)
    .sort((a, b) => num(a.Sequence) - num(b.Sequence));
  for (const r of own) {
    const c = at(r.CaseCaseId);
    if (!c) continue;
    if (num(r.CorpProductId) !== -1 && num(r.Sequence) <= 1) notes.push(`${c.name}: an interest for one product only; read as the interest for all.`);
    if (num(r.Sequence) <= 1) {
      c.wi = num(r.WI);
      c.nri = num(r.NRI);
      if (c.wi === 0 && c.nri > 0) c.interest = num(r.ORRI) > 0 ? "orri" : "royalty";
      if (num(r.NPI) > 0) notes.push(`${c.name}: a net profits interest (${num(r.NPI)}) was not brought over.`);
    } else if (!c.reversion) {
      const month = dateOfLink(r.CorpLinkDateId);
      const rev: Reversion = month ? { trigger: "month", month: month.slice(0, 7), wi: num(r.WI), nri: num(r.NRI) } : { trigger: "payout", payoutMultiple: 1, wi: num(r.WI), nri: num(r.NRI) };
      c.reversion = rev;
      notes.push(`${c.name}: a reversion (PHDWin type ${num(r.ReversionType)}) read as ${month ? `on ${month.slice(0, 7)}` : "at payout"}; check it.`);
    }
  }

  // History: one set of months per case (the base scenario, else the first PHDWin kept).
  const hist = new Map<number, Map<number, Row[]>>();
  for (const r of t("Cases.MonthlyProduction")) {
    const cid = num(r.CaseCaseId);
    const by = hist.get(cid) ?? new Map<number, Row[]>();
    const s = num(r.CorpScenarioId);
    by.set(s, [...(by.get(s) ?? []), r]);
    hist.set(cid, by);
  }
  for (const [cid, by] of hist) {
    const c = cases.get(cid);
    if (!c) continue;
    const pick = by.get(0) ?? by.get(1) ?? [...by.entries()].sort((a, b) => a[0] - b[0])[0]![1];
    const months = new Map<string, ProdMonth>();
    for (const r of pick) {
      const d = dateOf(r.ProductionMonth);
      if (!d) continue;
      const m = d.slice(0, 7);
      const h = months.get(m) ?? { month: m, oil: 0, gas: 0 };
      const v = num(r.ProductionAmount);
      const p = num(r.CorpProductId);
      if (p === PRODUCT.oil) h.oil = v;
      else if (p === PRODUCT.gas) h.gas = v;
      else if (p === PRODUCT.water) h.water = v;
      else if (p === PRODUCT.ngl) h.ngl = v;
      else if (p === PRODUCT.daysOn) h.days = v;
      months.set(m, h);
    }
    c.history = [...months.values()].filter((h) => h.month <= asOf).sort((a, b) => a.month.localeCompare(b.month));
  }

  // Forecasts: case -> qualifier -> product -> projection -> segments.
  const pqs = t("Cases.ProjectionQualifier").filter((r) => num(r.CorpQualifierId) === qual);
  const pqById = new Map(pqs.map((r) => [num(r.CaseProjectionQualifierId), r]));
  const modelOf = new Map(t("Model.MML_CaseProdModelLink").map((r) => [num(r.CaseProductProjectionId), num(r.ModelProjectionId)]));
  const projById = new Map(t("Model.Projection").map((r) => [num(r.ModelProjectionId), r]));
  const segsOf = new Map<number, Row[]>();
  for (const s of t("Model.ProjSegment")) segsOf.set(num(s.ModelProjectionId), [...(segsOf.get(num(s.ModelProjectionId)) ?? []), s]);
  const deckSegs = new Map<number, Row[]>();
  for (const s of t("Model.ProjDeckSegment")) deckSegs.set(num(s.ModelProjSegmentId), [...(deckSegs.get(num(s.ModelProjSegmentId)) ?? []), s]);
  const starts = new Map<number, string>();
  for (const pp of t("Cases.ProductProjection")) {
    const q = pqById.get(num(pp.CaseProjectionQualifierId));
    const c = q && at(q.CaseCaseId);
    if (!c || !q) continue;
    const prod = num(pp.ProductId);
    const stream = prod === PRODUCT.oil ? "oil" : prod === PRODUCT.gas ? "gas" : prod === PRODUCT.water ? "water" : null;
    if (!stream) continue; // Well count, ratios and others: see the note below.
    const proj = projById.get(modelOf.get(num(pp.CaseProductProjectionId)) ?? -1);
    if (!proj) continue;
    const start = dateOfLink(proj.LinkDateId) ?? forecastStart;
    const segs: Segment[] = [];
    for (const s of (segsOf.get(num(proj.ModelProjectionId)) ?? []).sort((a, b) => num(a.Segment) - num(b.Segment))) {
      const months = num(s.SegmentLength) / SEC_PER_MONTH;
      const type = num(s.ProjectionType);
      if (type === 1) {
        segs.push({ kind: "arps", qi: num(s.Qi) / DAYS, di: num(s.Decline), b: num(s.BFactor), dmin: num(s.DMin), months });
      } else if (type === 10) {
        // Scheduled volumes: a monthly value held to a month offset.
        const ds = (deckSegs.get(num(s.ModelProjSegmentId)) ?? []).sort((a, b) => num(a.Sequence) - num(b.Sequence));
        const rates: number[] = [];
        for (const d of ds) while (rates.length < num(d.MonthOffset)) rates.push(num(d.ProductValue) / DAYS);
        segs.push({ kind: "table", rates, months: rates.length || months });
      } else {
        notes.push(`${c.name}: a ${stream} segment of PHDWin type ${type} was not brought over.`);
      }
    }
    if (!segs.length) continue;
    const ahead = daysBetween(start, forecastStart) / DAYS;
    const pid = num(q.CaseCaseId);
    const prev = starts.get(pid);
    if (!prev || start < prev) starts.set(pid, start);
    const moved = ahead > 0 ? advanceSegments(segs, ahead) : segs;
    c.forecast = {
      ...(c.forecast ?? {}),
      [stream]: "segments",
      segments: { ...(c.forecast?.segments ?? {}), [stream]: { segments: moved.length ? moved : [{ kind: "flat", qi: 0 }] } },
    };
  }
  const otherProj = t("Cases.ProductProjection").filter((pp) => ![PRODUCT.oil, PRODUCT.gas, PRODUCT.water, PRODUCT.wells].includes(num(pp.ProductId) as 1));
  if (otherProj.length) notes.push(`${otherProj.length} projection(s) of other products (ratios, NGL and so on) were not brought over.`);
  for (const [pid, c] of cases) {
    if (!c.forecast?.segments) continue;
    // A stream PHDWin does not project makes nothing (rather than a fit to history).
    const segs = { ...c.forecast.segments };
    const f = { ...c.forecast };
    for (const s of ["oil", "gas", "water"] as const) {
      if (!segs[s]) {
        segs[s] = { segments: [{ kind: "flat", qi: 0 }] };
        f[s] = "segments";
      }
    }
    c.forecast = { ...f, segments: segs };
    const start = starts.get(pid);
    if (!c.history.some((h) => h.oil > 0 || h.gas > 0) && start) {
      c.startMonth = start > forecastStart ? start.slice(0, 7) : forecastStart.slice(0, 7);
      // A start part way through a month: nothing until that day, then the curve (volumes are figured by the day).
      const day = Number(start.slice(8, 10));
      if (start > forecastStart && day > 1) {
        const wait: Segment = { kind: "flat", qi: 0, months: (day - 1) / DAYS, note: `PHDWin starts it on ${start}` };
        const segs = { ...c.forecast.segments };
        for (const s of ["oil", "gas", "water"] as const) {
          const x = segs[s];
          if (x?.segments.length && x.segments.some((g) => (g.qi ?? 0) > 0 || g.kind === "table"))
            segs[s] = { ...x, segments: [wait, ...x.segments.map((g, i) => (i === 0 && g.qi == null ? { ...g, qi: 0 } : g))] };
        }
        c.forecast = { ...c.forecast, segments: segs };
      }
    }
  }

  // PHDWin charges a case's state production taxes from its own state tables (not in the project database): use
  // ours. Texas as PHDWin figures it: 4.6% oil, 7.5% gas, and a 2.5% local tax on revenue less severance.
  let texas = false;
  for (const c of cases.values()) {
    const st = (c.state ?? "").toUpperCase();
    if (!st || !(c.country ?? "USA").toUpperCase().startsWith("US")) continue;
    if (st === "TX") {
      texas = true;
      c.econ = { ...(c.econ ?? {}), taxModelId: TEXAS_MODEL.id };
    } else c.econ = { ...(c.econ ?? {}), severance: { state: st } };
  }
  if (texas) settings.taxModels = [{ ...TEXAS_MODEL }];
  const states = [...new Set([...cases.values()].map((c) => (c.state ?? "").toUpperCase()).filter((x) => x && x !== "TX"))];
  if (states.length) notes.push(`Production taxes for ${states.join(", ")} come from this app's state table; PHDWin's own rates (and any local tax) may differ, so check them.`);

  // Prices and costs: case -> product stream -> deck -> segments.
  const streams = new Map(t("Cases.ProductStream").filter((r) => num(r.CorpQualifierId) === qual).map((r) => [num(r.CaseProductStreamId), r]));
  const deckOf = new Map(t("Model.MM_StreamDeckModelDeck").map((r) => [num(r.ProdStreamDeckId), num(r.ModelDeckId)]));
  const decks = new Map(t("Model.Deck").map((r) => [num(r.ModelDeckId), r]));
  const dsegs = new Map<number, Row[]>();
  for (const s of t("Model.DeckSegment")) dsegs.set(num(s.ModelDeckId), [...(dsegs.get(num(s.ModelDeckId)) ?? []), s]);
  /** A deck as values from a month on (the first from the forecast start when it began before). */
  const stepsOf = (deckId: number): { from: string; to: string | null; v: number }[] => {
    const d = decks.get(deckId);
    let from = (dateOfLink(d?.LinkDateId) ?? forecastStart).slice(0, 7);
    if (from < forecastStart.slice(0, 7)) from = forecastStart.slice(0, 7);
    const out: { from: string; to: string | null; v: number }[] = [];
    for (const s of (dsegs.get(deckId) ?? []).sort((a, b) => num(a.Sequence) - num(b.Sequence))) {
      const len = num(s.Length);
      const to = len > 0 ? addMonths(from, Math.round(len) - 1) : null;
      out.push({ from, to, v: num(s.SegmentValue) });
      if (to == null) break;
      from = addMonths(to, 1);
    }
    return out;
  };
  const oilPrice = new Map<number, ReturnType<typeof stepsOf>>();
  const gasPrice = new Map<number, ReturnType<typeof stepsOf>>();
  const nglPrice = new Map<number, ReturnType<typeof stepsOf>>();
  const left = new Map<string, number>();
  for (const p of t("Model.ProdStreamDeck")) {
    if (num(p.CorpQualifierId) !== qual) continue;
    const ps = streams.get(num(p.CaseProductStreamId));
    const c = ps && at(ps.CaseId);
    if (!c || !ps) continue;
    const prod = num(ps.CorpProductId);
    const stream = num(ps.CorpStreamId);
    const type = num(p.CorpDeckTypesId);
    const steps = stepsOf(deckOf.get(num(p.ProdStreamDeckId)) ?? -1);
    if (!steps.length) continue;
    const cid = num(ps.CaseId);
    const cost = (key: keyof CostStep) => {
      if (steps.length === 1) {
        if (key === "loeFixed") c.loeFixed = steps[0]!.v;
        else c.econ = { ...(c.econ ?? {}), [key]: steps[0]!.v };
      } else {
        const cs = [...(c.econ?.costSteps ?? []), ...steps.map((s) => ({ from: s.from, [key]: s.v }) as CostStep)];
        c.econ = { ...(c.econ ?? {}), costSteps: cs.sort((a, b) => a.from.localeCompare(b.from)) };
      }
    };
    const fee = (key: keyof Market) => {
      c.econ = { ...(c.econ ?? {}), market: { ...(c.econ?.market ?? {}), [key]: steps[0]!.v } };
      if (steps.length > 1) notes.push(`${c.name}: ${key} changes over time in PHDWin; the first value was used.`);
    };
    if (type === 2 && stream === 2 && prod === PRODUCT.oil) oilPrice.set(cid, steps);
    else if (type === 2 && stream === 2 && prod === PRODUCT.gas) gasPrice.set(cid, steps);
    else if (type === 2 && stream === 2 && prod === PRODUCT.ngl) nglPrice.set(cid, steps);
    else if (type === 9 && stream === 7) cost("loeFixed");
    else if (type === 9 && stream === 3 && prod === PRODUCT.oil) cost("loeOilBbl");
    else if (type === 9 && stream === 3 && prod === PRODUCT.gas) cost("loeGasMcf");
    else if (type === 9 && stream === 3 && prod === PRODUCT.water) cost("waterPerBbl");
    else if (type === 9 && stream === 4 && prod === PRODUCT.oil) fee("transport_per_bbl");
    else if (type === 9 && stream === 4 && prod === PRODUCT.gas) fee("gathering_per_mcf");
    else {
      const k = `${STREAM_LABEL[stream] ?? `stream ${stream}`} (product ${prod}, deck type ${type})`;
      left.set(k, (left.get(k) ?? 0) + 1);
    }
  }
  for (const [k, n] of left) notes.push(`${k}: on ${n} case(s), not brought over.`);
  // The project's flat prices are the ones most cases use; a case with others carries its own.
  const common = (m: Map<number, ReturnType<typeof stepsOf>>) => {
    const count = new Map<number, number>();
    for (const s of m.values()) if (s.length === 1) count.set(s[0]!.v, (count.get(s[0]!.v) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  };
  settings.wti = common(oilPrice);
  settings.hh = common(gasPrice);
  for (const [cid, c] of cases) {
    const steps: PriceStep[] = [];
    const add = (m: Map<number, ReturnType<typeof stepsOf>>, key: "oil" | "gas" | "ngl", base: number | null) => {
      const s = m.get(cid);
      if (!s) {
        // No price in PHDWin: that product earns nothing.
        if (key !== "ngl" && base) steps.push({ from: forecastStart.slice(0, 7), [key]: 0 });
        return;
      }
      if (s.length === 1 && base != null && s[0]!.v === base) return;
      for (const x of s) steps.push({ from: x.from, to: x.to, [key]: x.v });
    };
    add(oilPrice, "oil", settings.wti);
    add(gasPrice, "gas", settings.hh);
    add(nglPrice, "ngl", null);
    if (steps.length && !c.unit) c.econ = { ...(c.econ ?? {}), priceSteps: steps };
  }

  // Investments (thousands of dollars).
  for (const r of t("Cases.Investment")) {
    if (num(r.CorpQualifierId) !== qual) continue;
    const c = at(r.CaseCaseId);
    if (!c) continue;
    const tang = num(r.TangibleValue);
    const intang = num(r.InTangibleValue);
    const total = (tang + intang) * 1000;
    const d = dateOfLink(r.CorpLinkDateId) ?? forecastStart;
    const inv: Investment = {
      month: d.slice(0, 7),
      usd: total,
      ...(str(r.Label) ? { note: str(r.Label) } : {}),
      ...(invCat.get(num(r.DepreciationCatId)) ? { category: invCat.get(num(r.DepreciationCatId))! } : {}),
      ...(total > 0 ? { intangiblePct: (intang * 1000) / total } : {}),
      ...(num(r.InvestmentMultiplier) !== 1 && r.InvestmentMultiplier != null ? { mult: num(r.InvestmentMultiplier) } : {}),
      ...(num(r.InService) > 0 ? { inServiceDays: num(r.InService) } : {}),
    };
    c.capex = [...c.capex, inv].sort((a, b) => a.month.localeCompare(b.month));
  }

  // Each case's own life and stop date in the first scenario.
  for (const r of t("Cases.ScenarioSettings")) {
    if (num(r.CorpScenarioId) !== num(first?.CorpScenarioId ?? 1)) continue;
    const c = at(r.CaseCaseId);
    if (!c) continue;
    const yrs = num(r.MaxEcoYears);
    const kill = dateOfLink(r.KillDateLinkId);
    const lim: Partial<EconLimit> = {};
    if (yrs > 0 && Math.abs(yrs - maxYears) > 1e-9) lim.maxLifeMonths = Math.round(yrs * 12);
    if (kill) lim.stopMonth = kill.slice(0, 7);
    if (Object.keys(lim).length) c.econ = { ...(c.econ ?? {}), econLimit: { ...(c.econ?.econLimit ?? {}), ...lim } };
  }

  // Incrementals and recompletions (Cases.LinksCaseGroup): a child sits one level under its parent.
  const incProps = new Map(t("Cases.IncrementalProperties").filter((r) => num(r.CorpScenarioId) === 1).map((r) => [num(r.CaseId), r]));
  const tree = t("Cases.LinksCaseGroup").filter((r) => num(r.CorpScenarioId) === 1 && num(r.CaseId) > 0);
  const byNode = new Map(tree.map((r) => [str(r.LinkNode), r]));
  const parentNode = (node: string) => node.replace(/[^/]+\/$/, "");
  for (const r of tree) {
    const up = byNode.get(parentNode(str(r.LinkNode)));
    const child = at(r.CaseId);
    const parent = up && at(up.CaseId);
    if (!child || !parent) continue;
    const type = num(r.GroupType);
    if (type === 8) {
      const p = incProps.get(num(r.CaseId));
      const linked: NonNullable<WellCase["parent"]>["linked"] = [];
      if (!p || bool(p.ProjectionsAll)) linked.push("forecast");
      if (!p || bool(p.Ownership)) linked.push("ownership");
      if (!p || bool(p.Investments) || bool(p.Expenses)) linked.push("costs");
      if (!p || bool(p.Revenue)) linked.push("prices");
      if (!p || bool(p.GeneralInfo)) linked.push("info");
      child.parent = { id: parent.id, linked };
      notes.push(`${child.name}: an incremental case of ${parent.name}. PHDWin reports it as the difference from ${parent.name}; here it runs as a case of its own (${child.category}).`);
    } else if (type === 7) {
      const pq = pqs.find((q) => num(q.CaseCaseId) === num(r.CaseId));
      child.zone = { parentId: parent.id, start: "after", delayMonths: Math.max(0, Math.round(num(pq?.RecompletionOffset))), recompleteUsd: 0 };
      if (child.category === "PDP") child.category = "PDNP";
    }
  }

  // Group cases (Groups.LinksGroups with Groups.CaseProperty).
  const groupProps = new Map(t("Groups.CaseProperty").filter((r) => num(r.CorpScenarioId) === 1).map((r) => [num(r.CaseId), r]));
  const gtree = t("Groups.LinksGroups").filter((r) => num(r.CorpScenarioId) === 1 && num(r.CaseId) > 0);
  const gnodes = new Map(gtree.map((r) => [str(r.LinkNode), r]));
  const members = new Map<number, number[]>();
  const econGroup = new Set<number>();
  for (const r of gtree) {
    const up = gnodes.get(parentNode(str(r.LinkNode)));
    if (!up) continue;
    const g = num(up.CaseId);
    members.set(g, [...(members.get(g) ?? []), num(r.CaseId)]);
    if (bool(r.EconomicGrp)) econGroup.add(g);
  }
  for (const [g, ms] of members) {
    const c = cases.get(g);
    if (!c) continue;
    const code = num(groupProps.get(g)?.SumPlot);
    const type: UnitType = econGroup.has(g) ? "gel" : (UNIT_BY_CODE[code] ?? "sumPlot");
    c.unit = { type, members: ms.map((m) => idOf.get(m)).filter((x): x is string => !!x), compiled: null };
    // A group's volumes come from its members; PHDWin's own copy of them is not needed.
    c.history = [];
    delete c.forecast;
    if (!UNIT_BY_CODE[code] && !econGroup.has(g)) notes.push(`${c.name}: PHDWin group type ${code} read as a sum plot; check it.`);
  }
  if (members.size) notes.push(`${members.size} group case(s) brought over; their types come from PHDWin's codes, so check each one, then Compile.`);

  // Risk (Cases.RiskCaseGroup): each level's chance, multiplied down the tree.
  const risk = t("Cases.RiskCaseGroup").filter((r) => num(r.CorpScenarioId) === 1);
  const rnodes = new Map(risk.map((r) => [str(r.LinkNode), r]));
  for (const r of risk) {
    const c = at(r.CaseId);
    if (!c) continue;
    let p = 1;
    for (let node = str(r.LinkNode); node && node !== "/"; node = parentNode(node)) {
      const n = rnodes.get(node);
      if (n && num(n.CaseId) > 0) p *= n.IncrementalRisk == null ? 1 : num(n.IncrementalRisk);
    }
    if (p < 1) c.riskTree = { id: newId(), name: "Chance from PHDWin", p } satisfies RiskNode;
  }

  // Prospects (development projects with offsets).
  const devProjects: DevProject[] = [];
  const projStart = new Map(t("Prospects.ScenarioProjects").filter((r) => num(r.ScenarioId) === 1).map((r) => [num(r.ProjectId), dateOf(r.StartDate)]));
  const projId = new Map<number, string>();
  for (const r of t("Prospects.Projects")) {
    const id = newId();
    projId.set(num(r.ProjectId), id);
    devProjects.push({ id, name: str(r.Label) || `Project ${num(r.ProjectId)}`, start: projStart.get(num(r.ProjectId)) ?? forecastStart });
  }
  const caseStart = new Map(t("Cases.ScenarioSettings").filter((r) => num(r.CorpScenarioId) === 1).map((r) => [num(r.CaseCaseId), linkDates.get(num(r.StartDateLinkId))]));
  for (const r of t("Prospects.Membership")) {
    if (num(r.ScenarioId) !== 1 || !bool(r.LinkedToProject)) continue;
    const c = at(r.CaseId);
    const pj = projId.get(num(r.ProjectId));
    if (!c || !pj) continue;
    c.prospect = { projectId: pj, offsetDays: num(caseStart.get(num(r.CaseId))?.Offset) };
  }

  // Scenarios after the first.
  const scenarios: Scenario[] = [];
  const caseIdsIn = (sid: number) => t("Cases.ScenarioSettings").filter((r) => num(r.CorpScenarioId) === sid).map((r) => idOf.get(num(r.CaseCaseId))).filter((x): x is string => !!x);
  for (const r of scenSettings) {
    const sid = num(r.CorpScenarioId);
    if (sid === num(first?.CorpScenarioId)) continue;
    const ids = caseIdsIn(sid);
    const rd = dateOf(r.ReportDate);
    scenarios.push({
      id: `phdwin-${sid}`,
      name: scenLabels.get(sid) || `Scenario ${sid}`,
      ...(rd && rd !== reportDate ? { asOf: asOfOf(rd) } : {}),
      ...(num(r.MaxEcoYears) && num(r.MaxEcoYears) !== maxYears ? { maxLifeMonths: Math.round(num(r.MaxEcoYears) * 12) } : {}),
      discount: discountOf(num(r.DiscountingMethod)),
      discountDate: dateOf(r.DiscountDate) ?? reportDate,
      ...(ids.length && ids.length < cases.size ? { caseIds: ids } : {}),
      notes: `From PHDWin. Primary discount rate ${(primary(r) * 100).toFixed(2).replace(/\.?0+$/, "")}% (shown in the present worth profile).`,
    });
  }
  const quals = t("Corp.Qualifier").filter((r) => num(r.CorpQualifierId) !== qual);
  if (quals.length) notes.push(`Read the "${str(t("Corp.Qualifier").find((r) => num(r.CorpQualifierId) === qual)?.Label) || "Default"}" qualifier; ${quals.map((q) => `"${str(q.Label)}"`).join(", ")} not brought over (no case uses ${quals.length > 1 ? "them" : "it"} differently here, or it needs its own import).`);

  // PHDWin's own results, to compare with.
  const results = new Map<string, PhdwinResult[]>();
  const primaryBy = new Map(scenSettings.map((r) => [num(r.CorpScenarioId), primary(r)]));
  for (const r of t("Eco.Aggregates")) {
    const id = idOf.get(num(r.CaseId));
    if (!id) continue;
    const ecl = dateOf(r.ECLDate);
    const sid = num(r.ScenarioId);
    const res: PhdwinResult = {
      scenario: scenLabels.get(sid) ?? String(sid),
      oilRemaining: num(r.OilRemainingReserves),
      gasRemaining: num(r.GasRemainingReserves),
      netCf: num(r.ValueMUndiscounted) * 1000,
      pv: num(r.ValueMDiscounted) * 1000,
      rate: primaryBy.get(sid) ?? 0.1,
      lastMonth: ecl ? addMonths(ecl.slice(0, 7), -1) : null,
    };
    const list = results.get(id) ?? [];
    if (sid === num(first?.CorpScenarioId ?? 1)) list.unshift(res);
    else list.push(res);
    results.set(id, list);
  }

  const book: Book = {
    cases: [...cases.values()],
    settings,
    ...(scenarios.length ? { scenarios } : {}),
    ...(devProjects.length ? { devProjects } : {}),
  };
  const name = db.database.replace(/^Phd_/i, "") || "PHDWin project";
  notes.unshift(
    `Read ${cases.size} case(s) from PHDWin database ${db.database}: effective date ${asOf} (PHDWin report date ${reportDate}), ${Math.round(primary(first) * 100)}% primary discount, PHDWin's monthly volumes and continuous discounting, Max Cum Cash Flow limit, ${maxYears}-year life.`,
  );
  return { name: `PHDWin ${name}`, book, results, notes };
}

/** How close the app comes to PHDWin's own results for a case (Default scenario), as fractions of PHDWin's. */
export function compareWithPhdwin(want: PhdwinResult, got: { oil: number; gas: number; netCf: number; pv: number }): { oil: number; gas: number; netCf: number; pv: number } {
  const rel = (a: number, b: number) => (Math.abs(b) < 1 ? Math.abs(a - b) : Math.abs(a - b) / Math.abs(b));
  return { oil: rel(got.oil, want.oilRemaining), gas: rel(got.gas, want.gasRemaining), netCf: rel(got.netCf, want.netCf), pv: rel(got.pv, want.pv) };
}


/**
 * Each case run here against PHDWin's own result (Default scenario): which agree within `tol` (a fraction) on
 * remaining oil and gas, cash flow and present worth, and which do not.
 */
export function checkAgainstPhdwin(
  book: Book,
  runs: Map<string, { econ: { gross: { oil: number; gas: number }; netCf: number; pv: Record<string, number | undefined> } | null }>,
  results: Map<string, PhdwinResult[]>,
  tol = 0.005,
): { checked: number; agree: number; differ: { name: string; what: string }[] } {
  let checked = 0;
  let agree = 0;
  const differ: { name: string; what: string }[] = [];
  for (const c of book.cases) {
    const want = results.get(c.id)?.[0];
    if (!want || c.unit) continue;
    if (!(Math.abs(want.netCf) > 0 || want.oilRemaining > 0 || want.gasRemaining > 0)) continue;
    const e = runs.get(c.id)?.econ;
    checked++;
    if (!e) {
      differ.push({ name: c.name, what: "did not run here" });
      continue;
    }
    const key = String(Math.round(want.rate * 100));
    const d = compareWithPhdwin(want, { oil: e.gross.oil, gas: e.gross.gas, netCf: e.netCf, pv: e.pv[key] ?? 0 });
    const off = (Object.entries(d) as [string, number][]).filter(([, v]) => v > tol);
    if (!off.length) agree++;
    else differ.push({ name: c.name, what: off.map(([k, v]) => `${k === "netCf" ? "cash flow" : k === "pv" ? `PV${key}` : k} ${(v * 100).toFixed(1)}%`).join(", ") });
  }
  return { checked, agree, differ };
}
