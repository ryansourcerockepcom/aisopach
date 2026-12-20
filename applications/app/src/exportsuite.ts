// The export suite: one set of choices behind every report, the way PHDWin's report runner and ARIES's report
// streams work. Pick the report, the wells, the years (and how many monthly), the totals and subtotals, the columns
// (any product, any stream, gross, working interest or net, as a running total if wanted), the look and the output.
// This file is pure: it turns the book's runs into blocks of numbers. pdfreport.ts lays them out on pages and
// Export.tsx puts the choices on screen.

import { addMonths, IRR_CEILING, irrMonthly, monthIndex, RESOURCE_CATEGORIES, RESOURCE_CATEGORY_LABEL, type EconRow, type ResourceCategory } from "./engine/engine.ts";
import { attrOf, GROUP_FIELDS, type GroupField } from "./operators.ts";
import type { Display } from "./format.ts";
import { headerOf, type Kind, toDisplay, unitOf } from "./reports.ts";
import { DISCLAIMER_BRIEF, disclaimerCsvLines } from "./disclaimers.ts";
import { sheetName, type XCell, type XSheet } from "./xlsx.ts";
import { type Book, type CaseRun, INTEREST_LABEL, type WellCase } from "./workbench.ts";

// ---------- the choices ----------

export type ReportKind = "standard" | "detailed" | "oneline" | "combo" | "monthly" | "summary";
export const REPORT_KINDS: { id: ReportKind; label: string; what: string }[] = [
  { id: "standard", label: "Standard cash flow", what: "The classic economics page: years down the side, volumes, prices and money across, landscape" },
  { id: "detailed", label: "Detailed cash flow", what: "Gross, working-interest and net volumes by product, revenue by product and every cost line" },
  { id: "oneline", label: "One-liner", what: "One line per well, with subtotals and totals; switch between saved column formats" },
  { id: "combo", label: "Combo (one-liner with detail)", what: "The one-liner first, then each well's cash flow page; click a line to open it" },
  { id: "monthly", label: "Monthly volumes", what: "Gross and net oil, gas, NGL and water month by month, for loading into other tools" },
  { id: "summary", label: "Reserves summary", what: "Volumes and value by reserve category, with grand totals" },
];
export const isPeriodic = (k: ReportKind) => k === "standard" || k === "detailed" || k === "monthly" || k === "combo";
export const hasOneLine = (k: ReportKind) => k === "oneline" || k === "combo" || k === "summary";

export type Basis = "gross" | "wi" | "net";
export const BASIS_LABEL: Record<Basis, string> = { gross: "Gross (8/8)", wi: "Working interest", net: "Net" };
export type Summarize = "all" | "wells" | "totals" | "grand";
export const SUMMARIZE_LABEL: Record<Summarize, string> = {
  all: "Wells, subtotals and grand total",
  wells: "Wells only",
  totals: "Subtotals and grand total only",
  grand: "Grand total only",
};
export type WellPick = "all" | "group" | "ticked" | "filter";
export type ScenarioMode = "side" | "sum" | "diff";
export const SCENARIO_MODE_LABEL: Record<ScenarioMode, string> = {
  side: "Side by side",
  sum: "Added together",
  diff: "Difference (first minus second)",
};

export interface ExportSpec {
  id: string;
  name: string;
  report: ReportKind;
  wells: { pick: WellPick; groupId?: string | null; ids?: string[]; filter?: string };
  /** null = every category the book reports. */
  cats: ResourceCategory[] | null;
  /** Price decks to run, by id; "" is the deck the book runs on now. One entry = no scenario comparison. */
  scenarios: string[];
  scenarioMode: ScenarioMode;
  years: number;
  /** How many of the years show month by month (or by quarter). */
  monthlyYears: number;
  quarterly: boolean;
  /** First month of the fiscal year, 1 = January. */
  fiscalStart: number;
  /** Add a "Remaining" line for the life after the last year shown. */
  remaining: boolean;
  summarize: Summarize;
  /** Subtotal breaks, outermost first (up to three). */
  subtotalBy: GroupField[];
  /** One-line column id to rank by. */
  sort: { col: string; desc: boolean };
  /** Columns of the cash-flow tables: stream:basis, with ":cum" for a running total. */
  columns: string[];
  /** Columns of the one-liner. */
  oneline: string[];
  /** Discount rates for the PV columns and the PV profile, as fractions. */
  pvRates: number[];
  /** The rate behind the "discounted" cash-flow column. */
  discountRate: number;
  /** Divide money by 1, 1,000 (M) or 1,000,000 (MM); volumes by 1 or 1,000 (M). */
  moneyScale: 1 | 1000 | 1000000;
  volumeScale: 1 | 1000;
  decimals: number;
  layout: {
    size: "letter" | "legal" | "a4" | "tabloid";
    orientation: "portrait" | "landscape";
    title: string;
    subtitle: string;
    watermark: string;
    pageNumbers: boolean;
    contents: boolean;
    logo: boolean;
  };
  sections: { cover: boolean; assumptions: boolean; pvProfile: boolean; capital: boolean; graph: boolean; notes: boolean };
  excel: "perBlock" | "oneSheet";
}

// ---------- streams: what a cash-flow column can show ----------

type Agg = "sum" | "avg";
export interface Stream {
  id: string;
  label: string;
  group: "Volumes" | "Prices" | "Revenue" | "Costs and taxes" | "Cash flow" | "Count";
  kind: Kind;
  bases: Basis[];
  agg: Agg;
  /** Weight for an average (the volume the price applies to). */
  weight?: (r: EconRow) => number;
  get: (r: EconRow, b: Basis) => number;
  money?: boolean;
  volume?: boolean;
}
const vol = (g: (r: EconRow) => number, n: (r: EconRow) => number) => (r: EconRow, b: Basis) => (b === "gross" ? g(r) : b === "wi" ? g(r) * r.wi : n(r));
/** Money the engine reports net to the interest; 8/8ths divides it back out by the interest that bears it. */
const moneyRev = (f: (r: EconRow) => number) => (r: EconRow, b: Basis) => (b === "net" ? f(r) : r.nri > 0 ? (f(r) / r.nri) * (b === "wi" ? r.wi : 1) : 0);
const moneyCost = (f: (r: EconRow) => number) => (r: EconRow, b: Basis) => (b === "gross" ? (r.wi > 0 ? f(r) / r.wi : 0) : f(r));

