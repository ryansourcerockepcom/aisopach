// Feature 4b's engine, the executable spec for the `engine` module of services/lambdas/reserves.
// Ported read-only from the old app's src/engine/decline.ts and src/reserves/{engine,taxes,settings}.ts,
// with defects 7, 13, 14, 21-25 fixed as VALUATION rulings 55-60 say; each fix names its ruling. Pure: no
// storage, no clock, no module-level mutable state. Floats are allowed here and only here (ruling 50);
// the server rounds to cents and E3 when it stores a result. This module imports nothing from the NAV
// book and nothing from it reaches NAV (rulings 47, 48).

import { type CrownMonthIn, type CrownSpec, type CrownState, crownAdvance, crownRates, M3_PER_BBL } from "./crown.ts";

export const ENGINE_VERSION = "reserves-engine/1";

/** Thrown for anything the rulings say to refuse; the server turns it into a Refused. */
export class EngineRefused extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "EngineRefused";
  }
}

// ---------- knobs (ruling 60): passed in and copied into each run's inputs, never module-mutable ----------

export interface ReserveKnobs {
  boeGas: number;
  dminDefault: number;
  anchorMonths: number;
  fitBMax: number;
}
export const DEFAULT_KNOBS: ReserveKnobs = {
  boeGas: 6,
  dminDefault: 0.06,
  anchorMonths: 3,
  fitBMax: 2,
};
export const KNOB_RANGE: {
  key: keyof ReserveKnobs;
  label: string;
  help: string;
  min: number;
  max: number;
}[] = [
  {
    key: "boeGas",
    label: "Gas-to-oil equivalence (mcf per BOE)",
    help: "6 is the energy-equivalent convention. Every BOE figure and BOE/d limit follows it.",
    min: 1,
    max: 30,
  },
  {
    key: "dminDefault",
    label: "Default terminal decline (annual)",
    help: "Where a fit or an override gives no Dmin, the hyperbolic switches to this exponential rate.",
    min: 0.01,
    max: 0.5,
  },
  {
    key: "anchorMonths",
    label: "Anchor months for the fitted rate",
    help: "The fit's qi is scaled to reproduce the average of this many recent producing months.",
    min: 1,
    max: 24,
  },
  {
    key: "fitBMax",
    label: "Maximum b the fit may choose",
    help: "2.0 admits early transient flow in tight rock. Cap at 1.0 for a conventional book.",
    min: 0.5,
    max: 3,
  },
];
/** Only known keys, only finite numbers, clamped to each knob's range. */
export function clampKnobs(p: Partial<ReserveKnobs>): ReserveKnobs {
  const out = { ...DEFAULT_KNOBS };
  for (const k of KNOB_RANGE) {
    const v = Number(p[k.key]);
    if (p[k.key] != null && Number.isFinite(v))
      out[k.key] = Math.min(k.max, Math.max(k.min, v));
  }
  return out;
}

// ---------- months ----------

const at = <T>(xs: readonly T[], i: number) => xs[i] as T;
export const ym = (d: string) => d.slice(0, 7);
const toIndex = (m: string) =>
  Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
export const monthIndex = (from: string, to: string) =>
  toIndex(to) - toIndex(from);
export function addMonths(m: string, n: number): string {
  const i = toIndex(m) + n;
  const y = Math.floor(i / 12);
  return `${y}-${String(i - y * 12 + 1).padStart(2, "0")}`;
}
/** Ruling 55: forecast volumes use the calendar days of the month, so a forecast lines up with reported months. */
export function daysInMonth(m: string): number {
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

// ---------- decline (ruling 55) ----------

export type ArpsForm = "exponential" | "hyperbolic" | "harmonic";
export interface ArpsParams {
  qi: number;
  di: number;
  b: number;
  dmin: number;
  form?: ArpsForm;
}
export const DAYS_PER_MONTH = 30.4375;
export const FORECAST_HORIZON_MONTHS = 600;

export const formOf = (p: { b: number; form?: ArpsForm }): ArpsForm =>
  p.form ??
  (p.b <= 0.001
    ? "exponential"
    : Math.abs(p.b - 1) < 0.001
      ? "harmonic"
      : "hyperbolic");

export const effectiveB = (p: { b: number; form?: ArpsForm }) =>
  p.form === "exponential" ? 0 : p.form === "harmonic" ? 1 : p.b;

export function rateAt(p: ArpsParams, tMonths: number): number {
  const t = Math.max(0, tMonths) / 12;
  if (p.qi <= 0) return 0;
  const b = effectiveB(p);
  // Ruling 55: Di at or below Dmin is exponential at Dmin, not an unbounded hyperbola.
  if (p.dmin > 0 && p.di <= p.dmin) return p.qi * Math.exp(-p.dmin * t);
  if (b <= 0.001) return p.qi * Math.exp(-p.di * t);
  const tStar = p.dmin > 0 ? (p.di / p.dmin - 1) / (b * p.di) : Infinity;
  if (t <= tStar) return p.qi / (1 + b * p.di * t) ** (1 / b);
  const qStar = p.qi / (1 + b * p.di * tStar) ** (1 / b);
  return qStar * Math.exp(-p.dmin * (t - tStar));
}

/** Ruling 55: qi >= 0, Di > 0, 0 <= b <= fitBMax, and b >= 1 needs Dmin > 0, which closes the infinite EUR. */
export function arpsProblems(
  p: ArpsParams,
  knobs: ReserveKnobs = DEFAULT_KNOBS,
): string[] {
  const out: string[] = [];
  const b = effectiveB(p);
  if (!(p.qi >= 0)) out.push("qi must be zero or more");
  if (!(p.di > 0)) out.push("Di must be above zero");
  if (!(b >= 0 && b <= knobs.fitBMax))
    out.push(`b must be between 0 and ${knobs.fitBMax}`);
  if (b >= 1 && !(p.dmin > 0))
    out.push("b of 1 or more needs a Dmin above zero, or the EUR is infinite");
  return out;
}
export function assertArps(
  p: ArpsParams,
  label: string,
  knobs: ReserveKnobs = DEFAULT_KNOBS,
) {
  const bad = arpsProblems(p, knobs);
  if (bad.length)
    throw new EngineRefused("curve_invalid", `${label}: ${bad.join("; ")}.`);
}

export function monthlyVolumes(
  p: ArpsParams,
  startMonth: number,
  n: number,
  daysPerMonth = DAYS_PER_MONTH,
): number[] {
  const out: number[] = [];
  for (let m = 0; m < n; m++)
    out.push(rateAt(p, startMonth + m + 0.5) * daysPerMonth);
  return out;
}

export function effectiveAnnualDecline(p: ArpsParams, tMonths: number): number {
  const q0 = rateAt(p, tMonths);
  const q1 = rateAt(p, tMonths + 12);
  return q0 > 0 ? 1 - q1 / q0 : 0;
}

export interface Segment {
  /**
   * `sedm`: stretched exponential, q = qi·exp(-(t/tau)^n), tau in months. `duong`: q = qi·t^-m·exp(a/(1-m)·(t^(1-m)-1)),
   * t in months counted from 1 at the segment start. Both turn exponential at `dmin` (nominal, a year) when their own
   * decline falls to it. `table`: the monthly rates in `rates`, one a month, then the last one.
   */
  kind: "arps" | "flat" | "ramp" | "linear" | "sedm" | "duong" | "table";
  months?: number;
  tau?: number;
  n?: number;
  a?: number;
  m?: number;
  /** For sedm and duong: months already run on the curve at the segment start (a fit to history sets it). */
  t0?: number;
  rates?: number[];
  qi?: number;
  qEnd?: number;
  slope?: number;
  di?: number;
  b?: number;
  dmin?: number;
  form?: ArpsForm;
  note?: string;
}
export interface SegmentedStream {
  segments: Segment[];
  /** Segments are authored from the forecast start; the engine measures t from first production. */
  shift?: number;
  /**
   * A minor product's own end, months from the forecast start (PHDWin's padlock off). Missing: it runs until the case
   * ends, with the major product.
   */
  endMonths?: number | null;
}
export const isSegmented = (s: unknown): s is SegmentedStream =>
  !!s &&
  typeof s === "object" &&
  Array.isArray((s as SegmentedStream).segments) &&
  (s as SegmentedStream).segments.length > 0;

/** Stretched exponential with an exponential tail at dmin (nominal, a year). tau in months. */
export function sedmRate(qi: number, tau: number, n: number, dmin: number, tMonths: number): number {
  if (qi <= 0 || tau <= 0 || n <= 0) return 0;
  const t = Math.max(0, tMonths);
  const q = (x: number) => qi * Math.exp(-((x / tau) ** n));
  // Its decline, per month, is n/tau·(t/tau)^(n-1): falling for n < 1, so it meets dmin once.
  const dm = dmin / 12;
  if (dm > 0 && n < 1) {
    const tStar = tau * ((dm * tau) / n) ** (1 / (n - 1));
    if (t > tStar) return q(tStar) * Math.exp(-dm * (t - tStar));
  }
  return q(t);
}
/** Duong with an exponential tail at dmin (nominal, a year); t counts from 1 at the segment start. */
export function duongRate(qi: number, a: number, m: number, dmin: number, tMonths: number): number {
  if (qi <= 0 || m === 1) return 0;
  const q = (x: number) => qi * x ** -m * Math.exp((a / (1 - m)) * (x ** (1 - m) - 1));
  const t = Math.max(0, tMonths) + 1;
  const dm = dmin / 12;
  // Its decline, per month, is m/t - a·t^-m; find where it falls to dmin by bisection (fixed steps, so the
  // server engine gives the same month).
  const d = (x: number) => m / x - a * x ** -m;
  // The decline rises to its peak at x = a^(1/(m-1)) (for m > 1), then falls: look for dmin after the peak.
  const from = m > 1 && a > 0 ? Math.max(1, a ** (1 / (m - 1))) : 1;
  if (dm > 0 && Number.isFinite(from) && d(from) > dm) {
    let lo = from;
    let hi = from * 2;
    let k = 0;
    while (d(hi) > dm && k < 60) {
      lo = hi;
      hi *= 2;
      k++;
    }
    if (d(hi) <= dm) {
      for (let i = 0; i < 100; i++) {
        const mid = (lo + hi) / 2;
        if (d(mid) > dm) lo = mid;
        else hi = mid;
      }
      const tStar = hi;
      if (t > tStar) return q(tStar) * Math.exp(-dm * (t - tStar));
    }
  }
  return q(t);
}

export function rateInSegment(seg: Segment, qi: number, tLocal: number): number {
  switch (seg.kind) {
    case "sedm":
    case "duong": {
      // The curve from where it stands at the segment start, scaled so it starts at qi.
      const t0 = Math.max(0, seg.t0 ?? 0);
      const g = (x: number) =>
        seg.kind === "sedm"
          ? sedmRate(1, seg.tau ?? 12, seg.n ?? 0.5, seg.dmin ?? 0.06, x)
          : duongRate(1, seg.a ?? 1, seg.m ?? 1.1, seg.dmin ?? 0.06, x);
      const g0 = t0 > 0 ? g(t0) : 1;
      return g0 > 0 ? (qi * g(tLocal + t0)) / g0 : 0;
    }
    case "table": {
      const r = seg.rates ?? [];
      if (!r.length) return qi;
      return Math.max(0, r[Math.min(r.length - 1, Math.max(0, Math.floor(tLocal)))] ?? 0);
    }
    case "flat":
      return qi;
    case "ramp": {
      const len = seg.months ?? 1;
      const qe = seg.qEnd ?? qi;
      return len <= 0 ? qe : qi + (qe - qi) * Math.min(1, tLocal / len);
    }
    case "linear":
      return Math.max(0, qi + (seg.slope ?? 0) * tLocal);
    default:
      return rateAt(
        {
          qi,
          di: seg.di ?? 0.3,
          b: seg.b ?? 0.8,
          dmin: seg.dmin ?? 0.06,
          form: seg.form,
        },
        tLocal,
      );
  }
}
export function segmentRate(s: SegmentedStream, tMonths: number): number {
  let t = Math.max(0, tMonths);
  if (s.endMonths != null && s.endMonths >= 0 && t >= s.endMonths) return 0;
  let carry = 0;
  for (let i = 0; i < s.segments.length; i++) {
    const seg = at(s.segments, i);
    const last = i === s.segments.length - 1;
    const own = seg.months ?? (seg.kind === "table" && seg.rates?.length ? seg.rates.length : null);
    const len = last || own == null ? Infinity : Math.max(0, own);
    const qi = seg.qi ?? carry;
    if (t < len || last) return rateInSegment(seg, qi, t);
    carry = rateInSegment(seg, qi, len);
    t -= len;
  }
  return 0;
}
export const asSegments = (p: ArpsParams | SegmentedStream): SegmentedStream =>
  isSegmented(p)
    ? p
    : {
        segments: [
          {
            kind: "arps",
            qi: p.qi,
            di: p.di,
            b: p.b,
            dmin: p.dmin,
            form: p.form,
          },
        ],
      };
export const anyRate = (p: ArpsParams | SegmentedStream, tMonths: number) =>
  isSegmented(p) ? segmentRate(p, tMonths) : rateAt(p, tMonths);

// ---------- fit (ruling 56) ----------

/** One observed month: t is the real index from first production, rate is per day. */
export interface FitPoint {
  t: number;
  rate: number;
}
export interface ArpsFit extends ArpsParams {
  rmse: number;
  r2: number;
  months: number;
  /** The t of the peak the fit runs from. */
  shift: number;
}
const B_GRID = [
  0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6,
  1.8, 2, 2.5, 3,
];
const DI_GRID = [
  0.05, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3, 0.4, 0.5, 0.65, 0.8, 1, 1.2, 1.5, 1.8,
  2.2, 2.5, 3, 3.5, 4.5, 6,
];
/** Grid search, then a second finer pass around the best point. Runs from the peak forward on real t. */
export function fitArps(
  points: FitPoint[],
  opts: {
    dmin?: number;
    form?: ArpsForm;
    bMax?: number;
    bGrid?: number[];
    diGrid?: number[];
  } = {},
): ArpsFit {
  const producing = points.filter((p) => p.rate > 0);
  if (producing.length < 3)
    throw new EngineRefused(
      "fit_refused",
      "Not enough production history to fit (need ≥3 producing months) — enter parameters manually or assign a type curve.",
    );
  const dmin = opts.dmin ?? DEFAULT_KNOBS.dminDefault;
  const bMax = opts.bMax ?? DEFAULT_KNOBS.fitBMax;
  const peak = producing.reduce(
    (best, p) => (p.rate > best.rate ? p : best),
    at(producing, 0),
  );
  const series = producing
    .filter((p) => p.t >= peak.t)
    .map((p) => ({ t: p.t - peak.t, rate: p.rate }));
  const mean = series.reduce((a, p) => a + p.rate, 0) / series.length;
  const sst = series.reduce((a, p) => a + (p.rate - mean) ** 2, 0);
  let best: ArpsFit = {
    qi: at(series, 0).rate,
    di: 0.3,
    b: 0.8,
    dmin,
    rmse: Infinity,
    r2: 0,
    months: series.length,
    shift: peak.t,
  };
  const trial = (b: number, di: number) => {
    if (b >= 1 && !(dmin > 0)) return;
    const f = series.map((p) => rateAt({ qi: 1, di, b, dmin }, p.t + 0.5));
    const denom = f.reduce((a, x) => a + x * x, 0);
    if (denom <= 0) return;
    const qi = series.reduce((a, p, i) => a + p.rate * at(f, i), 0) / denom;
    const sse = series.reduce(
      (a, p, i) => a + (p.rate - qi * at(f, i)) ** 2,
      0,
    );
    const rmse = Math.sqrt(sse / series.length);
    if (rmse < best.rmse)
      best = {
        qi,
        di,
        b,
        dmin,
        rmse,
        r2: sst > 0 ? Math.max(0, 1 - sse / sst) : 0,
        months: series.length,
        shift: peak.t,
      };
  };
  const forced =
    opts.form === "exponential" ? 0 : opts.form === "harmonic" ? 1 : null;
  const bs =
    forced != null
      ? [forced]
      : (opts.bGrid ?? B_GRID).filter((b) => b <= bMax + 1e-9);
  const dis = opts.diGrid ?? DI_GRID;
  for (const b of bs) for (const di of dis) trial(b, di);
  const coarse = { b: best.b, di: best.di };
  const fineB =
    forced != null
      ? [forced]
      : Array.from({ length: 9 }, (_, i) => coarse.b + (i - 4) * 0.025).filter(
          (b) => b >= 0 && b <= bMax + 1e-9,
        );
  const fineDi = Array.from(
    { length: 9 },
    (_, i) => coarse.di * (1 + (i - 4) * 0.04),
  );
  for (const b of fineB) for (const di of fineDi) trial(b, di);
  best.form = formOf(best);
  return best;
}
/** Consecutive monthly volumes as fit points; a helper for tests and pasted series. */
export const volumesToPoints = (
  vols: number[],
  daysPerMonth = DAYS_PER_MONTH,
): FitPoint[] => vols.map((v, t) => ({ t, rate: v / daysPerMonth }));

export function fitRateCum(
  monthly: number[],
  daysPerMonth = DAYS_PER_MONTH,
): {
  qi: number;
  di: number;
  eur: number;
  r2: number;
  points: { cum: number; rate: number }[];
} | null {
  const pts: { cum: number; rate: number }[] = [];
  let cum = 0;
  for (const v of monthly) {
    if (v > 0) {
      cum += v;
      pts.push({ cum: cum - v / 2, rate: v / daysPerMonth });
    }
  }
  if (pts.length < 3) return null;
  const peak = pts.reduce(
    (bi, p, i) => (p.rate > at(pts, bi).rate ? i : bi),
    0,
  );
  const tail = pts.slice(peak);
  if (tail.length < 3) return null;
  const n = tail.length;
  const mx = tail.reduce((a, p) => a + p.cum, 0) / n;
  const my = tail.reduce((a, p) => a + p.rate, 0) / n;
  const sxx = tail.reduce((a, p) => a + (p.cum - mx) ** 2, 0);
  const sxy = tail.reduce((a, p) => a + (p.cum - mx) * (p.rate - my), 0);
  if (sxx <= 0) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  if (slope >= 0) return null;
  const sst = tail.reduce((a, p) => a + (p.rate - my) ** 2, 0);
  const sse = tail.reduce(
    (a, p) => a + (p.rate - (intercept + slope * p.cum)) ** 2,
    0,
  );
  return {
    qi: intercept,
    di: -slope * 365,
    eur: -intercept / slope,
    r2: sst > 0 ? Math.max(0, 1 - sse / sst) : 0,
    points: pts,
  };
}

// ---------- ratio trends ----------

export interface TrendSegment {
  value: number;
  endValue?: number;
  months?: number;
}
export type Trend = TrendSegment[];
export function trendAt(
  trend: Trend | null | undefined,
  tMonths: number,
): number | null {
  if (!trend?.length) return null;
  let t = Math.max(0, tMonths);
  for (let i = 0; i < trend.length; i++) {
    const s = at(trend, i);
    const last = i === trend.length - 1;
    const len = last || s.months == null ? Infinity : s.months;
    if (t < len || last) {
      if (s.endValue == null || !Number.isFinite(len)) return s.value;
      return s.value + (s.endValue - s.value) * Math.min(1, t / len);
    }
    t -= len;
  }
  return at(trend, trend.length - 1).value;
}

export interface ProdMonth {
  month: string;
  oil: number;
  gas: number;
  water?: number;
  ngl?: number;
  /** Days on, when known. */
  days?: number;
}

/** Ruling 56 / defect 25: WOR against real month, so a shut-in month no longer shifts the trend. */
export function fitWorTrend(hist: ProdMonth[]): Trend | null {
  const sorted = [...hist].sort((a, b) => a.month.localeCompare(b.month));
  const first = sorted[0]?.month;
  if (!first) return null;
  const pts = sorted
    .filter((h) => h.oil > 0 && (h.water ?? 0) > 0)
    .map((h) => ({
      t: monthIndex(first, h.month),
      wor: (h.water ?? 0) / h.oil,
    }));
  if (pts.length < 6) return null;
  const tail = pts.slice(-24);
  const xs = tail.map((p) => p.t);
  const ys = tail.map((p) => Math.log(p.wor));
  const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
  const my = ys.reduce((a, y) => a + y, 0) / ys.length;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const sxy = xs.reduce((a, x, i) => a + (x - mx) * (at(ys, i) - my), 0);
  const k = sxx > 0 ? Math.max(-0.05, Math.min(0.05, sxy / sxx)) : 0;
  const worNow = Math.exp(my + k * (at(xs, xs.length - 1) - mx));
  const cap = Math.max(worNow * 4, 50);
  const in120 = Math.min(cap, worNow * Math.exp(k * 120));
  return [{ value: worNow, endValue: in120, months: 120 }, { value: in120 }];
}

// ---------- reserve categories ----------

export const CATEGORIES = ["PDP", "PDNP", "PUD", "PROB", "POSS"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  PDP: "Proved developed producing",
  PDNP: "Proved developed non-producing",
  PUD: "Proved undeveloped",
  PROB: "Probable",
  POSS: "Possible",
};
export const PROVED: Category[] = ["PDP", "PDNP", "PUD"];
/** The whole SPE-PRMS (2018) tree: reserves, then contingent, then prospective. Incremental like PROB/POSS. */
export const RESOURCE_CATEGORIES = [...CATEGORIES, "C1", "C2", "C3", "U1", "U2", "U3"] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];
export const RESOURCE_CATEGORY_LABEL: Record<ResourceCategory, string> = {
  ...CATEGORY_LABEL,
  C1: "Contingent low (1C)",
  C2: "Contingent best, incremental (2C)",
  C3: "Contingent high, incremental (3C)",
  U1: "Prospective low (1U)",
  U2: "Prospective best, incremental (2U)",
  U3: "Prospective high, incremental (3U)",
};
export type ResourceClassCode = "1P" | "2P" | "3P" | "1C" | "2C" | "3C" | "1U" | "2U" | "3U";
const RESOURCE_CLASS_OF: Record<string, ResourceClassCode> = {
  C1: "1C",
  C2: "2C",
  C3: "3C",
  U1: "1U",
  U2: "2U",
  U3: "3U",
};
/** The cumulative class a category first counts in. Mirrors the Rust `class_of`. */
export const classOf = (c: string): ResourceClassCode =>
  PROVED.includes(c as Category)
    ? "1P"
    : c === "PROB"
      ? "2P"
      : (RESOURCE_CLASS_OF[c] ?? "3P");
