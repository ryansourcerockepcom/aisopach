// Graph setups for production plots, the way desktop evaluation tools keep them: a scale (semi-log, log-log or
// Cartesian), what runs along the bottom (date, months on production, cumulative oil or gas), and a style for each
// curve (history and forecast of oil, gas and water). Setups are saved as named templates in this browser, and the
// one in use applies to every production graph in the app.

export type Scale = "semilog" | "loglog" | "cartesian";
export type XAxis = "date" | "months" | "cumOil" | "cumGas";
export type Mark = "line" | "points" | "both";
export type Dash = "solid" | "dash" | "dot";
export type Stream = "oil" | "gas" | "water";
export type CurveKey = `${Stream}${"Hist" | "Fc"}`;

export interface CurveStyle {
  show: boolean;
  color: string;
  mark: Mark;
  dash: Dash;
  width: number;
}
export interface GraphSetup {
  id: string;
  name: string;
  builtIn?: boolean;
  scale: Scale;
  x: XAxis;
  curves: Record<CurveKey, CurveStyle>;
  /** Years of forecast drawn past the last history (missing: 20). */
  years?: number;
  /** Kept with the project rather than in this browser. */
  project?: boolean;
}

export const CURVES: { key: CurveKey; stream: Stream; label: string }[] = [
  { key: "oilHist", stream: "oil", label: "Oil history" },
  { key: "oilFc", stream: "oil", label: "Oil forecast" },
  { key: "gasHist", stream: "gas", label: "Gas history" },
  { key: "gasFc", stream: "gas", label: "Gas forecast" },
  { key: "waterHist", stream: "water", label: "Water history" },
  { key: "waterFc", stream: "water", label: "Water forecast" },
];
export const SCALE_LABEL: Record<Scale, string> = { semilog: "Semi-log", loglog: "Log-log", cartesian: "Cartesian" };
export const X_LABEL: Record<XAxis, string> = {
  date: "Date",
  months: "Months on production",
  cumOil: "Cumulative oil",
  cumGas: "Cumulative gas",
};
export const DASH_ARRAY: Record<Dash, string | undefined> = { solid: undefined, dash: "7 4", dot: "1.5 3.5" };

// Oil green, gas red, water blue: the colours evaluators expect on a production plot.
const OIL = "#2a8a2a";
const GAS = "#d0262b";
const WATER = "#1f6fc4";
const hist = (color: string): CurveStyle => ({ show: true, color, mark: "points", dash: "solid", width: 1.5 });
const fc = (color: string): CurveStyle => ({ show: true, color, mark: "line", dash: "solid", width: 2 });
export const DEFAULT_CURVES: Record<CurveKey, CurveStyle> = {
  oilHist: hist(OIL),
  oilFc: fc(OIL),
  gasHist: hist(GAS),
  gasFc: fc(GAS),
  waterHist: hist(WATER),
  waterFc: { ...fc(WATER), dash: "dash" },
};

function only(stream: Stream): Record<CurveKey, CurveStyle> {
  const out = { ...DEFAULT_CURVES };
  for (const c of CURVES) if (c.stream !== stream) out[c.key] = { ...out[c.key], show: false };
  return out;
}
export const BUILT_IN: GraphSetup[] = [
  { id: "rate-time-semilog", name: "Rate vs time, semi-log", builtIn: true, scale: "semilog", x: "date", curves: DEFAULT_CURVES },
  { id: "rate-time-cartesian", name: "Rate vs time, Cartesian", builtIn: true, scale: "cartesian", x: "date", curves: DEFAULT_CURVES },
  { id: "rate-cumoil-semilog", name: "Rate vs cumulative oil, semi-log", builtIn: true, scale: "semilog", x: "cumOil", curves: DEFAULT_CURVES },
  { id: "rate-cumgas-semilog", name: "Rate vs cumulative gas, semi-log", builtIn: true, scale: "semilog", x: "cumGas", curves: DEFAULT_CURVES },
  { id: "rate-months-loglog", name: "Log-log rate vs months on production", builtIn: true, scale: "loglog", x: "months", curves: DEFAULT_CURVES },
  // PHDWin's standard graphs: 30- and 70-year rate-time, and single-product plots.
  { id: "rate-time-30y", name: "Rate vs time, 30 years", builtIn: true, scale: "semilog", x: "date", curves: DEFAULT_CURVES, years: 30 },
  { id: "rate-time-70y", name: "Rate vs time, 70 years", builtIn: true, scale: "semilog", x: "date", curves: DEFAULT_CURVES, years: 70 },
  { id: "oil-time-semilog", name: "Oil only, semi-log", builtIn: true, scale: "semilog", x: "date", curves: only("oil") },
  { id: "gas-time-semilog", name: "Gas only, semi-log", builtIn: true, scale: "semilog", x: "date", curves: only("gas") },
  { id: "water-time-semilog", name: "Water only, semi-log", builtIn: true, scale: "semilog", x: "date", curves: only("water") },
  { id: "rate-months-semilog", name: "Rate vs months on production, semi-log", builtIn: true, scale: "semilog", x: "months", curves: DEFAULT_CURVES },
  { id: "rate-cumoil-cartesian", name: "Rate vs cumulative oil, Cartesian", builtIn: true, scale: "cartesian", x: "cumOil", curves: DEFAULT_CURVES },
];

