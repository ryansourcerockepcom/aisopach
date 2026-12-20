// Preferences: what belongs to the person in this browser (keyboard shortcuts, what graphs show) and the project's
// own lists (exchange rates over time, reservoirs, investment categories, hurdles for case selection).

import type { CaseRun, Settings } from "./workbench.ts";

// ---------- keyboard shortcuts (per browser) ----------

export type KeyAction =
  | "list.next"
  | "list.prev"
  | "list.bookmark"
  | "list.nextBookmark"
  | "list.search"
  | "list.toggle"
  | "list.onlyBookmarks"
  | "graph.qiUp"
  | "graph.qiDown"
  | "graph.endUp"
  | "graph.endDown"
  | "graph.bend"
  | "graph.exponential"
  | "graph.walk"
  | "graph.clear"
  | "graph.useFit"
  | "list.prevBookmark"
  | "app.newCase"
  | "app.import"
  | "app.scenarios"
  | "app.reports"
  | "app.versions"
  | "graph.print";

export const KEY_ACTIONS: { id: KeyAction; label: string; group: "Case list" | "Graph" | "Project"; def: string }[] = [
  { id: "list.next", label: "Next case", group: "Case list", def: "PageDown" },
  { id: "list.prev", label: "Previous case", group: "Case list", def: "PageUp" },
  { id: "list.bookmark", label: "Bookmark the case", group: "Case list", def: "F9" },
  { id: "list.nextBookmark", label: "Next bookmark", group: "Case list", def: "Ctrl+F9" },
  { id: "list.search", label: "Search the list", group: "Case list", def: "Ctrl+F" },
  { id: "list.toggle", label: "Show or hide the list", group: "Case list", def: "Ctrl+Shift+L" },
  { id: "list.onlyBookmarks", label: "Only bookmarked cases", group: "Case list", def: "Ctrl+Shift+B" },
  { id: "graph.qiUp", label: "Start rate up 5% (Ctrl: 3%)", group: "Graph", def: "ArrowUp" },
  { id: "graph.qiDown", label: "Start rate down 5% (Ctrl: 3%)", group: "Graph", def: "ArrowDown" },
  { id: "graph.endUp", label: "End rate up (less decline)", group: "Graph", def: "ArrowLeft" },
  { id: "graph.endDown", label: "End rate down (more decline)", group: "Graph", def: "ArrowRight" },
  { id: "graph.bend", label: "Bend handle on or off", group: "Graph", def: "B" },
  { id: "graph.exponential", label: "Exponential (b = 0)", group: "Graph", def: "E" },
  { id: "graph.walk", label: "Walk mode", group: "Graph", def: "W" },
  { id: "graph.clear", label: "Clear points and fits", group: "Graph", def: "Escape" },
  { id: "graph.useFit", label: "Use the fit", group: "Graph", def: "Enter" },
  { id: "list.prevBookmark", label: "Previous bookmark", group: "Case list", def: "Ctrl+Shift+F9" },
  { id: "app.newCase", label: "New case", group: "Project", def: "Alt+N" },
  { id: "app.import", label: "Import", group: "Project", def: "Ctrl+I" },
  { id: "app.scenarios", label: "Scenarios", group: "Project", def: "Alt+S" },
  { id: "app.reports", label: "Reports", group: "Project", def: "Alt+R" },
  { id: "app.versions", label: "Versions (qualifiers)", group: "Project", def: "Alt+Q" },
  { id: "graph.print", label: "Print the graph", group: "Graph", def: "Alt+P" },
];
/** Keys that work as in PHDWin but are fixed (shown in the shortcut list for reference). */
export const FIXED_KEYS: [string, string][] = [
  ["Plus / Minus", "Zoom a graph in or out (Shift: time only, Ctrl: rate only); 0 resets"],
  ["Ctrl+Shift+Plus / Minus", "Add or take away a log cycle"],
  ["Ctrl+Shift+arrows", "Scroll a zoomed graph"],
  ["Ctrl+[ / Ctrl+]", "Previous or next segment (segment graph)"],
  ["Ctrl+A / Ctrl+Shift+A", "Add a segment, or one of the kind picked (segment graph)"],
  ["Ctrl+E", "Force the segment exponential (segment graph)"],
  ["Ctrl+W", "Walk along the segments (segment graph)"],
  ["Ctrl+M", "Padlock: end a minor product with the major product (segment graph)"],
  ["Delete", "Remove the segment (segment graph)"],
  ["Shift+F9", "Remove every bookmark"],
  ["F1", "Help for the screen in hand"],
];