export type ResourceClass = "reserves" | "contingent" | "prospective";
export const resourceClass = (c: string): ResourceClass =>
  c.startsWith("C") && c in RESOURCE_CLASS_OF
    ? "contingent"
    : c.startsWith("U") && c in RESOURCE_CLASS_OF
      ? "prospective"
      : "reserves";
export const isReserves = (c: string) => resourceClass(c) === "reserves";
/** Ruling 65: labelled the company's, never the engineer's risk factors. */
export const DEFAULT_RISK: Record<ResourceCategory, number> = {
  PDP: 1,
  PDNP: 0.9,
  PUD: 0.75,
  PROB: 0.5,
  POSS: 0.1,
  // Placeholders until the evaluator sets a chance of development or of discovery on the case.
  C1: 0.5,
  C2: 0.5,
  C3: 0.5,
  U1: 0.2,
  U2: 0.2,
  U3: 0.2,
};
/** Anything unrecognised is null, so the caller refuses it (ruling 66). */
export function normalizeCategory(raw: unknown): ResourceCategory | null {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s_-]/g, "");
  if (!s) return null;
  const map: Record<string, ResourceCategory> = {
    PDP: "PDP",
    PROVEDDEVELOPEDPRODUCING: "PDP",
    PDPRODUCING: "PDP",
    DEVELOPEDPRODUCING: "PDP",
    "1PDP": "PDP",
    PDNP: "PDNP",
    PDBP: "PDNP",
    BEHINDPIPE: "PDNP",
    PDSI: "PDNP",
    SHUTIN: "PDNP",
    PDNPRODUCING: "PDNP",
    PROVEDDEVELOPEDNONPRODUCING: "PDNP",
    PUD: "PUD",
    PROVEDUNDEVELOPED: "PUD",
    UNDEVELOPED: "PUD",
    PROB: "PROB",
    PROBABLE: "PROB",
    "2P": "PROB",
    PRB: "PROB",
    PROBABLEUNDEVELOPED: "PROB",
    PRUD: "PROB",
    POSS: "POSS",
    POSSIBLE: "POSS",
    "3P": "POSS",
    PS: "POSS",
    POSSIBLEUNDEVELOPED: "POSS",
    PSUD: "POSS",
    C1: "C1",
    "1C": "C1",
    CONTINGENT: "C1",
    CONTINGENTLOW: "C1",
    CONTINGENT1C: "C1",
    LOWCONTINGENT: "C1",
    C2: "C2",
    "2C": "C2",
    CONTINGENTBEST: "C2",
    CONTINGENT2C: "C2",
    BESTCONTINGENT: "C2",
    C3: "C3",
    "3C": "C3",
    CONTINGENTHIGH: "C3",
    CONTINGENT3C: "C3",
    HIGHCONTINGENT: "C3",
    U1: "U1",
    "1U": "U1",
    PROSPECTIVE: "U1",
    PROSPECTIVELOW: "U1",
    PROSPECTIVE1U: "U1",
    LOWPROSPECTIVE: "U1",
    U2: "U2",
    "2U": "U2",
    PROSPECTIVEBEST: "U2",
    PROSPECTIVE2U: "U2",
    BESTPROSPECTIVE: "U2",
    U3: "U3",
    "3U": "U3",
    PROSPECTIVEHIGH: "U3",
    PROSPECTIVE3U: "U3",
    HIGHPROSPECTIVE: "U3",
  };
  return map[s] ?? null;
}

// ---------- decks (ruling 61) ----------

export interface PricePoint {
  month: string;
  wti: number;
  hh: number;
}
export interface DeckExtend {
  oilPct?: number | null;
  gasPct?: number | null;
}
/** Extension beyond the last point is explicit on the deck and defaults to flat (ruling 61). */
export function deckReader(
  deck: PricePoint[],
  extend?: DeckExtend | null,
): (month: string) => PricePoint {
  if (!deck.length)
    throw new EngineRefused("deck_empty", "The price deck is empty.");
  const byMonth = new Map(deck.map((p) => [p.month, p]));
  const sorted = [...deck].sort((a, b) => a.month.localeCompare(b.month));
  const first = at(sorted, 0);
  const last = at(sorted, sorted.length - 1);
  const o = extend?.oilPct ?? 0;
  const g = extend?.gasPct ?? 0;
  return (month) => {
    const exact = byMonth.get(month);
    if (exact) return exact;
    if (month < first.month) return first;
    if (month > last.month) {
      if (!o && !g) return last;
      const years = Math.max(0, monthIndex(last.month, month)) / 12;
      return {
        month,
        wti: last.wti * (1 + o) ** years,
        hh: last.hh * (1 + g) ** years,
      };
    }
    // A hole inside the deck holds the point before it.
    let prior = first;
    for (const p of sorted) {
      if (p.month > month) break;
      prior = p;
    }
    return prior;
  };
}
export const priceAt = (
  deck: PricePoint[],
  month: string,
  extend?: DeckExtend | null,
) => deckReader(deck, extend)(month);

export function validateDeckCurve(
  curve: PricePoint[],
  opts: { minPoints?: number } = {},
): string[] {
  const problems: string[] = [];
  const minPoints = opts.minPoints ?? 12;
  if (!Array.isArray(curve) || curve.length < minPoints) {
    problems.push(
      `only ${Array.isArray(curve) ? curve.length : 0} month(s); at least ${minPoints} are needed`,
    );
    return problems;
  }
  const seen = new Set<string>();
  for (const p of curve) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month))
      problems.push(`"${p.month}" is not a month`);
    if (seen.has(p.month)) problems.push(`${p.month} appears twice`);
    seen.add(p.month);
    if (!(p.wti > 0 && p.wti < 500))
      problems.push(`${p.month}: WTI ${p.wti} is out of range`);
    if (!(p.hh > 0 && p.hh < 100))
      problems.push(`${p.month}: Henry Hub ${p.hh} is out of range`);
  }
  const months = curve.map((p) => p.month).sort();
  for (let i = 1; i < months.length; i++)
    if (monthIndex(at(months, i - 1), at(months, i)) !== 1)
      problems.push(`a gap after ${at(months, i - 1)}`);
  return problems;
}
/** Ruling 61: the stress deck, seeded WTI min(curve, $55), gas $3.25, for F-1 §4 screening. */
export const STRESS_WTI = 55;
export const STRESS_HH = 3.25;
export const stressDeck = (curve: PricePoint[]): PricePoint[] =>
  curve.map((p) => ({
    month: p.month,
    wti: Math.min(p.wti, STRESS_WTI),
    hh: STRESS_HH,
  }));
export const flatDeck = (
  start: string,
  wti: number,
  hh: number,
  months = FORECAST_HORIZON_MONTHS,
): PricePoint[] =>
  Array.from({ length: months }, (_, i) => ({
    month: addMonths(start, i),
    wti,
    hh,
  }));

// ---------- realized pricing and LOE statistics (ruling 60) ----------

export interface CostMonth {
  month: string;
  loe: number;
  gross_rev?: number;
  taxes?: number;
  net?: number;
  capex?: number;
  oil_rev?: number;
  gas_rev?: number;
  ngl_rev?: number;
  other_rev?: number;
  oil_vol?: number;
  gas_vol?: number;
  ngl_vol?: number;
}
export interface RealizedMonth {
  month: string;
  wti: number;
  hh: number;
  oilVol: number;
  oilRev: number;
  oilPrice: number;
  oilDiff: number;
  oilPctWti: number;
  gasVol: number;
  gasRev: number;
  gasPrice: number;
  gasDiff: number;
  nglVol: number;
  nglRev: number;
  nglPrice: number;
  nglPctWti: number;
  derived: boolean;
  outlier: boolean;
  note?: string;
}
export interface RealizedStat {
  months: number;
  usable: number;
  value: number;
  stdev: number;
  confidence: "none" | "low" | "medium" | "high";
}
export interface RealizedPricing {
  series: RealizedMonth[];
  oilDiff: RealizedStat;
  gasDiff: RealizedStat;
  oilPctWti: RealizedStat;
  nglPctWti: RealizedStat;
  nglYield: RealizedStat;
  firstMonth?: string;
  lastMonth?: string;
  windowMonths: number;
}
const meanOf = (xs: number[]) =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
const stdevOf = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};
function stat(values: number[], usable: number, months: number): RealizedStat {
  const value = meanOf(values);
  const sd = stdevOf(values);
  const confidence: RealizedStat["confidence"] = !values.length
    ? "none"
    : values.length >= 9 && (value === 0 || Math.abs(sd / value) < 0.25)
      ? "high"
      : values.length >= 6
        ? "medium"
        : "low";
  return { months, usable, value, stdev: sd, confidence };
}
export function realizedPricing(
  costs: CostMonth[],
  prod: ProdMonth[],
  deck: PricePoint[],
  opts: { nri?: number; window?: number; asOf?: string } = {},
): RealizedPricing {
  const window = opts.window ?? 12;
  const nri = opts.nri && opts.nri > 0 ? opts.nri : 1;
  const pm = new Map(prod.map((p) => [p.month, p]));
  const dm = new Map(deck.map((d) => [d.month, d]));
  const asOfMonth = (opts.asOf ?? "9999-12").slice(0, 7);
  const series: RealizedMonth[] = [];
  for (const c of costs
    .slice()
    .sort((a, b) => a.month.localeCompare(b.month))) {
    if (c.month > asOfMonth) continue;
    const bench = dm.get(c.month);
    if (!bench) continue;
    const p = pm.get(c.month);
    const oilRev = c.oil_rev ?? 0;
    const gasRev = c.gas_rev ?? 0;
    const nglRev = c.ngl_rev ?? 0;
    if (!oilRev && !gasRev && !nglRev) continue;
    const stmtOil = c.oil_vol ?? 0;
    const stmtGas = c.gas_vol ?? 0;
    const stmtNgl = c.ngl_vol ?? 0;
    const derived = !stmtOil && !stmtGas && !stmtNgl;
    const oilVol = stmtOil || (p ? p.oil * nri : 0);
    const gasVol = stmtGas || (p ? p.gas * nri : 0);
    const nglVol = stmtNgl || (p ? (p.ngl ?? 0) * nri : 0);
    const oilPrice = oilVol > 0 && oilRev > 0 ? oilRev / oilVol : 0;
    const gasPrice = gasVol > 0 && gasRev > 0 ? gasRev / gasVol : 0;
    const nglPrice = nglVol > 0 && nglRev > 0 ? nglRev / nglVol : 0;
    series.push({
      month: c.month,
      wti: bench.wti,
      hh: bench.hh,
      oilVol,
      oilRev,
      oilPrice,
      oilDiff: oilPrice ? oilPrice - bench.wti : 0,
      oilPctWti: oilPrice && bench.wti ? oilPrice / bench.wti : 0,
      gasVol,
      gasRev,
      gasPrice,
      gasDiff: gasPrice ? gasPrice - bench.hh : 0,
      nglVol,
      nglRev,
      nglPrice,
      nglPctWti: nglPrice && bench.wti ? nglPrice / bench.wti : 0,
      derived,
      outlier: false,
    });
  }
  for (const r of series) {
    const bad =
      (r.oilPrice > 0 && (r.oilPctWti < 0.3 || r.oilPctWti > 1.6)) ||
      (r.gasPrice > 0 &&
        r.hh > 0 &&
        (r.gasPrice / r.hh < 0.2 || r.gasPrice / r.hh > 2.5));
    if (bad) {
      r.outlier = true;
      r.note =
        "Realized price is far from the benchmark — likely a prior-period adjustment or a netted deduction.";
    }
  }
  const win = series.slice(-window);
  const clean = win.filter((r) => !r.outlier);
  const oilRows = clean.filter((r) => r.oilPrice > 0);
  const gasRows = clean.filter((r) => r.gasPrice > 0);
  const nglRows = clean.filter((r) => r.nglPrice > 0);
  const weighted = (
    rows: RealizedMonth[],
    rev: (r: RealizedMonth) => number,
    vol: (r: RealizedMonth) => number,
    bench: (r: RealizedMonth) => number,
  ) => {
    const v = rows.reduce((a, r) => a + vol(r), 0);
    if (!v) return 0;
    const realized = rows.reduce((a, r) => a + rev(r), 0) / v;
    const b = rows.reduce((a, r) => a + bench(r) * vol(r), 0) / v;
    return realized - b;
  };
  const oilDiffVal = weighted(
    oilRows,
    (r) => r.oilRev,
    (r) => r.oilVol,
    (r) => r.wti,
  );
  const gasDiffVal = weighted(
    gasRows,
    (r) => r.gasRev,
    (r) => r.gasVol,
    (r) => r.hh,
  );
  const yields = clean
    .filter((r) => r.gasVol > 0)
    .map((r) => (r.nglVol / r.gasVol) * 1000);
  return {
    series,
    oilDiff: {
      ...stat(
        oilRows.map((r) => r.oilDiff),
        oilRows.length,
        win.length,
      ),
      value: oilDiffVal,
    },
    gasDiff: {
      ...stat(
        gasRows.map((r) => r.gasDiff),
        gasRows.length,
        win.length,
      ),
      value: gasDiffVal,
    },
    oilPctWti: stat(
      oilRows.map((r) => r.oilPctWti),
      oilRows.length,
      win.length,
    ),
    nglPctWti: stat(
      nglRows.map((r) => r.nglPctWti),
      nglRows.length,
      win.length,
    ),
    nglYield: stat(yields, yields.length, win.length),
    firstMonth: win[0]?.month,
    lastMonth: win.at(-1)?.month,
    windowMonths: window,
  };
}

