// The AIsopach project workbook: our own documented file layout for bringing a whole project in from Excel or CSV,
// and for writing one out. It is defined here, by AIsopach, around the app's own project model (workbench.ts), and
// nowhere else: someone moving from another program fills it from that program's ordinary reports and exports
// (well lists, production, forecasts, ownership, prices, costs), or from any spreadsheet of their own.
//
// One table spec drives everything: the blank template, the Read me sheet, the written guide
// (docs/forecast/PROJECT-WORKBOOK.md, checked by a test), the export and the import (exchangeread.ts).
// Sheets that belong to a well carry well_id, api and well_name to say which well a row is for (any one is enough),
// and, where a well can have versions of its inputs, a version column (blank for the well's own inputs).
//
// Units are fixed and named in the headers (bbl, mcf, $, months), with a few unit columns where other programs'
// reports differ: forecast rates per day or per month, declines nominal or effective (secant or tangent), GOR in
// mcf/bbl or scf/bbl, and investment amounts in $, $K or $MM. Percent columns (_pct) take percents (4.6 for 4.6%);
// interests (wi, nri) take decimals (0.375).

import type { ArpsParams, Segment, SegmentedStream, SeveranceRates, Trend } from "./engine/engine.ts";
import { RESOURCE_CATEGORIES } from "./engine/engine.ts";
import { PROJECT_KINDS } from "./engine/analysis.ts";
import { PRODUCT_TYPES } from "./canada.ts";
import { WELL_STATUSES } from "./casedata.ts";
import { LINK_KINDS, type RiskNode } from "./prospects.ts";
import { ECON_SECTION, SECTION_FIELDS, type Section, viewWell } from "./qualifiers.ts";
import { csvLine } from "./projcsv.ts";
import { type XCell, type XSheet, xlsx, zip } from "./xlsx.ts";
import type { Book, WellCase, WellEcon } from "./workbench.ts";

export const FORMAT_NAME = "AIsopach project workbook";
export const FORMAT_VERSION = 1;

// ---------- columns ----------

export type Kind =
  | "text"
  | "num"
  | "int"
  /** A decimal fraction 0 to 1 (an interest or a chance). */
  | "dec"
  /** A percent in the file, a fraction in the project: 4.6 ↔ 0.046. */
  | "pct"
  | "month"
  | "date"
  /** "2027" (a year) or "2027-03" (a month), for price deck points. */
  | "period"
  | "bool"
  | "enum"
  /** Numbers separated by semicolons. */
  | "list"
  /** Percents separated by semicolons (fractions in the project). */
  | "plist"
  /** Names separated by semicolons. */
  | "names";

export interface Col {
  h: string;
  kind: Kind;
  help: string;
  opts?: readonly string[];
  /** The column must be there and filled. */
  req?: boolean;
  /** An example value for the template. */
  ex?: string | number;
  /** Other spellings an enum column also reads, lower case: "bbl/d" → "per_day". */
  aliases?: Record<string, string>;
}

const c = (h: string, kind: Kind, help: string, extra: Partial<Col> = {}): Col => ({ h, kind, help, ...extra });

/** Which well a row is for: any one of these is enough (matched in this order). */
export const KEY_COLS: Col[] = [
  c("well_id", "text", "The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead.", { ex: "W-001" }),
  c("api", "text", "API / UWI number.", { ex: "42-329-41001" }),
  c("well_name", "text", "Well name, as on the Wells sheet.", { ex: "HENSLEY 1H" }),
];
export const VERSION_COL = c("version", "text", "Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet.");

// ---------- terms kept by name (Project sheet, Well terms, areas, market over time) ----------

export interface Term {
  term: string;
  key: string;
  kind: Kind;
  help: string;
  opts?: readonly string[];
}

/** Market terms: differentials, yields, fees and tax rates (Market in the engine). */
export const MARKET_TERMS: Term[] = [
  { term: "oil_differential", key: "oil_diff", kind: "num", help: "Added to the oil price, $/bbl (negative for a discount)." },
  { term: "gas_differential", key: "gas_diff", kind: "num", help: "Added to the gas price, $/MMBtu (negative for a discount)." },
  { term: "btu_factor", key: "btu_factor", kind: "num", help: "Gas heating value, MMBtu per mcf." },
  { term: "ngl_price_pct_of_oil", key: "ngl_pct_wti", kind: "pct", help: "NGL price as a percent of the oil price." },
  { term: "ngl_yield_bbl_per_mmcf", key: "ngl_yield_bbl_per_mmcf", kind: "num", help: "NGL made per MMcf of gas, bbl." },
  { term: "gathering_per_mcf", key: "gathering_per_mcf", kind: "num", help: "Gas gathering and transport, $/mcf." },
  { term: "transport_per_bbl", key: "transport_per_bbl", kind: "num", help: "Oil transport, $/bbl." },
  { term: "severance_oil_pct", key: "sev_tax_oil_pct", kind: "pct", help: "Oil severance (production) tax, percent of revenue." },
  { term: "severance_gas_pct", key: "sev_tax_gas_pct", kind: "pct", help: "Gas severance tax, percent of revenue." },
  { term: "severance_ngl_pct", key: "sev_tax_ngl_pct", kind: "pct", help: "NGL severance tax, percent of revenue (blank: the oil rate)." },
  { term: "ad_valorem_pct", key: "ad_val_pct", kind: "pct", help: "Ad valorem tax, percent of revenue." },
  { term: "water_disposal_per_bbl", key: "water_disposal_per_bbl", kind: "num", help: "Water disposal, $/bbl of water." },
  { term: "shrink_pct", key: "shrink_pct", kind: "pct", help: "Gas shrinkage: percent of wellhead gas used as fuel, flared or taken out in processing." },
  { term: "processing_per_mcf", key: "processing_per_mcf", kind: "num", help: "Gas processing fee, $/wellhead mcf." },
  { term: "pop_pct", key: "pop_pct", kind: "pct", help: "Percent of proceeds: your share of residue gas and NGL value (blank: 100)." },
  { term: "ngl_transport_frac_per_bbl", key: "ngl_tf_per_bbl", kind: "num", help: "NGL transport and fractionation, $/bbl." },
];

/** The economic limit (EconLimit in the engine). */
export const LIMIT_TERMS: Term[] = [
  { term: "limit_mode", key: "mode", kind: "enum", opts: ["cashflow", "rate", "both", "none"], help: "What ends a well: its cash flow, a minimum rate, either, or nothing." },
  { term: "limit_loss_allowed_per_month", key: "lossUsd", kind: "num", help: "Operating loss allowed a month before the limit, $." },
  { term: "limit_months_in_a_row", key: "consecutiveMonths", kind: "int", help: "Months in a row below the limit before the well ends." },
  { term: "limit_min_boe_per_day", key: "minRateBoePerDay", kind: "num", help: "Minimum gross rate, BOE a day." },
  { term: "limit_min_oil_per_day", key: "minOilPerDay", kind: "num", help: "Minimum gross oil rate, bbl a day." },
  { term: "limit_min_gas_per_day", key: "minGasPerDay", kind: "num", help: "Minimum gross gas rate, mcf a day." },
  { term: "limit_max_life_months", key: "maxLifeMonths", kind: "int", help: "Longest life, months from the first forecast month." },
  { term: "limit_min_life_months", key: "minLifeMonths", kind: "int", help: "The limit is not tested before this many months." },
  { term: "limit_exclude_overhead", key: "excludeOverhead", kind: "bool", help: "Leave overhead out of the cash flow the limit tests." },
  { term: "limit_cut", key: "cut", kind: "enum", opts: ["first", "last", "max"], help: "first: end at the first losing run; last: run to the last month that clears; max: stop where cumulative cash flow peaks." },
  { term: "limit_stop_month", key: "stopMonth", kind: "month", help: "The well stops this month whatever its cash flow." },
];

const BASIS = ["nri", "wi", "gross"] as const;
/** Which interest taxes and costs are figured on (Streams in the engine). */
export const STREAM_TERMS: Term[] = [
  { term: "taxes_on", key: "tax", kind: "enum", opts: BASIS, help: "Severance taxes figured on the revenue interest (nri), the working interest (wi) or 8/8 (gross)." },
  { term: "ad_valorem_on", key: "adVal", kind: "enum", opts: BASIS, help: "Ad valorem tax figured on nri, wi or gross." },
  { term: "opex_on", key: "opex", kind: "enum", opts: BASIS, help: "Operating costs figured on nri, wi or gross." },
  { term: "capex_on", key: "capex", kind: "enum", opts: BASIS, help: "Capital figured on nri, wi or gross." },
];

/** Income tax for one well (IncomeTaxParams in the engine). */
export const INCOME_TAX_TERMS: Term[] = [
  { term: "income_tax", key: "enabled", kind: "bool", help: "Run income tax for this well." },
  { term: "federal_rate_pct", key: "federalRate", kind: "pct", help: "Federal income tax rate." },
  { term: "state_rate_pct", key: "stateRate", kind: "pct", help: "State income tax rate." },
  { term: "idc_pct", key: "idcPct", kind: "pct", help: "Intangible share of drilling cost." },
  { term: "idc_expensed_pct", key: "idcExpensePct", kind: "pct", help: "Share of IDC expensed in the year spent." },
  { term: "tangible_method", key: "tangibleMethod", kind: "enum", opts: ["macrs7", "uop"], help: "Tangible depreciation: 7-year MACRS or units of production." },
  { term: "depletion_method", key: "depletionMethod", kind: "enum", opts: ["cost", "percentage", "greater"], help: "Depletion: cost, percentage, or the greater of the two." },
  { term: "pct_depletion_rate_pct", key: "percentageDepletionRate", kind: "pct", help: "Percentage depletion rate." },
  { term: "pct_depletion_cap_pct", key: "percentageDepletionNetIncomeCap", kind: "pct", help: "Percentage depletion cap, percent of net income." },
  { term: "leasehold_cost", key: "leaseholdCostUsd", kind: "num", help: "Leasehold cost for cost depletion, $." },
  { term: "loss_carryforward", key: "lossCarryforward", kind: "bool", help: "Carry losses forward." },
  { term: "severance_deductible", key: "severanceDeductible", kind: "bool", help: "Severance tax is deductible." },
];

/** Well terms: a well's own market terms, limit, streams and income tax, over the project's. */
export const WELL_TERM_GROUPS: { group: "market" | "econLimit" | "streams" | "tax"; terms: Term[]; section: Section }[] = [
  { group: "market", terms: MARKET_TERMS, section: "prices" },
  { group: "econLimit", terms: LIMIT_TERMS, section: "costs" },
  { group: "streams", terms: STREAM_TERMS, section: "costs" },
  { group: "tax", terms: INCOME_TAX_TERMS, section: "costs" },
];

