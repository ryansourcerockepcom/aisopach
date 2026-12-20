/**
 * Release 6: editing many wells as a table, and lookup tables.
 *
 * The table shows one row a well and one column an input; cells take typed values or a block pasted from Excel,
 * and a column can be set, added to, multiplied or changed by a percentage across the shown wells. Nothing changes
 * until the edits are saved, in one step.
 *
 * A lookup table (ARIES calls them lookups) picks inputs by what a well is: county, formation, operator and so on.
 * Each row matches wells on its key columns ("*" or blank matches anything; "Midland, Martin" matches either) and
 * sets its value columns. The first row a well matches wins. Applying shows every change before it is made.
 */
import { addMonths, type ArpsParams, RESOURCE_CATEGORIES } from "./engine/engine.ts";
import { type Display, priceFromDisplay, priceToDisplay, type PriceKind } from "./format.ts";
import { BULK_FIELDS, type BulkField } from "./wells.ts";
import type { Book, WellCase } from "./workbench.ts";
import { DEFAULT_SYSTEM, locate, placeLatLon, type WellLocation } from "./coords.ts";
import { type QualifierUse, resolveWell, SECTIONS } from "./qualifiers.ts";

export type Value = string | number | null;

const num = (v: Value) => (v == null || v === "" ? null : Number(v));

/** Set a decline parameter on the curve the well runs on: its type curve when not yet drilled, else its override. */
function curve(c: WellCase, stream: "oil" | "gas", key: keyof ArpsParams, v: number | null): WellCase {
  if (v == null) return c;
  if (!c.history.length && c.typeCurve) return { ...c, typeCurve: { ...c.typeCurve, [stream]: { ...c.typeCurve[stream], [key]: v } } };
  const k = stream === "oil" ? "oilOverride" : "gasOverride";
  return { ...c, [k]: { ...(c[k] ?? {}), [key]: v } };
}
const curveGet = (c: WellCase, stream: "oil" | "gas", key: keyof ArpsParams) =>
  (!c.history.length && c.typeCurve ? c.typeCurve[stream][key] : (stream === "oil" ? c.oilOverride : c.gasOverride)?.[key]) ?? null;

/** A well's location given in its own system: typing X or Y works the WGS84 point out again (coords.ts). */
const atLocation = (c: WellCase, patch: Partial<WellLocation>) =>
  locate(c, { ...(c.location ?? { system: DEFAULT_SYSTEM }), ...patch }).well;
const LOCATION_FIELDS: BulkField[] = [
  { key: "lat", group: "Location and lease", label: "Latitude (WGS84)", kind: "num", get: (c) => c.lat ?? null, apply: (c, v) => placeLatLon(c, { lat: num(v) }) },
  { key: "lon", group: "Location and lease", label: "Longitude (WGS84)", kind: "num", get: (c) => c.lon ?? null, apply: (c, v) => placeLatLon(c, { lon: num(v) }) },
  { key: "locX", group: "Location and lease", label: "Surface X (in its coordinate system)", kind: "num", get: (c) => c.location?.x ?? null, apply: (c, v) => atLocation(c, { x: num(v) }) },
  { key: "locY", group: "Location and lease", label: "Surface Y (in its coordinate system)", kind: "num", get: (c) => c.location?.y ?? null, apply: (c, v) => atLocation(c, { y: num(v) }) },
  { key: "bhX", group: "Location and lease", label: "Bottom hole X", kind: "num", get: (c) => c.location?.bhX ?? null, apply: (c, v) => atLocation(c, { bhX: num(v) }) },
  { key: "bhY", group: "Location and lease", label: "Bottom hole Y", kind: "num", get: (c) => c.location?.bhY ?? null, apply: (c, v) => atLocation(c, { bhY: num(v) }) },
  { key: "legal", group: "Location and lease", label: "Legal description (section-township-range, DLS…)", kind: "text", get: (c) => c.location?.legal ?? "", apply: (c, v) => ({ ...c, location: { ...(c.location ?? { system: DEFAULT_SYSTEM }), legal: String(v ?? "") } }) },
];

