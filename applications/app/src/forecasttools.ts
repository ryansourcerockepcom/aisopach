// Forecast tools beyond Arps (release 4): fits of the stretched exponential (SEDM) and Duong models to a well's
// history, flow-regime slopes for the log-log diagnostic, and the rate history the fits and diagnostics read.
// The engine evaluates the fitted curves (engine.ts sedmRate, duongRate); fitting is a screen tool, like desktop programs'
// and ARIES's autofit, so it lives here.
import { daysInMonth, duongRate, monthIndex, type ProdMonth, type Segment, sedmRate } from "./engine/engine.ts";

export type FitStream = "oil" | "gas" | "water";
export interface RatePoint {
  /** Months from first production, at the middle of the month. */
  t: number;
  /** Daily rate. */
  rate: number;
}

/** Daily rates by month from the first producing month, skipping months with nothing. */
export function ratePoints(history: ProdMonth[], stream: FitStream, from?: string | null): RatePoint[] {
  const hist = [...history].sort((a, b) => a.month.localeCompare(b.month));
  const first = hist.find((h) => h.oil > 0 || h.gas > 0)?.month;
  if (!first) return [];
  return hist.flatMap((h) => {
    const v = stream === "water" ? (h.water ?? 0) : h[stream];
    if (!(v > 0) || (from && h.month < from)) return [];
    const days = h.days && h.days > 0 ? h.days : daysInMonth(h.month);
    return [{ t: monthIndex(first, h.month) + 0.5, rate: v / days }];
  });
}

export interface ModelFit {
  kind: "sedm" | "duong";
  qi: number;
  tau?: number;
  n?: number;
  a?: number;
  m?: number;
  /** Goodness of fit on log rates, 0 to 1. */
  r2: number;
  points: number;
}

const r2Of = (ys: number[], fit: number[]) => {
  const mean = ys.reduce((a, y) => a + y, 0) / ys.length;
  const sst = ys.reduce((a, y) => a + (y - mean) ** 2, 0);
  const sse = ys.reduce((a, y, i) => a + (y - (fit[i] ?? 0)) ** 2, 0);
  return sst > 0 ? Math.max(0, 1 - sse / sst) : 0;
};

/**
 * SEDM: ln q = ln qi - (t/tau)^n. For each (tau, n) on a grid the best ln qi is the mean residual, so the search is
 * a plain grid, refined twice around the best point.
 */
export function fitSedm(pts: RatePoint[]): ModelFit | null {
  if (pts.length < 4) return null;
  const ys = pts.map((p) => Math.log(p.rate));
  const tryOne = (tau: number, n: number) => {
    const xs = pts.map((p) => (p.t / tau) ** n);
    const lnqi = ys.reduce((a, y, i) => a + y + (xs[i] ?? 0), 0) / ys.length;
    const sse = ys.reduce((a, y, i) => a + (y - (lnqi - (xs[i] ?? 0))) ** 2, 0);
    return { tau, n, lnqi, sse };
  };
  let best = tryOne(12, 0.5);
  let tauLo = Math.log(0.2);
  let tauHi = Math.log(2000);
  let nLo = 0.05;
  let nHi = 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i <= 40; i++)
      for (let j = 0; j <= 30; j++) {
        const tau = Math.exp(tauLo + ((tauHi - tauLo) * i) / 40);
        const n = nLo + ((nHi - nLo) * j) / 30;
        const c = tryOne(tau, n);
        if (c.sse < best.sse) best = c;
      }
    const lt = Math.log(best.tau);
    const span = (tauHi - tauLo) / 8;
    tauLo = lt - span;
    tauHi = lt + span;
    const ns = (nHi - nLo) / 8;
    nLo = Math.max(0.02, best.n - ns);
    nHi = Math.min(1, best.n + ns);
  }
  const fit = pts.map((p) => best.lnqi - (p.t / best.tau) ** best.n);
  return { kind: "sedm", qi: Math.exp(best.lnqi), tau: best.tau, n: best.n, r2: r2Of(ys, fit), points: pts.length };
}

/**
 * Duong: ln q = ln qi - m ln x + a/(1-m)·(x^(1-m) - 1), x = t + 1 (months). For each m on a grid, ln qi and a come
 * from a two-term least squares.
 */
