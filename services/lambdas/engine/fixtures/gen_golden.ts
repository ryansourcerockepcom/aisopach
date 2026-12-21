// Writes engine/fixtures/golden.json: inputs and the figures the TypeScript reference
// (applications/app/src/engine) gives for them, which src/engine/golden.rs must reproduce to
// the cent and the E3 volume (brief: "the same figures"). Regenerate only when the reference changes:
//   node --experimental-strip-types --no-warnings engine/fixtures/gen_golden.ts   (from services/lambdas)
import { writeFileSync } from "node:fs";
const R = "../../../../applications/app/src/engine";
const E = await import(new URL(`${R}/engine.ts`, import.meta.url).href);
const A = await import(new URL(`${R}/analysis.ts`, import.meta.url).href);
const P = await import(new URL(`${R}/parse.ts`, import.meta.url).href);
const { STATE_SEVERANCE } = await import(new URL(`${R}/severance.ts`, import.meta.url).href);
const { BUILTIN_METRICS, SCENARIO_SEEDS, SENSITIVITY_SEEDS } = await import(new URL(`${R}/seeds.ts`, import.meta.url).href);

const deckFrom = (start: string, n: number, wti = 70, hh = 3.5) =>
  Array.from({ length: n }, (_, i) => ({ month: E.addMonths(start, i), wti, hh }));
const sloped = (start: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ month: E.addMonths(start, i), wti: 60 + (i % 37) * 0.75, hh: 2.75 + (i % 23) * 0.05 }));
const market = {
  oil_diff: -2, gas_diff: -0.5, btu_factor: 1.05, ngl_pct_wti: 0.3, ngl_yield_bbl_per_mmcf: 50,
  gathering_per_mcf: 0.3, transport_per_bbl: 1, sev_tax_oil_pct: 0.046, sev_tax_gas_pct: 0.075,
  ad_val_pct: 0.02, water_disposal_per_bbl: 1.25,
};
const fc = (qi: number, di = 0.4, b = 0.8) => ({
  oil: { qi, di, b, dmin: 0.06 }, gas: { qi: qi * 3, di, b, dmin: 0.06 }, tStart: 0,
  firstProdMonth: "2026-09", mode: "manual", notes: [],
});
const deck = sloped("2026-09", 600);
const base = (over: object = {}) => ({
  id: "c", name: "c", category: "PDP", product: "oil", interestType: "nonop_wi", wi: 0.5, nri: 0.4,
  forecast: fc(100), market, deck, asOf: "2026-09-01", loeFixed: 3000, loeVarBoe: 2,
  overheadPerMonth: 500, capex: [], aroUsd: 50_000, econLimitUsd: 0, ...over,
});
const job = {
  id: "p", name: "lift", kind: "artificial_lift", firstProdMonth: "2027-09", risk: 0.8,
  oil: { qi: 25, di: 0.7, b: 0.6, dmin: 0.08 }, gas: { qi: 30, di: 0.7, b: 0.6, dmin: 0.08 },
  capex: [{ month: "2027-08", usd: 250_000 }], loeDeltaMonth: 300, aroDeltaUsd: 5000, arrestPct: 0.5,
};
const shut = (t: number) => t >= 11 && t < 14;
const history = Array.from({ length: 30 }, (_, t) => ({
  month: E.addMonths("2024-03", t),
  oil: shut(t) ? 0 : E.rateAt({ qi: 500, di: 0.9, b: 0.9, dmin: 0.06 }, t + 0.5) * 30,
  gas: shut(t) ? 0 : E.rateAt({ qi: 1200, di: 0.7, b: 1.1, dmin: 0.06 }, t + 0.5) * 30,
  water: shut(t) ? 0 : 200 + t * 11,
  ngl: t % 2 ? 0 : 40,
  days: shut(t) ? 0 : 30,
}));
const fitted = E.buildForecast({ history, asOf: "2026-08-31", mode: "auto", firstProdDate: "2024-03-01" });

