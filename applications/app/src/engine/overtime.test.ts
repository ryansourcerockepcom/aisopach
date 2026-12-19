// Release 2: economics over time. Dated costs, market terms, fixed prices, per-product interests,
// IRR and volume hurdles, net profits interests, escalation start and minimum life.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, type CaseEcon, type CaseEconInput, costsAt, fixedPriceAt, type Market, marketAt, runCase } from "./engine.ts";

const near = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} not within ${tol} of ${b}`);
const rowAt = (e: CaseEcon, month: string) => e.rows.find((r) => r.month === month) as CaseEcon["rows"][number];
const deck = Array.from({ length: 600 }, (_, i) => ({ month: addMonths("2026-09", i), wti: 70, hh: 3.5 }));
const market: Market = {
  oil_diff: -2, gas_diff: -0.5, btu_factor: 1.05, ngl_pct_wti: 0.3, ngl_yield_bbl_per_mmcf: 50, gathering_per_mcf: 0.3,
  transport_per_bbl: 1, sev_tax_oil_pct: 0.046, sev_tax_gas_pct: 0.075, ad_val_pct: 0.02, water_disposal_per_bbl: 1.25,
};
const base = (over: Partial<CaseEconInput> = {}): CaseEconInput => ({
  id: "c", name: "c", category: "PDP", product: "oil", interestType: "nonop_wi", wi: 0.5, nri: 0.4,
  forecast: { oil: { qi: 150, di: 0.4, b: 0.8, dmin: 0.06 }, gas: { qi: 450, di: 0.4, b: 0.8, dmin: 0.06 }, tStart: 0, firstProdMonth: "2026-09", mode: "manual", notes: [] },
  market, deck, asOf: "2026-09-01", loeFixed: 3000, loeVarBoe: 2, overheadPerMonth: 500, capex: [], aroUsd: 50_000, econLimitUsd: 0,
  months: 120, ...over,
});

test("costsAt: later steps overlay earlier ones, fields left out carry on", () => {
  const b = { loeFixed: 1, loeVarBoe: 2, loeOilBbl: 0, loeGasMcf: 0, overheadPerMonth: 3, waterPerBbl: 4 };
  const steps = [{ from: "2027-01", loeFixed: 10 }, { from: "2028-01", overheadPerMonth: 30 }];
  assert.equal(costsAt(b, steps, "2026-12", "2026-10").loeFixed, 1);
  const c = costsAt(b, steps, "2028-06", "2026-10");
  assert.deepEqual([c.loeFixed, c.loeVarBoe, c.overheadPerMonth], [10, 2, 30]);
  assert.equal(c.since.loeFixed, "2027-01");
  assert.equal(c.since.loeVarBoe, "2026-10");
});

test("a dated cost replaces the base from its month, in money of that month", () => {
  const plain = runCase(base({ costEscPct: 0.05 }));
  const stepped = runCase(base({ costEscPct: 0.05, costSteps: [{ from: "2027-09", loeFixed: 9000 }] }));
  // Before the step nothing changes.
  near(rowAt(stepped, "2027-08").loe, rowAt(plain, "2027-08").loe, 1e-9);
  // In its month the fixed part is 9,000 unescalated (the per-BOE part keeps escalating from the start).
  const r = rowAt(stepped, "2027-09");
  // Escalation runs from the first forecast month, 2026-10: eleven months to 2027-09.
  const e = 1.05 ** (11 / 12);
  const boe = r.oil + r.gas / 6 + r.ngl;
  near(r.loe, (9000 + 2 * boe * e) * 0.5, 1e-6);
  // A year later the 9,000 has escalated one year.
  const r2 = rowAt(stepped, "2028-09");
  const boe2 = r2.oil + r2.gas / 6 + r2.ngl;
  near(r2.loe, (9000 * 1.05 + 2 * boe2 * 1.05 ** (23 / 12)) * 0.5, 1e-6);
});

test("per-unit costs: oil per bbl and gas per mcf on top of fixed and per BOE", () => {
  const a = rowAt(runCase(base()), "2027-01");
  const b = rowAt(runCase(base({ loeOilBbl: 2, loeGasMcf: 0.25 })), "2027-01");
  near(b.loe - a.loe, (2 * b.oil + 0.25 * b.gas) * 0.5, 1e-6);
});

test("market terms change by date", () => {
  const steps = [{ from: "2027-03", market: { oil_diff: -6 } }];
  assert.equal(marketAt(market, steps, "2027-02").oil_diff, -2);
  assert.equal(marketAt(market, steps, "2027-03").oil_diff, -6);
  const e = runCase(base({ marketSteps: steps }));
  near(rowAt(e, "2027-02").oilPrice, 70 - 2 - 1, 1e-9);
  near(rowAt(e, "2027-03").oilPrice, 70 - 6 - 1, 1e-9);
});

test("a fixed price holds between its months, then the deck returns", () => {
  const steps = [{ from: "2026-10", to: "2027-03", oil: 80 }];
  assert.equal(fixedPriceAt(steps, "2027-03").oil, 80);
  assert.equal(fixedPriceAt(steps, "2027-04").oil, null);
  const e = runCase(base({ priceSteps: steps }));
  assert.equal(rowAt(e, "2027-01").oilPrice, 80);
  near(rowAt(e, "2027-04").oilPrice, 67, 1e-9);
  // Gas keeps the deck throughout.
  near(rowAt(e, "2027-01").gasPrice, rowAt(runCase(base()), "2027-01").gasPrice, 1e-9);
});

test("oil, gas and NGL can carry different revenue interests", () => {
  const e = runCase(base({ ownership: { steps: [{ trigger: "start", wi: 0.5, nri: 0.4, nriGas: 0.3 }] } }));
  const r = rowAt(e, "2027-01");
  near(r.netOil, r.oil * 0.4, 1e-9);
  near(r.netGas, r.gas * 0.3, 1e-9);
  near(r.grossRev, r.oil * r.oilPrice * 0.4 + r.gas * r.gasPrice * 0.3 + r.ngl * r.nglPrice * 0.4, 1e-6);
});

test("an IRR hurdle reverts later than simple payout, and the interest changes after it", () => {
  const steps = (t: "payout" | "irr") => ({
    steps: [{ trigger: "start" as const, wi: 1, nri: 0.8 }, { trigger: t, irrHurdle: 0.5, wi: 0.6, nri: 0.48 }],
  });
  const capex = [{ month: "2026-10", usd: 1_500_000 }];
  const simple = runCase(base({ capex, ownership: steps("payout") }));
  const hurdle = runCase(base({ capex, ownership: steps("irr") }));
  assert.ok(simple.reversionMonth && hurdle.reversionMonth);
  assert.ok(hurdle.reversionMonth > simple.reversionMonth, `${hurdle.reversionMonth} vs ${simple.reversionMonth}`);
  assert.equal(rowAt(hurdle, hurdle.reversionMonth).wi, 0.6);
});

test("a volume hurdle reverts once that much has been produced", () => {
  const e = runCase(base({ ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "volume", cumBoe: 20_000, wi: 0.5, nri: 0.4 }] } }));
  assert.ok(e.reversionMonth);
  let boe = 0;
  for (const r of e.rows) {
    if (r.month >= e.reversionMonth) break;
    boe += r.oil + r.gas / 6 + r.ngl;
  }
  assert.ok(boe >= 20_000);
});

test("a net profits interest is paid only after losses and capital are made good", () => {
  const capex = [{ month: "2026-10", usd: 400_000 }];
  const e = runCase(base({ capex, npi: { pct: 0.25 } }));
  const plain = runCase(base({ capex }));
  const paid = e.rows.reduce((a, r) => a + (r.npi ?? 0), 0);
  assert.ok(paid > 0);
  // Nothing is paid in the capital month.
  assert.equal(rowAt(e, "2026-10").npi ?? 0, 0);
  // Over the life the holder gets a quarter of the profit after capital.
  const opPlusCap = plain.rows.reduce((a, r) => a + r.grossRev - r.taxes - r.loe - r.waterCost - r.overhead - r.capex, 0);
  near(paid, 0.25 * opPlusCap, 1);
  near(e.netCf, plain.netCf - paid, 1e-3);
});

test("capital can escalate at its own rate from its own start", () => {
  const capex = [{ month: "2027-09", usd: 100_000 }];
  const e = runCase(base({ capex, costEscPct: 0.02, capexEscPct: 0.1, escStart: "2026-09" }));
  near(rowAt(e, "2027-09").capex, 100_000 * 1.1 ** (12 / 12) * 0.5, 1e-6);
});

test("minimum life: the limit is not tested before it", () => {
  const weak = { forecast: { ...base().forecast, oil: { qi: 15, di: 1.5, b: 0.3, dmin: 0.06 }, gas: { qi: 30, di: 1.5, b: 0.3, dmin: 0.06 } }, loeFixed: 6000, months: 120 };
  const short = runCase(base(weak));
  const held = runCase(base({ ...weak, econLimit: { minLifeMonths: 30 } }));
  assert.ok(held.rows.length > short.rows.length);
  assert.ok(held.rows.length >= 30);
});
