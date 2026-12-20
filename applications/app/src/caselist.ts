// The case list as PHDWin keeps it: sorts that group the wells into a tree with counts and totals, nested
// "all of" / "any of" filters (with built-in ones such as Proved Only), search with options, bookmarks, and the
// saved sorts, filters and views a project keeps. Pure functions here; Cases.tsx draws them.
import { PROVED } from "./engine/engine.ts";
import { type Book, type CaseRun, isCostFree, type WellCase } from "./workbench.ts";
import { UNIT_SHORT } from "./units.ts";

export type FieldKind = "text" | "num" | "money" | "pct" | "month";
export interface ListField {
  key: string;
  label: string;
  kind: FieldKind;
  get: (c: WellCase, r: CaseRun | undefined) => string | number | null;
}

const lastMonth = (r: CaseRun | undefined) => r?.econ?.lastMonth ?? null;
/** Commercial when the well earns money over its life, as PHDWin's status bar has it. */
export const isCommercial = (r: CaseRun | undefined) => !!r?.econ && r.econ.netCf > 0 && r.econ.lifeMonths > 0;

export const LIST_FIELDS: ListField[] = [
  { key: "name", label: "Name", kind: "text", get: (c) => c.name },
  { key: "api", label: "API / UWI", kind: "text", get: (c) => c.api || null },
  { key: "field", label: "Field", kind: "text", get: (c) => c.field || null },
  { key: "lease", label: "Lease", kind: "text", get: (c) => c.lease || null },
  { key: "operator", label: "Operator", kind: "text", get: (c) => c.operator || null },
  { key: "county", label: "County", kind: "text", get: (c) => c.county || null },
  { key: "state", label: "State or province", kind: "text", get: (c) => c.state || null },
  { key: "basin", label: "Basin", kind: "text", get: (c) => c.basin || null },
  { key: "formation", label: "Reservoir (formation)", kind: "text", get: (c) => c.formation || null },
  { key: "category", label: "Category", kind: "text", get: (c) => c.category },
  { key: "subcategory", label: "Subcategory", kind: "text", get: (c) => c.subcategory || null },
  { key: "proved", label: "Proved or not", kind: "text", get: (c) => (PROVED.includes(c.category as never) ? "Proved" : "Not proved") },
  { key: "interest", label: "Interest type", kind: "text", get: (c) => (isCostFree(c) ? (c.interest === "orri" ? "ORRI" : "Royalty") : "Working interest") },
  { key: "status", label: "Commercial or not", kind: "text", get: (_c, r) => (r?.error ? "Not run" : isCommercial(r) ? "Commercial" : "Non-economic") },
  { key: "type", label: "Case type", kind: "text", get: (c) => (c.unit ? UNIT_SHORT[c.unit.type] : c.zone ? "Behind-pipe zone" : c.history.length ? "Producing" : "Undeveloped") },
  { key: "typeCurve", label: "Type curve", kind: "text", get: (c) => c.typeCurveName || null },
  { key: "wi", label: "Working interest", kind: "pct", get: (c) => c.wi },
  { key: "nri", label: "Revenue interest", kind: "pct", get: (c) => c.nri },
  { key: "pv10", label: "PV10", kind: "money", get: (_c, r) => r?.econ?.pv["10"] ?? null },
  { key: "netCf", label: "Undiscounted cash flow", kind: "money", get: (_c, r) => r?.econ?.netCf ?? null },
  { key: "netBoe", label: "Net BOE", kind: "num", get: (_c, r) => r?.econ?.net.boe ?? null },
  { key: "netOil", label: "Net oil", kind: "num", get: (_c, r) => r?.econ?.net.oil ?? null },
  { key: "netGas", label: "Net gas", kind: "num", get: (_c, r) => r?.econ?.net.gas ?? null },
  { key: "irr", label: "IRR", kind: "pct", get: (_c, r) => r?.econ?.irr ?? null },
  { key: "life", label: "Life, months", kind: "num", get: (_c, r) => r?.econ?.lifeMonths ?? null },
  { key: "ecl", label: "Economic limit", kind: "month", get: (_c, r) => lastMonth(r) },
  { key: "history", label: "Months of history", kind: "num", get: (c) => c.history.length },
  { key: "start", label: "First production", kind: "month", get: (c) => c.history[0]?.month ?? c.startMonth ?? null },
  { key: "capex", label: "Capital, 8/8", kind: "money", get: (c) => c.capex.reduce((a, k) => a + k.usd * (k.mult ?? 1), 0) },
];
export const fieldOf = (key: string) => LIST_FIELDS.find((f) => f.key === key);

// ---------- sorts ----------

