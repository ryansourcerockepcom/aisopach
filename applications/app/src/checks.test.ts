import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBook } from "./checks.ts";
import { type Book, demoBook, evaluate, type WellCase } from "./workbench.ts";

const base = demoBook("2026-11");
const run = (b: Book) => checkBook(b, evaluate(b).runs);
const codes = (b: Book, id?: string) => run(b).filter((i) => !id || i.caseId === id).map((i) => i.code);
const pdp = base.cases.find((c) => c.category === "PDP" && c.history.length > 6) as WellCase;
const with1 = (patch: Partial<WellCase>): Book => ({ ...base, cases: base.cases.map((c) => (c.id === pdp.id ? { ...c, ...patch } : c)) });

test("the demo book has nothing that must be fixed", () => {
  assert.deepEqual(run(base).filter((i) => i.severity === "error"), []);
});

test("interests that cannot be right are errors", () => {
  assert.ok(codes(with1({ nri: pdp.wi + 0.1 }), pdp.id).includes("nri_over_wi"));
  assert.ok(codes(with1({ wi: 1.5 }), pdp.id).includes("wi_range"));
});

test("duplicate and negative months are found and the offered fixes clean them", () => {
  const h0 = pdp.history[0];
  assert.ok(h0);
  const bad = with1({ history: [...pdp.history, { ...h0 }, { ...h0, month: "2020-01", oil: -5 }] });
  const issues = run(bad).filter((i) => i.caseId === pdp.id);
  const dup = issues.find((i) => i.code === "dup_months");
  const neg = issues.find((i) => i.code === "negative");
  assert.ok(dup?.fix && neg?.fix);
  const fixed = neg.fix.apply(dup.fix.apply(bad.cases.find((c) => c.id === pdp.id) as WellCase));
  const after = codes({ ...bad, cases: bad.cases.map((c) => (c.id === pdp.id ? fixed : c)) }, pdp.id);
  assert.ok(!after.includes("dup_months") && !after.includes("negative"));
});

test("categories that disagree with the data are flagged with a fix", () => {
  const shut = with1({ history: pdp.history.filter((h) => h.month < "2025-01") });
  const i = run(shut).find((x) => x.caseId === pdp.id && x.code === "pdp_shut_in");
  assert.ok(i?.fix);
  assert.equal(i.fix.apply(pdp).category, "PDNP");
  assert.ok(codes(with1({ category: "PUD", capex: [] }), pdp.id).includes("undeveloped_with_history"));
  const pud = base.cases.find((c) => c.category === "PUD" && !c.history.length) as WellCase;
  const noCap = { ...base, cases: base.cases.map((c) => (c.id === pud.id ? { ...c, capex: [] } : c)) };
  assert.ok(codes(noCap, pud.id).includes("undeveloped_no_capex"));
});

test("forecasts that never stop or jump away from production are flagged", () => {
  assert.ok(codes(with1({ oilOverride: { b: 1.4, dmin: 0 } }), pdp.id).includes("no_terminal_oil"));
  const q = pdp.history.slice(-3).reduce((a, h) => a + h.oil, 0) / 3;
  const jump = with1({ oilOverride: { qi: (q / 30.4) * 5, di: 0.01, b: 0, dmin: 0.01 }, forecast: { ...(pdp.forecast ?? {}), oil: "manual" } });
  assert.ok(codes(jump, pdp.id).includes("forecast_jump"));
});

test("book-level: production after the effective date is an error", () => {
  const late = { ...base, settings: { ...base.settings, asOf: "2024-01" } };
  assert.ok(codes(late).includes("history_after_asof"));
});
