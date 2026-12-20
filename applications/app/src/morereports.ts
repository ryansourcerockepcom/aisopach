// PHDWin's other reports, as tables the Reports screen shows, prints and exports like the rest: waterfall, pie
// (shares), capital planning, history and projection variance, cumulative histogram, input, ownership and
// reversions, loan, cost depletion, models audit, memos, scenarios, reserve migration and scenario membership.
// Report batches run any set of them (and the ready-made ones) together into one workbook.
// Pure: book and runs in, ReportTable out.

import { addMonths, type SeveranceChoice, severanceFor, RESOURCE_CATEGORIES, RESOURCE_CATEGORY_LABEL, type ResourceCategory } from "./engine/engine.ts";
import { lookback } from "./banks.ts";
import { idCodesOf, reportNotes } from "./casedata.ts";
import { attrOf, type GroupField } from "./operators.ts";
import { inScenario, scenariosOf } from "./scenarios.ts";
import { SECTIONS, SECTION_LABEL, useLabel, versionFor } from "./qualifiers.ts";
import type { ReportTable, Row } from "./reports.ts";
import { UNIT_LABEL } from "./units.ts";
import { type Book, type CaseRun, marketFor, outOfTotals, stateTaxTable, type WellCase } from "./workbench.ts";

export type MoreId =
  | "waterfall"
  | "shares"
  | "capital"
  | "variance"
  | "histogram"
  | "input"
  | "ownership"
  | "loan"
  | "depletion"
  | "models"
  | "memos"
  | "scenarios"
  | "migration"
  | "membership"
  | "statics";

export interface MoreOpts {
  /** Shares: what to split by. */
  by?: GroupField | "category";
  /** Capital: by year or by month. */
  capitalBy?: "year" | "month";
  /** Histogram: how many bins. */
  bins?: number;
  /** Loan. */
  loan?: { principal: number; ratePct: number; share: number; startMonth?: string };
  /** Cost depletion: the cost basis to deplete; missing = each well's tangible capital. */
  basis?: number | null;
  /** Variance and migration: the booking compared against (by id); missing = the latest. */
  bookingId?: string | null;
  /** Scenarios: runs per scenario name. */
  scenarioRuns?: { name: string; runs: Map<string, CaseRun> }[];
}

export const MORE_REPORTS: { id: MoreId; label: string; what: string }[] = [
  { id: "waterfall", label: "Waterfall", what: "PV10 built up category by category and well by well, with the running total" },
  { id: "shares", label: "Pie (shares)", what: "Each category's, field's or operator's share of net reserves and PV10" },
  { id: "capital", label: "Capital planning", what: "Capital by year or month, by category, net to the working interest" },
  { id: "variance", label: "History and projection variance", what: "What a booking projected against what the wells made since" },
  { id: "histogram", label: "Cumulative histogram", what: "How many wells fall in each EUR range, and the running share" },
  { id: "input", label: "Input", what: "Every well's inputs on one line: interest, start, forecast, costs, limit" },
  { id: "ownership", label: "Ownership and reversions", what: "Interests before and after each reversion, its trigger and when it happens" },
  { id: "loan", label: "Loan", what: "A loan paid down from a share of the cash flow: balance, interest, payments, cover" },
  { id: "depletion", label: "Cost depletion", what: "Units-of-production depletion of the cost basis, year by year" },
  { id: "models", label: "Models audit", what: "Which forecast method, type curve, versions and overrides each well runs on" },
  { id: "memos", label: "Memo", what: "Memos marked for reports, well by well" },
  { id: "scenarios", label: "Scenario", what: "Net reserves and PV10 of every well under each scenario side by side" },
  { id: "migration", label: "Reserve migration", what: "Wells that changed category since a booking, and the reserves that moved" },
  { id: "membership", label: "Scenario membership", what: "Which version of each section every well runs on" },
  { id: "statics", label: "Static variables", what: "The tax rates each well runs on: where they come from, severance by product, dollar rates, local and ad valorem" },
];

