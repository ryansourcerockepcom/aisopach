// Versions of a well's inputs (PHDWin qualifiers, ARIES scenario qualifiers). A well keeps its base inputs and any
// number of named versions; a version holds whole sections (forecast, ownership, costs, prices) copied from the well
// the first time that section is changed in it. The project says which version each section runs on, with a
// fallback order, so "Year-end 2026, else Base" runs the year-end forecast where a well has one and the base
// everywhere else.
import type { WellCase, WellEcon } from "./workbench.ts";

export type Section = "forecast" | "ownership" | "costs" | "prices";
export const SECTIONS: Section[] = ["forecast", "ownership", "costs", "prices"];
export const SECTION_LABEL: Record<Section, string> = {
  forecast: "Forecast",
  ownership: "Interest",
  costs: "Costs",
  prices: "Prices and market",
};

/** The well's own fields in each section. */
export const SECTION_FIELDS: Record<Section, (keyof WellCase)[]> = {
  forecast: ["oilOverride", "gasOverride", "typeCurve", "typeCurveFactor", "typeCurveName", "forecast", "startMonth"],
  ownership: ["interest", "wi", "nri", "nriGas", "nriNgl", "reversion", "leaseEnd", "deductions", "netAcres"],
  costs: ["loeFixed", "loeVarBoe", "capex"],
  prices: [],
};
/** The well's economics settings, each in its section. */
export const ECON_SECTION: Record<keyof WellEcon, Section> = {
  areaId: "prices",
  deckId: "prices",
  market: "prices",
  severance: "prices",
  taxModelId: "prices",
  streams: "costs",
  marketSteps: "prices",
  priceSteps: "prices",
  overheadPerMonth: "costs",
  aroUsd: "costs",
  salvageUsd: "costs",
  econLimit: "costs",
  tax: "costs",
  loeOilBbl: "costs",
  loeGasMcf: "costs",
  costSteps: "costs",
  capexEscPct: "costs",
  escStart: "costs",
  npi: "ownership",
  multipliers: "forecast",
};

/** One section of a version: the well's fields, and its economics settings, as they are in that version. */
export interface SectionValues {
  fields: Partial<WellCase>;
  econ: Partial<WellEcon>;
}
/** A well's versions by name; each holds only the sections changed in it. */
export type Versions = Record<string, Partial<Record<Section, SectionValues>>>;

/** Which version each section runs on, tried in order; the base inputs when none has the section. */
export interface QualifierUse {
  /** Every version name in the project, in the order they were made. */
  names: string[];
  use: Partial<Record<Section, string[]>>;
}
export const BASE = "";

const econKeys = (s: Section) => (Object.keys(ECON_SECTION) as (keyof WellEcon)[]).filter((k) => ECON_SECTION[k] === s);

/** The section's values as the well has them now. */
export function sectionOf(c: WellCase, s: Section): SectionValues {
  const fields: Partial<WellCase> = {};
  for (const k of SECTION_FIELDS[s]) if (c[k] !== undefined) (fields as Record<string, unknown>)[k] = structuredClone(c[k]);
  const econ: Partial<WellEcon> = {};
  for (const k of econKeys(s)) {
    const v = c.econ?.[k];
    if (v !== undefined) (econ as Record<string, unknown>)[k] = structuredClone(v);
  }
  return { fields, econ };
}

function applySection(c: WellCase, s: Section, v: SectionValues): WellCase {
  const out: WellCase = { ...c };
  // The section is replaced whole: a field the version leaves out is blank in it, not the base's.
  for (const k of SECTION_FIELDS[s]) delete (out as Partial<WellCase>)[k];
  Object.assign(out, v.fields);
  // Required fields keep a value even if an old version lacks them.
  for (const k of ["wi", "nri", "loeFixed", "loeVarBoe", "capex"] as const)
    if ((out as Partial<WellCase>)[k] === undefined) (out as unknown as Record<string, unknown>)[k] = c[k];
  const econ: WellEcon = { ...(c.econ ?? {}) };
  for (const k of econKeys(s)) delete econ[k];
  Object.assign(econ, v.econ);
  out.econ = econ;
  return out;
}

/** The version of a section this well runs on: the first in the order that the well has, else the base. */
export function versionFor(c: WellCase, s: Section, use: QualifierUse | null | undefined): string {
  for (const q of use?.use[s] ?? []) if (q && c.versions?.[q]?.[s]) return q;
  return BASE;
}