const KEY_STORE = "aisopach-keymap";
type KeyMap = Partial<Record<KeyAction, string>>;
let keyCache: KeyMap | null = null;
const keySubs = new Set<() => void>();
function loadKeys(): KeyMap {
  if (keyCache) return keyCache;
  try {
    keyCache = JSON.parse(globalThis.localStorage?.getItem(KEY_STORE) ?? "{}") as KeyMap;
  } catch {
    keyCache = {};
  }
  return keyCache;
}
export const keyOf = (a: KeyAction): string => loadKeys()[a] ?? KEY_ACTIONS.find((k) => k.id === a)!.def;
export function setKey(a: KeyAction, combo: string | null) {
  const m = { ...loadKeys() };
  if (combo == null || combo === KEY_ACTIONS.find((k) => k.id === a)!.def) delete m[a];
  else m[a] = combo;
  keyCache = m;
  globalThis.localStorage?.setItem(KEY_STORE, JSON.stringify(m));
  keySubs.forEach((f) => f());
}
export const subscribeKeys = (f: () => void) => {
  keySubs.add(f);
  return () => keySubs.delete(f);
};
export const keysVersion = () => JSON.stringify(loadKeys());

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}
const norm = (k: string) => (k.length === 1 ? k.toUpperCase() : k);
/** "Ctrl+Shift+B" from a key event (Cmd counts as Ctrl). */
export function comboOf(e: KeyLike): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && e.key.length !== 1) parts.push("Shift");
  if (e.shiftKey && e.key.length === 1 && /[a-z]/i.test(e.key)) parts.push("Shift");
  parts.push(norm(e.key));
  return parts.join("+");
}
/** Does the event press this action's key? With `loose`, Ctrl and Shift held on top still match (for Ctrl = finer). */
export function pressed(e: KeyLike, a: KeyAction, loose = false): boolean {
  const want = keyOf(a);
  const got = comboOf(e);
  if (got === want) return true;
  if (!loose) return false;
  const bare = norm(e.key);
  return want === bare && !e.altKey;
}
/** Actions bound to the same keys. */
export function clashes(): string[] {
  const seen = new Map<string, KeyAction[]>();
  for (const k of KEY_ACTIONS) {
    const c = `${k.group}:${keyOf(k.id)}`;
    seen.set(c, [...(seen.get(c) ?? []), k.id]);
  }
  return [...seen.values()].filter((v) => v.length > 1).map((v) => v.map((a) => KEY_ACTIONS.find((k) => k.id === a)!.label).join(" and "));
}

// ---------- what graphs show (per browser) ----------

export interface GraphPrefs {
  tests: boolean;
  reportLine: boolean;
  eclLine: boolean;
  notes: boolean;
  titles: boolean;
  grid: boolean;
  /** How dark the grid lines are, 0 (faint) to 1 (black). */
  gridDark: number;
  /** Months of production tests to plot back from the last test (0: all of them). */
  testMonths: number;
  /** Draw the forecast only to the economic limit (off: on to the end of the forecast, past the limit, dotted). */
  cutAtLimit: boolean;
}
export const DEFAULT_GRAPH_PREFS: GraphPrefs = {
  tests: true,
  reportLine: true,
  eclLine: true,
  notes: true,
  titles: true,
  grid: true,
  gridDark: 0.15,
  testMonths: 0,
  cutAtLimit: true,
};
const GP_STORE = "aisopach-graphprefs";
let gpCache: GraphPrefs | null = null;
const gpSubs = new Set<() => void>();
export function graphPrefs(): GraphPrefs {
  if (gpCache) return gpCache;
  try {
    gpCache = { ...DEFAULT_GRAPH_PREFS, ...(JSON.parse(globalThis.localStorage?.getItem(GP_STORE) ?? "{}") as Partial<GraphPrefs>) };
  } catch {
    gpCache = DEFAULT_GRAPH_PREFS;
  }
  return gpCache;
}
export function setGraphPrefs(p: Partial<GraphPrefs>) {
  gpCache = { ...graphPrefs(), ...p };
  globalThis.localStorage?.setItem(GP_STORE, JSON.stringify(gpCache));
  gpSubs.forEach((f) => f());
}
export const subscribeGraphPrefs = (f: () => void) => {
  gpSubs.add(f);
  return () => gpSubs.delete(f);
};

