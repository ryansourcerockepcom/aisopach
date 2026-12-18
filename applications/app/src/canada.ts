// Canada: Crown royalties (Alberta's Modernized Royalty Framework, British Columbia's 2027 framework, a
// Saskatchewan model), Canadian corporate income tax with CDE and Class 41 pools, and the NI 51-101 Form F1
// tables (reserves by product type, NPV before and after tax at 0-20%, future net revenue, future development
// costs) under forecast and constant prices.
//
// Sources: Alberta MRF technical summary (open.alberta.ca, "RoyaltyMRFTechnicalSummary"); B.C. royalty
// transition pages (gov.bc.ca) - the new framework starts 1 January 2027 at 5% until costs are recovered, then
// price-sensitive rates of 5-40%; its published curves are not yet out, so B.C. uses Alberta's curves until they
// are (flagged). The Saskatchewan model's parameters are placeholders to be checked against the province's
// royalty manuals. Every parameter is editable.
import {
  addMonths,
  type CaseEcon,
  type CaseEconInput,
  DEFAULT_KNOBS,
  type EconRow,
  finishCase,
  type PricePoint,
} from "./engine/engine.ts";
import { M3_PER_BBL, E3M3_PER_MCF, GJ_PER_MMBTU } from "./format.ts";
import type { Book, CaseRun, Settings, WellCase } from "./workbench.ts";

export type Province = "AB" | "BC" | "SK" | "other";
export const PROVINCE_LABEL: Record<Province, string> = {
  AB: "Alberta (Modernized Royalty Framework)",
  BC: "British Columbia (2027 framework)",
  SK: "Saskatchewan",
  other: "Other / freehold only (no Crown royalty)",
};

/** NI 51-101 product types (Form 51-101F1, as amended 2015). */
export const PRODUCT_TYPES = [
  "Light and medium crude oil",
  "Heavy crude oil",
  "Tight oil",
  "Bitumen",
  "Conventional natural gas",
  "Shale gas",
  "Coal bed methane",
] as const;
export type ProductType = (typeof PRODUCT_TYPES)[number];
export const isGasType = (p: ProductType) => p === "Conventional natural gas" || p === "Shale gas" || p === "Coal bed methane";

/** What a Canadian well needs for its Crown royalty. Depths and lengths in metres, proppant in tonnes. */
export interface CanadaWell {
  province: Province;
  /** The share of the well's working interest on Crown land (1 = all Crown, 0 = all freehold). */
  crownShare: number;
  productType: ProductType;
  /** True vertical depth, total lateral length, total proppant placed: Alberta's C* drilling and completion allowance. */
  tvdM: number | null;
  tllM: number | null;
  proppantT: number | null;
  /** Gross revenue already earned before the effective date, C$ (counts toward C*); blank estimates it from history. */
  priorRevenueCad?: number | null;
}

export interface CanadaSettings {
  /** Canadian dollars per US dollar, to price royalties in C$ (the engine works in US dollars). */
  cadPerUsd: number;
  /** NI 51-101 forecast case: prices and costs escalate at these rates a year from the effective date. */
  priceEscPct: number;
  costEscPct: number;
  /** Corporate income tax: federal and provincial general rates. */
  federalTaxPct: number;
  provincialTaxPct: Record<Province, number>;
  /** Share of capital that is Canadian development expense (30% declining balance); the rest is Class 41 (25%). */
  cdeShare: number;
  /** Opening tax pools (C$), carried into the first year: CEE 100%, CDE 30%, COGPE 10%. */
  openingPools: { cee: number; cde: number; cogpe: number; ucc41: number };
  /** Saskatchewan model (placeholders): incentive volume at the incentive rate, then a price-sensitive rate. */
  sk: { incentiveRate: number; incentiveM3: number; minRate: number; maxRate: number; lowPriceCadM3: number; highPriceCadM3: number };
}

export const DEFAULT_CANADA: CanadaSettings = {
  cadPerUsd: 1.37,
  priceEscPct: 0.02,
  costEscPct: 0.02,
  federalTaxPct: 0.15,
  provincialTaxPct: { AB: 0.08, BC: 0.12, SK: 0.12, other: 0.11 },
  cdeShare: 0.75,
  openingPools: { cee: 0, cde: 0, cogpe: 0, ucc41: 0 },
  sk: { incentiveRate: 0.025, incentiveM3: 8000, minRate: 0.05, maxRate: 0.35, lowPriceCadM3: 250, highPriceCadM3: 700 },
};