/** The Project sheet's keys (besides market, limit and streams terms, which it also takes). */
export const PROJECT_KEYS: Term[] = [
  { term: "format", key: "", kind: "text", help: `"${FORMAT_NAME}". Optional on import.` },
  { term: "format_version", key: "", kind: "int", help: `${FORMAT_VERSION}. Optional on import.` },
  { term: "project_name", key: "", kind: "text", help: "The project's name." },
  { term: "effective_month", key: "asOf", kind: "month", help: "Effective date, YYYY-MM: the forecast starts the month after. Required." },
  { term: "reporting", key: "mode", kind: "enum", opts: ["prms", "sec"], help: "Reporting basis: SPE-PRMS or SEC." },
  { term: "oil_price", key: "wti", kind: "num", help: "Flat oil price, $/bbl (used when no price deck is active)." },
  { term: "gas_price", key: "hh", kind: "num", help: "Flat gas price, $/MMBtu." },
  { term: "sec_average_prices", key: "secPrices", kind: "bool", help: "The flat prices are the SEC twelve-month first-day-of-month averages." },
  { term: "price_deck", key: "deckId", kind: "text", help: "The price deck the project runs on (deck_id or deck name from Price decks); blank for the flat prices." },
  { term: "cost_escalation_pct", key: "costEscPct", kind: "pct", help: "Operating cost escalation a year." },
  { term: "capital_escalation_pct", key: "capexEscPct", kind: "pct", help: "Capital escalation a year (blank: the cost escalation)." },
  { term: "escalation_start", key: "escStart", kind: "month", help: "Escalation starts this month (blank: the first forecast month)." },
  { term: "volumes", key: "conventions.volumes", kind: "enum", opts: ["midpoint", "calendar"], help: "midpoint: rate at mid-month times the month's days; calendar: the rate integrated over calendar days." },
  { term: "discounting", key: "conventions.discount", kind: "enum", opts: ["midMonth", "endMonth", "continuous"], help: "How cash is discounted." },
  { term: "discount_date", key: "conventions.discountDate", kind: "date", help: "Discount to this date, YYYY-MM-DD (blank: the first forecast day)." },
  { term: "pw_rates_pct", key: "pwRates", kind: "plist", help: "Extra present worth rates shown on reports, percents separated by semicolons (10;15;20)." },
  { term: "country", key: "jurisdiction.country", kind: "text", help: "Where the project is (new wells start here)." },
  { term: "state_or_province", key: "jurisdiction.state", kind: "text", help: "State or province code for new wells." },
  { term: "version_names", key: "qualifiers.names", kind: "names", help: "Every version (qualifier) name in the project, semicolon separated, in order." },
  { term: "use_forecast", key: "qualifiers.use.forecast", kind: "names", help: "Versions the forecast runs on, tried in order (blank: the wells' own inputs)." },
  { term: "use_ownership", key: "qualifiers.use.ownership", kind: "names", help: "Versions the interests run on, tried in order." },
  { term: "use_costs", key: "qualifiers.use.costs", kind: "names", help: "Versions the costs run on, tried in order." },
  { term: "use_prices", key: "qualifiers.use.prices", kind: "names", help: "Versions the prices and market terms run on, tried in order." },
  { term: "active_scenario", key: "@scenarioId", kind: "text", help: "The scenario the project runs on (scenario_id or name from Scenarios; blank: Default)." },
  { term: "min_irr_pct", key: "hurdles.minIrr", kind: "pct", help: "Case selection hurdle: minimum return." },
  { term: "min_pv_ratio", key: "hurdles.minPvRatio", kind: "num", help: "Case selection hurdle: minimum PV10 / capital." },
  { term: "max_payout_years", key: "hurdles.maxPayoutYears", kind: "num", help: "Case selection hurdle: longest payout, years." },
  { term: "min_pv10", key: "hurdles.minPv10", kind: "num", help: "Case selection hurdle: minimum PV10, $." },
  { term: "id_codes", key: "idCodes", kind: "names", help: "The ID codes wells carry (semicolon separated; blank: the standard list)." },
  { term: "reservoirs", key: "reservoirs", kind: "names", help: "The project's reservoirs (formations) list." },
  { term: "subcategories", key: "subcategories", kind: "names", help: "The subcategories offered." },
  { term: "schedule_name", key: "@schedule.name", kind: "text", help: "Drilling schedule: its name (the wells, in order, are on Drilling order)." },
  { term: "schedule_rigs", key: "@schedule.rigs", kind: "int", help: "Drilling schedule: rigs." },
  { term: "schedule_first_spud", key: "@schedule.firstSpud", kind: "date", help: "Drilling schedule: the first spud, YYYY-MM-DD." },
  { term: "schedule_days_per_well", key: "@schedule.daysPerWell", kind: "num", help: "Drilling schedule: rig days a well, spud to rig release." },
  { term: "schedule_spud_to_first_prod_days", key: "@schedule.spudToFirstProdDays", kind: "num", help: "Drilling schedule: days from spud to first production." },
  { term: "ni51", key: "ni51", kind: "bool", help: "Report under NI 51-101 (Canada)." },
  { term: "canada_cad_per_usd", key: "canada.cadPerUsd", kind: "num", help: "Canada: Canadian dollars per US dollar, for Crown royalties." },
  { term: "canada_price_escalation_pct", key: "canada.priceEscPct", kind: "pct", help: "Canada: NI 51-101 forecast case price escalation a year." },
  { term: "canada_cost_escalation_pct", key: "canada.costEscPct", kind: "pct", help: "Canada: forecast case cost escalation a year." },
  { term: "canada_federal_tax_pct", key: "canada.federalTaxPct", kind: "pct", help: "Canada: federal corporate income tax rate." },
  { term: "canada_provincial_tax_pct_ab", key: "canada.provincialTaxPct.AB", kind: "pct", help: "Canada: Alberta corporate income tax rate." },
  { term: "canada_provincial_tax_pct_bc", key: "canada.provincialTaxPct.BC", kind: "pct", help: "Canada: British Columbia corporate income tax rate." },
  { term: "canada_provincial_tax_pct_sk", key: "canada.provincialTaxPct.SK", kind: "pct", help: "Canada: Saskatchewan corporate income tax rate." },
  { term: "canada_provincial_tax_pct_other", key: "canada.provincialTaxPct.other", kind: "pct", help: "Canada: other provinces' corporate income tax rate." },
  { term: "canada_cde_share_pct", key: "canada.cdeShare", kind: "pct", help: "Canada: share of capital that is Canadian development expense." },
  { term: "canada_pool_cee", key: "canada.openingPools.cee", kind: "num", help: "Canada: opening CEE pool, C$." },
  { term: "canada_pool_cde", key: "canada.openingPools.cde", kind: "num", help: "Canada: opening CDE pool, C$." },
  { term: "canada_pool_cogpe", key: "canada.openingPools.cogpe", kind: "num", help: "Canada: opening COGPE pool, C$." },
  { term: "canada_pool_ucc41", key: "canada.openingPools.ucc41", kind: "num", help: "Canada: opening Class 41 UCC, C$." },
  { term: "canada_sk_incentive_rate_pct", key: "canada.sk.incentiveRate", kind: "pct", help: "Saskatchewan: incentive royalty rate." },
  { term: "canada_sk_incentive_m3", key: "canada.sk.incentiveM3", kind: "num", help: "Saskatchewan: incentive volume, m3." },
  { term: "canada_sk_min_rate_pct", key: "canada.sk.minRate", kind: "pct", help: "Saskatchewan: lowest royalty rate." },
  { term: "canada_sk_max_rate_pct", key: "canada.sk.maxRate", kind: "pct", help: "Saskatchewan: highest royalty rate." },
  { term: "canada_sk_low_price_cad_m3", key: "canada.sk.lowPriceCadM3", kind: "num", help: "Saskatchewan: price at the lowest rate, C$/m3." },
  { term: "canada_sk_high_price_cad_m3", key: "canada.sk.highPriceCadM3", kind: "num", help: "Saskatchewan: price at the highest rate, C$/m3." },
];

// ---------- the Wells sheet: columns by path into the well ----------

export interface WellCol extends Col {
  /** Where the value lives on the well: "nri", "econ.npi.pct", "meta.bookedMonth". */
  p: string;
}
const w = (h: string, p: string, kind: Kind, help: string, extra: Partial<Col> = {}): WellCol => ({ h, p, kind, help, ...extra });
const METHODS = ["fit", "manual", "segments", "ratio"] as const;