/** Inputs the table adds to the bulk-edit ones: name, ids, dates, decline, product interests, per-unit costs. */
const EXTRA: BulkField[] = [
  { key: "name", group: "Location and lease", label: "Well name", kind: "text", get: (c) => c.name, apply: (c, v) => (v ? { ...c, name: String(v) } : c) },
  { key: "api", group: "Location and lease", label: "API / UWI", kind: "text", get: (c) => c.api, apply: (c, v) => ({ ...c, api: String(v ?? "") }) },
  {
    key: "startMonth", group: "Forecast", label: "First production (not yet drilled)", kind: "month",
    get: (c) => (c.history.length ? null : (c.startMonth ?? null)),
    apply: (c, v) => (c.history.length || !v ? c : { ...c, startMonth: String(v) }),
  },
  { key: "oilQi", group: "Forecast", label: "Oil initial rate (bbl/d)", kind: "num", get: (c) => curveGet(c, "oil", "qi"), apply: (c, v) => curve(c, "oil", "qi", num(v)) },
  { key: "oilDi", group: "Forecast", label: "Oil initial decline", kind: "pct", get: (c) => curveGet(c, "oil", "di"), apply: (c, v) => curve(c, "oil", "di", num(v)) },
  { key: "oilB", group: "Forecast", label: "Oil b", kind: "num", get: (c) => curveGet(c, "oil", "b"), apply: (c, v) => curve(c, "oil", "b", num(v)) },
  { key: "gasQi", group: "Forecast", label: "Gas initial rate (mcf/d)", kind: "num", get: (c) => curveGet(c, "gas", "qi"), apply: (c, v) => curve(c, "gas", "qi", num(v)) },
  { key: "gasDi", group: "Forecast", label: "Gas initial decline", kind: "pct", get: (c) => curveGet(c, "gas", "di"), apply: (c, v) => curve(c, "gas", "di", num(v)) },
  { key: "gasB", group: "Forecast", label: "Gas b", kind: "num", get: (c) => curveGet(c, "gas", "b"), apply: (c, v) => curve(c, "gas", "b", num(v)) },
  { key: "nriGas", group: "Category and interest", label: "Gas revenue interest", kind: "pct", get: (c) => c.nriGas ?? null, apply: (c, v) => ({ ...c, nriGas: num(v) }) },
  {
    key: "loeOilBbl", group: "Costs", label: "LOE per bbl oil", kind: "moneyRate", get: (c) => c.econ?.loeOilBbl ?? null,
    apply: (c, v) => ({ ...c, econ: { ...(c.econ ?? {}), loeOilBbl: num(v) ?? undefined } }),
  },
  {
    key: "capexTotal", group: "Costs", label: "Capital, gross (scales every line)", kind: "money",
    get: (c) => (c.capex.length ? c.capex.reduce((a, k) => a + k.usd, 0) : null),
    apply: (c, v) => {
      const n = num(v);
      if (n == null || !c.capex.length) return c;
      const now = c.capex.reduce((a, k) => a + k.usd, 0);
      if (now === 0) return { ...c, capex: c.capex.map((k, i) => ({ ...k, usd: i === 0 ? n : 0 })) };
      return { ...c, capex: c.capex.map((k) => ({ ...k, usd: (k.usd * n) / now })) };
    },
  },
  ...LOCATION_FIELDS,
];

/** Every column the table can show: the bulk-edit inputs that can be read back, then the extras. */
export const GRID_FIELDS: BulkField[] = [
  ...EXTRA.slice(0, 2),
  ...BULK_FIELDS.map((f) => (f.key === "dmin" ? { ...f, get: (c: WellCase) => curveGet(c, "oil", "dmin") } : f)).filter((f) => f.get),
  ...EXTRA.slice(2),
];
export const fieldOf = (key: string) => GRID_FIELDS.find((f) => f.key === key);
export const DEFAULT_COLUMNS = ["category", "wi", "nri", "loeFixed", "loeVarBoe", "oil_diff", "gas_diff", "oilQi", "startMonth"];

const rateKind = (key: string): PriceKind => (key === "gas_diff" ? "per_mmbtu" : key === "loeVarBoe" ? "per_boe" : "per_bbl");
export const isNumeric = (f: BulkField) => f.kind === "num" || f.kind === "pct" || f.kind === "money" || f.kind === "moneyRate" || f.kind === "months";

/** A stored value as the evaluator types it: percentages as 0-100, money in their currency, prices in their units. */
export function toDisplay(f: BulkField, v: Value, d: Display): Value {
  if (v == null || v === "" || typeof v === "string") return v;
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  if (f.kind === "pct") return r(v * 100);
  if (f.kind === "money") return r(v * d.perUsd);
  if (f.kind === "moneyRate") return r(priceToDisplay(rateKind(f.key), v, d));
  return v;
}