const cases: Record<string, object> = {
  plain: base(),
  horizon_short: base({ months: 24 }),
  no_ngl: base({ market: { ...market, ngl_pct_wti: 0, ngl_yield_bbl_per_mmcf: 0 } }),
  ratios: base({ forecast: { ...fc(100), ratios: { gor: [{ value: 1500, endValue: 3000, months: 48 }, { value: 3000 }], wor: [{ value: 2, endValue: 6, months: 60 }, { value: 6 }] } } }),
  water_cut: base({ forecast: { ...fc(100), ratios: { waterCut: [{ value: 0.8 }] } }, months: 60 }),
  ngl_yield_trend: base({ forecast: { ...fc(80), ratios: { nglYield: [{ value: 90, endValue: 40, months: 36 }, { value: 40 }] } } }),
  step_month: base({ ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "month", month: "2027-01", wi: 0.5, nri: 0.4 }] }, months: 120 }),
  back_in: base({ ownership: { royalty: 0.2, steps: [{ trigger: "start", wi: 1 }, { trigger: "payout", wi: 0.5, label: "back-in" }] }, capex: [{ month: "2026-10", usd: 3_000_000 }], forecast: fc(300, 0.3, 0.6), loeFixed: 2000, months: 240 }),
  back_in_multiple: base({ ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "payout", wi: 0.5, nri: 0.4, payoutMultiple: 2 }] }, capex: [{ month: "2026-10", usd: 500_000 }], forecast: fc(300, 0.3, 0.6), months: 240 }),
  back_in_usd: base({ ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "payout", wi: 0.5, nri: 0.4, payoutUsd: 100_000 }] }, capex: [{ month: "2026-10", usd: 500_000 }], forecast: fc(300, 0.3, 0.6), months: 240 }),
  escalated: base({ forecast: fc(100, 0.05, 0.5), months: 60, costEscPct: 0.03 }),
  salvage: base({ forecast: fc(20, 1.5, 0.3), loeFixed: 4000, salvageUsd: 30_000, aroUsd: 50_000 }),
  rate_floor: base({ forecast: fc(50, 0.5, 0.5), loeFixed: 500, econLimit: { mode: "rate", minRateBoePerDay: 10 } }),
  limit_both: base({ forecast: fc(50, 0.5, 0.5), loeFixed: 2500, econLimit: { mode: "both", minRateBoePerDay: 4, lossUsd: 100, consecutiveMonths: 2 } }),
  limit_none_capped: base({ forecast: fc(50, 0.5, 0.5), loeFixed: 500, econLimit: { mode: "none", maxLifeMonths: 36 } }),
  case_sev: base({ sevTaxOilPct: 0.1, sevTaxGasPct: 0, months: 24 }),
  case_sev_ngl: base({ sevTaxOilPct: 0.1, sevTaxNglPct: 0.01, months: 24 }),
  state_sev: base({ severance: { source: "state", state: "LA", incentive: "horizontal", incentiveUntil: "2027-02" }, severanceTable: "STATE", months: 36 }),
  tax_on: base({ forecast: fc(200, 0.3, 0.7), capex: [{ month: "2026-10", usd: 1_000_000 }], tax: { ...E.DEFAULT_INCOME_TAX, leaseholdCostUsd: 200_000 }, months: 240 }),
  tax_off: base({ tax: { ...E.DEFAULT_INCOME_TAX, enabled: false }, months: 24 }),
  tax_uop_cost: base({ forecast: fc(200, 0.3, 0.7), capex: [{ month: "2026-12", usd: 800_000 }], tax: { ...E.DEFAULT_INCOME_TAX, tangibleMethod: "uop", depletionMethod: "cost", leaseholdCostUsd: 100_000, idcExpensePct: 0.5, stateRate: 0.05, lossCarryforward: false, severanceDeductible: false }, months: 180 }),
  pud_start: base({ category: "PUD", startMonth: "2027-09", capex: [{ month: "2027-03", usd: 1_000_000 }], forecast: fc(100, 0.3, 0.8) }),
  pud_delay: base({ category: "PUD", startMonth: "2027-01", capex: [{ month: "2026-12", usd: 100 }], months: 24, adjust: { delayMonths: 6 } }),
  history_clock: base({ forecast: { oil: { qi: 50, di: 0.35, b: 0.9, dmin: 0.06 }, gas: { qi: 100, di: 0.35, b: 0.9, dmin: 0.06 }, tStart: 24, firstProdMonth: "2024-09", mode: "auto", notes: [], hasHistory: true }, wi: 1, nri: 0.78, months: 240, loeFixed: 6000, loeVarBoe: 3, overheadPerMonth: 0, aroUsd: 60_000 }),
  project_add: base({ forecast: fc(100, 0.5, 0.5), months: 180, adds: [job] }),
  arrest_full: base({ forecast: fc(100, 0.5, 0.5), months: 120, adds: [{ ...job, risk: 1, oil: { qi: 0, di: 1, b: 0, dmin: 0.06 }, gas: { qi: 0, di: 1, b: 0, dmin: 0.06 }, capex: [], loeDeltaMonth: 0, aroDeltaUsd: 0, arrestPct: 1 }] }),
  royalty_capex: base({ interestType: "royalty", wi: 0, nri: 0.02, capex: [{ month: "2026-11", usd: 1_000_000 }] }),
  orri_lease_end: base({ interestType: "orri", wi: 0, nri: 0.02, months: 60, ownership: { steps: [{ trigger: "start", wi: 0, nri: 0.02 }, { trigger: "lease_end", month: "2027-06", wi: 0, nri: 0 }] } }),
  orri_open: base({ interestType: "orri", wi: 0, nri: 0.02, months: 60 }),
  wi_lease_end: base({ months: 60, ownership: { steps: [{ trigger: "start", wi: 0.5, nri: 0.4 }, { trigger: "lease_end", month: "2028-03", wi: 0, nri: 0 }] } }),
  segments: base({ forecast: { ...fc(100), oil: { segments: [{ kind: "flat", qi: 300, months: 6 }, { kind: "ramp", qEnd: 500, months: 3 }, { kind: "linear", slope: -5, months: 12 }, { kind: "arps", di: 0.5, b: 0.5, dmin: 0.06 }], shift: 0 }, gas: { segments: [{ kind: "arps", qi: 900, di: 0.6, b: 1.2, dmin: 0.07, months: 24 }, { kind: "flat" }], shift: 0 } } }),
  segments_decline_knob: base({ forecast: { ...fc(100), oil: { segments: [{ kind: "flat", qi: 300, months: 6 }, { kind: "arps", di: 0.5, b: 0.5, dmin: 0.06 }], shift: 0 } }, adjust: { declineMult: 1.25, dminAdd: 0.01 } }),
  fitted_auto: base({ forecast: fitted, wi: 0.6, nri: 0.48, months: 360 }),
  // Release 4: more decline models in segments.
  sedm: base({ months: 360, forecast: { ...fc(100), oil: { segments: [{ kind: "sedm", qi: 400, tau: 8, n: 0.45, dmin: 0.07 }], shift: 0 } } }),
  duong: base({ months: 360, forecast: { ...fc(100), gas: { segments: [{ kind: "duong", qi: 2500, a: 1.3, m: 1.15, dmin: 0.06, t0: 3 }], shift: 0 } } }),
  table_then_arps: base({ months: 240, forecast: { ...fc(100), oil: { segments: [{ kind: "table", rates: [50, 180, 320, 300, 280] }, { kind: "sedm", tau: 10, n: 0.5, dmin: 0.06, months: 60, t0: 7 }, { kind: "arps", di: 0.2, b: 0.5, dmin: 0.06 }], shift: 0 } } }),
  // Calendar conventions: calendar-day volumes, continuous discounting, Max Cum Cash Flow limit, case multipliers.
  calendar_continuous: base({ forecast: fc(120, 0.4, 0.8), conventions: { volumes: "calendar", discount: "continuous", discountDate: "2026-10-01" }, econLimit: { cut: "max" }, capex: [{ month: "2026-10", usd: 300_000 }] }),
  end_month_disc: base({ forecast: fc(120, 0.4, 0.8), months: 120, conventions: { discount: "endMonth", discountDate: "2026-09-15" }, capex: [{ month: "2027-02", usd: 200_000 }] }),
  calendar_adds: base({ forecast: fc(100, 0.5, 0.5), months: 180, adds: [job], conventions: { volumes: "calendar" } }),
  case_multiplier: base({ forecast: fc(100, 0.4, 0.8), months: 120, multipliers: { case: 3, gas: 0.5, water: 2 }, capex: [{ month: "2026-12", usd: 100_000 }] }),
  idc_split_tax: base({ forecast: fc(200, 0.3, 0.7), months: 240, capex: [{ month: "2026-10", usd: 1_000_000, intangiblePct: 0.85 }, { month: "2026-10", usd: 200_000 }], tax: { ...E.DEFAULT_INCOME_TAX } }),
  // Tax models, streams, investment detail and payout options.
  state_tx: base({ severance: { source: "state", state: "TX" }, severanceTable: "STATE", months: 60 }),
  state_tx_incentive: base({ severance: { source: "state", state: "TX", incentive: "low_producing_oil", incentiveUntil: "2027-06" }, severanceTable: "STATE", months: 60 }),
  tax_model: base({ months: 120, forecast: fc(300, 0.4, 0.8), severance: { source: "model", modelId: "m", model: { name: "Ours", oil: 0.05, gas: 0.06, ngl: 0.03, oilPerBbl: 0.02, gasPerMcf: 0.01, local: 0.025, localAfterSev: true, creditPool: 25_000, scales: [
    { stream: "oil", by: "price", kind: "sliding", tiers: [{ upTo: 65, rate: 0.03 }, { upTo: null, rate: 0.06 }] },
    { stream: "gas", by: "rate", kind: "tranche", tiers: [{ upTo: 200, rate: 0.01 }, { upTo: 500, rate: 0.04 }, { upTo: null, rate: 0.08 }] },
  ] } } }),
  streams_gross: base({ months: 120, severance: { source: "state", state: "TX" }, severanceTable: "STATE", capex: [{ month: "2026-11", usd: 200_000 }], streams: { tax: "gross", adVal: "wi", opex: "nri", capex: "gross" } }),
  streams_by_product: base({ months: 60, ownership: { steps: [{ trigger: "start", wi: 0.5, nri: 0.4, nriGas: 0.35, nriNgl: 0.3 }] }, severance: { source: "model", model: { oil: 0.05, gas: 0.06, local: 0.02 } }, streams: { tax: "wi", capex: "nri" }, capex: [{ month: "2026-11", usd: 200_000 }] }),
  capex_own_wi_later: base({ forecast: fc(200, 0.3, 0.7), months: 240, capex: [{ month: "2026-10", usd: 1_000_000, wi: 0.75, inServiceMonths: 6, intangiblePct: 0.6 }, { month: "2026-10", usd: 300_000, inServiceMonths: 14 }, { month: "2026-10", usd: 90_000 }], tax: { ...E.DEFAULT_INCOME_TAX } }),
  payout_gross_interest: base({ forecast: fc(300, 0.3, 0.6), months: 240, capex: [{ month: "2026-10", usd: 1_500_000 }], ownership: { steps: [{ trigger: "start", wi: 0.9, nri: 0.7 }, { trigger: "payout", payoutMultiple: 1.5, payoutBasis: "gross", payoutInterest: 0.08, payoutDisc: 0.05, wi: 0.5, nri: 0.4 }] } }),
  payout_no_invest: base({ forecast: fc(300, 0.3, 0.6), months: 240, capex: [{ month: "2026-10", usd: 1_500_000 }], ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "payout", payoutInvest: false, wi: 0.5, nri: 0.4 }] } }),
  segment_own_end: base({ months: 120, forecast: { ...fc(100), gas: { segments: [{ kind: "arps", qi: 900, di: 0.6, b: 1.2, dmin: 0.07 }], shift: 0, endMonths: 30 } } }),
  max_never_produces: base({ category: "PUD", startMonth: "2080-01", econLimit: { cut: "max" } }),
  // Release 2: economics over time.
  cost_steps: base({ forecast: fc(150, 0.4, 0.8), months: 120, costEscPct: 0.03, loeOilBbl: 1.5, loeGasMcf: 0.1,
    costSteps: [{ from: "2027-06", loeFixed: 4500, overheadPerMonth: 800 }, { from: "2029-01", loeVarBoe: 3.5, waterPerBbl: 2 }],
  }),
  esc_start_capex: base({ forecast: fc(150, 0.4, 0.8), months: 120, costEscPct: 0.02, capexEscPct: 0.05, escStart: "2027-09",
    capex: [{ month: "2028-03", usd: 250_000 }] }),
  market_steps: base({ months: 96, marketSteps: [{ from: "2027-03", market: { oil_diff: -6, sev_tax_oil_pct: 0.02 } }, { from: "2028-01", market: { gathering_per_mcf: 0.6, shrink_pct: 0.1 } }] }),
  price_steps: base({ months: 60, priceSteps: [{ from: "2026-10", to: "2027-09", oil: 80, gas: 4.1 }, { from: "2028-01", ngl: 22 }] }),
  product_nri: base({ months: 120, ownership: { steps: [{ trigger: "start", wi: 0.5, nri: 0.4, nriGas: 0.35, nriNgl: 0.3 }] } }),
  npi_burden: base({ forecast: fc(250, 0.35, 0.8), months: 180, capex: [{ month: "2026-11", usd: 600_000 }], npi: { pct: 0.25 } }),
  npi_no_capex: base({ forecast: fc(250, 0.35, 0.8), months: 120, capex: [{ month: "2026-11", usd: 600_000 }], npi: { pct: 0.1, recoverCapex: false, from: "2027-03" } }),
  irr_hurdle: base({ forecast: fc(300, 0.3, 0.6), months: 240, capex: [{ month: "2026-10", usd: 1_500_000 }],
    ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "irr", irrHurdle: 0.15, wi: 0.6, nri: 0.48 }] } }),
  volume_hurdle: base({ forecast: fc(300, 0.3, 0.6), months: 240,
    ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "volume", cumBoe: 60_000, wi: 0.75, nri: 0.6, nriOil: 0.62 }] } }),
  min_life: base({ forecast: fc(20, 1.5, 0.3), loeFixed: 6000, econLimit: { minLifeMonths: 24 } }),
  limit_oil_gas_min: base({ forecast: fc(120, 0.6, 0.7), econLimit: { mode: "rate", minOilPerDay: 15, minGasPerDay: 40 } }),
  limit_both_boe_and_oil: base({ forecast: fc(120, 0.6, 0.7), econLimit: { mode: "both", minRateBoePerDay: 8, minOilPerDay: 12 } }),
  limit_excl_overhead: base({ forecast: fc(20, 1.5, 0.3), loeFixed: 2000, overheadPerMonth: 3000, econLimit: { excludeOverhead: true } }),
  limit_last_profit: base({
    forecast: fc(60, 0.5, 0.6), loeFixed: 3000, aroUsd: 40_000,
    costSteps: [{ from: "2028-01", loeFixed: 60000 }, { from: "2028-07", loeFixed: 3000 }],
    econLimit: { cut: "last" },
  }),
  limit_first_loss: base({
    forecast: fc(60, 0.5, 0.6), loeFixed: 3000, aroUsd: 40_000,
    costSteps: [{ from: "2028-01", loeFixed: 60000 }, { from: "2028-07", loeFixed: 3000 }],
  }),
  limit_stop_month: base({ forecast: fc(100, 0.4, 0.6), aroUsd: 50_000, econLimit: { stopMonth: "2030-06" } }),
  all_knobs: base({ capex: [{ month: "2027-01", usd: 400_000 }], forecast: { ...fc(120, 0.6, 0.7), water: { qi: 60, di: 0.2, b: 0.5, dmin: 0.05 } }, adjust: { oilPriceMult: 0.9, gasPriceMult: 1.1, oilPriceAdd: -1, gasPriceAdd: 0.25, loeMult: 1.05, capexMult: 1.1, volumeMult: 0.95, declineMult: 1.1, delayMonths: 2, costEscPct: 0.02, overheadMult: 1.5, aroMult: 1.2, waterMult: 1.3, nglYieldMult: 0.8, dminAdd: 0.01 } }),
};
const resolve = (c: any) => (c.severanceTable === "STATE" ? { ...c, severanceTable: STATE_SEVERANCE } : c);
const rowOf = (r: any) => ({
  month: r.month, t: r.t, oil: r.oil, gas: r.gas, ngl: r.ngl, water: r.water, netOil: r.netOil, netGas: r.netGas,
  netNgl: r.netNgl, wi: r.wi, nri: r.nri, wti: r.wti, hh: r.hh, oilPrice: r.oilPrice, gasPrice: r.gasPrice,
  nglPrice: r.nglPrice, grossRev: r.grossRev, taxes: r.taxes, sevBasis: r.sevBasis, loe: r.loe, waterCost: r.waterCost,
  overhead: r.overhead, capex: r.capex, aro: r.aro, salvage: r.salvage, netCf: r.netCf, cumCf: r.cumCf,
  incomeTax: r.incomeTax, atCf: r.atCf, cumAtCf: r.cumAtCf, payout: r.payout, npi: r.npi ?? 0,
});
const econOf = (e: any) => ({
  id: e.id, rowCount: e.rows.length,
  // Every row up to two years, then one a year: the totals below cover the rest.
  rows: e.rows.map((r: any, i: number) => (i < 24 || i % 12 === 0 || i === e.rows.length - 1 ? { i, ...rowOf(r) } : null)).filter(Boolean),
  lifeMonths: e.lifeMonths, lastMonth: e.lastMonth, firstMonth: e.firstMonth, gross: e.gross, net: e.net,
  eurOil: e.eurOil, eurGas: e.eurGas, revenue: e.revenue, taxes: e.taxes, loe: e.loe, waterCost: e.waterCost,
  capex: e.capex, aro: e.aro, salvage: e.salvage, netCf: e.netCf, incomeTax: e.incomeTax, atNetCf: e.atNetCf,
  pv: e.pv, atPv: e.atPv, payoutMonths: e.payoutMonths, discPayoutMonths: e.discPayoutMonths, irr: e.irr, atIrr: e.atIrr,
  ntmCf: e.ntmCf, declinePct: e.declinePct, annual: e.annual, economicLimitHit: e.economicLimitHit,
  limitReason: e.limitReason, projects: e.projects, reversionMonth: e.reversionMonth, warnings: e.warnings,
  declinePartial: e.declinePartial,
  taxDetail: e.taxDetail.map((t: any, i: number) => (i < 24 || i % 24 === 0 ? { i, ...t } : null)).filter(Boolean),
});
const stripDeck = (c: any) => {
  const { deck: _d, severanceTable: _s, ...rest } = c;
  return rest;
};
const out: any = { deck, stateSeverance: STATE_SEVERANCE, cases: {}, groups: {}, forecasts: {}, analysis: {}, parse: {} };
for (const [name, c] of Object.entries(cases))
  out.cases[name] = { input: stripDeck(c), state: (c as any).severanceTable === "STATE", econ: econOf(E.runCase(resolve(c))) };