export const STREAMS: Stream[] = [
  { id: "oil", label: "Oil", group: "Volumes", kind: "oil", bases: ["gross", "wi", "net"], agg: "sum", volume: true, get: vol((r) => r.oil, (r) => r.netOil) },
  { id: "gas", label: "Gas", group: "Volumes", kind: "gas", bases: ["gross", "wi", "net"], agg: "sum", volume: true, get: vol((r) => r.gas, (r) => r.netGas) },
  { id: "ngl", label: "NGL", group: "Volumes", kind: "oil", bases: ["gross", "wi", "net"], agg: "sum", volume: true, get: vol((r) => r.ngl, (r) => r.netNgl) },
  { id: "water", label: "Water", group: "Volumes", kind: "water", bases: ["gross", "wi"], agg: "sum", volume: true, get: vol((r) => r.water, (r) => r.water * r.wi) },
  {
    id: "boe",
    label: "BOE",
    group: "Volumes",
    kind: "boe",
    bases: ["gross", "wi", "net"],
    agg: "sum",
    volume: true,
    get: vol((r) => r.oil + r.ngl + r.gas / 6, (r) => r.netOil + r.netNgl + r.netGas / 6),
  },
  { id: "oilPrice", label: "Oil price", group: "Prices", kind: "oilPrice", bases: ["net"], agg: "avg", weight: (r) => r.netOil || r.oil, get: (r) => r.oilPrice },
  { id: "gasPrice", label: "Gas price", group: "Prices", kind: "gasPrice", bases: ["net"], agg: "avg", weight: (r) => r.netGas || r.gas, get: (r) => r.gasPrice },
  { id: "nglPrice", label: "NGL price", group: "Prices", kind: "oilPrice", bases: ["net"], agg: "avg", weight: (r) => r.netNgl || r.ngl, get: (r) => r.nglPrice },
  { id: "wti", label: "WTI", group: "Prices", kind: "oilPrice", bases: ["net"], agg: "avg", weight: () => 1, get: (r) => r.wti },
  { id: "hh", label: "Henry Hub", group: "Prices", kind: "gasPrice", bases: ["net"], agg: "avg", weight: () => 1, get: (r) => r.hh },
  { id: "oilRev", label: "Oil revenue", group: "Revenue", kind: "money", bases: ["gross", "wi", "net"], agg: "sum", money: true, get: moneyRev((r) => r.netOil * r.oilPrice) },
  { id: "gasRev", label: "Gas revenue", group: "Revenue", kind: "money", bases: ["gross", "wi", "net"], agg: "sum", money: true, get: moneyRev((r) => r.netGas * r.gasPrice) },
  { id: "nglRev", label: "NGL revenue", group: "Revenue", kind: "money", bases: ["gross", "wi", "net"], agg: "sum", money: true, get: moneyRev((r) => r.netNgl * r.nglPrice) },
  { id: "revenue", label: "Revenue", group: "Revenue", kind: "money", bases: ["gross", "wi", "net"], agg: "sum", money: true, get: moneyRev((r) => r.grossRev) },
  { id: "taxes", label: "Production taxes", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyRev((r) => r.taxes) },
  { id: "royalty", label: "Crown royalty", group: "Costs and taxes", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.crown ?? 0 },
  { id: "npi", label: "Net profits interest paid", group: "Costs and taxes", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.npi ?? 0 },
  { id: "loe", label: "Lease operating cost", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.loe) },
  { id: "waterCost", label: "Water disposal", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.waterCost) },
  { id: "overhead", label: "Overhead", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.overhead) },
  { id: "opex", label: "Operating costs", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.loe + r.waterCost + r.overhead) },
  { id: "capex", label: "Capital", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.capex) },
  { id: "aro", label: "Plugging net of salvage", group: "Costs and taxes", kind: "money", bases: ["gross", "net"], agg: "sum", money: true, get: moneyCost((r) => r.aro - r.salvage) },
  { id: "netCf", label: "Net cash flow", group: "Cash flow", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.netCf },
  { id: "disc", label: "Discounted cash flow", group: "Cash flow", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.netCf },
  { id: "incomeTax", label: "Income tax", group: "Cash flow", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.incomeTax },
  { id: "atCf", label: "After-tax cash flow", group: "Cash flow", kind: "money", bases: ["net"], agg: "sum", money: true, get: (r) => r.atCf },
  { id: "wells", label: "Producing wells", group: "Count", kind: "int", bases: ["gross"], agg: "sum", get: (r) => (r.oil + r.gas > 0 ? 1 : 0) },
];
const STREAM = new Map(STREAMS.map((s) => [s.id, s]));

export interface ColumnDef {
  id: string;
  stream: Stream;
  basis: Basis;
  running: boolean;
  label: string;
}
export function parseColumn(id: string, rate = 0.1): ColumnDef | null {
  const [sid, b, cum] = id.split(":");
  const stream = STREAM.get(sid ?? "");
  if (!stream) return null;
  const basis = (stream.bases.includes(b as Basis) ? b : stream.bases[0]) as Basis;
  const running = cum === "cum";
  const prefix = stream.bases.length > 1 ? (basis === "gross" ? "Gross " : basis === "wi" ? "WI " : "Net ") : "";
  const name = stream.id === "disc" ? `Discounted at ${+(rate * 100).toFixed(2)}%` : stream.label;
  const label = `${prefix}${prefix ? (/^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1)) : name}${running ? " (cumulative)" : ""}`;
  return { id, stream, basis, running, label };
}
export const columnId = (stream: string, basis: Basis, running = false) => `${stream}:${basis}${running ? ":cum" : ""}`;

export const STANDARD_COLUMNS = [
  "oil:gross", "gas:gross", "oil:net", "gas:net", "ngl:net", "oilPrice:net", "gasPrice:net", "revenue:net", "taxes:net", "opex:net",
  "capex:net", "netCf:net", "netCf:net:cum", "disc:net",
];
export const DETAILED_COLUMNS = [
  "wells:gross", "oil:gross", "oil:wi", "oil:net", "gas:gross", "gas:wi", "gas:net", "ngl:gross", "ngl:net", "water:gross",
  "oilPrice:net", "gasPrice:net", "nglPrice:net", "oilRev:net", "gasRev:net", "nglRev:net", "revenue:net", "taxes:net", "loe:net",
  "waterCost:net", "overhead:net", "capex:net", "aro:net", "netCf:net", "netCf:net:cum", "disc:net", "incomeTax:net", "atCf:net",
];
export const MONTHLY_COLUMNS = ["oil:gross", "gas:gross", "ngl:gross", "water:gross", "oil:net", "gas:net", "ngl:net"];

