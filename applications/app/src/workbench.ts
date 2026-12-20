// The evaluator's book and what the app does with it: import production, forecast each well, run economics,
// classify under SEC or SPE-PRMS and build the dashboard. Every number comes from src/engine (the twin of the
// Rust engine); this file only wires it together. Until sign-in and the API land (phase 3) the book lives in
// the browser.
import type { Scenario } from "./scenarios.ts";
import type { ExportSpec, ReportFlags, ReportGroup, SavedRun } from "./exportsuite.ts";
import { type QualifierUse, resolveWell, type Versions } from "./qualifiers.ts";
import { addsOf, type WellProject } from "./wellprojects.ts";
import type { DrillSchedule } from "./schedule.ts";
import type { Lookup } from "./massedit.ts";
import type { ReportBatch } from "./morereports.ts";
import type { ImportLayout, Overwrite } from "./importplus.ts";
import { type FxPoint, type Hurdles, type InvestCat, intangibleFor } from "./prefs.ts";
import { fromVendor } from "./vendors.ts";
import {
  type CaseClassMeta,
  type Dashboard,
  dashboard,
  type ReportingMode,
} from "./engine/classification.ts";
import {
  type ArpsForm,
  type ArpsParams,
  addMonths,
  DEFAULT_INCOME_TAX,
  type EconLimit,
  type IncomeTaxParams,
  monthIndex,
  type OwnershipStep,
  type Streams,
  type CostStep,
  type MarketStep,
  type PriceStep,
  type NpiBurden,
  type SegmentedStream,
  type Trend,
  buildForecast,
  type CaseEcon,
  daysInMonth,
  type CaseEconInput,
  DEFAULT_KNOBS,
  EngineRefused,
  type ForecastParams,
  flatDeck,
  type Market,
  type PricePoint,
  type ProdMonth,
  type ResourceCategory,
  runCase,
  runGroup,
  RATES,
  type Conventions,
  type Multipliers,
  type SeveranceRates,
  type StateSeverance,
} from "./engine/engine.ts";
import { type Layout, type Mapping, analyzeText, type ProdRec } from "./engine/parse.ts";
import type { BankTerms, Booking } from "./banks.ts";
import { STATE_SEVERANCE } from "./engine/severance.ts";
import { deckFor, deckPoints, type PriceDeck } from "./decks.ts";
import { type CanadaSettings, type CanadaWell, canadaSettings, crownSpecFor } from "./canada.ts";
import { DEFAULT_DISPLAY, type Display } from "./format.ts";
import type { AuditEntry } from "./audit.ts";
import { type Zone, zoneReady } from "./zones.ts";
import type { ReportSpec } from "./reports.ts";
import { syncOrg } from "./org.ts";
import type { WellLocation } from "./coords.ts";
import type { CaseListState } from "./caselist.ts";
import type { GraphSetup } from "./graphs.ts";
import type { DevProject, ParentLink, ProspectLink, RiskNode } from "./prospects.ts";
import type { DailyProd, GraphNotes, Memo, ProdTest, Wellbore } from "./casedata.ts";
import { gelRuns, leftOutOfTotals, runsAsMembers, type UnitSpec } from "./units.ts";

export interface WellCase {
  /** A prospect case's development project and its offset in days from the project start (prospects.ts). */
  prospect?: ProspectLink | null;
  /** An incremental child case: its parent and the kinds of data kept linked to it (prospects.ts). */
  parent?: ParentLink | null;
  /** Nested chance factors (PHDWin's Risk Tree, prospects.ts). */
  riskTree?: RiskNode | null;
  /** A subcategory under the reserve category (PHDWin's Classifications & Categories); hurdles can be set by it. */
  subcategory?: string | null;
  /** The lease's net revenue interest (8/8), so the NRI can be checked as WI × lease NRI (PHDWin warns when not). */
  leaseNri?: number | null;
  id: string;
  name: string;
  api: string;
  lease: string;
  /** The book's lease this well is on (org.ts keeps it in step with `lease`, the name). */
  leaseId?: string | null;
  /** The field the well is in, by name; its lease's field when the lease has one (org.ts keeps it in step). */
  field?: string;
  fieldId?: string | null;
  operator: string;
  county?: string;
  state?: string;
  /** Province or state sits in `state`; country and basin are for grouping (Canada and international). */
  country?: string;
  basin?: string;
  /** Producing formation or landing zone, for grouping and type curves. */
  formation?: string;
  /** Completed lateral length, feet; normalises type curves. */
  lateralFt?: number | null;
  /** Surface location, WGS84 decimal degrees: what the map, distances and GIS exports use (coords.ts keeps it in step with `location`). */
  lat?: number | null;
  lon?: number | null;
  /** Bottom hole (end of the lateral), WGS84 decimal degrees. */
  bhLat?: number | null;
  bhLon?: number | null;
  /** The location as given: State Plane, UTM, NAD27 lat/long or any other system, plus a legal description (coords.ts). */
  location?: WellLocation | null;
  /** The evaluator's own notes on the well. */
  notes?: string;
  category: ResourceCategory;
  /**
   * What is owned: a working interest bears costs; a royalty (mineral or royalty owner) and an ORRI are cost-free
   * and are paid on `nri`, the decimal interest. Missing means a working interest (books from before PR 5).
   */
  interest?: Interest;
  /** For a cost-free interest: does the owner bear post-production costs (gathering, transport) or not. */
  deductions?: "bears" | "free";
  /** Net mineral or net royalty acres, for value per acre. */
  netAcres?: number | null;
  /** YYYY-MM the lease ends; an ORRI's revenue stops there. */
  leaseEnd?: string | null;
  wi: number;
  nri: number;
  /** Gas and NGL revenue interests when they differ from `nri` (which then is the oil interest). */
  nriGas?: number | null;
  nriNgl?: number | null;
  /** Monthly production, gross. */
  history: ProdMonth[];
  /** Fit to history ("auto") or set by hand; an undeveloped case uses its type curve. */
  oilOverride?: Partial<ArpsParams> | null;
  gasOverride?: Partial<ArpsParams> | null;
  typeCurve?: { oil: ArpsParams; gas: ArpsParams } | null;
  /** Forecast method details (phase 9): decline form for the fit, where the fit starts, segments and ratios. */
  forecast?: WellForecast | null;
  /** Economics that differ from the book's: market terms, overhead, plugging, limit, taxes. */
  econ?: WellEcon | null;
  /** The interest after payout or a date (a back-in, or a reversion after payout). */
  reversion?: Reversion | null;
  /** Canadian Crown royalty inputs (province, Crown share, product type, C* drivers). */
  canada?: CanadaWell | null;
  /** A behind-pipe zone of a producing well: starts when the zone above is done (zones.ts). */
  zone?: Zone | null;
  /** The share of the type curve's volumes this well is expected to make (a risk or spacing factor). */
  typeCurveFactor?: number | null;
  /** Which saved type curve (and percentile) set it, when one was applied from the Type curves screen. */
  typeCurveName?: string | null;
  /** First production month for a case with no history. */
  startMonth?: string | null;
  /** Named versions of this well's inputs (qualifiers.ts); the project picks which one each section runs on. */
  versions?: Versions;
  /** Forecast review (walk through the wells): looked at and right, or flagged to come back to. */
  review?: { status: "ok" | "flag"; note?: string; at: string; asOf: string } | null;
  /** Incremental projects on the well: workovers, recompletions, refracs, lift (wellprojects.ts). */
  projects?: WellProject[];
  /** How this well shows in reports: left out, no volumes, no money, gross kept out of totals (exportsuite.ts). */
  report?: ReportFlags | null;
  capex: Investment[];
  /** The project's ID codes (property number, cost center, AFE…) for this well, by code name (casedata.ts). */
  idCodes?: Record<string, string>;
  /** Dated notes; those marked for reports print on them (PHDWin's Memo form). */
  memos?: Memo[];
  /** Daily production, gross, when it is kept (plotted with the monthly history). */
  daily?: DailyProd[];
  /** Production tests (well tests): rates over a test period. */
  tests?: ProdTest[];
  /** Graph titles, notes and reference lines (casedata.ts GraphNotes). */
  graph?: GraphNotes | null;
  /** Wellbore and completion: well number, status, dates and depths (PHDWin's Wellbore Completion form). */
  wellbore?: Wellbore | null;
  /** A group case (GEL, projection, aggregate, waterflood unit, sum plot, income tax group): units.ts. */
  unit?: UnitSpec | null;
  /** Main product: decides which stream leads the graphs and the type (missing: from the forecast). */
  majorPhase?: "oil" | "gas" | null;
  loeFixed: number;
  loeVarBoe: number;
  meta: CaseClassMeta;
  /** The file it came from. */
  source: string;
}

