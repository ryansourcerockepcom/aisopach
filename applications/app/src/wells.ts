// Editing wells: change one input across many wells at once, add a new well, copy one, and edit history.
// Every change is to the book's inputs; the engine re-runs from them.
import { addMonths, type ArpsForm, monthIndex, RESOURCE_CATEGORIES, type ResourceCategory } from "./engine/engine.ts";
import { type Book, newId, type WellCase } from "./workbench.ts";
import { changeSystem, findSystem } from "./coords.ts";

export type BulkKind = "category" | "num" | "pct" | "money" | "moneyRate" | "text" | "month" | "form" | "months";
export type BulkGroup = "Category and interest" | "Costs" | "Market and taxes" | "Forecast" | "Location and lease";
export const BULK_GROUPS: BulkGroup[] = ["Category and interest", "Costs", "Market and taxes", "Forecast", "Location and lease"];
export interface BulkField {
  key: string;
  label: string;
  kind: BulkKind;
  /** Which part of the edit panel the field sits in. */
  group: BulkGroup;
  /** The well's value now, in stored units (US dollars, fractions), to show what the selected wells hold. */
  get?: (c: WellCase) => string | number | null | undefined;
  /** What the value does to one well. */
  apply: (c: WellCase, v: string | number | null) => WellCase;
}

const num = (v: string | number | null) => (v == null || v === "" ? null : Number(v));
const market = (c: WellCase, k: string, v: number | null): WellCase => {
  const m = { ...(c.econ?.market ?? {}) } as Record<string, number>;
  if (v == null) delete m[k];
  else m[k] = v;
  return { ...c, econ: { ...(c.econ ?? {}), market: m } };
};

/** The inputs that can be set across many wells. Money is US dollars, percentages fractions (the screen converts). */
export const BULK_FIELDS: BulkField[] = [
  { key: "category", group: "Category and interest", get: (c) => c.category, label: "Reserve category", kind: "category", apply: (c, v) => ({ ...c, category: (v as ResourceCategory) ?? c.category }) },
  { key: "wi", group: "Category and interest", get: (c) => c.wi, label: "Working interest", kind: "pct", apply: (c, v) => ({ ...c, wi: num(v) ?? c.wi }) },
  { key: "nri", group: "Category and interest", get: (c) => c.nri, label: "Net revenue interest", kind: "pct", apply: (c, v) => ({ ...c, nri: num(v) ?? c.nri }) },
  { key: "loeFixed", group: "Costs", get: (c) => c.loeFixed, label: "Fixed LOE per month", kind: "money", apply: (c, v) => ({ ...c, loeFixed: num(v) ?? 0 }) },
  { key: "loeVarBoe", group: "Costs", get: (c) => c.loeVarBoe, label: "Variable LOE per BOE", kind: "moneyRate", apply: (c, v) => ({ ...c, loeVarBoe: num(v) ?? 0 }) },
  {
    key: "overhead", group: "Costs", get: (c) => c.econ?.overheadPerMonth,
    label: "Overhead per month",
    kind: "money",
    apply: (c, v) => ({ ...c, econ: { ...(c.econ ?? {}), overheadPerMonth: num(v) } }),
  },
  { key: "aro", group: "Costs", get: (c) => c.econ?.aroUsd, label: "Plugging cost (8/8)", kind: "money", apply: (c, v) => ({ ...c, econ: { ...(c.econ ?? {}), aroUsd: num(v) } }) },
  { key: "oil_diff", group: "Market and taxes", get: (c) => c.econ?.market?.oil_diff, label: "Oil differential", kind: "moneyRate", apply: (c, v) => market(c, "oil_diff", num(v)) },
  { key: "gas_diff", group: "Market and taxes", get: (c) => c.econ?.market?.gas_diff, label: "Gas differential", kind: "moneyRate", apply: (c, v) => market(c, "gas_diff", num(v)) },
  { key: "sev_tax_oil_pct", group: "Market and taxes", get: (c) => c.econ?.market?.sev_tax_oil_pct, label: "Oil severance tax", kind: "pct", apply: (c, v) => market(c, "sev_tax_oil_pct", num(v)) },
  { key: "sev_tax_gas_pct", group: "Market and taxes", get: (c) => c.econ?.market?.sev_tax_gas_pct, label: "Gas severance tax", kind: "pct", apply: (c, v) => market(c, "sev_tax_gas_pct", num(v)) },
  {
    key: "dmin", group: "Forecast",
    label: "Terminal decline (oil and gas)",
    kind: "pct",
    apply: (c, v) => {
      const d = num(v);
      if (d == null) return c;
      if (!c.history.length && c.typeCurve)
        return { ...c, typeCurve: { oil: { ...c.typeCurve.oil, dmin: d }, gas: { ...c.typeCurve.gas, dmin: d } } };
      return { ...c, oilOverride: { ...(c.oilOverride ?? {}), dmin: d }, gasOverride: { ...(c.gasOverride ?? {}), dmin: d } };
    },
  },
  {
    key: "form", group: "Forecast", get: (c) => c.forecast?.form ?? "",
    label: "Decline shape for the fit",
    kind: "form",
    apply: (c, v) => ({ ...c, forecast: { ...(c.forecast ?? {}), form: (v || null) as ArpsForm | null } }),
  },
  {
    key: "delay", group: "Forecast",
    label: "Move first production and capital (months)",
    kind: "months",
    apply: (c, v) => {
      const n = Math.round(num(v) ?? 0);
      if (!n || c.history.length) return c;
      return {
        ...c,
        startMonth: c.startMonth ? addMonths(c.startMonth, n) : c.startMonth,
        capex: c.capex.map((x) => ({ ...x, month: x.month ? addMonths(x.month, n) : x.month })),
      };
    },
  },
  { key: "operator", group: "Location and lease", get: (c) => c.operator, label: "Operator", kind: "text", apply: (c, v) => ({ ...c, operator: String(v ?? "") }) },
  { key: "basin", group: "Location and lease", get: (c) => c.basin, label: "Basin", kind: "text", apply: (c, v) => ({ ...c, basin: String(v ?? "") }) },
  { key: "formation", group: "Location and lease", get: (c) => c.formation, label: "Formation", kind: "text", apply: (c, v) => ({ ...c, formation: String(v ?? "") }) },
  { key: "field", group: "Location and lease", get: (c) => c.field, label: "Field", kind: "text", apply: (c, v) => ({ ...c, field: String(v ?? "") }) },
  { key: "lease", group: "Location and lease", get: (c) => c.lease, label: "Lease", kind: "text", apply: (c, v) => ({ ...c, lease: String(v ?? "") }) },
  { key: "county", group: "Location and lease", get: (c) => c.county, label: "County", kind: "text", apply: (c, v) => ({ ...c, county: String(v ?? "") }) },
  { key: "state", group: "Location and lease", get: (c) => c.state, label: "State or province", kind: "text", apply: (c, v) => ({ ...c, state: String(v ?? "") }) },
  {
    key: "coordSystem", group: "Location and lease", label: "Coordinate system (EPSG code or name)", kind: "text",
    get: (c) => c.location?.system ?? "",
    apply: (c, v) => {
      const sys = findSystem(String(v ?? ""));
      return sys ? changeSystem(c, sys.id) : c;
    },
  },
  { key: "leaseEnd", group: "Location and lease", get: (c) => c.leaseEnd, label: "Lease ends", kind: "month", apply: (c, v) => ({ ...c, leaseEnd: v ? String(v) : null }) },
];