// ---------- one-line columns ----------

export interface OneLineCol {
  id: string;
  label: string;
  kind: Kind;
  group: string;
  /** Only meaningful on a well's line (text, interests). */
  wellOnly?: boolean;
}
const INFO: OneLineCol[] = [
  { id: "api", label: "API / UWI", kind: "text", group: "Well", wellOnly: true },
  { id: "field", label: "Field", kind: "text", group: "Well", wellOnly: true },
  { id: "lease", label: "Lease", kind: "text", group: "Well", wellOnly: true },
  { id: "operator", label: "Operator", kind: "text", group: "Well", wellOnly: true },
  { id: "county", label: "County", kind: "text", group: "Well", wellOnly: true },
  { id: "state", label: "State or province", kind: "text", group: "Well", wellOnly: true },
  { id: "formation", label: "Formation", kind: "text", group: "Well", wellOnly: true },
  { id: "category", label: "Category", kind: "text", group: "Well", wellOnly: true },
  { id: "interest", label: "What is owned", kind: "text", group: "Well", wellOnly: true },
  { id: "wi", label: "WI", kind: "num", group: "Well", wellOnly: true },
  { id: "nri", label: "NRI", kind: "num", group: "Well", wellOnly: true },
  { id: "count", label: "Wells", kind: "int", group: "Well" },
];
const METRICS: OneLineCol[] = [
  { id: "irr", label: "IRR", kind: "pct", group: "Value" },
  { id: "roi", label: "ROI (undiscounted)", kind: "num", group: "Value" },
  { id: "payout", label: "Payout", kind: "months", group: "Value" },
  { id: "life", label: "Life", kind: "months", group: "Value" },
  { id: "endDate", label: "Economic limit", kind: "text", group: "Value" },
  { id: "eurOil", label: "EUR oil (gross)", kind: "oil", group: "Volumes" },
  { id: "eurGas", label: "EUR gas (gross)", kind: "gas", group: "Volumes" },
];
export const pvColId = (rate: number) => `pv@${+(rate * 100).toFixed(4)}`;
/** Every column the one-liner can show, given the PV rates chosen. */
export function oneLineColumns(pvRates: number[]): OneLineCol[] {
  const sums: OneLineCol[] = [];
  for (const s of STREAMS) {
    if (s.agg !== "sum" || s.id === "disc" || s.id === "wells") continue;
    for (const b of s.bases) {
      const c = parseColumn(columnId(s.id, b))!;
      sums.push({ id: c.id, label: c.label, kind: s.kind, group: s.group });
    }
  }
  const pvs = pvRates.map((r) => ({ id: pvColId(r), label: `PV${+(r * 100).toFixed(2)}`, kind: "money" as Kind, group: "Value" }));
  return [...INFO, ...sums, ...pvs, ...METRICS];
}
export const DEFAULT_ONELINE = ["category", "wi", "nri", "oil:net", "gas:net", "ngl:net", "boe:net", "revenue:net", "capex:net", "netCf:net", "pv@10", "irr", "payout", "life"];
export const SUMMARY_ONELINE = ["count", "oil:gross", "gas:gross", "oil:net", "gas:net", "ngl:net", "boe:net", "revenue:net", "capex:net", "netCf:net", "pv@10", "pv@15"];

export const PRESETS: Record<ReportKind, Partial<ExportSpec>> = {
  standard: { columns: STANDARD_COLUMNS, years: 15, monthlyYears: 0, layout: { orientation: "landscape" } as ExportSpec["layout"] },
  detailed: { columns: DETAILED_COLUMNS, years: 15, monthlyYears: 0, layout: { orientation: "portrait" } as ExportSpec["layout"] },
  monthly: { columns: MONTHLY_COLUMNS, years: 10, monthlyYears: 10, quarterly: false, layout: { orientation: "portrait" } as ExportSpec["layout"] },
  oneline: { oneline: DEFAULT_ONELINE, layout: { orientation: "landscape" } as ExportSpec["layout"] },
  combo: { oneline: DEFAULT_ONELINE, columns: STANDARD_COLUMNS, years: 15, monthlyYears: 0, layout: { orientation: "landscape" } as ExportSpec["layout"] },
  summary: { oneline: SUMMARY_ONELINE, subtotalBy: ["category"], summarize: "totals", layout: { orientation: "landscape" } as ExportSpec["layout"] },
};

export function defaultSpec(report: ReportKind = "standard"): ExportSpec {
  const base: ExportSpec = {
    id: "",
    name: "My export",
    report,
    wells: { pick: "all" },
    cats: null,
    scenarios: [""],
    scenarioMode: "side",
    years: 15,
    monthlyYears: 0,
    quarterly: false,
    fiscalStart: 1,
    remaining: true,
    summarize: "all",
    subtotalBy: [],
    sort: { col: "pv@10", desc: true },
    columns: STANDARD_COLUMNS,
    oneline: DEFAULT_ONELINE,
    pvRates: [0, 0.05, 0.1, 0.15, 0.2, 0.25],
    discountRate: 0.1,
    moneyScale: 1000,
    volumeScale: 1,
    decimals: 0,
    layout: { size: "letter", orientation: "landscape", title: "", subtitle: "", watermark: "", pageNumbers: true, contents: true, logo: true },
    sections: { cover: true, assumptions: true, pvProfile: true, capital: false, graph: false, notes: false },
    excel: "perBlock",
  };
  return applyPreset(base, report);
}

/** Switch the report kind and take its column and layout defaults, keeping everything else the person chose. */
export function applyPreset(spec: ExportSpec, report: ReportKind): ExportSpec {
  const p = PRESETS[report];
  return {
    ...spec,
    ...p,
    report,
    layout: { ...spec.layout, ...(p.layout ?? {}) },
  };
}