/** One investment: a month and amount, with PHDWin's detail (category, tangible and intangible split, multiplier). */
export interface Investment {
  month: string;
  /** Total, 8/8, before the multiplier: tangible plus intangible when those are given. */
  usd: number;
  note?: string;
  /** Drilling, Completion, Facilities, Workover, Leasehold, Plugging, Other (or the project's own). */
  category?: string | null;
  /** The intangible (IDC) share, 0 to 1; missing uses the tax's default share. */
  intangiblePct?: number | null;
  /** Applied to the amount (0.5 for a half share, 2 for two wells). */
  mult?: number | null;
  /** Days after it is spent that the asset goes into service: its tangible part depreciates from then. */
  inServiceDays?: number | null;
  /** This investment's own working interest (PHDWin's custom interest), 0 to 1; missing: the case's. */
  wi?: number | null;
}
export const INVESTMENT_CATEGORIES = ["Drilling", "Completion", "Facilities", "Workover", "Recompletion", "Leasehold", "Plugging", "Other"];

/** How each stream is forecast. Missing means fitted to history (or the type curve, for a well not yet drilled). */
export type StreamMethod = "fit" | "manual" | "segments" | "ratio";
export interface WellForecast {
  oil?: StreamMethod;
  gas?: StreamMethod;
  water?: StreamMethod;
  /** Force the fitted shape; missing lets the fit choose. */
  form?: ArpsForm | null;
  /** Fit only from this month on (after a workover or a choke change). */
  fitFrom?: string | null;
  segments?: { oil?: SegmentedStream | null; gas?: SegmentedStream | null; water?: SegmentedStream | null };
  /** Gas from oil (GOR, mcf/bbl), water from oil (WOR, bbl/bbl), NGL yield (bbl/MMcf); each a trend. */
  ratios?: { gor?: Trend | null; wor?: Trend | null; nglYield?: Trend | null };
  /** Water set by hand, from the forecast start. */
  waterManual?: { qi: number; di: number; b: number; dmin: number } | null;
}
export interface WellEcon {
  /** Differential area: an area's id, "none" for none, missing to take the first area that matches. */
  areaId?: string | null;
  /** A price deck for this well other than the book's (null or missing: the book's). */
  deckId?: string | null;
  /** Market terms that differ from the book's (differentials, gathering, transport, taxes). */
  market?: Partial<Market>;
  overheadPerMonth?: number | null;
  /** Plugging and abandonment, 8/8, charged when the well stops; salvage credited then. */
  aroUsd?: number | null;
  salvageUsd?: number | null;
  econLimit?: Partial<EconLimit> | null;
  /** Severance from a state's table (with an incentive) instead of the book's rates. */
  severance?: { state: string; incentive?: string | null; until?: string | null } | null;
  /** A tax model of the project's (Settings.taxModels) instead of a state's or the book's rates. */
  taxModelId?: string | null;
  /** Streams settings for this well (which interest taxes and costs are figured on), over the project's. */
  streams?: Streams | null;
  /** Income tax on for this well, with its rates. */
  tax?: Partial<IncomeTaxParams> | null;
  /** Operating cost per gross bbl of oil and per mcf of gas, on top of fixed and per-BOE LOE. */
  loeOilBbl?: number | null;
  loeGasMcf?: number | null;
  /** Economics over time: costs, market terms and fixed prices that change by date. */
  costSteps?: CostStep[] | null;
  marketSteps?: MarketStep[] | null;
  priceSteps?: PriceStep[] | null;
  /** Capital escalation and escalation start, when they differ from the project's. */
  capexEscPct?: number | null;
  escStart?: string | null;
  /** A net profits interest this well's working interest pays. */
  npi?: NpiBurden | null;
  /** Case multiplier (identical wells) and per-product volume multipliers (PHDWin's Eco Options). */
  multipliers?: Multipliers | null;
}
export interface Reversion {
  trigger: "payout" | "month" | "irr" | "volume";
  /** For payout: the multiple of capital (1 = simple payout). */
  payoutMultiple?: number | null;
  /** Payout on the net (to this interest) or gross (8/8) cash flow; missing: net. */
  payoutBasis?: "net" | "gross" | null;
  /** Count investments in what must be paid out (missing: yes). Off, payout is the first month cash flow turns positive. */
  payoutInvest?: boolean | null;
  /** Interest charged on the balance still to pay out, a year (0.08 = 8%). */
  payoutInterest?: number | null;
  /** Discount rate on the cash flows counted toward payout, a year. */
  payoutDisc?: number | null;
  month?: string | null;
  /** For irr: the annual return the cash flow must earn first. */
  irrHurdle?: number | null;
  /** For volume: gross BOE produced from the first forecast month. */
  cumBoe?: number | null;
  wi: number;
  nri: number;
  nriGas?: number | null;
  nriNgl?: number | null;
}
export const REVERSION_LABEL: Record<Reversion["trigger"], string> = {
  payout: "At payout (before and after payout interests)",
  irr: "Once the investment earns a set return (IRR hurdle)",
  volume: "Once a set volume has been produced",
  month: "On a date",
};

