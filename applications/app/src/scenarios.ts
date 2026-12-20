// Scenarios as PHDWin keeps them: a named set of dates, discounting and chosen inputs. Each scenario can set its
// own report (effective) date, maximum life, discount method and date, price deck, which version of each input
// (qualifier) the wells run on, its hurdles, and which cases belong to it. A scenario can link to another to share
// its settings and/or its case list. The Default scenario holds every case and runs on the project's own settings.
//
// The scenario in use sets how the whole project runs (App evaluates scenarioBook(book, active, false)). A
// multi-scenario run puts two or more scenarios side by side, sums them, or (with a -1 multiplier) takes the
// difference. Pure functions: book in, book or table out.
import type { Conventions } from "./engine/engine.ts";
import type { Hurdles } from "./prefs.ts";
import type { QualifierUse } from "./qualifiers.ts";
import type { ReportTable, Row } from "./reports.ts";
import { type Book, type CaseRun, outOfTotals, type Settings, type WellCase } from "./workbench.ts";

export interface Scenario {
  id: string;
  name: string;
  /** Report (effective) date, YYYY-MM; missing: the project's. */
  asOf?: string | null;
  /** Maximum life in months; missing: the project's. */
  maxLifeMonths?: number | null;
  /** Discount method and date; missing: the project's. */
  discount?: Conventions["discount"] | null;
  discountDate?: string | null;
  /** Price deck id; "" runs the flat prices; missing: the project's. */
  deckId?: string | null;
  /** The versions (qualifiers) each section runs on, with fallbacks; missing: the project's. */
  qualifiers?: QualifierUse | null;
  hurdles?: Hurdles | null;
  /** The cases in this scenario; missing: every case. */
  caseIds?: string[] | null;
  /** Share another scenario's settings (dates, discounting, deck, versions, hurdles). */
  linkSettings?: string | null;
  /** Share another scenario's case list. */
  linkCases?: string | null;
  notes?: string;
}

export const DEFAULT_SCENARIO_ID = "default";
export const DEFAULT_SCENARIO: Scenario = { id: DEFAULT_SCENARIO_ID, name: "Default" };

/** Every scenario, the Default one first. */
export const scenariosOf = (b: Pick<Book, "scenarios">): Scenario[] => [
  DEFAULT_SCENARIO,
  ...(b.scenarios ?? []).filter((s) => s.id !== DEFAULT_SCENARIO_ID),
];
export const scenarioById = (b: Pick<Book, "scenarios">, id: string | null | undefined): Scenario =>
  scenariosOf(b).find((s) => s.id === id) ?? DEFAULT_SCENARIO;
export const activeScenario = (b: Pick<Book, "scenarios" | "scenarioId">) => scenarioById(b, b.scenarioId);

/** Follow a chain of links (no loops) to the scenario that holds the setting. */
function follow(b: Pick<Book, "scenarios">, s: Scenario, key: "linkSettings" | "linkCases"): Scenario {
  const seen = new Set<string>([s.id]);
  let cur = s;
  while (cur[key]) {
    const next = scenariosOf(b).find((x) => x.id === cur[key]);
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    cur = next;
  }
  return cur;
}

/** The project settings with a scenario's own on top. */
export function scenarioSettings(b: Book, s: Scenario): Settings {
  const src = follow(b, s, "linkSettings");
  const base = b.settings;
  const out: Settings = { ...base };
  if (src.asOf) out.asOf = src.asOf;
  if (src.maxLifeMonths != null && src.maxLifeMonths > 0) out.econLimit = { ...(base.econLimit ?? {}), maxLifeMonths: src.maxLifeMonths };
  if (src.discount || src.discountDate) {
    out.conventions = {
      ...(base.conventions ?? {}),
      ...(src.discount ? { discount: src.discount } : {}),
      ...(src.discountDate ? { discountDate: src.discountDate } : {}),
    };
  }
  if (src.deckId !== undefined && src.deckId !== null) out.deckId = src.deckId === "" ? null : src.deckId;
  if (src.qualifiers) out.qualifiers = src.qualifiers;
  if (src.hurdles) out.hurdles = src.hurdles;
  return out;
}

