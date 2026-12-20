// Group cases, as PHDWin has them. A group case is a case (a WellCase with `unit`) that gathers other cases:
//  - GEL unit: one economic limit for the members (they stop together); Allocation GEL also shares group costs.
//  - Projection unit: sums the members' history; you forecast and run economics on the group.
//  - Aggregate unit: sums history and forecasts, each member to the end of its forecast.
//  - Non-GEL unit: sums history and forecasts, each member stopping at its own economic limit (gas plants, SWDs).
//  - Waterflood projection unit: total fluid per well, well count and water-oil ratio; oil = fluid / (WOR + 1).
//  - Simple sum plot: member volumes added for graphing; no economics.
//  - Income tax group: income tax run on the members' combined cash flow.
// A group compiles its members' volumes into its own history (and forecast); after a member changes it shows as
// Unresolved until compiled again.
import {
  addMonths,
  type ArpsParams,
  type CaseEcon,
  DEFAULT_INCOME_TAX,
  daysInMonth,
  type IncomeTaxParams,
  incomeTaxRows,
  monthIndex,
  type ProdMonth,
  rateAt,
  runGroup,
  type Trend,
  trendAt,
} from "./engine/engine.ts";
import { resolveWell } from "./qualifiers.ts";
import { type Book, type CaseRun, inputFor, marketFor, runOne, type WellCase } from "./workbench.ts";

export type UnitType = "gel" | "allocGel" | "projection" | "aggregate" | "nonGel" | "waterflood" | "sumPlot" | "incomeTax";
export const UNIT_LABEL: Record<UnitType, string> = {
  gel: "GEL unit (one economic limit)",
  allocGel: "Allocation GEL unit (shared costs)",
  projection: "Projection unit (sum history, forecast the group)",
  aggregate: "Aggregate unit (sum history and forecasts)",
  nonGel: "Non-GEL unit (sum to each member's limit)",
  waterflood: "Waterflood projection unit",
  sumPlot: "Simple sum plot (graph only)",
  incomeTax: "Income tax group",
};
export const UNIT_SHORT: Record<UnitType, string> = {
  gel: "GEL unit",
  allocGel: "Allocation GEL",
  projection: "Projection unit",
  aggregate: "Aggregate unit",
  nonGel: "Non-GEL unit",
  waterflood: "Waterflood unit",
  sumPlot: "Sum plot",
  incomeTax: "Income tax group",
};

export interface WaterfloodSpec {
  /** Total fluid (oil plus water) per producing well, bbl/d, declining from the first forecast month. */
  fluidPerWell: ArpsParams;
  /** Producing wells from a month on (the last one holds). */
  wells: { month: string; count: number }[];
  /** Water-oil ratio over time, bbl/bbl. */
  wor: Trend;
  /** Gas-oil ratio, scf/bbl (gas = oil × GOR). */
  gorScf?: number | null;
}

export interface UnitSpec {
  type: UnitType;
  members: string[];
  /** When and on what the group was last compiled (sig of the members' inputs). */
  compiled?: { at: string; sig: string } | null;
  /** Projection, aggregate, non-GEL and waterflood units: report the group instead of its members (default yes). */
  replaceMembers?: boolean;
  /** GEL units. */
  sharedFixedPerMonth?: number;
  aroUsd?: number;
  consecutiveMonths?: number;
  allocation?: "boe" | "equal" | "nri";
  waterflood?: WaterfloodSpec | null;
  /** Income tax group. */
  tax?: Partial<IncomeTaxParams> | null;
}

export const isUnit = (c: WellCase) => !!c.unit;
/** Group cases that are not run as a case of their own (their members run). */
export const runsAsMembers = (t: UnitType) => t === "gel" || t === "allocGel" || t === "incomeTax";
/** Group cases whose volumes come from compiling (history, or history and forecast). */
export const compiles = (t: UnitType) => t !== "gel" && t !== "allocGel" && t !== "incomeTax";
export const replacesMembers = (u: UnitSpec) =>
  (u.type === "projection" || u.type === "aggregate" || u.type === "nonGel" || u.type === "waterflood") && u.replaceMembers !== false;

