// The operator's tools on top of the book: scenarios side by side, risk (tornado and Monte Carlo), type
// curves from analog wells, and grouping with drill-down. Each one only prepares the book for an engine
// function in src/engine/analysis.ts and reads the answer back; nothing here changes a number the engine
// computes, and nothing changes a case unless the evaluator applies a type curve.
import {
  type BookCase,
  type DerivedTypeCurve,
  deriveTypeCurve,
  evaluateBook,
  MC_DEFAULT,
  type MCConfig,
  type MCResult,
  monteCarlo,
  type SensitivityVar,
  type TornadoRow,
  tornado,
} from "./engine/analysis.ts";
import {
  type Adjust,
  type ArpsParams,
  type CaseEcon,
  classOf,
  DAYS_PER_MONTH,
  EngineRefused,
  rateAt,
  type ResourceCategory,
  STRESS_HH,
  STRESS_WTI,
  stressDeck,
} from "./engine/engine.ts";
import { resolveWell } from "./qualifiers.ts";
import { zoneReady } from "./zones.ts";
import { type Book, INTEREST_LABEL, inputFor, newId, type SavedTypeCurve, type WellCase } from "./workbench.ts";

// ---------- which cases ----------

/**
 * A cumulative class, as PRMS and the SEC define them: 2P is proved plus probable, 2C is C1 plus C2. Classes
 * are never added across reserves, contingent and prospective, so every tool here runs on one of these.
 */
export type CaseSet = "1P" | "2P" | "3P" | "1C" | "2C" | "3C" | "1U" | "2U" | "3U";
export const CASE_SET_CATEGORIES: Record<CaseSet, ResourceCategory[]> = {
  "1P": ["PDP", "PDNP", "PUD"],
  "2P": ["PDP", "PDNP", "PUD", "PROB"],
  "3P": ["PDP", "PDNP", "PUD", "PROB", "POSS"],
  "1C": ["C1"],
  "2C": ["C1", "C2"],
  "3C": ["C1", "C2", "C3"],
  "1U": ["U1"],
  "2U": ["U1", "U2"],
  "3U": ["U1", "U2", "U3"],
};
export const CASE_SET_LABEL: Record<CaseSet, string> = {
  "1P": "Proved (1P)",
  "2P": "Proved + probable (2P)",
  "3P": "Proved + probable + possible (3P)",
  "1C": "Contingent, low (1C)",
  "2C": "Contingent, best (2C)",
  "3C": "Contingent, high (3C)",
  "1U": "Prospective, low (1U)",
  "2U": "Prospective, best (2U)",
  "3U": "Prospective, high (3U)",
};
/** Under the SEC only reserves are reported; under PRMS every class is available. */
export const caseSetsFor = (mode: "sec" | "prms"): CaseSet[] =>
  mode === "sec" ? ["1P", "2P", "3P"] : ["1P", "2P", "3P", "1C", "2C", "3C", "1U", "2U", "3U"];

/** The attributes a case can be grouped by. */
export const GROUP_FIELDS = [
  ["category", "Reserve category"],
  ["class", "Class (1P, 2P, 1C, …)"],
  ["field", "Field"],
  ["lease", "Lease"],
  ["operator", "Operator"],
  ["county", "County"],
  ["state", "State or province"],
  ["country", "Country"],
  ["basin", "Basin"],
  ["formation", "Formation"],
  ["interest", "What is owned"],
  ["source", "Source file"],
] as const;
export type GroupField = (typeof GROUP_FIELDS)[number][0];

export function attrOf(c: WellCase, f: GroupField): string {
  const v =
    f === "category"
      ? c.category
      : f === "class"
        ? classOf(c.category)
        : f === "field"
          ? c.field
          : f === "lease"
          ? c.lease
          : f === "operator"
            ? c.operator
            : f === "county"
              ? c.county
              : f === "state"
                ? c.state
                : f === "country"
                  ? c.country
                  : f === "basin"
                    ? c.basin
                    : f === "formation"
                      ? c.formation
                      : f === "interest"
                      ? INTEREST_LABEL[c.interest ?? "wi"]
                      : c.source;
  return v?.trim() ? v.trim() : "(not set)";
}

