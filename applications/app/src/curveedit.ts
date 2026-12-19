// Dragging a decline curve on the graph: the start handle sets qi, the end handle sets the initial decline (Di) so the
// curve passes through the point dropped, with b and the terminal decline kept. Pure, so it can be tested.
import { type ArpsParams, effectiveB, rateAt } from "./engine/engine.ts";

/** qi scaled so the rate at month t moves from `from` to `to`; the shape is unchanged. */
export function dragStart(p: ArpsParams, from: number, to: number): ArpsParams {
  if (!(from > 0) || !(to > 0)) return p;
  return { ...p, qi: p.qi * (to / from) };
}

/** The Di that puts the curve at `rate` at month t, keeping qi, b and Dmin. Bisection on a curve that falls as Di
 * rises; the answer is held between 0.1% and 2,000% a year (nominal). */
export function solveDi(p: ArpsParams, t: number, rate: number): ArpsParams {
  const lo0 = 0.001;
  const hi0 = 20;
  const q = (di: number) => rateAt({ ...p, di }, t);
  if (!(rate > 0) || p.qi <= 0) return p;
  if (rate >= q(lo0)) return { ...p, di: lo0 };
  if (rate <= q(hi0)) return { ...p, di: hi0 };
  let lo = lo0;
  let hi = hi0;
  for (let i = 0; i < 80; i++) {
    const mid = Math.sqrt(lo * hi);
    if (q(mid) > rate) lo = mid;
    else hi = mid;
  }
  return { ...p, di: Math.sqrt(lo * hi) };
}

/** Where the end handle sits: ten years out, or the last month shown if the curve ends sooner. */
export const endIndex = (n: number) => Math.max(1, Math.min(n - 1, 120));

/** The rate the dragged curve gives where the drawn one gave `drawn`: the drawn forecast carries interest, risk and
 * the economic limit, so the change is applied as a ratio of the two Arps curves at that month. */
export const previewRate = (drawn: number, before: ArpsParams, after: ArpsParams, t: number) => {
  const b = rateAt(before, t);
  return b > 0 ? (drawn * rateAt(after, t)) / b : 0;
};

/** A fitted curve (measured from its own start, `shift` months after first production) restated from the forecast
 * start, so month 0 on the graph is month 0 of the curve. Hyperbolic decline restarts exactly: the rate and the
 * instantaneous decline at that month become the new qi and Di, with b and Dmin kept. */
export function fromStart(p: ArpsParams, monthsIn: number): ArpsParams {
  const t = Math.max(0, monthsIn);
  if (!(t > 0)) return { qi: p.qi, di: p.di, b: p.b, dmin: p.dmin, form: p.form };
  const qi = rateAt(p, t);
  const ty = t / 12;
  const b = effectiveB(p);
  let di: number;
  if (p.dmin > 0 && p.di <= p.dmin) di = p.dmin;
  else if (b <= 0.001) di = p.di;
  else {
    di = p.di / (1 + b * p.di * ty);
    if (p.dmin > 0 && di < p.dmin) di = p.dmin;
  }
  return { qi, di, b: p.b, dmin: p.dmin, form: p.form };
}