export interface LoeStats {
  months: number;
  avgMonthly: number;
  avgMonthly12: number;
  perBoe: number;
  fixed: number;
  varPerBoe: number;
  r2: number;
  series: { month: string; loe: number; boe: number; perBoe: number }[];
  last12: { loe: number; boe: number };
}
export function loeStats(
  costs: CostMonth[],
  prod: ProdMonth[],
  knobs: ReserveKnobs = DEFAULT_KNOBS,
): LoeStats {
  const pm = new Map(prod.map((p) => [p.month, p]));
  const rows = costs
    .filter((c) => c.loe > 0)
    .map((c) => {
      const p = pm.get(c.month);
      const boe = p ? p.oil + p.gas / knobs.boeGas + (p.ngl ?? 0) : 0;
      return {
        month: c.month,
        loe: c.loe,
        boe,
        perBoe: boe > 0 ? c.loe / boe : 0,
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
  const n = rows.length;
  if (!n)
    return {
      months: 0,
      avgMonthly: 0,
      avgMonthly12: 0,
      perBoe: 0,
      fixed: 0,
      varPerBoe: 0,
      r2: 0,
      series: rows,
      last12: { loe: 0, boe: 0 },
    };
  const avg = rows.reduce((a, r) => a + r.loe, 0) / n;
  const l12 = rows.slice(-12);
  const loe12 = l12.reduce((a, r) => a + r.loe, 0);
  const boe12 = l12.reduce((a, r) => a + r.boe, 0);
  const withBoe = rows.filter((r) => r.boe > 0);
  let fixed = avg;
  let varPerBoe = 0;
  let r2 = 0;
  if (withBoe.length >= 6) {
    const mx = withBoe.reduce((a, r) => a + r.boe, 0) / withBoe.length;
    const my = withBoe.reduce((a, r) => a + r.loe, 0) / withBoe.length;
    const sxx = withBoe.reduce((a, r) => a + (r.boe - mx) ** 2, 0);
    const sxy = withBoe.reduce((a, r) => a + (r.boe - mx) * (r.loe - my), 0);
    let b = sxx > 0 ? sxy / sxx : 0;
    let a = my - b * mx;
    if (b < 0) {
      b = 0;
      a = my;
    }
    if (a < 0) {
      a = 0;
      b =
        withBoe.reduce((s, r) => s + r.loe, 0) /
        Math.max(
          1,
          withBoe.reduce((s, r) => s + r.boe, 0),
        );
    }
    const sst = withBoe.reduce((s, r) => s + (r.loe - my) ** 2, 0);
    const sse = withBoe.reduce((s, r) => s + (r.loe - (a + b * r.boe)) ** 2, 0);
    r2 = sst > 0 ? Math.max(0, 1 - sse / sst) : 0;
    fixed = a;
    varPerBoe = b;
  }
  return {
    months: n,
    avgMonthly: avg,
    avgMonthly12: l12.length ? loe12 / l12.length : avg,
    perBoe: boe12 > 0 ? loe12 / boe12 : 0,
    fixed,
    varPerBoe,
    r2,
    series: rows,
    last12: { loe: loe12, boe: boe12 },
  };
}

// ---------- forecasts (rulings 55, 56) ----------

export interface StreamFit extends ArpsParams {
  rmse?: number;
  r2?: number;
  months?: number;
  anchorRate?: number;
  fitAt?: string;
  shift?: number;
  /** Ruling 56: the 0.33-3 anchor clamp bound, and the result says so. */
  anchorClamped?: boolean;
  /** Fewer than three producing months: this stream was not fitted. */
  refused?: boolean;
}
export type StreamModel = StreamFit | SegmentedStream;
export interface Ratios {
  gor?: Trend | null;
  nglYield?: Trend | null;
  wor?: Trend | null;
  waterCut?: Trend | null;
}
export type ForecastMode = "auto" | "manual" | "type_curve" | "segments";
export interface ForecastParams {
  oil: StreamModel;
  gas: StreamModel;
  water?: StreamModel | null;
  ratios?: Ratios;
  /** Month index of the first forecast month, from first production. */
  tStart: number;
  firstProdMonth: string;
  mode: ForecastMode;
  notes: string[];
  /** Ruling 58, defect 24: the clock comes from data. True when the case has production history. */
  hasHistory?: boolean;
}
export interface ForecastInput {
  history: ProdMonth[];
  asOf: string;
  mode: ForecastMode;
  oilOverride?: Partial<ArpsParams> | null;
  gasOverride?: Partial<ArpsParams> | null;
  typeCurve?: { oil: ArpsParams; gas: ArpsParams } | null;
  segments?: {
    oil?: SegmentedStream | null;
    gas?: SegmentedStream | null;
    water?: SegmentedStream | null;
  } | null;
  ratios?: Ratios | null;
  startMonth?: string | null;
  firstProdDate?: string | null;
  fitWindowMonths?: number;
  form?: ArpsForm;
  knobs?: ReserveKnobs;
}
/** One month of a stream on its real time axis (ruling 56). */
export interface StreamMonth {
  t: number;
  month: string;
  vol: number;
  /** Days on, or 0 when unknown (the calendar is used then). */
  daysOn: number;
}
/**
 * Ruling 56: true time. A shut-in month neither shifts later months left nor counts as a zero in the
 * error; the rate is volume over days on where known. Qi is anchored to the last `anchorMonths` producing
 * months and if the 0.33-3 clamp binds the fit says so.
 */
export function fitStream(
  months: StreamMonth[],
  opts: {
    dmin: number;
    anchorMonths: number;
    bMax: number;
    window?: number;
    form?: ArpsForm;
  },
): StreamFit {
  const pts = months
    .filter((m) => m.vol > 0)
    .map((m) => ({
      t: m.t,
      rate: m.vol / (m.daysOn > 0 ? m.daysOn : daysInMonth(m.month)),
    }));
  if (pts.length < 3)
    return {
      qi: 0,
      di: 0.3,
      b: 0.8,
      dmin: opts.dmin,
      rmse: 0,
      r2: 0,
      months: pts.length,
      refused: true,
    };
  const win = opts.window ? pts.slice(-opts.window) : pts;
  const f = fitArps(win, { dmin: opts.dmin, form: opts.form, bMax: opts.bMax });
  const params: StreamFit = {
    qi: f.qi,
    di: f.di,
    b: f.b,
    dmin: f.dmin,
    form: f.form,
    rmse: f.rmse,
    r2: f.r2,
    months: f.months,
    shift: f.shift,
  };
  const recent = pts.slice(-opts.anchorMonths);
  const actual = recent.reduce((a, p) => a + p.rate, 0) / recent.length;
  const model =
    recent.reduce(
      (a, p) => a + rateAt(params, Math.max(0, p.t - f.shift) + 0.5),
      0,
    ) / recent.length;
  const scale = model > 0 && actual > 0 ? actual / model : 1;
  const clamped = Math.min(3, Math.max(0.33, scale));
  params.qi *= clamped;
  params.anchorRate = actual;
  if (clamped !== scale) params.anchorClamped = true;
  return params;
}
const DEF_STREAM: ArpsParams = { qi: 0, di: 0.3, b: 0.8, dmin: 0.06 };
/** The Arps view of any stream. A segmented stream reports its last Arps segment, for display. */
export function arpsOf(s: StreamModel | null | undefined): StreamFit {
  if (!s) return { ...DEF_STREAM };
  if (!isSegmented(s)) return s;
  const last =
    [...s.segments].reverse().find((x) => x.kind === "arps") ??
    at(s.segments, s.segments.length - 1);
  return {
    qi: last.qi ?? 0,
    di: last.di ?? 0.3,
    b: last.b ?? 0.8,
    dmin: last.dmin ?? 0.06,
    form: last.form,
    shift: s.shift,
  };
}
function modelRate(s: StreamModel | null | undefined, t: number): number {
  if (!s) return 0;
  const shift = s.shift ?? 0;
  return isSegmented(s)
    ? anyRate(s, t - shift)
    : rateAt(s, Math.max(0, t - shift));
}
export const streamRate = (s: StreamModel, t: number) => modelRate(s, t);

const strip = (o: Partial<ArpsParams>) => {
  const out: Partial<ArpsParams> = {};
  for (const k of ["qi", "di", "b", "dmin"] as const) {
    const v = o[k];
    if (v !== undefined && v !== null && Number.isFinite(Number(v)))
      out[k] = Number(v);
  }
  if (o.form) out.form = o.form;
  return out;
};

export function buildForecast(i: ForecastInput): ForecastParams {
  const knobs = i.knobs ?? DEFAULT_KNOBS;
  const dmin = knobs.dminDefault;
  const anchorMonths = knobs.anchorMonths;
  const notes: string[] = [];
  const hist = [...i.history].sort((a, b) => a.month.localeCompare(b.month));
  const producing = hist.filter((h) => h.oil > 0 || h.gas > 0);
  const firstForecast = addMonths(ym(i.asOf), 1); // Ruling 58, defect 21.
  const firstProd =
    i.firstProdDate?.slice(0, 7) ??
    producing[0]?.month ??
    i.startMonth?.slice(0, 7) ??
    firstForecast;
  const tOf = (m: string) => monthIndex(firstProd, m);
  const tAsOf = Math.max(0, tOf(firstForecast));
  let oil: StreamModel;
  let gas: StreamModel;
  let tStart = tAsOf;
  let mode = i.mode;
  let water: StreamModel | null = null;
  let hasHistory = producing.length > 0;
  if (mode === "type_curve" || (!hist.length && i.typeCurve)) {
    if (!i.typeCurve)
      throw new EngineRefused(
        "type_curve_required",
        "Type curve mode needs a type curve.",
      );
    oil = { ...i.typeCurve.oil };
    gas = { ...i.typeCurve.gas };
    tStart = 0;
    mode = "type_curve";
    hasHistory = false;
    notes.push("Type curve from first production");
  } else {
    const series = (f: (h: ProdMonth) => number): StreamMonth[] =>
      hist.map((h) => ({
        t: tOf(h.month),
        month: h.month,
        vol: f(h),
        daysOn: h.days ?? 0,
      }));
    const opts = {
      dmin,
      anchorMonths,
      bMax: knobs.fitBMax,
      window: i.fitWindowMonths,
      form: i.form,
    };
    oil = fitStream(
      series((h) => h.oil),
      opts,
    );
    gas = fitStream(
      series((h) => h.gas),
      opts,
    );
    if (hist.some((h) => (h.water ?? 0) > 0))
      water = fitStream(
        series((h) => h.water ?? 0),
        { ...opts, form: undefined },
      );
    if (arpsOf(oil).refused && arpsOf(gas).refused)
      notes.push(
        "Not enough production history to fit (need ≥3 producing months) — enter parameters manually or assign a type curve.",
      );
    else {
      const used = Math.max(arpsOf(oil).months ?? 0, arpsOf(gas).months ?? 0);
      notes.push(
        `Auto-fit on ${used} months; qi anchored to the last ${anchorMonths} months' average rate.`,
      );
      for (const [name, s] of [
        ["Oil", oil],
        ["Gas", gas],
      ] as const)
        if (arpsOf(s).anchorClamped)
          notes.push(
            `${name}: the 0.33-3 anchor clamp bound, so the fit does not reach the recent rate.`,
          );
    }
  }
  const rebase = (
    s: StreamModel,
    o: Partial<ArpsParams> | null | undefined,
  ): StreamModel => {
    if (!o || !Object.keys(strip(o)).length) return s;
    const rateNow = streamRate(s, tStart + 0.5);
    const base: StreamFit = isSegmented(s) ? { ...DEF_STREAM } : { ...s };
    const next: StreamFit = { ...base, ...strip(o) };
    delete next.shift;
    delete next.refused;
    if (o.qi === undefined || !Number.isFinite(Number(o.qi))) next.qi = rateNow;
    next.shift = tStart;
    assertArps(next, "Override", knobs);
    return next;
  };
  if (i.oilOverride && Object.keys(strip(i.oilOverride)).length) {
    oil = rebase(oil, i.oilOverride);
    notes.push(
      i.oilOverride.qi !== undefined
        ? "Oil rate set manually from the forecast start."
        : "Oil decline set manually; the rate is held at today's forecast rate.",
    );
    if (mode !== "type_curve") mode = "manual";
  }
  if (i.gasOverride && Object.keys(strip(i.gasOverride)).length) {
    gas = rebase(gas, i.gasOverride);
    notes.push(
      i.gasOverride.qi !== undefined
        ? "Gas rate set manually from the forecast start."
        : "Gas decline set manually; the rate is held at today's forecast rate.",
    );
    if (mode !== "type_curve") mode = "manual";
  }
  if (i.segments?.oil?.segments?.length) {
    oil = { segments: i.segments.oil.segments, shift: tStart, endMonths: i.segments.oil.endMonths ?? null };
    mode = "segments";
    notes.push(
      `Oil: ${i.segments.oil.segments.length} segment(s) from the forecast start.`,
    );
  }
  if (i.segments?.gas?.segments?.length) {
    gas = { segments: i.segments.gas.segments, shift: tStart, endMonths: i.segments.gas.endMonths ?? null };
    mode = "segments";
    notes.push(
      `Gas: ${i.segments.gas.segments.length} segment(s) from the forecast start.`,
    );
  }
  if (i.segments?.water?.segments?.length)
    water = { segments: i.segments.water.segments, shift: tStart, endMonths: i.segments.water.endMonths ?? null };
  const ratios = i.ratios ?? undefined;
  if (ratios?.gor?.length) notes.push("Gas forecast from oil × GOR trend.");
  if (ratios?.wor?.length || ratios?.waterCut?.length)
    notes.push("Water forecast from a ratio trend.");
  return {
    oil,
    gas,
    water,
    ratios,
    tStart,
    firstProdMonth: firstProd,
    mode,
    notes,
    hasHistory,
  };
}

// ---------- ownership (ruling 59) ----------

export interface OwnershipStep {
  /** Ruling 59: `lease_end` is new. An ORRI's revenue ends at that month; a working interest ends with ARO. */
  trigger: "start" | "month" | "payout" | "lease_end" | "irr" | "volume";
  month?: string | null;
  payoutMultiple?: number | null;
  payoutUsd?: number | null;
  /** Payout on the gross (8/8) cash flow instead of the net; with investments or not; with interest on the unpaid
   * balance and a discount rate on the flows (PHDWin's payout options). */
  payoutBasis?: "net" | "gross" | null;
  payoutInvest?: boolean | null;
  payoutInterest?: number | null;
  payoutDisc?: number | null;
  /** For `irr`: the step starts once the cash flow so far earns this annual rate (its PV at the rate reaches 0). */
  irrHurdle?: number | null;
  /** For `volume`: the step starts once this much gross BOE has been produced from the first forecast month. */
  cumBoe?: number | null;
  wi: number;
  nri?: number | null;
  /** Revenue interests by product, when oil, gas and NGL are owned differently; missing means `nri`. */
  nriOil?: number | null;
  nriGas?: number | null;
  nriNgl?: number | null;
  capexWi?: number | null;
  label?: string | null;
}
export interface Ownership {
  royalty?: number;
  orri?: number;
  other?: number;
  steps: OwnershipStep[];
}
export const nriOf = (
  step: { wi: number; nri?: number | null },
  o: Ownership,
) =>
  step.nri != null
    ? step.nri
    : Math.max(
        0,
        step.wi * (1 - (o.royalty ?? 0) - (o.orri ?? 0) - (o.other ?? 0)),
      );
/** The triggers that move the interest on a result of the run (not on a date). */
export const isHurdle = (t: OwnershipStep["trigger"]) => t === "payout" || t === "irr" || t === "volume";
/** Which interest a stream is figured on: the revenue interest, the working interest, or 8/8 (gross). */
export type StreamBasis = "nri" | "wi" | "gross";
export interface Streams {
  /** Severance and production taxes (and a tax model's dollar rates and local tax). */
  tax?: StreamBasis | null;
  adVal?: StreamBasis | null;
  /** Operating costs: lease operating, water, overhead. */
  opex?: StreamBasis | null;
  capex?: StreamBasis | null;
}

export const simpleOwnership = (wi: number, nri: number): Ownership => ({
  steps: [{ trigger: "start", wi, nri }],
});

// ---------- taxes (ruling 60) ----------

export interface SeveranceRates {
  oil: number;
  gas: number;
  ngl?: number;
  note?: string;
  /** A dollar rate on top of the percentage (PHDWin's StateTaxOilDollarRate): $ a barrel of oil and NGL, $ an mcf of gas. */
  oilPerBbl?: number | null;
  gasPerMcf?: number | null;
  /** Local (county, school, ad valorem) tax, a fraction of revenue, on top. */
  local?: number | null;
  /** Local tax on revenue less the severance tax paid (as Texas local tax is figured), not on the whole revenue. */
  localAfterSev?: boolean | null;
  /** Sliding scales and tranches: the oil or gas rate set by price or by daily rate (see scaledRate). */
  scales?: TaxScale[] | null;
  /** A balance pool: dollars of tax credit used up month by month before any of these taxes is paid. */
  creditPool?: number | null;
}
/** A sliding scale (the whole volume at the tier's rate) or tranches (each slice of the daily rate at its own rate). */
export interface TaxScale {
  stream: "oil" | "gas";
  by: "price" | "rate";
  kind: "sliding" | "tranche";
  /** In order; the last may have upTo null (no top). Price in $/bbl or $/mcf; rate in bbl/d or mcf/d, gross. */
  tiers: { upTo: number | null; rate: number }[];
}
/** The rate a scale gives at this price and gross daily rate. */
export function scaledRate(sc: TaxScale, price: number, perDay: number): number {
  const v = sc.by === "price" ? price : perDay;
  const tiers = sc.tiers.length ? sc.tiers : [{ upTo: null, rate: 0 }];
  if (sc.kind === "sliding" || sc.by === "price") {
    const t = tiers.find((x) => x.upTo == null || v <= x.upTo) ?? tiers[tiers.length - 1]!;
    return t.rate;
  }
  // Tranches on the daily rate: the first upTo at the first rate, the next slice at the next, and so on.
  if (!(v > 0)) return tiers[0]!.rate;
  let left = v;
  let from = 0;
  let tax = 0;
  for (const t of tiers) {
    const top = t.upTo ?? Infinity;
    const slice = Math.max(0, Math.min(left, top - from));
    tax += slice * t.rate;
    left -= slice;
    from = top;
    if (left <= 0) break;
  }
  return tax / v;
}
export interface StateSeverance {
  state: string;
  name: string;
  /** Ruling 60: the seed values are the old app's and unverified (section 5 #20). */
  reviewedOn: string | null;
  base: SeveranceRates;
  incentives: Record<string, SeveranceRates & { label: string }>;
}
export interface SeveranceChoice {
  /** `model`: a tax model of the project's (settings.taxModels), resolved into `model` before the run. */
  source: "market" | "state" | "case" | "model";
  modelId?: string | null;
  model?: (SeveranceRates & { name?: string }) | null;
  state?: string | null;
  incentive?: string | null;
  incentiveUntil?: string | null;
  oil?: number | null;
  gas?: number | null;
  ngl?: number | null;
}
export interface SeveranceResult {
  oil: number;
  gas: number;
  ngl: number;
  basis: string;
  /** The rest of the model, when it has them. */
  extra?: Pick<SeveranceRates, "oilPerBbl" | "gasPerMcf" | "local" | "localAfterSev" | "scales" | "creditPool"> | null;
  /** Ruling 60, defect 23: said when NGL falls back to the oil rate. */
  nglNote: string | null;
}
const NGL_FALLBACK = "NGL at the oil rate, since no NGL rate is given.";
/** Precedence: case over state over market. An incentive with an end month reverts to base after it. */
export function severanceFor(
  choice: SeveranceChoice,
  market: {
    sev_tax_oil_pct: number;
    sev_tax_gas_pct: number;
    sev_tax_ngl_pct?: number | null;
  },
  month: string,
  table: Record<string, StateSeverance> = {},
): SeveranceResult {
  const out = (
    oil: number,
    gas: number,
    ngl: number | null | undefined,
    basis: string,
    extra?: SeveranceRates | null,
  ): SeveranceResult => ({
    oil,
    gas,
    ngl: ngl ?? oil,
    basis,
    nglNote: ngl == null ? NGL_FALLBACK : null,
    extra: extra && (extra.oilPerBbl || extra.gasPerMcf || extra.local || extra.scales?.length || extra.creditPool) ? extra : null,
  });
  if (choice.source === "model" && choice.model)
    return out(choice.model.oil, choice.model.gas, choice.model.ngl, choice.model.name ?? "tax model", choice.model);
  if (choice.source === "case" && choice.oil != null && choice.gas != null)
    return out(choice.oil, choice.gas, choice.ngl, "case");
  if (choice.source === "state" && choice.state) {
    const st = table[choice.state.toUpperCase()];
    if (st) {
      const inc = choice.incentive ? st.incentives[choice.incentive] : null;
      const active =
        inc &&
        (!choice.incentiveUntil || month <= choice.incentiveUntil.slice(0, 7));
      if (active && inc)
        return out(inc.oil, inc.gas, inc.ngl, `${st.state} · ${inc.label}`, { ...st.base, ...inc });
      return out(
        st.base.oil,
        st.base.gas,
        st.base.ngl,
        `${st.state} statutory`,
        st.base,
      );
    }
  }
  return out(
    market.sev_tax_oil_pct,
    market.sev_tax_gas_pct,
    market.sev_tax_ngl_pct,
    "market",
  );
}

export interface IncomeTaxParams {
  enabled: boolean;
  federalRate: number;
  stateRate: number;
  idcPct: number;
  idcExpensePct: number;
  tangibleMethod: "macrs7" | "uop";
  depletionMethod: "cost" | "percentage" | "greater";
  percentageDepletionRate: number;
  percentageDepletionNetIncomeCap: number;
  leaseholdCostUsd: number;
  lossCarryforward: boolean;
  severanceDeductible: boolean;
}
/** On by default for analysis and shown both ways; never a NAV concept (rulings 15, 60). */
export const DEFAULT_INCOME_TAX: IncomeTaxParams = {
  enabled: true,
  federalRate: 0.21,
  stateRate: 0,
  idcPct: 0.7,
  idcExpensePct: 1,
  tangibleMethod: "macrs7",
  depletionMethod: "greater",
  percentageDepletionRate: 0.15,
  percentageDepletionNetIncomeCap: 1,
  leaseholdCostUsd: 0,
  lossCarryforward: true,
  severanceDeductible: true,
};
export const MACRS_7 = [
  0.1429, 0.2449, 0.1749, 0.1249, 0.0893, 0.0892, 0.0893, 0.0446,
];
export interface TaxRow {
  idcExpense: number;
  depreciation: number;
  depletion: number;
  taxableIncome: number;
  incomeTax: number;
  carryforwardUsed: number;
}
const NO_TAX: TaxRow = {
  idcExpense: 0,
  depreciation: 0,
  depletion: 0,
  taxableIncome: 0,
  incomeTax: 0,
  carryforwardUsed: 0,
};
const idcOf = (r: { capex: number; capexSplit?: { capex: number; idc: number } }, p: IncomeTaxParams) =>
  r.capexSplit ? r.capexSplit.idc + (r.capex - r.capexSplit.capex) * p.idcPct : r.capex * p.idcPct;
export function incomeTaxRows(
  rows: {
    grossRev: number;
    taxes: number;
    loe: number;
    overhead: number;
    capex: number;
    capexSplit?: { capex: number; idc: number };
  /** Capital this month that goes into service later: its tangible part starts depreciating `months` on. */
  capexLater?: { usd: number; months: number }[];
    aro: number;
    netOil: number;
    netGas: number;
  }[],
  p: IncomeTaxParams,
  opts: { remainingBoeAtStart: number; boeGas?: number } = {
    remainingBoeAtStart: 0,
  },
): TaxRow[] {
  if (!p.enabled) return rows.map(() => ({ ...NO_TAX }));
  const boeGas = opts.boeGas ?? DEFAULT_KNOBS.boeGas;
  const rate = p.federalRate + p.stateRate * (1 - p.federalRate);
  const dep = new Array<number>(rows.length).fill(0);
  const idcDeferred = new Array<number>(rows.length).fill(0);
  let basisLeft = p.leaseholdCostUsd;
  let boeLeft = opts.remainingBoeAtStart;
  let carry = 0;
  rows.forEach((row, i) => {
    const capex = row.capex;
    if (capex <= 0) return;
    const idc = idcOf(row, p);
    const tangible = capex - idc;
    const deferredIdc = idc * (1 - p.idcExpensePct);
    for (let k = 0; k < 60 && i + k < rows.length; k++)
      idcDeferred[i + k] = at(idcDeferred, i + k) + deferredIdc / 60;
    // Capital that goes into service later depreciates from then (its tangible share, pro rata).
    const tangShare = capex > 0 ? tangible / capex : 0;
    const parts: { amt: number; from: number }[] = [];
    let later = 0;
    for (const l of row.capexLater ?? []) {
      parts.push({ amt: l.usd * tangShare, from: i + l.months });
      later += l.usd * tangShare;
    }
    parts.push({ amt: tangible - later, from: i });
    if (p.tangibleMethod === "macrs7") {
      for (const part of parts)
        for (let y = 0; y < MACRS_7.length; y++)
          for (let m = 0; m < 12; m++) {
            const idx = part.from + y * 12 + m;
            if (idx < rows.length)
              dep[idx] = at(dep, idx) + (part.amt * at(MACRS_7, y)) / 12;
          }
    } else basisLeft += tangible;
  });
  return rows.map((r, i) => {
    const idcExpense = r.capex > 0 ? idcOf(r, p) * p.idcExpensePct : 0;
    const boeThisMonth = r.netOil + r.netGas / boeGas;
    let costDepl = 0;
    if (basisLeft > 0 && boeLeft > 0 && boeThisMonth > 0)
      costDepl = Math.min(basisLeft, basisLeft * (boeThisMonth / boeLeft));
    const grossIncome = r.grossRev - (p.severanceDeductible ? r.taxes : 0);
    const netBeforeDepl =
      grossIncome -
      r.loe -
      r.overhead -
      idcExpense -
      at(dep, i) -
      at(idcDeferred, i);
    const pctDepl = Math.max(
      0,
      Math.min(
        grossIncome * p.percentageDepletionRate,
        netBeforeDepl * p.percentageDepletionNetIncomeCap,
      ),
    );
    const depletion =
      p.depletionMethod === "cost"
        ? costDepl
        : p.depletionMethod === "percentage"
          ? pctDepl
          : Math.max(costDepl, pctDepl);
    if (depletion > 0 && costDepl > 0 && depletion === costDepl)
      basisLeft -= costDepl;
    boeLeft = Math.max(0, boeLeft - boeThisMonth);
    let taxable = netBeforeDepl - depletion - r.aro;
    let carryUsed = 0;
    if (p.lossCarryforward) {
      if (taxable < 0) {
        carry += -taxable;
        taxable = 0;
      } else if (carry > 0) {
        carryUsed = Math.min(carry, taxable);
        carry -= carryUsed;
        taxable -= carryUsed;
      }
    } else taxable = Math.max(0, taxable);
    return {
      idcExpense,
      depreciation: at(dep, i) + at(idcDeferred, i),
      depletion,
      taxableIncome: taxable,
      incomeTax: taxable * rate,
      carryforwardUsed: carryUsed,
    };
  });
}

// ---------- case economics (ruling 58) ----------

export interface Market {
  oil_diff: number;
  gas_diff: number;
  btu_factor: number;
  ngl_pct_wti: number;
  ngl_yield_bbl_per_mmcf: number;
  gathering_per_mcf: number;
  transport_per_bbl: number;
  sev_tax_oil_pct: number;
  sev_tax_gas_pct: number;
  sev_tax_ngl_pct?: number | null;
  ad_val_pct: number;
  water_disposal_per_bbl?: number;
  /** Share of wellhead gas used as fuel, flared or taken out in processing (0 if missing). */
  shrink_pct?: number | null;
  /** Processing fee per wellhead mcf. */
  processing_per_mcf?: number | null;
  /** Percent-of-proceeds: the producer's share of residue gas and NGL value (1 if missing). */
  pop_pct?: number | null;
  /** NGL transport and fractionation, per bbl. */
  ngl_tf_per_bbl?: number | null;
}
export interface EconLimit {
  mode: "cashflow" | "rate" | "both" | "none";
  lossUsd: number;
  consecutiveMonths: number;
  minRateBoePerDay: number;
  maxLifeMonths: number;
  /** The limit is not tested before this many months from the first forecast month (0: from the second month). */
  minLifeMonths?: number;
  /** Minimum gross oil (bbl/d) and gas (mcf/d) rates; with the BOE rate, the case ends when every minimum set is missed. */
  minOilPerDay?: number;
  minGasPerDay?: number;
  /** Leave overhead out of the cash flow the limit tests (it is still charged). */
  excludeOverhead?: boolean;
  /**
   * "first": end at the first run of losing months. "last": run on to the last month that clears the limit.
   * "max": stop where cumulative cash flow peaks (PHDWin's Max Cum Cash Flow).
   */
  cut?: "first" | "last" | "max";
  /** YYYY-MM the case stops whatever its cash flow, with plugging that month. */
  stopMonth?: string | null;
}
export const DEFAULT_ECON_LIMIT: EconLimit = {
  mode: "cashflow",
  lossUsd: 0,
  consecutiveMonths: 3,
  minRateBoePerDay: 0,
  maxLifeMonths: FORECAST_HORIZON_MONTHS,
};
/** Ruling 63: all fifteen knobs, each neutral by default. Scenarios never touch the case. */
export interface Adjust {
  oilPriceMult?: number;
  gasPriceMult?: number;
  oilPriceAdd?: number;
  gasPriceAdd?: number;
  loeMult?: number;
  capexMult?: number;
  volumeMult?: number;
  declineMult?: number;
  delayMonths?: number;
  costEscPct?: number | null;
  overheadMult?: number;
  aroMult?: number;
  waterMult?: number;
  nglYieldMult?: number;
  dminAdd?: number;
}
export type AdjustKey = keyof Adjust;
export const ADJUST_KEYS: {
  key: AdjustKey;
  label: string;
  kind: "mult" | "add_usd" | "months" | "pct" | "add_frac";
  neutral: number;
}[] = [
  { key: "oilPriceMult", label: "Oil price", kind: "mult", neutral: 1 },
  { key: "gasPriceMult", label: "Gas price", kind: "mult", neutral: 1 },
  {
    key: "oilPriceAdd",
    label: "Oil price adder ($/bbl)",
    kind: "add_usd",
    neutral: 0,
  },
  {
    key: "gasPriceAdd",
    label: "Gas price adder ($/MMBtu)",
    kind: "add_usd",
    neutral: 0,
  },
  { key: "loeMult", label: "Operating cost", kind: "mult", neutral: 1 },
  { key: "capexMult", label: "Capital", kind: "mult", neutral: 1 },
  { key: "volumeMult", label: "Volumes / EUR", kind: "mult", neutral: 1 },
  { key: "declineMult", label: "Decline rate (Di)", kind: "mult", neutral: 1 },
  {
    key: "delayMonths",
    label: "Development timing (months)",
    kind: "months",
    neutral: 0,
  },
  {
    key: "costEscPct",
    label: "Cost escalation (annual)",
    kind: "pct",
    neutral: 0,
  },
  { key: "overheadMult", label: "Overhead", kind: "mult", neutral: 1 },
  { key: "aroMult", label: "Plugging cost", kind: "mult", neutral: 1 },
  { key: "waterMult", label: "Water volumes", kind: "mult", neutral: 1 },
  { key: "nglYieldMult", label: "NGL yield", kind: "mult", neutral: 1 },
  {
    key: "dminAdd",
    label: "Terminal decline (additive)",
    kind: "add_frac",
    neutral: 0,
  },
];
// ---------- economics over time (release 2) ----------

/**
 * Operating costs from a month on (PHDWin expense segments, ARIES dated LOE lines). Each step holds until the
 * next; a field left out keeps the value in force before it. Values are in money of the step's own month:
 * escalation runs from the later of the step's month and the escalation start.
 */
export interface CostStep {
  from: string;
  loeFixed?: number | null;
  loeVarBoe?: number | null;
  loeOilBbl?: number | null;
  loeGasMcf?: number | null;
  overheadPerMonth?: number | null;
  waterPerBbl?: number | null;
}
/** Market terms (differentials, fees, tax rates, yields) from a month on; fields left out keep earlier values. */
export interface MarketStep {
  from: string;
  /** A blank (null) term keeps the earlier value. */
  market: { [K in keyof Market]?: Market[K] | null };
}
/** A fixed realized price for a period (a contract or a hedge on the product), in place of deck less differential. */
export interface PriceStep {
  from: string;
  /** Last month the price holds, inclusive; missing holds to the end. */
  to?: string | null;
  oil?: number | null;
  gas?: number | null;
  ngl?: number | null;
}
/**
 * A net profits interest carried by this working interest: the holder takes `pct` of the profit once earlier
 * losses (and capital, when `recoverCapex`) are made good. Paid as a burden in `taxes`, shown in `npi`.
 */
export interface NpiBurden {
  pct: number;
  recoverCapex?: boolean;
  from?: string | null;
}
type Dated = { from: string };
const sortedSteps = <T extends Dated>(xs: T[] | null | undefined): T[] =>
  (xs ?? []).filter((x) => x.from).map((x) => ({ ...x, from: x.from.slice(0, 7) })).sort((a, b) => a.from.localeCompare(b.from));
export interface CostsAt {
  loeFixed: number;
  loeVarBoe: number;
  loeOilBbl: number;
  loeGasMcf: number;
  overheadPerMonth: number;
  waterPerBbl: number;
  /** Month each value's escalation runs from. */
  since: Record<"loeFixed" | "loeVarBoe" | "loeOilBbl" | "loeGasMcf" | "overheadPerMonth" | "waterPerBbl", string>;
}
const COST_KEYS = ["loeFixed", "loeVarBoe", "loeOilBbl", "loeGasMcf", "overheadPerMonth", "waterPerBbl"] as const;
/** The operating costs in force in month `m`: the base values overlaid with every step from on or before it. */
export function costsAt(base: Omit<CostsAt, "since">, steps: CostStep[], m: string, escFrom: string): CostsAt {
  const out: CostsAt = { ...base, since: Object.fromEntries(COST_KEYS.map((k) => [k, escFrom])) as CostsAt["since"] };
  for (const st of steps) {
    if (st.from > m) break;
    for (const k of COST_KEYS) {
      const v = st[k];
      if (v != null) {
        out[k] = v;
        out.since[k] = st.from > escFrom ? st.from : escFrom;
      }
    }
  }
  return out;
}
export function marketAt(base: Market, steps: MarketStep[], m: string): Market {
  let out = base;
  for (const st of steps) {
    if (st.from > m) break;
    const clean = Object.fromEntries(Object.entries(st.market).filter(([, v]) => v != null));
    out = { ...out, ...clean };
  }
  return out;
}
export function fixedPriceAt(steps: PriceStep[], m: string): { oil: number | null; gas: number | null; ngl: number | null } {
  const out: { oil: number | null; gas: number | null; ngl: number | null } = { oil: null, gas: null, ngl: null };
  for (const st of steps) {
    if (st.from > m) break;
    if (st.to && m > st.to.slice(0, 7)) continue;
    if (st.oil != null) out.oil = st.oil;
    if (st.gas != null) out.gas = st.gas;
    if (st.ngl != null) out.ngl = st.ngl;
  }
  return out;
}

export interface ProjectAdd {
  id: string;
  name: string;
  kind: string;
  firstProdMonth: string;
  risk: number;
  oil: ArpsParams;
  gas: ArpsParams;
  capex: { month: string; usd: number }[];
  loeDeltaMonth: number;
  aroDeltaUsd: number;
  arrestPct: number;
}
export interface CaseEconInput {
  id: string;
  name: string;
  category: string;
  product: string;
  interestType: string;
  wi: number;
  nri: number;
  ownership?: Ownership | null;
  forecast: ForecastParams;
  market: Market;
  deck: PricePoint[];
  asOf: string;
  months?: number;
  deckExtend?: DeckExtend | null;
  rates?: number[];
  loeFixed: number;
  loeVarBoe: number;
  overheadPerMonth: number;
  /** `intangiblePct`: the intangible (IDC) share of this investment for income tax; missing uses the tax's IDC share. */
  /**
   * `wi`: this investment's own working interest (PHDWin's custom interest) instead of the case's. `inServiceMonths`:
   * months after it is spent before it goes into service, when its tangible part starts to depreciate.
   */
  capex: { month: string; usd: number; note?: string; escalate?: boolean; intangiblePct?: number | null; wi?: number | null; inServiceMonths?: number | null }[];
  aroUsd: number;
  salvageUsd?: number;
  waterDisposalPerBbl?: number | null;
  econLimitUsd: number;
  econLimit?: Partial<EconLimit> | null;
  costEscPct?: number | null;
  sevTaxOilPct?: number | null;
  sevTaxGasPct?: number | null;
  sevTaxNglPct?: number | null;
  adValPct?: number | null;
  severance?: SeveranceChoice | null;
  severanceTable?: Record<string, StateSeverance>;
  /** PHDWin's Streams settings: which interest each stream is figured on. Missing: taxes on NRI, costs on WI. */
  streams?: Streams | null;
  tax?: IncomeTaxParams | null;
  adjust?: Adjust | null;
  startMonth?: string | null;
  cumOil?: number;
  cumGas?: number;
  adds?: ProjectAdd[];
  knobs?: ReserveKnobs;
  /** Canadian Crown royalty, charged month by month with the severance taxes (engine/crown.ts). */
  crown?: CrownSpec | null;
  /** Operating cost per gross barrel of oil and per gross mcf of sales gas, on top of fixed and per-BOE costs. */
  loeOilBbl?: number | null;
  loeGasMcf?: number | null;
  /** Costs, market terms and fixed prices that change by date. */
  costSteps?: CostStep[] | null;
  marketSteps?: MarketStep[] | null;
  priceSteps?: PriceStep[] | null;
  /** Capital escalates at its own annual rate (missing: `costEscPct`). */
  capexEscPct?: number | null;
  /** Escalation runs from this month (missing: the first forecast month). */
  escStart?: string | null;
  /** A net profits interest this working interest pays. */
  npi?: NpiBurden | null;
  /** How volumes and discounting are figured (missing: the engine's mid-month conventions). */
  conventions?: Conventions | null;
  /** Case multiplier (copies of the well: volumes, costs and capital) and per-product volume multipliers. */
  multipliers?: Multipliers | null;
}
/**
 * Calculation conventions. The defaults are the engine's own (rate at mid-month times the month's days; monthly
 * compounding at mid-month). "PHDWin" conventions: volumes are the exact integral of the rate over the calendar
 * days of each month, and cash is discounted continuously, exp(-r·days/365.25), from the discount date to the
 * first of the next month (end-of-month cash), with capital at the start of its month (so capital in the first
 * month is not discounted).
 */
export interface Conventions {
  volumes?: "midpoint" | "calendar";
  discount?: "midMonth" | "endMonth" | "continuous";
  /** YYYY-MM-DD; missing: the first day of the first forecast month. */
  discountDate?: string | null;
}
export interface Multipliers {
  case?: number | null;
  oil?: number | null;
  gas?: number | null;
  water?: number | null;
}
export const PHDWIN_CONVENTIONS: Conventions = { volumes: "calendar", discount: "continuous" };
const DAY_MS = 86_400_000;
const dayNumber = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, dd ?? 1) / DAY_MS;
};
/** Days from a date (YYYY-MM-DD) to the first of month `m` (YYYY-MM). */
export const daysToMonthStart = (from: string, m: string) => dayNumber(`${m}-01`) - dayNumber(from);
const GL_X = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const GL_W = [0.23692688505618908, 0.47862867049936647, 0.5688888888888889, 0.47862867049936647, 0.23692688505618908];
/** Integral of f from a to b (five-point Gauss-Legendre in two halves). */
export function integrate(f: (x: number) => number, a: number, b: number): number {
  let out = 0;
  const half = (b - a) / 2;
  for (const [lo, hi] of [[a, a + half], [a + half, b]] as const) {
    const c = (lo + hi) / 2;
    const h = (hi - lo) / 2;
    for (let k = 0; k < 5; k++) out += GL_W[k]! * f(c + h * GL_X[k]!) * h;
  }
  return out;
}
/**
 * The discount factor for cash at the end of row i's month and for capital at its start, under the conventions.
 * The mid-month default is kept for both (capital there is mid-month too).
 */
export function discountFactors(months: string[], rate: number, conv?: Conventions | null): { cash: number[]; capital: number[] } {
  const method = conv?.discount ?? "midMonth";
  if (method === "midMonth") {
    const mr = (1 + rate) ** (1 / 12) - 1;
    const f = months.map((_, i) => 1 / (1 + mr) ** (i + 0.5));
    return { cash: f, capital: f };
  }
  const d0 = conv?.discountDate || (months[0] ? `${months[0]}-01` : "2000-01-01");
  const fac = (days: number) =>
    method === "continuous" ? Math.exp((-rate * days) / 365.25) : (1 + rate) ** (-days / 365.25);
  return {
    cash: months.map((m) => fac(daysToMonthStart(d0, addMonths(m, 1)))),
    capital: months.map((m) => fac(daysToMonthStart(d0, m))),
  };
}
/** Present value of rows' flows (capital split out so it can sit at the start of its month). */
export function pvRows(rows: { month: string; capex: number }[], flow: number[], rate: number, conv?: Conventions | null): number {
  if ((conv?.discount ?? "midMonth") === "midMonth") return pvOf(flow, rate);
  const f = discountFactors(rows.map((r) => r.month), rate, conv);
  return flow.reduce((a, x, i) => {
    const cap = rows[i]?.capex ?? 0;
    return a + (x + cap) * f.cash[i]! - cap * f.capital[i]!;
  }, 0);
}
/** The annual rate at which pvRows is zero (the IRR under non-default discounting). */
function irrRows(rows: { month: string; capex: number }[], flow: number[], conv: Conventions): number | null {
  if (!flow.some((x) => x < 0) || !flow.some((x) => x > 0)) return null;
  const f = (r: number) => pvRows(rows, flow, r, conv);
  let lo = -0.99;
  let hi = IRR_CEILING;
  if (f(hi) > 0) return IRR_CEILING;
  if (f(lo) < 0) return null;
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (f(m) > 0) lo = m;
    else hi = m;
  }
  return Math.max(-0.9999, Math.min((lo + hi) / 2, IRR_CEILING));
}
/** Scale a case by its case multiplier: costs and capital here, volumes in the monthly loop. */
function scaleCase(c: CaseEconInput): CaseEconInput {
  const k = c.multipliers?.case ?? 1;
  if (k === 1 || !(k >= 0)) return c;
  const mul = (x: number | null | undefined) => (x == null ? x : x * k);
  return {
    ...c,
    loeFixed: c.loeFixed * k,
    overheadPerMonth: c.overheadPerMonth * k,
    aroUsd: c.aroUsd * k,
    salvageUsd: mul(c.salvageUsd) ?? undefined,
    capex: c.capex.map((x) => ({ ...x, usd: x.usd * k })),
    costSteps: c.costSteps?.map((x) => ({ ...x, loeFixed: mul(x.loeFixed), overheadPerMonth: mul(x.overheadPerMonth) })),
    adds: c.adds?.map((a) => ({
      ...a,
      capex: a.capex.map((x) => ({ ...x, usd: x.usd * k })),
      loeDeltaMonth: a.loeDeltaMonth * k,
      aroDeltaUsd: a.aroDeltaUsd * k,
    })),
    multipliers: {
      case: 1,
      oil: (c.multipliers?.oil ?? 1) * k,
      gas: (c.multipliers?.gas ?? 1) * k,
      water: (c.multipliers?.water ?? 1) * k,
    },
  };
}
export interface EconRow {
  month: string;
  t: number;
  oil: number;
  gas: number;
  ngl: number;
  water: number;
  netOil: number;
  netGas: number;
  netNgl: number;
  wi: number;
  nri: number;
  wti: number;
  hh: number;
  oilPrice: number;
  gasPrice: number;
  nglPrice: number;
  grossRev: number;
  taxes: number;
  sevBasis: string;
  loe: number;
  waterCost: number;
  overhead: number;
  capex: number;
  aro: number;
  salvage: number;
  netCf: number;
  cumCf: number;
  incomeTax: number;
  atCf: number;
  cumAtCf: number;
  payout: boolean;
  /** The Crown royalty in this month, US dollars, included in taxes. */
  crown?: number;
  /** The net profits interest paid this month, US dollars, included in taxes. */
  npi?: number;
  /** Capital this month that carries its own intangible share, and that intangible amount (income tax). */
  capexSplit?: { capex: number; idc: number };
  /** Capital this month that goes into service later: its tangible part starts depreciating `months` on. */
  capexLater?: { usd: number; months: number }[];
}
export interface CaseEcon {
  id: string;
  name: string;
  category: string;
  rows: EconRow[];
  lifeMonths: number;
  lastMonth: string | null;
  firstMonth: string;
  gross: { oil: number; gas: number; ngl: number; water: number; boe: number };
  net: { oil: number; gas: number; ngl: number; boe: number };
  eur: { oil: number; gas: number };
  revenue: number;
  taxes: number;
  loe: number;
  waterCost: number;
  capex: number;
  aro: number;
  salvage: number;
  netCf: number;
  incomeTax: number;
  atNetCf: number;
  pv: Record<string, number>;
  atPv: Record<string, number>;
  payoutMonths: number | null;
  discPayoutMonths: number | null;
  irr: number | null;
  atIrr: number | null;
  ntmCf: number;
  declinePct: number;
  annual: {
    year: string;
    oil: number;
    gas: number;
    netCf: number;
    atCf: number;
  }[];
  economicLimitHit: boolean;
  limitReason: string | null;
  projects: number;
  reversionMonth: string | null;
  taxDetail: TaxRow[];
  /** Ruling 59: an ORRI with no lease end, and any other note the run must carry. */
  warnings: string[];
  /** Ruling 63: a decline knob moved and this case has flat, ramp or linear segments it did not reach. */
  declinePartial: boolean;
}

