// Type curves beyond deriving one from analogs: pick analogs by field and vintage, normalise by lateral length,
// build a curve by hand, edit, copy and delete saved curves, the spread of analog EURs on a probit plot (SPEE
// Monograph 5), and apply a curve with a risk factor and scaled to each location's lateral.
import { deriveTypeCurve, type DerivedTypeCurve } from "./engine/analysis.ts";
import type { ArpsParams } from "./engine/engine.ts";
import { attrOf, type GroupField, type Percentile, typeCurveTargets } from "./operators.ts";
import { type Book, type CaseRun, newId, type SavedTypeCurve, type WellCase } from "./workbench.ts";

export interface AnalogFilter {
  field: GroupField | "";
  value: string;
  /** First-production year range, inclusive; blank for any. */
  fromYear: number | null;
  toYear: number | null;
}
export const NO_FILTER: AnalogFilter = { field: "", value: "", fromYear: null, toYear: null };

export const firstProdYear = (c: WellCase): number | null => {
  const m = c.history.find((h) => h.oil > 0 || h.gas > 0)?.month;
  return m ? Number(m.slice(0, 4)) : null;
};

export function filterAnalogs(cands: WellCase[], f: AnalogFilter): WellCase[] {
  return cands.filter((c) => {
    if (f.field && f.value && attrOf(c, f.field) !== f.value) return false;
    const y = firstProdYear(c);
    if (f.fromYear != null && (y == null || y < f.fromYear)) return false;
    if (f.toYear != null && (y == null || y > f.toYear)) return false;
    return true;
  });
}

/** Derive from analogs, with each well's rates scaled to a common lateral length when one is given. */
export function deriveNormalized(book: Book, ids: string[], alignTo: "peak" | "first", lateralFt: number | null): DerivedTypeCurve {
  const wells = book.cases
    .filter((c) => ids.includes(c.id))
    .map((c) => ({ id: c.id, name: c.name, lateralFt: c.lateralFt ?? null, production: c.history }));
  return deriveTypeCurve(wells, { alignTo, months: 120, normalizeLateralFt: lateralFt || null });
}

export function saveDerived(book: Book, name: string, d: DerivedTypeCurve, today: string, notes = ""): Book {
  const tc: SavedTypeCurve = {
    id: newId(),
    name: name.trim() || `Type curve ${(book.typeCurves?.length ?? 0) + 1}`,
    created: today,
    wells: d.perWell.map((w) => w.id),
    p10: d.p10,
    p50: d.p50,
    p90: d.p90,
    lateralFt: d.normalizedTo,
    source: "analogs",
    notes,
  };
  return { ...book, typeCurves: [...(book.typeCurves ?? []), tc] };
}

/** A curve typed in: the middle case, with the high and low cases as multiples of its rate. */
export function manualTypeCurve(
  name: string,
  p50: { oil: ArpsParams; gas: ArpsParams },
  spread: { high: number; low: number },
  today: string,
  lateralFt: number | null,
): SavedTypeCurve {
  const scale = (k: number) => ({ oil: { ...p50.oil, qi: p50.oil.qi * k }, gas: { ...p50.gas, qi: p50.gas.qi * k } });
  return {
    id: newId(),
    name: name.trim() || "Type curve by hand",
    created: today,
    wells: [],
    p10: scale(spread.high),
    p50: scale(1),
    p90: scale(spread.low),
    lateralFt,
    source: "manual",
  };
}

export const addTypeCurve = (book: Book, tc: SavedTypeCurve): Book => ({ ...book, typeCurves: [...(book.typeCurves ?? []), tc] });
export const updateTypeCurve = (book: Book, tc: SavedTypeCurve): Book => ({
  ...book,
  typeCurves: (book.typeCurves ?? []).map((t) => (t.id === tc.id ? tc : t)),
});
export const deleteTypeCurve = (book: Book, id: string): Book => ({ ...book, typeCurves: (book.typeCurves ?? []).filter((t) => t.id !== id) });
export const copyTypeCurve = (book: Book, id: string, today: string): Book => {
  const t = book.typeCurves?.find((x) => x.id === id);
  return t ? addTypeCurve(book, { ...structuredClone(t), id: newId(), name: `${t.name} (copy)`, created: today }) : book;
};

/** How many wells use each saved curve. */
export const usesOf = (book: Book, tc: SavedTypeCurve) => book.cases.filter((c) => c.typeCurveName?.startsWith(tc.name)).length;

