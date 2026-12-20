// Reports: the ready-made ones an evaluator prints every year (reserves summary, one line per well, cash flow
// by year and by month, the standardized measure, forecast pages), a report builder for everything else, and
// exports (Excel with live totals, CSV, ARIES and case table, a full backup of the book). Every figure is read from
// the engine's runs; nothing here computes economics, it only selects, sums and lays out.
import { evaluateMetric, runReport } from "./engine/analysis.ts";
import {
  addMonths,
  classOf,
  type Conventions,
  discountFactors,
  DEFAULT_KNOBS,
  DEFAULT_RISK,
  type EconRow,
  irrMonthly,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABEL,
  type ResourceCategory,
  resourceClass,
} from "./engine/engine.ts";
import { type ExportCase, ariesExport, caseTableExport, reportCsv } from "./engine/parse.ts";
import {
  boeUnit,
  currencySymbol,
  type Display,
  M3_PER_BBL,
  E3M3_PER_MCF,
  priceToDisplay,
  priceUnit,
} from "./format.ts";
import { attrOf, bookCases, GROUP_FIELDS, type GroupField } from "./operators.ts";
import { deckFor, deckYears } from "./decks.ts";
import { zoneReady } from "./zones.ts";
import { type Book, type CaseRun, inputFor, INTEREST_LABEL, outOfTotals, type WellCase } from "./workbench.ts";
import type { XCell, XSheet } from "./xlsx.ts";
import { disclaimerCsvLines } from "./disclaimers.ts";

// ---------- tables ----------

export type Kind = "text" | "money" | "boe" | "oil" | "gas" | "water" | "pct" | "int" | "num" | "months" | "oilPrice" | "gasPrice";
export interface Col {
  key: string;
  label: string;
  kind: Kind;
  /** Summed in the total row. */
  sum?: boolean;
}
export type Cell = string | number | null;
export type Row = Record<string, Cell> & { _id?: string | null; _sub?: string | null };
export interface ReportTable {
  title: string;
  subtitle?: string;
  cols: Col[];
  rows: Row[];
  total?: boolean;
  notes?: string[];
}

/** The unit a column's numbers are in, as shown (the header carries it once). */
export function unitOf(kind: Kind, d: Display): string {
  const metric = d.units === "metric";
  switch (kind) {
    case "money":
      return d.currency;
    case "boe":
      return boeUnit(d);
    case "oil":
    case "water":
      return metric ? "m³" : "bbl";
    case "gas":
      return metric ? "e³m³" : "mcf";
    case "pct":
      return "%";
    case "months":
      return "months";
    case "oilPrice":
      return priceUnit("per_bbl", d);
    case "gasPrice":
      return priceUnit("per_mmbtu", d);
    default:
      return "";
  }
}

/** An engine value (bbl, mcf, USD, fraction) in the evaluator's units, as a plain number. */
export function toDisplay(kind: Kind, v: number, d: Display): number {
  const metric = d.units === "metric";
  switch (kind) {
    case "money":
      return v * d.perUsd;
    case "boe":
    case "oil":
    case "water":
      return metric ? v * M3_PER_BBL : v;
    case "gas":
      return metric ? v * E3M3_PER_MCF : v;
    case "pct":
      return v * 100;
    case "oilPrice":
      return priceToDisplay("per_bbl", v, d);
    case "gasPrice":
      return priceToDisplay("per_mmbtu", v, d);
    default:
      return v;
  }
}

const f0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const f1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const f2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f4 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

/** A cell as text, in the evaluator's units (the unit is in the column header). */
export function cellText(kind: Kind, v: Cell, d: Display): string {
  if (v == null || v === "") return "";
  if (typeof v === "string") return v;
  if (!Number.isFinite(v)) return "";
  const x = toDisplay(kind, v, d);
  switch (kind) {
    case "pct":
      return `${f1.format(x)}%`;
    case "num":
      return f4.format(x);
    case "oilPrice":
    case "gasPrice":
      return f2.format(x);
    case "gas":
      return d.units === "metric" ? f1.format(x) : f0.format(x);
    default:
      return f0.format(x);
  }
}

export const headerOf = (c: Col, d: Display) => {
  const u = unitOf(c.kind, d);
  return u && u !== "%" ? `${c.label} (${u})` : c.label;
};