export interface SortLevel {
  key: string;
  dir: "asc" | "desc";
  /** Make a level of the tree from this field (group headers with counts and totals). */
  group?: boolean;
}
export interface SavedSort {
  id: string;
  name: string;
  levels: SortLevel[];
  /** Totals shown on each group header. */
  sums?: string[];
}

const cmp = (a: string | number | null, b: string | number | null) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
};

export function sortCases(cases: WellCase[], runs: Map<string, CaseRun>, levels: SortLevel[]): WellCase[] {
  if (!levels.length) return cases;
  const fs = levels.map((l) => ({ f: fieldOf(l.key), d: l.dir === "desc" ? -1 : 1 }));
  return [...cases].sort((x, y) => {
    for (const { f, d } of fs) {
      if (!f) continue;
      const v = cmp(f.get(x, runs.get(x.id)), f.get(y, runs.get(y.id)));
      if (v) return d * v;
    }
    return 0;
  });
}

export interface GroupNode {
  /** "field=Spraberry|category=PDP": stable, for open/closed state. */
  id: string;
  label: string;
  depth: number;
  count: number;
  sums: Record<string, number>;
  children: GroupNode[];
  cases: WellCase[];
}

/** The sorted wells as a tree: one level for each grouped sort field, wells at the leaves. */
export function groupCases(cases: WellCase[], runs: Map<string, CaseRun>, sort: Pick<SavedSort, "levels" | "sums">): GroupNode {
  const sorted = sortCases(cases, runs, sort.levels);
  const groupKeys = sort.levels.filter((l) => l.group).map((l) => l.key);
  const sums = sort.sums ?? ["pv10"];
  const total = (xs: WellCase[]) => {
    const out: Record<string, number> = {};
    for (const k of sums) {
      const f = fieldOf(k);
      if (!f) continue;
      out[k] = xs.reduce((a, c) => a + (Number(f.get(c, runs.get(c.id))) || 0), 0);
    }
    return out;
  };
  const build = (xs: WellCase[], depth: number, prefix: string, label: string): GroupNode => {
    const key = groupKeys[depth];
    const node: GroupNode = { id: prefix || "all", label, depth, count: xs.length, sums: total(xs), children: [], cases: [] };
    if (!key) {
      node.cases = xs;
      return node;
    }
    const f = fieldOf(key);
    const buckets = new Map<string, WellCase[]>();
    for (const c of xs) {
      const v = f?.get(c, runs.get(c.id));
      const k = v == null || v === "" ? `(no ${(f?.label ?? "value").toLowerCase()})` : f?.kind === "pct" ? `${Math.round(Number(v) * 1000) / 10}%` : String(v);
      const arr = buckets.get(k) ?? [];
      arr.push(c);
      buckets.set(k, arr);
    }
    for (const [k, list] of buckets) node.children.push(build(list, depth + 1, `${prefix}|${key}=${k}`, k));
    return node;
  };
  return build(sorted, 0, "", "All cases");
}

/** The wells in tree order (what Previous and Next step through). */
export function flatten(n: GroupNode, closed: Set<string> = new Set()): WellCase[] {
  if (closed.has(n.id)) return [];
  return [...n.cases, ...n.children.flatMap((c) => flatten(c, closed))];
}

// ---------- filters ----------

export type Op = "is" | "isNot" | "contains" | "notContains" | "startsWith" | "lt" | "lte" | "gt" | "gte" | "blank" | "notBlank";
export const OP_LABEL: Record<Op, string> = {
  is: "is",
  isNot: "is not",
  contains: "contains",
  notContains: "does not contain",
  startsWith: "starts with",
  lt: "is less than",
  lte: "is at most",
  gt: "is more than",
  gte: "is at least",
  blank: "is blank",
  notBlank: "is not blank",
};
export interface Rule {
  key: string;
  op: Op;
  value?: string;
}
export interface RuleGroup {
  /** "all": every rule must hold. "any": one is enough. */
  join: "all" | "any";
  rules: (Rule | RuleGroup)[];
}
export interface SavedFilter {
  id: string;
  name: string;
  where: RuleGroup;
  builtIn?: boolean;
}
export const isGroup = (x: Rule | RuleGroup): x is RuleGroup => Array.isArray((x as RuleGroup).rules);

