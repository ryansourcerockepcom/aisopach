// For mineral and production buyers: value a package of cases, the way a bid is built. The cash flows are the
// engine's own (evaluate() in workbench.ts); this file only adds them up by month, risks the undeveloped ones if
// asked, and reads off the numbers a buyer quotes: PV at several rates, the most to pay for a target return, value
// per flowing barrel, per proved developed barrel and per acre, the cash-flow multiple and when the price is paid
// back. A royalty owner's statement-style forecast is the same table with no costs in it.
import { addMonths, type CaseEcon, DEFAULT_RISK, daysInMonth, pvOf } from "./engine/engine.ts";
import { type Book, type CaseRun, isCostFree, type WellCase } from "./workbench.ts";

/** Which cases a bid counts, and whether undeveloped ones are risked. */
export type BidBasis = "pdp" | "pd" | "1p" | "2p";
export const BID_BASIS_LABEL: Record<BidBasis, string> = {
  pdp: "Producing wells only (PDP)",
  pd: "Developed (PDP + PDNP)",
  "1p": "All proved (1P)",
  "2p": "Proved + probable (2P)",
};
export const BASIS_CATS: Record<BidBasis, string[]> = {
  pdp: ["PDP"],
  pd: ["PDP", "PDNP"],
  "1p": ["PDP", "PDNP", "PUD"],
  "2p": ["PDP", "PDNP", "PUD", "PROB"],
};

export interface PackageMonth {
  month: string;
  netOil: number;
  netGas: number;
  netNgl: number;
  /** Revenue after deductions taken out of the price, before taxes. */
  revenue: number;
  taxes: number;
  /** Operating costs including water and overhead. */
  costs: number;
  capex: number;
  netCf: number;
}

export interface PackageValue {
  cases: { id: string; name: string; category: string; weight: number; pv10: number; costFree: boolean }[];
  months: PackageMonth[];
  /** Net cash flow by month, risked, from the month after the effective date. */
  cf: number[];
  pv: { rate: number; value: number }[];
  /** Net BOE a day in the first forecast month, producing wells only, unrisked. */
  flowingBoed: number;
  /** Remaining net BOE in proved developed producing wells. */
  pdpBoe: number;
  netBoe: number;
  netAcres: number;
  /** Net cash flow over the next twelve months. */
  ntmCf: number;
  boeGas: number;
}

const boeOf = (m: { netOil: number; netGas: number; netNgl: number }, boeGas: number) =>
  m.netOil + m.netGas / boeGas + m.netNgl;

/**
 * Add the chosen cases' monthly cash flows together. `risk` scales each undeveloped case by its category's
 * default risk (PUD 75%, probable 50%), as buyers usually haircut them; producing wells are never risked.
 */
export function packageValue(
  book: Book,
  runs: Map<string, CaseRun>,
  ids: string[],
  basis: BidBasis,
  risk: boolean,
  boeGas = 6,
): PackageValue {
  const chosen = book.cases.filter((c) => ids.includes(c.id) && BASIS_CATS[basis].includes(c.category));
  const start = addMonths(book.settings.asOf, 1);
  const byMonth = new Map<string, PackageMonth>();
  const cases: PackageValue["cases"] = [];
  let pdpBoe = 0;
  let flowing = 0;
  let netBoe = 0;
  for (const c of chosen) {
    const econ = runs.get(c.id)?.econ;
    if (!econ) continue;
    const w = risk && c.category !== "PDP" ? (DEFAULT_RISK[c.category] ?? 1) : 1;
    cases.push({ id: c.id, name: c.name, category: c.category, weight: w, pv10: (econ.pv["10"] ?? 0) * w, costFree: isCostFree(c) });
    netBoe += econ.net.boe * w;
    if (c.category === "PDP") {
      pdpBoe += econ.net.boe;
      const first = econ.rows.find((r) => r.month === start);
      if (first) flowing += boeOf(first, boeGas) / daysInMonth(first.month);
    }
    for (const r of econ.rows) {
      const m = byMonth.get(r.month) ?? {
        month: r.month,
        netOil: 0,
        netGas: 0,
        netNgl: 0,
        revenue: 0,
        taxes: 0,
        costs: 0,
        capex: 0,
        netCf: 0,
      };
      m.netOil += r.netOil * w;
      m.netGas += r.netGas * w;
      m.netNgl += r.netNgl * w;
      m.revenue += r.grossRev * w;
      m.taxes += r.taxes * w;
      m.costs += (r.loe + r.waterCost + r.overhead) * w;
      m.capex += (r.capex + r.aro - r.salvage) * w;
      m.netCf += r.netCf * w;
      byMonth.set(r.month, m);
    }
  }
  const months = [...byMonth.values()].filter((m) => m.month >= start).sort((a, b) => a.month.localeCompare(b.month));
  const cf = months.map((m) => m.netCf);
  return {
    cases,
    months,
    cf,
    pv: [0, 0.1, 0.15, 0.2, 0.25].map((rate) => ({ rate, value: pvOf(cf, rate) })),
    flowingBoed: flowing,
    pdpBoe,
    netBoe,
    netAcres: chosen.reduce((a, c) => a + (c.netAcres ?? 0), 0),
    ntmCf: cf.slice(0, 12).reduce((a, x) => a + x, 0),
    boeGas,
  };
}