/** Text typed or pasted, back to the stored value; null for blank; undefined when it cannot be read. */
export function fromText(f: BulkField, text: string, d: Display): Value | undefined {
  const t = text.trim();
  if (t === "") return null;
  if (f.kind === "category") {
    const k = t.toUpperCase();
    return (RESOURCE_CATEGORIES as readonly string[]).includes(k) ? k : undefined;
  }
  if (f.kind === "month") {
    const m = /^(\d{4})[-/](\d{1,2})/.exec(t) ?? /^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4})$/.exec(t);
    if (!m) return undefined;
    const [y, mo] = m[1]!.length === 4 ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
    const n = Number(mo);
    return n >= 1 && n <= 12 ? `${y}-${String(n).padStart(2, "0")}` : undefined;
  }
  if (f.kind === "text" || f.kind === "form") return t;
  const n = Number(t.replace(/[$,%\s]/g, "").replace(/^\((.*)\)$/, "-$1"));
  if (!Number.isFinite(n)) return undefined;
  if (f.kind === "pct") return n / 100;
  if (f.kind === "money") return n / (d.perUsd > 0 ? d.perUsd : 1);
  if (f.kind === "moneyRate") return priceFromDisplay(rateKind(f.key), n, d);
  return n;
}

/** A block copied from Excel (tabs) or a CSV, as rows of cells. */
export function parsePaste(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const tab = lines.some((l) => l.includes("\t"));
  return lines.map((l) => (tab ? l.split("\t") : splitCsv(l)));
}
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Pending edits: well id, then column key, to the stored value. */
export type Edits = Record<string, Record<string, Value>>;

/** A pasted block laid over the table from one cell: right across the columns shown, down the wells shown. */
export function pasteEdits(
  block: string[][],
  wellIds: string[],
  columns: string[],
  at: { row: number; col: number },
  d: Display,
): { edits: Edits; skipped: number } {
  const edits: Edits = {};
  let skipped = 0;
  block.forEach((cells, i) => {
    const id = wellIds[at.row + i];
    if (!id) return;
    cells.forEach((text, j) => {
      const key = columns[at.col + j];
      const f = key ? fieldOf(key) : undefined;
      if (!f) return;
      const v = fromText(f, text, d);
      if (v === undefined) skipped++;
      else (edits[id] ??= {})[key!] = v;
    });
  });
  return { edits, skipped };
}

export type ColumnOp = "set" | "add" | "mul" | "pct";
export const OP_LABEL: Record<ColumnOp, string> = { set: "Set to", add: "Add", mul: "Multiply by", pct: "Change by %" };

/** One column changed across wells. `n` for set and add is in stored units; the screen converts what is typed. */
export function columnEdits(wells: WellCase[], key: string, op: ColumnOp, n: Value, pending: Edits = {}): Edits {
  const f = fieldOf(key);
  if (!f) return {};
  const out: Edits = {};
  for (const c of wells) {
    const now = Object.hasOwn(pending[c.id] ?? {}, key) ? pending[c.id]![key] : (f.get?.(c) ?? null);
    let v: Value;
    if (op === "set") v = n;
    else if (f.kind === "month") {
      // A month column moves by a number of months; other operations do not apply.
      if (op !== "add" || typeof now !== "string" || !now || typeof n !== "number") continue;
      v = addMonths(now, Math.round(n));
    } else {
      if (typeof now !== "number" || typeof n !== "number") continue;
      v = op === "add" ? now + n : op === "mul" ? now * n : now * (1 + n / 100);
    }
    (out[c.id] ??= {})[key] = v;
  }
  return out;
}

export const mergeEdits = (a: Edits, b: Edits): Edits => {
  const out: Edits = { ...a };
  for (const [id, row] of Object.entries(b)) out[id] = { ...(out[id] ?? {}), ...row };
  return out;
};

/** Drop edits that leave a value as it is. */
export function realEdits(book: Book, edits: Edits): Edits {
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const out: Edits = {};
  for (const [id, row] of Object.entries(edits)) {
    const c = byId.get(id);
    if (!c) continue;
    for (const [k, v] of Object.entries(row)) {
      const now = fieldOf(k)?.get?.(c) ?? null;
      const same = typeof now === "number" && typeof v === "number" ? Math.abs(now - v) < 1e-9 : (now ?? "") === (v ?? "");
      if (!same) (out[id] ??= {})[k] = v;
    }
  }
  return out;
}

export const editCount = (e: Edits) => Object.values(e).reduce((a, r) => a + Object.keys(r).length, 0);

