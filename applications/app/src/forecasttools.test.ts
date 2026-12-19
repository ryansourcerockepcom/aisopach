import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, duongRate, rateInSegment, sedmRate } from "./engine/engine.ts";
import { fitDuong, fitSedm, logLogSlope, parseRates, ratePoints, segmentFromFit } from "./forecasttools.ts";

const synth = (f: (t: number) => number, n = 36) =>
  Array.from({ length: n }, (_, i) => ({ month: addMonths("2024-01", i), oil: f(i + 0.5) * 30, gas: 0, days: 30 }));

test("SEDM fit recovers the curve it was made from", () => {
  const pts = ratePoints(synth((t) => sedmRate(500, 9, 0.4, 0, t)), "oil");
  const f = fitSedm(pts);
  assert.ok(f);
  assert.ok(f.r2 > 0.999, String(f.r2));
  assert.ok(Math.abs((f.n ?? 0) - 0.4) < 0.03, String(f.n));
  assert.ok(Math.abs(f.qi - 500) / 500 < 0.05, String(f.qi));
});

test("Duong fit recovers the curve it was made from", () => {
  const pts = ratePoints(synth((t) => duongRate(800, 1.4, 1.2, 0, t)), "oil");
  const f = fitDuong(pts);
  assert.ok(f);
  assert.ok(f.r2 > 0.999, String(f.r2));
  assert.ok(Math.abs((f.m ?? 0) - 1.2) < 0.02, String(f.m));
  assert.ok(Math.abs((f.a ?? 0) - 1.4) < 0.05, String(f.a));
});

test("a fitted segment carries on from the forecast start without a jump", () => {
  const f = fitSedm(ratePoints(synth((t) => sedmRate(500, 9, 0.4, 0, t)), "oil"));
  assert.ok(f);
  const seg = segmentFromFit(f, 36, 0.06);
  // At the start it is the fitted curve at month 36; a year on it follows the curve.
  assert.ok(Math.abs(rateInSegment(seg, seg.qi ?? 0, 0) - sedmRate(f.qi, f.tau ?? 0, f.n ?? 0, 0.06, 36)) < 1e-9);
  assert.ok(Math.abs(rateInSegment(seg, seg.qi ?? 0, 12) - sedmRate(f.qi, f.tau ?? 0, f.n ?? 0, 0.06, 48)) < 1e-6);
});

test("terminal decline takes over once the model declines slower than it", () => {
  // Far out, the month-on-month decline is the terminal rate.
  const q1 = sedmRate(500, 9, 0.4, 0.08, 400);
  const q2 = sedmRate(500, 9, 0.4, 0.08, 401);
  assert.ok(Math.abs(Math.log(q1 / q2) - 0.08 / 12) < 1e-9);
  const d1 = duongRate(800, 1.4, 1.2, 0.08, 500);
  const d2 = duongRate(800, 1.4, 1.2, 0.08, 501);
  assert.ok(Math.abs(Math.log(d1 / d2) - 0.08 / 12) < 1e-9);
});

test("log-log slope reads linear flow from a half-slope well", () => {
  const pts = ratePoints(synth((t) => 1000 * t ** -0.5, 24), "oil");
  const s = logLogSlope(pts);
  assert.ok(s);
  assert.ok(Math.abs(s.slope + 0.5) < 0.01);
  assert.equal(s.regime, "Linear flow");
});

test("rates paste from a spreadsheet column or a list", () => {
  assert.deepEqual(parseRates("100, 250\n300\t280;270"), [100, 250, 300, 280, 270]);
  assert.deepEqual(parseRates("1,200 bad"), [1, 200]);
});

test("a typed table runs month by month, then holds its last rate", () => {
  const seg = { kind: "table" as const, rates: [10, 20, 30] };
  assert.equal(rateInSegment(seg, 0, 0.5), 10);
  assert.equal(rateInSegment(seg, 0, 2.5), 30);
  assert.equal(rateInSegment(seg, 0, 9), 30);
});