/** The case ids in a scenario, or null for every case. */
export function scenarioCaseIds(b: Book, s: Scenario): Set<string> | null {
  const src = follow(b, s, "linkCases");
  if (src.id === DEFAULT_SCENARIO_ID || !src.caseIds) return null;
  return new Set(src.caseIds);
}
export const inScenario = (b: Book, s: Scenario, c: WellCase) => {
  const ids = scenarioCaseIds(b, s);
  return !ids || ids.has(c.id);
};

/** The book as a scenario runs it: its settings, and (with `filter`) only its cases (with any group they feed). */
export function scenarioBook(b: Book, s: Scenario, filter = true): Book {
  const settings = scenarioSettings(b, s);
  const ids = filter ? scenarioCaseIds(b, s) : null;
  if (!ids) return settings === b.settings ? b : { ...b, settings };
  return { ...b, settings, cases: b.cases.filter((c) => ids.has(c.id)) };
}

/** What a scenario changes from the project, in words. */
export function scenarioSummary(b: Book, s: Scenario): string {
  if (s.id === DEFAULT_SCENARIO_ID) return "The project's own settings, every case";
  const src = follow(b, s, "linkSettings");
  const parts: string[] = [];
  if (src.asOf) parts.push(`as of ${src.asOf}`);
  if (src.maxLifeMonths) parts.push(`max life ${Math.round(src.maxLifeMonths / 12)} yr`);
  if (src.discount) parts.push(`${src.discount === "continuous" ? "continuous" : src.discount === "endMonth" ? "end-of-month" : "mid-month"} discounting`);
  if (src.deckId != null) parts.push(src.deckId === "" ? "flat prices" : `deck ${(b.settings.priceDecks ?? []).find((d) => d.id === src.deckId)?.name ?? "?"}`);
  if (src.qualifiers) parts.push("own versions");
  if (src.hurdles) parts.push("own hurdles");
  if (src !== s) parts.push(`settings shared with ${src.name}`);
  const ids = scenarioCaseIds(b, s);
  parts.push(ids ? `${b.cases.filter((c) => ids.has(c.id)).length} cases` : "every case");
  return parts.join(", ");
}