// Groups, with the book the analysis tests below use.
const adeck = deckFrom("2025-06", 600);
const amarket = { ...market, ngl_pct_wti: 0, ngl_yield_bbl_per_mmcf: 0, water_disposal_per_bbl: undefined };
const input = (id: string, qi: number, over: object = {}) => ({
  id, name: id, category: "PDP", product: "oil", interestType: "nonop_wi", wi: 0.5, nri: 0.4,
  forecast: { oil: { qi, di: 0.5, b: 0.8, dmin: 0.06 }, gas: { qi: qi * 2, di: 0.5, b: 0.8, dmin: 0.06 }, tStart: 12, firstProdMonth: "2024-07", mode: "auto", notes: [], hasHistory: true },
  market: amarket, deck: adeck, asOf: "2025-07-01", months: 120, loeFixed: 2500, loeVarBoe: 1, overheadPerMonth: 0, capex: [], aroUsd: 60_000, econLimitUsd: 0, ...over,
});
const spec = { id: "g", name: "Battery", sharedFixedPerMonth: 3000, allocation: "boe", consecutiveMonths: 3, aroUsd: 100_000 };
const ginputs = [input("G-strong", 400), input("G-weak", 6, { loeFixed: 4000 }), input("G-third", 60, { wi: 0.25, nri: 0.2 })];
const ge = E.runGroup(ginputs, spec);
out.adeckStart = "2025-06";
out.groups.boe = { inputs: ginputs.map(stripDeck), spec, limitIndex: ge.limitIndex, limitMonth: ge.limitMonth, sharedCostTotal: ge.sharedCostTotal, members: ge.members.map(econOf) };
for (const allocation of ["equal", "nri"]) {
  const g = E.runGroup(ginputs, { ...spec, allocation });
  out.groups[allocation] = { inputs: ginputs.map(stripDeck), spec: { ...spec, allocation }, limitIndex: g.limitIndex, limitMonth: g.limitMonth, sharedCostTotal: g.sharedCostTotal, members: g.members.map(econOf) };
}
{
  const cutSpec = { ...spec, cut: "max" };
  const g = E.runGroup(ginputs, cutSpec);
  out.groups.cutMax = { inputs: ginputs.map(stripDeck), spec: cutSpec, limitIndex: g.limitIndex, limitMonth: g.limitMonth, sharedCostTotal: g.sharedCostTotal, members: g.members.map(econOf) };
}

