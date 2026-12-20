import assert from "node:assert/strict";
import { test } from "node:test";
import { rateAt } from "./engine/engine.ts";
import { fitThrough, inside, restate, solveB, trumpet, walk } from "./graphtools.ts";

const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test("solveB puts the curve through the bend point", () => {
  const p = { qi: 500, di: 0.8, b: 0.3, dmin: 0.06 };
  const want = rateAt({ ...p, b: 1.1 }, 30);
  near(solveB(p, 30, want).b, 1.1, 1e-6);
});

test("a fit through points on a known curve gives the curve back", () => {
  const p = { qi: 800, di: 0.9, b: 0.7, dmin: 0.06 };
  const pts = [-12, -6, 0, 6, 18, 36].map((t) => ({ t, q: rateAt(restate(p, 0), t + 12) }));
  const f = fitThrough(pts, 0.06)!;
  for (const t of [0, 12, 60]) near(rateAt(f, t) / rateAt(p, t + 12), 1, 0.02);
});

test("restate forward and back", () => {
  const p = { qi: 100, di: 0.5, b: 0.5, dmin: 0 };
  const fwd = restate(p, 6);
  near(rateAt(fwd, 6), rateAt(p, 12), 1e-9);
  const back = restate(p, -6);
  near(rateAt(back, 6), rateAt(p, 0), 1e-9);
  near(rateAt(back, 18), rateAt(p, 12), 1e-9);
});

test("polygon test and walking", () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.ok(inside({ x: 5, y: 5 }, sq));
  assert.ok(!inside({ x: 11, y: 5 }, sq));
  const w = walk([10, 8, 6], [31, 28, 31], 1);
  assert.equal(w.cum, 310 + 224);
  assert.equal(w.remaining, 186);
});

test("trumpet narrows as wells are added and centres on the mean", () => {
  const eurs = [100, 150, 200, 300, 400, 600, 900];
  const t = trumpet(eurs, 40);
  const first = t[0]!;
  const last = t.at(-1)!;
  assert.ok(first.p10 - first.p90 > (last.p10 - last.p90) * 3);
  const mean = eurs.reduce((a, b) => a + b, 0) / eurs.length;
  assert.ok(Math.abs(last.p50 - mean) / mean < 0.08);
  assert.deepEqual(trumpet(eurs, 40), t);
});