export const WELL_COLS: WellCol[] = [
  w("lease", "lease", "text", "Lease or unit name (wells with the same lease are grouped; see Leases)."),
  w("field", "field", "text", "Field name."),
  w("operator", "operator", "text", "Operator."),
  w("county", "county", "text", "County or parish."),
  w("state", "state", "text", "State or province code (TX, NM, AB)."),
  w("country", "country", "text", "Country."),
  w("basin", "basin", "text", "Basin."),
  w("formation", "formation", "text", "Producing formation or landing zone."),
  w("lateral_ft", "lateralFt", "num", "Completed lateral length, ft."),
  w("surface_lat", "lat", "num", "Surface latitude, WGS84 decimal degrees."),
  w("surface_lon", "lon", "num", "Surface longitude, WGS84 decimal degrees (negative west)."),
  w("bottom_lat", "bhLat", "num", "Bottom-hole latitude, WGS84."),
  w("bottom_lon", "bhLon", "num", "Bottom-hole longitude, WGS84."),
  w("category", "category", "enum", "Reserve or resource category.", { opts: RESOURCE_CATEGORIES, ex: "PDP" }),
  w("subcategory", "subcategory", "text", "Your own subcategory under the category."),
  w("major_phase", "majorPhase", "enum", "Main product (blank: from the forecast).", { opts: ["oil", "gas"] }),
  w("booked_month", "meta.bookedMonth", "month", "Month an undeveloped location was first booked as proved (SEC five-year rule)."),
  w("development_month", "meta.developmentMonth", "month", "Development month (blank: first capital, else first production)."),
  w("chance_of_development", "meta.chanceOfDevelopment", "dec", "PRMS chance of development, 0 to 1."),
  w("chance_of_discovery", "meta.chanceOfDiscovery", "dec", "PRMS chance of discovery, 0 to 1 (prospective resources)."),
  w("maturity_subclass", "meta.subclass", "text", "PRMS project maturity subclass."),
  w("notes", "notes", "text", "Your notes on the well."),
  // ownership
  w("interest", "interest", "enum", "What is owned: working interest (wi), mineral or royalty (royalty), or overriding royalty (orri).", { opts: ["wi", "royalty", "orri"], ex: "wi", aliases: { "working interest": "wi", working: "wi", royalty_interest: "royalty", "royalty interest": "royalty", mineral: "royalty", ri: "royalty", "overriding royalty": "orri", override: "orri" } }),
  w("deductions", "deductions", "enum", "Royalty and ORRI only: bears post-production costs, or free of them.", { opts: ["bears", "free"] }),
  w("net_acres", "netAcres", "num", "Net mineral or royalty acres."),
  w("wi", "wi", "dec", "Working interest, a decimal (0.5). 0 for a royalty or ORRI.", { ex: 0.5 }),
  w("nri", "nri", "dec", "Net revenue interest, a decimal (0.375); the oil interest when gas and NGL differ.", { ex: 0.375 }),
  w("nri_gas", "nriGas", "dec", "Gas revenue interest when it differs from nri."),
  w("nri_ngl", "nriNgl", "dec", "NGL revenue interest when it differs from nri."),
  w("lease_nri", "leaseNri", "dec", "The lease's revenue interest (8/8), to check nri against wi × lease NRI."),
  w("lease_end", "leaseEnd", "month", "Month the lease ends: an ORRI's revenue stops there."),
  w("npi_pct", "econ.npi.pct", "pct", "A net profits interest this working interest pays, percent of profit."),
  w("npi_recovers_capital", "econ.npi.recoverCapex", "bool", "The net profits interest is paid only once capital is recovered too."),
  w("npi_from", "econ.npi.from", "month", "The net profits interest starts this month."),
  // forecast
  w("oil_method", "forecast.oil", "enum", "How oil is forecast: fit to history, manual (by hand, see Forecast), segments (see Forecast). Blank: fit, or the type curve with no history.", { opts: METHODS }),
  w("gas_method", "forecast.gas", "enum", "How gas is forecast; ratio: from oil by the GOR on Ratios.", { opts: METHODS }),
  w("water_method", "forecast.water", "enum", "How water is forecast; ratio: from oil by the WOR on Ratios. Blank: no water forecast set.", { opts: METHODS }),
  w("fit_form", "forecast.form", "enum", "Force the fitted decline shape (blank: the fit chooses).", { opts: ["exponential", "hyperbolic", "harmonic"] }),
  w("fit_from", "forecast.fitFrom", "month", "Fit only from this month on."),
  w("first_prod_month", "startMonth", "month", "First production month for a well with no history (an undeveloped location)."),
  w("type_curve_name", "typeCurveName", "text", "The type curve's name, for reference."),
  w("type_curve_factor", "typeCurveFactor", "num", "Share of the type curve's volumes this well makes (1 = all)."),
  w("case_multiplier", "econ.multipliers.case", "num", "Case multiplier (2 for two identical wells)."),
  w("oil_multiplier", "econ.multipliers.oil", "num", "Oil volume multiplier."),
  w("gas_multiplier", "econ.multipliers.gas", "num", "Gas volume multiplier."),
  w("water_multiplier", "econ.multipliers.water", "num", "Water volume multiplier."),
  // costs
  w("loe_per_month", "loeFixed", "num", "Fixed operating cost, $ a month, 8/8. Blank: 0.", { ex: 6500 }),
  w("loe_per_boe", "loeVarBoe", "num", "Variable operating cost, $ per gross BOE. Blank: 0.", { ex: 4 }),
  w("loe_per_bbl_oil", "econ.loeOilBbl", "num", "Variable operating cost, $ per gross bbl of oil."),
  w("loe_per_mcf_gas", "econ.loeGasMcf", "num", "Variable operating cost, $ per gross mcf of gas."),
  w("overhead_per_month", "econ.overheadPerMonth", "num", "Overhead, $ a month."),
  w("plugging_cost", "econ.aroUsd", "num", "Plugging and abandonment, $ 8/8, charged when the well stops."),
  w("salvage_value", "econ.salvageUsd", "num", "Salvage, $ 8/8, credited when the well stops."),
  w("capital_escalation_pct", "econ.capexEscPct", "pct", "This well's capital escalation a year (blank: the project's)."),
  w("escalation_start", "econ.escStart", "month", "This well's escalation start (blank: the project's)."),
  // prices and taxes
  w("price_deck", "econ.deckId", "text", "A price deck for this well other than the project's (deck_id or deck name)."),
  w("differential_area", "econ.areaId", "text", "The differential area this well takes (area_id or name; none for no area; blank: the first that matches)."),
  w("tax_model", "econ.taxModelId", "text", "A tax model from Tax models (model_id or name) in place of a state's rates."),
  w("severance_state", "econ.severance.state", "text", "Severance from this state's table (TX, NM, OK…) instead of the project's rates."),
  w("severance_incentive", "econ.severance.incentive", "text", "A state incentive's id (for example a high-cost gas exemption)."),
  w("severance_incentive_until", "econ.severance.until", "month", "The incentive runs to this month."),
  // reports
  w("report_skip", "report.skip", "bool", "Leave this well out of every report."),
  w("report_no_volumes", "report.noVolumes", "bool", "Show no volumes for this well on reports."),
  w("report_no_cash", "report.noCash", "bool", "Show no money for this well on reports."),
  w("report_gross_out_of_totals", "report.grossOutOfTotals", "bool", "Keep its gross volumes out of report totals."),
  // location as given
  w("location_system", "location.system", "text", "The coordinate system location_x and location_y are in: an EPSG code (EPSG:4267 NAD27 lat/long, EPSG:32039 Texas Central…) or custom."),
  w("location_custom", "location.custom", "text", "A proj4 or WKT definition when location_system is custom."),
  w("location_x", "location.x", "num", "Surface x (easting or longitude) in location_system."),
  w("location_y", "location.y", "num", "Surface y (northing or latitude) in location_system."),
  w("location_bh_x", "location.bhX", "num", "Bottom-hole x in location_system."),
  w("location_bh_y", "location.bhY", "num", "Bottom-hole y in location_system."),
  w("legal_system", "location.legalSystem", "enum", "The legal description's system.", { opts: ["PLSS", "DLS", "NTS", "Texas", "Offshore", "Other"] }),
  w("legal_description", "location.legal", "text", "Legal description (section, township, range; abstract and survey…)."),
  w("ground_elevation_ft", "location.elevationFt", "num", "Ground elevation, ft."),
  // wellbore
  w("well_number", "wellbore.wellNumber", "text", "Well number."),
  w("well_status", "wellbore.status", "text", `Well status (${WELL_STATUSES.join(", ")}, or your own).`),
  w("spud_date", "wellbore.spudDate", "date", "Spud date."),
  w("completion_date", "wellbore.completionDate", "date", "Completion date."),
  w("first_prod_date", "wellbore.firstProdDate", "date", "First production date."),
  w("total_depth_ft", "wellbore.totalDepthFt", "num", "Total (measured) depth, ft."),
  w("tvd_ft", "wellbore.tvdFt", "num", "True vertical depth, ft."),
  w("kb_elevation_ft", "wellbore.elevationFt", "num", "Wellbore elevation, ft."),
  w("perf_top_ft", "wellbore.perfTopFt", "num", "Top perforation, ft."),
  w("perf_bottom_ft", "wellbore.perfBottomFt", "num", "Bottom perforation, ft."),
  w("stages", "wellbore.stages", "num", "Frac stages."),
  w("proppant_lbs", "wellbore.proppantLbs", "num", "Proppant, lb."),
  w("frac_fluid_bbl", "wellbore.fluidBbl", "num", "Frac fluid, bbl."),
  // behind-pipe zone
  w("zone_above", "zone.parentId", "text", "Behind-pipe zone: the well of the zone above (well_id, api or name); this zone starts when that one stops."),
  w("zone_start", "zone.start", "enum", "Behind-pipe zone: start after the zone above stops (after, the default) or on a date.", { opts: ["after", "date"] }),
  w("zone_start_month", "zone.month", "month", "Behind-pipe zone: the start month for a date start."),
  w("zone_delay_months", "zone.delayMonths", "num", "Behind-pipe zone: months from the zone above stopping to first production here."),
  w("zone_recompletion_cost", "zone.recompleteUsd", "num", "Behind-pipe zone: recompletion cost, $ 8/8."),
  // Canada
  w("canada_province", "canada.province", "enum", "Canadian Crown royalty: the province (AB, BC, SK or other).", { opts: ["AB", "BC", "SK", "other"] }),
  w("crown_share", "canada.crownShare", "dec", "Canadian Crown royalty: share of the interest on Crown land, 0 to 1."),
  w("product_type", "canada.productType", "enum", "NI 51-101 product type.", { opts: PRODUCT_TYPES }),
  w("tvd_m", "canada.tvdM", "num", "Canadian Crown royalty (C*): true vertical depth, m."),
  w("tll_m", "canada.tllM", "num", "Canadian Crown royalty (C*): total lateral length, m."),
  w("proppant_t", "canada.proppantT", "num", "Canadian Crown royalty (C*): proppant placed, tonnes."),
  w("prior_revenue_cad", "canada.priorRevenueCad", "num", "Canadian Crown royalty (C*): revenue already earned before the effective date, C$."),
  // prospects and child cases
  w("dev_project", "prospect.projectId", "text", "Prospect: the development project it starts from (project_id or name from Development projects)."),
  w("dev_offset_days", "prospect.offsetDays", "num", "Prospect: days after the project start that this case starts."),
  w("parent_well", "parent.id", "text", "Child (incremental) case: its parent well (well_id, api or name)."),
  w("parent_linked", "parent.linked", "names", `Child case: the data kept linked to the parent, semicolon separated (${LINK_KINDS.map((k) => k[0]).join(", ")}).`),
];

const SECTION_OF_FIELD = new Map<string, Section>();
for (const [s, keys] of Object.entries(SECTION_FIELDS) as [Section, string[]][]) for (const k of keys) SECTION_OF_FIELD.set(k, s);

/** The version section a well path belongs to (null: the well's facts, outside every section). */
export function sectionOfPath(p: string): Section | null {
  const [head, next] = p.split(".");
  if (head === "econ") return ECON_SECTION[next as keyof WellEcon] ?? null;
  return SECTION_OF_FIELD.get(head ?? "") ?? null;
}

export function getPath(o: unknown, p: string): unknown {
  let x = o;
  for (const k of p.split(".")) {
    if (x == null || typeof x !== "object") return undefined;
    x = (x as Record<string, unknown>)[k];
  }
  return x;
}
export function setPath(o: Record<string, unknown>, p: string, v: unknown): void {
  const ks = p.split(".");
  let x = o;
  for (const k of ks.slice(0, -1)) {
    if (x[k] == null || typeof x[k] !== "object") x[k] = {};
    x = x[k] as Record<string, unknown>;
  }
  x[ks[ks.length - 1]!] = v;
}

// ---------- the sheets ----------

export interface SheetSpec {
  name: string;
  what: string;
  cols: Col[];
  /** Rows belong to a well (the key columns come first). */
  perWell?: boolean;
  /** A version column follows the key columns. */
  versioned?: boolean;
  /** The version section this sheet's rows belong to. */
  section?: Section;
}