/** Ruling 58. */
export const RATES = [0, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25];
export const IRR_CEILING = 20;
export function irrMonthly(cf: number[]): number | null {
  if (cf.length < 2) return null;
  if (!cf.some((x) => x < 0) || !cf.some((x) => x > 0)) return null;
  const npv = (r: number) =>
    cf.reduce((a, x, i) => a + x / (1 + r) ** (i + 0.5), 0);
  const v0 = npv(0);
  if (!Number.isFinite(v0)) return null;
  if (v0 === 0) return 0;
  const bisect = (a0: number, b0: number) => {
    let a = a0;
    let b = b0;
    for (let i = 0; i < 120; i++) {
      const m = (a + b) / 2;
      if (npv(a) * npv(m) <= 0) b = m;
      else a = m;
    }
    return (a + b) / 2;
  };
  let monthly: number | null = null;
  if (v0 > 0) {
    let lo = 0;
    for (let r = 0.0025; r <= 2.0001; r += r < 0.1 ? 0.0025 : 0.02) {
      if (npv(r) <= 0) {
        monthly = bisect(lo, r);
        break;
      }
      lo = r;
    }
    if (monthly === null) return IRR_CEILING;
  } else {
    let hi = 0;
    for (let r = -0.005; r >= -0.95; r -= 0.005) {
      if (npv(r) >= 0) {
        monthly = bisect(r, hi);
        break;
      }
      hi = r;
    }
    if (monthly === null) return null;
  }
  const annual = (1 + monthly) ** 12 - 1;
  if (!Number.isFinite(annual)) return null;
  return Math.max(-0.9999, Math.min(annual, IRR_CEILING));
}
/** Mid-month, annual effective. i = 0 is the first forecast month (ruling 58). */
export function pvOf(cf: number[], rate: number) {
  const mr = (1 + rate) ** (1 / 12) - 1;
  return cf.reduce((a, x, i) => a + x / (1 + mr) ** (i + 0.5), 0);
}

