# AIsopach project workbook

Format version 1. This file is written from `applications/app/src/exchange.ts`; a test fails when the two differ.

AIsopach's own file layout for bringing a whole project in from Excel or CSV, and for writing one out. It is built
around AIsopach's project model and nothing else. Someone moving from another program fills it from that
program's ordinary reports and exports (well lists, monthly production, decline parameters, ownership, prices,
costs) or from their own spreadsheets.

- Portfolio > **From a project workbook** reads an .xlsx, CSV files picked together, or a .zip of CSV files, into a new project.
- Portfolio > **Blank workbook** downloads the template; each project row has **Workbook out** (Excel) and **as CSV** (a .zip of CSV files).
- Only Project (`effective_month`) and Wells are needed. Every other sheet is optional; leave it out or empty.
- Which well a row is for: `well_id`, `api` or `well_name`, any one, matched in that order.
- Interests (`wi`, `nri`, chances) are decimals (0.375). Columns ending `_pct` are percents (4.6 for 4.6%).
- Months are YYYY-MM; a date in the month, an Excel date or `Mar 2027` also read. Blank means not set.
- Headers can be in any order and any case; rows above the header (titles, notices) are skipped; unknown columns are skipped with a warning.
- Nothing is brought in when there is an error: the import lists every problem with its sheet, line and column.

## Units

- Production: bbl, mcf, days, gross (8/8).
- Forecast rates: bbl or mcf a day; `rate_unit` per_month reads monthly rates (divided by 30.4375).
- Declines: percent a year, nominal by default; `decline_type` secant or tangent reads effective declines.
  Secant: nominal = ((1 - De)^-b - 1) / b (or -ln(1 - De) when b = 0). Tangent: nominal = -ln(1 - De). Terminal declines: -ln(1 - De).
- GOR: mcf/bbl, or scf/bbl with `unit`. WOR: bbl/bbl. NGL yield: bbl/MMcf.
- Money: US dollars; investments take `amount_unit` $, $K (or M$) or $MM.

## Project

The project's settings, one per row: a key and its value. Market terms, the economic limit and the interests taxes and costs are figured on (the same terms as Well terms) also go here, as the project's defaults.

| Column | Type | What it means |
|---|---|---|
| `key` (required) | text | A setting's name (see the list below). |
| `value` | text | Its value. |

Keys:

