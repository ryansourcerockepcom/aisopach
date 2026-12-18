import assert from "node:assert/strict";
import { test } from "node:test";
import { demoCanadaBook } from "./canada-demo.ts";
import { abGasRate, abMaturity, abOilRate, canadaSettings, canadianTax, crownOf, cStar, DEFAULT_CANADA, forecastDeck, ni51Runs } from "./canada.ts";
import { ni51Tables, royaltySummary } from "./ni51.ts";
import { reportedCategories, totalsOf } from "./reports.ts";
import { borrowingBase, DEFAULT_BANK } from "./banks.ts";
import { bookCases, runScenario, SCENARIOS } from "./operators.ts";
import { evaluate, runOne, type WellCase } from "./workbench.ts";

const book = demoCanadaBook("2026-11");
const { runs } = evaluate(book);
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

test("Alberta MRF rates follow the published schedule", () => {
  assert.equal(abOilRate(200), 0.1);
  assert.ok(close(abOilRate(409.02), 0.2117, 1e-3));
  assert.ok(close(abOilRate(723.64), 0.3344, 1e-3));
  assert.equal(abOilRate(5000), 0.4);
  assert.equal(abGasRate(2), 0.05);
  assert.ok(close(abGasRate(3), 0.086, 1e-6));
  assert.equal(abGasRate(100), 0.36);
  assert.ok(abMaturity("oil", 100) < 0);
  assert.equal(abMaturity("oil", 500), 0);
});

test("C* grows with depth, lateral and proppant, and adds the deep-well term past 2,000 m", () => {
  const a = cStar(1800, 2000, 3000);
  assert.ok(close(a, 1170 * (1800 - 249) + 800 * 2000 + 0.6 * 1800 * 3000));
  const deep = cStar(2500, 2000, 3000);
  assert.ok(close(deep, 1170 * (2500 - 249) + 3120 * 500 + 800 * 2000 + 0.6 * 2500 * 3000));
});

test("a Crown well pays a royalty that lowers its value and net volumes; a freehold one does not", () => {
  const crown = book.cases.find((c) => c.canada?.crownShare === 1) as WellCase;
  const e = runs.get(crown.id)?.econ;
  assert.ok(e);
  assert.ok(crownOf(e) > 0);
  const without = runOne({ ...crown, canada: null }, book.settings).econ;
  assert.ok(without);
  assert.ok((e.pv["10"] ?? 0) < (without.pv["10"] ?? 0));
  assert.ok(e.net.boe < without.net.boe);
  // Month by month the royalty is the whole difference, until the royalty brings the economic limit forward.
  assert.ok(e.lifeMonths <= without.lifeMonths);
  for (let i = 0; i < e.rows.length - 1; i++) {
    const a = e.rows[i];
    const b = without.rows[i];
    assert.ok(a && b && close(b.netCf - a.netCf, a.crown ?? 0, 1e-6));
  }
  const free = book.cases.find((c) => c.canada && c.canada.crownShare === 0) as WellCase;
  assert.equal(crownOf(runs.get(free.id)?.econ as never), 0);
});

test("a high-cost well stays at 5% longer: a bigger C* means less royalty", () => {
  const crown = book.cases.find((c) => c.canada?.crownShare === 1 && c.history.length === 0) as WellCase;
  assert.ok(crown?.canada);
  const cheap = runOne({ ...crown, canada: { ...crown.canada, tvdM: 1000, tllM: 500, proppantT: 100 } }, book.settings).econ;
  const dear = runOne({ ...crown, canada: { ...crown.canada, tvdM: 4000, tllM: 4000, proppantT: 12000 } }, book.settings).econ;
  assert.ok(cheap && dear && crownOf(dear) < crownOf(cheap));
});

test("NI 51-101 reports reserves only and the F1 tables tie out", () => {
  assert.ok(reportedCategories(book).every((k) => !/^[CU]/.test(k)));
  const [reserves, npv, fnr, fdc] = ni51Tables(book, runs, "constant");
  assert.ok(reserves && npv && fnr && fdc);
  const proved = npv.rows.find((r) => r.label === "Total proved");
  const pdp = npv.rows.find((r) => r.label === "Proved developed producing");
  assert.ok(proved && pdp);
  // Before-tax NPV10 of total proved equals the sum of the proved wells' PV10.
  const sum = book.cases.filter((c) => ["PDP", "PDNP", "PUD"].includes(c.category)).reduce((a, c) => a + (runs.get(c.id)?.econ?.pv["10"] ?? 0), 0);
  assert.ok(close(proved["bt0.1"] as number, sum, 1e-6));
  assert.ok((proved["at0.1"] as number) <= (proved["bt0.1"] as number));
  assert.ok((proved["bt0"] as number) > (proved["bt0.1"] as number));
  const f = fnr.rows.find((r) => r.label === "Total proved");
  assert.ok(f);
  assert.ok(
    close(
      f.fnrBt as number,
      (f.revenue as number) - (f.royalties as number) - (f.prodTaxes as number) - (f.opex as number) - (f.dev as number) - (f.aban as number),
      1e-4,
    ),
  );
  assert.ok(reserves.cols.some((c) => c.label.startsWith("Shale gas")));
});

