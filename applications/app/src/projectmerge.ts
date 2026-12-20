// Merge from another project (PHDWin's Merge): bring chosen kinds of data for matching wells from a source project
// into this one. Wells match on the unique id first, then an ID code, then API / UWI, then name. Unmatched wells can
// be added. Every action is logged.

import type { Book, WellCase } from "./workbench.ts";
import { newId } from "./workbench.ts";

export type MergeKind = "history" | "forecast" | "ownership" | "costs" | "info" | "notes";
export const MERGE_KIND_LABEL: Record<MergeKind, string> = {
  history: "Production history (months in the source replace the same months)",
  forecast: "Forecast (method, overrides, segments, type curve, start)",
  ownership: "Ownership (interest, WI, NRI, reversion)",
  costs: "Costs and capital (operating costs, investments, economics)",
  info: "Well information (names, location, operator, ID codes, wellbore)",
  notes: "Memos, tests and daily production",
};
const FIELDS: Record<MergeKind, (keyof WellCase)[]> = {
  history: [],
  forecast: ["forecast", "oilOverride", "gasOverride", "typeCurve", "typeCurveFactor", "typeCurveName", "startMonth"],
  ownership: ["interest", "deductions", "netAcres", "leaseEnd", "wi", "nri", "nriGas", "nriNgl", "reversion"],
  costs: ["loeFixed", "loeVarBoe", "capex", "econ"],
  info: ["api", "lease", "field", "operator", "county", "state", "country", "basin", "formation", "lateralFt", "lat", "lon", "bhLat", "bhLon", "location", "idCodes", "wellbore"],
  notes: ["memos", "tests", "daily"],
};

export interface MergeOpts {
  kinds: MergeKind[];
  /** Also match on this ID code (after the unique id). */
  idCode?: string | null;
  addUnmatched: boolean;
}

export interface MergeLog {
  matched: number;
  added: number;
  skipped: number;
  lines: string[];
}

const apiKey = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

export function mergeProject(target: Book, source: Book, o: MergeOpts): { book: Book; log: MergeLog } {
  const cases = [...target.cases];
  const lines: string[] = [];
  let matched = 0;
  let added = 0;
  let skipped = 0;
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
        cases.push({ ...s, id: cases.some((c) => c.id === s.id) ? newId() : s.id, source: `Merged from another project` });
        added++;
        lines.push(`Added ${s.name} (no match).`);
      } else {
        skipped++;
        lines.push(`Skipped ${s.name}: no well matches it.`);
      }
      continue;
    }
    const t = cases[i]!;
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
  return { book: { ...target, cases }, log: { matched, added, skipped, lines } };
}
