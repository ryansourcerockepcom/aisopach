import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_DISPLAY,
  type Display,
  boeIn,
  moneyIn,
  priceFromDisplay,
  priceToDisplay,
  priceUnit,
} from "./format.ts";
import {
  analogCandidates,
  applyTypeCurve,
  bookCases,
  curveVolume,
  deriveFrom,
  groupRows,
  mcConfig,
  runMonteCarlo,
  runScenarios,
  runTornado,
  saveTypeCurve,
  typeCurveTargets,
} from "./operators.ts";
import { demoBook, evaluate, withDefaults } from "./workbench.ts";

const metricCad: Display = { units: "metric", currency: "CAD", perUsd: 1.4 };

test("metric units and another currency change what is shown, never the stored number", () => {
  assert.equal(boeIn(1_000_000, DEFAULT_DISPLAY), "1 MMBOE");
  assert.equal(boeIn(1_000_000, metricCad), "159 e³m³OE");
  assert.equal(moneyIn(2_500_000, DEFAULT_DISPLAY), "$2.5MM");
  assert.equal(moneyIn(2_500_000, metricCad), "CA$3.5MM");
  for (const kind of ["per_bbl", "per_mmbtu", "per_mcf", "per_boe"] as const) {
    const shown = priceToDisplay(kind, 70, metricCad);
    assert.ok(Math.abs(priceFromDisplay(kind, shown, metricCad) - 70) < 1e-9, kind);
  }
  // $70/bbl at 1.4 CAD per USD is about CA$616 per cubic metre.
  assert.ok(Math.abs(priceToDisplay("per_bbl", 70, metricCad) - 616.4) < 0.1);
  assert.equal(priceUnit("per_mmbtu", metricCad), "CA$/GJ");
});

test("a book saved before display settings existed loads with field units and US dollars", () => {
  const old = demoBook() as unknown as { settings: Record<string, unknown> };
  delete old.settings.display;
  const b = withDefaults(old as never);
  assert.deepEqual(b.settings.display, DEFAULT_DISPLAY);
  assert.deepEqual(b.typeCurves, []);
});

test("scenarios side by side: the downside cases are worth less than the base, the upside more", () => {
  const book = demoBook();
  const { cases, skipped } = bookCases(book, "1P");
  assert.equal(skipped.length, 0);
  assert.equal(cases.length, 11);
  const r = Object.fromEntries(runScenarios(cases).map((s) => [s.key, s]));
  const base = r.base?.pv10 ?? 0;
  assert.ok(base > 0);
  for (const k of ["bank", "low", "costs", "volumes", "delay"]) assert.ok((r[k]?.pv10 ?? 0) < base, k);
  assert.ok((r.high?.pv10 ?? 0) > base);
  // The base scenario is the same answer the dashboard shows for those cases.
  const ev = evaluate(book);
  const dash = cases.reduce((a, c) => a + (ev.runs.get(c.id)?.econ?.pv["10"] ?? 0), 0);
  assert.ok(Math.abs(dash - base) < 1);
});

test("the tornado ranks inputs by swing, and Monte Carlo gives P90 at or below P50 at or below P10", () => {
  const { cases } = bookCases(demoBook(), "1P");
  const t = runTornado(cases);
  assert.ok(t.rows.length >= 6);
  for (let i = 1; i < t.rows.length; i++) assert.ok((t.rows[i - 1]?.swing ?? 0) >= (t.rows[i]?.swing ?? 0));
  const mc = runMonteCarlo(cases, mcConfig(60, 3));
  const pv = mc.metrics.pv10;
  assert.ok(pv.p90 <= pv.p50 && pv.p50 <= pv.p10);
  assert.equal(mc.iterations, 60);
  assert.ok(mc.drivers.length > 0);
  // Same seed, same answer.
  assert.equal(runMonteCarlo(cases, mcConfig(60, 3)).metrics.pv10.p50, pv.p50);
});

test("a type curve from the producing wells can be saved and applied to the undeveloped cases", () => {
  let book = demoBook();
  const analogs = analogCandidates(book).map((c) => c.id);
  assert.equal(analogs.length, 9);
  const d = deriveFrom(book, analogs);
  assert.ok(curveVolume(d.p10.oil) >= curveVolume(d.p50.oil));
  assert.ok(curveVolume(d.p50.oil) >= curveVolume(d.p90.oil));
  book = saveTypeCurve(book, "Midland Wolfcamp A", d, "2026-12-17");
  const tc = book.typeCurves?.[0];
  assert.ok(tc);
  const targets = typeCurveTargets(book).map((c) => c.id);
  const next = applyTypeCurve(book, tc.id, "p50", [...targets, analogs[0] as string]);
  const pud = next.cases.find((c) => c.id === "demo-7");
  assert.deepEqual(pud?.typeCurve?.oil, tc.p50.oil);
  assert.equal(pud?.typeCurveName, "Midland Wolfcamp A, P50");
  // A producing well keeps its own forecast.
  assert.equal(next.cases.find((c) => c.id === analogs[0])?.typeCurve, book.cases.find((c) => c.id === analogs[0])?.typeCurve);
  assert.ok(evaluate(next).runs.get("demo-7")?.econ);
});

test("groups nest, add up to the whole, and keep every case for drill-down", () => {
  const book = demoBook();
  const ev = evaluate(book);
  const figures = new Map(
    [...ev.runs].map(([id, r]) => [id, { netBoe: r.econ?.net.boe ?? 0, pv10: r.econ?.pv["10"] ?? 0, netCf: r.econ?.netCf ?? 0 }]),
  );
  const reserves = book.cases.filter((c) => ["PDP", "PDNP", "PUD", "PROB", "POSS"].includes(c.category));
  const rows = groupRows(reserves, figures, ["county", "category"]);
  const total = reserves.reduce((a, c) => a + (figures.get(c.id)?.pv10 ?? 0), 0);
  assert.ok(Math.abs(rows.reduce((a, r) => a + r.pv10, 0) - total) < 1);
  assert.equal(rows.reduce((a, r) => a + r.cases, 0), reserves.length);
  for (const r of rows) {
    assert.equal(r.children.reduce((a, c) => a + c.cases, 0), r.cases);
    assert.deepEqual(r.children.flatMap((c) => c.ids).sort(), [...r.ids].sort());
  }
  assert.deepEqual(rows.map((r) => r.label).sort(), ["Howard", "Martin", "Midland"]);
});