/** A saved format from an older version, or a file someone shared, filled out to a full spec. */
export function normaliseSpec(raw: Partial<ExportSpec>): ExportSpec {
  const d = defaultSpec(raw.report ?? "standard");
  const s: ExportSpec = {
    ...d,
    ...raw,
    wells: { ...d.wells, ...(raw.wells ?? {}) },
    layout: { ...d.layout, ...(raw.layout ?? {}) },
    sections: { ...d.sections, ...(raw.sections ?? {}) },
    sort: { ...d.sort, ...(raw.sort ?? {}) },
  };
  s.years = Math.max(1, Math.min(60, Math.round(s.years || 1)));
  s.monthlyYears = Math.max(0, Math.min(s.years, Math.round(s.monthlyYears || 0)));
  s.fiscalStart = Math.max(1, Math.min(12, Math.round(s.fiscalStart || 1)));
  s.subtotalBy = (s.subtotalBy ?? []).filter((f) => GROUP_FIELDS.some(([g]) => g === f)).slice(0, 3);
  s.columns = (s.columns ?? []).filter((c) => parseColumn(c));
  s.pvRates = [...new Set((s.pvRates ?? []).filter((r) => Number.isFinite(r) && r >= 0 && r < 5))].sort((a, b) => a - b);
  if (!s.pvRates.length) s.pvRates = [0.1];
  s.scenarios = s.scenarios?.length ? s.scenarios.slice(0, 4) : [""];
  s.decimals = Math.max(0, Math.min(4, Math.round(s.decimals || 0)));
  return s;
}

// ---------- periods ----------

export interface PeriodDef {
  key: string;
  label: string;
  kind: "month" | "quarter" | "year" | "remaining";
}
/** The fiscal year a month falls in, named by the calendar year it ends in. */
export function fiscalYear(month: string, fiscalStart: number): number {
  const y = +month.slice(0, 4);
  const m = +month.slice(5, 7);
  return fiscalStart === 1 ? y : m >= fiscalStart ? y + 1 : y;
}
const yearLabel = (fy: number, fiscalStart: number) => (fiscalStart === 1 ? String(fy) : `FY${fy}`);
/** Which period a month goes in, or null when it is past the years shown and there is no Remaining line. */
export function periodOf(month: string, start: string, spec: Pick<ExportSpec, "years" | "monthlyYears" | "quarterly" | "fiscalStart" | "remaining">): PeriodDef | null {
  if (month < start) return null;
  const fy = fiscalYear(month, spec.fiscalStart);
  const idx = fy - fiscalYear(start, spec.fiscalStart);
  if (idx >= spec.years) return spec.remaining ? { key: "R", label: "Remaining", kind: "remaining" } : null;
  if (idx < spec.monthlyYears) {
    if (!spec.quarterly) return { key: `M${month}`, label: month, kind: "month" };
    const m = +month.slice(5, 7);
    const q = Math.floor((((m - spec.fiscalStart + 12) % 12) / 3)) + 1;
    return { key: `Q${fy}-${q}`, label: `${spec.fiscalStart === 1 ? "" : "FY"}${fy} Q${q}`, kind: "quarter" };
  }
  return { key: `Y${fy}`, label: yearLabel(fy, spec.fiscalStart), kind: "year" };
}
/** Every period in order from the first forecast month, whether or not anything falls in it. */
export function periodList(start: string, spec: Pick<ExportSpec, "years" | "monthlyYears" | "quarterly" | "fiscalStart" | "remaining">): PeriodDef[] {
  const out: PeriodDef[] = [];
  const seen = new Set<string>();
  const startFy = fiscalYear(start, spec.fiscalStart);
  for (let i = 0; ; i++) {
    const m = addMonths(start, i);
    if (fiscalYear(m, spec.fiscalStart) - startFy >= spec.years) break;
    const p = periodOf(m, start, spec)!;
    if (!seen.has(p.key)) {
      seen.add(p.key);
      out.push(p);
    }
  }
  if (spec.remaining) out.push({ key: "R", label: "Remaining", kind: "remaining" });
  return out;
}

// ---------- blocks ----------

export interface ReportFlags {
  /** Leave this well out of every report. */
  skip?: boolean;
  /** Show no volumes for this well (as zero). */
  noVolumes?: boolean;
  /** Show no money for this well (as zero); volumes stay. */
  noCash?: boolean;
  /** Keep its gross volumes out of subtotals and the grand total. */
  grossOutOfTotals?: boolean;
}
export const FLAG_LABEL: Record<keyof ReportFlags, string> = {
  skip: "Leave out of reports",
  noVolumes: "Show no volumes",
  noCash: "Show no money",
  grossOutOfTotals: "Keep gross volumes out of totals",
};

/** Running sums for one block: per period and column, a value and (for averages) a weight. */
type Acc = Map<string, Map<string, { v: number; w: number }>>;
export interface Block {
  kind: "well" | "subtotal" | "grand";
  title: string;
  /** Group path for subtotals (field values, outermost first); the well's own path for a well. */
  path: string[];
  level: number;
  ids: string[];
  scenario: string;
  /** Period key → column id → value, for the cash-flow table, plus the "T" (total) line. */
  table: Record<string, Record<string, number>>;
  /** One-line column id → value. */
  line: Record<string, number | string>;
  /** PV at each rate in the spec. */
  pvProfile: { rate: number; pv: number }[];
  /** Capital entries (well blocks only). */
  capital: { month: string; usd: number; note: string }[];
}

export interface ExportResult {
  spec: ExportSpec;
  periods: PeriodDef[];
  cols: ColumnDef[];
  line: OneLineCol[];
  blocks: Block[];
  wells: WellCase[];
  scenarioNames: string[];
  asOf: string;
  warnings: string[];
}

/** The wells an export covers, in book order. */
export function pickWells(book: Book, spec: ExportSpec, categories: readonly string[] | null = null): WellCase[] {
  const groups = book.reportGroups ?? [];
  const ticked = new Set(spec.wells.ids ?? []);
  const group = spec.wells.pick === "group" ? groups.find((g) => g.id === spec.wells.groupId) : null;
  const inGroup = new Set(group?.ids ?? []);
  const q = (spec.wells.filter ?? "").trim().toLowerCase();
  const cats = spec.cats ? new Set<string>(spec.cats) : categories ? new Set(categories) : null;
  return book.cases.filter((c) => {
    if (c.report?.skip) return false;
    if (cats && !cats.has(c.category)) return false;
    if (spec.wells.pick === "ticked") return ticked.has(c.id);
    if (spec.wells.pick === "group") return inGroup.has(c.id);
    if (spec.wells.pick === "filter" && q)
      return [c.name, c.api, c.lease, c.field, c.operator, c.county, c.state, c.basin, c.formation, c.category]
        .some((v) => (v ?? "").toLowerCase().includes(q));
    return true;
  });
}