| Key | Type | What it means |
|---|---|---|
| `format` | text | "AIsopach project workbook". Optional on import. |
| `format_version` | whole number | 1. Optional on import. |
| `project_name` | text | The project's name. |
| `effective_month` | month YYYY-MM | Effective date, YYYY-MM: the forecast starts the month after. Required. |
| `reporting` | one of: prms, sec | Reporting basis: SPE-PRMS or SEC. |
| `oil_price` | number | Flat oil price, $/bbl (used when no price deck is active). |
| `gas_price` | number | Flat gas price, $/MMBtu. |
| `sec_average_prices` | yes or no | The flat prices are the SEC twelve-month first-day-of-month averages. |
| `price_deck` | text | The price deck the project runs on (deck_id or deck name from Price decks); blank for the flat prices. |
| `cost_escalation_pct` | percent | Operating cost escalation a year. |
| `capital_escalation_pct` | percent | Capital escalation a year (blank: the cost escalation). |
| `escalation_start` | month YYYY-MM | Escalation starts this month (blank: the first forecast month). |
| `volumes` | one of: midpoint, calendar | midpoint: rate at mid-month times the month's days; calendar: the rate integrated over calendar days. |
| `discounting` | one of: midMonth, endMonth, continuous | How cash is discounted. |
| `discount_date` | date YYYY-MM-DD | Discount to this date, YYYY-MM-DD (blank: the first forecast day). |
| `pw_rates_pct` | percents; separated | Extra present worth rates shown on reports, percents separated by semicolons (10;15;20). |
| `country` | text | Where the project is (new wells start here). |
| `state_or_province` | text | State or province code for new wells. |
| `version_names` | names; separated | Every version (qualifier) name in the project, semicolon separated, in order. |
| `use_forecast` | names; separated | Versions the forecast runs on, tried in order (blank: the wells' own inputs). |
| `use_ownership` | names; separated | Versions the interests run on, tried in order. |
| `use_costs` | names; separated | Versions the costs run on, tried in order. |
| `use_prices` | names; separated | Versions the prices and market terms run on, tried in order. |
| `active_scenario` | text | The scenario the project runs on (scenario_id or name from Scenarios; blank: Default). |
| `min_irr_pct` | percent | Case selection hurdle: minimum return. |
| `min_pv_ratio` | number | Case selection hurdle: minimum PV10 / capital. |
| `max_payout_years` | number | Case selection hurdle: longest payout, years. |
| `min_pv10` | number | Case selection hurdle: minimum PV10, $. |
| `id_codes` | names; separated | The ID codes wells carry (semicolon separated; blank: the standard list). |
| `reservoirs` | names; separated | The project's reservoirs (formations) list. |
| `subcategories` | names; separated | The subcategories offered. |
| `schedule_name` | text | Drilling schedule: its name (the wells, in order, are on Drilling order). |
| `schedule_rigs` | whole number | Drilling schedule: rigs. |
| `schedule_first_spud` | date YYYY-MM-DD | Drilling schedule: the first spud, YYYY-MM-DD. |
| `schedule_days_per_well` | number | Drilling schedule: rig days a well, spud to rig release. |
| `schedule_spud_to_first_prod_days` | number | Drilling schedule: days from spud to first production. |
| `ni51` | yes or no | Report under NI 51-101 (Canada). |
| `canada_cad_per_usd` | number | Canada: Canadian dollars per US dollar, for Crown royalties. |
| `canada_price_escalation_pct` | percent | Canada: NI 51-101 forecast case price escalation a year. |
| `canada_cost_escalation_pct` | percent | Canada: forecast case cost escalation a year. |
| `canada_federal_tax_pct` | percent | Canada: federal corporate income tax rate. |
| `canada_provincial_tax_pct_ab` | percent | Canada: Alberta corporate income tax rate. |
| `canada_provincial_tax_pct_bc` | percent | Canada: British Columbia corporate income tax rate. |
| `canada_provincial_tax_pct_sk` | percent | Canada: Saskatchewan corporate income tax rate. |
| `canada_provincial_tax_pct_other` | percent | Canada: other provinces' corporate income tax rate. |
| `canada_cde_share_pct` | percent | Canada: share of capital that is Canadian development expense. |
| `canada_pool_cee` | number | Canada: opening CEE pool, C$. |
| `canada_pool_cde` | number | Canada: opening CDE pool, C$. |
| `canada_pool_cogpe` | number | Canada: opening COGPE pool, C$. |
| `canada_pool_ucc41` | number | Canada: opening Class 41 UCC, C$. |
| `canada_sk_incentive_rate_pct` | percent | Saskatchewan: incentive royalty rate. |
| `canada_sk_incentive_m3` | number | Saskatchewan: incentive volume, m3. |
| `canada_sk_min_rate_pct` | percent | Saskatchewan: lowest royalty rate. |
| `canada_sk_max_rate_pct` | percent | Saskatchewan: highest royalty rate. |
| `canada_sk_low_price_cad_m3` | number | Saskatchewan: price at the lowest rate, C$/m3. |
| `canada_sk_high_price_cad_m3` | number | Saskatchewan: price at the highest rate, C$/m3. |
| `oil_differential` | number | Added to the oil price, $/bbl (negative for a discount). |
| `gas_differential` | number | Added to the gas price, $/MMBtu (negative for a discount). |
| `btu_factor` | number | Gas heating value, MMBtu per mcf. |
| `ngl_price_pct_of_oil` | percent | NGL price as a percent of the oil price. |
| `ngl_yield_bbl_per_mmcf` | number | NGL made per MMcf of gas, bbl. |
| `gathering_per_mcf` | number | Gas gathering and transport, $/mcf. |
| `transport_per_bbl` | number | Oil transport, $/bbl. |
| `severance_oil_pct` | percent | Oil severance (production) tax, percent of revenue. |
| `severance_gas_pct` | percent | Gas severance tax, percent of revenue. |
| `severance_ngl_pct` | percent | NGL severance tax, percent of revenue (blank: the oil rate). |
| `ad_valorem_pct` | percent | Ad valorem tax, percent of revenue. |
| `water_disposal_per_bbl` | number | Water disposal, $/bbl of water. |
| `shrink_pct` | percent | Gas shrinkage: percent of wellhead gas used as fuel, flared or taken out in processing. |
| `processing_per_mcf` | number | Gas processing fee, $/wellhead mcf. |
| `pop_pct` | percent | Percent of proceeds: your share of residue gas and NGL value (blank: 100). |
| `ngl_transport_frac_per_bbl` | number | NGL transport and fractionation, $/bbl. |
| `limit_mode` | one of: cashflow, rate, both, none | What ends a well: its cash flow, a minimum rate, either, or nothing. |
| `limit_loss_allowed_per_month` | number | Operating loss allowed a month before the limit, $. |
| `limit_months_in_a_row` | whole number | Months in a row below the limit before the well ends. |
| `limit_min_boe_per_day` | number | Minimum gross rate, BOE a day. |
| `limit_min_oil_per_day` | number | Minimum gross oil rate, bbl a day. |
| `limit_min_gas_per_day` | number | Minimum gross gas rate, mcf a day. |
| `limit_max_life_months` | whole number | Longest life, months from the first forecast month. |
| `limit_min_life_months` | whole number | The limit is not tested before this many months. |
| `limit_exclude_overhead` | yes or no | Leave overhead out of the cash flow the limit tests. |
| `limit_cut` | one of: first, last, max | first: end at the first losing run; last: run to the last month that clears; max: stop where cumulative cash flow peaks. |
| `limit_stop_month` | month YYYY-MM | The well stops this month whatever its cash flow. |
| `taxes_on` | one of: nri, wi, gross | Severance taxes figured on the revenue interest (nri), the working interest (wi) or 8/8 (gross). |
| `ad_valorem_on` | one of: nri, wi, gross | Ad valorem tax figured on nri, wi or gross. |
| `opex_on` | one of: nri, wi, gross | Operating costs figured on nri, wi or gross. |
| `capex_on` | one of: nri, wi, gross | Capital figured on nri, wi or gross. |

## Wells

One row per well (and per well and version). The facts, the interests, how each stream is forecast, costs and the price and tax choices.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `lease` | text | Lease or unit name (wells with the same lease are grouped; see Leases). |
| `field` | text | Field name. |
| `operator` | text | Operator. |
| `county` | text | County or parish. |
| `state` | text | State or province code (TX, NM, AB). |
| `country` | text | Country. |
| `basin` | text | Basin. |
| `formation` | text | Producing formation or landing zone. |
| `lateral_ft` | number | Completed lateral length, ft. |
| `surface_lat` | number | Surface latitude, WGS84 decimal degrees. |
| `surface_lon` | number | Surface longitude, WGS84 decimal degrees (negative west). |
| `bottom_lat` | number | Bottom-hole latitude, WGS84. |
| `bottom_lon` | number | Bottom-hole longitude, WGS84. |
| `category` | one of: PDP, PDNP, PUD, PROB, POSS, C1, C2, C3, U1, U2, U3 | Reserve or resource category. |
| `subcategory` | text | Your own subcategory under the category. |
| `major_phase` | one of: oil, gas | Main product (blank: from the forecast). |
| `booked_month` | month YYYY-MM | Month an undeveloped location was first booked as proved (SEC five-year rule). |
| `development_month` | month YYYY-MM | Development month (blank: first capital, else first production). |
| `chance_of_development` | decimal 0 to 1 | PRMS chance of development, 0 to 1. |
| `chance_of_discovery` | decimal 0 to 1 | PRMS chance of discovery, 0 to 1 (prospective resources). |
| `maturity_subclass` | text | PRMS project maturity subclass. |
| `notes` | text | Your notes on the well. |
| `interest` | one of: wi, royalty, orri | What is owned: working interest (wi), mineral or royalty (royalty), or overriding royalty (orri). |
| `deductions` | one of: bears, free | Royalty and ORRI only: bears post-production costs, or free of them. |
| `net_acres` | number | Net mineral or royalty acres. |
| `wi` | decimal 0 to 1 | Working interest, a decimal (0.5). 0 for a royalty or ORRI. |
| `nri` | decimal 0 to 1 | Net revenue interest, a decimal (0.375); the oil interest when gas and NGL differ. |
| `nri_gas` | decimal 0 to 1 | Gas revenue interest when it differs from nri. |
| `nri_ngl` | decimal 0 to 1 | NGL revenue interest when it differs from nri. |
| `lease_nri` | decimal 0 to 1 | The lease's revenue interest (8/8), to check nri against wi × lease NRI. |
| `lease_end` | month YYYY-MM | Month the lease ends: an ORRI's revenue stops there. |
| `npi_pct` | percent | A net profits interest this working interest pays, percent of profit. |
| `npi_recovers_capital` | yes or no | The net profits interest is paid only once capital is recovered too. |
| `npi_from` | month YYYY-MM | The net profits interest starts this month. |
| `oil_method` | one of: fit, manual, segments, ratio | How oil is forecast: fit to history, manual (by hand, see Forecast), segments (see Forecast). Blank: fit, or the type curve with no history. |
| `gas_method` | one of: fit, manual, segments, ratio | How gas is forecast; ratio: from oil by the GOR on Ratios. |
| `water_method` | one of: fit, manual, segments, ratio | How water is forecast; ratio: from oil by the WOR on Ratios. Blank: no water forecast set. |
| `fit_form` | one of: exponential, hyperbolic, harmonic | Force the fitted decline shape (blank: the fit chooses). |
| `fit_from` | month YYYY-MM | Fit only from this month on. |
| `first_prod_month` | month YYYY-MM | First production month for a well with no history (an undeveloped location). |
| `type_curve_name` | text | The type curve's name, for reference. |
| `type_curve_factor` | number | Share of the type curve's volumes this well makes (1 = all). |
| `case_multiplier` | number | Case multiplier (2 for two identical wells). |
| `oil_multiplier` | number | Oil volume multiplier. |
| `gas_multiplier` | number | Gas volume multiplier. |
| `water_multiplier` | number | Water volume multiplier. |
| `loe_per_month` | number | Fixed operating cost, $ a month, 8/8. Blank: 0. |
| `loe_per_boe` | number | Variable operating cost, $ per gross BOE. Blank: 0. |
| `loe_per_bbl_oil` | number | Variable operating cost, $ per gross bbl of oil. |
| `loe_per_mcf_gas` | number | Variable operating cost, $ per gross mcf of gas. |
| `overhead_per_month` | number | Overhead, $ a month. |
| `plugging_cost` | number | Plugging and abandonment, $ 8/8, charged when the well stops. |
| `salvage_value` | number | Salvage, $ 8/8, credited when the well stops. |
| `capital_escalation_pct` | percent | This well's capital escalation a year (blank: the project's). |
| `escalation_start` | month YYYY-MM | This well's escalation start (blank: the project's). |
| `price_deck` | text | A price deck for this well other than the project's (deck_id or deck name). |
| `differential_area` | text | The differential area this well takes (area_id or name; none for no area; blank: the first that matches). |
| `tax_model` | text | A tax model from Tax models (model_id or name) in place of a state's rates. |
| `severance_state` | text | Severance from this state's table (TX, NM, OK…) instead of the project's rates. |
| `severance_incentive` | text | A state incentive's id (for example a high-cost gas exemption). |
| `severance_incentive_until` | month YYYY-MM | The incentive runs to this month. |
| `report_skip` | yes or no | Leave this well out of every report. |
| `report_no_volumes` | yes or no | Show no volumes for this well on reports. |
| `report_no_cash` | yes or no | Show no money for this well on reports. |
| `report_gross_out_of_totals` | yes or no | Keep its gross volumes out of report totals. |
| `location_system` | text | The coordinate system location_x and location_y are in: an EPSG code (EPSG:4267 NAD27 lat/long, EPSG:32039 Texas Central…) or custom. |
| `location_custom` | text | A proj4 or WKT definition when location_system is custom. |
| `location_x` | number | Surface x (easting or longitude) in location_system. |
| `location_y` | number | Surface y (northing or latitude) in location_system. |
| `location_bh_x` | number | Bottom-hole x in location_system. |
| `location_bh_y` | number | Bottom-hole y in location_system. |
| `legal_system` | one of: PLSS, DLS, NTS, Texas, Offshore, Other | The legal description's system. |
| `legal_description` | text | Legal description (section, township, range; abstract and survey…). |
| `ground_elevation_ft` | number | Ground elevation, ft. |
| `well_number` | text | Well number. |
| `well_status` | text | Well status (Producing, Shut in, Temporarily abandoned, Plugged, Drilling, Permitted, Injecting, Disposal, Location, or your own). |
| `spud_date` | date YYYY-MM-DD | Spud date. |
| `completion_date` | date YYYY-MM-DD | Completion date. |
| `first_prod_date` | date YYYY-MM-DD | First production date. |
| `total_depth_ft` | number | Total (measured) depth, ft. |
| `tvd_ft` | number | True vertical depth, ft. |
| `kb_elevation_ft` | number | Wellbore elevation, ft. |
| `perf_top_ft` | number | Top perforation, ft. |
| `perf_bottom_ft` | number | Bottom perforation, ft. |
| `stages` | number | Frac stages. |
| `proppant_lbs` | number | Proppant, lb. |
| `frac_fluid_bbl` | number | Frac fluid, bbl. |
| `zone_above` | text | Behind-pipe zone: the well of the zone above (well_id, api or name); this zone starts when that one stops. |
| `zone_start` | one of: after, date | Behind-pipe zone: start after the zone above stops (after, the default) or on a date. |
| `zone_start_month` | month YYYY-MM | Behind-pipe zone: the start month for a date start. |
| `zone_delay_months` | number | Behind-pipe zone: months from the zone above stopping to first production here. |
| `zone_recompletion_cost` | number | Behind-pipe zone: recompletion cost, $ 8/8. |
| `canada_province` | one of: AB, BC, SK, other | Canadian Crown royalty: the province (AB, BC, SK or other). |
| `crown_share` | decimal 0 to 1 | Canadian Crown royalty: share of the interest on Crown land, 0 to 1. |
| `product_type` | one of: Light and medium crude oil, Heavy crude oil, Tight oil, Bitumen, Conventional natural gas, Shale gas, Coal bed methane | NI 51-101 product type. |
| `tvd_m` | number | Canadian Crown royalty (C*): true vertical depth, m. |
| `tll_m` | number | Canadian Crown royalty (C*): total lateral length, m. |
| `proppant_t` | number | Canadian Crown royalty (C*): proppant placed, tonnes. |
| `prior_revenue_cad` | number | Canadian Crown royalty (C*): revenue already earned before the effective date, C$. |
| `dev_project` | text | Prospect: the development project it starts from (project_id or name from Development projects). |
| `dev_offset_days` | number | Prospect: days after the project start that this case starts. |
| `parent_well` | text | Child (incremental) case: its parent well (well_id, api or name). |
| `parent_linked` | names; separated | Child case: the data kept linked to the parent, semicolon separated (forecast, ownership, costs, prices, info). |