export type Interest = "wi" | "royalty" | "orri";
export const INTEREST_LABEL: Record<Interest, string> = {
  wi: "Working interest",
  royalty: "Mineral or royalty",
  orri: "Overriding royalty (ORRI)",
};
export const isCostFree = (c: Pick<WellCase, "interest">) => (c.interest ?? "wi") !== "wi";

export interface Settings {
  /** Effective date, YYYY-MM. */
  asOf: string;
  mode: ReportingMode;
  wti: number;
  hh: number;
  /** True when wti/hh are the SEC twelve-month first-day-of-month averages. */
  secPrices: boolean;
  costEscPct: number;
  /** Capital escalates at its own rate (missing: costEscPct). */
  capexEscPct?: number | null;
  /** Escalation starts in this month (missing: the first forecast month). */
  escStart?: string | null;
  /** The economic limit every well uses unless it has its own (missing: stop when cash flow turns negative). */
  econLimit?: Partial<EconLimit> | null;
  /** Versions of well inputs (qualifiers) and which each section runs on. */
  qualifiers?: QualifierUse | null;
  market: Market;
  /** Units and currency on screen. The engine and the stored book stay in bbl, mcf and US dollars. */
  display: Display;
  /** Reporting under NI 51-101 (Canada): COGEH categories as PRMS, reserves only, F1 tables. */
  ni51?: boolean;
  /** Canadian fiscal settings (exchange rate, escalation, tax). */
  canada?: Partial<CanadaSettings>;
  /** Named price decks kept with the book, and the one the book runs on (null: the flat prices above). */
  priceDecks?: PriceDeck[];
  deckId?: string | null;
  /** Differentials and fees by area (basin, state, county, formation, operator), applied to the wells there. */
  areas?: MarketArea[];
  /** Where the project is: new wells start in this country and state or province. */
  jurisdiction?: { country?: string; state?: string };
  /** Settings sections someone has checked for this project: when, by whom, and what they held then. */
  checked?: Record<string, { at: string; by: string; sig: string }>;
  /** How volumes and discounting are figured: the engine's mid-month defaults, or PHDWin's (calendar days, continuous). */
  conventions?: Conventions | null;
  /** The ID codes wells in this project carry (PHDWin's ID Codes settings); missing: the standard list. */
  idCodes?: string[] | null;
  /** The present worth profile: discount rates (fractions) shown on reports, on top of the standard ones. */
  pwRates?: number[] | null;
  /** Exchange rates over time for the display currency (prefs.ts); with fxFollow the effective date's rate is used. */
  fxTable?: FxPoint[] | null;
  fxFollow?: boolean;
  /** The project's reservoirs (formations) list, offered when a well's formation is typed. */
  reservoirs?: string[] | null;
  /** Investment categories with their starting intangible share (missing: the built-in list, no default share). */
  investCats?: InvestCat[] | null;
  /** Hurdles for case selection: cases that miss them are marked in the list and the status bar. */
  hurdles?: Hurdles | null;
  /** Hurdles for one subcategory, in place of the project's (PHDWin applies hurdles by subcategory). */
  hurdlesBySub?: Record<string, Hurdles> | null;
  /** The subcategories offered (cases may also carry others). */
  subcategories?: string[] | null;
  /** Tax models the project made (PHDWin's custom fiscal models), picked per case. */
  taxModels?: TaxModel[] | null;
  /** PHDWin's Streams settings: which interest taxes and costs are figured on (missing: taxes on NRI, costs on WI). */
  streams?: Streams | null;
  /** Graph setups kept with the project (graphs.ts), beside each person's own. */
  graphSetups?: GraphSetup[] | null;
  /** The project's own changes to a state's rates (by state code), on top of the shipped table. */
  stateTaxes?: Record<string, Partial<SeveranceRates>> | null;
}

/** A tax model: percentages, dollar rates, local tax, sliding scales and tranches, and a balance (credit) pool. */
export interface TaxModel extends SeveranceRates {
  id: string;
  name: string;
}
/** The state table a run uses: the shipped rates with the project's changes on top. */
export function stateTaxTable(s: Pick<Settings, "stateTaxes">): Record<string, StateSeverance> {
  const own = s.stateTaxes;
  if (!own || !Object.keys(own).length) return STATE_SEVERANCE;
  const out: Record<string, StateSeverance> = { ...STATE_SEVERANCE };
  for (const [k, v] of Object.entries(own)) {
    const st = out[k];
    if (st) out[k] = { ...st, base: { ...st.base, ...v } };
  }
  return out;
}

/** The rates every run carries: the standard ones plus the project's present worth profile, in order. */
export function ratesFor(s: Settings): number[] {
  const out = new Set<number>(RATES);
  for (const r of s.pwRates ?? []) if (Number.isFinite(r) && r >= 0 && r <= 1) out.add(Math.round(r * 100) / 100);
  return [...out].sort((a, b) => a - b);
}

/** Market terms for the wells in an area; a well picks its area, or the first area that matches it. */
export interface MarketArea {
  id: string;
  name: string;
  /** Blank fields match anything; filled ones must all match (any case). */
  match: { basin?: string; state?: string; county?: string; formation?: string; operator?: string };
  market: Partial<Market>;
}

const MATCH_FIELDS = ["basin", "state", "county", "formation", "operator"] as const;
/** Whether an area's match fits a well. An area with nothing to match fits only wells set to it. */
export function areaMatches(a: MarketArea, c: WellCase): boolean {
  const keys = MATCH_FIELDS.filter((k) => (a.match[k] ?? "").trim());
  return keys.length > 0 && keys.every((k) => (c[k] ?? "").trim().toLowerCase() === (a.match[k] ?? "").trim().toLowerCase());
}
/** The area whose terms a well takes: its own choice ("none" for no area), else the first that matches. */
export function areaFor(c: WellCase, s: Settings): MarketArea | null {
  const pick = c.econ?.areaId;
  if (pick === "none") return null;
  const list = s.areas ?? [];
  if (pick) return list.find((a) => a.id === pick) ?? null;
  return list.find((a) => areaMatches(a, c)) ?? null;
}
/** The book's market terms with the well's area on top (the well's own terms go on top of this). */
export const marketFor = (c: WellCase, s: Settings): Market => ({ ...s.market, ...(areaFor(c, s)?.market ?? {}) });

