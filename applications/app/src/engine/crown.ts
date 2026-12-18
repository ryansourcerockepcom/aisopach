// Canadian Crown royalty, month by month, inside the engine so every run that the engine makes (the case
// itself, scenarios, the tornado, Monte Carlo, groups, the borrowing base and reports) pays it, and so the
// economic limit sees cash flow after it.
//
// Alberta's Modernized Royalty Framework: 5% until gross revenue since first production reaches C*, then
// price-sensitive rates (oil and condensate by C$/m³, gas by C$/GJ, NGL on the butane schedule) with the
// maturity adjustment for low-rate wells, never below 5%. Source: Alberta MRF technical summary
// (open.alberta.ca). British Columbia's 2027 framework has the same shape (5% until costs are recovered, then
// 5-40% by price); its curves are not published yet, so it uses Alberta's until they are (flagged in the UI).
// Saskatchewan is a placeholder model: an incentive rate on the first volume, then a rate between a minimum
// and a maximum by oil price. All parameters come in through CrownSpec, so nothing here is fixed.

export const M3_PER_BBL = 0.158987294928;
export const E3M3_PER_MCF = 0.028316846592;
export const GJ_PER_MMBTU = 1.055056;

export type CrownProvince = "AB" | "BC" | "SK";

export interface SkParams {
  incentiveRate: number;
  incentiveM3: number;
  minRate: number;
  maxRate: number;
  lowPriceCadM3: number;
  highPriceCadM3: number;
}

/** What the engine needs to charge a Crown royalty. Plain data, so it crosses to the risk worker. */
export interface CrownSpec {
  province: CrownProvince;
  /** The share of the working interest's production on Crown land, 0-1. */
  share: number;
  /** Alberta and B.C.: the cost allowance (C*), C$. */
  allowanceCad: number;
  /** Gross revenue since first production before the as-of date, C$. Null: the engine estimates it from history at first-month prices. */
  priorRevenueCad: number | null;
  /** Canadian dollars per US dollar. */
  cadPerUsd: number;
  sk: SkParams;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** C*, the drilling and completion cost allowance, C$. */
export function cStar(tvdM: number, tllM: number, proppantT: number): number {
  const deep = tvdM > 2000 ? 3120 * (tvdM - 2000) : 0;
  return Math.max(0, 1170 * (tvdM - 249) + deep + 800 * tllM + 0.6 * tvdM * proppantT);
}

/** Post-C* rate for oil and condensate at a par price in C$ per m³. */
export function abOilRate(pp: number): number {
  const r =
    pp <= 251.7
      ? 0.1
      : pp <= 409.02
        ? (pp - 251.7) * 0.00071 + 0.1
        : pp <= 723.64
          ? (pp - 409.02) * 0.00039 + 0.2117
          : (pp - 723.64) * 0.0002 + 0.3344;
  return Math.min(r, 0.4);
}
/** Post-C* rate for natural gas at a par price in C$ per GJ. */
export function abGasRate(pp: number): number {
  const r =
    pp <= 2.4 ? 0.05 : pp <= 3 ? (pp - 2.4) * 0.06 + 0.05 : pp <= 6.75 ? (pp - 3) * 0.0425 + 0.086 : (pp - 6.75) * 0.0225 + 0.24538;
  return Math.min(r, 0.36);
}
/** Post-C* rate for NGL (butane schedule) at C$ per m³. */
export function abNglRate(pp: number): number {
  const r =
    pp <= 176.19
      ? 0.1
      : pp <= 286.31
        ? (pp - 176.19) * 0.00101 + 0.1
        : pp <= 506.55
          ? (pp - 286.31) * 0.00055 + 0.21155
          : (pp - 506.55) * 0.00031 + 0.33356;
  return Math.min(r, 0.36);
}
/** The maturity adjustment for a low-rate well (negative), from monthly 8/8 production. */
export function abMaturity(kind: "oil" | "gas", q: number): number {
  if (kind === "oil") return q < 194 ? (q - 194) * 0.00135 : 0;
  return q < 345.5 ? (q - 345.5) * 0.0004937 : 0;
}

export const priceCadM3 = (usdPerBbl: number, cad: number) => (usdPerBbl * cad) / M3_PER_BBL;
export const priceCadGj = (usdPerMcf: number, cad: number, btu: number) => (usdPerMcf * cad) / (btu * GJ_PER_MMBTU);

export type CrownPhase = "pre-payout" | "post-payout" | "incentive" | "none";
export interface CrownRates {
  phase: CrownPhase;
  oilRate: number;
  gasRate: number;
  nglRate: number;
}
/** Running totals since first production. */
export interface CrownState {
  cumRevCad: number;
  cumOilM3: number;
}
export interface CrownMonthIn {
  oil: number;
  gas: number;
  ngl: number;
  oilPrice: number;
  gasPrice: number;
  nglPrice: number;
  btu: number;
  boeGas: number;
}

/** This month's rates for 8/8 production at these prices, given the running totals before the month. */
export function crownRates(spec: CrownSpec, st: CrownState, m: CrownMonthIn): CrownRates {
  const rev8 = m.oil * m.oilPrice + m.gas * m.gasPrice + m.ngl * m.nglPrice;
  if (!(rev8 > 0)) return { phase: "none", oilRate: 0, gasRate: 0, nglRate: 0 };
  const cad = spec.cadPerUsd;
  if (spec.province === "SK") {
    const s = spec.sk;
    if (st.cumOilM3 < s.incentiveM3) {
      const r = s.incentiveRate;
      return { phase: "incentive", oilRate: r, gasRate: r, nglRate: r };
    }
    const f = clamp((priceCadM3(m.oilPrice, cad) - s.lowPriceCadM3) / Math.max(1, s.highPriceCadM3 - s.lowPriceCadM3), 0, 1);
    const oilRate = s.minRate + f * (s.maxRate - s.minRate);
    return { phase: "post-payout", oilRate, gasRate: Math.max(s.minRate, oilRate * 0.6), nglRate: oilRate };
  }
  if (st.cumRevCad < spec.allowanceCad) return { phase: "pre-payout", oilRate: 0.05, gasRate: 0.05, nglRate: 0.05 };
  const boe = m.oil + m.ngl + m.gas / m.boeGas;
  const oilWell = m.oil + m.ngl >= m.gas / m.boeGas;
  const adj = oilWell
    ? abMaturity("oil", boe * M3_PER_BBL)
    : abMaturity("gas", (m.gas + (m.oil + m.ngl) * m.boeGas) * E3M3_PER_MCF);
  return {
    phase: "post-payout",
    oilRate: Math.max(0.05, abOilRate(priceCadM3(m.oilPrice, cad)) + adj),
    gasRate: Math.max(0.05, abGasRate(priceCadGj(m.gasPrice, cad, m.btu)) + adj),
    nglRate: Math.max(0.05, abNglRate(priceCadM3(m.nglPrice, cad)) + adj),
  };
}

/** Moves the running totals past a month. */
export function crownAdvance(spec: CrownSpec, st: CrownState, m: CrownMonthIn): void {
  st.cumRevCad += (m.oil * m.oilPrice + m.gas * m.gasPrice + m.ngl * m.nglPrice) * spec.cadPerUsd;
  st.cumOilM3 += m.oil * M3_PER_BBL;
}