function wellAcc(c: WellCase, rows: EconRow[], start: string, spec: ExportSpec, cols: ColumnDef[]): Acc {
  const acc: Acc = new Map();
  const mr = (1 + spec.discountRate) ** (1 / 12) - 1;
  const f = c.report ?? {};
  const put = (key: string, rowsIn: EconRow[]) => {
    let m = acc.get(key);
    if (!m) acc.set(key, (m = new Map()));
    for (const col of cols) {
      const s = col.stream;
      const blank = (f.noVolumes && (s.volume || s.group === "Prices")) || (f.noCash && s.money);
      let v = 0;
      let w = 0;
      if (!blank)
        for (const r of rowsIn) {
          let x = s.get(r, col.basis);
          if (s.id === "disc") x /= (1 + mr) ** (monthIndex(start, r.month) + 0.5);
          if (s.agg === "avg") {
            const wt = s.weight!(r);
            v += x * wt;
            w += wt;
          } else v += x;
        }
      const cell = m.get(col.id) ?? { v: 0, w: 0 };
      cell.v += v;
      cell.w += w;
      m.set(col.id, cell);
    }
  };
  const byPeriod = new Map<string, EconRow[]>();
  for (const r of rows) {
    const p = periodOf(r.month, start, spec);
    if (!p) continue;
    byPeriod.set(p.key, [...(byPeriod.get(p.key) ?? []), r]);
  }
  for (const [k, rs] of byPeriod) put(k, rs);
  put("T", rows.filter((r) => r.month >= start));
  return acc;
}

function addAcc(into: Acc, from: Acc, cols: ColumnDef[], skipGross: boolean, sign = 1) {
  for (const [k, m] of from) {
    let t = into.get(k);
    if (!t) into.set(k, (t = new Map()));
    for (const [cid, cell] of m) {
      const col = cols.find((c) => c.id === cid)!;
      if (skipGross && col.stream.volume && col.basis === "gross") continue;
      const x = t.get(cid) ?? { v: 0, w: 0 };
      x.v += sign * cell.v;
      x.w += cell.w;
      t.set(cid, x);
    }
  }
}

function finishTable(acc: Acc, periods: PeriodDef[], cols: ColumnDef[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  const running = new Map<string, number>();
  for (const key of [...periods.map((p) => p.key), "T"]) {
    const m = acc.get(key);
    const row: Record<string, number> = {};
    for (const col of cols) {
      const cell = m?.get(col.id);
      let v = cell ? (col.stream.agg === "avg" ? (cell.w ? cell.v / cell.w : 0) : cell.v) : 0;
      if (col.running && col.stream.agg === "sum") {
        if (key === "T") v = running.get(col.id) ?? 0;
        else {
          v = (running.get(col.id) ?? 0) + v;
          running.set(col.id, v);
        }
      }
      row[col.id] = v;
    }
    out[key] = row;
  }
  return out;
}

/** Monthly net cash flow from the first forecast month, for PV, IRR and payout. */
function monthlyCf(rows: EconRow[], start: string): number[] {
  const cf: number[] = [];
  for (const r of rows) {
    const i = monthIndex(start, r.month);
    if (i < 0) continue;
    while (cf.length <= i) cf.push(0);
    cf[i]! += r.netCf;
  }
  return cf;
}
const addCf = (a: number[], b: number[], sign = 1) => {
  for (let i = 0; i < b.length; i++) {
    while (a.length <= i) a.push(0);
    a[i]! += sign * b[i]!;
  }
};
const pvAt = (cf: number[], rate: number) => {
  const mr = (1 + rate) ** (1 / 12) - 1;
  return cf.reduce((a, x, i) => a + x / (1 + mr) ** (i + 0.5), 0);
};
function payoutMonths(cf: number[]): number | null {
  let cum = 0;
  let neg = false;
  for (let i = 0; i < cf.length; i++) {
    cum += cf[i]!;
    if (cum < 0) neg = true;
    if (neg && cum >= 0) return i + 1;
  }
  return neg ? null : 0;
}

interface Raw {
  acc: Acc;
  lineAcc: Acc;
  cf: number[];
  eurOil: number;
  eurGas: number;
  life: number;
  last: string | null;
  capex: number;
}

function lineValues(raw: Raw, lineCols: OneLineCol[], lineDefs: ColumnDef[], c: WellCase | null, count: number): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  const totals = finishTable(raw.lineAcc, [], lineDefs).T!;
  for (const col of lineCols) {
    if (col.id.startsWith("pv@")) {
      out[col.id] = pvAt(raw.cf, +col.id.slice(3) / 100);
      continue;
    }
    if (totals[col.id] != null) {
      out[col.id] = totals[col.id]!;
      continue;
    }
    switch (col.id) {
      case "count":
        out.count = count;
        break;
      case "irr": {
        const v = irrMonthly(raw.cf);
        // No money at risk (no capital, never negative) has no meaningful return: left blank.
        out.irr = v == null || v >= IRR_CEILING ? Number.NaN : v;
        break;
      }
      case "roi": {
        const net = raw.cf.reduce((a, x) => a + x, 0);
        out.roi = raw.capex > 0 ? (net + raw.capex) / raw.capex : Number.NaN;
        break;
      }
      case "payout":
        out.payout = payoutMonths(raw.cf) ?? Number.NaN;
        break;
      case "life":
        out.life = raw.life;
        break;
      case "endDate":
        out.endDate = raw.last ?? "";
        break;
      case "eurOil":
        out.eurOil = raw.eurOil;
        break;
      case "eurGas":
        out.eurGas = raw.eurGas;
        break;
      default:
        if (c) out[col.id] = wellInfo(c, col.id);
    }
  }
  return out;
}

function wellInfo(c: WellCase, id: string): string | number {
  switch (id) {
    case "api":
      return c.api ?? "";
    case "field":
      return c.field ?? "";
    case "lease":
      return c.lease ?? "";
    case "operator":
      return c.operator ?? "";
    case "county":
      return c.county ?? "";
    case "state":
      return c.state ?? "";
    case "formation":
      return c.formation ?? "";
    case "category":
      return c.category;
    case "interest":
      return INTEREST_LABEL[c.interest ?? "wi"];
    case "wi":
      return c.wi;
    case "nri":
      return c.nri;
    default:
      return "";
  }
}

const emptyRaw = (): Raw => ({ acc: new Map(), lineAcc: new Map(), cf: [], eurOil: 0, eurGas: 0, life: 0, last: null, capex: 0 });
function addRaw(into: Raw, r: Raw, cols: ColumnDef[], lineDefs: ColumnDef[], skipGross: boolean, sign = 1) {
  addAcc(into.acc, r.acc, cols, skipGross, sign);
  addAcc(into.lineAcc, r.lineAcc, lineDefs, skipGross, sign);
  addCf(into.cf, r.cf, sign);
  into.eurOil += sign * r.eurOil;
  into.eurGas += sign * r.eurGas;
  into.capex += sign * r.capex;
  into.life = Math.max(into.life, r.life);
  if (r.last && (!into.last || r.last > into.last)) into.last = r.last;
}