// Forecasts.
const fcOut = (f: any) => ({ tStart: f.tStart, firstProdMonth: f.firstProdMonth, mode: f.mode, notes: f.notes, hasHistory: f.hasHistory, oil: f.oil, gas: f.gas, water: f.water ?? null, rate6: E.streamRate(f.oil, f.tStart + 6.5), gasRate6: E.streamRate(f.gas, f.tStart + 6.5) });
const finputs: Record<string, any> = {
  auto: { history, asOf: "2026-08-31", mode: "auto", firstProdDate: "2024-03-01" },
  windowed: { history, asOf: "2026-08-31", mode: "auto", firstProdDate: "2024-03-01", fitWindowMonths: 12 },
  forced_exp: { history, asOf: "2026-08-31", mode: "auto", form: "exponential" },
  oil_di: { history, asOf: "2026-08-31", mode: "manual", firstProdDate: "2024-03-01", oilOverride: { di: 0.08 } },
  oil_qi: { history, asOf: "2026-08-31", mode: "manual", firstProdDate: "2024-03-01", oilOverride: { qi: 42 }, gasOverride: { b: 0.5 } },
  type_curve: { history: [], asOf: "2026-01-01", mode: "type_curve", typeCurve: { oil: { qi: 600, di: 1.5, b: 1.1, dmin: 0.07 }, gas: { qi: 1200, di: 1.5, b: 1.1, dmin: 0.07 } }, startMonth: "2026-07" },
  thin: { history: history.slice(0, 2), asOf: "2024-06-30", mode: "auto" },
};
for (const [k, v] of Object.entries(finputs)) out.forecasts[k] = { input: v, output: fcOut(E.buildForecast(v)) };
out.wor = { history, trend: E.fitWorTrend(history) };
const rcm = Array.from({ length: 60 }, (_, t) => E.rateAt({ qi: 200, di: 0.3, b: 0, dmin: 0.01 }, t + 0.5) * E.DAYS_PER_MONTH);
out.rateCum = { monthly: rcm, fit: E.fitRateCum(rcm) };
const costs = Array.from({ length: 24 }, (_, i) => ({ month: E.addMonths("2024-03", i), loe: 5000 + 2 * (1000 - i * 20), oil_rev: 60_000 - i * 900, gas_rev: 8000 - i * 60, ngl_rev: i % 2 ? 0 : 900, oil_vol: 900 - i * 13, gas_vol: 2000 - i * 17, ngl_vol: i % 2 ? 0 : 30 }));
const prodl = costs.map((c, i) => ({ month: c.month, oil: 1000 - i * 20, gas: 0 }));
out.loe = { costs, prod: prodl, stats: E.loeStats(costs, prodl) };
const hdeck = Array.from({ length: 30 }, (_, i) => ({ month: E.addMonths("2024-01", i), wti: 72 + (i % 5), hh: 2.8 + (i % 4) * 0.1 }));
const rp = E.realizedPricing(costs, prodl, hdeck, { nri: 0.8, asOf: "2026-01-31" });
out.realized = { hdeck, result: { oilDiff: rp.oilDiff, gasDiff: rp.gasDiff, oilPctWti: rp.oilPctWti, nglPctWti: rp.nglPctWti, nglYield: rp.nglYield, firstMonth: rp.firstMonth, lastMonth: rp.lastMonth, count: rp.series.length, last: rp.series.at(-1) } };

