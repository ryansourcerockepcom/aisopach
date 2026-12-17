// The stored defaults ruling 63 and ruling 65 name: pure so the tests and the book read the same values.
import type { MetricDef, SensitivityVar } from "./analysis.ts";
import type { Adjust } from "./engine.ts";

export interface ScenarioSeed {
  id: string;
  name: string;
  description: string;
  adjust: Adjust;
  builtin: boolean;
}
/** Ruling 63: the five, as editable records. */
export const SCENARIO_SEEDS: ScenarioSeed[] = [
  {
    id: "SC-BASE",
    name: "Base",
    description: "The case as entered.",
    adjust: {},
    builtin: true,
  },
  {
    id: "SC-LOW",
    name: "Low price",
    description: "Benchmarks twenty percent below the deck.",
    adjust: { oilPriceMult: 0.8, gasPriceMult: 0.8 },
    builtin: true,
  },
  {
    id: "SC-HIGH",
    name: "High price",
    description: "Benchmarks twenty percent above the deck.",
    adjust: { oilPriceMult: 1.2, gasPriceMult: 1.2 },
    builtin: true,
  },
  {
    id: "SC-STRESS",
    name: "Stress",
    description:
      "Prices down a quarter, operating cost up fifteen percent, capital up ten.",
    adjust: {
      oilPriceMult: 0.75,
      gasPriceMult: 0.75,
      loeMult: 1.15,
      capexMult: 1.1,
    },
    builtin: true,
  },
  {
    id: "SC-SLIP",
    name: "Development slips six months",
    description: "Undeveloped first production and capital six months later.",
    adjust: { delayMonths: 6 },
    builtin: true,
  },
];
/** Ruling 63: the seven, as editable records. */
export const SENSITIVITY_SEEDS: SensitivityVar[] = [
  {
    key: "oilPriceMult",
    label: "Oil price",
    low: { oilPriceMult: 0.8 },
    high: { oilPriceMult: 1.2 },
    lowLabel: "×0.80",
    highLabel: "×1.20",
  },
  {
    key: "gasPriceMult",
    label: "Gas price",
    low: { gasPriceMult: 0.8 },
    high: { gasPriceMult: 1.2 },
    lowLabel: "×0.80",
    highLabel: "×1.20",
  },
  {
    key: "loeMult",
    label: "Operating cost",
    low: { loeMult: 1.2 },
    high: { loeMult: 0.8 },
    lowLabel: "×1.20",
    highLabel: "×0.80",
  },
  {
    key: "capexMult",
    label: "Capital",
    low: { capexMult: 1.2 },
    high: { capexMult: 0.8 },
    lowLabel: "×1.20",
    highLabel: "×0.80",
  },
  {
    key: "volumeMult",
    label: "Volumes / EUR",
    low: { volumeMult: 0.85 },
    high: { volumeMult: 1.15 },
    lowLabel: "×0.85",
    highLabel: "×1.15",
  },
  {
    key: "declineMult",
    label: "Decline rate (Di)",
    low: { declineMult: 1.2 },
    high: { declineMult: 0.8 },
    lowLabel: "×1.20",
    highLabel: "×0.80",
  },
  {
    key: "delayMonths",
    label: "Development timing",
    low: { delayMonths: 12 },
    high: { delayMonths: 0 },
    lowLabel: "+12 mo",
    highLabel: "+0 mo",
  },
];
const metric = (
  id: string,
  name: string,
  expression: string,
  unit: string,
  decimals: number,
  scope: MetricDef["scope"],
  description: string,
): MetricDef => ({
  id,
  name,
  expression,
  unit,
  decimals,
  scope,
  description,
  builtin: true,
  enabled: true,
});
export const BUILTIN_METRICS: MetricDef[] = [
  metric(
    "M-LOEBOE",
    "LOE per BOE",
    "safediv(loe, netBoe)",
    "$/BOE",
    2,
    "both",
    "Operating cost for every net barrel of oil equivalent over the life.",
  ),
  metric(
    "M-REVBOE",
    "Revenue per BOE",
    "safediv(revenue, netBoe)",
    "$/BOE",
    2,
    "both",
    "Realized revenue for every net barrel of oil equivalent, after differentials.",
  ),
  metric(
    "M-MARGIN",
    "Cash margin",
    "safediv(netCf + capex + aro, revenue) * 100",
    "%",
    1,
    "both",
    "Operating cash as a percentage of revenue, before capital and plugging.",
  ),
  metric(
    "M-PIR",
    "PV-10 per capital dollar",
    "safediv(pv10, capex)",
    "x",
    2,
    "both",
    "Present value at ten percent for every dollar of capital still to spend.",
  ),
  metric(
    "M-CFM",
    "PV-10 to next-twelve-month cash",
    "safediv(pv10, ntmCf)",
    "x",
    2,
    "both",
    "How many years of the next twelve months' cash the value represents.",
  ),
  metric(
    "M-RLI",
    "Reserve life",
    "safediv(netBoe, safediv(ntmCf, safediv(netCf, netBoe)))",
    "yrs",
    1,
    "total",
    "Remaining barrels over the next twelve months' production implied by cash per barrel.",
  ),
  metric(
    "M-OILSHARE",
    "Oil share of volumes",
    "safediv(netOil, netBoe) * 100",
    "%",
    1,
    "both",
    "Net oil as a percentage of net barrels of oil equivalent in the forecast.",
  ),
];