// ---------- the project's lists ----------

/** An exchange rate in effect from a month on: units of the currency per US dollar. */
export interface FxPoint {
  month: string;
  perUsd: number;
}
/** The rate in effect in a month: the latest point at or before it (the first point before the table starts). */
export function fxAt(table: FxPoint[] | null | undefined, month: string): number | null {
  const t = [...(table ?? [])].filter((p) => p.perUsd > 0 && /^\d{4}-\d{2}$/.test(p.month)).sort((a, b) => a.month.localeCompare(b.month));
  if (!t.length) return null;
  let v = t[0]!.perUsd;
  for (const p of t) if (p.month <= month) v = p.perUsd;
  return v;
}

export interface InvestCat {
  name: string;
  /** The intangible share a line in this category starts with (income tax: IDC). */
  intangiblePct: number;
}
export const DEFAULT_INVEST_CATS: InvestCat[] = [
  { name: "Drilling", intangiblePct: 0.75 },
  { name: "Completion", intangiblePct: 0.85 },
  { name: "Facilities", intangiblePct: 0 },
  { name: "Workover", intangiblePct: 1 },
  { name: "Recompletion", intangiblePct: 0.8 },
  { name: "Leasehold", intangiblePct: 0 },
  { name: "Plugging", intangiblePct: 1 },
  { name: "Other", intangiblePct: 0.7 },
];
export const investCatsOf = (s: Pick<Settings, "investCats">): InvestCat[] => (s.investCats?.length ? s.investCats : DEFAULT_INVEST_CATS);
/** The intangible share a line runs on: its own, else its category's (if the project set categories), else none. */
export function intangibleFor(line: { category?: string | null; intangiblePct?: number | null }, s: Pick<Settings, "investCats">): number | null {
  if (line.intangiblePct != null) return line.intangiblePct;
  if (!s.investCats?.length || !line.category) return null;
  return s.investCats.find((c) => c.name === line.category)?.intangiblePct ?? null;
}

/** Hurdles a case must clear to be selected (PHDWin's scenario hurdles and case selection). */
export interface Hurdles {
  /** Minimum return, a fraction (0.15 = 15%). */
  minIrr?: number | null;
  /** Minimum PV10 / capital. */
  minPvRatio?: number | null;
  /** Longest payout, years. */
  maxPayoutYears?: number | null;
  /** Minimum PV10, dollars. */
  minPv10?: number | null;
}
/** What a case fails, by name; empty means it clears every hurdle set. */
export function hurdleFails(run: CaseRun | undefined, h: Hurdles | null | undefined): string[] {
  const e = run?.econ;
  if (!h || !e) return [];
  const out: string[] = [];
  const pv = e.pv["10"] ?? 0;
  if (h.minIrr != null && !(e.irr != null && e.irr >= h.minIrr) && e.capex > 0) out.push("return");
  if (h.minPvRatio != null && e.capex > 0 && pv / e.capex < h.minPvRatio) out.push("PV / capital");
  if (h.maxPayoutYears != null && e.capex > 0 && (e.payoutMonths == null || e.payoutMonths > h.maxPayoutYears * 12)) out.push("payout");
  if (h.minPv10 != null && pv < h.minPv10) out.push("PV10");
  return out;
}
export const hurdlesSet = (h: Hurdles | null | undefined) => !!h && Object.values(h).some((v) => v != null);

/** The hurdles a case is held to: its subcategory's, else the project's. */
export function hurdlesFor(c: { subcategory?: string | null }, s: Pick<Settings, "hurdles" | "hurdlesBySub">): Hurdles | null {
  const own = c.subcategory ? s.hurdlesBySub?.[c.subcategory] : null;
  return own && hurdlesSet(own) ? own : (s.hurdles ?? null);
}
/** Every subcategory in the project: the list in settings and any a case carries. */
export function subcategoriesOf(b: { settings: Pick<Settings, "subcategories">; cases: { subcategory?: string | null }[] }): string[] {
  return [...new Set([...(b.settings.subcategories ?? []), ...b.cases.map((c) => c.subcategory ?? "").filter(Boolean)])].sort();
}