/** A type curve derived from analog wells and kept with the book, so it can be applied again. */
export interface SavedTypeCurve {
  id: string;
  name: string;
  created: string;
  wells: string[];
  p10: { oil: ArpsParams; gas: ArpsParams };
  p50: { oil: ArpsParams; gas: ArpsParams };
  p90: { oil: ArpsParams; gas: ArpsParams };
  /** The lateral length the rates are normalised to, feet; null when not normalised. */
  lateralFt?: number | null;
  /** Built from analog wells, or typed in by hand. */
  source?: "analogs" | "manual";
  notes?: string;
}

/** A field: a named area that holds leases and wells (as in PHDWin). */
export interface Field {
  id: string;
  name: string;
  basin?: string;
  state?: string;
  county?: string;
  notes?: string;
  /** Made because a well named it (not added by hand); goes again when no well uses it. */
  auto?: boolean;
}
export interface SharedLink {
  teamId: string;
  teamName: string;
  projectId: string;
  version: number;
  savedAt: number;
  savedBy: string;
}
export interface LeaseLimit {
  on: boolean;
  /** Months in a row of combined operating loss before every well stops. */
  consecutiveMonths: number;
  /** Lease costs not on any well (compressor, battery), a month, shared by BOE. */
  sharedFixedPerMonth: number;
  /** Plugging and abandonment of the lease's own facilities, when it stops. */
  aroUsd: number;
}
/** A lease or unit: holds wells, and may sit in a field. */
export interface Lease {
  id: string;
  name: string;
  /** The lease's own economic limit: its wells stop together when their combined cash flow stays negative. */
  limit?: LeaseLimit | null;
  fieldId?: string | null;
  /** The lease or unit number, a lessor or a contract reference. */
  number?: string;
  notes?: string;
  /** Made because a well named it (not added by hand); goes again when no well uses it. */
  auto?: boolean;
}

export interface Book {
  cases: WellCase[];
  /** Fields and leases in this project; wells link to them (org.ts). */
  fields?: Field[];
  leases?: Lease[];
  settings: Settings;
  typeCurves?: SavedTypeCurve[];
  /** Bookings saved for rollforwards and lookbacks. */
  bookings?: Booking[];
  /** The lender's deck, rate and risk factors for the borrowing base. */
  bank?: BankTerms;
  /** Reports the evaluator built and saved (Reports screen). */
  reports?: ReportSpec[];
  /** Export formats the evaluator saved (Export screen), groups of wells to report on, and runs kept with their numbers. */
  exportFormats?: ExportSpec[];
  reportGroups?: ReportGroup[];
  /** Saved sets of reports run together (morereports.ts). */
  reportBatches?: ReportBatch[];
  /** Saved import layouts: column maps by header name (importplus.ts). */
  importLayouts?: ImportLayout[];
  exportRuns?: SavedRun[];
  /** The drilling schedule: rigs, pace and the order undeveloped wells are drilled (schedule.ts). */
  schedule?: DrillSchedule | null;
  /** Lookup tables that set inputs by county, formation, operator and so on (massedit.ts). */
  lookups?: Lookup[];
  /** When this project is a team's shared project: which, and the team's version this copy is from (live/teams.ts). */
  shared?: SharedLink | null;
  /** Company name and logo printed on reports. */
  brand?: { company: string; logo: string | null };
  /** Every change to the book, oldest first (audit.ts). */
  audit?: AuditEntry[];
  /** Workflow steps the person ticked, by job, step and effective date (workflow.ts). */
  progress?: Record<string, boolean>;
  /** The job this project is for (workflow.ts), so Home's guide opens on it. */
  job?: string;
  /** The case list's saved sorts, filters and views, the ones in use, and bookmarks (caselist.ts). */
  caseList?: CaseListState;
  /** PHDWin-style scenarios (scenarios.ts) and the one the project runs on (missing: Default). */
  scenarios?: Scenario[];
  /** Development projects that prospect cases start from, by an offset in days (prospects.ts). */
  devProjects?: DevProject[];
  scenarioId?: string | null;
}

export const DEFAULT_MARKET: Market = {
  oil_diff: -3,
  gas_diff: -0.6,
  btu_factor: 1.05,
  ngl_pct_wti: 0.3,
  ngl_yield_bbl_per_mmcf: 0,
  gathering_per_mcf: 0.35,
  transport_per_bbl: 1.5,
  sev_tax_oil_pct: 0.046,
  sev_tax_gas_pct: 0.075,
  ad_val_pct: 0.02,
  water_disposal_per_bbl: 0.9,
};

export const defaultSettings = (asOf: string): Settings => ({
  asOf,
  mode: "prms",
  wti: 70,
  hh: 3.5,
  secPrices: false,
  costEscPct: 0,
  market: { ...DEFAULT_MARKET },
  display: { ...DEFAULT_DISPLAY },
});

/** A book saved by an earlier version, brought up to this one (missing settings take their defaults). */
export function withDefaults(b: Book): Book {
  const base = defaultSettings(b.settings?.asOf ?? new Date().toISOString().slice(0, 7));
  // Books from before projects had fields and leases: each lease name on a well becomes a lease.
  return syncOrg({
    ...b,
    cases: b.cases ?? [],
    settings: {
      ...base,
      ...b.settings,
      market: { ...base.market, ...b.settings?.market },
      display: { ...base.display, ...b.settings?.display },
    },
    typeCurves: b.typeCurves ?? [],
    bookings: b.bookings ?? [],
  });
}

export const emptyBook = (asOf: string): Book => ({
  cases: [],
  settings: defaultSettings(asOf),
});

/** Daily rates for the decline chart: history as recorded, forecast from the engine's rows, `months` past the last history
 * (20 years unless asked; the well screen passes the whole life so a dragged curve can be carried further out). */
export function declineSeries(c: WellCase, run: CaseRun | undefined, months = 240) {
  const history = c.history.map((h) => {
    const d = h.days || daysInMonth(h.month);
    return { month: h.month, oil: h.oil / d, gas: h.gas / d, water: (h.water ?? 0) / d };
  });
  const lastShown = addMonths(c.history.at(-1)?.month ?? c.startMonth ?? "2000-01", months);
  const forecast = (run?.econ?.rows ?? [])
    .filter((r) => r.month <= lastShown)
    .map((r) => {
      const d = daysInMonth(r.month);
      return { month: r.month, oil: r.oil / d, gas: r.gas / d, water: r.water / d };
    });
  return { history, forecast };
}

export interface CaseRun {
  forecast: ForecastParams | null;
  econ: CaseEcon | null;
  error: string | null;
}

const scaleArps = (p: ArpsParams, k: number): ArpsParams => ({ ...p, qi: p.qi * k });