/** The book with the edits made, column by column in the table's order. */
export function applyEdits(book: Book, edits: Edits): Book {
  return {
    ...book,
    cases: book.cases.map((c) => {
      const row = edits[c.id];
      if (!row) return c;
      return GRID_FIELDS.filter((f) => Object.hasOwn(row, f.key)).reduce((w, f) => f.apply(w, row[f.key] ?? null), c);
    }),
  };
}

// ---------- lookup tables ----------

export type LookupKey = "county" | "state" | "country" | "basin" | "formation" | "operator" | "field" | "lease" | "category" | "interest";
export const LOOKUP_KEYS: [LookupKey, string][] = [
  ["county", "County"],
  ["state", "State or province"],
  ["country", "Country"],
  ["basin", "Basin"],
  ["formation", "Formation"],
  ["operator", "Operator"],
  ["field", "Field"],
  ["lease", "Lease"],
  ["category", "Reserve category"],
  ["interest", "Interest (wi, royalty, orri)"],
];
const keyValue = (c: WellCase, k: LookupKey): string => (k === "interest" ? (c.interest ?? "wi") : String(c[k] ?? ""));

export interface LookupRow {
  match: Partial<Record<LookupKey, string>>;
  /** Stored values by column key; a missing or null cell leaves the well's value alone. */
  values: Record<string, Value>;
}
export interface Lookup {
  id: string;
  name: string;
  keys: LookupKey[];
  /** The inputs the table sets (GRID_FIELDS keys). */
  targets: string[];
  rows: LookupRow[];
}

/** Does one cell match the well's value: blank or "*" is anything; a comma list is any of them; "Mid*" is a prefix. */
export function cellMatches(cell: string | undefined, value: string): boolean {
  const t = (cell ?? "").trim();
  if (t === "" || t === "*") return true;
  const v = value.trim().toLowerCase();
  return t
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .some((x) => (x.endsWith("*") ? v.startsWith(x.slice(0, -1)) : x === v));
}

/** The first row the well matches, or -1. */
export function matchRow(l: Lookup, c: WellCase): number {
  return l.rows.findIndex((r) => l.keys.every((k) => cellMatches(r.match[k], keyValue(c, k))));
}

export interface LookupChange {
  wellId: string;
  wellName: string;
  row: number;
  key: string;
  from: Value;
  to: Value;
}

/** What applying the table would change, well by well; wells that match no row are left alone. */
export function lookupChanges(book: Book, l: Lookup, ids?: Iterable<string>): { changes: LookupChange[]; unmatched: string[] } {
  const only = ids ? new Set(ids) : null;
  const changes: LookupChange[] = [];
  const unmatched: string[] = [];
  for (const c of book.cases) {
    if (only && !only.has(c.id)) continue;
    const i = matchRow(l, c);
    if (i < 0) {
      unmatched.push(c.name);
      continue;
    }
    const row = l.rows[i]!;
    for (const key of l.targets) {
      const to = row.values[key];
      if (to == null || to === "") continue;
      const from = fieldOf(key)?.get?.(c) ?? null;
      const same = typeof from === "number" && typeof to === "number" ? Math.abs(from - to) < 1e-9 : from === to;
      if (!same) changes.push({ wellId: c.id, wellName: c.name, row: i, key, from, to });
    }
  }
  return { changes, unmatched };
}

export const changesToEdits = (cs: LookupChange[]): Edits => {
  const e: Edits = {};
  for (const x of cs) (e[x.wellId] ??= {})[x.key] = x.to;
  return e;
};

/**
 * A lookup from a pasted table: the header row names key columns (County, Formation…) and input columns (by label
 * or key, e.g. "Fixed LOE per month" or loeFixed); each row after it is a row of the table.
 */
