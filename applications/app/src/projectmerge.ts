// Merge from another project (PHDWin's Merge): bring chosen kinds of data for matching wells from a source project
// into this one. Wells match on the unique id first, then an ID code, then API / UWI, then name. Unmatched wells can
// be added. Every action is logged.

import type { PriceDeck } from "./decks.ts";
import type { Scenario } from "./scenarios.ts";
import type { Book, WellCase } from "./workbench.ts";
import { newId } from "./workbench.ts";

export type MergeKind = "history" | "forecast" | "ownership" | "costs" | "info" | "notes" | "category" | "versions" | "projects" | "graph" | "report";
export const MERGE_KIND_LABEL: Record<MergeKind, string> = {
  history: "Production history (months in the source replace the same months)",
  forecast: "Forecast (method, overrides, segments, type curve, start)",
  ownership: "Ownership (interest, WI, NRI, reversion)",
  costs: "Costs and capital (operating costs, investments, economics)",
  info: "Well information (names, location, operator, ID codes, wellbore)",
  notes: "Memos, tests and daily production",
  category: "Reserve category, subcategory and review status",
  versions: "Versions of the inputs (qualifiers)",
  projects: "Incremental projects, zones and Canadian settings",
  graph: "Graph titles, notes and lines; main product",
  report: "How the well shows in reports",
};
const FIELDS: Record<MergeKind, (keyof WellCase)[]> = {
  history: [],
  forecast: ["forecast", "oilOverride", "gasOverride", "typeCurve", "typeCurveFactor", "typeCurveName", "startMonth"],
  ownership: ["interest", "deductions", "netAcres", "leaseEnd", "wi", "nri", "nriGas", "nriNgl", "reversion", "leaseNri"],
  costs: ["loeFixed", "loeVarBoe", "capex", "econ"],
  info: ["api", "lease", "field", "operator", "county", "state", "country", "basin", "formation", "lateralFt", "lat", "lon", "bhLat", "bhLon", "location", "idCodes", "wellbore"],
  notes: ["memos", "tests", "daily"],
  category: ["category", "meta", "subcategory", "review"],
  versions: ["versions"],
  projects: ["projects", "zone", "canada"],
  graph: ["graph", "majorPhase"],
  report: ["report"],
};

export interface MergeOpts {
  kinds: MergeKind[];
  /** Also match on this ID code (after the unique id). */
  idCode?: string | null;
  addUnmatched: boolean;
  /** Scenarios of the source to bring over (their case lists follow the wells as matched; price decks they use come too). */
  scenarioIds?: string[];
}

export interface MergeLog {
  matched: number;
  added: number;
  skipped: number;
  scenarios?: number;
  lines: string[];
}

const apiKey = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

export function mergeProject(target: Book, source: Book, o: MergeOpts): { book: Book; log: MergeLog } {
  const cases = [...target.cases];
  const lines: string[] = [];
  let matched = 0;
  let added = 0;
  let skipped = 0;
  const idMap = new Map<string, string>();
  const findIn = (s: WellCase): [number, string] => {
    let i = cases.findIndex((c) => c.id === s.id);
    if (i >= 0) return [i, "unique id"];
    const code = o.idCode;
    if (code && s.idCodes?.[code]) {
      i = cases.findIndex((c) => c.idCodes?.[code] && c.idCodes[code] === s.idCodes![code]);
      if (i >= 0) return [i, code];
    }
    if (apiKey(s.api)) {
      i = cases.findIndex((c) => apiKey(c.api) === apiKey(s.api));
      if (i >= 0) return [i, "API"];
    }
    i = cases.findIndex((c) => c.name.trim().toLowerCase() === s.name.trim().toLowerCase());
    return [i, "name"];
  };
  for (const s of source.cases) {
    const [i, how] = findIn(s);
    if (i < 0) {
      if (o.addUnmatched) {
        const id = cases.some((c) => c.id === s.id) ? newId() : s.id;
        idMap.set(s.id, id);
        cases.push({ ...s, id, source: `Merged from another project` });
        added++;
        lines.push(`Added ${s.name} (no match).`);
      } else {
        skipped++;
        lines.push(`Skipped ${s.name}: no well matches it.`);
      }
      continue;
    }
    const t = cases[i]!;
    idMap.set(s.id, t.id);
    let next: WellCase = { ...t };
    const took: string[] = [];
    for (const k of o.kinds) {
      if (k === "history") {
        const h = new Map(t.history.map((m) => [m.month, m]));
        for (const m of s.history) h.set(m.month, m);
        next = { ...next, history: [...h.values()].sort((a, b) => a.month.localeCompare(b.month)) };
        took.push(`${s.history.length} months`);
        continue;
      }
      const patch: Partial<WellCase> = {};
      for (const f of FIELDS[k]) if (s[f] !== undefined) (patch as Record<string, unknown>)[f] = s[f];
      next = { ...next, ...patch };
      took.push(k);
    }
    cases[i] = next;
    matched++;
    lines.push(`${t.name}: matched on ${how}; took ${took.join(", ") || "nothing"}.`);
  }
  let book: Book = { ...target, cases };
  let scenarios = 0;
  if (o.scenarioIds?.length) {
    const r = mergeScenarios(book, source, o.scenarioIds, idMap);
    book = r.book;
    scenarios = r.count;
    lines.push(...r.lines);
  }
  return { book, log: { matched, added, skipped, scenarios, lines } };
}

/** Copy chosen scenarios from the source: names that clash get "(merged)", case lists keep only wells that came across, decks follow. */
export function mergeScenarios(target: Book, source: Book, ids: string[], idMap: Map<string, string>): { book: Book; count: number; lines: string[] } {
  const lines: string[] = [];
  const have = [...(target.scenarios ?? [])];
  const decks: PriceDeck[] = [...(target.settings.priceDecks ?? [])];
  const srcDecks = source.settings.priceDecks ?? [];
  const names = new Set(have.map((x) => x.name.toLowerCase()));
  const ids2 = new Set(have.map((x) => x.id));
  const sidMap = new Map<string, string>();
  const picked = (source.scenarios ?? []).filter((x) => ids.includes(x.id));
  for (const sc of picked) sidMap.set(sc.id, ids2.has(sc.id) ? newId() : sc.id);
  for (const sc of picked) {
    let name = sc.name;
    while (names.has(name.toLowerCase())) name = `${name} (merged)`;
    names.add(name.toLowerCase());
    const next: Scenario = {
      ...sc,
      id: sidMap.get(sc.id)!,
      name,
      caseIds: sc.caseIds ? sc.caseIds.map((c) => idMap.get(c)).filter((c): c is string => !!c) : sc.caseIds,
      linkSettings: sc.linkSettings ? (sidMap.get(sc.linkSettings) ?? null) : sc.linkSettings,
      linkCases: sc.linkCases ? (sidMap.get(sc.linkCases) ?? null) : sc.linkCases,
    };
    if (sc.deckId && !decks.some((d) => d.id === sc.deckId)) {
      const d = srcDecks.find((x) => x.id === sc.deckId);
      if (d) {
        decks.push(d);
        lines.push(`Price deck ${d.name} came with scenario ${name}.`);
      } else next.deckId = null;
    }
    have.push(next);
    const dropped = (sc.caseIds?.length ?? 0) - (next.caseIds?.length ?? 0);
    lines.push(`Scenario ${name} added${dropped > 0 ? `; ${dropped} of its wells are not in this project` : ""}.`);
  }
  return { book: { ...target, scenarios: have, settings: { ...target.settings, priceDecks: decks } }, count: picked.length, lines };
}