export function bulkEdit(book: Book, ids: string[], key: string, value: string | number | null): Book {
  return bulkEditMany(book, ids, { [key]: value });
}

/** Several inputs set across the chosen wells in one step, applied in the panel's order. Unknown keys are ignored. */
export function bulkEditMany(book: Book, ids: string[], changes: Record<string, string | number | null>): Book {
  const fields = BULK_FIELDS.filter((f) => Object.hasOwn(changes, f.key));
  if (!fields.length) return book;
  const pick = new Set(ids);
  return {
    ...book,
    cases: book.cases.map((c) => (pick.has(c.id) ? fields.reduce((w, f) => f.apply(w, changes[f.key] ?? null), c) : c)),
  };
}

/** What the chosen wells hold for a field now: one shared value, "mixed", or nothing to show. */
export function sharedValue(cases: WellCase[], key: string): { value: string | number | null } | "mixed" | null {
  const f = BULK_FIELDS.find((x) => x.key === key);
  if (!f?.get || !cases.length) return null;
  const vals = cases.map((c) => f.get?.(c) ?? null);
  const first = vals[0] ?? null;
  return vals.every((v) => v === first) ? { value: first } : "mixed";
}

/**
 * A new first-production month for a well not yet producing. Its investments move with it, keeping their spacing
 * (drilling two months before first production stays two months before), as a schedule move does.
 */
export function withStart(c: WellCase, start: string): Partial<WellCase> {
  const was = c.startMonth;
  if (!start || !was || c.history.some((h) => h.oil > 0 || h.gas > 0)) return { startMonth: start };
  const k = monthIndex(was.slice(0, 7), start.slice(0, 7));
  if (!k) return { startMonth: start };
  return { startMonth: start, capex: c.capex.map((x) => (x.month ? { ...x, month: addMonths(x.month.slice(0, 7), k) } : x)) };
}

/** A new well not yet drilled, on the book's first saved type curve (or a placeholder curve to edit). */
export function newWell(book: Book, name: string, category: ResourceCategory = "PUD"): WellCase {
  const tc = book.typeCurves?.at(-1);
  const start = addMonths(book.settings.asOf, 6);
  return {
    id: newId(),
    name: name || "New well",
    api: "",
    lease: "",
    operator: "",
    // A new well starts in the project's jurisdiction.
    ...(book.settings.jurisdiction?.country ? { country: book.settings.jurisdiction.country } : {}),
    ...(book.settings.jurisdiction?.state ? { state: book.settings.jurisdiction.state } : {}),
    category: RESOURCE_CATEGORIES.includes(category) ? category : "PUD",
    wi: 1,
    nri: 0.8,
    history: [],
    typeCurve: tc
      ? { ...tc.p50 }
      : { oil: { qi: 500, di: 0.8, b: 1, dmin: 0.07 }, gas: { qi: 1500, di: 0.8, b: 1, dmin: 0.07 } },
    typeCurveName: tc ? `${tc.name} (P50)` : null,
    startMonth: start,
    capex: [{ month: addMonths(start, -2), usd: 0 }],
    loeFixed: 0,
    loeVarBoe: 8,
    meta: category === "PUD" ? { bookedMonth: book.settings.asOf } : {},
    source: "Added by hand",
  };
}

/** A copy of a well with a new id (an offset location, say). */
export const copyWell = (c: WellCase): WellCase => ({ ...structuredClone(c), id: newId(), name: `${c.name} (copy)`, source: "Copied" });