const KEY_TEMPLATES = "aisopach-forecast/graph-templates";
const KEY_CURRENT = "aisopach-forecast/graph-current";

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Storage blocked: the setup lasts until the page closes.
  }
}

/** A stored setup made whole: anything missing or unknown falls back to the defaults. */
export function normalise(s: Partial<GraphSetup> & { id: string; name: string }): GraphSetup {
  const curves = {} as Record<CurveKey, CurveStyle>;
  for (const c of CURVES) curves[c.key] = { ...DEFAULT_CURVES[c.key], ...(s.curves?.[c.key] ?? {}) };
  return {
    id: s.id,
    name: s.name,
    scale: s.scale && s.scale in SCALE_LABEL ? s.scale : "semilog",
    x: s.x && s.x in X_LABEL ? s.x : "date",
    curves,
    ...(typeof s.years === "number" && s.years > 0 ? { years: s.years } : {}),
  };
}

let saved: GraphSetup[] = read<GraphSetup[]>(KEY_TEMPLATES, []).map(normalise);
let current: GraphSetup = normalise(read<GraphSetup>(KEY_CURRENT, BUILT_IN[0] as GraphSetup));
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export function subscribe(f: () => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}
export const currentSetup = () => current;
export const savedTemplates = () => saved;
// Setups kept with the open project (Settings.graphSetups): everyone on the project sees them.
let projectSaved: GraphSetup[] = [];
let projectWrite: ((list: GraphSetup[]) => void) | null = null;
const rebuild = () => {
  all = [...BUILT_IN, ...projectSaved, ...saved.filter((x) => !projectSaved.some((p) => p.id === x.id))];
};
let all: GraphSetup[] = [...BUILT_IN, ...saved];
/** Built-in templates, then the project's, then the evaluator's own. The same array until one is saved or deleted. */
export const templates = () => all;
export const projectTemplates = () => projectSaved;
/** The open project's setups and how to write them back (App calls this when the project changes). */
export function bindProjectSetups(list: GraphSetup[] | null | undefined, write: ((list: GraphSetup[]) => void) | null) {
  const next = (list ?? []).map((x) => ({ ...normalise(x), project: true }));
  projectWrite = write;
  if (JSON.stringify(next) === JSON.stringify(projectSaved)) return;
  projectSaved = next;
  rebuild();
  emit();
}