const live = (book: Book, runs: Map<string, CaseRun>) => {
  const out = outOfTotals(book, runs);
  return book.cases.filter((c) => runs.get(c.id)?.econ && !c.report?.skip && !out.has(c.id));
};
const catIdx = (k: string) => (RESOURCE_CATEGORIES as readonly string[]).indexOf(k);
const byCat = (a: WellCase, b: WellCase) => catIdx(a.category) - catIdx(b.category) || a.name.localeCompare(b.name);
const yearOf = (m: string) => m.slice(0, 4);

export function buildMore(id: MoreId, book: Book, runs: Map<string, CaseRun>, o: MoreOpts = {}): ReportTable {
  switch (id) {
    case "waterfall":
      return waterfall(book, runs);
    case "shares":
      return shares(book, runs, o.by ?? "category");
    case "capital":
      return capitalPlan(book, runs, o.capitalBy ?? "year");
    case "variance":
      return variance(book, o.bookingId);
    case "histogram":
      return histogram(book, runs, o.bins ?? 10);
    case "input":
      return inputReport(book);
    case "ownership":
      return ownership(book, runs);
    case "loan":
      return loan(book, runs, o.loan ?? { principal: 1_000_000, ratePct: 8, share: 0.7 });
    case "depletion":
      return depletion(book, runs, o.basis ?? null);
    case "models":
      return models(book, runs);
    case "memos":
      return memos(book);
    case "scenarios":
      return scenarios(book, o.scenarioRuns ?? [{ name: "As run", runs }]);
    case "migration":
      return migration(book, runs, o.bookingId);
    case "membership":
      return membership(book);
    case "statics":
      return staticVariables(book);
  }
}

export function waterfall(book: Book, runs: Map<string, CaseRun>): ReportTable {
  const rows: Row[] = [];
  let run = 0;
  const ws = live(book, runs).sort(byCat);
  for (const cat of RESOURCE_CATEGORIES) {
    const inCat = ws.filter((c) => c.category === cat);
    if (!inCat.length) continue;
    const ranked = inCat.map((c) => ({ c, pv: runs.get(c.id)!.econ!.pv["10"] ?? 0 })).sort((a, b) => b.pv - a.pv);
    for (const { c, pv } of ranked) {
      run += pv;
      rows.push({ _id: c.id, step: c.name, category: cat, pv10: pv, running: run, boe: runs.get(c.id)!.econ!.net.boe });
    }
    rows.push({ _sub: "sub", step: `${cat}: ${RESOURCE_CATEGORY_LABEL[cat as ResourceCategory] ?? cat}`, category: cat, pv10: ranked.reduce((a, x) => a + x.pv, 0), running: run, boe: inCat.reduce((a, c) => a + runs.get(c.id)!.econ!.net.boe, 0) });
  }
  return {
    title: "Waterfall",
    subtitle: "PV10 added well by well inside each category, most valuable first",
    cols: [
      { key: "step", label: "Step", kind: "text" },
      { key: "category", label: "Cat.", kind: "text" },
      { key: "boe", label: "Net", kind: "boe" },
      { key: "pv10", label: "PV10 added", kind: "money" },
      { key: "running", label: "Running total", kind: "money" },
    ],
    rows,
  };
}

const groupLabel = (c: WellCase, by: GroupField | "category") => (by === "category" ? c.category : attrOf(c, by) || "(none)");