export function newScenario(b: Book, name: string, from?: Scenario | null): Scenario {
  const id = `sc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const base = from && from.id !== DEFAULT_SCENARIO_ID ? { ...from } : { caseIds: null };
  return { ...base, id, name: uniqueScenarioName(b, name) };
}
export function uniqueScenarioName(b: Book, name: string): string {
  const used = new Set(scenariosOf(b).map((s) => s.name.toLowerCase()));
  const clean = name.trim() || "Scenario";
  if (!used.has(clean.toLowerCase())) return clean;
  for (let i = 2; ; i++) if (!used.has(`${clean} ${i}`.toLowerCase())) return `${clean} ${i}`;
}
/** Put a scenario in the book (add or replace); the Default one is never stored. */
export function putScenario(b: Book, s: Scenario): Book {
  if (s.id === DEFAULT_SCENARIO_ID) return b;
  const list = b.scenarios ?? [];
  const i = list.findIndex((x) => x.id === s.id);
  return { ...b, scenarios: i < 0 ? [...list, s] : list.map((x) => (x.id === s.id ? s : x)) };
}
/** Delete a scenario; links to it are dropped and the active one falls back to Default. */
export function dropScenario(b: Book, id: string): Book {
  if (id === DEFAULT_SCENARIO_ID) return b;
  const scenarios = (b.scenarios ?? [])
    .filter((s) => s.id !== id)
    .map((s) => ({ ...s, linkSettings: s.linkSettings === id ? null : s.linkSettings, linkCases: s.linkCases === id ? null : s.linkCases }));
  return { ...b, scenarios, scenarioId: b.scenarioId === id ? null : b.scenarioId };
}

// ---------- multi-scenario runs ----------

export type MultiMode = "separate" | "sum" | "summaryOnly";
export const MULTI_MODE_LABEL: Record<MultiMode, string> = {
  separate: "Each scenario separately",
  sum: "Summed",
  summaryOnly: "Separately, summed on the total line",
};
export interface ScenarioRunSet {
  id: string;
  name: string;
  runs: Map<string, CaseRun>;
  /** -1 on one of two scenarios gives the difference. */
  mult: number;
}

const MEASURES = [
  { key: "boe", label: "Net reserves", kind: "boe" as const, get: (r: CaseRun) => r.econ?.net.boe ?? 0 },
  { key: "cf", label: "Net cash flow", kind: "money" as const, get: (r: CaseRun) => r.econ?.netCf ?? 0 },
  { key: "pv", label: "PV10", kind: "money" as const, get: (r: CaseRun) => r.econ?.pv["10"] ?? 0 },
  { key: "capex", label: "Capital", kind: "money" as const, get: (r: CaseRun) => r.econ?.capex ?? 0 },
];

/** PHDWin's Multi-Scenario Run: wells down the side, each scenario's numbers (or their sum) across. */
export function multiScenario(b: Book, sets: ScenarioRunSet[], mode: MultiMode): ReportTable {
  const cols: ReportTable["cols"] = [{ key: "well", label: "Well", kind: "text" }];
  const sumCols = mode === "sum";
  if (sumCols) for (const m of MEASURES) cols.push({ key: `s_${m.key}`, label: m.label, kind: m.kind, sum: true });
  else
    for (const s of sets)
      for (const m of MEASURES)
        cols.push({ key: `${s.id}_${m.key}`, label: `${s.name}${s.mult !== 1 ? ` (×${s.mult})` : ""}: ${m.label}`, kind: m.kind, sum: true });
  const rows: Row[] = [];
  // Each scenario leaves out what the rest of the app does: sum plots, members a group reports instead, and
  // cases that lose money there (counted as zero, not as a loss).
  const outs = new Map(sets.map((s) => [s.id, outOfTotals(b, s.runs)]));
  const counted = (s: ScenarioRunSet, id: string) => {
    const run = s.runs.get(id);
    return run?.econ && !outs.get(s.id)!.has(id) ? run : null;
  };
  for (const c of b.cases) {
    if (c.report?.skip) continue;
    if (!sets.some((s) => counted(s, c.id))) continue;
    const r: Row = { _id: c.id, well: c.name };
    for (const m of MEASURES) {
      let sum = 0;
      for (const s of sets) {
        const run = counted(s, c.id);
        const v = run ? m.get(run) * s.mult : null;
        if (!sumCols) r[`${s.id}_${m.key}`] = v;
        sum += v ?? 0;
      }
      if (sumCols) r[`s_${m.key}`] = sum;
    }
    rows.push(r);
  }
  const notes: string[] = [];
  if (mode === "summaryOnly") {
    for (const m of MEASURES) cols.push({ key: `c_${m.key}`, label: `All scenarios: ${m.label}`, kind: m.kind, sum: true });
    const tot: Row = { well: "All scenarios combined" };
    for (const m of MEASURES) tot[`c_${m.key}`] = rows.reduce((a, r) => a + sets.reduce((x, s) => x + (Number(r[`${s.id}_${m.key}`]) || 0), 0), 0);
    notes.push("The combined columns are filled on the summary line only: every scenario added together, each with its multiplier.");
    rows.push(tot);
  }
  if (sets.some((s) => s.mult === -1)) notes.push("A scenario with a -1 multiplier is subtracted, so a sum shows the difference between them.");
  notes.push("Sum plots, members a group reports instead, and cases that lose money in a scenario are left out of it, as in every other total.");
  notes.push("Investments are carried in full in each scenario (PHDWin halves them in multi-scenario runs; that is not copied).");
  return {
    title: "Multi-scenario run",
    subtitle: `${sets.map((s) => s.name).join(" · ")} — ${MULTI_MODE_LABEL[mode]}`,
    cols,
    rows,
    total: true,
    notes,
  };
}