export function forecastFor(c: WellCase, s: Settings): ForecastParams {
  const undeveloped = !c.history.some((h) => h.oil > 0 || h.gas > 0);
  const f = c.forecast ?? {};
  const k = c.typeCurveFactor ?? 1;
  const tc = c.typeCurve && k !== 1 ? { oil: scaleArps(c.typeCurve.oil, k), gas: scaleArps(c.typeCurve.gas, k) } : c.typeCurve;
  const lastHist = c.history.at(-1)?.month;
  const window = f.fitFrom && lastHist && f.fitFrom <= lastHist ? monthIndex(f.fitFrom, lastHist) + 1 : undefined;
  const seg = (m: StreamMethod | undefined, x: SegmentedStream | null | undefined) => (m === "segments" && x?.segments.length ? x : null);
  const waterSeg =
    f.water === "manual" && f.waterManual
      ? { segments: [{ kind: "arps" as const, ...f.waterManual }] }
      : seg(f.water, f.segments?.water);
  const ratios = {
    gor: f.gas === "ratio" ? (f.ratios?.gor ?? null) : null,
    wor: f.water === "ratio" ? (f.ratios?.wor ?? null) : null,
    nglYield: f.ratios?.nglYield ?? null,
  };
  const anyRatio = ratios.gor?.length || ratios.wor?.length || ratios.nglYield?.length;
  return buildForecast({
    history: c.history,
    asOf: `${s.asOf}-01`,
    mode: undeveloped && tc ? "type_curve" : "auto",
    typeCurve: tc ?? null,
    firstProdDate: undeveloped ? (c.startMonth ?? null) : null,
    // A book from before phase 9 has overrides and no method: they still apply.
    oilOverride: f.oil === undefined || f.oil === "manual" ? (c.oilOverride ?? null) : null,
    gasOverride: f.gas === undefined || f.gas === "manual" ? (c.gasOverride ?? null) : null,
    segments: { oil: seg(f.oil, f.segments?.oil), gas: seg(f.gas, f.segments?.gas), water: waterSeg },
    ratios: anyRatio ? ratios : null,
    fitWindowMonths: window,
    form: f.form ?? undefined,
    knobs: DEFAULT_KNOBS,
  });
}

/** The ownership steps: the interest at start, after payout or a date, and the lease end. */
export function ownershipFor(c: WellCase, wi: number): CaseEconInput["ownership"] {
  const costFree = isCostFree(c);
  const byProduct = (x: { nriGas?: number | null; nriNgl?: number | null }) => ({
    ...(x.nriGas != null ? { nriGas: x.nriGas } : {}),
    ...(x.nriNgl != null ? { nriNgl: x.nriNgl } : {}),
  });
  const steps: OwnershipStep[] = [{ trigger: "start", wi, nri: c.nri, ...byProduct(c) }];
  const r = c.reversion;
  if (r && !costFree) {
    const after = { wi: r.wi, nri: r.nri, ...byProduct(r) };
    steps.push(
      r.trigger === "payout"
        ? {
            trigger: "payout",
            payoutMultiple: r.payoutMultiple ?? 1,
            payoutBasis: r.payoutBasis ?? null,
            payoutInvest: r.payoutInvest ?? null,
            payoutInterest: r.payoutInterest ?? null,
            payoutDisc: r.payoutDisc ?? null,
            ...after,
            label: "After payout",
          }
        : r.trigger === "irr"
          ? { trigger: "irr", irrHurdle: r.irrHurdle ?? 0.1, ...after, label: "After the return hurdle" }
          : r.trigger === "volume"
            ? { trigger: "volume", cumBoe: r.cumBoe ?? 0, ...after, label: "After the volume hurdle" }
            : { trigger: "month", month: r.month ?? null, ...after, label: "Reversion" },
    );
  }
  if (c.leaseEnd) {
    const last = steps.at(-1) as OwnershipStep;
    steps.push({ ...last, trigger: "lease_end", month: c.leaseEnd, label: null });
  }
  return steps.length > 1 || c.nriGas != null || c.nriNgl != null ? { steps } : null;
}

/** The engine's input for one case under the book's settings (flat deck from the month after the as-of). */
/** Price and cost basis other than the book's flat deck (the NI 51-101 forecast case). */
export interface RunBasis {
  deck?: PricePoint[];
  costEscPct?: number;
}

/** The well's deck (its own, else the book's active one) month by month, or the flat prices in Settings. */
function deckOrFlat(c: WellCase, s: Settings): PricePoint[] {
  const start = addMonths(s.asOf, 1);
  const d = deckFor(c, s);
  return d ? deckPoints(d, start) : flatDeck(start, s.wti, s.hh);
}

export function inputFor(c: WellCase, s: Settings, forecast: ForecastParams = forecastFor(c, s), basis: RunBasis = {}): CaseEconInput {
  const costFree = isCostFree(c);
  // A cost-free owner never pays operating costs or capital: the engine charges neither when WI is zero.
  const wi = costFree ? 0 : c.wi;
  // A lease clause free of deductions: the owner is paid before gathering and transport are taken out.
  const e = c.econ ?? {};
  const own = { ...marketFor(c, s), ...(e.market ?? {}) };
  const market = costFree && c.deductions === "free" ? { ...own, gathering_per_mcf: 0, transport_per_bbl: 0 } : own;
  return {
    id: c.id,
    name: c.name,
    category: c.category,
    product: "oil",
    interestType: c.interest === "orri" ? "orri" : c.interest === "royalty" ? "royalty" : "op_wi",
    wi,
    nri: c.nri,
    ownership: ownershipFor(c, wi),
    forecast,
    market,
    deck: basis.deck ?? deckOrFlat(c, s),
    asOf: `${s.asOf}-01`,
    loeFixed: c.loeFixed,
    loeVarBoe: c.loeVarBoe,
    overheadPerMonth: costFree ? 0 : (e.overheadPerMonth ?? 0),
    capex: c.capex.map((k) => ({
      month: k.month,
      usd: k.usd * (k.mult ?? 1),
      ...(k.note ? { note: k.note } : {}),
      ...(intangibleFor(k, s) != null ? { intangiblePct: intangibleFor(k, s)! } : {}),
      ...(k.wi != null ? { wi: k.wi } : {}),
      ...(k.inServiceDays ? { inServiceMonths: Math.round(k.inServiceDays / 30.4375) } : {}),
    })),
    aroUsd: costFree ? 0 : (e.aroUsd ?? 0),
    salvageUsd: costFree ? 0 : (e.salvageUsd ?? 0),
    econLimitUsd: 0,
    econLimit: s.econLimit || e.econLimit ? { ...(s.econLimit ?? {}), ...(e.econLimit ?? {}) } : null,
    severance: (() => {
      const model = e.taxModelId ? (s.taxModels ?? []).find((m) => m.id === e.taxModelId) : null;
      if (model) return { source: "model" as const, modelId: model.id, model };
      return e.severance?.state
        ? { source: "state" as const, state: e.severance.state, incentive: e.severance.incentive ?? null, incentiveUntil: e.severance.until ?? null }
        : null;
    })(),
    severanceTable: stateTaxTable(s),
    ...(s.streams || e.streams ? { streams: { ...(s.streams ?? {}), ...(e.streams ?? {}) } } : {}),
    tax: e.tax ? { ...DEFAULT_INCOME_TAX, ...e.tax, enabled: e.tax.enabled ?? true } : null,
    costEscPct: basis.costEscPct ?? s.costEscPct,
    cumOil: c.history.reduce((a, h) => a + h.oil, 0),
    cumGas: c.history.reduce((a, h) => a + h.gas, 0),
    crown: c.canada ? crownSpecFor(c, canadaSettings(s)) : null,
    adds: addsOf(c.projects),
    rates: ratesFor(s),
    ...(s.conventions ? { conventions: s.conventions } : {}),
    ...(e.multipliers ? { multipliers: e.multipliers } : {}),
    ...overTime(c, s, costFree),
  };
}