export function shares(book: Book, runs: Map<string, CaseRun>, by: GroupField | "category"): ReportTable {
  const m = new Map<string, { n: number; boe: number; pv: number }>();
  for (const c of live(book, runs)) {
    const e = runs.get(c.id)!.econ!;
    const k = groupLabel(c, by);
    const a = m.get(k) ?? { n: 0, boe: 0, pv: 0 };
    m.set(k, { n: a.n + 1, boe: a.boe + e.net.boe, pv: a.pv + (e.pv["10"] ?? 0) });
  }
  const tb = [...m.values()].reduce((a, x) => a + x.boe, 0);
  const tp = [...m.values()].reduce((a, x) => a + Math.max(0, x.pv), 0);
  const rows = [...m.entries()]
    .sort((a, b) => b[1].pv - a[1].pv)
    .map(([k, v]) => ({ slice: k, wells: v.n, boe: v.boe, boeShare: tb > 0 ? v.boe / tb : 0, pv10: v.pv, pvShare: tp > 0 ? Math.max(0, v.pv) / tp : 0 }));
  return {
    title: "Pie (shares)",
    subtitle: `Net reserves and PV10 by ${by === "category" ? "category" : by}`,
    cols: [
      { key: "slice", label: by === "category" ? "Category" : by[0]!.toUpperCase() + by.slice(1), kind: "text" },
      { key: "wells", label: "Wells", kind: "int", sum: true },
      { key: "boe", label: "Net", kind: "boe", sum: true },
      { key: "boeShare", label: "Share of net", kind: "pct" },
      { key: "pv10", label: "PV10", kind: "money", sum: true },
      { key: "pvShare", label: "Share of PV10", kind: "pct" },
    ],
    rows,
    total: true,
  };
}

export function capitalPlan(book: Book, runs: Map<string, CaseRun>, by: "year" | "month"): ReportTable {
  const cats = new Set<string>();
  const m = new Map<string, Record<string, number>>();
  for (const c of live(book, runs)) {
    for (const r of runs.get(c.id)!.econ!.rows) {
      if (!r.capex) continue;
      const k = by === "year" ? yearOf(r.month) : r.month;
      const row = m.get(k) ?? {};
      row[c.category] = (row[c.category] ?? 0) + r.capex * r.wi;
      cats.add(c.category);
      m.set(k, row);
    }
  }
  const order = [...cats].sort((a, b) => catIdx(a) - catIdx(b));
  const rows: Row[] = [...m.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => ({ period: k, ...Object.fromEntries(order.map((c) => [c, v[c] ?? 0])), total: order.reduce((a, c) => a + (v[c] ?? 0), 0) }));
  return {
    title: "Capital planning",
    subtitle: `Capital net to the working interest, by ${by}, escalated as run`,
    cols: [{ key: "period", label: by === "year" ? "Year" : "Month", kind: "text" }, ...order.map((c) => ({ key: c, label: c, kind: "money" as const, sum: true })), { key: "total", label: "Total", kind: "money", sum: true }],
    rows,
    total: true,
  };
}

const pickBooking = (book: Book, id?: string | null) => {
  const bs = book.bookings ?? [];
  return (id ? bs.find((b) => b.id === id) : null) ?? [...bs].sort((a, b) => a.asOf.localeCompare(b.asOf)).at(-1) ?? null;
};

export function variance(book: Book, bookingId?: string | null): ReportTable {
  const b = pickBooking(book, bookingId);
  const cols = [
    { key: "well", label: "Well", kind: "text" as const },
    { key: "category", label: "Cat.", kind: "text" as const },
    { key: "months", label: "Months", kind: "int" as const },
    { key: "fOil", label: "Projected oil", kind: "oil" as const, sum: true },
    { key: "aOil", label: "Actual oil", kind: "oil" as const, sum: true },
    { key: "fGas", label: "Projected gas", kind: "gas" as const, sum: true },
    { key: "aGas", label: "Actual gas", kind: "gas" as const, sum: true },
    { key: "var", label: "Actual vs projected", kind: "pct" as const },
  ];
  if (!b) return { title: "History and projection variance", subtitle: "Save a booking (Banks and bookings) to compare against later production.", cols, rows: [] };
  const lb = lookback(book, b);
  return {
    title: "History and projection variance",
    subtitle: `${b.name} (as of ${b.asOf}) against production through ${book.settings.asOf}`,
    cols,
    rows: lb.wells.map((w) => ({ _id: w.id, well: w.name, category: w.category, months: w.months, fOil: w.forecastOil, aOil: w.actualOil, fGas: w.forecastGas, aGas: w.actualGas, var: w.ratio == null ? null : w.ratio - 1 })),
    total: true,
    notes: [`Overall ${lb.ratio == null ? "n/a" : `${((lb.ratio - 1) * 100).toFixed(1)}%`} (BOE). ${lb.missing ? `${lb.missing} projected months have no production loaded yet.` : ""}`.trim()],
  };
}