export const BUILTIN_FILTERS: SavedFilter[] = [
  { id: "b:proved", name: "Proved only", builtIn: true, where: { join: "all", rules: [{ key: "proved", op: "is", value: "Proved" }] } },
  { id: "b:pdp", name: "Proved, producing", builtIn: true, where: { join: "all", rules: [{ key: "category", op: "is", value: "PDP" }] } },
  { id: "b:pud", name: "Proved, undeveloped", builtIn: true, where: { join: "all", rules: [{ key: "category", op: "is", value: "PUD" }] } },
  { id: "b:econ", name: "Commercial", builtIn: true, where: { join: "all", rules: [{ key: "status", op: "is", value: "Commercial" }] } },
  { id: "b:nonecon", name: "Non-economic", builtIn: true, where: { join: "all", rules: [{ key: "status", op: "isNot", value: "Commercial" }] } },
  { id: "b:nohist", name: "No production history", builtIn: true, where: { join: "all", rules: [{ key: "history", op: "lte", value: "0" }] } },
];

function test1(r: Rule, c: WellCase, run: CaseRun | undefined): boolean {
  const f = fieldOf(r.key);
  if (!f) return true;
  const v = f.get(c, run);
  const blank = v == null || v === "";
  if (r.op === "blank") return blank;
  if (r.op === "notBlank") return !blank;
  const want = (r.value ?? "").trim();
  if (f.kind !== "text" && f.kind !== "month") {
    const n = Number(v);
    let w = Number(want.replace(/[%,$\s]/g, ""));
    if (f.kind === "pct" && /%/.test(want)) w /= 100;
    if (blank || !Number.isFinite(w)) return r.op === "isNot";
    switch (r.op) {
      case "is":
        return Math.abs(n - w) < 1e-9;
      case "isNot":
        return Math.abs(n - w) >= 1e-9;
      case "lt":
        return n < w;
      case "lte":
        return n <= w;
      case "gt":
        return n > w;
      case "gte":
        return n >= w;
      default:
        return String(v).includes(want);
    }
  }
  const s = String(v ?? "").toLowerCase();
  const w = want.toLowerCase();
  switch (r.op) {
    case "is":
      return s === w;
    case "isNot":
      return s !== w;
    case "contains":
      return s.includes(w);
    case "notContains":
      return !s.includes(w);
    case "startsWith":
      return s.startsWith(w);
    case "lt":
      return s < w;
    case "lte":
      return s <= w;
    case "gt":
      return s > w;
    case "gte":
      return s >= w;
    default:
      return true;
  }
}

export function matches(g: RuleGroup, c: WellCase, run: CaseRun | undefined): boolean {
  if (!g.rules.length) return true;
  const one = (x: Rule | RuleGroup) => (isGroup(x) ? matches(x, c, run) : test1(x, c, run));
  return g.join === "any" ? g.rules.some(one) : g.rules.every(one);
}

// ---------- search ----------

export interface SearchOpts {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  /** Field keys to look in (empty: name, API, field, lease, operator and category). */
  columns?: string[];
}
const SEARCH_DEFAULT = ["name", "api", "field", "lease", "operator", "category"];
export function searchHit(c: WellCase, run: CaseRun | undefined, q: string, o: SearchOpts = {}): boolean {
  const query = q.trim();
  if (!query) return true;
  const keys = o.columns?.length ? o.columns : SEARCH_DEFAULT;
  const norm = (s: string) => (o.caseSensitive ? s : s.toLowerCase());
  const needle = norm(query);
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = o.wholeWord ? new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u") : null;
  return keys.some((k) => {
    const v = fieldOf(k)?.get(c, run);
    if (v == null) return false;
    const s = norm(String(v));
    return re ? re.test(s) : s.includes(needle);
  });
}

// ---------- what the project keeps ----------