// Analysis.
const bc = (id: string, qi: number, over: object = {}, inp: object = {}) => ({ id, name: id, lease: "Lease A", groupId: null, attrs: {}, input: input(id, qi, inp), ...over });
const BOOK = [bc("A-1", 300, { attrs: { operator: "Op One", basin: "Permian", state: "TX", county: "Midland", interest_type: "nonop_wi" } }), bc("A-2", 200, { lease: "Lease B", attrs: { operator: "Op Two" } }), bc("B-1", 150, {}, { category: "PUD", startMonth: "2025-12", forecast: { oil: { qi: 150, di: 0.5, b: 0.8, dmin: 0.06 }, gas: { qi: 300, di: 0.5, b: 0.8, dmin: 0.06 }, tStart: 0, firstProdMonth: "2025-12", mode: "type_curve", notes: [] }, capex: [{ month: "2025-11", usd: 900_000 }] })];
const GBOOK = [bc("s", 400, { groupId: "g" }), bc("w", 40, { groupId: "g" }), bc("x", 150)];
const bookOut = (b: any[]) => b.map((c) => ({ ...c, input: stripDeck(c.input) }));
const reportOf = (r: any) => ({
  name: r.name, asOf: r.asOf, groupBy: r.groupBy, totalIrr: r.totalIrr, totalAtIrr: r.totalAtIrr, riskedPv10: r.riskedPv10,
  standardized: r.standardizedMeasureAnalysis, warnings: r.warnings, declinePartialCases: r.declinePartialCases, metrics: r.metrics,
  caseMetrics: r.cases.map((c: any) => c.metrics), caseRisked: r.cases.map((c: any) => c.riskedPv10),
  totals: r.aggregate.totals, byCategory: Object.entries(r.aggregate.byCategory), byClass: r.aggregate.byClass,
  byGroup: r.aggregate.byGroup ? Object.entries(r.aggregate.byGroup) : null, annual: r.aggregate.annual, monthlyCount: r.aggregate.monthly.length,
  monthlyHead: r.aggregate.monthly.slice(0, 18),
});
out.analysis.book = bookOut(BOOK);
out.analysis.gbook = bookOut(GBOOK);
out.analysis.spec = spec;
out.analysis.metrics = BUILTIN_METRICS;
out.analysis.scenarios = SCENARIO_SEEDS;
out.analysis.sensitivities = SENSITIVITY_SEEDS;
out.analysis.report = reportOf(A.runReport({ asOf: "2025-07-01", cases: BOOK, metrics: BUILTIN_METRICS }));
out.analysis.reportWeighted = reportOf(A.runReport({ asOf: "2025-07-01", cases: BOOK, riskWeights: { PDP: 0.5 }, groupBy: "lease" }));
out.analysis.reportOperator = reportOf(A.runReport({ asOf: "2025-07-01", cases: BOOK, groupBy: "operator" }));
out.analysis.reportGrouped = reportOf(A.runReport({ asOf: "2025-07-01", cases: GBOOK, groups: [spec], groupBy: "group", metrics: BUILTIN_METRICS }));
out.analysis.scenarioReports = SCENARIO_SEEDS.map((s: any) => ({ id: s.id, describe: A.describeAdjust(s.adjust), pv10: A.runReport({ asOf: "2025-07-01", cases: BOOK, adjust: s.adjust }).aggregate.totals.pv["10"] }));
out.analysis.tornado = A.tornado(BOOK, [], null, SENSITIVITY_SEEDS);
out.analysis.tornadoBase = A.tornado(GBOOK, [spec], { oilPriceMult: 0.8 }, SENSITIVITY_SEEDS);
const mcOf = (m: any) => ({ metrics: m.metrics, histogram: m.histogram, cdf: m.cdf, drivers: m.drivers, clamped: m.clamped, correlationShrink: m.correlationShrink });
const small = { ...A.MC_DEFAULT, iterations: 60, seed: 3 };
out.analysis.mcDefault = A.MC_DEFAULT;
out.analysis.mc = mcOf(A.monteCarlo(BOOK, [], null, small));
out.analysis.mcGrouped = mcOf(A.monteCarlo(GBOOK, [spec], { oilPriceMult: 0.9, delayMonths: 1 }, { ...small, iterations: 20 }));
const mcVars = [{ key: "volumeMult", dist: "lognormal", low: 0.7, high: 1.3, scope: "case" }, { key: "delayMonths", dist: "uniform", low: 0, high: 6, scope: "portfolio" }, { key: "loeMult", dist: "normal", low: -1, high: 1, scope: "case" }];
out.analysis.mcVarsCfg = { iterations: 40, seed: 11, vars: mcVars, correlations: [{ a: "volumeMult", b: "loeMult", rho: -0.99 }] };
out.analysis.mcVars = mcOf(A.monteCarlo(BOOK, [], null, out.analysis.mcVarsCfg));
const hist14 = Array.from({ length: 14 }, (_, i) => ({ month: E.addMonths("2024-05", i), wti: 60 + i, hh: 3 + i * 0.013 }));
const sd = A.secDeck(hist14, "2025-07-01");
out.analysis.sec = { hist: hist14, wti: sd.wti, hh: sd.hh, months: sd.months, note: sd.note, first: sd.curve[0], last: sd.curve[599], len: sd.curve.length };
const well = (id: string, qi: number, lateralFt: number | null, gapAt?: number) => ({ id, name: id, lateralFt, production: Array.from({ length: 36 }, (_, t) => ({ month: E.addMonths("2023-01", t), oil: t === gapAt ? 0 : E.rateAt({ qi, di: 0.9, b: 0.9, dmin: 0.06 }, t + 0.5) * 30, gas: t === gapAt ? 0 : E.rateAt({ qi: qi * 2, di: 0.9, b: 0.9, dmin: 0.06 }, t + 0.5) * 30, days: 30 })) });
const wells = [well("TC-1", 400, 10000), well("TC-2", 300, 10000), well("TC-3", 200, 5000, 7), well("TC-4", 250, null)];
const der = A.deriveTypeCurve(wells, { alignTo: "peak", normalizeLateralFt: 10000 });
const der2 = A.deriveTypeCurve(wells, { alignTo: "first", months: 24 });
const derOut = (d: any) => ({ wells: d.wells, months: d.months, alignedAt: d.alignedAt, normalizedTo: d.normalizedTo, p10: d.p10, p50: d.p50, p90: d.p90, bands: d.bands, perWell: d.perWell.map((w: any) => ({ id: w.id, scale: w.scale, oil: w.oil, gas: w.gas })) });
out.analysis.wells = wells;
out.analysis.derived = derOut(der);
out.analysis.derived2 = derOut(der2);
const va = A.typeCurveVariance(wells[2].production, der.p50);
out.analysis.variance = { months: va.months, cumOil: va.cumOil, typeOil: va.typeOil, cumGas: va.cumGas, typeGas: va.typeGas, varianceOil: va.varianceOil, varianceGas: va.varianceGas, last: va.series.at(-1) };
const proj = { id: "P", name: "Recomplete", kind: "recompletion", status: "proposed", category: "PDNP", capexUsd: 200_000, startMonth: "2025-09", monthsToFirstProd: 1, risk: 0.7, oil: { qi: 120, di: 0.5, b: 0.8, dmin: 0.06 }, gas: { qi: 240, di: 0.5, b: 0.8, dmin: 0.06 }, loeDeltaMonth: 100, aroDeltaUsd: 2000, arrestPct: 0 };
const pr = A.evaluateProject(proj, input("parent", 100));
out.analysis.project = { input: proj, parent: stripDeck(input("parent", 100)), econ: econOf(pr.econ), risk: pr.risk, netCapex: pr.netCapex, riskedPv10: pr.riskedPv10, irr: pr.irr, payoutMonths: pr.payoutMonths, pir: pr.pir };
const line = (id: string, netOil: number, netGas: number, category = "PDP") => ({ id, name: id, category, netOil, netGas, nri: 0.4 });
const rollA = { id: "R1", name: "Mid-2025", asOf: "2025-07-01", lines: [line("A-1", 100_000, 200_000), line("A-2", 80_000, 160_000, "PUD"), line("B-1", 60_000, 120_000), line("Sold-1", 10_000, 9000)] };
const rollB = { id: "R2", name: "Year-end 2025", asOf: "2026-01-01", lines: [line("A-1", 99_000, 190_000), line("A-2", 76_000, 160_000, "PDP"), line("B-1", 55_000, 110_000), line("Bought-1", 40_000, 90_000, "PROB"), line("New-1", 1000, 900, "POSS")] };
const ro = A.reconcile(rollA, rollB, { productionBetween: () => ({ oil: 9000, gas: 18_000 }), caseInfo: (id: string) => ({ acquiredInPeriod: id === "Bought-1", recoveryProject: id === "A-2", excluded: id === "Sold-1" }) });
out.analysis.roll = { a: rollA, b: rollB, result: ro };
const brow = (id: string, netCapex: number, pv10: number) => ({ id, name: id, kind: "recompletion", status: "proposed", caseName: "B-parent", netCapex, pv10, riskedPv10: pv10 * 0.8 - 1000, irr: pv10 > 0 ? 0.6 : -0.1, pir: pv10 / netCapex, payoutMonths: 12, risk: 1 });
const brows = [brow("Cheap and good", 200_000, 800_000), brow("Big and fine", 2_000_000, 2_400_000), brow("Waste of money", 800_000, -300_000), brow("Middling", 300_000, 400_000)];
out.analysis.budget = { rows: brows, results: ([[600_000, "pir"], [5_000_000, "pv10"], [900_000, "riskedPv10"], [400_000, "irr"]] as const).map(([c, r]) => ({ constraint: c, rank: r, result: A.capitalBudget(brows, c, r) })) };
out.analysis.exprs = ["pv10 / capex", "(revenue - taxes - loe) / netBoe", "2 ^ 3 + 1", "round(pv10 / netBoe, 1)", "min(1, 2) + max(3, 4)", "if(pv10 > capex, 1, 0)", "-pv10 / capex", "1e6 / 1000", "pv10 / 0", "safediv(pv10, 0, -1)", "process.exit(1)", "pv10 + notAField", "pv10 +", "pv10 ) capex", "", "round()", "1 % 0", "7 % 3", "!pv10", "pv10 > 1 && capex < 1", "0 || 0", "2 ^ -1", "1_000 + .5", "1.2.3", "a$", "sqrt(-4)", "abs(-3) + floor(2.5) + ceil(2.1)", "pow(2, 10)", "max(1,2,3,4,5,6,7,8,9)", "pv10 == 1000000", "pv10 != 1000000", "pv10 >= 1000000", "pv10 <= 1", "nope(1)"].map((x) => [x, A.evaluateMetric(x, { pv10: 1_000_000, capex: 250_000, netBoe: 50_000, revenue: 4_000_000, taxes: 300_000, loe: 900_000 })]);