export function histogram(book: Book, runs: Map<string, CaseRun>, bins: number): ReportTable {
  const eurs = live(book, runs).map((c) => {
    const e = runs.get(c.id)!.econ!;
    const h = c.history.reduce((a, m) => a + m.oil + m.gas / 6, 0);
    return h + e.gross.boe;
  });
  const cols = [
    { key: "range", label: "EUR range (gross BOE)", kind: "text" as const },
    { key: "wells", label: "Wells", kind: "int" as const, sum: true },
    { key: "share", label: "Share", kind: "pct" as const },
    { key: "cum", label: "Running share", kind: "pct" as const },
  ];
  if (!eurs.length) return { title: "Cumulative histogram", cols, rows: [] };
  const lo = Math.max(1, Math.min(...eurs));
  const hi = Math.max(...eurs) * 1.0001;
  // Log-spaced bins: EURs spread over decades.
  const edges = Array.from({ length: bins + 1 }, (_, i) => lo * (hi / lo) ** (i / bins));
  let cum = 0;
  const rows = edges.slice(0, -1).map((a, i) => {
    const b = edges[i + 1]!;
    const n = eurs.filter((v) => v >= a && (i === bins - 1 ? v <= b : v < b)).length;
    cum += n;
    const f = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0));
    return { range: `${f(a)} to ${f(b)}`, wells: n, share: n / eurs.length, cum: cum / eurs.length };
  });
  return { title: "Cumulative histogram", subtitle: `${eurs.length} wells, EUR = history plus remaining, log-spaced ranges`, cols, rows, total: true };
}

const methodOf = (c: WellCase, run?: CaseRun): string => {
  if (c.unit) return `Group: ${UNIT_LABEL[c.unit.type]}`;
  if (c.typeCurveName) return `Type curve ${c.typeCurveName}${c.typeCurveFactor && c.typeCurveFactor !== 1 ? ` × ${c.typeCurveFactor}` : ""}`;
  if (c.typeCurve) return "Type curve";
  const seg = c.forecast?.segments;
  if (seg && (seg.oil || seg.gas)) return "Segments";
  if (c.oilOverride || c.gasOverride) return "Set by hand";
  if (c.forecast?.ratios && Object.values(c.forecast.ratios).some(Boolean)) return "Fit with ratios";
  return run?.forecast?.mode === "manual" ? "Set by hand" : "Auto-fit to history";
};

export function inputReport(book: Book): ReportTable {
  const rows = [...book.cases].sort(byCat).map((c) => ({
    _id: c.id,
    well: c.name,
    category: c.category,
    interest: c.interest ?? "wi",
    wi: c.wi,
    nri: c.nri,
    start: c.startMonth ?? c.history.at(-1)?.month ?? "",
    method: methodOf(c),
    loe: c.loeFixed,
    loeBoe: c.loeVarBoe,
    capex: c.capex.reduce((a, x) => a + x.usd * (x.mult ?? 1), 0),
    limit: c.econ?.econLimit?.mode ?? book.settings.econLimit?.mode ?? "cashflow",
  }));
  return {
    title: "Input",
    subtitle: "The inputs each well runs on (base inputs; versions show in Scenario membership)",
    cols: [
      { key: "well", label: "Well", kind: "text" },
      { key: "category", label: "Cat.", kind: "text" },
      { key: "interest", label: "Owned", kind: "text" },
      { key: "wi", label: "WI", kind: "num" },
      { key: "nri", label: "NRI", kind: "num" },
      { key: "start", label: "Start / last history", kind: "text" },
      { key: "method", label: "Forecast", kind: "text" },
      { key: "loe", label: "LOE $/month", kind: "money" },
      { key: "loeBoe", label: "LOE $/BOE", kind: "num" },
      { key: "capex", label: "Capital (gross)", kind: "money", sum: true },
      { key: "limit", label: "Economic limit", kind: "text" },
    ],
    rows,
  };
}