/**
 * Run the export: every block (wells, subtotals, grand total) for every scenario, in print order.
 * `scenarios` holds one run set per price deck chosen; the first is the base.
 */
export function buildExport(
  book: Book,
  scenarios: { name: string; runs: Map<string, CaseRun> }[],
  specIn: ExportSpec,
  categories: readonly string[] | null = null,
): ExportResult {
  const spec = normaliseSpec(specIn);
  const start = addMonths(book.settings.asOf, 1);
  const periods = periodList(start, spec);
  const cols = spec.columns.map((c) => parseColumn(c, spec.discountRate)!).filter(Boolean);
  const line = oneLineColumns(spec.pvRates).filter((c) => spec.oneline.includes(c.id));
  // The one-liner's stream columns are summed over the whole life.
  const lineDefs = line.map((c) => parseColumn(c.id, spec.discountRate)).filter((c): c is ColumnDef => !!c);
  const wells = pickWells(book, spec, categories);
  const warnings: string[] = [];
  const sets = scenarios.length ? scenarios : [{ name: "Base", runs: new Map<string, CaseRun>() }];

  // Raw sums per well per scenario.
  const raws = sets.map((s) => {
    const m = new Map<string, Raw>();
    for (const c of wells) {
      const e = s.runs.get(c.id)?.econ;
      if (!e) continue;
      const rows = e.rows;
      const cf = monthlyCf(rows, start);
      m.set(c.id, {
        acc: wellAcc(c, rows, start, spec, cols),
        lineAcc: wellAcc(c, rows, start, { ...spec, years: 1, monthlyYears: 0, remaining: false }, lineDefs),
        cf: c.report?.noCash ? cf.map(() => 0) : cf,
        eurOil: c.report?.noVolumes ? 0 : e.eur.oil,
        eurGas: c.report?.noVolumes ? 0 : e.eur.gas,
        life: rows.filter((r) => r.month >= start).length,
        last: e.lastMonth,
        capex: rows.reduce((a, r) => a + r.capex, 0),
      });
    }
    return m;
  });
  const missing = wells.filter((c) => !raws[0]!.has(c.id));
  if (missing.length) warnings.push(`${missing.length} well${missing.length === 1 ? "" : "s"} had no economics and ${missing.length === 1 ? "is" : "are"} left out: ${missing.slice(0, 5).map((c) => c.name).join(", ")}${missing.length > 5 ? "…" : ""}.`);
  const live = wells.filter((c) => raws[0]!.has(c.id));

  // Combine scenarios for "sum" and "diff"; "side" keeps each.
  const combined: { name: string; raw: Map<string, Raw> }[] =
    sets.length < 2 || spec.scenarioMode === "side"
      ? sets.map((s, i) => ({ name: s.name, raw: raws[i]! }))
      : [
          {
            name: spec.scenarioMode === "sum" ? sets.map((s) => s.name).join(" + ") : `${sets[0]!.name} minus ${sets[1]!.name}`,
            raw: new Map(
              live.map((c) => {
                const r = emptyRaw();
                raws.forEach((m, i) => {
                  if (spec.scenarioMode === "diff" && i > 1) return;
                  const x = m.get(c.id);
                  if (x) addRaw(r, x, cols, lineDefs, false, spec.scenarioMode === "diff" && i === 1 ? -1 : 1);
                });
                return [c.id, r];
              }),
            ),
          },
        ];
  if (spec.scenarioMode === "diff" && sets.length > 2) warnings.push("A difference compares the first two scenarios; the rest are left out.");

  // Order: grouped by the subtotal fields, ranked inside each group.
  const sortCol = spec.sort.col;
  const base = combined[0]!.raw;
  const rankOf = new Map(
    live.map((c) => {
      const v = lineValues(base.get(c.id)!, oneLineColumns(spec.pvRates).filter((x) => x.id === sortCol), lineDefs, c, 1)[sortCol];
      return [c.id, v] as const;
    }),
  );
  const cmp = (a: WellCase, b: WellCase) => {
    const x = rankOf.get(a.id);
    const y = rankOf.get(b.id);
    let d = 0;
    if (typeof x === "number" && typeof y === "number") d = (Number.isNaN(x) ? -Infinity : x) - (Number.isNaN(y) ? -Infinity : y);
    else d = String(x ?? a.name).localeCompare(String(y ?? b.name));
    if (sortCol === "category" || (typeof x !== "number" && typeof y !== "number")) {
      const ci = (c: WellCase) => (RESOURCE_CATEGORIES as readonly string[]).indexOf(c.category);
      if (sortCol === "category") d = ci(a) - ci(b);
    }
    return (spec.sort.desc ? -d : d) || a.name.localeCompare(b.name);
  };

  const blocks: Block[] = [];
  const by = spec.subtotalBy;
  const showWells = spec.summarize === "all" || spec.summarize === "wells";
  const showSubs = (spec.summarize === "all" || spec.summarize === "totals") && by.length > 0;
  const showGrand = spec.summarize !== "wells";

  for (const sc of combined) {
    const block = (kind: Block["kind"], title: string, path: string[], level: number, ws: WellCase[]): Block => {
      const raw = emptyRaw();
      for (const c of ws) {
        const r = sc.raw.get(c.id);
        if (r) addRaw(raw, r, cols, lineDefs, kind !== "well" && !!c.report?.grossOutOfTotals);
      }
      const one = kind === "well" ? ws[0]! : null;
      return {
        kind,
        title,
        path,
        level,
        ids: ws.map((c) => c.id),
        scenario: sc.name,
        table: finishTable(raw.acc, periods, cols),
        line: lineValues(raw, line, lineDefs, one, ws.length),
        pvProfile: spec.pvRates.map((rate) => ({ rate, pv: pvAt(raw.cf, rate) })),
        capital: one ? one.capex.filter((x) => x.month >= start).map((x) => ({ month: x.month, usd: x.usd * (one.wi || 0), note: x.note ?? "" })) : [],
      };
    };
    const walk = (ws: WellCase[], depth: number, path: string[]) => {
      if (depth >= by.length) {
        if (showWells) for (const c of [...ws].sort(cmp)) blocks.push(block("well", c.name, [...path], depth, [c]));
        return;
      }
      const field = by[depth]!;
      const buckets = new Map<string, WellCase[]>();
      for (const c of ws) {
        const k = field === "category" ? c.category : attrOf(c, field);
        buckets.set(k, [...(buckets.get(k) ?? []), c]);
      }
      const keys = [...buckets.keys()].sort((a, b) =>
        field === "category" ? (RESOURCE_CATEGORIES as readonly string[]).indexOf(a) - (RESOURCE_CATEGORIES as readonly string[]).indexOf(b) || a.localeCompare(b) : a.localeCompare(b),
      );
      for (const k of keys) {
        const label = field === "category" ? (RESOURCE_CATEGORY_LABEL[k as ResourceCategory] ?? k) : k;
        walk(buckets.get(k)!, depth + 1, [...path, label]);
        if (showSubs) blocks.push(block("subtotal", `Total ${label}`, [...path, label], depth, buckets.get(k)!));
      }
    };
    walk(live, 0, []);
    if (showGrand) blocks.push(block("grand", "Grand total", [], 0, live));
  }
  // Side by side: each block's scenarios next to each other, in the base scenario's order.
  if (combined.length > 1) {
    const n = blocks.length / combined.length;
    const inter: Block[] = [];
    for (let i = 0; i < n; i++) for (let s = 0; s < combined.length; s++) inter.push(blocks[s * n + i]!);
    blocks.splice(0, blocks.length, ...inter);
  }
  return {
    spec,
    periods,
    cols,
    line,
    blocks,
    wells: live,
    scenarioNames: combined.map((s) => s.name),
    asOf: book.settings.asOf,
    warnings,
  };
}