// Parse and exports.
const WIDE = ["Owner,API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf),Gross Revenue,Severance Tax,LOE,Latitude,Longitude,WI,NRI", "Fifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-01,1200,2400,90000,5940,9100,31.98,-102.11,0.05,0.039", "Fifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-02,1150,2300,86000,5676,8800,31.98,-102.11,0.05,0.039"].join("\n");
const JIB = ["Lease,Operator,Service Month,Description,Amount", "BOONE LEASE,Fifth Meridian Operating,2025-01,Pumper / contract labor,1450", "BOONE LEASE,Fifth Meridian Operating,2025-01,Severance tax,1900", "BOONE LEASE,Fifth Meridian Operating,2025-01,Workover - rod pump,18500", "BOONE LEASE,Fifth Meridian Operating,2025-02,Electricity,980", "BOONE LEASE,Fifth Meridian Operating,2025-02,Oil sales,12000", "Grand total,,,,99999"].join("\n");
const LONG = ["Well,API,Prod Date,Product,Volume,Value", "WILDCAT 1,3505124418,2025-01,OIL,900,63000", "WILDCAT 1,3505124418,2025-01,GAS,2800,6700", "WILDCAT 1,3505124418,2025-01,LOE,0,-4000", "WILDCAT 1,3505124418,2025-02,Water,50,", "WILDCAT 1,3505124418,2025-02,Sev tax,0,-1000"].join("\n");
const QUOTED = 'Well Name,"Prod, Month",Oil,Gas,Lease Operating Expense,Oil Revenue,Gas Sales $,NGL revenue,Capex,Net Amount,County,State,Reserve Category\r\n"A ""B"" 1",Jan-25,"1,200",(50),$900,"70,000",5000,100,0,75000,Reeves,TX,Proved Undeveloped\r\n"A ""B"" 1",02/2025,1100,40,850,65000,4000,90,12000,60000,Reeves,TX,PUD\r\n,,,,,,,,,,,,\r\n';
const SEMI = "Well;Date;Oil;Gas\nW1;2025-03;10;20\nW1;2025-04;11;21\n";
const TSV = "Well\tDate\tOil\tGas\nW1\t45731\t10\t20\n";
const texts: Record<string, string> = { WIDE, JIB, LONG, QUOTED, SEMI, TSV, UNCLEAR: "alpha,beta,gamma\n1,2,3", EMPTY: "", ROWSONLY: "1,2\n3,4", KEYSONLY: "Lease,WI,NRI,Latitude\nL1,50,40,31.1\nL1,,,\n" };
const exOut = (x: any) => x && ({ production: x.production, costs: x.costs, keys: x.keys, warnings: x.warnings });
out.parse.texts = Object.entries(texts).map(([name, text]) => {
  const a = P.analyzeText(text, { maxRows: 100_000, maxBytes: 26_214_400 });
  const rows = P.parseCsv(text);
  return { name, text, rows, status: a.status, vendor: a.vendor, reason: a.reason, det: a.det, extracted: exOut(a.extracted), detExtract: a.det ? exOut(P.extract(rows, a.det)) : null };
});
out.parse.months = ["2025-03", "2025-03-15", "3/15/2025", "03/2025", "202503", "Mar-25", "MARCH 2025", "15-Mar-2025", "45731", "", "not a date", "2025/3/1", "2025.03", "2025-03-15T00:00:00", "3-15-25", "12/2024", "Sept 2024", "January 15, 2024", "13-Foo-2024", "1-Dec-24"].map((x) => [x, P.parseMonth(x)]);
out.parse.nums = ["$1,234.50", "(500)", "-", "", "—", "-12.5", "1.2.3", "abc", "12%", "(1,000.25)"].map((x) => [x, P.num(x)]);
out.parse.apis = ["42-329-41234", "42329412340000", "n/a", "423294123400001234", "12345678", "1234567"].map((x) => [x, P.cleanApi(x)]);
out.parse.cells = ["=SUM(A1:A9)", "+1", "-x", "@cmd", 'a,"b"', "line\nbreak", "plain", -12.5, 3, 1.25].map((x) => [x, P.csvCell(x)]);
const pinp = (over: object = {}) => ({ id: "c", name: "Case", category: "PDP", product: "oil", interestType: "nonop_wi", wi: 0.5, nri: 0.4, forecast: { oil: { qi: 100, di: 0.5, b: 0.8, dmin: 0.06 }, gas: { qi: 200, di: 0.5, b: 0, dmin: 0.06 }, tStart: 0, firstProdMonth: "2025-07", mode: "auto", notes: [] }, market: { oil_diff: -2, gas_diff: -0.5, btu_factor: 1.05, ngl_pct_wti: 0, ngl_yield_bbl_per_mmcf: 40, gathering_per_mcf: 0, transport_per_bbl: 0, sev_tax_oil_pct: 0.046, sev_tax_gas_pct: 0.075, ad_val_pct: 0.02 }, deck: deckFrom("2025-06", 300), asOf: "2025-06-01", months: 60, loeFixed: 2500, loeVarBoe: 1, overheadPerMonth: 300, capex: [{ month: "2025-09", usd: 100_000, note: "Workover" }], aroUsd: 60_000, econLimitUsd: 0, costEscPct: 0.02, ...over });
const exp = (input: any) => ({ propnum: "42329412340000", name: input.name, lease: "Lease A", api: "42329412340000", state: "TX", county: "Midland", basin: "Permian", category: input.category, interest: input.interestType, input, econ: E.runCase(input) });
const segd = pinp({ name: '=Evil, "Name"', forecast: { ...(pinp() as any).forecast, oil: { segments: [{ kind: "flat", qi: 300, months: 6 }, { kind: "ramp", qi: 300, qEnd: 200, months: 3 }, { kind: "linear", slope: -1, months: 6 }, { kind: "arps", di: 0.5, b: 0.5, dmin: 0.06 }] } }, ownership: { steps: [{ trigger: "start", wi: 1, nri: 0.8 }, { trigger: "month", month: "2027-01", wi: 0.5, nri: 0.4 }, { trigger: "payout", wi: 0.25, nri: 0.2 }, { trigger: "lease_end", month: "2029-01", wi: 0, nri: 0 }] } });
const ex = [exp(pinp()), exp(segd)];
const phd = P.caseTableExport(ex);
out.parse.exportInputs = [pinp(), segd].map(stripDeck);
out.parse.exportDeckStart = "2025-06";
out.parse.aries = P.ariesExport(ex, "2025-06-01", "NAV deck");
out.parse.case_table = phd;
out.parse.reportCsv = P.reportCsv(ex);
out.parse.thirdParty = P.readThirdPartyForecast(P.parseCsv(phd.table).slice(1));
writeFileSync(new URL("golden.json", import.meta.url), JSON.stringify(out));
console.log("golden.json written");