/**
 * Apply a saved curve at one percentile. `risk` scales the volumes (0.8 = 80%); with `byLateral`, each location's
 * volumes are scaled by its lateral over the curve's.
 */
export function applyCurve(
  book: Book,
  tcId: string,
  which: Percentile,
  ids: string[],
  o: { risk?: number; byLateral?: boolean } = {},
): Book {
  const tc = book.typeCurves?.find((t) => t.id === tcId);
  if (!tc) return book;
  const targets = new Set(typeCurveTargets(book).map((c) => c.id));
  const risk = o.risk ?? 1;
  return {
    ...book,
    cases: book.cases.map((c) => {
      if (!ids.includes(c.id) || !targets.has(c.id)) return c;
      const lat = o.byLateral && tc.lateralFt && c.lateralFt ? c.lateralFt / tc.lateralFt : 1;
      const factor = risk * lat;
      return {
        ...c,
        typeCurve: { oil: { ...tc[which].oil }, gas: { ...tc[which].gas } },
        typeCurveName: `${tc.name}, ${which.toUpperCase()}`,
        typeCurveFactor: factor === 1 ? null : Math.round(factor * 10000) / 10000,
      };
    }),
  };
}

// ---------- probit (SPEE Monograph 5) ----------

/** The inverse of the standard normal distribution (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  const [a0, a1, a2, a3, a4, a5] = a as [number, number, number, number, number, number];
  const [b0, b1, b2, b3, b4] = b as [number, number, number, number, number];
  const [c0, c1, c2, c3, c4, c5] = c as [number, number, number, number, number, number];
  const [d0, d1, d2, d3] = d as [number, number, number, number];
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  }
  if (p > 1 - lo) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a0 * r + a1) * r + a2) * r + a3) * r + a4) * r + a5) * q) / (((((b0 * r + b1) * r + b2) * r + b3) * r + b4) * r + 1);
}

export interface ProbitPoint {
  id: string;
  name: string;
  eur: number;
  /** Chance of exceeding this EUR (plotting position), and its normal score. */
  exceed: number;
  z: number;
}
export interface Probit {
  points: ProbitPoint[];
  /** Lognormal fit: P90 low, P50, P10 high (P10 means a 10% chance of more). */
  p90: number;
  p50: number;
  p10: number;
  mean: number;
  /** Swanson's mean, 0.3 P90 + 0.4 P50 + 0.3 P10 (the PHDWin probit plot shows it). */
  swanson: number;
  ratio: number;
  mu: number;
  sigma: number;
}

/** Analogs' EURs (gross oil-equivalent, from their forecasts) on lognormal probability axes. */
export function probit(book: Book, runs: Map<string, CaseRun>, ids: string[], stream: "oil" | "gas" | "boe" = "boe"): Probit | null {
  const pts = book.cases
    .filter((c) => ids.includes(c.id))
    .flatMap((c) => {
      const e = runs.get(c.id)?.econ;
      if (!e) return [];
      // Lateral-normalised wells would distort this; EUR is the well's own.
      const cum = c.history.reduce((a, h) => ({ oil: a.oil + h.oil, gas: a.gas + h.gas }), { oil: 0, gas: 0 });
      const oil = e.eur.oil || cum.oil + e.gross.oil;
      const gas = e.eur.gas || cum.gas + e.gross.gas;
      const v = stream === "oil" ? oil : stream === "gas" ? gas : oil + gas / 6;
      return v > 0 ? [{ id: c.id, name: c.name, eur: v }] : [];
    })
    .sort((a, b) => b.eur - a.eur);
  const n = pts.length;
  if (n < 3) return null;
  const points = pts.map((p, i) => {
    // Hazen plotting position, as Monograph 5 uses.
    const exceed = (i + 0.5) / n;
    return { ...p, exceed, z: normInv(1 - exceed) };
  });
  const logs = points.map((p) => Math.log(p.eur));
  const mu = logs.reduce((a, v) => a + v, 0) / n;
  const sigma = Math.sqrt(logs.reduce((a, v) => a + (v - mu) ** 2, 0) / (n - 1));
  const z10 = normInv(0.9);
  const p90 = Math.exp(mu - z10 * sigma);
  const p10 = Math.exp(mu + z10 * sigma);
  return { points, p90, p50: Math.exp(mu), p10, mean: Math.exp(mu + (sigma * sigma) / 2), swanson: 0.3 * p90 + 0.4 * Math.exp(mu) + 0.3 * p10, ratio: p10 / p90, mu, sigma };
}