/** Change the setup in use (every production graph follows it). */
export function applySetup(next: GraphSetup) {
  current = next;
  write(KEY_CURRENT, current);
  emit();
}
/** Save the setup in use as a named template; a template of the same name is replaced. */
export function saveTemplate(name: string, toProject = false): GraphSetup {
  const clean = name.trim() || "My graph";
  const t: GraphSetup = { ...current, id: `t-${clean.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, name: clean, builtIn: undefined };
  if (toProject && projectWrite) {
    projectSaved = [...projectSaved.filter((x) => x.id !== t.id), { ...t, project: true }];
    projectWrite(projectSaved.map(({ project: _p, ...x }) => x));
  } else {
    saved = [...saved.filter((x) => x.id !== t.id), t];
    write(KEY_TEMPLATES, saved);
  }
  rebuild();
  applySetup(t);
  return t;
}
export function deleteTemplate(id: string) {
  if (projectSaved.some((x) => x.id === id) && projectWrite) {
    projectSaved = projectSaved.filter((x) => x.id !== id);
    projectWrite(projectSaved.map(({ project: _p, ...x }) => x));
  }
  saved = saved.filter((x) => x.id !== id);
  rebuild();
  write(KEY_TEMPLATES, saved);
  if (current.id === id) applySetup(BUILT_IN[0] as GraphSetup);
  else emit();
}

// ---- the numbers behind a plot ----

export interface RatePoint {
  month: string;
  oil: number;
  gas: number;
  water: number;
}
export interface Plotted {
  month: string;
  /** Position along the bottom axis, in the axis's own units. */
  at: number;
  hist?: RatePoint;
  fc?: RatePoint;
}
const DAYS = 30.4375;

/** One row per month across history and forecast, with its place on the chosen bottom axis. Cumulative axes run
 * on history where there is history and forecast after it, in thousands of the display unit. */
export function plotted(history: RatePoint[], forecast: RatePoint[], x: XAxis): Plotted[] {
  const h = new Map(history.map((p) => [p.month, p]));
  const f = new Map(forecast.map((p) => [p.month, p]));
  const months = [...new Set([...h.keys(), ...f.keys()])].sort();
  let cumOil = 0;
  let cumGas = 0;
  return months.map((m, i) => {
    const p = h.get(m) ?? f.get(m);
    cumOil += ((p?.oil ?? 0) * DAYS) / 1000;
    cumGas += ((p?.gas ?? 0) * DAYS) / 1000;
    const at = x === "date" ? i : x === "months" ? i + 1 : x === "cumOil" ? cumOil : cumGas;
    return { month: m, at, hist: h.get(m), fc: f.get(m) };
  });
}

/** Ticks for an axis: decades on a log axis, about five round steps on a linear one. */
export function axisTicks(lo: number, hi: number, log: boolean): number[] {
  if (log) {
    // Round values only: whole decades, and 2 and 5 between them when a zoomed axis spans less than two decades
    // (a zoomed axis starts and ends anywhere, so stepping from its bottom would label it 2, 22, 220).
    if (!(lo > 0) || !(hi > lo)) return [];
    const round = (v: number) => Number(v.toPrecision(12));
    const inside = (v: number) => v >= lo * 0.9999 && v <= hi * 1.0001;
    const k0 = Math.floor(Math.log10(lo));
    const k1 = Math.ceil(Math.log10(hi));
    const decades: number[] = [];
    for (let k = k0; k <= k1; k++) if (inside(10 ** k)) decades.push(round(10 ** k));
    if (decades.length >= 3) return decades;
    const out: number[] = [];
    for (let k = k0; k <= k1; k++) for (const m of [1, 2, 5]) if (inside(m * 10 ** k)) out.push(round(m * 10 ** k));
    return out;
  }
  const span = hi - lo || 1;
  const raw = span / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= 6) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

/** The range of an axis: whole decades on a log axis, zero to a round top on a linear one. */
export function axisRange(values: number[], log: boolean): [number, number] {
  const pos = values.filter((v) => v > 0 && Number.isFinite(v));
  if (log) {
    if (!pos.length) return [1, 10];
    const lo = 10 ** Math.floor(Math.log10(Math.min(...pos)));
    const hi = 10 ** Math.ceil(Math.log10(Math.max(...pos)));
    return [lo, hi > lo ? hi : lo * 10];
  }
  const max = Math.max(0, ...values.filter(Number.isFinite));
  const t = axisTicks(0, max || 1, false);
  return [0, Math.max(t[t.length - 1] ?? 1, max || 1)];
}

// ---- the four-graph well view ----
// A well opens on four graphs at once, the way desktop evaluation tools lay out their workspace: rate against
// cumulative volume, rate against time on semi-log, log-log rate against months, and rate against time on a
// Cartesian scale. Each pane keeps its own template; the choice and the layout are kept in this browser.

export type Layout = "four" | "one" | "none";
const KEY_PANES = "aisopach-forecast/graph-panes";
const KEY_LAYOUT = "aisopach-forecast/graph-layout";
/** "cum" in the first pane means cumulative of the well's main stream (gas for a gas well, oil otherwise). */
export const DEFAULT_PANES = ["cum", "rate-time-semilog", "rate-months-loglog", "rate-time-cartesian"];

let panes: string[] = (() => {
  const v = read<unknown>(KEY_PANES, null);
  return Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === "string") ? (v as string[]) : DEFAULT_PANES;
})();
let layout: Layout = (() => {
  const v = read<Layout>(KEY_LAYOUT, "four");
  return v === "one" || v === "none" ? v : "four";
})();

export const paneIds = () => panes;
export const currentLayout = () => layout;
export function setPane(i: number, id: string) {
  panes = panes.map((x, j) => (j === i ? id : x));
  write(KEY_PANES, panes);
  emit();
}
export function setLayout(next: Layout) {
  layout = next;
  write(KEY_LAYOUT, layout);
  emit();
}
/** The setup a pane draws: its template, or a built-in when the template was deleted. */
export function paneSetup(id: string, gasWell: boolean): GraphSetup {
  const want = id === "cum" ? (gasWell ? "rate-cumgas-semilog" : "rate-cumoil-semilog") : id;
  return all.find((t) => t.id === want) ?? (BUILT_IN.find((t) => t.id === DEFAULT_PANES[1]) as GraphSetup);
}