/** Release 2: the economics that change over time, for a working interest; a cost-free one takes prices only. */
function overTime(c: WellCase, s: Settings, costFree: boolean): Partial<CaseEconInput> {
  const e = c.econ ?? {};
  const out: Partial<CaseEconInput> = {};
  if (e.priceSteps?.length) out.priceSteps = e.priceSteps;
  if (e.marketSteps?.length) out.marketSteps = e.marketSteps;
  const capEsc = e.capexEscPct ?? s.capexEscPct;
  if (capEsc != null) out.capexEscPct = capEsc;
  const escStart = e.escStart || s.escStart;
  if (escStart) out.escStart = escStart;
  if (costFree) return out;
  if (e.costSteps?.length) out.costSteps = e.costSteps;
  if (e.loeOilBbl) out.loeOilBbl = e.loeOilBbl;
  if (e.loeGasMcf) out.loeGasMcf = e.loeGasMcf;
  if (e.npi && e.npi.pct > 0) out.npi = e.npi;
  return out;
}

export function runOne(well: WellCase, s: Settings, basis: RunBasis = {}): CaseRun {
  // The well as it runs: each section from the version the project picks (qualifiers.ts).
  const c = resolveWell(well, s.qualifiers);
  let forecast: ForecastParams | null = null;
  try {
    forecast = forecastFor(c, s);
    const input = inputFor(c, s, forecast, basis);
    // A Canadian well on Crown land pays the province's royalty inside the engine (input.crown).
    return { forecast, econ: runCase(input), error: null };
  } catch (e) {
    const msg = e instanceof EngineRefused || e instanceof Error ? e.message : String(e);
    return { forecast, econ: null, error: msg };
  }
}

export interface Evaluation {
  runs: Map<string, CaseRun>;
  dashboard: Dashboard;
}

export function evaluate(book: Book): Evaluation {
  // Behind-pipe zones start when the zone above stops, so cases run in that order (zones.ts).
  const { runs } = zoneReady(book);
  const leased = leaseLimits(book, runs);
  // Group cases that run as their members (GEL units, income tax groups) have no run of their own.
  const own = new Map(leased);
  // Groups run as their members, and sum plots (graphs only), have no economics of their own.
  for (const c of book.cases)
    if (c.unit && (runsAsMembers(c.unit.type) || c.unit.type === "sumPlot")) own.set(c.id, { forecast: null, econ: null, error: null });
  const { runs: out } = gelRuns(book, own);
  return { runs: out, dashboard: dashboardOf(book, out) };
}

/**
 * Leases with their own limit: their wells (not behind-pipe zones) run together, with the lease's shared costs, and
 * all stop when the combined operating cash flow stays negative (engine runGroup). Other wells keep their own runs.
 */
export function leaseLimits(book: Book, runs: Map<string, CaseRun>): Map<string, CaseRun> {
  const leases = (book.leases ?? []).filter((l) => l.limit?.on);
  if (!leases.length) return runs;
  const out = new Map(runs);
  for (const l of leases) {
    const members = book.cases.filter((c) => c.leaseId === l.id && !c.zone && runs.get(c.id)?.econ && runs.get(c.id)?.forecast);
    if (!members.length) continue;
    try {
      const inputs = members.map((c) => inputFor(resolveWell(c, book.settings.qualifiers), book.settings, runs.get(c.id)!.forecast!));
      const g = runGroup(inputs, {
        id: l.id,
        name: l.name,
        sharedFixedPerMonth: l.limit!.sharedFixedPerMonth,
        allocation: "boe",
        consecutiveMonths: Math.max(1, l.limit!.consecutiveMonths),
        aroUsd: l.limit!.aroUsd,
        costEscPct: book.settings.costEscPct,
      });
      members.forEach((c, i) => {
        const econ = g.members[i];
        if (econ) out.set(c.id, { ...runs.get(c.id)!, econ });
      });
    } catch {
      // A lease that cannot run together keeps each well's own run.
    }
  }
  return out;
}