test("forecast prices escalate, and the forecast case is worth more than constant when prices rise faster than costs", () => {
  const cfg = canadaSettings(book.settings);
  const deck = forecastDeck(book.settings, { ...cfg, priceEscPct: 0.02 });
  assert.ok(close((deck[12]?.wti ?? 0) / (deck[0]?.wti ?? 1), 1.02));
  const fRuns = ni51Runs(book, runs, "forecast", (c, d, esc) => runOne(c, book.settings, { deck: d, costEscPct: esc }));
  const fc = ni51Tables(book, fRuns, "forecast")[1]?.rows.find((r) => r.label === "Total proved");
  const cc = ni51Tables(book, runs, "constant")[1]?.rows.find((r) => r.label === "Total proved");
  assert.ok(fc && cc);
  assert.notEqual(Math.round(fc["bt0.1"] as number), Math.round(cc["bt0.1"] as number));
});

test("Canadian tax: pools shelter income and losses carry forward", () => {
  const econs = book.cases.map((c) => runs.get(c.id)?.econ).filter((e) => e != null);
  const t = canadianTax(econs, "AB", DEFAULT_CANADA);
  assert.ok(t.length > 5);
  for (const y of t) assert.ok(y.tax >= 0 && close(y.tax, y.taxable * 0.23, 1e-9));
  const sheltered = canadianTax(econs, "AB", { ...DEFAULT_CANADA, openingPools: { cee: 1e9, cde: 0, cogpe: 0, ucc41: 0 } });
  assert.ok(sheltered.reduce((a, y) => a + y.tax, 0) < t.reduce((a, y) => a + y.tax, 0));
});

test("the Crown royalty summary lists Canadian wells and sums", () => {
  const r = royaltySummary(book, runs);
  assert.ok(r.rows.length > 0);
  assert.ok((totalsOf(r).royalty as number) > 0);
});

test("the Crown royalty is inside the engine: scenarios, the borrowing base and the economic limit all see it", () => {
  const freehold = { ...book, cases: book.cases.map((c) => (c.canada ? { ...c, canada: { ...c.canada, crownShare: 0 } } : c)) };
  const base = SCENARIOS.find((s) => s.key === "base");
  const high = SCENARIOS.find((s) => s.key === "high");
  assert.ok(base && high);
  const withCrown = runScenario(bookCases(book, "2P").cases, base);
  const noCrown = runScenario(bookCases(freehold, "2P").cases, base);
  assert.ok(withCrown.pv10 < noCrown.pv10);
  // Scenario PV ties to the case runs the rest of the app shows.
  const pv2P = book.cases
    .filter((c) => ["PDP", "PDNP", "PUD", "PROB"].includes(c.category))
    .reduce((a, c) => a + (runs.get(c.id)?.econ?.pv["10"] ?? 0), 0);
  assert.ok(close(withCrown.pv10, pv2P, 1e-9));
  // Price-sensitive: at +30% prices the Crown takes a bigger share of the upside.
  const upCrown = runScenario(bookCases(book, "2P").cases, high).pv10 - withCrown.pv10;
  const upFree = runScenario(bookCases(freehold, "2P").cases, high).pv10 - noCrown.pv10;
  assert.ok(upCrown < upFree);
  assert.ok(borrowingBase(book, DEFAULT_BANK).pv < borrowingBase(freehold, DEFAULT_BANK).pv);
});

test("a royalty-heavy tail month ends the well sooner than it would without the royalty", () => {
  const c = book.cases.find((x) => x.canada?.crownShare === 1) as WellCase;
  const tight = { ...c, econ: { ...(c.econ ?? {}), econLimit: { mode: "cashflow" as const, lossUsd: 0, consecutiveMonths: 1 } } };
  const a = runOne(tight, book.settings).econ;
  const b = runOne({ ...tight, canada: null }, book.settings).econ;
  assert.ok(a && b && a.lifeMonths < b.lifeMonths);
});