export const canadaSettings = (s: Settings): CanadaSettings => {
  const c = s.canada ?? {};
  return {
    ...DEFAULT_CANADA,
    ...c,
    cadPerUsd: c.cadPerUsd ?? (s.display.currency === "CAD" ? s.display.perUsd : DEFAULT_CANADA.cadPerUsd),
    provincialTaxPct: { ...DEFAULT_CANADA.provincialTaxPct, ...(c.provincialTaxPct ?? {}) },
    openingPools: { ...DEFAULT_CANADA.openingPools, ...(c.openingPools ?? {}) },
    sk: { ...DEFAULT_CANADA.sk, ...(c.sk ?? {}) },
  };
};

// ---------- Alberta MRF ----------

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

export interface RoyaltyMonth {
  month: string;
  phase: "pre-payout" | "post-payout" | "incentive" | "none";
  oilRate: number;
  gasRate: number;
  nglRate: number;
  royalty: number;
}

const priceCadM3 = (usdPerBbl: number, cad: number) => (usdPerBbl * cad) / M3_PER_BBL;
const priceCadGj = (usdPerMcf: number, cad: number, btu: number) => (usdPerMcf * cad) / (btu * GJ_PER_MMBTU);

/** The Crown royalty, US dollars, month by month, on the working interest's share of Crown production. */
export function crownRoyalty(c: WellCase, rows: EconRow[], input: CaseEconInput, cfg: CanadaSettings): RoyaltyMonth[] {
  const k = c.canada;
  if (!k || k.province === "other" || !(k.crownShare > 0) || (c.interest ?? "wi") !== "wi") return [];
  const cad = cfg.cadPerUsd;
  const btu = input.market.btu_factor || 1;
  const boeGas = DEFAULT_KNOBS.boeGas;
  // Alberta and B.C.: 5% until gross revenue since first production reaches C*.
  const allowance = cStar(k.tvdM ?? 0, k.tllM ?? (c.lateralFt ? c.lateralFt * 0.3048 : 0), k.proppantT ?? 0);
  const first = rows[0];
  const histRev =
    k.priorRevenueCad ??
    (first ? c.history.reduce((a, h) => a + (h.oil * first.oilPrice + h.gas * first.gasPrice) * cad, 0) : 0);
  let cumRev = histRev;
  let cumOilM3 = c.history.reduce((a, h) => a + h.oil, 0) * M3_PER_BBL;
  return rows.map((r) => {
    const rev8 = r.oil * r.oilPrice + r.gas * r.gasPrice + r.ngl * r.nglPrice;
    const share = k.crownShare * r.wi;
    let oilRate = 0;
    let gasRate = 0;
    let nglRate = 0;
    let phase: RoyaltyMonth["phase"] = "none";
    if (rev8 > 0) {
      if (k.province === "SK") {
        const pp = priceCadM3(r.oilPrice, cad);
        const s = cfg.sk;
        if (cumOilM3 < s.incentiveM3) {
          phase = "incentive";
          oilRate = gasRate = nglRate = s.incentiveRate;
        } else {
          phase = "post-payout";
          const f = clamp((pp - s.lowPriceCadM3) / Math.max(1, s.highPriceCadM3 - s.lowPriceCadM3), 0, 1);
          oilRate = nglRate = s.minRate + f * (s.maxRate - s.minRate);
          gasRate = Math.max(s.minRate, oilRate * 0.6);
        }
      } else if (cumRev < allowance) {
        phase = "pre-payout";
        oilRate = gasRate = nglRate = 0.05;
      } else {
        phase = "post-payout";
        const boe = r.oil + r.ngl + r.gas / boeGas;
        const oilWell = r.oil + r.ngl >= (r.gas / boeGas);
        const adj = oilWell ? abMaturity("oil", boe * M3_PER_BBL) : abMaturity("gas", (r.gas + (r.oil + r.ngl) * boeGas) * E3M3_PER_MCF);
        oilRate = Math.max(0.05, abOilRate(priceCadM3(r.oilPrice, cad)) + adj);
        gasRate = Math.max(0.05, abGasRate(priceCadGj(r.gasPrice, cad, btu)) + adj);
        nglRate = Math.max(0.05, abNglRate(priceCadM3(r.nglPrice, cad)) + adj);
      }
    }
    cumRev += rev8 * cad;
    cumOilM3 += r.oil * M3_PER_BBL;
    const royalty = share * (r.oil * r.oilPrice * oilRate + r.gas * r.gasPrice * gasRate + r.ngl * r.nglPrice * nglRate);
    return { month: r.month, phase, oilRate, gasRate, nglRate, royalty };
  });
}