/** The first forecast and cash flow month for an effective month, in words, and PHDWin's matching report date. */
export function firstCashMonthText(asOf: string): string {
  const m = addMonths(asOf, 1);
  const [y, mm] = m.split("-").map(Number);
  const name = new Date(Date.UTC(y!, mm! - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return `Forecasts and cash flows start ${name} ${y}, the month after. In PHDWin terms that is a report date of ${mm}/1/${y}.`;
}

/**
 * Cases kept out of every total: members a group reports instead, graph-only groups (sum plots),
 * and non-economic cases, which PHDWin and reserves practice count as zero, not as a loss.
 */
export function outOfTotals(book: Book, runs: Map<string, CaseRun>): Set<string> {
  const out = leftOutOfTotals(book);
  for (const c of book.cases) {
    const e = runs.get(c.id)?.econ;
    if (e && !(e.netCf > 0 && e.lifeMonths > 0)) out.add(c.id);
  }
  return out;
}

/** The dashboard for some of the book's wells (a field, a lease, one well), or all of them. */
export function dashboardOf(book: Book, runs: Map<string, CaseRun>, ids?: Iterable<string>): Dashboard {
  const s = book.settings;
  const only = ids ? new Set(ids) : null;
  // Members a group reports instead, and graph-only groups, stay out of the totals.
  const out = outOfTotals(book, runs);
  const inputs = book.cases.flatMap((c) => {
    if (only && !only.has(c.id)) return [];
    if (out.has(c.id) && !(only && only.size === 1)) return [];
    const econ = runs.get(c.id)?.econ;
    return econ ? [{ case: econ, meta: c.meta }] : [];
  });
  return dashboard(inputs, {
    mode: s.mode,
    asOf: s.asOf,
    deckBasis: s.secPrices ? "sec_average" : "forecast",
    costsEscalated: s.costEscPct !== 0,
    boeGas: DEFAULT_KNOBS.boeGas,
  });
}

// ---------- import ----------

export const IMPORT_LIMITS = { maxRows: 250_000, maxBytes: 50 * 1024 * 1024 };

export interface ImportResult {
  file: string;
  status: "added" | "needs_mapping" | "failed" | "server";
  added: number;
  merged: number;
  wells: number;
  months: number;
  vendor: string | null;
  message: string;
}

const keyOf = (r: { api: string; well: string; lease: string }) =>
  r.api || `${r.well}|${r.lease}`.toUpperCase();

let seq = 0;
export const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Text files (CSV, TSV, ARIES and PHDWin flat exports) are read here; everything else goes to the server. */
/** A column mapping the evaluator confirmed (from the AI's proposal), applied instead of the detected one. */
export interface ConfirmedMapping {
  mapping: Mapping;
  layout: Layout;
  headerRow: number;
}

export function importText(
  file: string,
  text: string,
  book: Book,
  confirmed?: ConfirmedMapping,
  opts: { overwrite?: Overwrite } = {},
): { book: Book; result: ImportResult } {
  // A vendor's or regulator's download is put into plain columns first (vendors.ts).
  const v = confirmed ? null : fromVendor(text);
  const a = analyzeText(v?.text ?? text, IMPORT_LIMITS, confirmed ? () => confirmed : undefined);
  const base = { file, added: 0, merged: 0, wells: 0, months: 0, vendor: v?.vendor ?? a.vendor };
  if (a.status === "failed")
    return { book, result: { ...base, status: "failed", message: a.reason ?? "The file could not be read." } };
  if (!a.extracted)
    return {
      book,
      result: {
        ...base,
        status: "needs_mapping",
        message:
          "The columns were not recognised with enough confidence. AI-assisted mapping will propose one for you to confirm.",
      },
    };
  return mergeProduction(file, a.extracted.production, a.extracted.warnings.length, base, book, opts);
}

/** Production rows into the book: one case per API (or well and lease), months summed, existing cases extended. */
export function mergeProduction(
  file: string,
  production: ProdRec[],
  warnings: number,
  base: Omit<ImportResult, "status" | "message">,
  book: Book,
  opts: { overwrite?: Overwrite } = {},
): { book: Book; result: ImportResult } {
  const overwrite = opts.overwrite ?? "months";
  const byKey = new Map<string, ProdRec[]>();
  for (const r of production) {
    const k = keyOf(r);
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const cases = [...book.cases];
  let added = 0;
  let merged = 0;
  let months = 0;
  for (const [k, recs] of byKey) {
    const first = recs[0] as ProdRec;
    const monthly = new Map<string, ProdMonth>();
    for (const r of recs) {
      const m = monthly.get(r.month) ?? { month: r.month, oil: 0, gas: 0, water: 0, ngl: 0, days: 0 };
      m.oil += r.oil;
      m.gas += r.gas;
      m.water = (m.water ?? 0) + r.water;
      m.ngl = (m.ngl ?? 0) + r.ngl;
      m.days = Math.max(m.days ?? 0, r.days);
      monthly.set(r.month, m);
    }
    months += monthly.size;
    const at = cases.findIndex((c) => keyOf({ api: c.api, well: c.name, lease: c.lease }) === k);
    if (at >= 0) {
      const c = cases[at] as WellCase;
      const hist = new Map(overwrite === "all" ? [] : c.history.map((h) => [h.month, h]));
      for (const [m, v] of monthly) if (overwrite !== "keep" || !hist.has(m)) hist.set(m, v);
      cases[at] = {
        ...c,
        // A location in the file fills one the well does not have yet.
        ...(c.lat == null && first.lat != null && first.lon != null ? { lat: first.lat, lon: first.lon } : {}),
        history: [...hist.values()].sort((x, y) => x.month.localeCompare(y.month)),
      };
      merged++;
    } else {
      cases.push({
        id: newId(),
        name: first.well || first.lease || first.api,
        api: first.api,
        lease: first.lease,
        operator: first.operator,
        county: first.county,
        state: first.state,
        ...(first.lat != null && first.lon != null ? { lat: first.lat, lon: first.lon } : {}),
        category: "PDP",
        wi: first.wi ?? 1,
        nri: first.nri ?? 0.8,
        history: [...monthly.values()].sort((x, y) => x.month.localeCompare(y.month)),
        capex: [],
        loeFixed: 0,
        loeVarBoe: 8,
        meta: {},
        source: file,
      });
      added++;
    }
  }
  const warn = warnings ? ` ${warnings} warning(s).` : "";
  return {
    book: { ...book, cases },
    result: {
      ...base,
      status: "added",
      added,
      merged,
      wells: byKey.size,
      months,
      message: `${byKey.size} well(s), ${months} well-months: ${added} new, ${merged} updated.${warn}`,
    },
  };
}

/** One sheet of the server's intake report (POST /v1/intake). */
export interface ServerSheet {
  file: string;
  sheet: string;
  status: string;
  vendor: string | null;
  reason: string | null;
  production: ProdRec[];
  warnings: string[];
}

/** The server's reading of an Excel, Word or ZIP file into the book: each recognised sheet merged as a text file is. */
export function importServerReport(file: string, sheets: ServerSheet[], book: Book): { book: Book; results: ImportResult[] } {
  const results: ImportResult[] = [];
  let next = book;
  for (const s of sheets) {
    const label = s.sheet ? `${s.file} · ${s.sheet}` : s.file;
    const base = { file: label, added: 0, merged: 0, wells: 0, months: 0, vendor: s.vendor };
    if (s.production.length) {
      const r = mergeProduction(label, s.production, s.warnings.length, base, next);
      next = r.book;
      results.push(r.result);
    } else if (s.status === "failed") {
      results.push({ ...base, status: "failed", message: s.reason ?? "The sheet could not be read." });
    } else {
      results.push({
        ...base,
        status: "needs_mapping",
        message: "The columns were not recognised with enough confidence. AI-assisted mapping will propose one.",
      });
    }
  }
  if (!sheets.length)
    results.push({
      file,
      added: 0,
      merged: 0,
      wells: 0,
      months: 0,
      vendor: null,
      status: "failed",
      message: "No table with production was found in the file.",
    });
  return { book: next, results };
}

/** What happens to a file the browser does not read itself. */
export function routeFile(name: string, firstBytes: Uint8Array): ImportResult["status"] | "text" {
  const b = firstBytes;
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46)) return "server"; // PDF
  if (starts(0x50, 0x4b)) return "server"; // XLSX, DOCX, PHZ, ZIP
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return "server"; // XLS, DOC
  if (b.length > 19 && String.fromCharCode(...b.slice(4, 19)).startsWith("Standard ")) return "server"; // MDB
  if (starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff)) return "server"; // images
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (b.slice(0, 512).includes(0) && !starts(0xff, 0xfe) && !starts(0xfe, 0xff)) return "failed";
  return ext === "pdf" ? "server" : "text";
}