const interestDiesWithLease = (t: string) => t === "orri" || t === "other";

function validateStreams(c: CaseEconInput, knobs: ReserveKnobs) {
  for (const [label, s] of [
    ["Oil stream", c.forecast.oil],
    ["Gas stream", c.forecast.gas],
    ["Water stream", c.forecast.water],
  ] as const) {
    if (!s) continue;
    if (isSegmented(s)) {
      for (const seg of s.segments)
        if (seg.kind === "arps")
          assertArps(
            {
              qi: seg.qi ?? 0,
              di: seg.di ?? 0.3,
              b: seg.b ?? 0.8,
              dmin: seg.dmin ?? 0.06,
              form: seg.form,
            },
            label,
            knobs,
          );
    } else assertArps(s, label, knobs);
  }
  for (const a of c.adds ?? []) {
    assertArps(a.oil, `${a.name} oil`, knobs);
    assertArps(a.gas, `${a.name} gas`, knobs);
    if (!(a.arrestPct >= 0 && a.arrestPct <= 1))
      throw new EngineRefused(
        "arrest_out_of_range",
        `${a.name}: arrest must be between 0 and 1 (ruling 62).`,
      );
  }
  for (const s of c.ownership?.steps ?? [])
    if (s.trigger === "lease_end" && !s.month)
      throw new EngineRefused(
        "lease_end_month_required",
        "A lease_end step needs its month (ruling 59).",
      );
}