const TRIGGER: Record<string, string> = { payout: "Payout", month: "Date", irr: "Return", volume: "Volume" };

export function ownership(book: Book, runs: Map<string, CaseRun>): ReportTable {
  const rows = [...book.cases].sort(byCat).map((c) => {
    const r = c.reversion;
    const e = runs.get(c.id)?.econ;
    return {
      _id: c.id,
      well: c.name,
      owned: c.interest ?? "wi",
      wi: c.wi,
      nri: c.nri,
      nriGas: c.nriGas ?? c.nri,
      trigger: r ? `${TRIGGER[r.trigger] ?? r.trigger}${r.trigger === "payout" && r.payoutMultiple && r.payoutMultiple !== 1 ? ` × ${r.payoutMultiple}` : r.trigger === "month" && r.month ? ` ${r.month}` : r.trigger === "irr" && r.irrHurdle ? ` ${(r.irrHurdle * 100).toFixed(0)}%` : ""}` : "",
      wiAfter: r ? r.wi : null,
      nriAfter: r ? r.nri : null,
      when: r ? (e?.reversionMonth ?? "not reached") : "",
    };
  });
  return {
    title: "Ownership and reversions",
    cols: [
      { key: "well", label: "Well", kind: "text" },
      { key: "owned", label: "Owned", kind: "text" },
      { key: "wi", label: "WI", kind: "num" },
      { key: "nri", label: "NRI oil", kind: "num" },
      { key: "nriGas", label: "NRI gas", kind: "num" },
      { key: "trigger", label: "Reverts on", kind: "text" },
      { key: "wiAfter", label: "WI after", kind: "num" },
      { key: "nriAfter", label: "NRI after", kind: "num" },
      { key: "when", label: "Reverts in", kind: "text" },
    ],
    rows,
  };
}

/** Monthly net cash flow of the whole book from the month after the effective date. */
export function bookCash(book: Book, runs: Map<string, CaseRun>): { month: string; cf: number }[] {
  const start = addMonths(book.settings.asOf, 1);
  const m = new Map<string, number>();
  for (const c of live(book, runs)) for (const r of runs.get(c.id)!.econ!.rows) if (r.month >= start) m.set(r.month, (m.get(r.month) ?? 0) + r.netCf);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, cf]) => ({ month, cf }));
}

/** A loan drawn at the start and paid from `share` of each month's positive cash flow; interest monthly. */
export function loanSchedule(cash: { month: string; cf: number }[], principal: number, ratePct: number, share: number) {
  let bal = principal;
  const i = ratePct / 100 / 12;
  const years = new Map<string, { open: number; interest: number; paid: number; cf: number; close: number }>();
  let paidOff: string | null = null;
  for (const { month, cf } of cash) {
    const y = yearOf(month);
    const row = years.get(y) ?? { open: bal, interest: 0, paid: 0, cf: 0, close: bal };
    const int = bal * i;
    const owed = bal + int;
    const pay = Math.min(owed, Math.max(0, cf) * share);
    bal = owed - pay;
    if (bal < 0.005 && !paidOff && principal > 0) paidOff = month;
    row.interest += int;
    row.paid += pay;
    row.cf += cf;
    row.close = bal;
    years.set(y, row);
  }
  return { years, paidOff, left: bal };
}

export function loan(book: Book, runs: Map<string, CaseRun>, l: { principal: number; ratePct: number; share: number }): ReportTable {
  const s = loanSchedule(bookCash(book, runs), l.principal, l.ratePct, l.share);
  return {
    title: "Loan",
    subtitle: `${l.principal.toLocaleString()} at ${l.ratePct}% a year, paid from ${(l.share * 100).toFixed(0)}% of net cash flow`,
    cols: [
      { key: "year", label: "Year", kind: "text" },
      { key: "open", label: "Opening balance", kind: "money" },
      { key: "interest", label: "Interest", kind: "money", sum: true },
      { key: "paid", label: "Paid", kind: "money", sum: true },
      { key: "close", label: "Closing balance", kind: "money" },
      { key: "cf", label: "Net cash flow", kind: "money", sum: true },
      { key: "cover", label: "Cash flow cover", kind: "num" },
    ],
    rows: [...s.years.entries()].filter(([, r]) => r.open > 0.005).map(([year, r]) => ({ year, ...r, cover: r.interest + (r.open - r.close) > 0 ? r.cf / (r.paid || 1) : null })),
    total: true,
    notes: [s.paidOff ? `Paid off in ${s.paidOff}.` : `Not paid off: ${Math.round(s.left).toLocaleString()} left when the cash flow ends.`],
  };
}