## Production

Monthly production history, gross (8/8), one row per well and month.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `month` (required) | month YYYY-MM | The month, YYYY-MM (a date in the month is fine). |
| `oil_bbl` | number | Oil (and condensate), bbl. |
| `gas_mcf` | number | Gas, mcf. |
| `water_bbl` | number | Water, bbl. |
| `ngl_bbl` | number | NGL, bbl, when reported separately. |
| `days_on` | number | Days produced in the month. |

## Forecast

Decline segments, curves set by hand and type curves, per stream.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `stream` (required) | one of: oil, gas, water | oil, gas or water. |
| `set` | one of: segments, by_hand, type_curve | segments: one row per segment, in order. by_hand: the decline set by hand (one row, kind arps). type_curve: the type curve an undeveloped well uses (one arps row each for oil and gas). Blank: by_hand when the stream's method is manual, else segments. |
| `step` | whole number | Segment order, 1, 2, 3 (blank: the order of the rows). |
| `kind` | one of: arps, flat, ramp, linear, sedm, duong, table | arps (hyperbolic, exponential or harmonic), flat, ramp (qi to q_end over months), linear (qi plus slope a month), sedm (stretched exponential), duong, table (one rate a month). |
| `months` | number | Segment length, months (blank on the last segment: to the end). |
| `qi` | number | Starting rate, bbl or mcf per day (or per month, see rate_unit). Blank on a later segment: where the one before ended. |
| `q_end` | number | Ramp only: the rate at the end of the segment. |
| `rate_unit` | one of: per_day, per_month | per_day (default) or per_month, for qi, q_end, slope and rates. |
| `di` | number | Initial decline, percent a year (see decline_type). |
| `b` | number | Arps b exponent (0 exponential, 1 harmonic). |
| `dmin` | number | Terminal (minimum) decline, percent a year; the curve turns exponential there. |
| `decline_type` | one of: nominal, secant, tangent | nominal (default): the instantaneous rate a year. secant: effective, the drop over the first year (1 - q1/qi). tangent: effective, 1 - exp(-nominal). |
| `form` | one of: exponential, hyperbolic, harmonic | Force the Arps shape (blank: from b). |
| `slope` | number | Linear only: change in rate a month. |
| `tau` | number | SEDM only: tau, months. |
| `n` | number | SEDM only: n. |
| `a` | number | Duong only: a. |
| `m` | number | Duong only: m. |
| `t0` | number | SEDM and Duong: months already run on the curve at the segment start. |
| `rates` | numbers; separated | Table only: the rates, one a month, semicolon separated. |
| `shift_months` | number | First segment row only: months from first production to the forecast start that the segments are measured from. |
| `end_months` | number | First segment row only: the stream stops this many months after the forecast start (a minor product's own end). |
| `note` | text | A note on the segment. |

## Ratios

Gas from oil (GOR), water from oil (WOR) and NGL yield, each a trend of one or more steps.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `ratio` (required) | one of: gor, wor, ngl_yield | gor, wor or ngl_yield. |
| `step` | whole number | Order of the steps (blank: the order of the rows). |
| `value` (required) | number | The ratio at the start of the step. |
| `end_value` | number | The ratio at the end of the step (blank: flat). |
| `months` | number | Length of the step, months (blank on the last: to the end). |
| `unit` | one of: mcf/bbl, scf/bbl, bbl/bbl, bbl/mmcf | GOR: mcf/bbl (default) or scf/bbl. WOR: bbl/bbl. NGL yield: bbl/mmcf. |

## Reversions

The interest after payout, a date, a return or a volume (one row per well and version).

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `trigger` (required) | one of: payout, month, irr, volume | payout, month (a date), irr (a return hurdle) or volume. |
| `payout_multiple` | number | Payout: the multiple of capital (1 = simple payout). |
| `payout_basis` | one of: net, gross | Payout on the net or gross (8/8) cash flow. |
| `payout_includes_investments` | yes or no | Count investments in what must be paid out (blank: yes). |
| `payout_interest_pct` | percent | Interest charged on the unpaid balance, a year. |
| `payout_discount_pct` | percent | Discount rate on the cash flows counted toward payout, a year. |
| `reversion_month` | month YYYY-MM | Month: the reversion month. |
| `irr_hurdle_pct` | percent | IRR: the return the cash flow must earn first. |
| `cum_boe` | number | Volume: gross BOE from the first forecast month. |
| `wi_after` (required) | decimal 0 to 1 | Working interest after. |
| `nri_after` (required) | decimal 0 to 1 | Revenue interest after. |
| `nri_gas_after` | decimal 0 to 1 | Gas revenue interest after, when it differs. |
| `nri_ngl_after` | decimal 0 to 1 | NGL revenue interest after, when it differs. |

## Investments

Capital: one row per investment line.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `month` (required) | month YYYY-MM | Month spent. |
| `amount` (required) | number | Amount, 8/8, before the multiplier. |
| `amount_unit` | one of: $, $K, $MM | $ (default), $K (thousands; M$ also read) or $MM (millions). |
| `category` | text | Drilling, Completion, Facilities, Workover, Recompletion, Leasehold, Plugging, Other, or your own. |
| `intangible_pct` | percent | Intangible (IDC) share (blank: the category's default). |
| `multiplier` | number | Applied to the amount (0.5 for a half share). |
| `in_service_days` | number | Days after spending that the asset goes into service. |
| `wi` | decimal 0 to 1 | This line's own working interest (blank: the well's). |
| `note` | text | A note. |

## Expenses

Operating costs that change by date: each row holds from its month until the next; a blank keeps the value before it.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `from_month` (required) | month YYYY-MM | Month the costs start. |
| `loe_per_month` | number | Fixed operating cost, $ a month. |
| `loe_per_boe` | number | $ per gross BOE. |
| `loe_per_bbl_oil` | number | $ per gross bbl of oil. |
| `loe_per_mcf_gas` | number | $ per gross mcf of gas. |
| `overhead_per_month` | number | Overhead, $ a month. |
| `water_per_bbl` | number | Water disposal, $/bbl. |

## Well terms

A well's own market terms (differentials, shrinkage, taxes), economic limit, the interests its taxes and costs are figured on, and income tax, over the project's: one row per term.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `term` (required) | text | A term's name (see the list below). |
| `value` | text | Its value. |

Terms:

| Term | Type | What it means |
|---|---|---|
| `oil_differential` | number | Added to the oil price, $/bbl (negative for a discount). |
| `gas_differential` | number | Added to the gas price, $/MMBtu (negative for a discount). |
| `btu_factor` | number | Gas heating value, MMBtu per mcf. |
| `ngl_price_pct_of_oil` | percent | NGL price as a percent of the oil price. |
| `ngl_yield_bbl_per_mmcf` | number | NGL made per MMcf of gas, bbl. |
| `gathering_per_mcf` | number | Gas gathering and transport, $/mcf. |
| `transport_per_bbl` | number | Oil transport, $/bbl. |
| `severance_oil_pct` | percent | Oil severance (production) tax, percent of revenue. |
| `severance_gas_pct` | percent | Gas severance tax, percent of revenue. |
| `severance_ngl_pct` | percent | NGL severance tax, percent of revenue (blank: the oil rate). |
| `ad_valorem_pct` | percent | Ad valorem tax, percent of revenue. |
| `water_disposal_per_bbl` | number | Water disposal, $/bbl of water. |
| `shrink_pct` | percent | Gas shrinkage: percent of wellhead gas used as fuel, flared or taken out in processing. |
| `processing_per_mcf` | number | Gas processing fee, $/wellhead mcf. |
| `pop_pct` | percent | Percent of proceeds: your share of residue gas and NGL value (blank: 100). |
| `ngl_transport_frac_per_bbl` | number | NGL transport and fractionation, $/bbl. |
| `limit_mode` | one of: cashflow, rate, both, none | What ends a well: its cash flow, a minimum rate, either, or nothing. |
| `limit_loss_allowed_per_month` | number | Operating loss allowed a month before the limit, $. |
| `limit_months_in_a_row` | whole number | Months in a row below the limit before the well ends. |
| `limit_min_boe_per_day` | number | Minimum gross rate, BOE a day. |
| `limit_min_oil_per_day` | number | Minimum gross oil rate, bbl a day. |
| `limit_min_gas_per_day` | number | Minimum gross gas rate, mcf a day. |
| `limit_max_life_months` | whole number | Longest life, months from the first forecast month. |
| `limit_min_life_months` | whole number | The limit is not tested before this many months. |
| `limit_exclude_overhead` | yes or no | Leave overhead out of the cash flow the limit tests. |
| `limit_cut` | one of: first, last, max | first: end at the first losing run; last: run to the last month that clears; max: stop where cumulative cash flow peaks. |
| `limit_stop_month` | month YYYY-MM | The well stops this month whatever its cash flow. |
| `taxes_on` | one of: nri, wi, gross | Severance taxes figured on the revenue interest (nri), the working interest (wi) or 8/8 (gross). |
| `ad_valorem_on` | one of: nri, wi, gross | Ad valorem tax figured on nri, wi or gross. |
| `opex_on` | one of: nri, wi, gross | Operating costs figured on nri, wi or gross. |
| `capex_on` | one of: nri, wi, gross | Capital figured on nri, wi or gross. |
| `income_tax` | yes or no | Run income tax for this well. |
| `federal_rate_pct` | percent | Federal income tax rate. |
| `state_rate_pct` | percent | State income tax rate. |
| `idc_pct` | percent | Intangible share of drilling cost. |
| `idc_expensed_pct` | percent | Share of IDC expensed in the year spent. |
| `tangible_method` | one of: macrs7, uop | Tangible depreciation: 7-year MACRS or units of production. |
| `depletion_method` | one of: cost, percentage, greater | Depletion: cost, percentage, or the greater of the two. |
| `pct_depletion_rate_pct` | percent | Percentage depletion rate. |
| `pct_depletion_cap_pct` | percent | Percentage depletion cap, percent of net income. |
| `leasehold_cost` | number | Leasehold cost for cost depletion, $. |
| `loss_carryforward` | yes or no | Carry losses forward. |
| `severance_deductible` | yes or no | Severance tax is deductible. |

## Market over time

Market terms that change by date for a well: one row per month and term; each holds until the next row for that term.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `from_month` (required) | month YYYY-MM | Month the term changes. |
| `term` (required) | text | A market term (oil_differential, shrink_pct…). |
| `value` | text | Its value from that month. |

## Contract prices

A fixed realized price for a period (a contract or hedge), in place of the deck less the differential.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` | text | Blank for the well's own inputs; a version name (qualifier) for that version's inputs. See the Versions sheet. |
| `from_month` (required) | month YYYY-MM | First month. |
| `to_month` | month YYYY-MM | Last month (blank: to the end). |
| `oil` | number | Oil price, $/bbl. |
| `gas` | number | Gas price, $/mcf. |
| `ngl` | number | NGL price, $/bbl. |

## Versions

Which wells have versions (qualifiers) of their inputs, and the sections each version holds. A version replaces a whole section: fill the version's rows on Wells and the other sheets for each section it holds.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `version` (required) | text | The version's name. |
| `sections` (required) | names; separated | The sections it holds, semicolon separated: forecast; ownership; costs; prices. |

## Well projects

Incremental projects on a well (workover, recompletion, refrac, lift): added volumes from their own first month, times their chance, against their capital.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `project_name` (required) | text | The project's name. |
| `kind` (required) | one of: workover, recompletion, refrac, new_drill, conversion, artificial_lift, facility | The kind of project. |
| `status` | one of: idea, selected, executing, complete, dropped | Idea, selected, under way (executing), done (complete) or dropped. |
| `include` | yes or no | Run inside the well's economics (blank: yes). |
| `start_month` (required) | month YYYY-MM | Month the capital is spent. |
| `months_to_first_prod` | number | Months from spending to the added volumes. |
| `capital` | number | Gross capital, $. |
| `chance_pct` | percent | Chance of success (blank: 100). |
| `oil_qi` | number | Added oil, bbl a day at first production. |
| `oil_di` | number | Its decline, nominal percent a year. |
| `oil_b` | number | Its b. |
| `oil_dmin` | number | Its terminal decline, nominal percent a year. |
| `gas_qi` | number | Added gas, mcf a day. |
| `gas_di` | number | Its decline, nominal percent a year. |
| `gas_b` | number | Its b. |
| `gas_dmin` | number | Its terminal decline, nominal percent a year. |
| `loe_change_per_month` | number | Change in operating cost a month (negative saves). |
| `plugging_change` | number | Change in plugging cost, $. |
| `arrest_pct` | percent | Share of the base decline held back from the job on. |
| `note` | text | A note. |

## ID codes

Your own codes on each well (property number, cost center, AFE…): one row per well and code.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `code` (required) | text | The code's name. |
| `value` | text | The well's value. |

## Price decks

Named price decks: escalation after the last price, and caps. The prices themselves are on Prices.

| Column | Type | What it means |
|---|---|---|
| `deck_id` (required) | text | The deck's id (any text, unique). |
| `deck_name` | text | The deck's name. |
| `oil_escalation_pct` | percent | Oil escalation a year after the last price. |
| `gas_escalation_pct` | percent | Gas escalation a year after the last price. |
| `oil_cap` | number | Oil escalation stops at this price, $/bbl. |
| `gas_cap` | number | Gas escalation stops at this price, $/MMBtu. |
| `notes` | text | Notes. |

## Prices

Each deck's prices by year or by month (before the first: the first price; between monthly points: the one before; after the last: escalated).

| Column | Type | What it means |
|---|---|---|
| `deck_id` (required) | text | The deck (deck_id or name from Price decks). |
| `period` (required) | year or YYYY-MM | A year (2027) or a month (2027-03). |
| `oil` (required) | number | Oil price, $/bbl (WTI basis). |
| `gas` (required) | number | Gas price, $/MMBtu (Henry Hub basis). |

## Differential areas

Market terms for the wells in an area (basin, state, county, formation, operator; blanks match anything), each column a market term.

| Column | Type | What it means |
|---|---|---|
| `area_id` (required) | text | The area's id (any text, unique). |
| `area_name` | text | The area's name. |
| `basin` | text | Wells in this basin. |
| `state` | text | Wells in this state. |
| `county` | text | Wells in this county. |
| `formation` | text | Wells in this formation. |
| `operator` | text | Wells with this operator. |
| `oil_differential` | number | Added to the oil price, $/bbl (negative for a discount). |
| `gas_differential` | number | Added to the gas price, $/MMBtu (negative for a discount). |
| `btu_factor` | number | Gas heating value, MMBtu per mcf. |
| `ngl_price_pct_of_oil` | percent | NGL price as a percent of the oil price. |
| `ngl_yield_bbl_per_mmcf` | number | NGL made per MMcf of gas, bbl. |
| `gathering_per_mcf` | number | Gas gathering and transport, $/mcf. |
| `transport_per_bbl` | number | Oil transport, $/bbl. |
| `severance_oil_pct` | percent | Oil severance (production) tax, percent of revenue. |
| `severance_gas_pct` | percent | Gas severance tax, percent of revenue. |
| `severance_ngl_pct` | percent | NGL severance tax, percent of revenue (blank: the oil rate). |
| `ad_valorem_pct` | percent | Ad valorem tax, percent of revenue. |
| `water_disposal_per_bbl` | number | Water disposal, $/bbl of water. |
| `shrink_pct` | percent | Gas shrinkage: percent of wellhead gas used as fuel, flared or taken out in processing. |
| `processing_per_mcf` | number | Gas processing fee, $/wellhead mcf. |
| `pop_pct` | percent | Percent of proceeds: your share of residue gas and NGL value (blank: 100). |
| `ngl_transport_frac_per_bbl` | number | NGL transport and fractionation, $/bbl. |

## Tax models

Your own severance tax models, picked per well (Wells tax_model).

| Column | Type | What it means |
|---|---|---|
| `model_id` (required) | text | The model's id (any text, unique). |
| `model_name` | text | The model's name. |
| `oil_pct` | percent | Oil tax, percent of revenue. |
| `gas_pct` | percent | Gas tax, percent of revenue. |
| `ngl_pct` | percent | NGL tax, percent of revenue (blank: the oil rate). |
| `oil_per_bbl` | number | A dollar rate on oil and NGL, $/bbl, on top. |
| `gas_per_mcf` | number | A dollar rate on gas, $/mcf, on top. |
| `local_pct` | percent | Local (county, school) tax, percent of revenue, on top. |
| `local_after_severance` | yes or no | Local tax on revenue less the severance tax paid, not on the whole revenue. |
| `credit_pool` | number | A tax credit, $, used up month by month before any of these taxes is paid. |
| `note` | text | A note. |

## Tax scales

Sliding scales and tranches for a tax model: the oil or gas rate set by price or by daily rate, one row per tier.

| Column | Type | What it means |
|---|---|---|
| `model_id` (required) | text | The tax model. |
| `stream` (required) | one of: oil, gas | oil or gas. |
| `by` (required) | one of: price, rate | price or rate (gross bbl or mcf a day). |
| `kind` (required) | one of: sliding, tranche | sliding: the whole volume at the tier's rate; tranche: each slice at its own rate. |
| `step` | whole number | Order of the tiers (blank: the order of the rows). |
| `up_to` | number | The tier runs up to this price or rate (blank on the last: no top). |
| `rate_pct` (required) | percent | The tax rate in the tier. |

## State taxes

Your changes to a state's shipped severance rates (used by wells with a severance_state).

| Column | Type | What it means |
|---|---|---|
| `state` (required) | text | State code. |
| `oil_pct` | percent | Oil tax. |
| `gas_pct` | percent | Gas tax. |
| `ngl_pct` | percent | NGL tax. |
| `oil_per_bbl` | number | $/bbl on top. |
| `gas_per_mcf` | number | $/mcf on top. |
| `local_pct` | percent | Local tax, percent of revenue. |
| `local_after_severance` | yes or no | Local tax on revenue less severance. |

## Investment categories

Investment categories and the intangible share a line in each starts with.

| Column | Type | What it means |
|---|---|---|
| `category` (required) | text | The category. |
| `intangible_pct` (required) | percent | Its intangible (IDC) share. |

## Fields

Fields wells can sit in (wells name their field on Wells; a field named there is made if it is not listed here).

| Column | Type | What it means |
|---|---|---|
| `field_name` (required) | text | The field's name. |
| `basin` | text | Basin. |
| `state` | text | State. |
| `county` | text | County. |
| `notes` | text | Notes. |

## Leases

Leases and units, with a lease-level economic limit when the wells on it stop together.

| Column | Type | What it means |
|---|---|---|
| `lease_name` (required) | text | The lease's name, as on Wells. |
| `field_name` | text | The field it is in. |
| `lease_number` | text | Lease or unit number. |
| `limit_on` | yes or no | Wells on the lease stop together when their combined cash flow stays negative. |
| `limit_months_in_a_row` | whole number | Months in a row of combined loss before they stop. |
| `shared_cost_per_month` | number | Lease costs on no well (compressor, battery), $ a month, shared by BOE. |
| `lease_plugging_cost` | number | Plugging the lease's own facilities, $. |
| `notes` | text | Notes. |

## Groups

Group cases: the group is a row on Wells (its name, category, interests), and here its type and settings. Members are on Group members.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `group_type` (required) | one of: gel, allocGel, projection, aggregate, nonGel, waterflood, sumPlot, incomeTax | gel (one economic limit), allocGel (shared costs), projection (sum history, forecast the group), aggregate (sum history and forecasts), nonGel (sum to each member's limit), waterflood, sumPlot (graph only) or incomeTax (income tax on the combined cash flow). |
| `replace_members` | yes or no | Projection, aggregate, non-GEL and waterflood: report the group instead of its members (blank: yes). |
| `shared_cost_per_month` | number | GEL: group costs on no member, $ a month. |
| `plugging_cost` | number | GEL: plugging the group's own facilities, $. |
| `months_in_a_row` | whole number | GEL: months in a row of combined loss before the members stop. |
| `allocation` | one of: boe, equal, nri | Allocation GEL: how shared costs are split. |
| `compiled_at` | text | When the group's volumes were last compiled (kept so a group read back is not shown as out of date). |
| `compiled_sig` | text | The compile check value written out with the group. |
| `waterflood_fluid_qi` | number | Waterflood: total fluid per producing well, bbl a day, from the first forecast month. |
| `waterflood_fluid_di` | number | Waterflood: its decline, nominal percent a year. |
| `waterflood_fluid_b` | number | Waterflood: its b. |
| `waterflood_fluid_dmin` | number | Waterflood: its terminal decline, nominal percent a year. |
| `waterflood_gor_scf` | number | Waterflood: gas-oil ratio, scf/bbl. |
| `income_tax` | yes or no | Income tax group: run income tax for this well. |
| `federal_rate_pct` | percent | Income tax group: federal income tax rate. |
| `state_rate_pct` | percent | Income tax group: state income tax rate. |
| `idc_pct` | percent | Income tax group: intangible share of drilling cost. |
| `idc_expensed_pct` | percent | Income tax group: share of IDC expensed in the year spent. |
| `tangible_method` | one of: macrs7, uop | Income tax group: tangible depreciation: 7-year MACRS or units of production. |
| `depletion_method` | one of: cost, percentage, greater | Income tax group: depletion: cost, percentage, or the greater of the two. |
| `pct_depletion_rate_pct` | percent | Income tax group: percentage depletion rate. |
| `pct_depletion_cap_pct` | percent | Income tax group: percentage depletion cap, percent of net income. |
| `leasehold_cost` | number | Income tax group: leasehold cost for cost depletion, $. |
| `loss_carryforward` | yes or no | Income tax group: carry losses forward. |
| `severance_deductible` | yes or no | Income tax group: severance tax is deductible. |

## Group members

The wells in each group: the group in the key columns, a member (well_id, api or name) per row, in order.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `member` (required) | text | A member well: its well_id, api or name. |

## Waterflood wells

A waterflood group's producing well count from a month on (the last holds).

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `month` (required) | month YYYY-MM | From this month. |
| `count` (required) | number | Producing wells. |

## Waterflood WOR

A waterflood group's water-oil ratio over time, bbl/bbl, in steps.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `step` | whole number | Order (blank: the order of the rows). |
| `value` (required) | number | WOR at the start of the step. |
| `end_value` | number | WOR at the end (blank: flat). |
| `months` | number | Length, months (blank on the last: to the end). |

## Scenarios

Named scenarios: their own effective date, life, discounting, price deck, versions, hurdles and wells. The wells of a listed scenario are on Scenario wells.

| Column | Type | What it means |
|---|---|---|
| `scenario_id` (required) | text | The scenario's id (any text, unique). |
| `scenario_name` | text | Its name. |
| `effective_month` | month YYYY-MM | Its effective date (blank: the project's). |
| `max_life_months` | whole number | Longest life, months (blank: the project's). |
| `discounting` | one of: midMonth, endMonth, continuous | Discounting (blank: the project's). |
| `discount_date` | date YYYY-MM-DD | Discount date (blank: the project's). |
| `price_deck` | text | A deck (deck_id or name), flat for the flat prices, blank for the project's. |
| `version_names` | names; separated | Version names this scenario knows, semicolon separated. |
| `use_forecast` | names; separated | Versions the forecast runs on, in order. |
| `use_ownership` | names; separated | Versions the interests run on, in order. |
| `use_costs` | names; separated | Versions the costs run on, in order. |
| `use_prices` | names; separated | Versions prices run on, in order. |
| `min_irr_pct` | percent | Hurdle: minimum return. |
| `min_pv_ratio` | number | Hurdle: minimum PV10 / capital. |
| `max_payout_years` | number | Hurdle: longest payout, years. |
| `min_pv10` | number | Hurdle: minimum PV10, $. |
| `wells` | one of: all, listed | all (every well, the default) or listed (the wells on Scenario wells). |
| `link_settings` | text | Share another scenario's settings (its scenario_id). |
| `link_cases` | text | Share another scenario's wells (its scenario_id). |
| `notes` | text | Notes. |

## Scenario wells

The wells in each listed scenario, one row per scenario and well.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `scenario_id` (required) | text | The scenario (scenario_id or name). |

## Development projects

Development projects that prospects start from (Wells dev_project and dev_offset_days).

| Column | Type | What it means |
|---|---|---|
| `project_id` (required) | text | The project's id (any text, unique). |
| `project_name` | text | Its name. |
| `start_date` (required) | date YYYY-MM-DD | Project start, YYYY-MM-DD. |

## Risk trees

A well's chance of success as a tree of chance factors: one row per node; the node with no parent is the root.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `node_id` (required) | text | The node's id (unique in the well's tree). |
| `parent_node` | text | Its parent's node_id (blank for the root). |
| `node_name` | text | Its name (source rock, trap, seal…). |
| `chance` | decimal 0 to 1 | A leaf's chance, 0 to 1. |
| `combine` | one of: all, any | How a branch's children combine: all must succeed, or any one. |

## Daily production

Daily production, gross, when it is kept (plotted with the monthly history).

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `date` (required) | date YYYY-MM-DD | The day. |
| `oil_bbl` | number | Oil, bbl. |
| `gas_mcf` | number | Gas, mcf. |
| `water_bbl` | number | Water, bbl. |
| `hours` | number | Hours on. |

## Well tests

Production tests: rates over a test period.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `test_id` | text | The test's id (blank: one is made). |
| `date` (required) | date YYYY-MM-DD | Test date. |
| `oil_bbl_per_day` | number | Oil rate, bbl a day. |
| `gas_mcf_per_day` | number | Gas rate, mcf a day. |
| `water_bbl_per_day` | number | Water rate, bbl a day. |
| `hours` | number | Test length, hours. |
| `choke` | text | Choke. |
| `tubing_psi` | number | Tubing pressure, psi. |
| `casing_psi` | number | Casing pressure, psi. |
| `note` | text | A note. |

## Memos

Dated notes on a well; those marked print on reports.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `memo_id` | text | The memo's id (blank: one is made). |
| `date` (required) | date YYYY-MM-DD | Date. |
| `text` (required) | text | The note. |
| `on_reports` | yes or no | Print it on reports. |
| `by` | text | Who wrote it. |

## Graph notes

A well graph's title lines, notes at a point, and reference lines.

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |
| `kind` (required) | one of: title_top, title_bottom, note, line | title_top, title_bottom, note (text at a month and rate) or line (a reference rate). |
| `month` | month YYYY-MM | Note: the month. |
| `rate` | number | Note or line: the rate, a day. |
| `text` | text | The title, note or line label. |
| `stream` | one of: oil, gas, water | The stream it belongs to. |

## Type curves

The project's library of type curves; their P10, P50 and P90 rates are on Type curve rates.

| Column | Type | What it means |
|---|---|---|
| `tc_id` (required) | text | The type curve's id (any text, unique). |
| `tc_name` | text | Its name. |
| `created` | text | When it was made. |
| `lateral_ft` | number | The lateral length its rates are normalised to, ft. |
| `source` | one of: analogs, manual | Built from analog wells, or typed in. |
| `analog_wells` | names; separated | The analog wells' well_id, semicolon separated. |
| `notes` | text | Notes. |

## Type curve rates

Each type curve's decline by percentile and stream.

| Column | Type | What it means |
|---|---|---|
| `tc_id` (required) | text | The type curve. |
| `percentile` (required) | one of: p10, p50, p90 | p10, p50 or p90. |
| `stream` (required) | one of: oil, gas | oil or gas. |
| `qi` (required) | number | Initial rate, a day. |
| `di` (required) | number | Initial decline, nominal percent a year. |
| `b` (required) | number | b. |
| `dmin` (required) | number | Terminal decline, nominal percent a year. |
| `form` | one of: exponential, hyperbolic, harmonic | Force the Arps shape. |

## Drilling order

The drilling schedule's wells, in the order they are drilled (the schedule's rigs and pace are Project keys schedule_…).

| Column | Type | What it means |
|---|---|---|
| `well_id` | text | The well's id in this workbook (any text, unique). Optional: rows can name the well by API or name instead. |
| `api` | text | API / UWI number. |
| `well_name` | text | Well name, as on the Wells sheet. |

## Not carried

Everything that drives a forecast or the economics is in the workbook. What is not: forecast review marks, hurdles by
subcategory, the exchange rate table, saved bookings, the bank terms, saved reports and export formats, lookup tables,
saved import layouts, graph setups, the History log and display preferences. Writing a project out lists what it
holds of these on the Read me sheet.
