// The state severance seed (ruling 60). Values are the old app's, unverified, so every state's
// reviewedOn starts null and the settings screen says so (section 5 #20). Nothing is taken from it as law.
import type { StateSeverance } from "./engine.ts";

const st = (
  state: string,
  name: string,
  base: StateSeverance["base"],
  incentives: StateSeverance["incentives"] = {},
): StateSeverance => ({ state, name, reviewedOn: null, base, incentives });

export const STATE_SEVERANCE: Record<string, StateSeverance> = {
  TX: st(
    "TX",
    "Texas",
    {
      oil: 0.046,
      gas: 0.075,
      oilPerBbl: 0.0014375,
      gasPerMcf: 0.000667,
      note: "4.6% oil, 7.5% gas, on market value, plus the regulatory fees PHDWin ships ($0.0014375/bbl, $0.000667/mcf).",
    },
    {
      low_producing_oil: {
        label: "Low-producing oil lease (≤15 bopd; price-triggered credit)",
        oil: 0.023,
        gas: 0.075,
        note: "50% shown; the credit is 25, 50 or 100% by the prior quarter's WTI.",
      },
      low_producing_gas: {
        label: "Low-producing gas well (≤90 mcf/d; price-triggered)",
        oil: 0.046,
        gas: 0.0375,
        note: "50% shown; the credit is 25, 50 or 100% by the prior quarter's Henry Hub.",
      },
      eor: {
        label: "Enhanced oil recovery (approved project, 10 years)",
        oil: 0.023,
        gas: 0.075,
        note: "Half rate on incremental EOR production.",
      },
      high_cost_gas: {
        label: "High-cost gas (tight or deep)",
        oil: 0.046,
        gas: 0,
        note: "Confirm eligibility before using.",
      },
    },
  ),
  OK: st("OK", "Oklahoma", {
    oil: 0.05,
    gas: 0.05,
    note: "5% gross production tax, plus the petroleum excise.",
  }),
  ND: st(
    "ND",
    "North Dakota",
    {
      oil: 0.1,
      gas: 0,
      note: "5% production plus 5% extraction on oil. Gas is per-mcf and immaterial at value.",
    },
    {
      stripper: {
        label: "Stripper well (extraction tax exempt)",
        oil: 0.05,
        gas: 0,
      },
    },
  ),
  LA: st(
    "LA",
    "Louisiana",
    {
      oil: 0.125,
      gas: 0.035,
      note: "12.5% oil. Gas is per-mcf, shown at value equivalent.",
    },
    {
      horizontal: {
        label: "Horizontal well exemption (until payout or 24 months)",
        oil: 0,
        gas: 0,
        note: "Set the case's incentive end month.",
      },
      stripper: { label: "Stripper oil (≤10 bopd)", oil: 0.03125, gas: 0.035 },
      incapable: { label: "Incapable oil (≤25 bopd)", oil: 0.0625, gas: 0.035 },
    },
  ),
  NM: st(
    "NM",
    "New Mexico",
    {
      oil: 0.085,
      gas: 0.087,
      note: "Severance, school, conservation and ad valorem production, blended.",
    },
    {
      stripper: {
        label: "Stripper well (price-triggered)",
        oil: 0.065,
        gas: 0.067,
      },
      eor: {
        label: "Enhanced recovery (severance halved)",
        oil: 0.066,
        gas: 0.087,
      },
    },
  ),
  CO: st(
    "CO",
    "Colorado",
    {
      oil: 0.035,
      gas: 0.035,
      note: "Graduated on net income; 3.5% is a typical effective rate.",
    },
    {
      stripper: {
        label: "Stripper (≤15 bopd, ≤90 mcf/d) exempt",
        oil: 0,
        gas: 0,
      },
    },
  ),
  WY: st(
    "WY",
    "Wyoming",
    {
      oil: 0.06,
      gas: 0.06,
      note: "6% severance; ad valorem is charged separately.",
    },
    {
      stripper: { label: "Stripper (≤10 bopd) reduced", oil: 0.04, gas: 0.06 },
    },
  ),
  KS: st(
    "KS",
    "Kansas",
    { oil: 0.0433, gas: 0.0433, note: "8% less a 3.67% property-tax credit." },
    {
      new_well: {
        label: "New pool or new well, 24-month exemption",
        oil: 0,
        gas: 0,
      },
      stripper: { label: "Stripper exempt", oil: 0, gas: 0 },
    },
  ),
  MT: st(
    "MT",
    "Montana",
    {
      oil: 0.093,
      gas: 0.09,
      note: "Working-interest rates; royalty interests are taxed lower.",
    },
    {
      horizontal_new: {
        label: "New horizontal, first 18 months",
        oil: 0.0076,
        gas: 0.0076,
      },
      stripper: { label: "Stripper", oil: 0.055, gas: 0.09 },
    },
  ),
  UT: st(
    "UT",
    "Utah",
    { oil: 0.045, gas: 0.045, note: "3% then 5% by price; 4.5% blended." },
    {
      stripper: { label: "Stripper exempt", oil: 0, gas: 0 },
    },
  ),
  WV: st(
    "WV",
    "West Virginia",
    { oil: 0.05, gas: 0.05 },
    {
      low_volume: { label: "Low-volume well reduced", oil: 0.025, gas: 0.025 },
    },
  ),
  PA: st("PA", "Pennsylvania", {
    oil: 0,
    gas: 0,
    note: "No severance; a flat per-well impact fee instead. Enter it as overhead.",
  }),
  OH: st("OH", "Ohio", {
    oil: 0.004,
    gas: 0.01,
    note: "Per-unit, shown at value equivalent.",
  }),
  MS: st(
    "MS",
    "Mississippi",
    { oil: 0.06, gas: 0.06 },
    {
      horizontal: {
        label: "Horizontal well (until payout or 30 months)",
        oil: 0.013,
        gas: 0.013,
      },
    },
  ),
  AL: st(
    "AL",
    "Alabama",
    { oil: 0.08, gas: 0.08 },
    {
      low_producing: {
        label: "Low-producing (<25 bopd, <200 mcf/d)",
        oil: 0.06,
        gas: 0.06,
      },
    },
  ),
  AR: st(
    "AR",
    "Arkansas",
    { oil: 0.05, gas: 0.05 },
    {
      marginal_oil: { label: "Marginal oil (≤10 bopd)", oil: 0.04, gas: 0.05 },
      new_gas: {
        label: "New-discovery or high-cost gas",
        oil: 0.05,
        gas: 0.015,
      },
    },
  ),
  MI: st(
    "MI",
    "Michigan",
    { oil: 0.066, gas: 0.05 },
    {
      stripper: { label: "Stripper or marginal", oil: 0.04, gas: 0.04 },
    },
  ),
  CA: st("CA", "California", {
    oil: 0.005,
    gas: 0.005,
    note: "No severance; a small per-barrel assessment.",
  }),
  AK: st("AK", "Alaska", {
    oil: 0.35,
    gas: 0.35,
    note: "Production tax on net value; do not rely on this default.",
  }),
  // The rest of the 33 states PHDWin ships, from NCSL's table of taxes on oil and gas production (unverified).
  AZ: st("AZ", "Arizona", { oil: 0.03125, gas: 0.03125, note: "Transaction privilege tax, 3.125% of production." }),
  FL: st("FL", "Florida", { oil: 0.08, gas: 0, gasPerMcf: 0.219, note: "8% on oil; gas by the cents-per-mcf rate set each year." }, {
    small_well: { label: "Small well oil (under 100 bopd)", oil: 0.05, gas: 0 },
    escaped: { label: "Escaped oil", oil: 0.125, gas: 0 },
  }),
  ID: st("ID", "Idaho", { oil: 0.025, gas: 0.025, note: "2.5% of gross income." }),
  IL: st("IL", "Illinois", { oil: 0.03, gas: 0.06, local: 0.001, note: "3% first 24 months, up to 6%; plus a 0.1% production assessment." }),
  IN: st("IN", "Indiana", { oil: 0.01, gas: 0.01, note: "Greater of 1% of value, $0.24/bbl or $0.03/mcf; 1% used." }),
  KY: st("KY", "Kentucky", { oil: 0.045, gas: 0.045 }),
  MO: st("MO", "Missouri", { oil: 0, gas: 0, note: "No state severance tax." }),
  NE: st("NE", "Nebraska", { oil: 0.03, gas: 0.03, local: 0.003, note: "3%, plus a 0.3% conservation tax." }, {
    stripper: { label: "Stripper oil", oil: 0.02, gas: 0.03 },
  }),
  NV: st("NV", "Nevada", { oil: 0, gas: 0, oilPerBbl: 0.2, gasPerMcf: 0.004, note: "Conservation fee only: up to $0.20 a barrel or 50 mcf." }),
  NY: st("NY", "New York", { oil: 0, gas: 0, note: "Annual flat fees by volume, not a rate; enter them as costs." }),
  OR: st("OR", "Oregon", { oil: 0.06, gas: 0.06 }),
  SD: st("SD", "South Dakota", { oil: 0.045, gas: 0.045, local: 0.0024, note: "4.5%, plus a 2.4-mill conservation tax." }),
  TN: st("TN", "Tennessee", { oil: 0.03, gas: 0.03 }),
  VA: st("VA", "Virginia", { oil: 0, gas: 0.01, local: 0.01, note: "Local gas severance 1% plus 1% for roads; localities may add 1% more." }),
};