const FORECAST_COLS: Col[] = [
  c("stream", "enum", "oil, gas or water.", { opts: ["oil", "gas", "water"], req: true, ex: "oil" }),
  c("set", "enum", "segments: one row per segment, in order. by_hand: the decline set by hand (one row, kind arps). type_curve: the type curve an undeveloped well uses (one arps row each for oil and gas). Blank: by_hand when the stream's method is manual, else segments.", { opts: ["segments", "by_hand", "type_curve"] }),
  c("step", "int", "Segment order, 1, 2, 3 (blank: the order of the rows)."),
  c("kind", "enum", "arps (hyperbolic, exponential or harmonic), flat, ramp (qi to q_end over months), linear (qi plus slope a month), sedm (stretched exponential), duong, table (one rate a month).", { opts: ["arps", "flat", "ramp", "linear", "sedm", "duong", "table"], ex: "arps" }),
  c("months", "num", "Segment length, months (blank on the last segment: to the end).", { ex: 24 }),
  c("qi", "num", "Starting rate, bbl or mcf per day (or per month, see rate_unit). Blank on a later segment: where the one before ended.", { ex: 650 }),
  c("q_end", "num", "Ramp only: the rate at the end of the segment."),
  c("rate_unit", "enum", "per_day (default) or per_month, for qi, q_end, slope and rates.", { opts: ["per_day", "per_month"], aliases: { "bbl/d": "per_day", "mcf/d": "per_day", "/d": "per_day", "per day": "per_day", daily: "per_day", "bbl/mo": "per_month", "mcf/mo": "per_month", "/mo": "per_month", "per month": "per_month", monthly: "per_month" } }),
  c("di", "num", "Initial decline, percent a year (see decline_type).", { ex: 65 }),
  c("b", "num", "Arps b exponent (0 exponential, 1 harmonic).", { ex: 1 }),
  c("dmin", "num", "Terminal (minimum) decline, percent a year; the curve turns exponential there.", { ex: 7 }),
  c("decline_type", "enum", "nominal (default): the instantaneous rate a year. secant: effective, the drop over the first year (1 - q1/qi). tangent: effective, 1 - exp(-nominal).", { opts: ["nominal", "secant", "tangent"], aliases: { nom: "nominal", "nominal annual": "nominal", effective: "secant", "secant effective": "secant", "effective secant": "secant", "tangent effective": "tangent", "effective tangent": "tangent" } }),
  c("form", "enum", "Force the Arps shape (blank: from b).", { opts: ["exponential", "hyperbolic", "harmonic"] }),
  c("slope", "num", "Linear only: change in rate a month."),
  c("tau", "num", "SEDM only: tau, months."),
  c("n", "num", "SEDM only: n."),
  c("a", "num", "Duong only: a."),
  c("m", "num", "Duong only: m."),
  c("t0", "num", "SEDM and Duong: months already run on the curve at the segment start."),
  c("rates", "list", "Table only: the rates, one a month, semicolon separated."),
  c("shift_months", "num", "First segment row only: months from first production to the forecast start that the segments are measured from."),
  c("end_months", "num", "First segment row only: the stream stops this many months after the forecast start (a minor product's own end)."),
  c("note", "text", "A note on the segment."),
];