/** The book's cases in a set, prepared for the engine; a case the engine cannot forecast is listed apart. */
export function bookCases(book: Book, set: CaseSet): { cases: BookCase[]; skipped: { name: string; why: string }[] } {
  const cats = CASE_SET_CATEGORIES[set];
  const cases: BookCase[] = [];
  const skipped: { name: string; why: string }[] = [];
  for (const c of zoneReady(book).book.cases) {
    if (!cats.includes(c.category)) continue;
    // Group cases (sum plots, GELs, units) have no forecast of their own; their members run instead.
    if (c.unit) continue;
    try {
      cases.push({
        id: c.id,
        name: c.name,
        lease: c.lease || null,
        groupId: null,
        attrs: Object.fromEntries(GROUP_FIELDS.map(([f]) => [f, attrOf(c, f)])),
        // As evaluate() runs it: each section from the version the project picks.
        input: inputFor(resolveWell(c, book.settings.qualifiers), book.settings),
      });
    } catch (e) {
      skipped.push({ name: c.name, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return { cases, skipped };
}

// ---------- scenarios side by side ----------

export interface Scenario {
  key: string;
  label: string;
  /** Plain words: what changes. */
  what: string;
  adjust?: Adjust;
  /** Replace the price deck (the bank downside). */
  stress?: boolean;
}
export const SCENARIOS: Scenario[] = [
  { key: "base", label: "Your case", what: "The prices and costs in Settings." },
  {
    key: "bank",
    label: "Bank downside",
    what: `Oil capped at $${STRESS_WTI} and gas at $${STRESS_HH}, the screening deck lenders use.`,
    stress: true,
  },
  { key: "low", label: "Prices 30% lower", what: "Oil and gas prices down 30%.", adjust: { oilPriceMult: 0.7, gasPriceMult: 0.7 } },
  { key: "high", label: "Prices 30% higher", what: "Oil and gas prices up 30%.", adjust: { oilPriceMult: 1.3, gasPriceMult: 1.3 } },
  { key: "costs", label: "Costs 20% higher", what: "Operating costs and capital up 20%.", adjust: { loeMult: 1.2, capexMult: 1.2 } },
  { key: "volumes", label: "Volumes 15% lower", what: "Every well makes 15% less.", adjust: { volumeMult: 0.85 } },
  { key: "delay", label: "New wells a year late", what: "Wells not yet producing start twelve months later.", adjust: { delayMonths: 12 } },
];

export interface ScenarioResult {
  key: string;
  label: string;
  what: string;
  pv10: number;
  netBoe: number;
  netCf: number;
  capex: number;
  /** Cases with value at all (PV10 above zero). */
  economic: number;
  cases: number;
}

const sum = (xs: CaseEcon[], f: (e: CaseEcon) => number) => xs.reduce((a, e) => a + f(e), 0);

export function runScenario(cases: BookCase[], sc: Scenario): ScenarioResult {
  const prepared = sc.stress ? cases.map((c) => ({ ...c, input: { ...c.input, deck: stressDeck(c.input.deck) } })) : cases;
  const all = [...evaluateBook(prepared, [], sc.adjust ? () => sc.adjust : undefined).values()];
  // A case that loses money counts as zero, as it does in the reserves totals.
  const econ = all.filter((e) => e.netCf > 0 && e.lifeMonths > 0);
  return {
    key: sc.key,
    label: sc.label,
    what: sc.what,
    pv10: sum(econ, (e) => e.pv["10"] ?? 0),
    netBoe: sum(econ, (e) => e.net.boe),
    netCf: sum(econ, (e) => e.netCf),
    capex: sum(econ, (e) => e.capex),
    economic: econ.filter((e) => (e.pv["10"] ?? 0) > 0).length,
    cases: all.length,
  };
}

export const runScenarios = (cases: BookCase[], list: Scenario[] = SCENARIOS) => list.map((s) => runScenario(cases, s));

// ---------- risk ----------

/** Each input moved alone, low and high; the tornado ranks them by how far PV10 swings. */
export const TORNADO_VARS: SensitivityVar[] = [
  { key: "oil", label: "Oil price", low: { oilPriceMult: 0.7 }, high: { oilPriceMult: 1.3 }, lowLabel: "−30%", highLabel: "+30%" },
  { key: "gas", label: "Gas price", low: { gasPriceMult: 0.7 }, high: { gasPriceMult: 1.3 }, lowLabel: "−30%", highLabel: "+30%" },
  { key: "volume", label: "Volumes", low: { volumeMult: 0.85 }, high: { volumeMult: 1.15 }, lowLabel: "−15%", highLabel: "+15%" },
  { key: "decline", label: "Decline rate", low: { declineMult: 1.2 }, high: { declineMult: 0.8 }, lowLabel: "+20%", highLabel: "−20%" },
  { key: "loe", label: "Operating cost", low: { loeMult: 1.2 }, high: { loeMult: 0.8 }, lowLabel: "+20%", highLabel: "−20%" },
  { key: "capex", label: "Capital", low: { capexMult: 1.2 }, high: { capexMult: 0.8 }, lowLabel: "+20%", highLabel: "−20%" },
  { key: "delay", label: "Timing of new wells", low: { delayMonths: 12 }, high: { delayMonths: 0 }, lowLabel: "12 months late", highLabel: "on time" },
];

export function runTornado(cases: BookCase[]): { base: number; rows: TornadoRow[] } {
  const t = tornado(cases, [], null, TORNADO_VARS);
  return { base: t.base, rows: t.rows };
}

/** The engine's default uncertainty ranges, with the evaluator's iteration count and seed. */
export function mcConfig(iterations = 300, seed = 7): MCConfig {
  return { ...MC_DEFAULT, iterations, seed };
}
export const MC_VAR_LABEL: Record<string, string> = {
  oilPriceMult: "Oil price",
  gasPriceMult: "Gas price",
  volumeMult: "Volumes",
  declineMult: "Decline rate",
  loeMult: "Operating cost",
  capexMult: "Capital",
};
export function runMonteCarlo(cases: BookCase[], cfg: MCConfig = mcConfig()): MCResult {
  if (!cases.length) throw new EngineRefused("monte_carlo_empty", "There are no cases in this set to simulate.");
  return monteCarlo(cases, [], null, cfg);
}

// ---------- type curves ----------

/** Wells with enough production to be analogs (three producing months or more). */
export const analogCandidates = (book: Book) =>
  book.cases.filter((c) => c.history.filter((h) => h.oil > 0 || h.gas > 0).length >= 3);
/** Cases with no production that a type curve can forecast. */
export const typeCurveTargets = (book: Book) => book.cases.filter((c) => !c.history.some((h) => h.oil > 0 || h.gas > 0));

export function deriveFrom(book: Book, ids: string[], alignTo: "peak" | "first" = "peak"): DerivedTypeCurve {
  const wells = book.cases
    .filter((c) => ids.includes(c.id))
    .map((c) => ({ id: c.id, name: c.name, lateralFt: null, production: c.history }));
  return deriveTypeCurve(wells, { alignTo, months: 120 });
}

/** Barrels (or mcf) over the first `months` months of a curve: the curve's EUR when months is its life. */
export function curveVolume(p: ArpsParams, months = 360): number {
  let v = 0;
  for (let t = 0; t < months; t++) v += rateAt(p, t + 0.5) * DAYS_PER_MONTH;
  return v;
}

export type Percentile = "p10" | "p50" | "p90";
export function saveTypeCurve(book: Book, name: string, d: DerivedTypeCurve, today: string): Book {
  const tc: SavedTypeCurve = {
    id: newId(),
    name: name.trim() || `Type curve ${(book.typeCurves?.length ?? 0) + 1}`,
    created: today,
    wells: d.perWell.map((w) => w.id),
    p10: d.p10,
    p50: d.p50,
    p90: d.p90,
  };
  return { ...book, typeCurves: [...(book.typeCurves ?? []), tc] };
}

/** Give each chosen undeveloped case the curve at one percentile. Cases with production are left alone. */
export function applyTypeCurve(book: Book, tcId: string, which: Percentile, caseIds: string[]): Book {
  const tc = book.typeCurves?.find((t) => t.id === tcId);
  if (!tc) return book;
  const targets = new Set(typeCurveTargets(book).map((c) => c.id));
  return {
    ...book,
    cases: book.cases.map((c) =>
      caseIds.includes(c.id) && targets.has(c.id)
        ? {
            ...c,
            typeCurve: { oil: { ...tc[which].oil }, gas: { ...tc[which].gas } },
            typeCurveName: `${tc.name}, ${which.toUpperCase()}`,
          }
        : c,
    ),
  };
}

// ---------- groups with drill-down ----------

export interface GroupRow {
  key: string;
  label: string;
  depth: number;
  cases: number;
  netBoe: number;
  pv10: number;
  netCf: number;
  ids: string[];
  children: GroupRow[];
}

export interface CaseFigures {
  netBoe: number;
  pv10: number;
  netCf: number;
}

/** Nested totals by up to three fields; the leaves keep the case ids for drill-down. */
export function groupRows(
  cases: WellCase[],
  figures: Map<string, CaseFigures>,
  by: GroupField[],
  depth = 0,
  prefix = "",
): GroupRow[] {
  const field = by[depth];
  if (!field) return [];
  const buckets = new Map<string, WellCase[]>();
  for (const c of cases) {
    const k = attrOf(c, field);
    buckets.set(k, [...(buckets.get(k) ?? []), c]);
  }
  const rows = [...buckets].map(([label, members]): GroupRow => {
    const key = `${prefix}/${label}`;
    const f = members.map((m) => figures.get(m.id) ?? { netBoe: 0, pv10: 0, netCf: 0 });
    return {
      key,
      label,
      depth,
      cases: members.length,
      netBoe: f.reduce((a, x) => a + x.netBoe, 0),
      pv10: f.reduce((a, x) => a + x.pv10, 0),
      netCf: f.reduce((a, x) => a + x.netCf, 0),
      ids: members.map((m) => m.id),
      children: groupRows(members, figures, by, depth + 1, key),
    };
  });
  return rows.sort((a, b) => b.pv10 - a.pv10 || a.label.localeCompare(b.label));
}

/** How many cases each set holds, for the picker. */
export function caseSetCounts(book: Book): Record<CaseSet, number> {
  return Object.fromEntries(
    (Object.keys(CASE_SET_CATEGORIES) as CaseSet[]).map((s) => [
      s,
      book.cases.filter((c) => CASE_SET_CATEGORIES[s].includes(c.category)).length,
    ]),
  ) as Record<CaseSet, number>;
}
