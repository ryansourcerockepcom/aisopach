// PHDWin conventions, checked against PHDWin 3.1's own output for its "Test Oil Well 1" practice case
// (December 2026 tour): 1,000 bbl a month, 22.196538% effective (tangent) decline, b 0.8, 100% WI, 75% NRI,
// $65 flat, $4,000 a month, report and discount date 2026-12-01, Max Cum Cash Flow limit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, type CaseEconInput, daysToMonthStart, discountFactors, integrate, type Market, PHDWIN_CONVENTIONS, runCase } from "./engine.ts";

const near = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} not within ${tol} of ${b}`);
const flat: Market = {
  oil_diff: 0, gas_diff: 0, btu_factor: 1, ngl_pct_wti: 0, ngl_yield_bbl_per_mmcf: 0, gathering_per_mcf: 0,
  transport_per_bbl: 0, sev_tax_oil_pct: 0, sev_tax_gas_pct: 0, ad_val_pct: 0, water_disposal_per_bbl: 0,
};
const deck = Array.from({ length: 700 }, (_, i) => ({ month: addMonths("2026-12", i), wti: 65, hh: 0 }));
const di = -Math.log(1 - 0.22196538);
const phd = (over: Partial<CaseEconInput> = {}): CaseEconInput => ({
  id: "t", name: "Test Oil Well 1", category: "PUD", product: "oil", interestType: "op_wi", wi: 1, nri: 0.75,
  forecast: {
    oil: { qi: 1000 / 30.4375, di, b: 0.8, dmin: 0 },
    gas: { qi: 0, di: 0.1, b: 0, dmin: 0 },
    tStart: 0, firstProdMonth: "2026-12", mode: "manual", notes: [],
  },
  startMonth: "2026-12",
  market: flat, deck, asOf: "2026-11-30", loeFixed: 4000, loeVarBoe: 0, overheadPerMonth: 0, capex: [], aroUsd: 0,
  econLimitUsd: 0, econLimit: { cut: "max", consecutiveMonths: 1 },
  conventions: { ...PHDWIN_CONVENTIONS, discountDate: "2026-12-01" },
  ...over,
});

test("integrate is exact enough for a decline curve over a month", () => {
  near(integrate((x) => x * x, 0, 3), 9, 1e-12);
  near(integrate((x) => Math.exp(-x), 0, 1), 1 - Math.exp(-1), 1e-14);
});

test("PHDWin monthly volumes: the exact integral over the calendar days", () => {
  const e = runCase(phd());
  // PHDWin's monthly report for Test Oil Well 1, December 2026 to March 2027 (bbl).
  const want = [1007.769472224, 986.879735961, 874.058649393, 949.206803259];
  want.forEach((w, i) => near(e.rows[i]!.oil, w, 1e-6, `month ${i}: ${e.rows[i]!.oil} vs ${w}`));
});

test("PHDWin Test Oil Well 1: volumes, cash flow, PV10 and economic limit match", () => {
  const e = runCase(phd());
  near(e.gross.oil / 1000, 94.404787068634, 1e-6);
  near(e.netCf / 1000, 3058.23336959591, 1e-5);
  near(e.pv["10"]! / 1000, 1828.94387615943, 1e-5);
  assert.equal(e.lastMonth, "2059-01");
  near(e.revenue / 1000, 4602.23, 0.01);
});

test("PHDWin Practice Prospect 1: capital at the economic start is not discounted", () => {
  const e = runCase(phd({ capex: [{ month: "2026-12", usd: 400_000 }] }));
  near(e.netCf / 1000, 2658.23336959591, 1e-5);
  near(e.pv["10"]! / 1000, 1428.94387615943, 1e-5);
});

test("discount factors: continuous to the end of each month, capital at its start", () => {
  const f = discountFactors(["2026-12", "2027-01"], 0.1, { discount: "continuous", discountDate: "2026-12-01" });
  near(f.cash[0]!, Math.exp((-0.1 * 31) / 365.25), 1e-15);
  near(f.cash[1]!, Math.exp((-0.1 * 62) / 365.25), 1e-15);
  assert.equal(f.capital[0], 1);
  assert.equal(daysToMonthStart("2026-12-01", "2027-03"), 90);
  // End of month, annual compounding.
  const g = discountFactors(["2026-12"], 0.1, { discount: "endMonth", discountDate: "2026-12-01" });
  near(g.cash[0]!, 1.1 ** (-31 / 365.25), 1e-15);
});

test("default conventions are unchanged (mid-month, rate times days)", () => {
  const plain = runCase(phd({ conventions: null }));
  near(plain.rows[0]!.oil, (1000 / 30.4375) * 31 * (1 + 0.8 * di * (0.5 / 12)) ** (-1 / 0.8), 1e-9);
});

test("case and volume multipliers", () => {
  const one = runCase(phd());
  const two = runCase(phd({ multipliers: { case: 2 } }));
  near(two.gross.oil, one.gross.oil * 2, 1e-6);
  near(two.netCf, one.netCf * 2, 1e-4);
  near(two.loe, one.loe * 2, 1e-6);
  const half = runCase(phd({ multipliers: { oil: 0.5 }, months: 12, econLimit: { mode: "none" } }));
  const full = runCase(phd({ months: 12, econLimit: { mode: "none" } }));
  near(half.gross.oil, full.gross.oil / 2, 1e-6);
});

test("an investment's own intangible share drives the income tax IDC", () => {
  const tax = { enabled: true, federalRate: 0.21, stateRate: 0, idcPct: 0.7, idcExpensePct: 1, tangibleMethod: "macrs7" as const, depletionMethod: "cost" as const, percentageDepletionRate: 0.15, percentageDepletionNetIncomeCap: 1, leaseholdCostUsd: 0, lossCarryforward: true, severanceDeductible: true };
  const a = runCase(phd({ tax, capex: [{ month: "2026-12", usd: 400_000 }], months: 36, econLimit: { mode: "none" } }));
  const b = runCase(phd({ tax, capex: [{ month: "2026-12", usd: 400_000, intangiblePct: 0.7 }], months: 36, econLimit: { mode: "none" } }));
  near(a.incomeTax, b.incomeTax, 1e-6);
  const c = runCase(phd({ tax, capex: [{ month: "2026-12", usd: 400_000, intangiblePct: 0 }], months: 36, econLimit: { mode: "none" } }));
  assert.ok(c.incomeTax > a.incomeTax);
});