export function depletion(book: Book, runs: Map<string, CaseRun>, basis: number | null): ReportTable {
  const start = addMonths(book.settings.asOf, 1);
  const years = new Map<string, { boe: number; dep: number }>();
  let total = 0;
  for (const c of live(book, runs)) {
    const rows = runs.get(c.id)!.econ!.rows.filter((r) => r.month >= start);
    const tangible = c.capex.reduce((a, x) => a + x.usd * (x.mult ?? 1) * (1 - (x.intangiblePct ?? 0)), 0) * (c.wi || 0);
    const b = basis == null ? tangible : 0;
    const per = new Map<string, number>();
    for (const r of rows) per.set(yearOf(r.month), (per.get(yearOf(r.month)) ?? 0) + r.netOil + r.netGas / 6 + r.netNgl);
    let left = [...per.values()].reduce((a, v) => a + v, 0);
    let rem = b;
    for (const [y, v] of per) {
      const d = left > 0 ? (rem * v) / left : 0;
      rem -= d;
      left -= v;
      const a = years.get(y) ?? { boe: 0, dep: 0 };
      years.set(y, { boe: a.boe + v, dep: a.dep + d });
    }
    total += b;
  }
  if (basis != null) {
    // One basis over the whole book: units of production on the book's net BOE.
    let left = [...years.values()].reduce((a, v) => a + v.boe, 0);
    let rem = basis;
    for (const [y, v] of [...years.entries()].sort()) {
      const d = left > 0 ? (rem * v.boe) / left : 0;
      rem -= d;
      left -= v.boe;
      years.set(y, { ...v, dep: d });
    }
    total = basis;
  }
  let acc = 0;
  const rows = [...years.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([year, v]) => {
      const open = total - acc;
      acc += v.dep;
      return { year, open, boe: v.boe, rate: v.boe > 0 ? v.dep / v.boe : null, dep: v.dep, close: total - acc };
    });
  return {
    title: "Cost depletion",
    subtitle: basis == null ? "Each well's tangible capital (net to WI), units of production on net BOE" : `Basis ${basis.toLocaleString()}, units of production on the book's net BOE`,
    cols: [
      { key: "year", label: "Year", kind: "text" },
      { key: "open", label: "Basis at start", kind: "money" },
      { key: "boe", label: "Net produced", kind: "boe", sum: true },
      { key: "rate", label: "$ per BOE", kind: "num" },
      { key: "dep", label: "Depletion", kind: "money", sum: true },
      { key: "close", label: "Basis left", kind: "money" },
    ],
    rows,
    total: true,
  };
}

export function models(book: Book, runs: Map<string, CaseRun>): ReportTable {
  const q = book.settings.qualifiers;
  const rows = [...book.cases].sort(byCat).map((c) => {
    const vs = SECTIONS.map((s) => [s, versionFor(c, s, q)] as const).filter(([, v]) => v);
    const run = runs.get(c.id);
    return {
      _id: c.id,
      well: c.name,
      category: c.category,
      method: methodOf(c, run),
      oil: c.forecast?.oil ?? "fit",
      gas: c.forecast?.gas ?? "fit",
      form: c.forecast?.form ?? "",
      fitFrom: c.forecast?.fitFrom ?? "",
      versions: vs.map(([s, v]) => `${SECTION_LABEL[s]}: ${v}`).join("; "),
      notes: [...(run?.forecast?.notes ?? []), run?.error ?? ""].filter(Boolean).join(" "),
    };
  });
  return {
    title: "Models audit",
    subtitle: "How each well's forecast is made, and the versions it runs on",
    cols: [
      { key: "well", label: "Well", kind: "text" },
      { key: "category", label: "Cat.", kind: "text" },
      { key: "method", label: "Method", kind: "text" },
      { key: "oil", label: "Oil", kind: "text" },
      { key: "gas", label: "Gas", kind: "text" },
      { key: "form", label: "Shape", kind: "text" },
      { key: "fitFrom", label: "Fit from", kind: "text" },
      { key: "versions", label: "Versions", kind: "text" },
      { key: "notes", label: "Notes", kind: "text" },
    ],
    rows,
  };
}

