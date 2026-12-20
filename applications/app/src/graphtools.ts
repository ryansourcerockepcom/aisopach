// The forecast tools PHDWin has on its graph, as pure functions: the bend handle (solve b), a fit through clicked
// points (Multi), a fit to the points inside a drawn polygon (Cull), and walking along the curve.
import { type ArpsParams, rateAt } from "./engine/engine.ts";

/** The b that puts the curve at `rate` at month t, keeping qi, Di and Dmin (rate rises with b). */
export function solveB(p: ArpsParams, t: number, rate: number, bMax = 2): ArpsParams {
  const q = (b: number) => rateAt({ ...p, b, form: undefined }, t);
  if (!(rate > 0) || p.qi <= 0) return p;
  if (rate <= q(0)) return { ...p, b: 0, form: undefined };
  if (rate >= q(bMax)) return { ...p, b: bMax, form: undefined };
  let lo = 0;
  let hi = bMax;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (q(m) < rate) lo = m;
    else hi = m;
  }
  return { ...p, b: (lo + hi) / 2, form: undefined };
}

export interface Pt {
  /** Months from the forecast start (negative: in the history). */
  t: number;
  /** Rate, per day. */
  q: number;
}
const B_GRID = Array.from({ length: 31 }, (_, i) => i * 0.05);
/**
 * The Arps curve, stated from the forecast start (t = 0), that best goes through the points (least squares on log
 * rate). Grid on b and Di, qi solved exactly for each; then a finer pass. With a terminal decline `dmin`.
 */
export function fitThrough(pts: Pt[], dmin = 0.06, fixB?: number | null): ArpsParams | null {
  const use = pts.filter((p) => p.q > 0 && Number.isFinite(p.t));
  if (use.length < 2) return null;
  const t0 = Math.min(...use.map((p) => p.t));
  // Fit from the first point (so the hyperbola is defined), then restate at t = 0.
  const rel = use.map((p) => ({ t: p.t - t0, lq: Math.log(p.q) }));
  const score = (di: number, b: number) => {
    const shape = rel.map((p) => Math.log(rateAt({ qi: 1, di, b, dmin }, p.t)));
    const lqi = rel.reduce((a, p, i) => a + p.lq - shape[i]!, 0) / rel.length;
    const err = rel.reduce((a, p, i) => a + (p.lq - lqi - shape[i]!) ** 2, 0);
    return { err, qi: Math.exp(lqi) };
  };
  let best = { err: Infinity, di: 0.5, b: 0.5, qi: 1 };
  const bs = fixB != null ? [fixB] : B_GRID;
  for (const b of bs)
    for (let k = 0; k <= 60; k++) {
      const di = 0.01 * 1.12 ** k;
      const s = score(di, b);
      if (s.err < best.err) best = { err: s.err, di, b, qi: s.qi };
    }
  for (let pass = 0; pass < 2; pass++) {
    const db = pass ? 0.005 : 0.02;
    for (let i = -5; i <= 5; i++)
      for (let k = -8; k <= 8; k++) {
        const b = fixB != null ? fixB : Math.max(0, Math.min(2, best.b + i * db));
        const di = best.di * (1 + (pass ? 0.005 : 0.03)) ** k;
        const s = score(di, b);
        if (s.err < best.err) best = { err: s.err, di, b, qi: s.qi };
      }
  }
  const p: ArpsParams = { qi: best.qi, di: best.di, b: best.b, dmin };
  return restate(p, -t0);
}

/** A curve that starts `shift` months before t = 0, restated with t = 0 as its start (shift < 0: it starts later). */
export function restate(p: ArpsParams, shift: number): ArpsParams {
  if (shift === 0) return p;
  const qi = rateAt(p, Math.max(0, shift));
  if (shift < 0) {
    // The curve starts after t = 0: carry its start back along the same hyperbola (rate at -shift months earlier).
    const b = p.b;
    const ty = shift / 12;
    if (b <= 0.001) return { ...p, qi: p.qi * Math.exp(-p.di * ty) };
    const base = 1 + b * p.di * ty;
    if (base <= 0) return p;
    return { ...p, qi: p.qi / base ** (1 / b), di: p.di / base };
  }
  const ty = shift / 12;
  const di = p.b <= 0.001 ? p.di : p.di / (1 + p.b * p.di * ty);
  return { ...p, qi, di: p.dmin > 0 ? Math.max(di, Math.min(p.dmin, di)) : di };
}

/** Is a point inside a polygon (even-odd rule)? */
export function inside(pt: { x: number; y: number }, poly: { x: number; y: number }[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Walking the forecast: the rate in month j, the volume to date from the forecast start, and what is left. */
export function walk(rates: number[], days: number[], j: number) {
  const k = Math.max(0, Math.min(rates.length - 1, j));
  let cum = 0;
  let rest = 0;
  rates.forEach((r, i) => {
    const v = r * (days[i] ?? 30.4375);
    if (i <= k) cum += v;
    else rest += v;
  });
  return { j: k, rate: rates[k] ?? 0, cum, remaining: rest, ultimate: cum + rest };
}

/**
 * The trumpet plot (PHDWin's type-curve uncertainty by well count): for a program of n wells drawn from the analogs,
 * the P90, P50 and P10 of the average EUR. The band narrows (a trumpet) as n grows. Bootstrap with a fixed seed so the
 * same analogs always draw the same plot.
 */
export function trumpet(eurs: number[], maxWells = 40, draws = 1500, seed = 7): { n: number; p90: number; p50: number; p10: number }[] {
  const v = eurs.filter((e) => e > 0);
  if (!v.length) return [];
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  const pick = (q: number[], f: number) => q[Math.min(q.length - 1, Math.max(0, Math.round(f * (q.length - 1))))]!;
  const out: { n: number; p90: number; p50: number; p10: number }[] = [];
  const ns = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 75, 100].filter((n) => n <= maxWells);
  for (const n of ns) {
    const means: number[] = [];
    for (let d = 0; d < draws; d++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += v[Math.floor(rnd() * v.length)]!;
      means.push(sum / n);
    }
    means.sort((a, b) => a - b);
    // SPEE convention: P90 is the low case.
    out.push({ n, p90: pick(means, 0.1), p50: pick(means, 0.5), p10: pick(means, 0.9) });
  }
  return out;
}