/** The minimum rates set, as words: "5 BOE/d", "2 bbl/d oil and 20 mcf/d gas". */
function rateMinText(lim: EconLimit): string {
  const xs: string[] = [];
  if (lim.minRateBoePerDay > 0) xs.push(`${lim.minRateBoePerDay} BOE/d`);
  if ((lim.minOilPerDay ?? 0) > 0) xs.push(`${lim.minOilPerDay} bbl/d oil`);
  if ((lim.minGasPerDay ?? 0) > 0) xs.push(`${lim.minGasPerDay} mcf/d gas`);
  return xs.join(" and ");
}

/**
 * The limit cut at the last month that clears it: run with no cash-flow test (rate, stop date and lease end still
 * apply), find the last producing month whose operating cash flow clears the limit, and stop the month after it.
 */
function runToLastProfit(c: CaseEconInput, lim: EconLimit): CaseEcon {
  const rest: EconLimit = { ...lim, cut: "first", mode: lim.mode === "both" ? "rate" : "none" };
  const free = runCase({ ...c, econLimit: rest });
  const minLife = lim.minLifeMonths ?? 0;
  let last = -1;
  let producedAfter = false;
  let cumCf = 0;
  let best = Number.NEGATIVE_INFINITY;
  free.rows.forEach((r, i) => {
    if (lim.cut === "max") {
      // Maximum cumulative cash flow: stop after the month where the running total of net cash flow peaks.
      cumCf += r.netCf + (lim.excludeOverhead ? r.overhead : 0) + r.aro - r.salvage + lim.lossUsd;
      if (!(r.oil > 0 || r.gas > 0)) return;
      if (cumCf >= best || i < Math.max(1, minLife)) {
        best = Math.max(best, cumCf);
        last = i;
        producedAfter = false;
      } else producedAfter = true;
      return;
    }
    if (!(r.oil > 0 || r.gas > 0)) return;
    const op = opCfOf(r) + (lim.excludeOverhead ? r.overhead : 0);
    if (op >= -lim.lossUsd || i < Math.max(1, minLife)) {
      last = i;
      producedAfter = false;
    } else producedAfter = true;
  });
  const isWI = free.rows.some((r) => r.wi > 0);
  // Max cum cash flow: a case that never produces has no economic life, so it carries no costs either.
  if (lim.cut === "max" && last < 0 && isWI && free.rows.length && !free.rows.some((r) => r.oil > 0 || r.gas > 0) && !c.capex.length) {
    const none = runCase({ ...c, econLimit: { ...rest, maxLifeMonths: 0 }, months: 0 });
    return { ...none, limitReason: "it never produces" };
  }
  if (!isWI || !producedAfter || last < 0) return free;
  const stop = at(free.rows, last + 1).month;
  if (lim.stopMonth && lim.stopMonth <= stop) return free;
  const out = runCase({ ...c, econLimit: { ...rest, stopMonth: stop } });
  return {
    ...out,
    limitReason:
      lim.cut === "max"
        ? `cumulative cash flow peaks in ${at(free.rows, last).month}`
        : `the last month that clears the cash-flow limit is ${at(free.rows, last).month}`,
  };
}