export function memos(book: Book): ReportTable {
  const rows: Row[] = [];
  for (const c of [...book.cases].sort(byCat)) for (const m of reportNotes(c)) rows.push({ _id: c.id, well: c.name, memo: m });
  return {
    title: "Memo",
    subtitle: "Memos marked to print on reports",
    cols: [
      { key: "well", label: "Well", kind: "text" },
      { key: "memo", label: "Memo", kind: "text" },
    ],
    rows,
  };
}

export function scenarios(book: Book, sets: { name: string; runs: Map<string, CaseRun> }[]): ReportTable {
  const cols: ReportTable["cols"] = [{ key: "well", label: "Well", kind: "text" }];
  sets.forEach((s, i) => {
    cols.push({ key: `b${i}`, label: `${s.name}: net`, kind: "boe", sum: true });
    cols.push({ key: `p${i}`, label: `${s.name}: PV10`, kind: "money", sum: true });
  });
  const rows = [...book.cases]
    .filter((c) => !c.report?.skip && sets.some((s) => s.runs.get(c.id)?.econ))
    .sort(byCat)
    .map((c) => {
      const r: Row = { _id: c.id, well: c.name };
      sets.forEach((s, i) => {
        const e = s.runs.get(c.id)?.econ;
        r[`b${i}`] = e?.net.boe ?? null;
        r[`p${i}`] = e?.pv["10"] ?? null;
      });
      return r;
    });
  return { title: "Scenario", subtitle: sets.map((s) => s.name).join(" · "), cols, rows, total: true };
}

export function migration(book: Book, runs: Map<string, CaseRun>, bookingId?: string | null): ReportTable {
  const b = pickBooking(book, bookingId);
  const cols = [
    { key: "well", label: "Well", kind: "text" as const },
    { key: "was", label: "Was", kind: "text" as const },
    { key: "now", label: "Now", kind: "text" as const },
    { key: "boeWas", label: "Net then", kind: "boe" as const, sum: true },
    { key: "boeNow", label: "Net now", kind: "boe" as const, sum: true },
    { key: "why", label: "Change", kind: "text" as const },
  ];
  if (!b) return { title: "Reserve migration", subtitle: "Save a booking (Banks and bookings) to see later moves between categories.", cols, rows: [] };
  const then = new Map(b.lines.map((l) => [l.id, l]));
  const rows: Row[] = [];
  for (const c of book.cases) {
    const e = runs.get(c.id)?.econ;
    const t = then.get(c.id);
    const nowBoe = e ? e.net.boe : 0;
    const thenBoe = t ? t.netOil + t.netGas / 6 : 0;
    if (t && t.category === c.category) continue;
    rows.push({ _id: c.id, well: c.name, was: t?.category ?? "(new)", now: c.category, boeWas: thenBoe, boeNow: nowBoe, why: !t ? "Added since the booking" : catIdx(c.category) < catIdx(t.category) ? "Moved up" : "Moved down" });
  }
  for (const l of b.lines) if (!book.cases.some((c) => c.id === l.id)) rows.push({ well: l.name, was: l.category, now: "(gone)", boeWas: l.netOil + l.netGas / 6, boeNow: 0, why: "Removed since the booking" });
  return {
    title: "Reserve migration",
    subtitle: `${b.name} (as of ${b.asOf}) to ${book.settings.asOf}`,
    cols,
    rows,
    total: true,
    notes: [`${rows.length} wells moved. The full rollforward (production, revisions, additions) is on Banks and bookings.`],
  };
}