export const SHEETS: SheetSpec[] = [
  {
    name: "Project",
    what: "The project's settings, one per row: a key and its value. Market terms, the economic limit and the interests taxes and costs are figured on (the same terms as Well terms) also go here, as the project's defaults.",
    cols: [c("key", "text", "A setting's name (see the list below).", { req: true }), c("value", "text", "Its value.")],
  },
  {
    name: "Wells",
    what: "One row per well (and per well and version). The facts, the interests, how each stream is forecast, costs and the price and tax choices.",
    perWell: true,
    versioned: true,
    cols: WELL_COLS,
  },
  {
    name: "Production",
    what: "Monthly production history, gross (8/8), one row per well and month.",
    perWell: true,
    cols: [
      c("month", "month", "The month, YYYY-MM (a date in the month is fine).", { req: true, ex: "2026-10" }),
      c("oil_bbl", "num", "Oil (and condensate), bbl.", { ex: 15200 }),
      c("gas_mcf", "num", "Gas, mcf.", { ex: 41000 }),
      c("water_bbl", "num", "Water, bbl."),
      c("ngl_bbl", "num", "NGL, bbl, when reported separately."),
      c("days_on", "num", "Days produced in the month."),
    ],
  },
  { name: "Forecast", what: "Decline segments, curves set by hand and type curves, per stream.", perWell: true, versioned: true, section: "forecast", cols: FORECAST_COLS },
  {
    name: "Ratios",
    what: "Gas from oil (GOR), water from oil (WOR) and NGL yield, each a trend of one or more steps.",
    perWell: true,
    versioned: true,
    section: "forecast",
    cols: [
      c("ratio", "enum", "gor, wor or ngl_yield.", { opts: ["gor", "wor", "ngl_yield"], req: true, ex: "gor" }),
      c("step", "int", "Order of the steps (blank: the order of the rows)."),
      c("value", "num", "The ratio at the start of the step.", { req: true, ex: 2.8 }),
      c("end_value", "num", "The ratio at the end of the step (blank: flat)."),
      c("months", "num", "Length of the step, months (blank on the last: to the end)."),
      c("unit", "enum", "GOR: mcf/bbl (default) or scf/bbl. WOR: bbl/bbl. NGL yield: bbl/mmcf.", { opts: ["mcf/bbl", "scf/bbl", "bbl/bbl", "bbl/mmcf"], aliases: { "mcf/stb": "mcf/bbl", "scf/stb": "scf/bbl", "cf/bbl": "scf/bbl", "bbl/mmscf": "bbl/mmcf", "stb/stb": "bbl/bbl" } }),
    ],
  },
  {
    name: "Reversions",
    what: "The interest after payout, a date, a return or a volume (one row per well and version).",
    perWell: true,
    versioned: true,
    section: "ownership",
    cols: [
      c("trigger", "enum", "payout, month (a date), irr (a return hurdle) or volume.", { opts: ["payout", "month", "irr", "volume"], req: true, ex: "payout" }),
      c("payout_multiple", "num", "Payout: the multiple of capital (1 = simple payout)."),
      c("payout_basis", "enum", "Payout on the net or gross (8/8) cash flow.", { opts: ["net", "gross"] }),
      c("payout_includes_investments", "bool", "Count investments in what must be paid out (blank: yes)."),
      c("payout_interest_pct", "pct", "Interest charged on the unpaid balance, a year."),
      c("payout_discount_pct", "pct", "Discount rate on the cash flows counted toward payout, a year."),
      c("reversion_month", "month", "Month: the reversion month."),
      c("irr_hurdle_pct", "pct", "IRR: the return the cash flow must earn first."),
      c("cum_boe", "num", "Volume: gross BOE from the first forecast month."),
      c("wi_after", "dec", "Working interest after.", { req: true, ex: 0.4 }),
      c("nri_after", "dec", "Revenue interest after.", { req: true, ex: 0.3 }),
      c("nri_gas_after", "dec", "Gas revenue interest after, when it differs."),
      c("nri_ngl_after", "dec", "NGL revenue interest after, when it differs."),
    ],
  },
  {
    name: "Investments",
    what: "Capital: one row per investment line.",
    perWell: true,
    versioned: true,
    section: "costs",
    cols: [
      c("month", "month", "Month spent.", { req: true, ex: "2027-06" }),
      c("amount", "num", "Amount, 8/8, before the multiplier.", { req: true, ex: 7800000 }),
      c("amount_unit", "enum", "$ (default), $K (thousands; M$ also read) or $MM (millions).", { opts: ["$", "$K", "$MM"], aliases: { usd: "$", dollars: "$", "k$": "$K", "m$": "$K", kusd: "$K", "$000": "$K", thousand: "$K", thousands: "$K", "mm$": "$MM", mmusd: "$MM", million: "$MM", millions: "$MM" } }),
      c("category", "text", "Drilling, Completion, Facilities, Workover, Recompletion, Leasehold, Plugging, Other, or your own."),
      c("intangible_pct", "pct", "Intangible (IDC) share (blank: the category's default)."),
      c("multiplier", "num", "Applied to the amount (0.5 for a half share)."),
      c("in_service_days", "num", "Days after spending that the asset goes into service."),
      c("wi", "dec", "This line's own working interest (blank: the well's)."),
      c("note", "text", "A note."),
    ],
  },
  {
    name: "Expenses",
    what: "Operating costs that change by date: each row holds from its month until the next; a blank keeps the value before it.",
    perWell: true,
    versioned: true,
    section: "costs",
    cols: [
      c("from_month", "month", "Month the costs start.", { req: true, ex: "2028-01" }),
      c("loe_per_month", "num", "Fixed operating cost, $ a month."),
      c("loe_per_boe", "num", "$ per gross BOE."),
      c("loe_per_bbl_oil", "num", "$ per gross bbl of oil."),
      c("loe_per_mcf_gas", "num", "$ per gross mcf of gas."),
      c("overhead_per_month", "num", "Overhead, $ a month."),
      c("water_per_bbl", "num", "Water disposal, $/bbl."),
    ],
  },
  {
    name: "Well terms",
    what: "A well's own market terms (differentials, shrinkage, taxes), economic limit, the interests its taxes and costs are figured on, and income tax, over the project's: one row per term.",
    perWell: true,
    versioned: true,
    cols: [c("term", "text", "A term's name (see the list below).", { req: true, ex: "oil_differential" }), c("value", "text", "Its value.", { ex: -4.25 })],
  },
  {
    name: "Market over time",
    what: "Market terms that change by date for a well: one row per month and term; each holds until the next row for that term.",
    perWell: true,
    versioned: true,
    section: "prices",
    cols: [
      c("from_month", "month", "Month the term changes.", { req: true }),
      c("term", "text", "A market term (oil_differential, shrink_pct…).", { req: true }),
      c("value", "text", "Its value from that month."),
    ],
  },
  {
    name: "Contract prices",
    what: "A fixed realized price for a period (a contract or hedge), in place of the deck less the differential.",
    perWell: true,
    versioned: true,
    section: "prices",
    cols: [
      c("from_month", "month", "First month.", { req: true }),
      c("to_month", "month", "Last month (blank: to the end)."),
      c("oil", "num", "Oil price, $/bbl."),
      c("gas", "num", "Gas price, $/mcf."),
      c("ngl", "num", "NGL price, $/bbl."),
    ],
  },
  {
    name: "Versions",
    what: "Which wells have versions (qualifiers) of their inputs, and the sections each version holds. A version replaces a whole section: fill the version's rows on Wells and the other sheets for each section it holds.",
    perWell: true,
    cols: [
      c("version", "text", "The version's name.", { req: true, ex: "Year-end 2026" }),
      c("sections", "names", "The sections it holds, semicolon separated: forecast; ownership; costs; prices.", { req: true, ex: "forecast; costs" }),
    ],
  },
  {
    name: "Well projects",
    what: "Incremental projects on a well (workover, recompletion, refrac, lift): added volumes from their own first month, times their chance, against their capital.",
    perWell: true,
    cols: [
      c("project_name", "text", "The project's name.", { req: true }),
      c("kind", "enum", "The kind of project.", { opts: PROJECT_KINDS.map((k) => k.id), req: true }),
      c("status", "enum", "Idea, selected, under way (executing), done (complete) or dropped.", { opts: ["idea", "selected", "executing", "complete", "dropped"] }),
      c("include", "bool", "Run inside the well's economics (blank: yes)."),
      c("start_month", "month", "Month the capital is spent.", { req: true }),
      c("months_to_first_prod", "num", "Months from spending to the added volumes."),
      c("capital", "num", "Gross capital, $."),
      c("chance_pct", "pct", "Chance of success (blank: 100)."),
      c("oil_qi", "num", "Added oil, bbl a day at first production."),
      c("oil_di", "num", "Its decline, nominal percent a year."),
      c("oil_b", "num", "Its b."),
      c("oil_dmin", "num", "Its terminal decline, nominal percent a year."),
      c("gas_qi", "num", "Added gas, mcf a day."),
      c("gas_di", "num", "Its decline, nominal percent a year."),
      c("gas_b", "num", "Its b."),
      c("gas_dmin", "num", "Its terminal decline, nominal percent a year."),
      c("loe_change_per_month", "num", "Change in operating cost a month (negative saves)."),
      c("plugging_change", "num", "Change in plugging cost, $."),
      c("arrest_pct", "pct", "Share of the base decline held back from the job on."),
      c("note", "text", "A note."),
    ],
  },
  {
    name: "ID codes",
    what: "Your own codes on each well (property number, cost center, AFE…): one row per well and code.",
    perWell: true,
    cols: [c("code", "text", "The code's name.", { req: true, ex: "Property number" }), c("value", "text", "The well's value.", { ex: "100234" })],
  },
  {
    name: "Price decks",
    what: "Named price decks: escalation after the last price, and caps. The prices themselves are on Prices.",
    cols: [
      c("deck_id", "text", "The deck's id (any text, unique).", { req: true, ex: "strip-2026-12" }),
      c("deck_name", "text", "The deck's name.", { ex: "Strip Dec 2026" }),
      c("oil_escalation_pct", "pct", "Oil escalation a year after the last price."),
      c("gas_escalation_pct", "pct", "Gas escalation a year after the last price."),
      c("oil_cap", "num", "Oil escalation stops at this price, $/bbl."),
      c("gas_cap", "num", "Gas escalation stops at this price, $/MMBtu."),
      c("notes", "text", "Notes."),
    ],
  },
  {
    name: "Prices",
    what: "Each deck's prices by year or by month (before the first: the first price; between monthly points: the one before; after the last: escalated).",
    cols: [
      c("deck_id", "text", "The deck (deck_id or name from Price decks).", { req: true, ex: "strip-2026-12" }),
      c("period", "period", "A year (2027) or a month (2027-03).", { req: true, ex: 2027 }),
      c("oil", "num", "Oil price, $/bbl (WTI basis).", { req: true, ex: 68.5 }),
      c("gas", "num", "Gas price, $/MMBtu (Henry Hub basis).", { req: true, ex: 3.75 }),
    ],
  },
  {
    name: "Differential areas",
    what: "Market terms for the wells in an area (basin, state, county, formation, operator; blanks match anything), each column a market term.",
    cols: [
      c("area_id", "text", "The area's id (any text, unique).", { req: true, ex: "midland" }),
      c("area_name", "text", "The area's name.", { ex: "Midland Basin" }),
      c("basin", "text", "Wells in this basin."),
      c("state", "text", "Wells in this state."),
      c("county", "text", "Wells in this county."),
      c("formation", "text", "Wells in this formation."),
      c("operator", "text", "Wells with this operator."),
      ...MARKET_TERMS.map((t) => c(t.term, t.kind, t.help)),
    ],
  },
  {
    name: "Tax models",
    what: "Your own severance tax models, picked per well (Wells tax_model).",
    cols: [
      c("model_id", "text", "The model's id (any text, unique).", { req: true, ex: "tx-local" }),
      c("model_name", "text", "The model's name.", { ex: "Texas with local tax" }),
      c("oil_pct", "pct", "Oil tax, percent of revenue.", { ex: 4.6 }),
      c("gas_pct", "pct", "Gas tax, percent of revenue.", { ex: 7.5 }),
      c("ngl_pct", "pct", "NGL tax, percent of revenue (blank: the oil rate)."),
      c("oil_per_bbl", "num", "A dollar rate on oil and NGL, $/bbl, on top."),
      c("gas_per_mcf", "num", "A dollar rate on gas, $/mcf, on top."),
      c("local_pct", "pct", "Local (county, school) tax, percent of revenue, on top."),
      c("local_after_severance", "bool", "Local tax on revenue less the severance tax paid, not on the whole revenue."),
      c("credit_pool", "num", "A tax credit, $, used up month by month before any of these taxes is paid."),
      c("note", "text", "A note."),
    ],
  },
  {
    name: "Tax scales",
    what: "Sliding scales and tranches for a tax model: the oil or gas rate set by price or by daily rate, one row per tier.",
    cols: [
      c("model_id", "text", "The tax model.", { req: true }),
      c("stream", "enum", "oil or gas.", { opts: ["oil", "gas"], req: true }),
      c("by", "enum", "price or rate (gross bbl or mcf a day).", { opts: ["price", "rate"], req: true }),
      c("kind", "enum", "sliding: the whole volume at the tier's rate; tranche: each slice at its own rate.", { opts: ["sliding", "tranche"], req: true }),
      c("step", "int", "Order of the tiers (blank: the order of the rows)."),
      c("up_to", "num", "The tier runs up to this price or rate (blank on the last: no top)."),
      c("rate_pct", "pct", "The tax rate in the tier.", { req: true }),
    ],
  },
  {
    name: "State taxes",
    what: "Your changes to a state's shipped severance rates (used by wells with a severance_state).",
    cols: [
      c("state", "text", "State code.", { req: true, ex: "TX" }),
      c("oil_pct", "pct", "Oil tax."),
      c("gas_pct", "pct", "Gas tax."),
      c("ngl_pct", "pct", "NGL tax."),
      c("oil_per_bbl", "num", "$/bbl on top."),
      c("gas_per_mcf", "num", "$/mcf on top."),
      c("local_pct", "pct", "Local tax, percent of revenue."),
      c("local_after_severance", "bool", "Local tax on revenue less severance."),
    ],
  },
  {
    name: "Investment categories",
    what: "Investment categories and the intangible share a line in each starts with.",
    cols: [c("category", "text", "The category.", { req: true, ex: "Drilling" }), c("intangible_pct", "pct", "Its intangible (IDC) share.", { req: true, ex: 75 })],
  },
  {
    name: "Fields",
    what: "Fields wells can sit in (wells name their field on Wells; a field named there is made if it is not listed here).",
    cols: [
      c("field_name", "text", "The field's name.", { req: true }),
      c("basin", "text", "Basin."),
      c("state", "text", "State."),
      c("county", "text", "County."),
      c("notes", "text", "Notes."),
    ],
  },
  {
    name: "Leases",
    what: "Leases and units, with a lease-level economic limit when the wells on it stop together.",
    cols: [
      c("lease_name", "text", "The lease's name, as on Wells.", { req: true }),
      c("field_name", "text", "The field it is in."),
      c("lease_number", "text", "Lease or unit number."),
      c("limit_on", "bool", "Wells on the lease stop together when their combined cash flow stays negative."),
      c("limit_months_in_a_row", "int", "Months in a row of combined loss before they stop."),
      c("shared_cost_per_month", "num", "Lease costs on no well (compressor, battery), $ a month, shared by BOE."),
      c("lease_plugging_cost", "num", "Plugging the lease's own facilities, $."),
      c("notes", "text", "Notes."),
    ],
  },
  {
    name: "Groups",
    what: "Group cases: the group is a row on Wells (its name, category, interests), and here its type and settings. Members are on Group members.",
    perWell: true,
    cols: [
      c("group_type", "enum", "gel (one economic limit), allocGel (shared costs), projection (sum history, forecast the group), aggregate (sum history and forecasts), nonGel (sum to each member's limit), waterflood, sumPlot (graph only) or incomeTax (income tax on the combined cash flow).", { opts: ["gel", "allocGel", "projection", "aggregate", "nonGel", "waterflood", "sumPlot", "incomeTax"], req: true }),
      c("replace_members", "bool", "Projection, aggregate, non-GEL and waterflood: report the group instead of its members (blank: yes)."),
      c("shared_cost_per_month", "num", "GEL: group costs on no member, $ a month."),
      c("plugging_cost", "num", "GEL: plugging the group's own facilities, $."),
      c("months_in_a_row", "int", "GEL: months in a row of combined loss before the members stop."),
      c("allocation", "enum", "Allocation GEL: how shared costs are split.", { opts: ["boe", "equal", "nri"] }),
      c("compiled_at", "text", "When the group's volumes were last compiled (kept so a group read back is not shown as out of date)."),
      c("compiled_sig", "text", "The compile check value written out with the group."),
      c("waterflood_fluid_qi", "num", "Waterflood: total fluid per producing well, bbl a day, from the first forecast month."),
      c("waterflood_fluid_di", "num", "Waterflood: its decline, nominal percent a year."),
      c("waterflood_fluid_b", "num", "Waterflood: its b."),
      c("waterflood_fluid_dmin", "num", "Waterflood: its terminal decline, nominal percent a year."),
      c("waterflood_gor_scf", "num", "Waterflood: gas-oil ratio, scf/bbl."),
      ...INCOME_TAX_TERMS.map((t) => c(t.term, t.kind, `Income tax group: ${t.help.charAt(0).toLowerCase()}${t.help.slice(1)}`, t.opts ? { opts: t.opts } : {})),
    ],
  },
  {
    name: "Group members",
    what: "The wells in each group: the group in the key columns, a member (well_id, api or name) per row, in order.",
    perWell: true,
    cols: [c("member", "text", "A member well: its well_id, api or name.", { req: true })],
  },
  {
    name: "Waterflood wells",
    what: "A waterflood group's producing well count from a month on (the last holds).",
    perWell: true,
    cols: [c("month", "month", "From this month.", { req: true }), c("count", "num", "Producing wells.", { req: true })],
  },
  {
    name: "Waterflood WOR",
    what: "A waterflood group's water-oil ratio over time, bbl/bbl, in steps.",
    perWell: true,
    cols: [
      c("step", "int", "Order (blank: the order of the rows)."),
      c("value", "num", "WOR at the start of the step.", { req: true }),
      c("end_value", "num", "WOR at the end (blank: flat)."),
      c("months", "num", "Length, months (blank on the last: to the end)."),
    ],
  },
  {
    name: "Scenarios",
    what: "Named scenarios: their own effective date, life, discounting, price deck, versions, hurdles and wells. The wells of a listed scenario are on Scenario wells.",
    cols: [
      c("scenario_id", "text", "The scenario's id (any text, unique).", { req: true, ex: "low" }),
      c("scenario_name", "text", "Its name.", { ex: "Low case" }),
      c("effective_month", "month", "Its effective date (blank: the project's)."),
      c("max_life_months", "int", "Longest life, months (blank: the project's)."),
      c("discounting", "enum", "Discounting (blank: the project's).", { opts: ["midMonth", "endMonth", "continuous"] }),
      c("discount_date", "date", "Discount date (blank: the project's)."),
      c("price_deck", "text", "A deck (deck_id or name), flat for the flat prices, blank for the project's."),
      c("version_names", "names", "Version names this scenario knows, semicolon separated."),
      c("use_forecast", "names", "Versions the forecast runs on, in order."),
      c("use_ownership", "names", "Versions the interests run on, in order."),
      c("use_costs", "names", "Versions the costs run on, in order."),
      c("use_prices", "names", "Versions prices run on, in order."),
      c("min_irr_pct", "pct", "Hurdle: minimum return."),
      c("min_pv_ratio", "num", "Hurdle: minimum PV10 / capital."),
      c("max_payout_years", "num", "Hurdle: longest payout, years."),
      c("min_pv10", "num", "Hurdle: minimum PV10, $."),
      c("wells", "enum", "all (every well, the default) or listed (the wells on Scenario wells).", { opts: ["all", "listed"] }),
      c("link_settings", "text", "Share another scenario's settings (its scenario_id)."),
      c("link_cases", "text", "Share another scenario's wells (its scenario_id)."),
      c("notes", "text", "Notes."),
    ],
  },
  {
    name: "Scenario wells",
    what: "The wells in each listed scenario, one row per scenario and well.",
    perWell: true,
    cols: [c("scenario_id", "text", "The scenario (scenario_id or name).", { req: true })],
  },
  {
    name: "Development projects",
    what: "Development projects that prospects start from (Wells dev_project and dev_offset_days).",
    cols: [
      c("project_id", "text", "The project's id (any text, unique).", { req: true }),
      c("project_name", "text", "Its name."),
      c("start_date", "date", "Project start, YYYY-MM-DD.", { req: true }),
    ],
  },
  {
    name: "Risk trees",
    what: "A well's chance of success as a tree of chance factors: one row per node; the node with no parent is the root.",
    perWell: true,
    cols: [
      c("node_id", "text", "The node's id (unique in the well's tree).", { req: true }),
      c("parent_node", "text", "Its parent's node_id (blank for the root)."),
      c("node_name", "text", "Its name (source rock, trap, seal…)."),
      c("chance", "dec", "A leaf's chance, 0 to 1."),
      c("combine", "enum", "How a branch's children combine: all must succeed, or any one.", { opts: ["all", "any"] }),
    ],
  },
  {
    name: "Daily production",
    what: "Daily production, gross, when it is kept (plotted with the monthly history).",
    perWell: true,
    cols: [
      c("date", "date", "The day.", { req: true }),
      c("oil_bbl", "num", "Oil, bbl."),
      c("gas_mcf", "num", "Gas, mcf."),
      c("water_bbl", "num", "Water, bbl."),
      c("hours", "num", "Hours on."),
    ],
  },
  {
    name: "Well tests",
    what: "Production tests: rates over a test period.",
    perWell: true,
    cols: [
      c("test_id", "text", "The test's id (blank: one is made)."),
      c("date", "date", "Test date.", { req: true }),
      c("oil_bbl_per_day", "num", "Oil rate, bbl a day."),
      c("gas_mcf_per_day", "num", "Gas rate, mcf a day."),
      c("water_bbl_per_day", "num", "Water rate, bbl a day."),
      c("hours", "num", "Test length, hours."),
      c("choke", "text", "Choke."),
      c("tubing_psi", "num", "Tubing pressure, psi."),
      c("casing_psi", "num", "Casing pressure, psi."),
      c("note", "text", "A note."),
    ],
  },
  {
    name: "Memos",
    what: "Dated notes on a well; those marked print on reports.",
    perWell: true,
    cols: [
      c("memo_id", "text", "The memo's id (blank: one is made)."),
      c("date", "date", "Date.", { req: true }),
      c("text", "text", "The note.", { req: true }),
      c("on_reports", "bool", "Print it on reports."),
      c("by", "text", "Who wrote it."),
    ],
  },
  {
    name: "Graph notes",
    what: "A well graph's title lines, notes at a point, and reference lines.",
    perWell: true,
    cols: [
      c("kind", "enum", "title_top, title_bottom, note (text at a month and rate) or line (a reference rate).", { opts: ["title_top", "title_bottom", "note", "line"], req: true }),
      c("month", "month", "Note: the month."),
      c("rate", "num", "Note or line: the rate, a day."),
      c("text", "text", "The title, note or line label."),
      c("stream", "enum", "The stream it belongs to.", { opts: ["oil", "gas", "water"] }),
    ],
  },
  {
    name: "Type curves",
    what: "The project's library of type curves; their P10, P50 and P90 rates are on Type curve rates.",
    cols: [
      c("tc_id", "text", "The type curve's id (any text, unique).", { req: true }),
      c("tc_name", "text", "Its name."),
      c("created", "text", "When it was made."),
      c("lateral_ft", "num", "The lateral length its rates are normalised to, ft."),
      c("source", "enum", "Built from analog wells, or typed in.", { opts: ["analogs", "manual"] }),
      c("analog_wells", "names", "The analog wells' well_id, semicolon separated."),
      c("notes", "text", "Notes."),
    ],
  },
  {
    name: "Type curve rates",
    what: "Each type curve's decline by percentile and stream.",
    cols: [
      c("tc_id", "text", "The type curve.", { req: true }),
      c("percentile", "enum", "p10, p50 or p90.", { opts: ["p10", "p50", "p90"], req: true }),
      c("stream", "enum", "oil or gas.", { opts: ["oil", "gas"], req: true }),
      c("qi", "num", "Initial rate, a day.", { req: true }),
      c("di", "num", "Initial decline, nominal percent a year.", { req: true }),
      c("b", "num", "b.", { req: true }),
      c("dmin", "num", "Terminal decline, nominal percent a year.", { req: true }),
      c("form", "enum", "Force the Arps shape.", { opts: ["exponential", "hyperbolic", "harmonic"] }),
    ],
  },
  {
    name: "Drilling order",
    what: "The drilling schedule's wells, in the order they are drilled (the schedule's rigs and pace are Project keys schedule_…).",
    perWell: true,
    cols: [],
  },
];