export function lookupFromPaste(name: string, text: string, d: Display, id: string): { lookup: Lookup; unknown: string[] } | null {
  const rows = parsePaste(text).filter((r) => r.some((x) => x.trim()));
  if (rows.length < 2) return null;
  const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const head = rows[0]!;
  const keys: LookupKey[] = [];
  const targets: string[] = [];
  const cols: ({ kind: "key"; k: LookupKey } | { kind: "val"; f: BulkField } | null)[] = [];
  const unknown: string[] = [];
  for (const h of head) {
    const n = norm(h);
    const k = LOOKUP_KEYS.find(([key, label]) => norm(key) === n || norm(label) === n || norm(label.split(" ")[0]!) === n)?.[0];
    if (k) {
      keys.push(k);
      cols.push({ kind: "key", k });
      continue;
    }
    const f = GRID_FIELDS.find((x) => norm(x.key) === n || norm(x.label) === n);
    if (f) {
      targets.push(f.key);
      cols.push({ kind: "val", f });
    } else {
      if (h.trim()) unknown.push(h.trim());
      cols.push(null);
    }
  }
  if (!targets.length) return null;
  const body: LookupRow[] = rows.slice(1).map((cells) => {
    const r: LookupRow = { match: {}, values: {} };
    cells.forEach((t, j) => {
      const col = cols[j];
      if (!col) return;
      if (col.kind === "key") r.match[col.k] = t.trim();
      else {
        const v = fromText(col.f, t, d);
        if (v !== undefined && v !== null) r.values[col.f.key] = v;
      }
    });
    return r;
  });
  return { lookup: { id, name, keys, targets, rows: body }, unknown };
}

// ---------- Global Editor extras: copy from a case or a version, find and replace, text case, formula columns ----------

/** Each well takes another case's values for the columns given (PHDWin's Copy From Case). */
export function copyFromCase(wells: WellCase[], source: WellCase, keys: string[]): Edits {
  const out: Edits = {};
  for (const c of wells) {
    if (c.id === source.id) continue;
    for (const k of keys) {
      const f = fieldOf(k);
      if (f?.get) (out[c.id] ??= {})[k] = f.get(source) ?? null;
    }
  }
  return out;
}

/** Each well takes its own version's values for the columns given (copy a qualifier into the base, F3 to F5 in PHDWin). */
export function copyFromVersion(wells: WellCase[], version: string, keys: string[]): Edits {
  const use: QualifierUse = { names: [version], use: Object.fromEntries(SECTIONS.map((s) => [s, [version]])) };
  const out: Edits = {};
  for (const c of wells) {
    if (!c.versions?.[version]) continue;
    const v = resolveWell(c, use);
    for (const k of keys) {
      const f = fieldOf(k);
      if (f?.get) (out[c.id] ??= {})[k] = f.get(v) ?? null;
    }
  }
  return out;
}

