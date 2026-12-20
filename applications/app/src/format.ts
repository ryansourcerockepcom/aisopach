// How numbers are shown. The engine always works in barrels, mcf and US dollars; the evaluator chooses how
// they are displayed (field or metric units, and a currency at their own exchange rate). Every screen formats
// through here, so a change in Settings changes every number on screen and nothing the engine computed.

export type Units = "field" | "metric";

export interface Display {
  units: Units;
  /** ISO 4217 code, for example USD, CAD, EUR, GBP, AUD. */
  currency: string;
  /** How many of that currency one US dollar buys. */
  perUsd: number;
}

export const DEFAULT_DISPLAY: Display = { units: "field", currency: "USD", perUsd: 1 };

/** Cubic metres in one barrel, and thousand cubic metres in one thousand cubic feet. */
export const M3_PER_BBL = 0.158987294928;
export const E3M3_PER_MCF = 0.028316846592;
export const GJ_PER_MMBTU = 1.055056;

export const CURRENCIES: [string, string][] = [
  ["USD", "US dollar"],
  ["CAD", "Canadian dollar"],
  ["EUR", "Euro"],
  ["GBP", "Pound sterling"],
  ["AUD", "Australian dollar"],
  ["NOK", "Norwegian krone"],
  ["MXN", "Mexican peso"],
  ["BRL", "Brazilian real"],
  ["ARS", "Argentine peso"],
  ["COP", "Colombian peso"],
];

let current: Display = DEFAULT_DISPLAY;
/** The app sets this from the book's settings before it draws; tests pass a Display explicitly. */
export function setDisplay(d: Display) {
  current = d;
}
export const getDisplay = () => current;

const n0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const n2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const symbols = new Map<string, string>();
/** "$" for US dollars; otherwise the short symbol (CA$, €, £, A$) or the code. */
export function currencySymbol(code: string): string {
  const hit = symbols.get(code);
  if (hit) return hit;
  let s = code;
  try {
    s =
      new Intl.NumberFormat("en-US", { style: "currency", currency: code })
        .formatToParts(1)
        .find((p) => p.type === "currency")?.value ?? code;
  } catch {
    // an unknown code shows as itself
  }
  symbols.set(code, s);
  return s;
}

/** Oil-equivalent volume in BOE, shown as BOE or as cubic metres of oil equivalent. */
export function boeIn(v: number, d: Display): string {
  if (d.units === "metric") {
    const m3 = v * M3_PER_BBL;
    if (Math.abs(m3) >= 1e6) return `${n1.format(m3 / 1e6)} e⁶m³OE`;
    if (Math.abs(m3) >= 1e3) return `${n1.format(m3 / 1e3)} e³m³OE`;
    return `${n0.format(m3)} m³OE`;
  }
  if (Math.abs(v) >= 1e6) return `${n1.format(v / 1e6)} MMBOE`;
  if (Math.abs(v) >= 1e3) return `${n1.format(v / 1e3)} MBOE`;
  return `${n0.format(v)} BOE`;
}

/** US dollars, converted and abbreviated: $1.2MM, CA$450K, €3.1B. */
export function moneyIn(vUsd: number, d: Display): string {
  const v = vUsd * d.perUsd;
  const sym = currencySymbol(d.currency);
  const s = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${s}${sym}${n1.format(a / 1e9)}B`;
  if (a >= 1e6) return `${s}${sym}${n1.format(a / 1e6)}MM`;
  if (a >= 1e3) return `${s}${sym}${n1.format(a / 1e3)}K`;
  return `${s}${sym}${n0.format(a)}`;
}

/** Oil in barrels, or cubic metres. */
export function oilIn(bbl: number, d: Display): string {
  return d.units === "metric" ? `${n0.format(bbl * M3_PER_BBL)} m³` : `${n0.format(bbl)} bbl`;
}
/** Gas in mcf, or thousand cubic metres. */
export function gasIn(mcf: number, d: Display): string {
  return d.units === "metric" ? `${n1.format(mcf * E3M3_PER_MCF)} e³m³` : `${n0.format(mcf)} mcf`;
}

/** The multiplier from engine units to display units, for charts that scale a series. */
export function volumeScale(kind: "oil" | "gas" | "boe", d: Display): number {
  if (d.units !== "metric") return 1;
  return kind === "gas" ? E3M3_PER_MCF : M3_PER_BBL;
}
export function rateUnit(kind: "oil" | "gas", d: Display): string {
  if (d.units === "metric") return kind === "oil" ? "m³/d" : "e³m³/d";
  return kind === "oil" ? "bbl/d" : "mcf/d";
}
export function boeUnit(d: Display): string {
  return d.units === "metric" ? "m³OE" : "BOE";
}

/** What a price is per, in the engine: a barrel, an MMBtu, an mcf or a BOE. */
export type PriceKind = "per_bbl" | "per_mmbtu" | "per_mcf" | "per_boe";

const metricFactor: Record<PriceKind, number> = {
  per_bbl: 1 / M3_PER_BBL,
  per_mmbtu: 1 / GJ_PER_MMBTU,
  per_mcf: 1 / E3M3_PER_MCF,
  per_boe: 1 / M3_PER_BBL,
};
/** A price per engine unit in US dollars, as the evaluator sees it (their currency, their units). */
export function priceToDisplay(kind: PriceKind, vUsd: number, d: Display): number {
  return vUsd * d.perUsd * (d.units === "metric" ? metricFactor[kind] : 1);
}
/** A price the evaluator typed, back to US dollars per engine unit. */
export function priceFromDisplay(kind: PriceKind, v: number, d: Display): number {
  const per = d.perUsd > 0 ? d.perUsd : 1;
  return v / per / (d.units === "metric" ? metricFactor[kind] : 1);
}
export function priceUnit(kind: PriceKind, d: Display): string {
  const sym = currencySymbol(d.currency);
  const per =
    d.units === "metric"
      ? { per_bbl: "m³", per_mmbtu: "GJ", per_mcf: "e³m³", per_boe: "m³OE" }[kind]
      : { per_bbl: "bbl", per_mmbtu: "MMBtu", per_mcf: "mcf", per_boe: "BOE" }[kind];
  return `${sym}/${per}`;
}
/** A price for reading, rounded to cents: "$55/bbl", "CA$616.40/m³". */
export function priceText(kind: PriceKind, vUsd: number, d: Display): string {
  const [sym, per] = priceUnit(kind, d).split("/");
  return `${sym}${n2.format(priceToDisplay(kind, vUsd, d))}/${per}`;
}
/** An axis tick: the number only, abbreviated (1.2K, 3.4M); the unit is named once beside the chart. */
export function tick(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${n1.format(v / 1e6)}M`;
  if (a >= 1e3) return `${n1.format(v / 1e3)}K`;
  // Below 1 (a log axis's lower decades: 0.1, 0.01) show the digits, not "0".
  if (a > 0 && a < 1) return String(Number(v.toPrecision(2)));
  return n0.format(v);
}

export const boe = (v: number) => boeIn(v, current);
export const usd = (v: number) => moneyIn(v, current);
export const oil = (bbl: number) => oilIn(bbl, current);
export const gas = (mcf: number) => gasIn(mcf, current);
export const int = (v: number) => n0.format(v);
export const pct = (v: number) => `${n1.format(v * 100)}%`;
export function kpi(v: number, unit: string): string {
  return unit === "boe" ? boe(v) : unit === "usd" ? usd(v) : int(v);
}