/** The well as it runs: each section from its version. */
export function resolveWell(c: WellCase, use: QualifierUse | null | undefined): WellCase {
  if (!c.versions || !use) return c;
  let out = c;
  for (const s of SECTIONS) {
    const q = versionFor(c, s, use);
    const v = q ? c.versions[q]?.[s] : undefined;
    if (v) out = applySection(out, s, v);
  }
  return out;
}

/** The well as seen while editing one version: its sections where it has them, else the base. */
export function viewWell(c: WellCase, q: string): WellCase {
  if (!q) return c;
  return resolveWell(c, { names: [q], use: Object.fromEntries(SECTIONS.map((s) => [s, [q]])) });
}

/** Which sections a change touches. */
export function sectionsOf(patch: Partial<WellCase>): Section[] {
  const hit = new Set<Section>();
  for (const s of SECTIONS) if (SECTION_FIELDS[s].some((k) => k in patch)) hit.add(s);
  if (patch.econ) for (const k of Object.keys(patch.econ) as (keyof WellEcon)[]) if (ECON_SECTION[k]) hit.add(ECON_SECTION[k]);
  return [...hit];
}

/**
 * A change made while editing version `q`, as the patch to store on the well: the sections it touches are copied
 * into the version (from what the version shows now) and changed there; the base is left alone. Fields outside
 * every section (name, history, facts) change on the well itself.
 */
export function patchForVersion(c: WellCase, q: string, patch: Partial<WellCase>): Partial<WellCase> {
  if (!q) return patch;
  const shown = viewWell(c, q);
  const next = { ...shown, ...patch, econ: patch.econ ? { ...patch.econ } : shown.econ };
  const versions: Versions = structuredClone(c.versions ?? {});
  const mine = versions[q] ?? {};
  for (const s of sectionsOf(patch)) mine[s] = sectionOf(next, s);
  versions[q] = mine;
  const rest: Partial<WellCase> = { versions };
  const inSection = new Set<string>(SECTIONS.flatMap((s) => SECTION_FIELDS[s] as string[]));
  for (const [k, v] of Object.entries(patch)) if (k !== "econ" && !inSection.has(k)) (rest as Record<string, unknown>)[k] = v;
  if (patch.econ) {
    const loose = Object.fromEntries(Object.entries(patch.econ).filter(([k]) => !ECON_SECTION[k as keyof WellEcon]));
    if (Object.keys(loose).length) rest.econ = { ...(c.econ ?? {}), ...loose };
  }
  return rest;
}

/** Drop a well's version of one section, so it falls back again. */
export function dropSection(c: WellCase, q: string, s: Section): Partial<WellCase> {
  const versions: Versions = structuredClone(c.versions ?? {});
  if (versions[q]) {
    delete versions[q][s];
    if (!Object.keys(versions[q]).length) delete versions[q];
  }
  return { versions: Object.keys(versions).length ? versions : undefined };
}

/** Copy every well's current inputs (as they run now) into a new version, e.g. to freeze last year's case. */
export function snapshotVersion(c: WellCase, q: string, use: QualifierUse | null | undefined): Partial<WellCase> {
  const now = resolveWell(c, use);
  const versions: Versions = structuredClone(c.versions ?? {});
  versions[q] = Object.fromEntries(SECTIONS.map((s) => [s, sectionOf(now, s)]));
  return { versions };
}

export function renameVersion(c: WellCase, from: string, to: string): Partial<WellCase> | null {
  if (!c.versions?.[from]) return null;
  const versions: Versions = { ...c.versions, [to]: c.versions[from] };
  delete versions[from];
  return { versions };
}

export function deleteVersion(c: WellCase, q: string): Partial<WellCase> | null {
  if (!c.versions?.[q]) return null;
  const versions: Versions = { ...c.versions };
  delete versions[q];
  return { versions: Object.keys(versions).length ? versions : undefined };
}

/** How many wells have each section in a version. */
export function coverage(cases: WellCase[], q: string): Record<Section, number> {
  const out = Object.fromEntries(SECTIONS.map((s) => [s, 0])) as Record<Section, number>;
  for (const c of cases) for (const s of SECTIONS) if (c.versions?.[q]?.[s]) out[s]++;
  return out;
}

/** A short description of the order, for status lines: "Forecast: YE 2026, else Base". */
export function useLabel(use: QualifierUse | null | undefined): string {
  const parts = SECTIONS.flatMap((s) => {
    const list = (use?.use[s] ?? []).filter(Boolean);
    return list.length ? [`${SECTION_LABEL[s]}: ${[...list, "Base"].join(", else ")}`] : [];
  });
  return parts.length ? parts.join(" · ") : "Base inputs";
}