// ---------- the demo book ----------

const DEMO_COUNTY: Record<string, string> = { HENSLEY: "Midland", TATUM: "Martin", BLAKE: "Howard", CROSS: "Glasscock" };
/** Where each demo lease sits (surface of its first well, WGS84). */
const DEMO_SITE: Record<string, [number, number]> = { HENSLEY: [31.985, -102.012], TATUM: [32.262, -101.93], BLAKE: [32.214, -101.468], CROSS: [31.871, -101.562], NORTH: [32.06, -101.75], SMITH: [32.335, -101.985], JONES: [32.362, -101.9] };

/** Demo wells side by side, 660 ft apart, laterals running south. */
export function demoLocation(lease: string, n: number, lateralFt: number): Pick<WellCase, "lat" | "lon" | "bhLat" | "bhLon" | "location"> {
  const [lat0, lon0] = DEMO_SITE[lease] ?? DEMO_SITE.HENSLEY!;
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  const lat = r(lat0);
  const lon = r(lon0 + (n % 7) * (660 / 364000 / Math.cos((lat0 * Math.PI) / 180)));
  const bhLat = r(lat - (lateralFt + 500) / 364000);
  return { lat, lon, bhLat, bhLon: lon, location: { system: "EPSG:4326", x: lon, y: lat, bhX: lon, bhY: bhLat } };
}

/** A small Permian-style book across every category, for trying the app before importing anything. */
export function demoBook(asOf = "2026-11"): Book {
  const rand = (() => {
    let s = 42;
    return () => {
      s = (s * 1664525 + 1013904223) % 4294967296;
      return s / 4294967296;
    };
  })();
  const hist = (qi: number, di: number, b: number, months: number, gor: number): ProdMonth[] =>
    Array.from({ length: months }, (_, i) => {
      const t = i + 0.5;
      const q = qi / (1 + b * di * (t / 12)) ** (1 / b);
      const noise = 0.92 + rand() * 0.16;
      const oil = Math.round(q * 30.4 * noise);
      return {
        month: addMonths(asOf, i - months + 1),
        oil,
        gas: Math.round(oil * gor * (0.95 + rand() * 0.1)),
        water: Math.round(oil * 1.8),
        days: 30,
      };
    });
  const tc = (qi: number): { oil: ArpsParams; gas: ArpsParams } => ({
    oil: { qi, di: 0.85, b: 1.1, dmin: 0.07 },
    gas: { qi: qi * 3.2, di: 0.8, b: 1.1, dmin: 0.07 },
  });
  const pdp = (n: number, name: string, qi: number, age: number): WellCase => ({
    id: `demo-${n}`,
    name,
    api: `42-329-4${String(1000 + n)}`,
    lease: name.split(" ")[0] ?? name,
    operator: name.startsWith("TATUM") || name.startsWith("CROSS") ? "Partner Energy" : "Demo Operating",
    county: DEMO_COUNTY[name.split(" ")[0] ?? ""] ?? "Midland",
    state: "TX",
    country: "US",
    basin: "Midland Basin",
    category: "PDP",
    formation: n % 2 ? "Wolfcamp A" : "Lower Spraberry",
    lateralFt: 7500 + ((n * 1250) % 5000),
    ...demoLocation(name.split(" ")[0] ?? "", n, 7500 + ((n * 1250) % 5000)),
    wi: 0.5,
    nri: 0.375,
    history: hist(qi, 1.1, 1.0, age, 2.8),
    capex: [],
    loeFixed: 6500,
    loeVarBoe: 4,
    meta: {},
    source: "Demo book",
  });
  const undeveloped = (
    n: number,
    name: string,
    category: ResourceCategory,
    qi: number,
    start: number,
    meta: CaseClassMeta = {},
  ): WellCase => ({
    ...pdp(n, name, 0, 0),
    category,
    history: [],
    typeCurve: tc(qi),
    startMonth: addMonths(asOf, start),
    capex: [{ month: addMonths(asOf, start - 3), usd: 7_800_000 }],
    meta,
  });
  const royalty = (
    n: number,
    name: string,
    qi: number,
    age: number,
    decimal: number,
    acres: number,
    deductions: "bears" | "free",
  ): WellCase => ({
    ...pdp(n, name, qi, age),
    operator: "Neighbour Resources",
    county: "Martin",
    interest: name.includes("ORRI") ? "orri" : "royalty",
    deductions,
    netAcres: acres || null,
    leaseEnd: name.includes("ORRI") ? addMonths(asOf, 180) : null,
    wi: 0,
    nri: decimal,
    loeFixed: 0,
    loeVarBoe: 0,
  });
  return {
    settings: defaultSettings(asOf),
    cases: [
      pdp(1, "HENSLEY 1H", 650, 30),
      pdp(2, "HENSLEY 2H", 720, 22),
      pdp(3, "TATUM 4H", 480, 48),
      pdp(4, "TATUM 5H", 560, 40),
      pdp(5, "BLAKE 1H", 830, 14),
      pdp(6, "BLAKE 2H", 300, 70),
      undeveloped(7, "HENSLEY 3H", "PUD", 700, 9, { bookedMonth: asOf }),
      undeveloped(8, "TATUM 6H", "PUD", 640, 70, { bookedMonth: addMonths(asOf, -6) }),
      undeveloped(9, "BLAKE 3H", "PROB", 600, 18),
      undeveloped(10, "BLAKE 4H", "POSS", 520, 30),
      undeveloped(11, "CROSS 1H (Wolfcamp D)", "C2", 580, 36, {
        chanceOfDevelopment: 0.6,
        subclass: "Development Pending",
      }),
      undeveloped(12, "CROSS 2H (Wolfcamp D)", "C1", 500, 40, {
        chanceOfDevelopment: 0.6,
        subclass: "Development Pending",
      }),
      undeveloped(13, "NORTH PROSPECT", "U2", 900, 48, {
        chanceOfDiscovery: 0.3,
        chanceOfDevelopment: 0.7,
        subclass: "Prospect",
      }),
      // A small mineral package: royalty decimals under a neighbour's wells, one lease free of deductions.
      royalty(14, "SMITH 1H (minerals)", 900, 26, 0.0234, 48, "free"),
      royalty(15, "SMITH 2H (minerals)", 760, 18, 0.0234, 48, "free"),
      royalty(16, "JONES 1H (ORRI)", 620, 36, 0.0125, 0, "bears"),
    ],
  };
}