/**
 * The most a buyer can pay at the effective date and still earn `target` a year: the package's cash flows
 * discounted at that rate (mid-month, the engine's convention). Paying exactly this gives an IRR of `target`.
 */
export const bidAt = (p: PackageValue, target: number) => pvOf(p.cf, target);

/** Months until the cash flows add back up to the price; null if they never do. */
export function paybackMonths(p: PackageValue, price: number): number | null {
  let cum = 0;
  for (let i = 0; i < p.cf.length; i++) {
    cum += p.cf[i] ?? 0;
    if (cum >= price) return i + 1;
  }
  return null;
}

export interface BidMetrics {
  price: number;
  perFlowingBoed: number | null;
  perPdpBoe: number | null;
  perNetAcre: number | null;
  cashFlowMultiple: number | null;
  paybackMonths: number | null;
}
export function bidMetrics(p: PackageValue, price: number): BidMetrics {
  const per = (d: number) => (d > 0 ? price / d : null);
  return {
    price,
    perFlowingBoed: per(p.flowingBoed),
    perPdpBoe: per(p.pdpBoe),
    perNetAcre: per(p.netAcres),
    cashFlowMultiple: p.ntmCf > 0 ? price / p.ntmCf : null,
    paybackMonths: paybackMonths(p, price),
  };
}

/** Package months rolled up to years, for the owner's statement-style forecast. */
export function byYear(months: PackageMonth[]): (PackageMonth & { year: string })[] {
  const out = new Map<string, PackageMonth & { year: string }>();
  for (const m of months) {
    const y = m.month.slice(0, 4);
    const a = out.get(y) ?? {
      year: y,
      month: y,
      netOil: 0,
      netGas: 0,
      netNgl: 0,
      revenue: 0,
      taxes: 0,
      costs: 0,
      capex: 0,
      netCf: 0,
    };
    a.netOil += m.netOil;
    a.netGas += m.netGas;
    a.netNgl += m.netNgl;
    a.revenue += m.revenue;
    a.taxes += m.taxes;
    a.costs += m.costs;
    a.capex += m.capex;
    a.netCf += m.netCf;
    out.set(y, a);
  }
  return [...out.values()];
}

/** The data room's production picture: the chosen wells' gross history and forecast, as daily rates. */
export function dataRoomProfile(
  book: Book,
  runs: Map<string, CaseRun>,
  ids: string[],
): { history: { month: string; oil: number; gas: number }[]; forecast: { month: string; oil: number; gas: number }[] } {
  const hist = new Map<string, { oil: number; gas: number }>();
  const fc = new Map<string, { oil: number; gas: number }>();
  const chosen: WellCase[] = book.cases.filter((c) => ids.includes(c.id));
  for (const c of chosen) {
    for (const h of c.history) {
      const m = hist.get(h.month) ?? { oil: 0, gas: 0 };
      m.oil += h.oil;
      m.gas += h.gas;
      hist.set(h.month, m);
    }
    const econ: CaseEcon | null | undefined = runs.get(c.id)?.econ;
    for (const r of econ?.rows ?? []) {
      if (r.month > addMonths(book.settings.asOf, 240)) break;
      const m = fc.get(r.month) ?? { oil: 0, gas: 0 };
      m.oil += r.oil;
      m.gas += r.gas;
      fc.set(r.month, m);
    }
  }
  const daily = (src: Map<string, { oil: number; gas: number }>) =>
    [...src]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({ month, oil: v.oil / daysInMonth(month), gas: v.gas / daysInMonth(month) }));
  return { history: daily(hist), forecast: daily(fc) };
}

/** The yearly return a given price earns on the package (the rate at which its cash flows are worth the price). */
export function impliedReturn(p: PackageValue, price: number): number | null {
  if (price <= 0 || !p.cf.some((x) => x > 0)) return null;
  let lo = -0.9;
  let hi = 50;
  if (bidAt(p, lo) < price || bidAt(p, hi) > price) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (bidAt(p, mid) > price) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
