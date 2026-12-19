// Editing wells: change one input across many wells at once, add a new well, copy one, and edit history.
// Every change is to the book's inputs; the engine re-runs from them.
import { addMonths, type ArpsForm, RESOURCE_CATEGORIES, type ResourceCategory } from "./engine/engine.ts";
import { type Book, newId, type WellCase } from "./workbench.ts";

export type BulkKind = "category" | "num" | "pct" | "money" | "moneyRate" | "text" | "month" | "form" | "months";
export interface BulkField {
  key: string;
  label: string;
  kind: BulkKind;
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
  { key: "category", label: "Reserve category", kind: "category", apply: (c, v) => ({ ...c, category: (v as ResourceCategory) ?? c.category }) },
  { key: "wi", label: "Working interest", kind: "pct", apply: (c, v) => ({ ...c, wi: num(v) ?? c.wi }) },
  { key: "nri", label: "Net revenue interest", kind: "pct", apply: (c, v) => ({ ...c, nri: num(v) ?? c.nri }) },
  { key: "loeFixed", label: "Fixed LOE per month", kind: "money", apply: (c, v) => ({ ...c, loeFixed: num(v) ?? 0 }) },
  { key: "loeVarBoe", label: "Variable LOE per BOE", kind: "moneyRate", apply: (c, v) => ({ ...c, loeVarBoe: num(v) ?? 0 }) },
  {
    key: "overhead",
    label: "Overhead per month",
    kind: "money",
    apply: (c, v) => ({ ...c, econ: { ...(c.econ ?? {}), overheadPerMonth: num(v) } }),
  },
  { key: "aro", label: "Plugging cost (8/8)", kind: "money", apply: (c, v) => ({ ...c, econ: { ...(c.econ ?? {}), aroUsd: num(v) } }) },
  { key: "oil_diff", label: "Oil differential", kind: "moneyRate", apply: (c, v) => market(c, "oil_diff", num(v)) },
  { key: "gas_diff", label: "Gas differential", kind: "moneyRate", apply: (c, v) => market(c, "gas_diff", num(v)) },
  { key: "sev_tax_oil_pct", label: "Oil severance tax", kind: "pct", apply: (c, v) => market(c, "sev_tax_oil_pct", num(v)) },
  { key: "sev_tax_gas_pct", label: "Gas severance tax", kind: "pct", apply: (c, v) => market(c, "sev_tax_gas_pct", num(v)) },
  {
    key: "dmin",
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
    key: "form",
    label: "Decline shape for the fit",
    kind: "form",
    apply: (c, v) => ({ ...c, forecast: { ...(c.forecast ?? {}), form: (v || null) as ArpsForm | null } }),
  },
  {
    key: "delay",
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
  { key: "operator", label: "Operator", kind: "text", apply: (c, v) => ({ ...c, operator: String(v ?? "") }) },
  { key: "basin", label: "Basin", kind: "text", apply: (c, v) => ({ ...c, basin: String(v ?? "") }) },
  { key: "formation", label: "Formation", kind: "text", apply: (c, v) => ({ ...c, formation: String(v ?? "") }) },
  { key: "field", label: "Field", kind: "text", apply: (c, v) => ({ ...c, field: String(v ?? "") }) },
  { key: "lease", label: "Lease", kind: "text", apply: (c, v) => ({ ...c, lease: String(v ?? "") }) },
  { key: "leaseEnd", label: "Lease ends", kind: "month", apply: (c, v) => ({ ...c, leaseEnd: v ? String(v) : null }) },
];

export function bulkEdit(book: Book, ids: string[], key: string, value: string | number | null): Book {
  const f = BULK_FIELDS.find((x) => x.key === key);
  if (!f) return book;
  const pick = new Set(ids);
  return { ...book, cases: book.cases.map((c) => (pick.has(c.id) ? f.apply(c, value) : c)) };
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