/** A saved view of the case list: the sort, filter and search it opens with (PHDWin's Save View). */
export interface SavedView {
  id: string;
  name: string;
  sortId: string | null;
  filterId: string | null;
  favorite?: boolean;
  /** The screen layout (PHDWin's views): how many graphs, and whether the case list shows. */
  layout?: ViewLayout | null;
  builtIn?: boolean;
}
export interface ViewLayout {
  graphs: "four" | "one" | "none";
  list: boolean;
}
/** PHDWin's four built-in views, which can't be changed: Standard, A & D, Laptop and Blank. */
export const BUILTIN_VIEWS: SavedView[] = [
  { id: "v:standard", name: "Standard (list, forms, four graphs)", sortId: null, filterId: null, builtIn: true, layout: { graphs: "four", list: true } },
  { id: "v:ad", name: "A & D (list, forms, one graph)", sortId: null, filterId: null, builtIn: true, layout: { graphs: "one", list: true } },
  { id: "v:laptop", name: "Laptop (forms full width, no graph)", sortId: null, filterId: null, builtIn: true, layout: { graphs: "none", list: false } },
  { id: "v:blank", name: "Blank (case list and forms only)", sortId: null, filterId: null, builtIn: true, layout: { graphs: "none", list: true } },
];
/** Views as a file to share, and read back (new ids; names that clash get "(imported)"). */
export const viewsFile = (views: SavedView[]) => JSON.stringify({ kind: "aisopach-views", views: views.filter((v) => !v.builtIn) }, null, 1);
export function readViews(text: string, have: SavedView[]): SavedView[] {
  const j = JSON.parse(text) as { kind?: string; views?: SavedView[] };
  if (j.kind !== "aisopach-views" || !Array.isArray(j.views)) throw new Error("not a views file");
  const names = new Set(have.map((v) => v.name));
  return j.views
    .filter((v) => v && typeof v.name === "string")
    .map((v) => ({ ...v, id: Math.random().toString(36).slice(2, 9), favorite: false, builtIn: false, name: names.has(v.name) ? `${v.name} (imported)` : v.name }));
}
export interface CaseListState {
  sorts?: SavedSort[];
  filters?: SavedFilter[];
  views?: SavedView[];
  sortId?: string | null;
  filterId?: string | null;
  /** Bookmarked wells, in the order they were marked (F9). */
  bookmarks?: string[];
}
export const BUILTIN_SORTS: SavedSort[] = [
  { id: "s:none", name: "As entered", levels: [] },
  { id: "s:name", name: "Name", levels: [{ key: "name", dir: "asc" }] },
  { id: "s:pv", name: "Value, highest first", levels: [{ key: "pv10", dir: "desc" }] },
  {
    id: "s:field",
    name: "Field, then lease",
    levels: [
      { key: "field", dir: "asc", group: true },
      { key: "lease", dir: "asc", group: true },
      { key: "name", dir: "asc" },
    ],
    sums: ["pv10", "netBoe"],
  },
  {
    id: "s:cat",
    name: "Category",
    levels: [
      { key: "category", dir: "asc", group: true },
      { key: "pv10", dir: "desc" },
    ],
    sums: ["pv10", "netBoe"],
  },
  {
    id: "s:op",
    name: "Operator",
    levels: [
      { key: "operator", dir: "asc", group: true },
      { key: "name", dir: "asc" },
    ],
    sums: ["pv10"],
  },
];
export const allSorts = (s: CaseListState | undefined) => [...BUILTIN_SORTS, ...(s?.sorts ?? [])];
export const allFilters = (s: CaseListState | undefined) => [...BUILTIN_FILTERS, ...(s?.filters ?? [])];

export const listState = (b: Book): CaseListState => b.caseList ?? {};
export const withListState = (b: Book, patch: Partial<CaseListState>): Book => ({ ...b, caseList: { ...listState(b), ...patch } });

/** The wells the list shows: filter, then search, then sort (into a tree when grouped). */
export function listOf(cases: WellCase[], runs: Map<string, CaseRun>, st: CaseListState, q: string, o: SearchOpts = {}, onlyBookmarks = false) {
  const sort = allSorts(st).find((x) => x.id === st.sortId) ?? BUILTIN_SORTS[0]!;
  const filter = allFilters(st).find((x) => x.id === st.filterId) ?? null;
  const marks = new Set(st.bookmarks ?? []);
  const kept = cases.filter(
    (c) => (!filter || matches(filter.where, c, runs.get(c.id))) && searchHit(c, runs.get(c.id), q, o) && (!onlyBookmarks || marks.has(c.id)),
  );
  return { sort, filter, tree: groupCases(kept, runs, sort), kept };
}

// ---------- bookmarks ----------

export function toggleBookmark(st: CaseListState, id: string): string[] {
  const xs = st.bookmarks ?? [];
  return xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id];
}
/** The next (or previous) bookmarked well after `from`, in the list's order, wrapping round. */
export function nextBookmark(order: string[], marks: string[], from: string | null, dir: 1 | -1): string | null {
  const set = new Set(marks);
  const ids = order.filter((x) => set.has(x));
  if (!ids.length) return null;
  const at = from ? order.indexOf(from) : -1;
  if (dir === 1) return ids.find((x) => order.indexOf(x) > at) ?? ids[0]!;
  return [...ids].reverse().find((x) => order.indexOf(x) < at) ?? ids[ids.length - 1]!;
}

/** PHDWin's Duplicate: an instant copy named "<name> - Dup". */
export const dupName = (name: string) => `${name} - Dup`;

/** The case list as shown (its order), every list field as a column: PHDWin's case list export. */
export function caseListCsv(cases: WellCase[], runs: Map<string, CaseRun>): string {
  const q = (v: string | number | null) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["id", ...LIST_FIELDS.map((f) => f.label)];
  const lines = [head.map(q).join(",")];
  for (const c of cases) lines.push([c.id, ...LIST_FIELDS.map((f) => f.get(c, runs.get(c.id)))].map(q).join(","));
  return lines.join("\n") + "\n";
}