export interface FindOpts {
  matchCase?: boolean;
  /** The whole cell must match, not part of it. */
  whole?: boolean;
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Find and replace in the text columns given (numbers are matched as the whole cell). */
export function findReplaceEdits(wells: WellCase[], keys: string[], find: string, replace: string, o: FindOpts = {}, pending: Edits = {}): Edits {
  if (!find) return {};
  const out: Edits = {};
  const re = new RegExp(o.whole ? `^${escapeRe(find)}$` : escapeRe(find), o.matchCase ? "g" : "gi");
  for (const c of wells) {
    for (const k of keys) {
      const f = fieldOf(k);
      if (!f?.get) continue;
      const now = Object.hasOwn(pending[c.id] ?? {}, k) ? pending[c.id]![k] : (f.get(c) ?? null);
      if (now == null || now === "") continue;
      if (isNumeric(f)) {
        if (typeof now === "number" && String(now) === find.trim() && replace.trim() !== "" && Number.isFinite(Number(replace))) (out[c.id] ??= {})[k] = Number(replace);
        continue;
      }
      const s = String(now);
      re.lastIndex = 0;
      if (!re.test(s)) continue;
      re.lastIndex = 0;
      (out[c.id] ??= {})[k] = s.replace(re, replace);
    }
  }
  return out;
}

export type TextCase = "upper" | "lower" | "title";
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s\-/#(])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());

/** Change the case of a text column (PHDWin's Text Case: upper, lower, title). */
export function textCaseEdits(wells: WellCase[], key: string, mode: TextCase, pending: Edits = {}): Edits {
  const f = fieldOf(key);
  if (!f?.get || isNumeric(f)) return {};
  const out: Edits = {};
  for (const c of wells) {
    const now = Object.hasOwn(pending[c.id] ?? {}, key) ? pending[c.id]![key] : (f.get(c) ?? null);
    if (typeof now !== "string" || !now) continue;
    const v = mode === "upper" ? now.toUpperCase() : mode === "lower" ? now.toLowerCase() : titleCase(now);
    if (v !== now) (out[c.id] ??= {})[key] = v;
  }
  return out;
}

/**
 * A formula column: `[wi] * 0.75`, `nri / wi`, `max(loeFixed, 1500)`. Names are column keys; + - * / ^, brackets,
 * min, max, abs and round work. Wells where a name used is blank are left alone. Numbers are in stored units.
 */
export function formulaEdits(wells: WellCase[], key: string, expr: string, pending: Edits = {}): { edits: Edits; error: string | null } {
  const f = fieldOf(key);
  if (!f || !isNumeric(f)) return { edits: {}, error: "Pick a number column for the result." };
  let ast: Node;
  try {
    ast = parseFormula(expr);
  } catch (e) {
    return { edits: {}, error: e instanceof Error ? e.message : String(e) };
  }
  for (const n of namesIn(ast)) if (!fieldOf(n)) return { edits: {}, error: `No column called ${n}.` };
  const out: Edits = {};
  for (const c of wells) {
    const val = (k: string) => {
      const g = fieldOf(k)!;
      const v = Object.hasOwn(pending[c.id] ?? {}, k) ? pending[c.id]![k] : (g.get?.(c) ?? null);
      return typeof v === "number" ? v : null;
    };
    const r = evalNode(ast, val);
    if (r != null && Number.isFinite(r)) (out[c.id] ??= {})[key] = r;
  }
  return { edits: out, error: null };
}

type Node = { n: number } | { id: string } | { op: string; a: Node; b: Node } | { neg: Node } | { fn: string; args: Node[] };
const FNS: Record<string, (xs: number[]) => number> = {
  min: (xs) => Math.min(...xs),
  max: (xs) => Math.max(...xs),
  abs: (xs) => Math.abs(xs[0]!),
  round: (xs) => {
    const p = 10 ** (xs[1] ?? 0);
    return Math.round(xs[0]! * p) / p;
  },
};
function parseFormula(src: string): Node {
  const toks = src.match(/\s*(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|\[[^\]]+\]|[A-Za-z_][\w]*|[-+*/^(),])/gy);
  if (!toks || toks.join("").replace(/\s/g, "") !== src.replace(/\s/g, "")) throw new Error("The formula has a character it can't read.");
  const t = toks.map((x) => x.trim());
  let i = 0;
  const peek = () => t[i];
  const take = (want?: string) => {
    const x = t[i++];
    if (want && x !== want) throw new Error(`Expected ${want} in the formula.`);
    if (x === undefined) throw new Error("The formula ends too soon.");
    return x;
  };
  const atom = (): Node => {
    const x = take();
    if (x === "(") {
      const e = sum();
      take(")");
      return e;
    }
    if (x === "-") return { neg: atom() };
    if (/^[\d.]/.test(x)) return { n: Number(x) };
    if (x.startsWith("[")) return { id: x.slice(1, -1).trim() };
    if (/^[A-Za-z_]/.test(x)) {
      if (peek() === "(" && FNS[x.toLowerCase()]) {
        take("(");
        const args = [sum()];
        while (peek() === ",") {
          take(",");
          args.push(sum());
        }
        take(")");
        return { fn: x.toLowerCase(), args };
      }
      return { id: x };
    }
    throw new Error(`Unexpected ${x} in the formula.`);
  };
  const power = (): Node => {
    const a = atom();
    return peek() === "^" ? (take(), { op: "^", a, b: power() }) : a;
  };
  const prod = (): Node => {
    let a = power();
    while (peek() === "*" || peek() === "/") a = { op: take(), a, b: power() };
    return a;
  };
  const sum = (): Node => {
    let a = prod();
    while (peek() === "+" || peek() === "-") a = { op: take(), a, b: prod() };
    return a;
  };
  const e = sum();
  if (i < t.length) throw new Error(`Unexpected ${t[i]} in the formula.`);
  return e;
}
function namesIn(n: Node): string[] {
  if ("id" in n) return [n.id];
  if ("op" in n) return [...namesIn(n.a), ...namesIn(n.b)];
  if ("neg" in n) return namesIn(n.neg);
  if ("fn" in n) return n.args.flatMap(namesIn);
  return [];
}
function evalNode(n: Node, val: (k: string) => number | null): number | null {
  if ("n" in n) return n.n;
  if ("id" in n) return val(n.id);
  if ("neg" in n) {
    const v = evalNode(n.neg, val);
    return v == null ? null : -v;
  }
  if ("fn" in n) {
    const xs = n.args.map((a) => evalNode(a, val));
    return xs.some((x) => x == null) ? null : FNS[n.fn]!(xs as number[]);
  }
  const a = evalNode(n.a, val);
  const b = evalNode(n.b, val);
  if (a == null || b == null) return null;
  switch (n.op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? null : a / b;
    default:
      return a ** b;
  }
}