/** The total row: sums of the summed columns. */
export function totalsOf(t: ReportTable): Row {
  const out: Row = {};
  for (const c of t.cols) if (c.sum) out[c.key] = t.rows.reduce((a, r) => a + (typeof r[c.key] === "number" ? (r[c.key] as number) : 0), 0);
  return out;
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The table as CSV in display units, numbers unformatted so a spreadsheet reads them as numbers. */
export function tableCsv(t: ReportTable, d: Display): string {
  const num = (c: Col, v: Cell) =>
    v == null || v === "" ? "" : typeof v === "string" ? csvCell(v) : String(+toDisplay(c.kind, v, d).toFixed(c.kind === "num" ? 6 : 4));
  const lines = [t.cols.map((c) => csvCell(headerOf(c, d))).join(",")];
  for (const r of t.rows) lines.push(t.cols.map((c) => num(c, r[c.key] ?? null)).join(","));
  if (t.total) {
    const tot = totalsOf(t);
    lines.push(t.cols.map((c, i) => (i === 0 ? "Total" : c.sum ? num(c, tot[c.key] ?? null) : "")).join(","));
  }
  return `${[t.title, t.subtitle ?? ""].filter(Boolean).map(csvCell).join("\n")}\n\n${lines.join("\n")}\n\n${disclaimerCsvLines()}\n`;
}

/** The table as an Excel sheet, with a live SUM total row. */
export function tableSheet(t: ReportTable, d: Display, preamble: string[] = []): XSheet {
  const rows: XCell[][] = t.rows.map((r) =>
    t.cols.map((c) => {
      const v = r[c.key];
      if (v == null || v === "") return null;
      if (typeof v === "string") return v;
      return +toDisplay(c.kind, v, d).toFixed(c.kind === "num" ? 6 : 4);
    }),
  );
  return {
    name: t.title,
    preamble: [t.title, ...(t.subtitle ? [t.subtitle] : []), ...preamble, ...(t.notes ?? [])],
    header: t.cols.map((c) => headerOf(c, d)),
    rows,
    sumCols: t.total ? t.cols.flatMap((c, i) => (c.sum ? [i] : [])) : undefined,
    widths: t.cols.map((c, i) => (i === 0 ? 28 : Math.max(12, headerOf(c, d).length + 2))),
  };
}

// ---------- what a report covers ----------

/** Categories reported under the book's standard: the SEC reports reserves only. */
export const reportedCategories = (book: Book): ResourceCategory[] =>
  RESOURCE_CATEGORIES.filter((k) => (book.settings.mode !== "sec" && !book.settings.ni51) || resourceClass(k) === "reserves");

/** Cases with a run, in the categories; sum plots, replaced members and non-economic cases left out unless `all`. */
const ran = (book: Book, runs: Map<string, CaseRun>, cats?: ResourceCategory[] | null, all = false) => {
  const out = all ? new Set<string>() : outOfTotals(book, runs);
  return book.cases.flatMap((c) => {
    const e = runs.get(c.id)?.econ;
    return e && !out.has(c.id) && (!cats || cats.includes(c.category)) ? [{ c, e }] : [];
  });
};

/** The book's basis in one line, printed under every report title. */
export function basisLine(book: Book): string {
  const s = book.settings;
  const d = s.display;
  const sym = currencySymbol(d.currency);
  return [
    `Effective ${s.asOf}`,
    s.ni51 ? "NI 51-101 basis (COGEH)" : s.mode === "sec" ? "SEC basis" : "SPE-PRMS basis",
    `${s.secPrices ? "SEC 12-month average" : "Flat"} prices: oil ${sym}${f2.format(priceToDisplay("per_bbl", s.wti, d))}/${d.units === "metric" ? "m³" : "bbl"}, gas ${sym}${f2.format(priceToDisplay("per_mmbtu", s.hh, d))}/${d.units === "metric" ? "GJ" : "MMBtu"}`,
    s.costEscPct ? `costs escalated ${f1.format(s.costEscPct * 100)}% a year` : "costs held flat",
    d.currency !== "USD" ? `${d.currency} at ${f4.format(d.perUsd)} per US dollar` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

// ---------- ready-made reports ----------

const VOL_COLS: Col[] = [
  { key: "netOil", label: "Net oil", kind: "oil", sum: true },
  { key: "netGas", label: "Net gas", kind: "gas", sum: true },
  { key: "netNgl", label: "Net NGL", kind: "oil", sum: true },
  { key: "netBoe", label: "Net", kind: "boe", sum: true },
];

/** Reserves and resources by category, with 1P, 2P and 3P subtotals. */
export function reservesSummary(book: Book, runs: Map<string, CaseRun>): ReportTable {
  const cats = reportedCategories(book);
  const all = ran(book, runs, cats);
  const line = (label: string, members: { e: (typeof all)[number]["e"] }[], sub: string | null): Row => ({
    _sub: sub,
    label,
    wells: members.length,
    netOil: members.reduce((a, x) => a + x.e.net.oil, 0),
    netGas: members.reduce((a, x) => a + x.e.net.gas, 0),
    netNgl: members.reduce((a, x) => a + x.e.net.ngl, 0),
    netBoe: members.reduce((a, x) => a + x.e.net.boe, 0),
    revenue: members.reduce((a, x) => a + x.e.revenue, 0),
    capex: members.reduce((a, x) => a + x.e.capex, 0),
    netCf: members.reduce((a, x) => a + x.e.netCf, 0),
    pv10: members.reduce((a, x) => a + (x.e.pv["10"] ?? 0), 0),
  });
  const rows: Row[] = [];
  for (const k of cats) {
    const m = all.filter((x) => x.c.category === k);
    if (m.length) rows.push(line(`${k}: ${RESOURCE_CATEGORY_LABEL[k]}`, m, null));
    const sub = { PUD: ["1P", ["PDP", "PDNP", "PUD"]], PROB: ["2P", ["PDP", "PDNP", "PUD", "PROB"]], POSS: ["3P", ["PDP", "PDNP", "PUD", "PROB", "POSS"]] } as Record<string, [string, string[]]>;
    const s = sub[k];
    if (s) {
      const members = all.filter((x) => s[1].includes(x.c.category));
      if (members.length && m.length) rows.push(line(`Total ${s[0]}`, members, "subtotal"));
    }
  }
  return {
    title: book.settings.mode === "sec" || book.settings.ni51 ? "Reserves summary" : "Reserves and resources summary",
    subtitle: basisLine(book),
    cols: [
      { key: "label", label: "Category", kind: "text" },
      { key: "wells", label: "Wells", kind: "int" },
      ...VOL_COLS,
      { key: "revenue", label: "Revenue", kind: "money" },
      { key: "capex", label: "Capital", kind: "money" },
      { key: "netCf", label: "Future net revenue", kind: "money" },
      { key: "pv10", label: "PV10", kind: "money" },
    ],
    rows,
    notes: [
      "Volumes are net to the evaluated interest. Future net revenue is before income tax, undiscounted; PV10 is discounted at 10% a year, " + discountingText(book.settings.conventions) + ".",
      ...(book.settings.mode === "prms" && !book.settings.ni51
        ? ["Contingent and prospective resources are unrisked here and are not reserves; they are not added to reserves."]
        : []),
    ],
  };
}

/** One line per well, the reserves report staple. */
export function oneLinePerWell(book: Book, runs: Map<string, CaseRun>, cats?: ResourceCategory[] | null): ReportTable {
  const rows: Row[] = ran(book, runs, cats ?? reportedCategories(book)).map(({ c, e }) => ({
    _id: c.id,
    name: c.name,
    api: c.api,
    lease: c.lease,
    operator: c.operator,
    category: c.category,
    interest: c.interest && c.interest !== "wi" ? INTEREST_LABEL[c.interest] : "WI",
    wi: c.wi,
    nri: c.nri,
    netOil: e.net.oil,
    netGas: e.net.gas,
    netBoe: e.net.boe,
    revenue: e.revenue,
    capex: e.capex,
    netCf: e.netCf,
    pv10: e.pv["10"] ?? 0,
    irr: e.irr == null || e.irr >= 20 ? null : e.irr,
    payout: e.payoutMonths,
    life: e.lifeMonths,
  }));
  return {
    title: "One line per well",
    subtitle: basisLine(book),
    cols: [
      { key: "name", label: "Well", kind: "text" },
      { key: "api", label: "API / UWI", kind: "text" },
      { key: "lease", label: "Lease", kind: "text" },
      { key: "operator", label: "Operator", kind: "text" },
      { key: "category", label: "Cat.", kind: "text" },
      { key: "interest", label: "Interest", kind: "text" },
      { key: "wi", label: "WI", kind: "num" },
      { key: "nri", label: "NRI", kind: "num" },
      { key: "netOil", label: "Net oil", kind: "oil", sum: true },
      { key: "netGas", label: "Net gas", kind: "gas", sum: true },
      { key: "netBoe", label: "Net", kind: "boe", sum: true },
      { key: "revenue", label: "Revenue", kind: "money", sum: true },
      { key: "capex", label: "Capital", kind: "money", sum: true },
      { key: "netCf", label: "Net cash flow", kind: "money", sum: true },
      { key: "pv10", label: "PV10", kind: "money", sum: true },
      { key: "irr", label: "IRR", kind: "pct" },
      { key: "payout", label: "Payout", kind: "months" },
      { key: "life", label: "Life", kind: "months" },
    ],
    rows,
    total: true,
  };
}

const CF_COLS: Col[] = [
  { key: "period", label: "Period", kind: "text" },
  { key: "grossOil", label: "Gross oil", kind: "oil", sum: true },
  { key: "grossGas", label: "Gross gas", kind: "gas", sum: true },
  { key: "netOil", label: "Net oil", kind: "oil", sum: true },
  { key: "netGas", label: "Net gas", kind: "gas", sum: true },
  { key: "netNgl", label: "Net NGL", kind: "oil", sum: true },
  { key: "oilPrice", label: "Oil price", kind: "oilPrice" },
  { key: "gasPrice", label: "Gas price", kind: "gasPrice" },
  { key: "revenue", label: "Revenue", kind: "money", sum: true },
  { key: "taxes", label: "Taxes", kind: "money", sum: true },
  { key: "opex", label: "Operating costs", kind: "money", sum: true },
  { key: "capex", label: "Capital and plugging", kind: "money", sum: true },
  { key: "netCf", label: "Net cash flow", kind: "money", sum: true },
  { key: "cumCf", label: "Cumulative", kind: "money" },
  { key: "disc", label: "Discounted at 10%", kind: "money", sum: true },
];

/** How the book discounts, in words, for footnotes and the assumptions page. */
export function discountingText(conv?: Conventions | null): string {
  const m = conv?.discount ?? "midMonth";
  const from = conv?.discountDate ? `from ${conv.discountDate}` : "from the first forecast month";
  if (m === "continuous") return `continuously ${from}, cash at month end and capital at month start`;
  if (m === "endMonth") return `annually compounded ${from}, cash at month end and capital at month start`;
  return "monthly at mid-month, annual effective rates";
}

/** Monthly rows from several cases summed by period (month or year). */
function cashFlowRows(book: Book, rowsByCase: EconRow[][], by: "year" | "month"): Row[] {
  const conv = book.settings.conventions ?? null;
  const acc = new Map<string, Row & { _ow: number; _gw: number }>();
  for (const rows of rowsByCase) {
    // The same factors the engine uses for the case's PV10, so the column adds up to it.
    const f = discountFactors(rows.map((r) => r.month), 0.1, conv);
    rows.forEach((r, i) => {
      const k = by === "year" ? r.month.slice(0, 4) : r.month;
      const a =
        acc.get(k) ??
        ({ period: k, grossOil: 0, grossGas: 0, netOil: 0, netGas: 0, netNgl: 0, revenue: 0, taxes: 0, opex: 0, capex: 0, netCf: 0, disc: 0, _ow: 0, _gw: 0, oilPrice: 0, gasPrice: 0 } as Row & {
          _ow: number;
          _gw: number;
        });
      const add = (key: string, v: number) => {
        a[key] = ((a[key] as number) ?? 0) + v;
      };
      add("grossOil", r.oil);
      add("grossGas", r.gas);
      add("netOil", r.netOil);
      add("netGas", r.netGas);
      add("netNgl", r.netNgl);
      add("revenue", r.grossRev);
      add("taxes", r.taxes);
      add("opex", r.loe + r.waterCost + r.overhead);
      add("capex", r.capex + r.aro - r.salvage);
      add("netCf", r.netCf);
      add("disc", (r.netCf + r.capex) * f.cash[i]! - r.capex * f.capital[i]!);
      // Volume-weighted realised prices.
      a.oilPrice = (a.oilPrice as number) + r.oilPrice * r.netOil;
      a._ow += r.netOil;
      a.gasPrice = (a.gasPrice as number) + r.gasPrice * r.netGas;
      a._gw += r.netGas;
      acc.set(k, a);
    });
  }
  let cum = 0;
  return [...acc.values()]
    .sort((x, y) => String(x.period).localeCompare(String(y.period)))
    .map((a) => {
      cum += a.netCf as number;
      const { _ow, _gw, ...rest } = a;
      return { ...rest, oilPrice: _ow ? (a.oilPrice as number) / _ow : null, gasPrice: _gw ? (a.gasPrice as number) / _gw : null, cumCf: cum };
    });
}

/** Cash flow by year for the whole book, a category set, or one well. */
export function annualCashFlow(
  book: Book,
  runs: Map<string, CaseRun>,
  o: { cats?: ResourceCategory[] | null; caseId?: string | null; by?: "year" | "month" } = {},
): ReportTable {
  const by = o.by ?? "year";
  const picked = ran(book, runs, o.cats ?? reportedCategories(book), !!o.caseId).filter((x) => !o.caseId || x.c.id === o.caseId);
  const one = o.caseId ? picked[0]?.c : null;
  const what = one ? one.name : o.cats?.length === 1 ? `${o.cats[0]} (${RESOURCE_CATEGORY_LABEL[o.cats[0] as ResourceCategory]})` : o.cats ? o.cats.join(", ") : "All reported categories";
  return {
    title: `${by === "year" ? "Annual" : "Monthly"} cash flow: ${what}`,
    subtitle: basisLine(book),
    cols: CF_COLS.map((c) => (c.key === "period" ? { ...c, label: by === "year" ? "Year" : "Month" } : c)),
    rows: cashFlowRows(book, picked.map((x) => x.e.rows), by),
    total: true,
    notes: [
      `${picked.length} well${picked.length === 1 ? "" : "s"}. Prices are realised, weighted by net volume. Operating costs include LOE, water disposal and overhead; capital includes plugging net of salvage.`,
    ],
  };
}

/** The ASC 932 standardized measure, labelled as company analysis. */
export function standardizedMeasure(book: Book): ReportTable {
  const { cases } = bookCases(book, "1P");
  const r = runReport({ asOf: book.settings.asOf, cases });
  const s = r.standardizedMeasureAnalysis;
  return {
    title: "Standardized measure of discounted future net cash flows (proved)",
    subtitle: basisLine(book),
    cols: [
      { key: "label", label: "Line", kind: "text" },
      { key: "v", label: "Amount", kind: "money" },
    ],
    rows: [
      { label: "Future cash inflows", v: s.futureCashInflows },
      { label: "Future production costs (including production taxes)", v: -s.productionCosts },
      { label: "Future development costs (including abandonment)", v: -s.developmentCosts },
      { label: "Future income tax expense", v: -s.incomeTaxes },
      { label: "Future net cash flows", v: s.futureNetCf, _sub: "subtotal" },
      { label: "10% annual discount for timing of cash flows", v: -s.discount },
      { label: "Standardized measure", v: s.standardizedMeasure, _sub: "subtotal" },
    ],
    notes: [
      "Company analysis in the ASC 932 layout, not the audited disclosure. Under the SEC it must use the 12-month average prices and year-end costs.",
      ...(book.settings.secPrices ? [] : ["Prices here are not the SEC 12-month average; set them in Settings before using this for a filing."]),
    ],
  };
}

/** The assumptions behind the evaluation: prices, market terms, units. */
export function assumptions(book: Book): ReportTable {
  const s = book.settings;
  const d = s.display;
  const m = s.market;
  const activeDeck = deckFor(null, s);
  const rows: Row[] = [
    { label: "Effective date", v: s.asOf },
    { label: "Reporting standard", v: s.ni51 ? "NI 51-101 and COGEH" : s.mode === "sec" ? "SEC (Reg S-X 4-10)" : "SPE-PRMS 2018" },
    { label: `Oil price (${priceUnit("per_bbl", d)})`, v: f2.format(priceToDisplay("per_bbl", s.wti, d)) },
    { label: `Gas price (${priceUnit("per_mmbtu", d)})`, v: f2.format(priceToDisplay("per_mmbtu", s.hh, d)) },
    {
      label: "Price basis",
      v: activeDeck
        ? `Price deck "${activeDeck.name}"${activeDeck.notes ? ` (${activeDeck.notes})` : ""}; the flat prices above are not used`
        : s.secPrices
          ? "SEC 12-month first-day-of-month average"
          : "Evaluator's flat deck",
    },
    ...(activeDeck
      ? deckYears(activeDeck, s.asOf).map((y) => ({
          label: `  ${y.year} oil / gas`,
          v: `${f2.format(priceToDisplay("per_bbl", y.wti, d))} / ${f2.format(priceToDisplay("per_mmbtu", y.hh, d))}`,
        }))
      : []),
    { label: `Oil differential (${priceUnit("per_bbl", d)})`, v: f2.format(priceToDisplay("per_bbl", m.oil_diff, d)) },
    { label: `Gas differential (${priceUnit("per_mmbtu", d)})`, v: f2.format(priceToDisplay("per_mmbtu", m.gas_diff, d)) },
    { label: "Gas heating value (BTU factor)", v: f2.format(m.btu_factor) },
    { label: "NGL price, share of oil", v: `${f1.format(m.ngl_pct_wti * 100)}%` },
    { label: "NGL yield (bbl/MMcf)", v: f1.format(m.ngl_yield_bbl_per_mmcf) },
    { label: `Gathering (${priceUnit("per_mcf", d)})`, v: f2.format(priceToDisplay("per_mcf", m.gathering_per_mcf, d)) },
    { label: `Transport (${priceUnit("per_bbl", d)})`, v: f2.format(priceToDisplay("per_bbl", m.transport_per_bbl, d)) },
    { label: `Water disposal (${priceUnit("per_bbl", d)})`, v: f2.format(priceToDisplay("per_bbl", m.water_disposal_per_bbl ?? 0, d)) },
    { label: "Severance tax, oil", v: `${f2.format(m.sev_tax_oil_pct * 100)}%` },
    { label: "Severance tax, gas", v: `${f2.format(m.sev_tax_gas_pct * 100)}%` },
    { label: "Ad valorem tax", v: `${f2.format(m.ad_val_pct * 100)}%` },
    { label: "Cost escalation", v: `${f1.format(s.costEscPct * 100)}% a year` },
    { label: "Units and currency", v: `${d.units === "metric" ? "Metric" : "Field"} · ${d.currency}` },
    { label: "Discounting", v: discountingText(s.conventions) },
  ];
  return {
    title: "Assumptions",
    subtitle: `${book.cases.length} wells and projects`,
    cols: [
      { key: "label", label: "Input", kind: "text" },
      { key: "v", label: "Value", kind: "text" },
    ],
    rows,
  };
}

// ---------- the report builder ----------

export interface Formula {
  id: string;
  name: string;
  /** An expression over the column ids, e.g. "pv10 / netBoe". */
  expression: string;
  kind: Kind;
}
export type Period = "life" | "ntm" | "5y" | `y${string}`;
export interface ReportSpec {
  id: string;
  name: string;
  /** One row per well, or one per value of a field. */
  rowsBy: "well" | GroupField;
  columns: string[];
  formulas: Formula[];
  period: Period;
  /** null = every category the standard reports. */
  cats: ResourceCategory[] | null;
  filter: string;
  sort: { col: string; desc: boolean } | null;
}

/** What the builder can put in a column. Volume and money columns follow the period; PVs discount to the effective date. */
export const COLUMNS: { id: string; label: string; kind: Kind; group: string; wellOnly?: boolean; sum: boolean }[] = [
  { id: "api", label: "API / UWI", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "lease", label: "Lease", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "operator", label: "Operator", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "county", label: "County", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "state", label: "State or province", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "basin", label: "Basin", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "formation", label: "Formation", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "category", label: "Category", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "interest", label: "What is owned", kind: "text", group: "Well", wellOnly: true, sum: false },
  { id: "wells", label: "Wells", kind: "int", group: "Well", sum: true },
  { id: "wi", label: "WI", kind: "num", group: "Interest", wellOnly: true, sum: false },
  { id: "nri", label: "NRI", kind: "num", group: "Interest", wellOnly: true, sum: false },
  { id: "grossOil", label: "Gross oil", kind: "oil", group: "Volumes", sum: true },
  { id: "grossGas", label: "Gross gas", kind: "gas", group: "Volumes", sum: true },
  { id: "grossWater", label: "Gross water", kind: "water", group: "Volumes", sum: true },
  { id: "netOil", label: "Net oil", kind: "oil", group: "Volumes", sum: true },
  { id: "netGas", label: "Net gas", kind: "gas", group: "Volumes", sum: true },
  { id: "netNgl", label: "Net NGL", kind: "oil", group: "Volumes", sum: true },
  { id: "netBoe", label: "Net BOE", kind: "boe", group: "Volumes", sum: true },
  { id: "cumOil", label: "Cumulative oil to date", kind: "oil", group: "Volumes", sum: true },
  { id: "cumGas", label: "Cumulative gas to date", kind: "gas", group: "Volumes", sum: true },
  { id: "eurOil", label: "EUR oil (gross)", kind: "oil", group: "Volumes", sum: true },
  { id: "eurGas", label: "EUR gas (gross)", kind: "gas", group: "Volumes", sum: true },
  { id: "revenue", label: "Revenue", kind: "money", group: "Money", sum: true },
  { id: "taxes", label: "Production taxes", kind: "money", group: "Money", sum: true },
  { id: "opex", label: "Operating costs", kind: "money", group: "Money", sum: true },
  { id: "capex", label: "Capital", kind: "money", group: "Money", sum: true },
  { id: "aro", label: "Plugging net of salvage", kind: "money", group: "Money", sum: true },
  { id: "netCf", label: "Net cash flow", kind: "money", group: "Money", sum: true },
  { id: "incomeTax", label: "Income tax", kind: "money", group: "Money", sum: true },
  { id: "atCf", label: "After-tax cash flow", kind: "money", group: "Money", sum: true },
  { id: "pv0", label: "PV0", kind: "money", group: "Value", sum: true },
  { id: "pv5", label: "PV5", kind: "money", group: "Value", sum: true },
  { id: "pv9", label: "PV9", kind: "money", group: "Value", sum: true },
  { id: "pv10", label: "PV10", kind: "money", group: "Value", sum: true },
  { id: "pv15", label: "PV15", kind: "money", group: "Value", sum: true },
  { id: "pv20", label: "PV20", kind: "money", group: "Value", sum: true },
  { id: "pv25", label: "PV25", kind: "money", group: "Value", sum: true },
  { id: "riskedPv10", label: "Risked PV10", kind: "money", group: "Value", sum: true },
  { id: "atPv10", label: "After-tax PV10", kind: "money", group: "Value", sum: true },
  { id: "irr", label: "IRR", kind: "pct", group: "Value", sum: false },
  { id: "payout", label: "Payout", kind: "months", group: "Value", wellOnly: true, sum: false },
  { id: "life", label: "Life", kind: "months", group: "Value", sum: false },
];
const COL = new Map(COLUMNS.map((c) => [c.id, c]));

export const PERIOD_LABEL = (p: Period) =>
  p === "life" ? "Life" : p === "ntm" ? "Next 12 months" : p === "5y" ? "Next 5 years" : `Calendar ${p.slice(1)}`;

export const DEFAULT_SPEC = (): ReportSpec => ({
  id: "",
  name: "My report",
  rowsBy: "well",
  columns: ["category", "netOil", "netGas", "netBoe", "netCf", "pv10", "irr", "f:f1"],
  formulas: [{ id: "f1", name: "PV10 per BOE", expression: "pv10 / netBoe", kind: "num" }],
  period: "life",
  cats: null,
  filter: "",
  sort: { col: "pv10", desc: true },
});

const inPeriod = (p: Period, asOf: string) => {
  const s = addMonths(asOf, 1);
  if (p === "life") return () => true;
  if (p === "ntm") return (m: string) => m < addMonths(s, 12);
  if (p === "5y") return (m: string) => m < addMonths(s, 60);
  return (m: string) => m.startsWith(p.slice(1));
};

/** The numbers a well contributes to a row, over the period. */
function wellScope(book: Book, c: WellCase, run: CaseRun, period: Period): Record<string, number> {
  const e = run.econ;
  if (!e) return {};
  const keep = inPeriod(period, book.settings.asOf);
  const conv = book.settings.conventions ?? null;
  const months = e.rows.map((r) => r.month);
  const rows = e.rows.filter((r) => keep(r.month));
  const sum = (f: (r: EconRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  // Discounted the way the engine discounts the case's PV, so a life-of-well row matches it.
  const pvOfFlow = (rate: number, flow: (r: EconRow) => number) => {
    const f = discountFactors(months, rate, conv);
    return e.rows.reduce((a, r, i) => (keep(r.month) ? a + (flow(r) + r.capex) * f.cash[i]! - r.capex * f.capital[i]! : a), 0);
  };
  const pvAt = (rate: number) => pvOfFlow(rate, (r) => r.netCf);
  const netBoe = sum((r) => r.netOil + r.netNgl + r.netGas / DEFAULT_KNOBS.boeGas);
  const pv10 = pvAt(0.1);
  return {
    wells: 1,
    wi: c.wi,
    nri: c.nri,
    grossOil: sum((r) => r.oil),
    grossGas: sum((r) => r.gas),
    grossWater: sum((r) => r.water),
    netOil: sum((r) => r.netOil),
    netGas: sum((r) => r.netGas),
    netNgl: sum((r) => r.netNgl),
    netBoe,
    cumOil: c.history.reduce((a, h) => a + h.oil, 0),
    cumGas: c.history.reduce((a, h) => a + h.gas, 0),
    eurOil: e.eur.oil,
    eurGas: e.eur.gas,
    revenue: sum((r) => r.grossRev),
    taxes: sum((r) => r.taxes),
    opex: sum((r) => r.loe + r.waterCost + r.overhead),
    capex: sum((r) => r.capex),
    aro: sum((r) => r.aro - r.salvage),
    netCf: sum((r) => r.netCf),
    incomeTax: sum((r) => r.incomeTax),
    atCf: sum((r) => r.atCf),
    pv0: sum((r) => r.netCf),
    pv5: pvAt(0.05),
    pv9: pvAt(0.09),
    pv10,
    pv15: pvAt(0.15),
    pv20: pvAt(0.2),
    pv25: pvAt(0.25),
    riskedPv10: pv10 * (DEFAULT_RISK[c.category] ?? 1),
    atPv10: pvOfFlow(0.1, (r) => r.atCf),
    payout: e.payoutMonths ?? Number.NaN,
    life: rows.length,
  };
}

export interface BuiltReport {
  table: ReportTable;
  errors: string[];
}

/** Run a saved or draft report spec against the book. */
export function buildReport(book: Book, runs: Map<string, CaseRun>, spec: ReportSpec): BuiltReport {
  const errors: string[] = [];
  const cats = spec.cats ?? reportedCategories(book);
  const q = spec.filter.trim().toLowerCase();
  const picked = book.cases.filter(
    (c) =>
      cats.includes(c.category) &&
      runs.get(c.id)?.econ &&
      (!q || `${c.name} ${c.api} ${c.lease} ${c.operator} ${c.county ?? ""} ${c.basin ?? ""} ${c.formation ?? ""}`.toLowerCase().includes(q)),
  );
  const byWell = spec.rowsBy === "well";
  const cols: Col[] = [
    { key: "name", label: byWell ? "Well" : (GROUP_FIELDS.find(([f]) => f === spec.rowsBy)?.[1] ?? "Group"), kind: "text" },
    ...spec.columns.flatMap((id): Col[] => {
      const d = COL.get(id);
      if (d) return d.wellOnly && !byWell ? [] : [{ key: id, label: d.label, kind: d.kind, sum: d.sum }];
      const f = spec.formulas.find((x) => `f:${x.id}` === id);
      return f ? [{ key: id, label: f.name || f.expression, kind: f.kind }] : [];
    }),
  ];
  const textOf = (c: WellCase, id: string): string =>
    id === "api"
      ? c.api
      : id === "lease"
        ? c.lease
        : id === "operator"
          ? c.operator
          : id === "county"
            ? (c.county ?? "")
            : id === "state"
              ? (c.state ?? "")
              : id === "basin"
                ? (c.basin ?? "")
                : id === "formation"
                  ? (c.formation ?? "")
                  : id === "category"
                    ? c.category
                    : id === "interest"
                      ? INTEREST_LABEL[c.interest ?? "wi"]
                      : "";
  const groups = new Map<string, WellCase[]>();
  for (const c of picked) {
    const k = byWell ? c.id : attrOf(c, spec.rowsBy as GroupField);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const rows: Row[] = [];
  for (const [k, members] of groups) {
    const scope: Record<string, number> = {};
    for (const c of members) {
      const s = wellScope(book, c, runs.get(c.id) as CaseRun, spec.period);
      for (const [key, v] of Object.entries(s)) scope[key] = (scope[key] ?? 0) + v;
    }
    // IRR of the summed monthly cash flow; life is the longest member's.
    const keep = inPeriod(spec.period, book.settings.asOf);
    const flows = new Map<string, number>();
    let life = 0;
    for (const c of members) {
      const rs = (runs.get(c.id)?.econ?.rows ?? []).filter((r) => keep(r.month));
      life = Math.max(life, rs.length);
      for (const r of rs) flows.set(r.month, (flows.get(r.month) ?? 0) + r.netCf);
    }
    const cf = [...flows.entries()].sort((a, b) => a[0].localeCompare(b[0])).map((x) => x[1]);
    const irr = irrMonthly(cf);
    scope.irr = irr == null || irr >= 20 ? Number.NaN : irr;
    scope.life = life;
    if (!byWell) {
      scope.wi = Number.NaN;
      scope.nri = Number.NaN;
    }
    const one = members[0] as WellCase;
    const row: Row = { _id: byWell ? one.id : null, name: byWell ? one.name : k };
    for (const col of cols.slice(1)) {
      const def = COL.get(col.key);
      if (def?.kind === "text") row[col.key] = textOf(one, col.key);
      else if (def) row[col.key] = Number.isFinite(scope[col.key]) ? (scope[col.key] as number) : null;
      else {
        const f = spec.formulas.find((x) => `f:${x.id}` === col.key);
        const r = f ? evaluateMetric(f.expression, scope) : { value: null, error: "missing formula" };
        if (r.error && f && !errors.some((e) => e.startsWith(f.name))) errors.push(`${f.name}: ${r.error}`);
        row[col.key] = r.value;
      }
    }
    rows.push(row);
  }
  if (spec.sort && cols.some((c) => c.key === spec.sort?.col)) {
    const { col, desc } = spec.sort;
    rows.sort((a, b) => {
      const x = a[col];
      const y = b[col];
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""));
      return desc ? -c : c;
    });
  }
  return {
    table: {
      title: spec.name || "Report",
      subtitle: `${basisLine(book)} · ${PERIOD_LABEL(spec.period)}${spec.cats ? ` · ${spec.cats.join(", ")}` : ""}${q ? ` · filter "${spec.filter}"` : ""}`,
      cols,
      rows,
      total: cols.some((c) => c.sum),
    },
    errors,
  };
}

// ---------- exports ----------

/** The book's cases as the engine's export cases (reserves the standard reports). */
export function exportCases(book: Book, runs: Map<string, CaseRun>): ExportCase[] {
  // Behind-pipe zones export with their settled start and recompletion cost.
  const settled = new Map(zoneReady(book).book.cases.map((c) => [c.id, c]));
  return ran(book, runs, reportedCategories(book), true).flatMap(({ c, e }, i) => {
    try {
      return [
        {
          propnum: c.api || `AIS${String(i + 1).padStart(5, "0")}`,
          name: c.name,
          lease: c.lease,
          api: c.api,
          state: c.state ?? "",
          county: c.county ?? "",
          basin: c.basin ?? "",
          category: c.category,
          interest: c.interest ?? "wi",
          input: inputFor(settled.get(c.id) ?? c, book.settings, runs.get(c.id)?.forecast ?? undefined),
          econ: e,
        },
      ];
    } catch {
      return [];
    }
  });
}

export function ariesFiles(book: Book, runs: Map<string, CaseRun>) {
  return ariesExport(exportCases(book, runs), `${book.settings.asOf}-01`, book.settings.secPrices ? "SEC" : "AISOPACH");
}
export const caseTableFiles = (book: Book, runs: Map<string, CaseRun>) => caseTableExport(exportCases(book, runs));
export const engineCsv = (book: Book, runs: Map<string, CaseRun>) => reportCsv(exportCases(book, runs));

/** A full copy of the book, to keep or to move to another browser. */
export const BACKUP_KIND = "aisopach-forecast/book";
export function backupJson(book: Book): string {
  return JSON.stringify({ kind: BACKUP_KIND, version: 1, saved: new Date().toISOString(), book }, null, 1);
}
/** A backup read back; refuses anything that is not one. */
export function readBackup(text: string): Book {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("That file is not a book backup (it is not JSON).");
  }
  const o = v as { kind?: string; book?: Book };
  const b = o?.kind === BACKUP_KIND ? o.book : (v as Book);
  if (!b || !Array.isArray(b.cases) || !b.settings) throw new Error("That file is not a book backup.");
  return b;
}

/** classOf is re-exported for screens that label rows by class. */
export { classOf };