export function runCase(input: CaseEconInput): CaseEcon {
  const c = scaleCase(input);
  const knobs = c.knobs ?? DEFAULT_KNOBS;
  validateStreams(c, knobs);
  const lim: EconLimit = {
    ...DEFAULT_ECON_LIMIT,
    lossUsd: c.econLimitUsd ?? 0,
    ...(c.econLimit ?? {}),
  };
  if ((lim.cut === "last" || lim.cut === "max") && (lim.mode === "cashflow" || lim.mode === "both"))
    return runToLastProfit(c, lim);
  const n = Math.min(
    c.months ?? FORECAST_HORIZON_MONTHS,
    lim.maxLifeMonths || FORECAST_HORIZON_MONTHS,
  );
  // Ruling 58, defects 1 and 21: the first forecast month is the month after the as-of date.
  const start = addMonths(ym(c.asOf), 1);
  const adj = c.adjust ?? {};
  const own: Ownership = c.ownership?.steps?.length
    ? c.ownership
    : simpleOwnership(c.wi, c.nri);
  const delay = Math.max(0, adj.delayMonths ?? 0);
  // Ruling 58, defect 24: the clock comes from data, not the category. A case with history continues
  // from its own months; one without starts at its start month, delayed by scenario.
  const clockStart = c.forecast.hasHistory
    ? c.forecast.firstProdMonth
    : addMonths(c.startMonth?.slice(0, 7) ?? c.forecast.firstProdMonth, delay);
  const esc = adj.costEscPct ?? c.costEscPct ?? 0;
  const capEsc = adj.costEscPct ?? c.capexEscPct ?? c.costEscPct ?? 0;
  // Escalation runs from the first forecast month unless the case names its own start.
  const escFrom = c.escStart ? c.escStart.slice(0, 7) : start;
  const escSince = (from: string, m: string, rate = esc) =>
    (1 + rate) ** (Math.max(0, monthIndex(from, m)) / 12);
  const costSteps = sortedSteps(c.costSteps);
  const marketSteps = sortedSteps(c.marketSteps);
  const priceSteps = sortedSteps(c.priceSteps);
  const npi = c.npi && c.npi.pct > 0 ? c.npi : null;
  const npiFrom = npi?.from ? npi.from.slice(0, 7) : "";
  let npiAcct = 0;
  const hurdleFlows: number[] = [];
  let hurdleBoe = 0;
  const capMult = adj.capexMult ?? 1;
  const loeMult = adj.loeMult ?? 1;
  const volMult = adj.volumeMult ?? 1;
  const decMult = adj.declineMult ?? 1;
  const ohMult = adj.overheadMult ?? 1;
  const aroMult = adj.aroMult ?? 1;
  const waterMult = adj.waterMult ?? 1;
  const nglMult = adj.nglYieldMult ?? 1;
  const dminAdd = adj.dminAdd ?? 0;
  const price = deckReader(c.deck, c.deckExtend);
  const warnings: string[] = [];

  const capexBy = new Map<string, { usd: number; escalate: boolean; idc: number | null; wi: number | null; svc: number }[]>();
  const pushCap = (month: string, usd: number, escalate = true, idc: number | null = null, wi: number | null = null, svc = 0) => {
    const k = addMonths(month.slice(0, 7), delay);
    const arr = capexBy.get(k) ?? [];
    arr.push({ usd: usd * capMult, escalate, idc, wi, svc });
    capexBy.set(k, arr);
  };
  for (const k of c.capex ?? [])
    if (k.month) pushCap(k.month, k.usd, k.escalate !== false, k.intangiblePct ?? null, k.wi ?? null, Math.max(0, Math.round(k.inServiceMonths ?? 0)));
  const conv = c.conventions ?? null;
  const calendar = conv?.volumes === "calendar";
  // scaleCase folded the case multiplier into these.
  const kOil = c.multipliers?.oil ?? 1;
  const kGas = c.multipliers?.gas ?? 1;
  const kWater = c.multipliers?.water ?? 1;
  /** A month's volume of a stream whose clock starts at `clock` (YYYY-MM), t months in. */
  const volOf = (rate: (x: number) => number, clock: string, t: number, m: string, days: number) => {
    if (!calendar) return rate(t + 0.5) * days;
    const a = daysToMonthStart(`${clock}-01`, m) / DAYS_PER_MONTH;
    return integrate(rate, a, a + days / DAYS_PER_MONTH) * DAYS_PER_MONTH;
  };
  const adds = c.adds ?? [];
  for (const a of adds)
    for (const k of a.capex) if (k.month) pushCap(k.month, k.usd);

  // Ruling 63: decline knobs reach a segmented stream's arps segments, not its flat, ramp or linear
  // ones, and the run says how many cases were only partly affected.
  const declineMoved = decMult !== 1 || !!dminAdd;
  let declinePartial = false;
  const bump = (dmin: number | undefined) =>
    Math.max(0.005, (dmin ?? knobs.dminDefault) + dminAdd);
  const withDecline = (s: StreamModel): StreamModel => {
    if (!declineMoved) return s;
    if (isSegmented(s)) {
      if (s.segments.some((x) => x.kind !== "arps")) declinePartial = true;
      return {
        ...s,
        segments: s.segments.map((x) =>
          x.kind === "arps"
            ? { ...x, di: (x.di ?? 0.3) * decMult, dmin: bump(x.dmin) }
            : x,
        ),
      };
    }
    return { ...s, di: s.di * decMult, dmin: bump(s.dmin) };
  };
  const oilS = withDecline(c.forecast.oil);
  const gasS = withDecline(c.forecast.gas);
  const waterS = c.forecast.water ? withDecline(c.forecast.water) : null;
  const ratios = c.forecast.ratios ?? {};

  const leaseEnd =
    own.steps.find((s) => s.trigger === "lease_end")?.month?.slice(0, 7) ??
    null;
  if (interestDiesWithLease(c.interestType) && !leaseEnd)
    warnings.push(
      "This interest dies with the lease and no lease end is entered, so the figure assumes perpetuity (ruling 59).",
    );

  let stepIdx = 0;
  let payoutCum = 0;
  let payoutCapex = 0;
  let payoutBal = 0;
  let payoutK = 0;
  let reversionMonth: string | null = null;
  const stepAt = (m: string) => {
    for (let s = stepIdx + 1; s < own.steps.length; s++) {
      const st = at(own.steps, s);
      if (st.trigger === "month" && st.month && m >= st.month.slice(0, 7))
        stepIdx = s;
    }
    return at(own.steps, stepIdx);
  };

  const rows: EconRow[] = [];
  let cum = 0;
  let spent = 0;
  let negRun = 0;
  let dead = false;
  let payout: number | null = null;
  let hit = false;
  let limitReason: string | null = null;
  let nglNote: string | null = null;
  let poolLeft = Number.NaN;
  const crownSt: CrownState = { cumRevCad: c.crown?.priorRevenueCad ?? Number.NaN, cumOilM3: (c.cumOil ?? 0) * M3_PER_BBL };
  for (let i = 0; i < n; i++) {
    const m = addMonths(start, i);
    const days = daysInMonth(m); // Ruling 55.
    const t = monthIndex(clockStart, m);
    const p = price(m);
    const mk = marketSteps.length ? marketAt(c.market, marketSteps, m) : c.market;
    const step = stepAt(m);
    const wi = step.wi;
    const nri = nriOf(step, own);
    const nriO = step.nriOil ?? nri;
    const nriG = step.nriGas ?? nri;
    const nriN = step.nriNgl ?? nri;
    const oneNri = nriO === nri && nriG === nri && nriN === nri;
    const capWi = step.capexWi ?? wi;
    const isWI = wi > 0;
    const e = escSince(escFrom, m);
    const eCap = escSince(escFrom, m, capEsc);
    const cs = costsAt(
      {
        loeFixed: c.loeFixed,
        loeVarBoe: c.loeVarBoe,
        loeOilBbl: c.loeOilBbl ?? 0,
        loeGasMcf: c.loeGasMcf ?? 0,
        overheadPerMonth: c.overheadPerMonth,
        waterPerBbl: c.waterDisposalPerBbl ?? mk.water_disposal_per_bbl ?? 0,
      },
      costSteps,
      m,
      escFrom,
    );
    const eOf = (k: keyof CostsAt["since"]) =>
      cs.since[k] === escFrom ? e : escSince(cs.since[k], m);
    // Ruling 58, defect 22: a cost-free interest never bears capital.
    const st = c.streams;
    const capShare = (k: { wi: number | null }) => (st?.capex === "nri" ? nri : st?.capex === "gross" ? 1 : (k.wi ?? capWi));
    const capex = isWI
      ? (capexBy.get(m) ?? []).reduce((a, k) => a + k.usd * (k.escalate ? eCap : 1) * capShare(k), 0)
      : 0;
    let capexSplit: { capex: number; idc: number } | undefined;
    let capexLater: { usd: number; months: number }[] | undefined;
    for (const k of capexBy.get(m) ?? []) {
      if (!isWI) continue;
      const amt = k.usd * (k.escalate ? eCap : 1) * capShare(k);
      if (k.svc > 0) (capexLater ??= []).push({ usd: amt, months: k.svc });
      if (k.idc == null) continue;
      capexSplit = { capex: (capexSplit?.capex ?? 0) + amt, idc: (capexSplit?.idc ?? 0) + amt * k.idc };
    }

    // Ruling 59: lease_end. Revenue stops from that month; a working interest books ARO there.
    let bookAro = false;
    if (!dead && leaseEnd && m >= leaseEnd) {
      dead = true;
      hit = true;
      limitReason = `the lease ends ${leaseEnd}`;
      bookAro = isWI;
    }
    if (!dead && lim.stopMonth && m >= lim.stopMonth) {
      dead = true;
      hit = true;
      limitReason = `stopped at ${lim.stopMonth}`;
      bookAro = isWI;
    }

    let oil = 0;
    let gas = 0;
    let water = 0;
    if (!dead && t >= 0) {
      oil = volOf((x) => modelRate(oilS, x), clockStart, t, m, days) * volMult * kOil;
      const gor = trendAt(ratios.gor, t);
      gas =
        gor != null
          ? (oil * gor) / 1000
          : volOf((x) => modelRate(gasS, x), clockStart, t, m, days) * volMult * kGas;
      const wor = trendAt(ratios.wor, t);
      const wcut = trendAt(ratios.waterCut, t);
      water =
        (wor != null
          ? oil * wor
          : wcut != null && wcut < 1
            ? (oil * wcut) / (1 - wcut)
            : waterS
              ? volOf((x) => modelRate(waterS, x), clockStart, t, m, days) * kWater
              : 0) * waterMult;
    }
    let addLoe = 0;
    let addAro = 0;
    for (const a of adds) {
      const jt = monthIndex(addMonths(a.firstProdMonth, delay), m);
      if (jt < 0) continue;
      if (!dead) {
        const aClock = addMonths(a.firstProdMonth, delay);
        oil += volOf((x) => rateAt(a.oil, x), aClock, jt, m, days) * a.risk * volMult * kOil;
        gas += volOf((x) => rateAt(a.gas, x), aClock, jt, m, days) * a.risk * volMult * kGas;
        if (a.arrestPct > 0 && t >= 0) {
          const tJob = t - jt;
          const slowed = tJob + (1 - a.arrestPct) * jt;
          const heldO =
            Math.max(
              0,
              modelRate(oilS, slowed + 0.5) - modelRate(oilS, t + 0.5),
            ) * days;
          const heldG =
            Math.max(
              0,
              modelRate(gasS, slowed + 0.5) - modelRate(gasS, t + 0.5),
            ) * days;
          oil += heldO * a.risk * volMult * kOil;
          gas += heldG * a.risk * volMult * kGas;
        }
        addLoe += a.loeDeltaMonth;
      }
      addAro += a.aroDeltaUsd;
    }
    const yieldT = trendAt(ratios.nglYield, t);
    let ngl =
      (gas / 1000) * (yieldT ?? mk.ngl_yield_bbl_per_mmcf) * nglMult;
    // Shrink: NGL comes from the wellhead gas; the sales gas left after fuel, flare and processing is what
    // is paid for and booked.
    const shrink = Math.min(0.99, Math.max(0, mk.shrink_pct ?? 0));
    gas *= 1 - shrink;
    const pop = Math.min(1, Math.max(0, mk.pop_pct ?? 1));
    const processing = (mk.processing_per_mcf ?? 0) / (1 - shrink);

    let oilPrice = Math.max(
      0,
      (p.wti + (adj.oilPriceAdd ?? 0)) * (adj.oilPriceMult ?? 1) +
        mk.oil_diff -
        mk.transport_per_bbl,
    );
    let gasPrice = Math.max(
      0,
      ((p.hh + (adj.gasPriceAdd ?? 0)) * (adj.gasPriceMult ?? 1) +
        mk.gas_diff) *
        mk.btu_factor *
        pop -
        mk.gathering_per_mcf -
        processing,
    );
    let nglPrice = Math.max(
      0,
      (p.wti + (adj.oilPriceAdd ?? 0)) *
        (adj.oilPriceMult ?? 1) *
        mk.ngl_pct_wti *
        pop -
        (mk.ngl_tf_per_bbl ?? 0),
    );
    if (priceSteps.length) {
      const fx = fixedPriceAt(priceSteps, m);
      if (fx.oil != null) oilPrice = Math.max(0, fx.oil);
      if (fx.gas != null) gasPrice = Math.max(0, fx.gas);
      if (fx.ngl != null) nglPrice = Math.max(0, fx.ngl);
    }
    let grossRev = oneNri
      ? (oil * oilPrice + gas * gasPrice + ngl * nglPrice) * nri
      : oil * oilPrice * nriO + gas * gasPrice * nriG + ngl * nglPrice * nriN;
    const sev: SeveranceResult = c.severance
      ? severanceFor(c.severance, mk, m, c.severanceTable)
      : severanceFor(
          {
            source: c.sevTaxOilPct != null ? "case" : "market",
            oil: c.sevTaxOilPct,
            gas: c.sevTaxGasPct ?? c.sevTaxOilPct,
            ngl: c.sevTaxNglPct,
          },
          mk,
          m,
        );
    if (sev.nglNote && ngl > 0) nglNote = sev.nglNote;
    const adv = c.adValPct ?? mk.ad_val_pct;
    // Ruling 60, defect 23: NGL at its own severance rate.
    // Streams settings: taxes on another interest than the revenue interest.
    const onBasis = (b: StreamBasis | null | undefined, n: number) => (b === "wi" ? wi : b === "gross" ? 1 : n);
    const taxB = st?.tax ?? "nri";
    const advB = st?.adVal ?? "nri";
    const sevTax =
      taxB === "nri"
        ? oneNri
          ? (oil * oilPrice * sev.oil + gas * gasPrice * sev.gas + ngl * nglPrice * sev.ngl) * nri
          : oil * oilPrice * sev.oil * nriO + gas * gasPrice * sev.gas * nriG + ngl * nglPrice * sev.ngl * nriN
        : (oil * oilPrice * sev.oil + gas * gasPrice * sev.gas + ngl * nglPrice * sev.ngl) * onBasis(taxB, nri);
    let taxes =
      sevTax +
      (advB === "nri" ? grossRev * adv : (oil * oilPrice + gas * gasPrice + ngl * nglPrice) * onBasis(advB, nri) * adv);
    // A tax model's dollar rates, local tax, sliding scales and tranches, and its balance (credit) pool.
    if (sev.extra) {
      const x = sev.extra;
      const nO = onBasis(taxB, oneNri ? nri : nriO);
      const nG = onBasis(taxB, oneNri ? nri : nriG);
      const nN = onBasis(taxB, oneNri ? nri : nriN);
      const localBase = (taxB === "nri" ? grossRev : (oil * oilPrice + gas * gasPrice + ngl * nglPrice) * onBasis(taxB, nri)) - (x.localAfterSev ? sevTax : 0);
      taxes += (oil * nO + ngl * nN) * (x.oilPerBbl ?? 0) + gas * nG * (x.gasPerMcf ?? 0) + localBase * (x.local ?? 0);
      for (const sc of x.scales ?? []) {
        const vol = sc.stream === "oil" ? oil : gas;
        const price = sc.stream === "oil" ? oilPrice : gasPrice;
        const nn = sc.stream === "oil" ? nO : nG;
        const base = sc.stream === "oil" ? sev.oil : sev.gas;
        // The scale replaces the stream's flat rate.
        taxes += vol * price * nn * (scaledRate(sc, price, vol / days) - base);
      }
      if (x.creditPool && x.creditPool > 0) {
        if (Number.isNaN(poolLeft)) poolLeft = x.creditPool;
        const use = Math.min(poolLeft, Math.max(0, taxes));
        taxes -= use;
        poolLeft -= use;
      }
    }
    // Canada: the Crown takes its royalty on the working interest's Crown share, at this month's rates.
    let crown = 0;
    let crownOil = 0;
    let crownGas = 0;
    let crownNgl = 0;
    if (c.crown && c.crown.share > 0 && isWI) {
      const cm: CrownMonthIn = { oil, gas, ngl, oilPrice, gasPrice, nglPrice, btu: mk.btu_factor || 1, boeGas: knobs.boeGas };
      if (Number.isNaN(crownSt.cumRevCad))
        crownSt.cumRevCad = ((c.cumOil ?? 0) * oilPrice + (c.cumGas ?? 0) * gasPrice) * c.crown.cadPerUsd;
      if (!dead) {
        const cr = crownRates(c.crown, crownSt, cm);
        const sh = c.crown.share * wi;
        crownOil = sh * oil * cr.oilRate;
        crownGas = sh * gas * cr.gasRate;
        crownNgl = sh * ngl * cr.nglRate;
        crown = crownOil * oilPrice + crownGas * gasPrice + crownNgl * nglPrice;
        taxes += crown;
        crownAdvance(c.crown, crownSt, cm);
      }
    }
    const boe8 = oil + gas / knobs.boeGas + ngl;
    const producing = !dead && t >= 0;
    const opW = st?.opex === "nri" ? nri : st?.opex === "gross" ? 1 : wi;
    const unitLoe = cs.loeOilBbl * oil + cs.loeGasMcf * gas;
    let loe =
      producing && isWI
        ? costSteps.length
          ? (cs.loeFixed * eOf("loeFixed") +
              cs.loeVarBoe * boe8 * eOf("loeVarBoe") +
              cs.loeOilBbl * oil * eOf("loeOilBbl") +
              cs.loeGasMcf * gas * eOf("loeGasMcf") +
              addLoe * e) *
            loeMult *
            opW
          : (cs.loeFixed + cs.loeVarBoe * boe8 + unitLoe + addLoe) * loeMult * e * opW
        : 0;
    let wCost =
      producing && isWI ? water * cs.waterPerBbl * loeMult * eOf("waterPerBbl") * opW : 0;
    let overhead =
      producing && isWI ? cs.overheadPerMonth * ohMult * eOf("overheadPerMonth") * opW : 0;
    let aro = 0;
    let salvage = 0;
    let opCf = grossRev - taxes - loe - wCost - overhead;

    if (producing && i > 0 && i >= (lim.minLifeMonths ?? 0) && lim.mode !== "none") {
      const boed = boe8 / days;
      const cashDead =
        isWI &&
        (lim.mode === "cashflow" || lim.mode === "both") &&
        opCf + (lim.excludeOverhead ? overhead : 0) < -lim.lossUsd;
      // Every minimum set must be missed: an oil well's gas does not keep it alive past its oil minimum only if
      // a gas minimum is set and also missed.
      const mins: boolean[] = [];
      if (lim.minRateBoePerDay > 0) mins.push(boed < lim.minRateBoePerDay);
      if ((lim.minOilPerDay ?? 0) > 0) mins.push(oil / days < (lim.minOilPerDay ?? 0));
      if ((lim.minGasPerDay ?? 0) > 0) mins.push(gas / days < (lim.minGasPerDay ?? 0));
      const rateDead =
        (lim.mode === "rate" || lim.mode === "both") &&
        mins.length > 0 &&
        mins.every(Boolean);
      if (cashDead || rateDead) {
        negRun++;
        if (negRun >= (rateDead && !cashDead ? 1 : lim.consecutiveMonths)) {
          dead = true;
          hit = true;
          limitReason =
            rateDead && !cashDead
              ? `rate below ${rateMinText(lim)}`
              : `${lim.consecutiveMonths} consecutive months below the cash-flow limit`;
          bookAro = isWI;
        }
      } else negRun = 0;
      if (!dead && !isWI && grossRev < 1) {
        dead = true;
        limitReason = "no revenue left to a cost-free interest";
      }
    }
    if (dead && (bookAro || opCf !== 0)) {
      // The month the case ends carries no operating figures, so rows sum to the net cash flow.
      oil = 0;
      gas = 0;
      water = 0;
      ngl = 0;
      grossRev = 0;
      taxes = 0;
      loe = 0;
      wCost = 0;
      overhead = 0;
      opCf = 0;
      crown = 0;
      crownOil = 0;
      crownGas = 0;
      crownNgl = 0;
    }
    if (bookAro) {
      aro = (c.aroUsd + addAro) * aroMult * e * wi;
      salvage = (c.salvageUsd ?? 0) * e * wi;
    }
    // Net profits interest: the holder's share of profit once earlier losses (and capital) are made good.
    let npiPaid = 0;
    if (npi && isWI && (!npiFrom || m >= npiFrom)) {
      npiAcct += opCf - (npi.recoverCapex === false ? 0 : capex);
      if (npiAcct > 0) {
        npiPaid = npiAcct * npi.pct;
        npiAcct = 0;
        taxes += npiPaid;
        opCf -= npiPaid;
      }
    }
    const netCf = opCf - capex - aro + salvage;
    cum += netCf;
    spent += capex;

    hurdleBoe += oil + gas / knobs.boeGas + ngl;
    const nextIdx = own.steps.findIndex(
      (s, k) => k > stepIdx && isHurdle(s.trigger),
    );
    if (nextIdx > 0) {
      payoutCum += opCf;
      payoutCapex += capex;
      hurdleFlows.push(opCf - capex);
      const nxt = at(own.steps, nextIdx);
      let reached: boolean;
      const opts = nxt.trigger === "payout" && (nxt.payoutBasis === "gross" || nxt.payoutInvest === false || nxt.payoutInterest || nxt.payoutDisc);
      if (opts) {
        // PHDWin's payout options: the balance still to pay out grows at the interest rate; flows count discounted.
        const g = nxt.payoutBasis === "gross" && wi > 0 ? 1 / wi : 1;
        const df = nxt.payoutDisc ? 1 / (1 + nxt.payoutDisc) ** ((payoutK + 0.5) / 12) : 1;
        const ri = nxt.payoutInterest ? (1 + nxt.payoutInterest) ** (1 / 12) - 1 : 0;
        const inv = nxt.payoutInvest === false ? 0 : capex * (nxt.payoutMultiple ?? 1);
        payoutBal = payoutBal * (1 + ri) + (inv - opCf) * g * df;
        payoutK++;
        reached = nxt.payoutInvest === false ? opCf > 0 : payoutCapex > 0 && payoutBal <= 0;
      } else if (nxt.trigger === "volume") reached = hurdleBoe >= (nxt.cumBoe ?? Number.POSITIVE_INFINITY);
      else if (nxt.trigger === "irr") {
        // Earned the hurdle rate: the flows so far, discounted at it, are worth at least nothing.
        const rm = (1 + (nxt.irrHurdle ?? 0)) ** (1 / 12) - 1;
        reached =
          payoutCapex > 0 &&
          payoutCum >= payoutCapex &&
          hurdleFlows.reduce((a, x, k) => a + x / (1 + rm) ** (k + 0.5), 0) >= 0;
      } else
        reached =
          nxt.payoutUsd != null
            ? payoutCum >= nxt.payoutUsd
            : payoutCapex > 0 &&
              payoutCum >= payoutCapex * (nxt.payoutMultiple ?? 1);
      if (reached) {
        stepIdx = nextIdx;
        reversionMonth = addMonths(m, 1);
      }
    }
    if (payout === null && spent > 0 && cum >= 0 && i > 0) payout = i;
    rows.push({
      month: m,
      t,
      oil,
      gas,
      ngl,
      water,
      netOil: Math.max(0, oil * nriO - crownOil),
      netGas: Math.max(0, gas * nriG - crownGas),
      netNgl: Math.max(0, ngl * nriN - crownNgl),
      wi,
      nri,
      wti: p.wti,
      hh: p.hh,
      oilPrice,
      gasPrice,
      nglPrice,
      grossRev,
      taxes,
      sevBasis: crown > 0 ? `${sev.basis} + Crown royalty ${c.crown?.province}` : sev.basis,
      loe,
      waterCost: wCost,
      overhead,
      capex,
      aro,
      salvage,
      netCf,
      cumCf: cum,
      incomeTax: 0,
      atCf: netCf,
      cumAtCf: 0,
      payout: payout === i,
      ...(crown > 0 ? { crown } : {}),
      ...(npiPaid > 0 ? { npi: npiPaid } : {}),
      ...(capexSplit && capex > 0 ? { capexSplit } : {}),
      ...(capexLater && capex > 0 ? { capexLater } : {}),
    });
    if (dead && [...capexBy.keys()].every((k) => k <= m)) break;
  }
  if (nglNote) warnings.push(nglNote);
  return finishCase(c, rows, {
    hit,
    limitReason,
    reversionMonth,
    projects: adds.length,
    warnings,
    declinePartial,
  });
}