// ---------- numbers as shown ----------


export interface Shown {
  header: string;
  kind: Kind;
}
/** The unit label with the scale prefix (M$, MM$, Mbbl). */
export function scaledUnit(kind: Kind, d: Display, spec: Pick<ExportSpec, "moneyScale" | "volumeScale">): string {
  const u = unitOf(kind, d);
  if (kind === "money") return spec.moneyScale === 1 ? u : `${spec.moneyScale === 1000 ? "M" : "MM"} ${u}`;
  if ((kind === "oil" || kind === "gas" || kind === "water" || kind === "boe") && spec.volumeScale === 1000) return `M${u}`;
  return u;
}
export function scaledHeader(label: string, kind: Kind, d: Display, spec: Pick<ExportSpec, "moneyScale" | "volumeScale">): string {
  const u = scaledUnit(kind, d, spec);
  if (!u || u === "%") return label;
  return `${label} (${u})`;
}
/** A number in the person's units, currency and scale. */
export function scaledValue(kind: Kind, v: number, d: Display, spec: Pick<ExportSpec, "moneyScale" | "volumeScale">): number {
  const x = toDisplay(kind, v, d);
  if (kind === "money") return x / spec.moneyScale;
  if (kind === "oil" || kind === "gas" || kind === "water" || kind === "boe") return x / spec.volumeScale;
  return x;
}
/** A cell as text in the person's units, scale and decimals. */
export function scaledText(kind: Kind, v: number | string | null | undefined, d: Display, spec: Pick<ExportSpec, "moneyScale" | "volumeScale" | "decimals">): string {
  if (v == null || v === "") return "";
  if (typeof v === "string") return v;
  if (!Number.isFinite(v)) return "";
  if (kind === "months") return v === 0 ? "now" : String(Math.round(v));
  if (kind === "int") return String(Math.round(v));
  if (kind === "num") return v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  if (kind === "pct") return `${(v * 100).toFixed(1)}%`;
  const x = scaledValue(kind, v, d, spec);
  const dp = kind === "oilPrice" || kind === "gasPrice" ? 2 : spec.decimals;
  const s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return x < 0 && s.replace(/[0.,]/g, "") !== "" ? `(${s})` : s;
}
export { headerOf };

// ---------- flat tables for Excel and CSV ----------


const blockName = (b: Block, multi: boolean) => `${b.title}${multi ? ` (${b.scenario})` : ""}`;

/** Excel sheets: the one-liner, then one sheet per block (or one long sheet), numbers in the person's units. */
export function exportSheets(r: ExportResult, d: Display, preamble: string[] = []): XSheet[] {
  const sheets: XSheet[] = [];
  const used = new Set<string>();
  const multi = r.scenarioNames.length > 1;
  const sv = (kind: Kind, v: number | string | undefined): XCell =>
    v == null ? null : typeof v === "string" ? v : Number.isFinite(v) ? (kind === "pct" ? v * 100 : kind === "num" || kind === "int" || kind === "months" ? v : scaledValue(kind, v, d, r.spec)) : null;
  if (hasOneLine(r.spec.report)) {
    const header = ["Line", ...(multi ? ["Scenario"] : []), ...r.line.map((c) => scaledHeader(c.label, c.kind, d, r.spec))];
    const rows = r.blocks.map((b) => [
      `${"  ".repeat(b.kind === "well" ? b.level : b.level)}${b.title}`,
      ...(multi ? [b.scenario] : []),
      ...r.line.map((c) => sv(c.kind, b.line[c.id])),
    ]);
    sheets.push({ name: sheetName("One line", used), preamble, header, rows, widths: [34, ...(multi ? [18] : []), ...r.line.map(() => 14)] });
  }
  if (isPeriodic(r.spec.report)) {
    const colHeads = r.cols.map((c) => scaledHeader(c.label, c.stream.kind, d, r.spec));
    const lines = (b: Block) => [
      ...r.periods.map((p) => [p.label, ...r.cols.map((c) => sv(c.stream.kind, b.table[p.key]?.[c.id]))]),
      ["Total", ...r.cols.map((c) => sv(c.stream.kind, b.table.T?.[c.id]))],
    ];
    if (r.spec.excel === "oneSheet") {
      const header = ["Well or total", ...(multi ? ["Scenario"] : []), "Period", ...colHeads];
      const rows: XCell[][] = [];
      for (const b of r.blocks) for (const l of lines(b)) rows.push([b.title, ...(multi ? [b.scenario] : []), ...l]);
      sheets.push({ name: sheetName("Cash flow", used), preamble, header, rows, widths: [30, ...(multi ? [18] : []), 12, ...colHeads.map(() => 14)] });
    } else {
      for (const b of r.blocks) {
        sheets.push({
          name: sheetName(blockName(b, multi), used),
          preamble: [...preamble, blockName(b, multi)],
          header: ["Period", ...colHeads],
          rows: lines(b),
          widths: [12, ...colHeads.map(() => 14)],
        });
      }
    }
  }
  return sheets;
}