export const SHEET = (name: string): SheetSpec => SHEETS.find((s) => s.name === name)!;
/** The columns a sheet has, in order, with the key and version columns. */
export function colsOf(s: SheetSpec): Col[] {
  return [...(s.perWell ? KEY_COLS : []), ...(s.versioned ? [VERSION_COL] : []), ...s.cols];
}
export const WELL_TERMS: (Term & { group: (typeof WELL_TERM_GROUPS)[number]["group"]; section: Section })[] = WELL_TERM_GROUPS.flatMap((g) =>
  g.terms.map((t) => ({ ...t, group: g.group, section: g.section })),
);
export const PROJECT_TERMS: Term[] = [...PROJECT_KEYS, ...MARKET_TERMS, ...LIMIT_TERMS, ...STREAM_TERMS];

// ---------- writing a value into a cell ----------

/** A fraction as the percent written in the file, without float dust (0.046 → 4.6, not 4.6000000000000005). */
export const toPct = (v: number) => +(v * 100).toPrecision(15);
export const fromPct = (v: number) => +(v / 100).toPrecision(15);

/** A project value as the cell written for a column of this kind. */
export function cellOf(kind: Kind, v: unknown): XCell {
  if (v === undefined || v === null || v === "") return null;
  switch (kind) {
    case "pct":
      return typeof v === "number" ? toPct(v) : null;
    case "plist":
      return Array.isArray(v) ? v.map((x) => toPct(Number(x))).join(";") : null;
    case "list":
      return Array.isArray(v) ? v.join(";") : null;
    case "names":
      return Array.isArray(v) ? v.join(";") : null;
    case "bool":
      return v ? "yes" : "no";
    case "num":
    case "int":
    case "dec":
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    default:
      return String(v);
  }
}

// ---------- the project as tables ----------

/** One table: its spec and its rows, each a cell per column of colsOf(spec). */
export interface Table {
  spec: SheetSpec;
  rows: XCell[][];
}

const keyCells = (cs: WellCase): XCell[] => [cs.id, cs.api || null, cs.name || null];

/** A well's sections that a version holds. */
const versionSections = (cs: WellCase, q: string): Section[] => Object.keys(cs.versions?.[q] ?? {}) as Section[];

/** Rows for one well's inputs (the well itself, or the well as one of its versions shows it). */
type Emit = (sheet: string, row: Record<string, unknown>) => void;

function segRow(seg: Segment, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    kind: seg.kind,
    months: seg.months,
    qi: seg.qi,
    q_end: seg.qEnd,
    di: seg.di != null ? toPct(seg.di) : undefined,
    b: seg.b,
    dmin: seg.dmin != null ? toPct(seg.dmin) : undefined,
    form: seg.form,
    slope: seg.slope,
    tau: seg.tau,
    n: seg.n,
    a: seg.a,
    m: seg.m,
    t0: seg.t0,
    rates: seg.rates,
    note: seg.note,
    ...extra,
  };
}
const arpsRow = (p: Partial<ArpsParams>) => segRow({ kind: "arps", ...p } as Segment, {});

function forecastRows(cs: WellCase, emit: Emit) {
  const f = cs.forecast ?? {};
  for (const s of ["oil", "gas", "water"] as const) {
    const seg: SegmentedStream | null | undefined = f.segments?.[s];
    seg?.segments.forEach((x, i) =>
      emit("Forecast", segRow(x, { stream: s, set: "segments", step: i + 1, ...(i === 0 ? { shift_months: seg.shift, end_months: seg.endMonths } : {}) })),
    );
    const hand = s === "water" ? f.waterManual : s === "oil" ? cs.oilOverride : cs.gasOverride;
    if (hand) emit("Forecast", { ...arpsRow(hand), stream: s, set: "by_hand" });
  }
  if (cs.typeCurve) for (const s of ["oil", "gas"] as const) emit("Forecast", { ...arpsRow(cs.typeCurve[s]), stream: s, set: "type_curve" });
}

const trendRows = (t: Trend | null | undefined, ratio: string, unit: string, emit: Emit) =>
  (t ?? []).forEach((x, i) => emit("Ratios", { ratio, step: i + 1, value: x.value, end_value: x.endValue, months: x.months, unit }));

function sectionRows(cs: WellCase, sections: Section[] | null, emit: Emit) {
  const has = (s: Section) => !sections || sections.includes(s);
  if (has("forecast")) {
    forecastRows(cs, emit);
    const r = cs.forecast?.ratios;
    trendRows(r?.gor, "gor", "mcf/bbl", emit);
    trendRows(r?.wor, "wor", "bbl/bbl", emit);
    trendRows(r?.nglYield, "ngl_yield", "bbl/mmcf", emit);
  }
  if (has("ownership") && cs.reversion) {
    const r = cs.reversion;
    emit("Reversions", {
      trigger: r.trigger,
      payout_multiple: r.payoutMultiple,
      payout_basis: r.payoutBasis,
      payout_includes_investments: r.payoutInvest,
      payout_interest_pct: r.payoutInterest,
      payout_discount_pct: r.payoutDisc,
      reversion_month: r.month,
      irr_hurdle_pct: r.irrHurdle,
      cum_boe: r.cumBoe,
      wi_after: r.wi,
      nri_after: r.nri,
      nri_gas_after: r.nriGas,
      nri_ngl_after: r.nriNgl,
    });
  }
  if (has("costs")) {
    for (const k of cs.capex ?? [])
      emit("Investments", {
        month: k.month,
        amount: k.usd,
        amount_unit: "$",
        category: k.category,
        intangible_pct: k.intangiblePct,
        multiplier: k.mult,
        in_service_days: k.inServiceDays,
        wi: k.wi,
        note: k.note,
      });
    for (const st of cs.econ?.costSteps ?? [])
      emit("Expenses", {
        from_month: st.from,
        loe_per_month: st.loeFixed,
        loe_per_boe: st.loeVarBoe,
        loe_per_bbl_oil: st.loeOilBbl,
        loe_per_mcf_gas: st.loeGasMcf,
        overhead_per_month: st.overheadPerMonth,
        water_per_bbl: st.waterPerBbl,
      });
  }
  if (has("prices")) {
    for (const st of cs.econ?.marketSteps ?? [])
      for (const t of MARKET_TERMS) {
        const v = (st.market as Record<string, unknown>)[t.key];
        if (v != null) emit("Market over time", { from_month: st.from, term: t.term, value: t.kind === "pct" ? toPct(v as number) : v });
      }
    for (const p of cs.econ?.priceSteps ?? []) emit("Contract prices", { from_month: p.from, to_month: p.to, oil: p.oil, gas: p.gas, ngl: p.ngl });
  }
  // Well terms, each in its own section.
  for (const t of WELL_TERMS) {
    if (!has(t.section)) continue;
    const v = (cs.econ?.[t.group] as Record<string, unknown> | null | undefined)?.[t.key];
    if (v === undefined || v === null) continue;
    emit("Well terms", { term: t.term, value: t.kind === "pct" ? toPct(v as number) : t.kind === "bool" ? (v ? "yes" : "no") : v });
  }
}

