import assert from "node:assert/strict";
import { test } from "node:test";
import { analogCandidates, curveVolume } from "./operators.ts";
import {
  applyCurve,
  copyTypeCurve,
  deleteTypeCurve,
  deriveNormalized,
  filterAnalogs,
  manualTypeCurve,
  NO_FILTER,
  normInv,
  probit,
  saveDerived,
  addTypeCurve,
} from "./typecurves.ts";
import { demoBook, evaluate, runOne } from "./workbench.ts";

const book = demoBook("2026-11");
const { runs } = evaluate(book);
const analogs = analogCandidates(book).filter((c) => (c.interest ?? "wi") === "wi");
const ids = analogs.map((c) => c.id);

test("the inverse normal matches known quantiles", () => {
  assert.ok(Math.abs(normInv(0.5)) < 1e-9);
  assert.ok(Math.abs(normInv(0.9) - 1.2815515655) < 1e-6);
  assert.ok(Math.abs(normInv(0.01) + 2.3263478740) < 1e-6);
});

test("analogs filter by field and by vintage", () => {
  const wa = filterAnalogs(analogs, { ...NO_FILTER, field: "formation", value: "Wolfcamp A" });
  assert.ok(wa.length > 0 && wa.length < analogs.length);
  assert.ok(wa.every((c) => c.formation === "Wolfcamp A"));
  assert.equal(filterAnalogs(analogs, { ...NO_FILTER, fromYear: 2100 }).length, 0);
});

test("normalising to a longer lateral raises the curve", () => {
  const plain = deriveNormalized(book, ids, "peak", null);
  const long = deriveNormalized(book, ids, "peak", 15000);
  assert.ok(curveVolume(long.p50.oil) > curveVolume(plain.p50.oil));
  const b = saveDerived(book, "WA 15k", long, "2026-12-18");
  assert.equal(b.typeCurves?.at(-1)?.lateralFt, 15000);
});

test("the probit fit orders P90 < P50 < P10 and reports the ratio", () => {
  const p = probit(book, runs, ids);
  assert.ok(p);
  assert.ok(p.p90 < p.p50 && p.p50 < p.p10);
  assert.ok(Math.abs(p.ratio - p.p10 / p.p90) < 1e-9);
  assert.equal(p.points.length, ids.length);
  assert.ok(p.points.every((x, i, a) => i === 0 || (a[i - 1]?.eur ?? 0) >= x.eur));
});

test("a curve by hand scales its high and low cases from the middle", () => {
  const t = manualTypeCurve("Hand", { oil: { qi: 800, di: 0.8, b: 1, dmin: 0.07 }, gas: { qi: 2000, di: 0.8, b: 1, dmin: 0.07 } }, { high: 1.5, low: 0.6 }, "2026-12-18", 10000);
  assert.equal(t.p10.oil.qi, 1200);
  assert.equal(t.p90.gas.qi, 1200);
  let b = addTypeCurve(book, t);
  b = copyTypeCurve(b, t.id, "2026-12-18");
  assert.equal(b.typeCurves?.length, 2);
  b = deleteTypeCurve(b, t.id);
  assert.equal(b.typeCurves?.length, 1);
});

test("applying with a risk factor and by lateral scales the well's volumes", () => {
  const t = manualTypeCurve("Hand", { oil: { qi: 800, di: 0.8, b: 1, dmin: 0.07 }, gas: { qi: 2000, di: 0.8, b: 1, dmin: 0.07 } }, { high: 1.5, low: 0.6 }, "2026-12-18", 10000);
  const pud = book.cases.find((c) => c.id === "demo-7");
  assert.ok(pud);
  let b = addTypeCurve({ ...book, cases: book.cases.map((c) => (c.id === pud.id ? { ...c, lateralFt: 5000 } : c)) }, t);
  const full = applyCurve(b, t.id, "p50", [pud.id]);
  b = applyCurve(b, t.id, "p50", [pud.id], { risk: 0.8, byLateral: true });
  const c = b.cases.find((x) => x.id === pud.id);
  assert.equal(c?.typeCurveFactor, 0.4);
  const e1 = runOne(full.cases.find((x) => x.id === pud.id) as never, b.settings).econ;
  const e2 = runOne(c as never, b.settings).econ;
  assert.ok(e1 && e2 && Math.abs(e2.eur.oil / e1.eur.oil - 0.4) < 0.02);
});