/** Members that still exist, in the order listed. */
export const membersOf = (book: Book, u: UnitSpec) => {
  const by = new Map(book.cases.map((c) => [c.id, c]));
  return u.members.flatMap((id) => (by.has(id) ? [by.get(id)!] : []));
};

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
/** What a group's compiled volumes depend on: its members' production and forecast inputs, and the effective date. */
export function unitSig(book: Book, u: UnitSpec): string {
  const ms = membersOf(book, u).map((c) => [c.id, c.history, c.forecast, c.oilOverride, c.gasOverride, c.typeCurve, c.typeCurveFactor, c.startMonth, c.econ, c.capex, c.loeFixed, c.loeVarBoe, c.wi, c.nri]);
  return hash(JSON.stringify([book.settings.asOf, u.type, u.waterflood ?? null, ms]));
}
export type UnitStatus = "compiled" | "unresolved" | "never";
export function unitStatus(book: Book, c: WellCase): UnitStatus {
  const u = c.unit;
  if (!u || !compiles(u.type)) return "compiled";
  if (!u.compiled) return "never";
  return u.compiled.sig === unitSig(book, u) ? "compiled" : "unresolved";
}

/** Members' monthly history added up (days on: the most any member had that month). */
export function sumHistory(members: WellCase[]): ProdMonth[] {
  const m = new Map<string, ProdMonth>();
  for (const c of members)
    for (const h of c.history) {
      const a = m.get(h.month) ?? { month: h.month, oil: 0, gas: 0, water: 0, ngl: 0, days: 0 };
      a.oil += h.oil;
      a.gas += h.gas;
      a.water = (a.water ?? 0) + (h.water ?? 0);
      a.ngl = (a.ngl ?? 0) + (h.ngl ?? 0);
      a.days = Math.max(a.days ?? 0, h.days ?? 0);
      m.set(h.month, a);
    }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Members' forecast volumes month by month from the first forecast month (wellhead gas), each to its own end. */
export function sumForecast(book: Book, members: WellCase[], toLimit: boolean, runs?: Map<string, CaseRun>): { oil: number[]; gas: number[]; water: number[] } {
  const start = addMonths(book.settings.asOf, 1);
  const out = { oil: [] as number[], gas: [] as number[], water: [] as number[] };
  const add = (arr: number[], i: number, v: number) => {
    while (arr.length <= i) arr.push(0);
    arr[i] = (arr[i] ?? 0) + v;
  };
  for (const c0 of members) {
    const c = resolveWell(c0, book.settings.qualifiers);
    let econ: CaseEcon | null | undefined = toLimit ? runs?.get(c.id)?.econ : null;
    if (!econ) {
      const free = toLimit ? c : { ...c, econ: { ...(c.econ ?? {}), econLimit: { mode: "none" as const } } };
      econ = runOne(free, book.settings).econ;
    }
    if (!econ) continue;
    const shrink = Math.min(0.99, Math.max(0, { ...marketFor(c, book.settings), ...(c.econ?.market ?? {}) }.shrink_pct ?? 0));
    for (const r of econ.rows) {
      const i = monthIndex(start, r.month);
      if (i < 0) continue;
      add(out.oil, i, r.oil);
      add(out.gas, i, r.gas / (1 - shrink));
      add(out.water, i, r.water);
    }
  }
  return out;
}

/** Monthly volumes as a table segment of daily rates from the first forecast month, then zero. */
function tableOf(vols: number[], start: string) {
  const rates = vols.map((v, i) => v / daysInMonth(addMonths(start, i)));
  return { segments: [{ kind: "table" as const, rates: [...rates, 0] }] };
}

/** The waterflood forecast: wells × fluid per well, split by the water-oil ratio. */
export function waterfloodVolumes(w: WaterfloodSpec, start: string, months = 600): { oil: number[]; gas: number[]; water: number[] } {
  const wells = [...w.wells].sort((a, b) => a.month.localeCompare(b.month));
  const out = { oil: [] as number[], gas: [] as number[], water: [] as number[] };
  for (let i = 0; i < months; i++) {
    const m = addMonths(start, i);
    const n = wells.filter((x) => x.month <= m).at(-1)?.count ?? wells[0]?.count ?? 0;
    const fluid = rateAt(w.fluidPerWell, i + 0.5) * daysInMonth(m) * n;
    const wor = Math.max(0, trendAt(w.wor, i) ?? 0);
    const oil = fluid / (wor + 1);
    out.oil.push(oil);
    out.water.push(oil * wor);
    out.gas.push((oil * (w.gorScf ?? 0)) / 1000);
    if (fluid <= 1e-6 && i > 12) break;
  }
  return out;
}

/** Compile a group: its history (and forecast) from its members. Returns the changes to make to the group case. */
export function compileUnit(book: Book, unit: WellCase, runs?: Map<string, CaseRun>): Partial<WellCase> {
  const u = unit.unit;
  if (!u) return {};
  const members = membersOf(book, u).filter((c) => !c.unit);
  const compiled = { at: new Date().toISOString(), sig: unitSig(book, u) };
  const start = addMonths(book.settings.asOf, 1);
  const history = u.type === "waterflood" || u.type === "projection" || u.type === "aggregate" || u.type === "nonGel" || u.type === "sumPlot" ? sumHistory(members) : unit.history;
  if (u.type === "projection") return { history, unit: { ...u, compiled } };
  const vols = u.type === "waterflood" && u.waterflood ? waterfloodVolumes(u.waterflood, start) : sumForecast(book, members, u.type === "nonGel" || u.type === "sumPlot", runs);
  return {
    history,
    forecast: {
      ...(unit.forecast ?? {}),
      oil: "segments",
      gas: "segments",
      water: "segments",
      segments: { oil: tableOf(vols.oil, start), gas: tableOf(vols.gas, start), water: tableOf(vols.water, start) },
    },
    unit: { ...u, compiled },
  };
}

/** A new group case holding these wells. */
export function newUnit(book: Book, type: UnitType, memberIds: string[], name: string): WellCase {
  const ms = memberIds.flatMap((id) => book.cases.filter((c) => c.id === id && !c.unit));
  const first = ms[0];
  return {
    id: `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name,
    api: "",
    lease: first?.lease ?? "",
    leaseId: null,
    field: first?.field,
    operator: first?.operator ?? "",
    county: first?.county,
    state: first?.state,
    basin: first?.basin,
    formation: first?.formation,
    category: first?.category ?? "PDP",
    wi: first?.wi ?? 1,
    nri: first?.nri ?? 0.75,
    history: [],
    capex: [],
    loeFixed: runsAsMembers(type) ? 0 : ms.reduce((a, c) => a + c.loeFixed, 0),
    loeVarBoe: first?.loeVarBoe ?? 0,
    meta: { ...(first?.meta ?? {}) } as WellCase["meta"],
    source: "Group case",
    unit: {
      type,
      members: ms.map((c) => c.id),
      ...(type === "gel" || type === "allocGel" ? { sharedFixedPerMonth: 0, aroUsd: 0, consecutiveMonths: book.settings.econLimit?.consecutiveMonths ?? 3, allocation: "boe" as const } : {}),
      ...(type === "waterflood"
        ? {
            waterflood: {
              fluidPerWell: { qi: 400, di: 0.15, b: 0, dmin: 0.05 },
              wells: [{ month: addMonths(book.settings.asOf, 1), count: Math.max(1, ms.length) }],
              wor: [{ value: 3, endValue: 12, months: 120 }, { value: 12 }],
              gorScf: 500,
            },
          }
        : {}),
    },
  };
}

/** Group economic limits: each GEL unit's members run together and stop at one limit (engine runGroup). */
export function gelRuns(book: Book, runs: Map<string, CaseRun>): { runs: Map<string, CaseRun>; results: Map<string, GelResult> } {
  const units = book.cases.filter((c) => c.unit && (c.unit.type === "gel" || c.unit.type === "allocGel"));
  const results = new Map<string, GelResult>();
  if (!units.length) return { runs, results };
  const out = new Map(runs);
  for (const uc of units) {
    const u = uc.unit!;
    const members = membersOf(book, u).filter((c) => !c.unit && out.get(c.id)?.econ && out.get(c.id)?.forecast);
    if (!members.length) continue;
    try {
      const inputs = members.map((c) => inputFor(resolveWell(c, book.settings.qualifiers), book.settings, out.get(c.id)!.forecast!));
      const g = runGroup(inputs, {
        id: uc.id,
        name: uc.name,
        sharedFixedPerMonth: u.type === "allocGel" ? (u.sharedFixedPerMonth ?? 0) : 0,
        allocation: u.allocation ?? "boe",
        consecutiveMonths: Math.max(1, u.consecutiveMonths ?? book.settings.econLimit?.consecutiveMonths ?? 3),
        aroUsd: u.type === "allocGel" ? (u.aroUsd ?? 0) : 0,
        costEscPct: book.settings.costEscPct,
        ...(book.settings.econLimit?.cut === "max" ? { cut: "max" as const } : {}),
      });
      members.forEach((c, i) => {
        const econ = g.members[i];
        if (econ) out.set(c.id, { ...out.get(c.id)!, econ });
      });
      results.set(uc.id, {
        limitMonth: g.limitMonth,
        sharedCostTotal: g.sharedCostTotal,
        pv10: g.members.reduce((a, m) => a + (m.pv["10"] ?? 0), 0),
        netCf: g.members.reduce((a, m) => a + m.netCf, 0),
        members: members.map((c, i) => ({ id: c.id, alone: runs.get(c.id)?.econ ?? null, together: g.members[i] ?? null })),
      });
    } catch (e) {
      results.set(uc.id, { error: e instanceof Error ? e.message : String(e), limitMonth: null, sharedCostTotal: 0, pv10: 0, netCf: 0, members: [] });
    }
  }
  return { runs: out, results };
}
export interface GelResult {
  limitMonth: string | null;
  sharedCostTotal: number;
  pv10: number;
  netCf: number;
  members: { id: string; alone: CaseEcon | null; together: CaseEcon | null }[];
  error?: string;
}

/** Income tax on the members' combined cash flow (a consolidated return), month by month. */
export function groupIncomeTax(book: Book, uc: WellCase, runs: Map<string, CaseRun>) {
  const u = uc.unit!;
  const p: IncomeTaxParams = { ...DEFAULT_INCOME_TAX, ...(u.tax ?? {}), enabled: true };
  const byMonth = new Map<string, { month: string; grossRev: number; taxes: number; loe: number; overhead: number; capex: number; aro: number; netOil: number; netGas: number; netCf: number }>();
  for (const c of membersOf(book, u)) {
    const e = runs.get(c.id)?.econ;
    if (!e) continue;
    for (const r of e.rows) {
      const a = byMonth.get(r.month) ?? { month: r.month, grossRev: 0, taxes: 0, loe: 0, overhead: 0, capex: 0, aro: 0, netOil: 0, netGas: 0, netCf: 0 };
      a.grossRev += r.grossRev;
      a.taxes += r.taxes;
      a.loe += r.loe + r.waterCost;
      a.overhead += r.overhead;
      a.capex += r.capex;
      a.aro += r.aro;
      a.netOil += r.netOil;
      a.netGas += r.netGas;
      a.netCf += r.netCf;
      byMonth.set(r.month, a);
    }
  }
  const rows = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  const remaining = rows.reduce((a, r) => a + r.netOil + r.netGas / 6, 0);
  const tax = incomeTaxRows(rows, p, { remainingBoeAtStart: remaining });
  const total = tax.reduce((a, t) => a + t.incomeTax, 0);
  const separate = membersOf(book, u).reduce((a, c) => {
    const e = runs.get(c.id)?.econ;
    if (!e) return a;
    const own = incomeTaxRows(e.rows, p, { remainingBoeAtStart: e.net.oil + e.net.gas / 6 });
    return a + own.reduce((x, t) => x + Math.max(0, t.incomeTax), 0);
  }, 0);
  const netCf = rows.reduce((a, r) => a + r.netCf, 0);
  return { rows, tax, total, netCf, atCf: netCf - total, separate };
}

/** The wells to leave out of totals: members that a group reports instead, and graph-only and member-run groups. */
export function leftOutOfTotals(book: Book): Set<string> {
  const out = new Set<string>();
  for (const c of book.cases) {
    const u = c.unit;
    if (!u) continue;
    if (replacesMembers(u)) for (const id of u.members) out.add(id);
    if (u.type === "sumPlot" || runsAsMembers(u.type)) out.add(c.id);
  }
  return out;
}