/** The engine's run with the Crown royalty taken out: cash flow, net volumes and every summary re-done. */
export function withCrownRoyalty(c: WellCase, input: CaseEconInput, econ: CaseEcon, cfg: CanadaSettings): CaseEcon {
  const roy = crownRoyalty(c, econ.rows, input, cfg);
  if (!roy.length) return econ;
  const rows = econ.rows.map((r, i) => {
    const m = roy[i];
    if (!m || !m.royalty) return { ...r };
    const share = c.canada ? c.canada.crownShare * r.wi : 0;
    return {
      ...r,
      taxes: r.taxes + m.royalty,
      netCf: r.netCf - m.royalty,
      atCf: r.atCf - m.royalty,
      netOil: Math.max(0, r.netOil - share * r.oil * m.oilRate),
      netGas: Math.max(0, r.netGas - share * r.gas * m.gasRate),
      netNgl: Math.max(0, r.netNgl - share * r.ngl * m.nglRate),
      sevBasis: `${r.sevBasis} + Crown royalty ${c.canada?.province}`,
    };
  });
  const out = finishCase(input, rows, {
    hit: econ.economicLimitHit,
    limitReason: econ.limitReason,
    reversionMonth: econ.reversionMonth,
    projects: econ.projects,
    warnings: econ.warnings,
    declinePartial: econ.declinePartial,
  });
  return { ...out, crownRoyalty: roy.reduce((a, m) => a + m.royalty, 0) } as CaseEcon;
}

/** Crown royalty total, US dollars, when a run carries one. */
export const crownOf = (e: CaseEcon): number => (e as CaseEcon & { crownRoyalty?: number }).crownRoyalty ?? 0;

// ---------- Canadian income tax ----------

export interface CdnTaxYear {
  year: string;
  income: number;
  cde: number;
  cca: number;
  cee: number;
  cogpe: number;
  taxable: number;
  tax: number;
}

/**
 * Corporate income tax on a set of runs, by calendar year: income before tax pools, less CEE (100%), CDE (30%
 * declining), COGPE (10%) and Class 41 (25% declining, half-year rule), with losses carried forward. US dollars.
 */
export function canadianTax(econs: CaseEcon[], province: Province, cfg: CanadaSettings): CdnTaxYear[] {
  const byYear = new Map<string, { income: number; capex: number }>();
  for (const e of econs)
    for (const r of e.rows) {
      const y = r.month.slice(0, 4);
      const a = byYear.get(y) ?? { income: 0, capex: 0 };
      // netCf is after royalties, taxes, operating cost and capital; add capital back to get income.
      a.income += r.netCf + r.capex;
      a.capex += r.capex;
      byYear.set(y, a);
    }
  const rate = cfg.federalTaxPct + (cfg.provincialTaxPct[province] ?? 0);
  const usd = 1 / (cfg.cadPerUsd || 1);
  let cee = cfg.openingPools.cee * usd;
  let cde = cfg.openingPools.cde * usd;
  let cogpe = cfg.openingPools.cogpe * usd;
  let ucc = cfg.openingPools.ucc41 * usd;
  let loss = 0;
  return [...byYear.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([year, a]) => {
      cde += a.capex * cfg.cdeShare;
      const add41 = a.capex * (1 - cfg.cdeShare);
      let room = Math.max(0, a.income);
      const take = (pool: number, pct: number) => {
        const d = Math.min(room, pool * pct);
        room -= d;
        return d;
      };
      const dCee = take(cee, 1);
      cee -= dCee;
      const cca = Math.min(room, (ucc + add41 / 2) * 0.25);
      room -= cca;
      ucc += add41 - cca;
      const dCde = take(cde, 0.3);
      cde -= dCde;
      const dCogpe = take(cogpe, 0.1);
      cogpe -= dCogpe;
      let taxable = a.income - dCee - cca - dCde - dCogpe;
      if (taxable < 0) {
        loss += -taxable;
        taxable = 0;
      } else {
        const use = Math.min(loss, taxable);
        loss -= use;
        taxable -= use;
      }
      return { year, income: a.income, cde: dCde, cca, cee: dCee, cogpe: dCogpe, taxable, tax: taxable * rate };
    });
}