/** Rows to summary: split from runCase so group economics can truncate and re-summarise honestly. */
export function finishCase(
  c: CaseEconInput,
  rows: EconRow[],
  meta: {
    hit: boolean;
    limitReason: string | null;
    reversionMonth: string | null;
    projects: number;
    warnings?: string[];
    declinePartial?: boolean;
  },
): CaseEcon {
  const knobs = c.knobs ?? DEFAULT_KNOBS;
  const start = addMonths(ym(c.asOf), 1);
  let cum = 0;
  let spent = 0;
  let payout: number | null = null;
  rows.forEach((r, i) => {
    cum += r.netCf;
    spent += r.capex;
    r.cumCf = cum;
    r.payout = false;
    if (payout === null && spent > 0 && cum >= 0 && i > 0) {
      payout = i;
      r.payout = true;
    }
  });
  const remainingBoe = rows.reduce(
    (a, r) => a + r.netOil + r.netGas / knobs.boeGas,
    0,
  );
  const taxRows = c.tax?.enabled
    ? incomeTaxRows(rows, c.tax, {
        remainingBoeAtStart: remainingBoe,
        boeGas: knobs.boeGas,
      })
    : rows.map(() => ({ ...NO_TAX }));
  let cumAt = 0;
  rows.forEach((r, i) => {
    r.incomeTax = at(taxRows, i).incomeTax;
    r.atCf = r.netCf - r.incomeTax;
    cumAt += r.atCf;
    r.cumAtCf = cumAt;
  });
  const sum = (f: (r: EconRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const rates = c.rates?.length ? c.rates : RATES;
  const pv: Record<string, number> = {};
  const atPv: Record<string, number> = {};
  const netFlow = rows.map((x) => x.netCf);
  const atFlow = rows.map((x) => x.atCf);
  const conv = c.conventions ?? null;
  for (const r of rates) {
    const key = String(Math.round(r * 100));
    pv[key] = pvRows(rows, netFlow, r, conv);
    atPv[key] = pvRows(rows, atFlow, r, conv);
  }
  const f10 = discountFactors(rows.map((r) => r.month), 0.1, conv);
  let dcum = 0;
  let dspent = 0;
  let discPayout: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    const r = at(rows, i);
    dcum += (r.netCf + r.capex) * at(f10.cash, i) - r.capex * at(f10.capital, i);
    dspent += r.capex;
    if (discPayout === null && dspent > 0 && dcum >= 0 && i > 0) {
      discPayout = i;
      break;
    }
  }
  const plainDisc = (conv?.discount ?? "midMonth") === "midMonth";
  const irr = plainDisc ? irrMonthly(netFlow) : irrRows(rows, netFlow, conv!);
  const atIrr = c.tax?.enabled ? (plainDisc ? irrMonthly(atFlow) : irrRows(rows, atFlow, conv!)) : irr;
  const gross = {
    oil: sum((r) => r.oil),
    gas: sum((r) => r.gas),
    ngl: sum((r) => r.ngl),
    water: sum((r) => r.water),
    boe: 0,
  };
  gross.boe = gross.oil + gross.gas / knobs.boeGas + gross.ngl;
  const net = {
    oil: sum((r) => r.netOil),
    gas: sum((r) => r.netGas),
    ngl: sum((r) => r.netNgl),
    boe: 0,
  };
  net.boe = net.oil + net.gas / knobs.boeGas + net.ngl;
  const annualMap = new Map<string, CaseEcon["annual"][number]>();
  for (const r of rows) {
    const y = r.month.slice(0, 4);
    const a = annualMap.get(y) ?? {
      year: y,
      oil: 0,
      gas: 0,
      netCf: 0,
      atCf: 0,
    };
    a.oil += r.oil;
    a.gas += r.gas;
    a.netCf += r.netCf;
    a.atCf += r.atCf;
    annualMap.set(y, a);
  }
  const ntm = rows.slice(0, 12).reduce((a, r) => a + r.netCf, 0);
  const yr2 = rows.slice(12, 24).reduce((a, r) => a + r.netCf, 0);
  const lastProducing = [...rows].reverse().find((r) => r.oil > 0 || r.gas > 0);
  return {
    id: c.id,
    name: c.name,
    category: c.category,
    rows,
    lifeMonths: rows.filter((r) => r.oil > 0 || r.gas > 0).length,
    lastMonth: lastProducing?.month ?? null,
    firstMonth: rows.find((r) => r.oil > 0 || r.gas > 0)?.month ?? start,
    gross,
    net,
    eur: { oil: (c.cumOil ?? 0) + gross.oil, gas: (c.cumGas ?? 0) + gross.gas },
    revenue: sum((r) => r.grossRev),
    taxes: sum((r) => r.taxes),
    loe: sum((r) => r.loe + r.overhead + r.waterCost),
    waterCost: sum((r) => r.waterCost),
    capex: sum((r) => r.capex),
    aro: sum((r) => r.aro),
    salvage: sum((r) => r.salvage),
    netCf: sum((r) => r.netCf),
    incomeTax: sum((r) => r.incomeTax),
    atNetCf: sum((r) => r.atCf),
    pv,
    atPv,
    payoutMonths: payout,
    discPayoutMonths: discPayout,
    irr,
    atIrr,
    ntmCf: ntm,
    declinePct: ntm > 0 ? 1 - yr2 / ntm : 0,
    annual: [...annualMap.values()],
    economicLimitHit: meta.hit,
    limitReason: meta.limitReason,
    projects: meta.projects,
    reversionMonth: meta.reversionMonth,
    taxDetail: taxRows,
    warnings: meta.warnings ?? [],
    declinePartial: meta.declinePartial ?? false,
  };
}

// ---------- groups (ruling 52) ----------

export interface GroupSpec {
  id: string;
  name: string;
  sharedFixedPerMonth: number;
  allocation: "boe" | "equal" | "nri";
  consecutiveMonths: number;
  aroUsd: number;
  costEscPct?: number | null;
  /** "max": the group stops where its cumulative operating cash flow peaks (max cum cash flow). TS only. */
  cut?: "first" | "max" | null;
}
export interface GroupEcon {
  group: GroupSpec;
  members: CaseEcon[];
  limitIndex: number | null;
  limitMonth: string | null;
  sharedCostTotal: number;
  combined: { month: string; opCf: number; shared: number }[];
}
const opCfOf = (r: EconRow) =>
  r.grossRev - r.taxes - r.loe - r.waterCost - r.overhead;
function memberShare(
  rows: EconRow[],
  k: number,
  basis: GroupSpec["allocation"],
  boeGas: number,
): number {
  const row = rows[k];
  if (k < 0 || !row) return 0;
  if (basis === "equal") return 1 / rows.length;
  if (basis === "nri") {
    const t = rows.reduce((a, r) => a + r.nri, 0);
    return t > 0 ? row.nri / t : 1 / rows.length;
  }
  const boe = (r: EconRow) => r.oil + r.gas / boeGas + r.ngl;
  const t = rows.reduce((a, r) => a + boe(r), 0);
  return t > 0 ? boe(row) / t : 1 / rows.length;
}
export function runGroup(
  members: CaseEconInput[],
  group: GroupSpec,
): GroupEcon {
  if (!members.length)
    return {
      group,
      members: [],
      limitIndex: null,
      limitMonth: null,
      sharedCostTotal: 0,
      combined: [],
    };
  const boeGas = at(members, 0).knobs?.boeGas ?? DEFAULT_KNOBS.boeGas;
  const runs = members.map((c) =>
    runCase({
      ...c,
      aroUsd: 0,
      salvageUsd: 0,
      econLimit: { ...(c.econLimit ?? {}), mode: "none" },
    }),
  );
  const n = Math.max(...runs.map((r) => r.rows.length));
  const esc = group.costEscPct ?? 0;
  const escAt = (i: number) => (1 + esc) ** (i / 12);
  const combined: GroupEcon["combined"] = [];
  let negRun = 0;
  let limitIndex: number | null = null;
  for (let i = 0; i < n; i++) {
    const rows = runs.flatMap((r) => (r.rows[i] ? [r.rows[i] as EconRow] : []));
    const producing = rows.some((r) => r.oil > 0 || r.gas > 0);
    const shared = producing ? group.sharedFixedPerMonth * escAt(i) : 0;
    const opCf =
      rows.reduce((a, r) => a + opCfOf(r), 0) -
      shared *
        rows.reduce(
          (a, r, k) =>
            a +
            (r.wi > 0
              ? memberShare(rows, k, group.allocation, boeGas) * r.wi
              : 0),
          0,
        );
    combined.push({ month: rows[0]?.month ?? "", opCf, shared });
    if (i > 0 && producing) {
      if (opCf < 0) {
        negRun++;
        if (negRun >= group.consecutiveMonths && limitIndex === null)
          limitIndex = i - group.consecutiveMonths + 1;
      } else negRun = 0;
    }
  }
  if (group.cut === "max") {
    let cum = 0;
    let best = 0;
    let at: number | null = null;
    for (let i = 0; i < combined.length; i++) {
      cum += combined[i]!.opCf;
      if (cum > best + 1e-9) {
        best = cum;
        at = i;
      }
    }
    limitIndex = at != null && at + 1 < n ? at + 1 : at == null ? 0 : null;
  }
  let sharedCostTotal = 0;
  const limit = limitIndex;
  const finished = runs.map((r, k) => {
    const c = at(members, k);
    const rows = r.rows.map((x) => ({ ...x }));
    rows.forEach((row, i) => {
      const all = runs.flatMap((x) =>
        x.rows[i] ? [x.rows[i] as EconRow] : [],
      );
      if (!(row.wi > 0) || !all.some((x) => x.oil > 0 || x.gas > 0)) return;
      const mine =
        group.sharedFixedPerMonth *
        escAt(i) *
        memberShare(
          all,
          all.indexOf(r.rows[i] as EconRow),
          group.allocation,
          boeGas,
        ) *
        row.wi;
      row.overhead += mine;
      row.netCf -= mine;
      sharedCostTotal += mine;
    });
    let kept = rows;
    let hit = false;
    let reason: string | null = null;
    if (limit !== null && limit < rows.length) {
      kept = rows.slice(0, limit);
      const last = at(rows, limit);
      const e = (1 + (c.costEscPct ?? 0)) ** (limit / 12);
      const shareRows = runs.flatMap((x) => {
        const row = x.rows[Math.max(0, limit - 1)];
        return row ? [row] : [];
      });
      const wi = Math.max(last.wi, 0);
      const aro =
        (c.aroUsd +
          group.aroUsd * memberShare(shareRows, k, group.allocation, boeGas)) *
        (c.adjust?.aroMult ?? 1) *
        e *
        wi;
      const salvage = (c.salvageUsd ?? 0) * e * wi;
      kept.push({
        ...last,
        oil: 0,
        gas: 0,
        ngl: 0,
        water: 0,
        netOil: 0,
        netGas: 0,
        netNgl: 0,
        grossRev: 0,
        taxes: 0,
        loe: 0,
        waterCost: 0,
        overhead: 0,
        capex: 0,
        aro,
        salvage,
        netCf: -aro + salvage,
        incomeTax: 0,
        atCf: -aro + salvage,
        crown: 0,
        npi: 0,
      });
      hit = true;
      reason = `group limit: ${group.consecutiveMonths} consecutive months of combined operating loss on ${group.name}`;
    }
    return finishCase(c, kept, {
      hit,
      limitReason: reason ?? r.limitReason,
      reversionMonth: r.reversionMonth,
      projects: r.projects,
      warnings: r.warnings,
      declinePartial: r.declinePartial,
    });
  });
  return {
    group,
    members: finished,
    limitIndex: limit,
    limitMonth: limit !== null ? (combined[limit]?.month ?? null) : null,
    sharedCostTotal,
    combined,
  };
}

// ---------- aggregation (ruling 65) ----------

export interface CatSummary {
  cases: number;
  netOil: number;
  netGas: number;
  netNgl: number;
  netBoe: number;
  pv10: number;
  pv: Record<string, number>;
  atPv: Record<string, number>;
  netCf: number;
  atNetCf: number;
  capex: number;
  revenue: number;
  taxes: number;
  loe: number;
  aro: number;
  incomeTax: number;
}
export interface Aggregate {
  cases: number;
  byCategory: Record<string, CatSummary>;
  byClass: Record<"1P" | "2P" | "3P", CatSummary>;
  byGroup?: Record<string, CatSummary>;
  totals: {
    netOil: number;
    netGas: number;
    netNgl: number;
    netBoe: number;
    grossOil: number;
    grossGas: number;
    revenue: number;
    taxes: number;
    loe: number;
    capex: number;
    aro: number;
    netCf: number;
    incomeTax: number;
    atNetCf: number;
    pv: Record<string, number>;
    atPv: Record<string, number>;
    ntmCf: number;
  };
  annual: {
    year: string;
    oil: number;
    gas: number;
    revenue: number;
    taxes: number;
    loe: number;
    capex: number;
    netCf: number;
    cumCf: number;
    incomeTax: number;
    atCf: number;
  }[];
  monthly: {
    month: string;
    oil: number;
    gas: number;
    netCf: number;
    atCf: number;
  }[];
}
const emptyCat = (): CatSummary => ({
  cases: 0,
  netOil: 0,
  netGas: 0,
  netNgl: 0,
  netBoe: 0,
  pv10: 0,
  pv: {},
  atPv: {},
  netCf: 0,
  atNetCf: 0,
  capex: 0,
  revenue: 0,
  taxes: 0,
  loe: 0,
  aro: 0,
  incomeTax: 0,
});
const addRecord = (
  into: Record<string, number>,
  from: Record<string, number>,
) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};
function addTo(c: CatSummary, r: CaseEcon) {
  c.cases++;
  c.netOil += r.net.oil;
  c.netGas += r.net.gas;
  c.netNgl += r.net.ngl;
  c.netBoe += r.net.boe;
  c.pv10 += r.pv["10"] ?? 0;
  c.netCf += r.netCf;
  c.atNetCf += r.atNetCf;
  c.capex += r.capex;
  c.revenue += r.revenue;
  c.taxes += r.taxes;
  c.loe += r.loe;
  c.aro += r.aro;
  c.incomeTax += r.incomeTax;
  addRecord(c.pv, r.pv);
  addRecord(c.atPv, r.atPv);
}
export function aggregate(
  results: CaseEcon[],
  groupKey?: (r: CaseEcon) => string,
): Aggregate {
  const byCategory: Aggregate["byCategory"] = {};
  const byGroup: Record<string, CatSummary> = {};
  const byClass: Aggregate["byClass"] = {
    "1P": emptyCat(),
    "2P": emptyCat(),
    "3P": emptyCat(),
  };
  const totals: Aggregate["totals"] = {
    netOil: 0,
    netGas: 0,
    netNgl: 0,
    netBoe: 0,
    grossOil: 0,
    grossGas: 0,
    revenue: 0,
    taxes: 0,
    loe: 0,
    capex: 0,
    aro: 0,
    netCf: 0,
    incomeTax: 0,
    atNetCf: 0,
    pv: {},
    atPv: {},
    ntmCf: 0,
  };
  const annual = new Map<string, Aggregate["annual"][number]>();
  const monthly = new Map<string, Aggregate["monthly"][number]>();
  for (const r of results) {
    byCategory[r.category] ??= emptyCat();
    addTo(byCategory[r.category] as CatSummary, r);
    const cls = classOf(r.category);
    if (cls === "1P") {
      addTo(byClass["1P"], r);
      addTo(byClass["2P"], r);
      addTo(byClass["3P"], r);
    } else if (cls === "2P") {
      addTo(byClass["2P"], r);
      addTo(byClass["3P"], r);
    } else if (cls === "3P") addTo(byClass["3P"], r);
    // Contingent and prospective resources are never reserves: classification.ts reports them.
    if (groupKey) {
      const k = groupKey(r);
      byGroup[k] ??= emptyCat();
      addTo(byGroup[k] as CatSummary, r);
    }
    totals.netOil += r.net.oil;
    totals.netGas += r.net.gas;
    totals.netNgl += r.net.ngl;
    totals.netBoe += r.net.boe;
    totals.grossOil += r.gross.oil;
    totals.grossGas += r.gross.gas;
    totals.revenue += r.revenue;
    totals.taxes += r.taxes;
    totals.loe += r.loe;
    totals.capex += r.capex;
    totals.aro += r.aro;
    totals.netCf += r.netCf;
    totals.incomeTax += r.incomeTax;
    totals.atNetCf += r.atNetCf;
    totals.ntmCf += r.ntmCf;
    addRecord(totals.pv, r.pv);
    addRecord(totals.atPv, r.atPv);
    for (const row of r.rows) {
      const y = row.month.slice(0, 4);
      const a = annual.get(y) ?? {
        year: y,
        oil: 0,
        gas: 0,
        revenue: 0,
        taxes: 0,
        loe: 0,
        capex: 0,
        netCf: 0,
        cumCf: 0,
        incomeTax: 0,
        atCf: 0,
      };
      a.oil += row.oil;
      a.gas += row.gas;
      a.revenue += row.grossRev;
      a.taxes += row.taxes;
      a.loe += row.loe + row.overhead + row.waterCost;
      a.capex += row.capex + row.aro - row.salvage;
      a.netCf += row.netCf;
      a.incomeTax += row.incomeTax;
      a.atCf += row.atCf;
      annual.set(y, a);
      const mo = monthly.get(row.month) ?? {
        month: row.month,
        oil: 0,
        gas: 0,
        netCf: 0,
        atCf: 0,
      };
      mo.oil += row.oil;
      mo.gas += row.gas;
      mo.netCf += row.netCf;
      mo.atCf += row.atCf;
      monthly.set(row.month, mo);
    }
  }
  const ann = [...annual.values()].sort((a, b) => a.year.localeCompare(b.year));
  let cum = 0;
  for (const a of ann) {
    cum += a.netCf;
    a.cumCf = cum;
  }
  return {
    cases: results.length,
    byCategory,
    byClass,
    byGroup: groupKey ? byGroup : undefined,
    totals,
    annual: ann,
    monthly: [...monthly.values()].sort((a, b) =>
      a.month.localeCompare(b.month),
    ),
  };
}

/** Ruling 65's plain chart wants a coordinate check. */
export const validLatLon = (lat: unknown, lon: unknown) => {
  const la = Number(lat);
  const lo = Number(lon);
  return (
    Number.isFinite(la) &&
    Number.isFinite(lo) &&
    la >= 24 &&
    la <= 72 &&
    lo <= -60 &&
    lo >= -170
  );
};
export const distanceMiles = (
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
) => {
  const R = 3958.8;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