export function fitDuong(pts: RatePoint[]): ModelFit | null {
  if (pts.length < 4) return null;
  const ys = pts.map((p) => Math.log(p.rate));
  const tryOne = (m: number) => {
    // y + m ln x = ln qi + a·z, z = (x^(1-m) - 1)/(1-m)
    const zs = pts.map((p) => ((p.t + 1) ** (1 - m) - 1) / (1 - m));
    const ws = pts.map((p, i) => (ys[i] ?? 0) + m * Math.log(p.t + 1));
    const nPts = pts.length;
    const mz = zs.reduce((a, z) => a + z, 0) / nPts;
    const mw = ws.reduce((a, w) => a + w, 0) / nPts;
    const szz = zs.reduce((a, z) => a + (z - mz) ** 2, 0);
    const szw = zs.reduce((a, z, i) => a + (z - mz) * ((ws[i] ?? 0) - mw), 0);
    const a = szz > 0 ? szw / szz : 0;
    const lnqi = mw - a * mz;
    const sse = ws.reduce((s, w, i) => s + (w - lnqi - a * (zs[i] ?? 0)) ** 2, 0);
    return { m, a, lnqi, sse };
  };
  let best = tryOne(1.1);
  let lo = 1.001;
  let hi = 2;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i <= 60; i++) {
      const m = lo + ((hi - lo) * i) / 60;
      if (Math.abs(1 - m) < 1e-6) continue;
      const c = tryOne(m);
      if (c.sse < best.sse) best = c;
    }
    const span = (hi - lo) / 10;
    lo = Math.max(1.0005, best.m - span);
    hi = best.m + span;
  }
  const fit = pts.map((p) => best.lnqi - best.m * Math.log(p.t + 1) + (best.a / (1 - best.m)) * ((p.t + 1) ** (1 - best.m) - 1));
  return { kind: "duong", qi: Math.exp(best.lnqi), a: best.a, m: best.m, r2: r2Of(ys, fit), points: pts.length };
}

/** A fitted model as the forecast segment that carries it on from the forecast start (`tStart` months in). */
export function segmentFromFit(f: ModelFit, tStart: number, dmin = 0.06): Segment {
  const t0 = Math.max(0, tStart);
  const qAt = f.kind === "sedm" ? sedmRate(f.qi, f.tau ?? 12, f.n ?? 0.5, dmin, t0) : duongRate(f.qi, f.a ?? 1, f.m ?? 1.1, dmin, t0);
  const base = { qi: qAt, dmin, t0, note: `Fitted to history, r² ${f.r2.toFixed(3)}` };
  return f.kind === "sedm" ? { kind: "sedm", tau: f.tau, n: f.n, ...base } : { kind: "duong", a: f.a, m: f.m, ...base };
}

/** Monthly rates typed or pasted as text: numbers split on commas, spaces, tabs or new lines. */
export function parseRates(text: string): number[] {
  return text
    .split(/[\s,;]+/)
    .filter((x) => /\d/.test(x))
    .map((x) => Number(x.replace(/[^0-9.eE+-]/g, "")))
    .filter((x) => Number.isFinite(x) && x >= 0);
}

// ---------- flow regimes ----------

/** Straight lines a log-log rate-time plot is read against: their slope says which flow the well is in. */
export const FLOW_REGIMES = [
  { slope: -0.25, label: "Bilinear flow (−¼)" },
  { slope: -0.5, label: "Linear flow (−½)" },
  { slope: -1, label: "Boundary-dominated (−1)" },
] as const;

/** The slope of log rate against log time over the history, by least squares: the well's current flow regime. */
export function logLogSlope(pts: RatePoint[], last = 12): { slope: number; regime: string } | null {
  const use = pts.slice(-Math.max(3, last));
  if (use.length < 3) return null;
  const xs = use.map((p) => Math.log(p.t));
  const ys = use.map((p) => Math.log(p.rate));
  const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
  const my = ys.reduce((a, y) => a + y, 0) / ys.length;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const sxy = xs.reduce((a, x, i) => a + (x - mx) * ((ys[i] ?? 0) - my), 0);
  if (sxx <= 0) return null;
  const slope = sxy / sxx;
  const regime =
    slope > -0.15 ? "Flat or rising" : slope > -0.37 ? "Bilinear flow" : slope > -0.75 ? "Linear flow" : slope > -1.4 ? "Boundary-dominated flow" : "Steeper than boundary-dominated";
  return { slope, regime };
}

/** Months from a month back to the first producing month (for the forecast start). */
export function monthsOn(history: ProdMonth[], month: string): number {
  const first = [...history].sort((a, b) => a.month.localeCompare(b.month)).find((h) => h.oil > 0 || h.gas > 0)?.month;
  return first ? monthIndex(first, month) : 0;
}