/** What a project holds that the workbook does not carry, so a person knows before they rely on it. */
export function notCarried(book: Book): string[] {
  const out: string[] = [];
  const count = (pred: (c: WellCase) => unknown, what: string) => {
    const n = book.cases.filter(pred).length;
    if (n) out.push(`${n} ${what}`);
  };
  count((x) => x.review, "forecast review marks (looked at or flagged)");
  const s = book.settings;
  if (s.hurdlesBySub && Object.keys(s.hurdlesBySub).length) out.push("hurdles by subcategory");
  if (s.fxTable?.length) out.push("the exchange rate table");
  if (book.bookings?.length) out.push(`${book.bookings.length} saved bookings (rollforwards and lookbacks)`);
  if (book.bank) out.push("the bank (borrowing base) terms");
  if (book.reports?.length || book.exportFormats?.length || book.reportBatches?.length || book.exportRuns?.length) out.push("saved reports, export formats and report runs");
  if (book.lookups?.length) out.push(`${book.lookups.length} lookup tables`);
  if (book.importLayouts?.length) out.push(`${book.importLayouts.length} saved import layouts`);
  if (s.graphSetups?.length) out.push("graph setups");
  return out;
}

/** The project as the workbook's tables, every sheet in order (empty ones too, so each has its header). */
export function projectTables(book: Book, name: string): Table[] {
  const rows = new Map<string, Record<string, unknown>[]>(SHEETS.map((s) => [s.name, []]));
  const push = (sheet: string, r: Record<string, unknown>) => rows.get(sheet)!.push(r);
  const s = book.settings;

  // Project
  const kv = (term: string, value: unknown) => {
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) return;
    push("Project", { key: term, value });
  };
  kv("format", FORMAT_NAME);
  kv("format_version", FORMAT_VERSION);
  kv("project_name", name);
  for (const t of PROJECT_KEYS.slice(3)) {
    const v = t.key.startsWith("@") ? getPath(book, t.key.slice(1)) : getPath(s, t.key);
    kv(t.term, v === undefined || v === null ? v : textOf(t.kind, v));
  }
  for (const t of MARKET_TERMS) kv(t.term, textOf(t.kind, (s.market as unknown as Record<string, unknown>)[t.key]));
  for (const t of LIMIT_TERMS) kv(t.term, textOf(t.kind, (s.econLimit as Record<string, unknown> | null | undefined)?.[t.key]));
  for (const t of STREAM_TERMS) kv(t.term, textOf(t.kind, (s.streams as Record<string, unknown> | null | undefined)?.[t.key]));

  // Wells and everything per well
  for (const cs of book.cases) {
    const base: Emit = (sheet, r) => push(sheet, { __well: cs, ...r });
    push("Wells", { __well: cs, ...Object.fromEntries(WELL_COLS.map((col) => [col.h, getPath(cs, col.p)])) });
    for (const h of cs.history)
      push("Production", { __well: cs, month: h.month, oil_bbl: h.oil, gas_mcf: h.gas, water_bbl: h.water, ngl_bbl: h.ngl, days_on: h.days });
    sectionRows(cs, null, base);
    for (const q of Object.keys(cs.versions ?? {})) {
      const secs = versionSections(cs, q);
      if (!secs.length) continue;
      push("Versions", { __well: cs, version: q, sections: secs });
      const view = viewWell(cs, q);
      const tag: Emit = (sheet, r) => push(sheet, { __well: cs, version: q, ...r });
      push("Wells", {
        __well: cs,
        version: q,
        ...Object.fromEntries(WELL_COLS.filter((col) => secs.includes(sectionOfPath(col.p)!)).map((col) => [col.h, getPath(view, col.p)])),
      });
      sectionRows(view, secs, tag);
    }
    for (const p of cs.projects ?? [])
      push("Well projects", {
        __well: cs,
        project_name: p.name,
        kind: p.kind,
        status: p.status,
        include: p.include,
        start_month: p.startMonth,
        months_to_first_prod: p.monthsToFirstProd,
        capital: p.capexUsd,
        chance_pct: p.risk,
        oil_qi: p.oil.qi,
        oil_di: toPct(p.oil.di),
        oil_b: p.oil.b,
        oil_dmin: toPct(p.oil.dmin),
        gas_qi: p.gas.qi,
        gas_di: toPct(p.gas.di),
        gas_b: p.gas.b,
        gas_dmin: toPct(p.gas.dmin),
        loe_change_per_month: p.loeDeltaMonth,
        plugging_change: p.aroDeltaUsd,
        arrest_pct: p.arrestPct,
        note: p.note,
      });
    for (const [code, value] of Object.entries(cs.idCodes ?? {})) if (value) push("ID codes", { __well: cs, code, value });
    const u = cs.unit;
    if (u) {
      const wf = u.waterflood;
      push("Groups", {
        __well: cs,
        group_type: u.type,
        replace_members: u.replaceMembers,
        shared_cost_per_month: u.sharedFixedPerMonth,
        plugging_cost: u.aroUsd,
        months_in_a_row: u.consecutiveMonths,
        allocation: u.allocation,
        compiled_at: u.compiled?.at,
        compiled_sig: u.compiled?.sig,
        waterflood_fluid_qi: wf?.fluidPerWell.qi,
        waterflood_fluid_di: wf ? toPct(wf.fluidPerWell.di) : undefined,
        waterflood_fluid_b: wf?.fluidPerWell.b,
        waterflood_fluid_dmin: wf ? toPct(wf.fluidPerWell.dmin) : undefined,
        waterflood_gor_scf: wf?.gorScf,
        ...Object.fromEntries(INCOME_TAX_TERMS.map((t) => [t.term, (u.tax as Record<string, unknown> | null | undefined)?.[t.key]])),
      });
      for (const m of u.members) push("Group members", { __well: cs, member: m });
      for (const x of wf?.wells ?? []) push("Waterflood wells", { __well: cs, month: x.month, count: x.count });
      (wf?.wor ?? []).forEach((x, i) => push("Waterflood WOR", { __well: cs, step: i + 1, value: x.value, end_value: x.endValue, months: x.months }));
    }
    const walk = (n: RiskNode, parent: string | null) => {
      push("Risk trees", { __well: cs, node_id: n.id, parent_node: parent, node_name: n.name, chance: n.p, combine: n.combine });
      for (const k of n.children ?? []) walk(k, n.id);
    };
    if (cs.riskTree) walk(cs.riskTree, null);
    for (const d of cs.daily ?? []) push("Daily production", { __well: cs, date: d.date, oil_bbl: d.oil, gas_mcf: d.gas, water_bbl: d.water, hours: d.hours });
    for (const t of cs.tests ?? [])
      push("Well tests", {
        __well: cs,
        test_id: t.id,
        date: t.date,
        oil_bbl_per_day: t.oil,
        gas_mcf_per_day: t.gas,
        water_bbl_per_day: t.water,
        hours: t.hours,
        choke: t.choke,
        tubing_psi: t.tubingPsi,
        casing_psi: t.casingPsi,
        note: t.note,
      });
    for (const m of cs.memos ?? []) push("Memos", { __well: cs, memo_id: m.id, date: m.date, text: m.text, on_reports: m.onReports, by: m.by });
    const g = cs.graph;
    for (const t of g?.titles?.top ?? []) push("Graph notes", { __well: cs, kind: "title_top", text: t });
    for (const t of g?.titles?.bottom ?? []) push("Graph notes", { __well: cs, kind: "title_bottom", text: t });
    for (const n of g?.notes ?? []) push("Graph notes", { __well: cs, kind: "note", month: n.month, rate: n.rate, text: n.text, stream: n.stream });
    for (const r of g?.refs ?? []) push("Graph notes", { __well: cs, kind: "line", rate: r.rate, text: r.label, stream: r.stream });
  }
  const caseById = new Map(book.cases.map((x) => [x.id, x]));
  for (const sc of book.scenarios ?? []) {
    const q = sc.qualifiers;
    const h = sc.hurdles;
    push("Scenarios", {
      scenario_id: sc.id,
      scenario_name: sc.name,
      effective_month: sc.asOf,
      max_life_months: sc.maxLifeMonths,
      discounting: sc.discount,
      discount_date: sc.discountDate,
      price_deck: sc.deckId === "" ? "flat" : sc.deckId,
      version_names: q?.names,
      use_forecast: q?.use.forecast,
      use_ownership: q?.use.ownership,
      use_costs: q?.use.costs,
      use_prices: q?.use.prices,
      min_irr_pct: h?.minIrr,
      min_pv_ratio: h?.minPvRatio,
      max_payout_years: h?.maxPayoutYears,
      min_pv10: h?.minPv10,
      wells: sc.caseIds ? "listed" : undefined,
      link_settings: sc.linkSettings,
      link_cases: sc.linkCases,
      notes: sc.notes,
    });
    for (const id of sc.caseIds ?? []) if (caseById.has(id)) push("Scenario wells", { __well: caseById.get(id), scenario_id: sc.id });
  }
  for (const d of book.devProjects ?? []) push("Development projects", { project_id: d.id, project_name: d.name, start_date: d.start });
  for (const t of book.typeCurves ?? []) {
    push("Type curves", { tc_id: t.id, tc_name: t.name, created: t.created, lateral_ft: t.lateralFt, source: t.source, analog_wells: t.wells, notes: t.notes });
    for (const pc of ["p10", "p50", "p90"] as const)
      for (const st of ["oil", "gas"] as const) {
        const a = t[pc][st];
        push("Type curve rates", { tc_id: t.id, percentile: pc, stream: st, qi: a.qi, di: toPct(a.di), b: a.b, dmin: toPct(a.dmin), form: a.form });
      }
  }
  for (const id of book.schedule?.order ?? []) if (caseById.has(id)) push("Drilling order", { __well: caseById.get(id) });

  // Project-wide lists
  for (const d of s.priceDecks ?? []) {
    push("Price decks", {
      deck_id: d.id,
      deck_name: d.name,
      oil_escalation_pct: d.oilEscPct,
      gas_escalation_pct: d.gasEscPct,
      oil_cap: d.capWti,
      gas_cap: d.capHh,
      notes: d.notes,
    });
    for (const pt of d.points) push("Prices", { deck_id: d.id, period: pt.period, oil: pt.wti, gas: pt.hh });
  }
  for (const a of s.areas ?? [])
    push("Differential areas", {
      area_id: a.id,
      area_name: a.name,
      ...a.match,
      ...Object.fromEntries(MARKET_TERMS.map((t) => [t.term, (a.market as Record<string, unknown>)[t.key]])),
    });
  const taxCells = (m: Partial<SeveranceRates>) => ({
    oil_pct: m.oil,
    gas_pct: m.gas,
    ngl_pct: m.ngl,
    oil_per_bbl: m.oilPerBbl,
    gas_per_mcf: m.gasPerMcf,
    local_pct: m.local,
    local_after_severance: m.localAfterSev,
  });
  for (const m of s.taxModels ?? []) {
    push("Tax models", { model_id: m.id, model_name: m.name, ...taxCells(m), credit_pool: m.creditPool, note: m.note });
    for (const sc of m.scales ?? [])
      sc.tiers.forEach((t, i) => push("Tax scales", { model_id: m.id, stream: sc.stream, by: sc.by, kind: sc.kind, step: i + 1, up_to: t.upTo, rate_pct: t.rate }));
  }
  for (const [st, m] of Object.entries(s.stateTaxes ?? {})) push("State taxes", { state: st, ...taxCells(m) });
  for (const k of s.investCats ?? []) push("Investment categories", { category: k.name, intangible_pct: k.intangiblePct });
  for (const f of book.fields ?? []) if (!f.auto) push("Fields", { field_name: f.name, basin: f.basin, state: f.state, county: f.county, notes: f.notes });
  for (const l of book.leases ?? []) {
    if (l.auto && !l.limit && !l.number && !l.notes && !l.fieldId) continue;
    push("Leases", {
      lease_name: l.name,
      field_name: (book.fields ?? []).find((f) => f.id === l.fieldId)?.name,
      lease_number: l.number,
      limit_on: l.limit?.on,
      limit_months_in_a_row: l.limit?.consecutiveMonths,
      shared_cost_per_month: l.limit?.sharedFixedPerMonth,
      lease_plugging_cost: l.limit?.aroUsd,
      notes: l.notes,
    });
  }

  return SHEETS.map((spec) => {
    const cols = colsOf(spec);
    return {
      spec,
      rows: rows.get(spec.name)!.map((r) => {
        const well = r.__well as WellCase | undefined;
        return cols.map((col, i) => {
          if (spec.perWell && i < 3 && well) return keyCells(well)[i]!;
          return cellOf(col.kind, r[col.h]);
        });
      }),
    };
  });
}