/** Monthly after-tax cash flow: each year's tax charged in equal monthly parts across that year's months. */
export function afterTaxFlow(econs: CaseEcon[], tax: CdnTaxYear[]): Map<string, number> {
  const months = new Map<string, number>();
  for (const e of econs) for (const r of e.rows) months.set(r.month, (months.get(r.month) ?? 0) + r.netCf);
  const taxBy = new Map(tax.map((t) => [t.year, t.tax]));
  const countBy = new Map<string, number>();
  for (const m of months.keys()) countBy.set(m.slice(0, 4), (countBy.get(m.slice(0, 4)) ?? 0) + 1);
  for (const [m, v] of months) months.set(m, v - (taxBy.get(m.slice(0, 4)) ?? 0) / (countBy.get(m.slice(0, 4)) ?? 1));
  return months;
}

// ---------- NI 51-101 ----------

/** The forecast-price deck: today's prices escalating at the forecast rate a year. */
export function forecastDeck(s: Settings, cfg: CanadaSettings, months = 600): PricePoint[] {
  const start = addMonths(s.asOf, 1);
  return Array.from({ length: months }, (_, i) => {
    const f = (1 + cfg.priceEscPct) ** (i / 12);
    return { month: addMonths(start, i), wti: s.wti * f, hh: s.hh * f };
  });
}

export const productTypeOf = (c: WellCase): ProductType => {
  if (c.canada?.productType) return c.canada.productType;
  const oil = c.history.reduce((a, h) => a + h.oil, 0) + (c.typeCurve?.oil.qi ?? 0);
  const gas = c.history.reduce((a, h) => a + h.gas, 0) + (c.typeCurve?.gas.qi ?? 0);
  return oil >= gas / 6 ? "Light and medium crude oil" : "Conventional natural gas";
};

export const isCanadian = (c: WellCase) =>
  !!c.canada || ["CA", "CANADA"].includes((c.country ?? "").toUpperCase()) || ["AB", "BC", "SK", "MB"].includes((c.state ?? "").toUpperCase());

export type PriceCase = "forecast" | "constant";

/** Runs for the NI 51-101 tables: the book's runs for constant prices, re-run on the escalating deck for forecast. */
export function ni51Runs(
  book: Book,
  runs: Map<string, CaseRun>,
  priceCase: PriceCase,
  rerun: (c: WellCase, deck: PricePoint[], costEscPct: number) => CaseRun,
): Map<string, CaseRun> {
  if (priceCase === "constant") return runs;
  const cfg = canadaSettings(book.settings);
  const deck = forecastDeck(book.settings, cfg);
  return new Map(book.cases.map((c) => [c.id, rerun(c, deck, cfg.costEscPct)]));
}

export const NI_LINES: { key: string; label: string; cats: string[]; total?: boolean }[] = [
  { key: "PDP", label: "Proved developed producing", cats: ["PDP"] },
  { key: "PDNP", label: "Proved developed non-producing", cats: ["PDNP"] },
  { key: "PUD", label: "Proved undeveloped", cats: ["PUD"] },
  { key: "1P", label: "Total proved", cats: ["PDP", "PDNP", "PUD"], total: true },
  { key: "PROB", label: "Probable", cats: ["PROB"] },
  { key: "2P", label: "Total proved plus probable", cats: ["PDP", "PDNP", "PUD", "PROB"], total: true },
  { key: "POSS", label: "Possible", cats: ["POSS"] },
  { key: "3P", label: "Total proved plus probable plus possible", cats: ["PDP", "PDNP", "PUD", "PROB", "POSS"], total: true },
];