const csvCell = (v: XCell) => {
  if (v == null) return "";
  if (typeof v === "object") return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** One long CSV: a line per block and period (or per block for a one-liner), ready for a pivot table. */
export function exportCsv(r: ExportResult, d: Display): string {
  const sheets = exportSheets({ ...r, spec: { ...r.spec, excel: "oneSheet" } }, d);
  const pick = isPeriodic(r.spec.report) ? sheets[sheets.length - 1]! : sheets[0]!;
  return [pick.header, ...pick.rows].map((row) => row.map(csvCell).join(",")).join("\n") + `\n\n${disclaimerCsvLines()}\n`;
}

// ---------- graphs as SVG ----------

export interface SeriesPoint {
  month: string;
  /** Average daily rate in the month. */
  rate: number;
}
export interface GraphSeries {
  label: string;
  color: string;
  history: SeriesPoint[];
  forecast: SeriesPoint[];
}
/** A semi-log rate-time graph as an SVG document: history as dots, the forecast as a line, one colour per stream. */
export function graphSvg(title: string, series: GraphSeries[], w = 900, h = 520, unit = "per day"): string {
  const all = series.flatMap((s) => [...s.history, ...s.forecast]).filter((p) => p.rate > 0);
  const pad = { l: 64, r: 16, t: 34, b: 40 };
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Helvetica, Arial, sans-serif"><rect width="${w}" height="${h}" fill="#fff"/>`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const notice = `<text x="${w / 2}" y="${h - 6}" text-anchor="middle" font-size="9" fill="#666">${esc(DISCLAIMER_BRIEF)}</text>`;
  if (!all.length) return `${head}<text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-size="14">${esc(title)}: no production to plot</text>${notice}</svg>`;
  const months = all.map((p) => p.month).sort();
  const m0 = months[0]!;
  const m1 = months[months.length - 1]!;
  const span = Math.max(1, monthIndex(m0, m1));
  const lo = Math.floor(Math.log10(Math.min(...all.map((p) => p.rate))));
  const hi = Math.ceil(Math.log10(Math.max(...all.map((p) => p.rate))));
  const top = hi === lo ? hi + 1 : hi;
  const X = (m: string) => pad.l + (monthIndex(m0, m) / span) * (w - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - (Math.log10(v) - lo) / (top - lo)) * (h - pad.t - pad.b);
  const out: string[] = [head, `<text x="${pad.l}" y="20" font-size="14" font-weight="bold">${esc(title)}</text>`];
  for (let e = lo; e <= top; e++) {
    const y = Y(10 ** e);
    out.push(`<line x1="${pad.l}" x2="${w - pad.r}" y1="${y}" y2="${y}" stroke="#ccc"/><text x="${pad.l - 6}" y="${y + 4}" font-size="11" text-anchor="end">${(10 ** e).toLocaleString("en-US")}</text>`);
  }
  const y0 = +m0.slice(0, 4);
  const y1 = +m1.slice(0, 4);
  const step = Math.max(1, Math.ceil((y1 - y0) / 12));
  for (let y = y0; y <= y1; y += step) {
    const x = X(`${y}-01`);
    if (x < pad.l) continue;
    out.push(`<line x1="${x}" x2="${x}" y1="${pad.t}" y2="${h - pad.b}" stroke="#eee"/><text x="${x}" y="${h - pad.b + 16}" font-size="11" text-anchor="middle">${y}</text>`);
  }
  out.push(`<rect x="${pad.l}" y="${pad.t}" width="${w - pad.l - pad.r}" height="${h - pad.t - pad.b}" fill="none" stroke="#333"/>`);
  out.push(`<text x="14" y="${h / 2}" font-size="11" transform="rotate(-90 14 ${h / 2})" text-anchor="middle">Rate (${esc(unit)})</text>`);
  series.forEach((s, i) => {
    for (const p of s.history) if (p.rate > 0) out.push(`<circle cx="${X(p.month).toFixed(1)}" cy="${Y(p.rate).toFixed(1)}" r="2" fill="${s.color}"/>`);
    const pts = s.forecast.filter((p) => p.rate > 0).map((p) => `${X(p.month).toFixed(1)},${Y(p.rate).toFixed(1)}`);
    if (pts.length > 1) out.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${s.color}" stroke-width="2"/>`);
    out.push(`<rect x="${pad.l + 10 + i * 90}" y="${pad.t + 8}" width="10" height="10" fill="${s.color}"/><text x="${pad.l + 24 + i * 90}" y="${pad.t + 17}" font-size="11">${esc(s.label)}</text>`);
  });
  out.push(notice, "</svg>");
  return out.join("");
}

// ---------- saved runs and report groups ----------

export interface ReportGroup {
  id: string;
  name: string;
  ids: string[];
}
export interface SavedRun {
  id: string;
  name: string;
  created: string;
  by: string;
  result: Omit<ExportResult, "wells" | "cols"> & { wellNames: string[]; colIds: string[] };
}
/** A run kept with the book so it opens later without re-running (numbers frozen as they were). */
export function saveRun(r: ExportResult, name: string, created: string, by: string, id: string): SavedRun {
  const { wells, cols, ...rest } = r;
  return {
    id,
    name: name.trim() || r.spec.name,
    created,
    by,
    result: { ...structuredClone(rest), wellNames: wells.map((w) => w.name), colIds: cols.map((c) => c.id) },
  };
}
export function runFromSaved(s: SavedRun): ExportResult {
  const { wellNames, colIds, ...rest } = s.result;
  return {
    ...rest,
    cols: colIds.map((id) => parseColumn(id, rest.spec.discountRate)).filter((c): c is ColumnDef => !!c),
    wells: wellNames.map((name) => ({ name }) as WellCase),
  };
}

/** A format saved to a file so a colleague can load it (PHDWin calls these report packages). */
export const FORMAT_KIND = "aisopach-forecast/export-format";
export function formatFile(spec: ExportSpec): string {
  return JSON.stringify({ kind: FORMAT_KIND, version: 1, spec }, null, 2);
}
export function readFormatFile(text: string): ExportSpec {
  const j = JSON.parse(text) as { kind?: string; spec?: Partial<ExportSpec> };
  if (j.kind !== FORMAT_KIND || !j.spec) throw new Error("This is not an AIsopach export format file.");
  return normaliseSpec({ ...j.spec, id: "" });
}