/** A value as the text a key/value cell holds (Project and Well terms take text values). */
function textOf(kind: Kind, v: unknown): string | number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const cell = cellOf(kind, v);
  return cell == null || typeof cell === "object" ? undefined : cell;
}

// ---------- the Read me sheet, the template and the guide ----------

export function readMe(carriedNot: string[] = []): XSheet {
  const rows: XCell[][] = [
    [`${FORMAT_NAME}, version ${FORMAT_VERSION}`],
    ["Fill the sheets you have and leave the rest empty or delete them. Only Project (effective_month) and Wells are needed; everything else is optional."],
    ["Which well a row is for: well_id, api or well_name (any one, matched in that order). Interests are decimals (0.375); _pct columns are percents (4.6)."],
    ["Dates: YYYY-MM (2027-03); a date in the month or an Excel date is fine. Blank cells mean not set. Headers can be in any order; extra columns are skipped."],
    ["From another program: export its well list, monthly production, forecasts (decline parameters), ownership, prices and costs as reports or spreadsheets, then copy the columns into these sheets."],
    ["Excel: one workbook with these sheet names. CSV: one file per sheet, named for the sheet (wells.csv, production.csv, well-terms.csv…), picked together or in a .zip."],
    [],
    ...SHEETS.map((s) => [s.name, s.what] as XCell[]),
  ];
  if (carriedNot.length) rows.push([], ["Not in this workbook"], ...carriedNot.map((x) => ["", x] as XCell[]));
  return { name: "Read me", header: ["AIsopach project workbook"], rows, widths: [26, 140] };
}

const example = (spec: SheetSpec): XCell[] => colsOf(spec).map((col) => (col.ex === undefined ? null : col.ex));

/** The blank template: every sheet with its header, one example row where a sheet has one, and the lists of terms. */
export function templateSheets(): XSheet[] {
  const sheets: XSheet[] = [readMe()];
  for (const spec of SHEETS) {
    let rows: XCell[][] = [];
    if (spec.name === "Project")
      rows = [
        ["format", FORMAT_NAME],
        ["format_version", FORMAT_VERSION],
        ["project_name", "My project"],
        ["effective_month", "2026-12"],
        ["oil_price", 70],
        ["gas_price", 3.5],
      ];
    else if (spec.cols.some((col) => col.ex !== undefined)) rows = [example(spec)];
    sheets.push({ name: spec.name, header: colsOf(spec).map((col) => col.h), rows, widths: colsOf(spec).map((col) => Math.min(40, Math.max(12, col.h.length + 2))) });
  }
  sheets.push(termsSheet());
  return sheets;
}

/** Every column and term with what it means, as a sheet. */
export function termsSheet(): XSheet {
  const rows: XCell[][] = [];
  for (const spec of SHEETS) for (const col of colsOf(spec)) rows.push([spec.name, col.h, kindLabel(col), col.help]);
  for (const t of PROJECT_TERMS) rows.push(["Project (key)", t.term, kindLabel(t), t.help]);
  for (const t of WELL_TERMS) rows.push(["Well terms (term)", t.term, kindLabel(t), t.help]);
  return { name: "Columns", header: ["Sheet", "Column or key", "Type", "What it means"], rows, widths: [22, 32, 28, 120] };
}

export function kindLabel(x: { kind: Kind; opts?: readonly string[] }): string {
  switch (x.kind) {
    case "enum":
      return `one of: ${x.opts?.join(", ")}`;
    case "dec":
      return "decimal 0 to 1";
    case "pct":
      return "percent";
    case "plist":
      return "percents; separated";
    case "list":
      return "numbers; separated";
    case "names":
      return "names; separated";
    case "month":
      return "month YYYY-MM";
    case "date":
      return "date YYYY-MM-DD";
    case "period":
      return "year or YYYY-MM";
    case "bool":
      return "yes or no";
    case "int":
      return "whole number";
    case "num":
      return "number";
    default:
      return "text";
  }
}

/** The guide (docs/forecast/PROJECT-WORKBOOK.md), written from the same spec so it cannot drift. */
export function guideMarkdown(): string {
  const out: string[] = [
    `# ${FORMAT_NAME}`,
    "",
    `Format version ${FORMAT_VERSION}. This file is written from \`applications/app/src/exchange.ts\`; a test fails when the two differ.`,
    "",
    "AIsopach's own file layout for bringing a whole project in from Excel or CSV, and for writing one out. It is built",
    "around AIsopach's project model and nothing else. Someone moving from another program fills it from that",
    "program's ordinary reports and exports (well lists, monthly production, decline parameters, ownership, prices,",
    "costs) or from their own spreadsheets.",
    "",
    "- Portfolio > **From a project workbook** reads an .xlsx, CSV files picked together, or a .zip of CSV files, into a new project.",
    "- Portfolio > **Blank workbook** downloads the template; each project row has **Workbook out** (Excel) and **as CSV** (a .zip of CSV files).",
    "- Only Project (`effective_month`) and Wells are needed. Every other sheet is optional; leave it out or empty.",
    "- Which well a row is for: `well_id`, `api` or `well_name`, any one, matched in that order.",
    "- Interests (`wi`, `nri`, chances) are decimals (0.375). Columns ending `_pct` are percents (4.6 for 4.6%).",
    "- Months are YYYY-MM; a date in the month, an Excel date or `Mar 2027` also read. Blank means not set.",
    "- Headers can be in any order and any case; rows above the header (titles, notices) are skipped; unknown columns are skipped with a warning.",
    "- Nothing is brought in when there is an error: the import lists every problem with its sheet, line and column.",
    "",
    "## Units",
    "",
    "- Production: bbl, mcf, days, gross (8/8).",
    "- Forecast rates: bbl or mcf a day; `rate_unit` per_month reads monthly rates (divided by 30.4375).",
    "- Declines: percent a year, nominal by default; `decline_type` secant or tangent reads effective declines.",
    "  Secant: nominal = ((1 - De)^-b - 1) / b (or -ln(1 - De) when b = 0). Tangent: nominal = -ln(1 - De). Terminal declines: -ln(1 - De).",
    "- GOR: mcf/bbl, or scf/bbl with `unit`. WOR: bbl/bbl. NGL yield: bbl/MMcf.",
    "- Money: US dollars; investments take `amount_unit` $, $K (or M$) or $MM.",
    "",
  ];
  for (const s of SHEETS) {
    out.push(`## ${s.name}`, "", s.what, "", "| Column | Type | What it means |", "|---|---|---|");
    for (const col of colsOf(s)) out.push(`| \`${col.h}\`${col.req ? " (required)" : ""} | ${kindLabel(col)} | ${col.help} |`);
    out.push("");
    if (s.name === "Project") {
      out.push("Keys:", "", "| Key | Type | What it means |", "|---|---|---|");
      for (const t of PROJECT_TERMS) out.push(`| \`${t.term}\` | ${kindLabel(t)} | ${t.help} |`);
      out.push("");
    }
    if (s.name === "Well terms") {
      out.push("Terms:", "", "| Term | Type | What it means |", "|---|---|---|");
      for (const t of WELL_TERMS) out.push(`| \`${t.term}\` | ${kindLabel(t)} | ${t.help} |`);
      out.push("");
    }
  }
  out.push(
    "## Not carried",
    "",
    "Everything that drives a forecast or the economics is in the workbook. What is not: forecast review marks, hurdles by",
    "subcategory, the exchange rate table, saved bookings, the bank terms, saved reports and export formats, lookup tables,",
    "saved import layouts, graph setups, the History log and display preferences. Writing a project out lists what it",
    "holds of these on the Read me sheet.",
    "",
  );
  return out.join("\n");
}

// ---------- files ----------

/** The workbook as an Excel file (with the Read me first and the column list last). */
export function projectXlsx(book: Book, name: string): Uint8Array {
  const tables = projectTables(book, name);
  return xlsx([
    readMe(notCarried(book)),
    ...tables.map((t) => ({ name: t.spec.name, header: colsOf(t.spec).map((col) => col.h), rows: t.rows })),
    termsSheet(),
  ]);
}

/** A sheet's CSV file name: "Well terms" → "well-terms.csv". */
export const csvName = (sheet: string) => `${sheet.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;

/** The workbook as CSV files in a zip, one per sheet with rows (Project and Wells always). */
export function projectCsvZip(book: Book, name: string): Uint8Array {
  const enc = new TextEncoder();
  const files: [string, Uint8Array][] = [];
  for (const t of projectTables(book, name)) {
    if (!t.rows.length && t.spec.name !== "Project" && t.spec.name !== "Wells") continue;
    const lines = [csvLine(colsOf(t.spec).map((col) => col.h)), ...t.rows.map((r) => csvLine(r.map((x) => (x == null || typeof x === "object" ? "" : x))))];
    files.push([csvName(t.spec.name), enc.encode(lines.join("\n") + "\n")]);
  }
  files.push(["README.txt", enc.encode(readMe(notCarried(book)).rows.map((r) => r.filter((x) => x != null).join("  ")).join("\n") + "\n")]);
  return zip(files);
}

/** The blank template as an Excel file. */
export function templateXlsx(): Uint8Array {
  return xlsx(templateSheets());
}