export function membership(book: Book): ReportTable {
  const q = book.settings.qualifiers;
  const cols: ReportTable["cols"] = [{ key: "well", label: "Well", kind: "text" }, ...SECTIONS.map((s) => ({ key: s, label: SECTION_LABEL[s], kind: "text" as const })), { key: "codes", label: "ID codes", kind: "text" }];
  const codes = idCodesOf(book.settings);
  const rows = [...book.cases].sort(byCat).map((c) => {
    const r: Row = { _id: c.id, well: c.name };
    for (const s of SECTIONS) r[s] = versionFor(c, s, q) || "base";
    r.codes = codes
      .map((k) => (c.idCodes?.[k] ? `${k}: ${c.idCodes[k]}` : ""))
      .filter(Boolean)
      .join("; ");
    return r;
  });
  const scs = scenariosOf(book);
  if (scs.length > 1) {
    for (const sc of scs) cols.push({ key: `sc_${sc.id}`, label: sc.name, kind: "text" });
    for (const r of rows) {
      const c = book.cases.find((x) => x.id === r._id);
      for (const sc of scs) r[`sc_${sc.id}`] = c && inScenario(book, sc, c) ? "Yes" : "";
    }
  }
  return { title: "Scenario membership", subtitle: `Versions in use: ${useLabel(q)}`, cols, rows };
}

// ---------- report batches ----------

/** A saved set of reports run together (PHDWin's report batch): ready-made ids and these ids, in order. */
export interface ReportBatch {
  id: string;
  name: string;
  items: string[];
}

// ---------- static variables ----------

/** PHDWin's Static Variables report: the tax rates each case runs on, and where they come from. */
export function staticVariables(book: Book): ReportTable {
  const st = book.settings;
  const table = stateTaxTable(st);
  const cols: ReportTable["cols"] = [
    { key: "well", label: "Well", kind: "text" },
    { key: "state", label: "State", kind: "text" },
    { key: "source", label: "Tax rates from", kind: "text" },
    { key: "oil", label: "Oil severance", kind: "pct" },
    { key: "gas", label: "Gas severance", kind: "pct" },
    { key: "ngl", label: "NGL severance", kind: "pct" },
    { key: "perBbl", label: "$ a bbl", kind: "num" },
    { key: "perMcf", label: "$ an mcf", kind: "num" },
    { key: "local", label: "Local", kind: "pct" },
    { key: "adval", label: "Ad valorem", kind: "pct" },
  ];
  const rows = [...book.cases].sort(byCat).map((c) => {
    const mk = marketFor(c, st);
    const e = c.econ ?? {};
    const model = e.taxModelId ? (st.taxModels ?? []).find((m) => m.id === e.taxModelId) : null;
    const choice: SeveranceChoice = model
      ? { source: "model", model }
      : e.severance?.state
        ? { source: "state", state: e.severance.state, incentive: e.severance.incentive ?? null, incentiveUntil: e.severance.until ?? null }
        : { source: "market" };
    const r = severanceFor(choice, { ...mk, ...(e.market ?? {}) }, st.asOf, table);
    const x = r.extra ?? null;
    const row: Row = {
      _id: c.id,
      well: c.name,
      state: c.state ?? "",
      source: model ? `Model: ${model.name}` : r.basis === "market" ? "Project or area rates" : r.basis,
      oil: r.oil,
      gas: r.gas,
      ngl: r.ngl,
      perBbl: x?.oilPerBbl ?? null,
      perMcf: x?.gasPerMcf ?? null,
      local: x?.local ?? null,
      adval: (e.market?.ad_val_pct ?? mk.ad_val_pct) || null,
    };
    if (x?.scales?.length) row.source += " (with sliding scales)";
    return row;
  });
  return { title: "Static variables", subtitle: "Tax rates by well", cols, rows };
}
