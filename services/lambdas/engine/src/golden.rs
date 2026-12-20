//! The brief's "same figures": every number here was computed by the TypeScript reference
//! (`engine/fixtures/gen_golden.ts` wrote `golden.json`), from the same inputs. Money must agree to the
//! cent and volumes to the E3; rates and ratios more tightly than either can show.

use std::sync::{Arc, LazyLock};

use serde_json::Value;

use super::analysis::*;
use super::parse::*;
use super::*;

static G: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../fixtures/golden.json")).unwrap());

const MONEY: f64 = 0.005;
const VOL: f64 = 0.0005;
const FINE: f64 = 1e-7;

// ---------- decoding the reference's shapes ----------

fn f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}
fn fz(v: &Value, k: &str) -> f64 {
    f(v, k).unwrap_or(0.0)
}
fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}
fn sz(v: &Value, k: &str) -> String {
    s(v, k).unwrap_or_default()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}
fn form_of_word(v: &Value) -> Option<ArpsForm> {
    match v.get("form").and_then(Value::as_str)? {
        "exponential" => Some(ArpsForm::Exponential),
        "harmonic" => Some(ArpsForm::Harmonic),
        "hyperbolic" => Some(ArpsForm::Hyperbolic),
        _ => None,
    }
}
fn arps(v: &Value) -> ArpsParams {
    ArpsParams {
        qi: fz(v, "qi"),
        di: fz(v, "di"),
        b: fz(v, "b"),
        dmin: f(v, "dmin").unwrap_or(0.06),
        form: form_of_word(v),
    }
}
fn partial(v: &Value) -> PartialArps {
    PartialArps {
        qi: f(v, "qi"),
        di: f(v, "di"),
        b: f(v, "b"),
        dmin: f(v, "dmin"),
        form: form_of_word(v),
    }
}
fn segmented(v: &Value) -> SegmentedStream {
    SegmentedStream {
        shift: f(v, "shift"),
        segments: list(v, "segments")
            .iter()
            .map(|x| Segment {
                kind: match x["kind"].as_str().unwrap_or("arps") {
                    "flat" => SegKind::Flat,
                    "ramp" => SegKind::Ramp,
                    "linear" => SegKind::Linear,
                    "sedm" => SegKind::Sedm,
                    "duong" => SegKind::Duong,
                    "table" => SegKind::Table,
                    _ => SegKind::Arps,
                },
                months: f(x, "months"),
                qi: f(x, "qi"),
                q_end: f(x, "qEnd"),
                slope: f(x, "slope"),
                di: f(x, "di"),
                b: f(x, "b"),
                dmin: f(x, "dmin"),
                form: form_of_word(x),
                note: s(x, "note"),
                tau: f(x, "tau"),
                n: f(x, "n"),
                a: f(x, "a"),
                m: f(x, "m"),
                t0: f(x, "t0"),
                rates: x["rates"]
                    .as_array()
                    .map(|r| r.iter().filter_map(Value::as_f64).collect()),
            })
            .collect(),
    }
}
fn stream(v: &Value) -> StreamModel {
    if v.get("segments").is_some() {
        return StreamModel::Seg(segmented(v));
    }
    StreamModel::Fit(StreamFit {
        p: arps(v),
        rmse: f(v, "rmse"),
        r2: f(v, "r2"),
        months: f(v, "months").map(|x| x as usize),
        anchor_rate: f(v, "anchorRate"),
        shift: f(v, "shift"),
        anchor_clamped: v["anchorClamped"].as_bool().unwrap_or(false),
        refused: v["refused"].as_bool().unwrap_or(false),
    })
}
fn trend(v: &Value) -> Option<Trend> {
    v.as_array().map(|a| {
        a.iter()
            .map(|x| TrendSegment {
                value: fz(x, "value"),
                end_value: f(x, "endValue"),
                months: f(x, "months"),
            })
            .collect()
    })
}
fn ratios(v: &Value) -> Option<Ratios> {
    v.as_object()?;
    Some(Ratios {
        gor: trend(&v["gor"]),
        ngl_yield: trend(&v["nglYield"]),
        wor: trend(&v["wor"]),
        water_cut: trend(&v["waterCut"]),
    })
}
fn mode_of(v: &Value) -> ForecastMode {
    match v.as_str().unwrap_or("auto") {
        "manual" => ForecastMode::Manual,
        "type_curve" => ForecastMode::TypeCurve,
        "segments" => ForecastMode::Segments,
        _ => ForecastMode::Auto,
    }
}
fn forecast(v: &Value) -> ForecastParams {
    ForecastParams {
        oil: stream(&v["oil"]),
        gas: stream(&v["gas"]),
        water: v.get("water").filter(|x| x.is_object()).map(stream),
        ratios: ratios(&v["ratios"]),
        t_start: fz(v, "tStart") as i32,
        first_prod_month: sz(v, "firstProdMonth"),
        mode: mode_of(&v["mode"]),
        notes: list(v, "notes")
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect(),
        has_history: v["hasHistory"].as_bool().unwrap_or(false),
    }
}
fn ownership(v: &Value) -> Option<Ownership> {
    v.as_object()?;
    Some(Ownership {
        royalty: fz(v, "royalty"),
        orri: fz(v, "orri"),
        other: fz(v, "other"),
        steps: list(v, "steps")
            .iter()
            .map(|x| OwnershipStep {
                trigger: match x["trigger"].as_str().unwrap_or("start") {
                    "month" => Trigger::Month,
                    "payout" => Trigger::Payout,
                    "lease_end" => Trigger::LeaseEnd,
                    "irr" => Trigger::Irr,
                    "volume" => Trigger::Volume,
                    _ => Trigger::Start,
                },
                month: s(x, "month"),
                payout_multiple: f(x, "payoutMultiple"),
                payout_usd: f(x, "payoutUsd"),
                irr_hurdle: f(x, "irrHurdle"),
                cum_boe: f(x, "cumBoe"),
                wi: fz(x, "wi"),
                nri: f(x, "nri"),
                nri_oil: f(x, "nriOil"),
                nri_gas: f(x, "nriGas"),
                nri_ngl: f(x, "nriNgl"),
                capex_wi: f(x, "capexWi"),
                label: s(x, "label"),
            })
            .collect(),
    })
}
fn market(v: &Value) -> Market {
    Market {
        oil_diff: fz(v, "oil_diff"),
        gas_diff: fz(v, "gas_diff"),
        btu_factor: fz(v, "btu_factor"),
        ngl_pct_wti: fz(v, "ngl_pct_wti"),
        ngl_yield_bbl_per_mmcf: fz(v, "ngl_yield_bbl_per_mmcf"),
        gathering_per_mcf: fz(v, "gathering_per_mcf"),
        transport_per_bbl: fz(v, "transport_per_bbl"),
        sev_tax_oil_pct: fz(v, "sev_tax_oil_pct"),
        sev_tax_gas_pct: fz(v, "sev_tax_gas_pct"),
        sev_tax_ngl_pct: f(v, "sev_tax_ngl_pct"),
        ad_val_pct: fz(v, "ad_val_pct"),
        water_disposal_per_bbl: f(v, "water_disposal_per_bbl"),
        shrink_pct: f(v, "shrink_pct"),
        processing_per_mcf: f(v, "processing_per_mcf"),
        pop_pct: f(v, "pop_pct"),
        ngl_tf_per_bbl: f(v, "ngl_tf_per_bbl"),
    }
}
fn adjust(v: &Value) -> Option<Adjust> {
    let o = v.as_object()?;
    let mut a = Adjust::default();
    for (k, x) in o {
        a.set(AdjustKey::parse(k).unwrap(), x.as_f64().unwrap());
    }
    Some(a)
}
fn tax(v: &Value) -> Option<IncomeTaxParams> {
    v.as_object()?;
    Some(IncomeTaxParams {
        enabled: v["enabled"].as_bool().unwrap_or(true),
        federal_rate: fz(v, "federalRate"),
        state_rate: fz(v, "stateRate"),
        idc_pct: fz(v, "idcPct"),
        idc_expense_pct: fz(v, "idcExpensePct"),
        tangible_method: if v["tangibleMethod"] == "uop" {
            TangibleMethod::Uop
        } else {
            TangibleMethod::Macrs7
        },
        depletion_method: match v["depletionMethod"].as_str().unwrap_or("greater") {
            "cost" => DepletionMethod::Cost,
            "percentage" => DepletionMethod::Percentage,
            _ => DepletionMethod::Greater,
        },
        percentage_depletion_rate: fz(v, "percentageDepletionRate"),
        percentage_depletion_net_income_cap: fz(v, "percentageDepletionNetIncomeCap"),
        leasehold_cost_usd: fz(v, "leaseholdCostUsd"),
        loss_carryforward: v["lossCarryforward"].as_bool().unwrap_or(true),
        severance_deductible: v["severanceDeductible"].as_bool().unwrap_or(true),
    })
}
fn add(v: &Value) -> ProjectAdd {
    ProjectAdd {
        id: sz(v, "id"),
        name: sz(v, "name"),
        kind: sz(v, "kind"),
        first_prod_month: sz(v, "firstProdMonth"),
        risk: fz(v, "risk"),
        oil: arps(&v["oil"]),
        gas: arps(&v["gas"]),
        capex: list(v, "capex")
            .iter()
            .map(|c| (sz(c, "month"), fz(c, "usd")))
            .collect(),
        loe_delta_month: fz(v, "loeDeltaMonth"),
        aro_delta_usd: fz(v, "aroDeltaUsd"),
        arrest_pct: fz(v, "arrestPct"),
    }
}
fn deck_of(v: &Value) -> Vec<PricePoint> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|p| PricePoint {
            month: sz(p, "month"),
            wti: fz(p, "wti"),
            hh: fz(p, "hh"),
        })
        .collect()
}
fn severance_table() -> Arc<SeveranceTable> {
    // The reference keys a state's incentives by id; the engine lists them with the id inside.
    let mut v = G["stateSeverance"].clone();
    for st in v.as_object_mut().unwrap().values_mut() {
        let list: Vec<Value> = st["incentives"]
            .as_object()
            .map(|o| {
                o.iter()
                    .map(|(id, x)| {
                        let mut x = x.clone();
                        x["id"] = Value::String(id.clone());
                        x
                    })
                    .collect()
            })
            .unwrap_or_default();
        st["incentives"] = Value::Array(list);
    }
    Arc::new(serde_json::from_value(v).unwrap())
}
fn input(v: &Value, deck: &Arc<Vec<PricePoint>>) -> CaseEconInput {
    CaseEconInput {
        id: sz(v, "id"),
        name: sz(v, "name"),
        category: sz(v, "category"),
        interest_type: sz(v, "interestType"),
        wi: fz(v, "wi"),
        nri: fz(v, "nri"),
        ownership: ownership(&v["ownership"]),
        forecast: forecast(&v["forecast"]),
        market: market(&v["market"]),
        deck: deck.clone(),
        as_of: sz(v, "asOf"),
        months: f(v, "months").map(|x| x as i32),
        loe_fixed: fz(v, "loeFixed"),
        loe_var_boe: fz(v, "loeVarBoe"),
        overhead_per_month: fz(v, "overheadPerMonth"),
        capex: list(v, "capex")
            .iter()
            .map(|c| CapexEntry {
                month: sz(c, "month"),
                usd: fz(c, "usd"),
                note: s(c, "note"),
                escalate: c["escalate"].as_bool().unwrap_or(true),
                intangible_pct: f(c, "intangiblePct"),
            })
            .collect(),
        aro_usd: fz(v, "aroUsd"),
        salvage_usd: fz(v, "salvageUsd"),
        water_disposal_per_bbl: f(v, "waterDisposalPerBbl"),
        econ_limit_usd: fz(v, "econLimitUsd"),
        econ_limit: v["econLimit"].as_object().map(|_| {
            let l = &v["econLimit"];
            EconLimit {
                mode: l["mode"].as_str().map(|m| match m {
                    "rate" => LimitMode::Rate,
                    "both" => LimitMode::Both,
                    "none" => LimitMode::None,
                    _ => LimitMode::Cashflow,
                }),
                loss_usd: f(l, "lossUsd"),
                consecutive_months: f(l, "consecutiveMonths").map(|x| x as i64),
                min_rate_boe_per_day: f(l, "minRateBoePerDay"),
                max_life_months: f(l, "maxLifeMonths").map(|x| x as i32),
                min_life_months: f(l, "minLifeMonths").map(|x| x as i32),
                min_oil_per_day: f(l, "minOilPerDay"),
                min_gas_per_day: f(l, "minGasPerDay"),
                exclude_overhead: l["excludeOverhead"].as_bool(),
                cut: l["cut"].as_str().map(|x| match x {
                    "last" => LimitCut::Last,
                    "max" => LimitCut::Max,
                    _ => LimitCut::First,
                }),
                stop_month: l["stopMonth"].as_str().map(to_index),
            }
        }),
        cost_esc_pct: f(v, "costEscPct"),
        sev_tax_oil_pct: f(v, "sevTaxOilPct"),
        sev_tax_gas_pct: f(v, "sevTaxGasPct"),
        sev_tax_ngl_pct: f(v, "sevTaxNglPct"),
        severance: v["severance"].as_object().map(|_| {
            let c = &v["severance"];
            SeveranceChoice {
                source: match c["source"].as_str().unwrap_or("market") {
                    "state" => SevSource::State,
                    "case" => SevSource::Case,
                    _ => SevSource::Market,
                },
                state: s(c, "state"),
                incentive: s(c, "incentive"),
                incentive_until: s(c, "incentiveUntil"),
                oil: f(c, "oil"),
                gas: f(c, "gas"),
                ngl: f(c, "ngl"),
            }
        }),
        tax: tax(&v["tax"]),
        adjust: adjust(&v["adjust"]),
        start_month: s(v, "startMonth"),
        cum_oil: fz(v, "cumOil"),
        cum_gas: fz(v, "cumGas"),
        adds: list(v, "adds").iter().map(add).collect(),
        loe_oil_bbl: f(v, "loeOilBbl"),
        loe_gas_mcf: f(v, "loeGasMcf"),
        cost_steps: list(v, "costSteps")
            .iter()
            .map(|x| CostStep {
                from: sz(x, "from"),
                loe_fixed: f(x, "loeFixed"),
                loe_var_boe: f(x, "loeVarBoe"),
                loe_oil_bbl: f(x, "loeOilBbl"),
                loe_gas_mcf: f(x, "loeGasMcf"),
                overhead_per_month: f(x, "overheadPerMonth"),
                water_per_bbl: f(x, "waterPerBbl"),
            })
            .collect(),
        market_steps: list(v, "marketSteps")
            .iter()
            .map(|x| {
                let m = &x["market"];
                MarketStep {
                    from: sz(x, "from"),
                    market: MarketPatch {
                        oil_diff: f(m, "oil_diff"),
                        gas_diff: f(m, "gas_diff"),
                        btu_factor: f(m, "btu_factor"),
                        ngl_pct_wti: f(m, "ngl_pct_wti"),
                        ngl_yield_bbl_per_mmcf: f(m, "ngl_yield_bbl_per_mmcf"),
                        gathering_per_mcf: f(m, "gathering_per_mcf"),
                        transport_per_bbl: f(m, "transport_per_bbl"),
                        sev_tax_oil_pct: f(m, "sev_tax_oil_pct"),
                        sev_tax_gas_pct: f(m, "sev_tax_gas_pct"),
                        sev_tax_ngl_pct: f(m, "sev_tax_ngl_pct"),
                        ad_val_pct: f(m, "ad_val_pct"),
                        water_disposal_per_bbl: f(m, "water_disposal_per_bbl"),
                        shrink_pct: f(m, "shrink_pct"),
                        processing_per_mcf: f(m, "processing_per_mcf"),
                        pop_pct: f(m, "pop_pct"),
                        ngl_tf_per_bbl: f(m, "ngl_tf_per_bbl"),
                    },
                }
            })
            .collect(),
        price_steps: list(v, "priceSteps")
            .iter()
            .map(|x| PriceStep {
                from: sz(x, "from"),
                to: s(x, "to"),
                oil: f(x, "oil"),
                gas: f(x, "gas"),
                ngl: f(x, "ngl"),
            })
            .collect(),
        capex_esc_pct: f(v, "capexEscPct"),
        esc_start: s(v, "escStart"),
        npi: v["npi"].as_object().map(|_| NpiBurden {
            pct: fz(&v["npi"], "pct"),
            recover_capex: v["npi"]["recoverCapex"].as_bool().unwrap_or(true),
            from: s(&v["npi"], "from"),
        }),
        conventions: v["conventions"]
            .as_object()
            .map_or_else(Conventions::default, |_| {
                let cv = &v["conventions"];
                Conventions {
                    volumes: if cv["volumes"].as_str() == Some("calendar") {
                        VolumeConv::Calendar
                    } else {
                        VolumeConv::Midpoint
                    },
                    discount: match cv["discount"].as_str() {
                        Some("continuous") => DiscountConv::Continuous,
                        Some("endMonth") => DiscountConv::EndMonth,
                        _ => DiscountConv::MidMonth,
                    },
                    discount_day: cv["discountDate"]
                        .as_str()
                        .filter(|d| !d.is_empty())
                        .map(date_day),
                }
            }),
        multipliers: v["multipliers"]
            .as_object()
            .map_or_else(Multipliers::default, |_| {
                let mm = &v["multipliers"];
                Multipliers {
                    case: f(mm, "case").unwrap_or(1.0),
                    oil: f(mm, "oil").unwrap_or(1.0),
                    gas: f(mm, "gas").unwrap_or(1.0),
                    water: f(mm, "water").unwrap_or(1.0),
                }
            }),
        ..CaseEconInput::default()
    }
}
fn adeck() -> Arc<Vec<PricePoint>> {
    Arc::new(flat_deck(G["adeckStart"].as_str().unwrap(), 70.0, 3.5, 600))
}
fn book(v: &Value) -> Vec<BookCase> {
    let deck = adeck();
    v.as_array()
        .unwrap()
        .iter()
        .map(|c| BookCase {
            id: sz(c, "id"),
            name: sz(c, "name"),
            lease: s(c, "lease"),
            group_id: s(c, "groupId"),
            attrs: c["attrs"]
                .as_object()
                .map(|o| {
                    o.iter()
                        .map(|(k, x)| (k.clone(), x.as_str().map(str::to_string)))
                        .collect()
                })
                .unwrap_or_default(),
            input: input(&c["input"], &deck),
        })
        .collect()
}
fn group_spec(v: &Value) -> GroupSpec {
    GroupSpec {
        id: sz(v, "id"),
        name: sz(v, "name"),
        shared_fixed_per_month: fz(v, "sharedFixedPerMonth"),
        allocation: match v["allocation"].as_str().unwrap_or("boe") {
            "equal" => Allocation::Equal,
            "nri" => Allocation::Nri,
            _ => Allocation::Boe,
        },
        consecutive_months: fz(v, "consecutiveMonths") as i64,
        aro_usd: fz(v, "aroUsd"),
        cost_esc_pct: f(v, "costEscPct"),
    }
}

// ---------- comparing ----------

#[track_caller]
fn near(what: &str, actual: f64, want: f64, tol: f64) {
    assert!(
        (actual - want).abs() <= tol,
        "{what}: {actual} against the reference's {want}"
    );
}
#[track_caller]
fn near_v(what: &str, actual: f64, want: &Value, tol: f64) {
    near(what, actual, want.as_f64().unwrap_or(0.0), tol);
}
#[track_caller]
fn near_opt(what: &str, actual: Option<f64>, want: &Value, tol: f64) {
    match (actual, want.as_f64()) {
        (Some(a), Some(b)) => near(what, a, b, tol),
        (None, None) => {}
        (a, b) => panic!("{what}: {a:?} against the reference's {b:?}"),
    }
}
#[track_caller]
fn eq_opt_usize(what: &str, actual: Option<usize>, want: &Value) {
    assert_eq!(actual.map(|x| x as u64), want.as_u64(), "{what}");
}
fn check_gross(what: &str, g: &Gross, w: &Value) {
    near_v(&format!("{what}.oil"), g.oil, &w["oil"], VOL);
    near_v(&format!("{what}.gas"), g.gas, &w["gas"], VOL);
    near_v(&format!("{what}.ngl"), g.ngl, &w["ngl"], VOL);
    near_v(&format!("{what}.boe"), g.boe, &w["boe"], VOL);
}
fn check_pv(what: &str, pv: &PvMap, w: &Value) {
    for (k, x) in w.as_object().unwrap() {
        let key: u32 = k.parse().unwrap();
        near_v(&format!("{what}.{k}"), pv[&key], x, MONEY);
    }
}
fn check_econ(name: &str, e: &CaseEcon, w: &Value) {
    assert_eq!(
        e.rows.len() as u64,
        w["rowCount"].as_u64().unwrap(),
        "{name}: row count"
    );
    for wr in w["rows"].as_array().unwrap() {
        let i = wr["i"].as_u64().unwrap() as usize;
        let r = &e.rows[i];
        let at = |f: &str| format!("{name} row {i} {f}");
        assert_eq!(r.month, wr["month"].as_str().unwrap(), "{}", at("month"));
        assert_eq!(i64::from(r.t), wr["t"].as_i64().unwrap(), "{}", at("t"));
        for (k, v, tol) in [
            ("oil", r.oil, VOL),
            ("gas", r.gas, VOL),
            ("ngl", r.ngl, VOL),
            ("water", r.water, VOL),
            ("netOil", r.net_oil, VOL),
            ("netGas", r.net_gas, VOL),
            ("netNgl", r.net_ngl, VOL),
            ("wi", r.wi, FINE),
            ("nri", r.nri, FINE),
            ("wti", r.wti, FINE),
            ("hh", r.hh, FINE),
            ("oilPrice", r.oil_price, FINE),
            ("gasPrice", r.gas_price, FINE),
            ("nglPrice", r.ngl_price, FINE),
            ("grossRev", r.gross_rev, MONEY),
            ("taxes", r.taxes, MONEY),
            ("loe", r.loe, MONEY),
            ("waterCost", r.water_cost, MONEY),
            ("overhead", r.overhead, MONEY),
            ("capex", r.capex, MONEY),
            ("aro", r.aro, MONEY),
            ("salvage", r.salvage, MONEY),
            ("netCf", r.net_cf, MONEY),
            ("cumCf", r.cum_cf, MONEY),
            ("incomeTax", r.income_tax, MONEY),
            ("atCf", r.at_cf, MONEY),
            ("cumAtCf", r.cum_at_cf, MONEY),
            ("npi", r.npi, MONEY),
        ] {
            near_v(&at(k), v, &wr[k], tol);
        }
        assert_eq!(
            r.sev_basis,
            wr["sevBasis"].as_str().unwrap(),
            "{}",
            at("sevBasis")
        );
        assert_eq!(
            r.payout,
            wr["payout"].as_bool().unwrap(),
            "{}",
            at("payout")
        );
    }
    let at = |f: &str| format!("{name} {f}");
    assert_eq!(
        e.life_months as u64,
        w["lifeMonths"].as_u64().unwrap(),
        "{}",
        at("life")
    );
    assert_eq!(
        e.last_month.as_deref(),
        w["lastMonth"].as_str(),
        "{}",
        at("lastMonth")
    );
    assert_eq!(
        e.first_month,
        w["firstMonth"].as_str().unwrap(),
        "{}",
        at("firstMonth")
    );
    check_gross(&at("gross"), &e.gross, &w["gross"]);
    check_gross(&at("net"), &e.net, &w["net"]);
    // The reference sets EUR on a single case's run only, not on a group member or a project.
    if w.get("eurOil").is_some() {
        near_v(&at("eurOil"), e.eur_oil, &w["eurOil"], VOL);
        near_v(&at("eurGas"), e.eur_gas, &w["eurGas"], VOL);
    }
    for (k, v, tol) in [
        ("revenue", e.revenue, MONEY),
        ("taxes", e.taxes, MONEY),
        ("loe", e.loe, MONEY),
        ("waterCost", e.water_cost, MONEY),
        ("capex", e.capex, MONEY),
        ("aro", e.aro, MONEY),
        ("salvage", e.salvage, MONEY),
        ("netCf", e.net_cf, MONEY),
        ("incomeTax", e.income_tax, MONEY),
        ("atNetCf", e.at_net_cf, MONEY),
        ("ntmCf", e.ntm_cf, MONEY),
        ("declinePct", e.decline_pct, FINE),
    ] {
        near_v(&at(k), v, &w[k], tol);
    }
    check_pv(&at("pv"), &e.pv, &w["pv"]);
    check_pv(&at("atPv"), &e.at_pv, &w["atPv"]);
    eq_opt_usize(&at("payout"), e.payout_months, &w["payoutMonths"]);
    eq_opt_usize(
        &at("discPayout"),
        e.disc_payout_months,
        &w["discPayoutMonths"],
    );
    near_opt(&at("irr"), e.irr, &w["irr"], 1e-6);
    near_opt(&at("atIrr"), e.at_irr, &w["atIrr"], 1e-6);
    assert_eq!(
        e.economic_limit_hit,
        w["economicLimitHit"].as_bool().unwrap(),
        "{}",
        at("hit")
    );
    assert_eq!(
        e.limit_reason.as_deref(),
        w["limitReason"].as_str(),
        "{}",
        at("reason")
    );
    assert_eq!(
        e.projects as u64,
        w["projects"].as_u64().unwrap(),
        "{}",
        at("projects")
    );
    assert_eq!(
        e.reversion_month.as_deref(),
        w["reversionMonth"].as_str(),
        "{}",
        at("reversion")
    );
    let warnings: Vec<&str> = list(w, "warnings")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(e.warnings, warnings, "{}", at("warnings"));
    assert_eq!(
        e.decline_partial,
        w["declinePartial"].as_bool().unwrap(),
        "{}",
        at("declinePartial")
    );
    let annual = w["annual"].as_array().unwrap();
    assert_eq!(e.annual.len(), annual.len(), "{}", at("annual"));
    for (a, b) in e.annual.iter().zip(annual) {
        assert_eq!(a.year, b["year"].as_str().unwrap());
        near_v(&at("annual oil"), a.oil, &b["oil"], VOL);
        near_v(&at("annual netCf"), a.net_cf, &b["netCf"], MONEY);
        near_v(&at("annual atCf"), a.at_cf, &b["atCf"], MONEY);
    }
    for t in w["taxDetail"].as_array().unwrap() {
        let i = t["i"].as_u64().unwrap() as usize;
        let d = &e.tax_detail[i];
        let at = |f: &str| format!("{name} tax {i} {f}");
        near_v(&at("idc"), d.idc_expense, &t["idcExpense"], MONEY);
        near_v(
            &at("depreciation"),
            d.depreciation,
            &t["depreciation"],
            MONEY,
        );
        near_v(&at("depletion"), d.depletion, &t["depletion"], MONEY);
        near_v(&at("taxable"), d.taxable_income, &t["taxableIncome"], MONEY);
        near_v(&at("tax"), d.income_tax, &t["incomeTax"], MONEY);
        near_v(
            &at("carry"),
            d.carryforward_used,
            &t["carryforwardUsed"],
            MONEY,
        );
    }
}

// ---------- the cases ----------

#[test]
fn every_case_gives_the_same_figures() {
    let deck = Arc::new(deck_of(&G["deck"]));
    let table = severance_table();
    let cases = G["cases"].as_object().unwrap();
    assert!(cases.len() >= 30, "{}", cases.len());
    for (name, c) in cases {
        let mut i = input(&c["input"], &deck);
        if c["state"].as_bool().unwrap_or(false) {
            i.severance_table = Some(table.clone());
        }
        let e = run_case(&i).unwrap_or_else(|x| panic!("{name}: {x}"));
        check_econ(name, &e, &c["econ"]);
    }
}
#[test]
fn every_group_allocation_gives_the_same_figures() {
    let deck = adeck();
    for (name, g) in G["groups"].as_object().unwrap() {
        let inputs: Vec<CaseEconInput> = g["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| input(i, &deck))
            .collect();
        let ge = run_group(&inputs, &group_spec(&g["spec"])).unwrap();
        eq_opt_usize(name, ge.limit_index, &g["limitIndex"]);
        assert_eq!(
            ge.limit_month.as_deref(),
            g["limitMonth"].as_str(),
            "{name}"
        );
        near_v(name, ge.shared_cost_total, &g["sharedCostTotal"], MONEY);
        for (e, w) in ge.members.iter().zip(g["members"].as_array().unwrap()) {
            check_econ(&format!("{name}/{}", e.id), e, w);
        }
    }
}
fn prod_of(v: &Value) -> Vec<ProdMonth> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|h| ProdMonth {
            month: sz(h, "month"),
            oil: fz(h, "oil"),
            gas: fz(h, "gas"),
            water: fz(h, "water"),
            ngl: fz(h, "ngl"),
            days: f(h, "days"),
        })
        .collect()
}
fn stream_eq(what: &str, a: &StreamModel, w: &Value) {
    let StreamModel::Fit(x) = a else {
        panic!("{what} is segmented")
    };
    near_v(&format!("{what}.qi"), x.p.qi, &w["qi"], 1e-6);
    near_v(&format!("{what}.di"), x.p.di, &w["di"], 1e-9);
    near_v(&format!("{what}.b"), x.p.b, &w["b"], 1e-9);
    near_v(&format!("{what}.dmin"), x.p.dmin, &w["dmin"], 1e-12);
    near_opt(&format!("{what}.rmse"), x.rmse, &w["rmse"], 1e-6);
    near_opt(&format!("{what}.r2"), x.r2, &w["r2"], 1e-8);
    near_opt(&format!("{what}.shift"), x.shift, &w["shift"], 1e-12);
    near_opt(
        &format!("{what}.anchor"),
        x.anchor_rate,
        &w["anchorRate"],
        1e-6,
    );
    assert_eq!(
        x.anchor_clamped,
        w["anchorClamped"].as_bool().unwrap_or(false),
        "{what}"
    );
    assert_eq!(x.refused, w["refused"].as_bool().unwrap_or(false), "{what}");
}
#[test]
fn every_forecast_fits_the_same_curve() {
    for (name, c) in G["forecasts"].as_object().unwrap() {
        let v = &c["input"];
        let w = &c["output"];
        let tc = &v["typeCurve"];
        let i = ForecastInput {
            history: prod_of(&v["history"]),
            as_of: sz(v, "asOf"),
            mode: mode_of(&v["mode"]),
            oil_override: v["oilOverride"]
                .as_object()
                .map(|_| partial(&v["oilOverride"])),
            gas_override: v["gasOverride"]
                .as_object()
                .map(|_| partial(&v["gasOverride"])),
            type_curve: tc.as_object().map(|_| (arps(&tc["oil"]), arps(&tc["gas"]))),
            start_month: s(v, "startMonth"),
            first_prod_date: s(v, "firstProdDate"),
            fit_window_months: f(v, "fitWindowMonths").map(|x| x as usize),
            form: form_of_word(v),
            ..ForecastInput::default()
        };
        let got = build_forecast(&i).unwrap();
        assert_eq!(
            i64::from(got.t_start),
            w["tStart"].as_i64().unwrap(),
            "{name}"
        );
        assert_eq!(
            got.first_prod_month,
            w["firstProdMonth"].as_str().unwrap(),
            "{name}"
        );
        let notes: Vec<&str> = list(w, "notes").iter().filter_map(Value::as_str).collect();
        assert_eq!(got.notes, notes, "{name}");
        stream_eq(&format!("{name} oil"), &got.oil, &w["oil"]);
        stream_eq(&format!("{name} gas"), &got.gas, &w["gas"]);
        if w["water"].is_object() {
            stream_eq(
                &format!("{name} water"),
                got.water.as_ref().unwrap(),
                &w["water"],
            );
        }
        let t = f64::from(got.t_start) + 6.5;
        near_v(name, stream_rate(&got.oil, t), &w["rate6"], 1e-6);
        near_v(name, stream_rate(&got.gas, t), &w["gasRate6"], 1e-6);
    }
}
#[test]
fn trends_rate_cum_loe_and_realized_match() {
    let w = fit_wor_trend(&prod_of(&G["wor"]["history"])).unwrap();
    for (a, b) in w.iter().zip(G["wor"]["trend"].as_array().unwrap()) {
        near_v("wor", a.value, &b["value"], 1e-9);
        near_opt("wor end", a.end_value, &b["endValue"], 1e-9);
    }
    let monthly: Vec<f64> = G["rateCum"]["monthly"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap())
        .collect();
    let rc = fit_rate_cum(&monthly, DAYS_PER_MONTH).unwrap();
    let wrc = &G["rateCum"]["fit"];
    near_v("eur", rc.eur, &wrc["eur"], 1e-6);
    near_v("di", rc.di, &wrc["di"], 1e-9);
    let costs: Vec<CostMonth> = G["loe"]["costs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| CostMonth {
            month: sz(c, "month"),
            loe: fz(c, "loe"),
            oil_rev: fz(c, "oil_rev"),
            gas_rev: fz(c, "gas_rev"),
            ngl_rev: fz(c, "ngl_rev"),
            oil_vol: fz(c, "oil_vol"),
            gas_vol: fz(c, "gas_vol"),
            ngl_vol: fz(c, "ngl_vol"),
        })
        .collect();
    let prod = prod_of(&G["loe"]["prod"]);
    let st = loe_stats(&costs, &prod, &DEFAULT_KNOBS);
    let ws = &G["loe"]["stats"];
    near_v("fixed", st.fixed, &ws["fixed"], 1e-6);
    near_v("var", st.var_per_boe, &ws["varPerBoe"], 1e-9);
    near_v("r2", st.r2, &ws["r2"], 1e-9);
    near_v("perBoe", st.per_boe, &ws["perBoe"], 1e-9);
    near_v("avg12", st.avg_monthly12, &ws["avgMonthly12"], 1e-6);
    let rp = realized_pricing(
        &costs,
        &prod,
        &deck_of(&G["realized"]["hdeck"]),
        RealizedOpts {
            nri: Some(0.8),
            as_of: Some("2026-01-31"),
            window: None,
        },
    );
    let wr = &G["realized"]["result"];
    for (k, st) in [
        ("oilDiff", &rp.oil_diff),
        ("gasDiff", &rp.gas_diff),
        ("oilPctWti", &rp.oil_pct_wti),
        ("nglPctWti", &rp.ngl_pct_wti),
        ("nglYield", &rp.ngl_yield),
    ] {
        near_v(k, st.value, &wr[k]["value"], 1e-9);
        near_v(k, st.stdev, &wr[k]["stdev"], 1e-9);
        assert_eq!(st.confidence, wr[k]["confidence"].as_str().unwrap(), "{k}");
        assert_eq!(st.usable as u64, wr[k]["usable"].as_u64().unwrap(), "{k}");
    }
    assert_eq!(rp.series.len() as u64, wr["count"].as_u64().unwrap());
    assert_eq!(rp.first_month.as_deref(), wr["firstMonth"].as_str());
    assert_eq!(rp.last_month.as_deref(), wr["lastMonth"].as_str());
    assert_eq!(
        rp.series.last().unwrap().outlier,
        wr["last"]["outlier"].as_bool().unwrap()
    );
}

// ---------- reports, scenarios, sensitivities ----------

fn metric_defs(v: &Value) -> Vec<MetricDef> {
    serde_json::from_value(v.clone()).unwrap()
}
fn adj_of(v: &Value) -> Adjust {
    adjust(v).unwrap_or_default()
}
fn check_cat(what: &str, c: &CatSummary, w: &Value) {
    assert_eq!(c.cases as u64, w["cases"].as_u64().unwrap(), "{what}");
    near_v(what, c.net_oil, &w["netOil"], VOL);
    near_v(what, c.net_boe, &w["netBoe"], VOL);
    near_v(what, c.pv10, &w["pv10"], MONEY);
    near_v(what, c.net_cf, &w["netCf"], MONEY);
    near_v(what, c.income_tax, &w["incomeTax"], MONEY);
    check_pv(what, &c.pv, &w["pv"]);
    check_pv(what, &c.at_pv, &w["atPv"]);
}
fn check_metric_values(what: &str, got: &[MetricValue], w: &Value) {
    let w = w.as_array().unwrap();
    assert_eq!(got.len(), w.len(), "{what}");
    for (a, b) in got.iter().zip(w) {
        assert_eq!(a.id, b["id"].as_str().unwrap(), "{what}");
        near_opt(&format!("{what} {}", a.id), a.value, &b["value"], 1e-6);
        assert_eq!(a.error.as_deref(), b["error"].as_str(), "{what} {}", a.id);
    }
}
fn check_report(what: &str, r: &ReportResult, w: &Value) {
    near_opt(what, r.total_irr, &w["totalIrr"], 1e-6);
    near_opt(what, r.total_at_irr, &w["totalAtIrr"], 1e-6);
    near_v(what, r.risked_pv10, &w["riskedPv10"], MONEY);
    let st = &r.standardized_measure_analysis;
    let ws = &w["standardized"];
    near_v(
        what,
        st.future_cash_inflows,
        &ws["futureCashInflows"],
        MONEY,
    );
    near_v(what, st.production_costs, &ws["productionCosts"], MONEY);
    near_v(what, st.development_costs, &ws["developmentCosts"], MONEY);
    near_v(what, st.income_taxes, &ws["incomeTaxes"], MONEY);
    near_v(what, st.discount, &ws["discount"], MONEY);
    near_v(
        what,
        st.standardized_measure,
        &ws["standardizedMeasure"],
        MONEY,
    );
    let warnings: Vec<&str> = list(w, "warnings")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(r.warnings, warnings, "{what}");
    assert_eq!(
        r.decline_partial_cases as u64,
        w["declinePartialCases"].as_u64().unwrap()
    );
    check_metric_values(what, &r.metrics, &w["metrics"]);
    for (c, wc) in r.cases.iter().zip(w["caseMetrics"].as_array().unwrap()) {
        check_metric_values(&c.id, &c.metrics, wc);
    }
    for (c, wc) in r.cases.iter().zip(w["caseRisked"].as_array().unwrap()) {
        near_v(&c.id, c.risked_pv10, wc, MONEY);
    }
    let t = &r.aggregate.totals;
    let wt = &w["totals"];
    near_v(what, t.net_boe, &wt["netBoe"], VOL);
    near_v(what, t.revenue, &wt["revenue"], MONEY);
    near_v(what, t.net_cf, &wt["netCf"], MONEY);
    near_v(what, t.at_net_cf, &wt["atNetCf"], MONEY);
    near_v(what, t.ntm_cf, &wt["ntmCf"], MONEY);
    check_pv(what, &t.pv, &wt["pv"]);
    check_pv(what, &t.at_pv, &wt["atPv"]);
    let wcat = w["byCategory"].as_array().unwrap();
    assert_eq!(r.aggregate.by_category.len(), wcat.len(), "{what}");
    for ((k, c), wc) in r.aggregate.by_category.iter().zip(wcat) {
        assert_eq!(k, wc[0].as_str().unwrap(), "{what}: category order");
        check_cat(k, c, &wc[1]);
    }
    for (k, c) in &r.aggregate.by_class {
        check_cat(k, c, &w["byClass"][*k]);
    }
    match (&r.aggregate.by_group, w["byGroup"].as_array()) {
        (Some(g), Some(wg)) => {
            assert_eq!(g.len(), wg.len(), "{what}");
            for ((k, c), wc) in g.iter().zip(wg) {
                assert_eq!(k, wc[0].as_str().unwrap(), "{what}: group order");
                check_cat(k, c, &wc[1]);
            }
        }
        (None, None) => {}
        (a, b) => panic!("{what}: by_group {a:?} {b:?}"),
    }
    let wa = w["annual"].as_array().unwrap();
    assert_eq!(r.aggregate.annual.len(), wa.len(), "{what}");
    for (a, b) in r.aggregate.annual.iter().zip(wa) {
        assert_eq!(a.year, b["year"].as_str().unwrap());
        near_v(what, a.capex, &b["capex"], MONEY);
        near_v(what, a.loe, &b["loe"], MONEY);
        near_v(what, a.cum_cf, &b["cumCf"], MONEY);
        near_v(what, a.at_cf, &b["atCf"], MONEY);
    }
    assert_eq!(
        r.aggregate.monthly.len() as u64,
        w["monthlyCount"].as_u64().unwrap()
    );
    for (a, b) in r
        .aggregate
        .monthly
        .iter()
        .zip(w["monthlyHead"].as_array().unwrap())
    {
        assert_eq!(a.month, b["month"].as_str().unwrap());
        near_v(what, a.net_cf, &b["netCf"], MONEY);
    }
}
#[test]
fn reports_give_the_same_figures() {
    let a = &G["analysis"];
    let bk = book(&a["book"]);
    let gb = book(&a["gbook"]);
    let spec = [group_spec(&a["spec"])];
    let metrics = metric_defs(&a["metrics"]);
    let opts = |cases, groups| ReportOpts {
        as_of: "2025-07-01".to_string(),
        cases,
        groups,
        ..ReportOpts::default()
    };
    let r = run_report(ReportOpts {
        metrics: &metrics,
        ..opts(&bk, &[])
    })
    .unwrap();
    assert_eq!(r.name, a["report"]["name"].as_str().unwrap());
    check_report("report", &r, &a["report"]);
    let weights = [("PDP".to_string(), 0.5)].into_iter().collect();
    let r = run_report(ReportOpts {
        risk_weights: Some(&weights),
        group_by: Some(GroupBy::Lease),
        ..opts(&bk, &[])
    })
    .unwrap();
    check_report("weighted", &r, &a["reportWeighted"]);
    let r = run_report(ReportOpts {
        group_by: Some(GroupBy::Operator),
        ..opts(&bk, &[])
    })
    .unwrap();
    check_report("operator", &r, &a["reportOperator"]);
    let r = run_report(ReportOpts {
        group_by: Some(GroupBy::Group),
        metrics: &metrics,
        ..opts(&gb, &spec)
    })
    .unwrap();
    check_report("grouped", &r, &a["reportGrouped"]);
}
#[test]
fn scenarios_and_the_tornado_give_the_same_figures() {
    let a = &G["analysis"];
    let bk = book(&a["book"]);
    let gb = book(&a["gbook"]);
    let spec = [group_spec(&a["spec"])];
    let scenarios = a["scenarios"].as_array().unwrap();
    let wants = a["scenarioReports"].as_array().unwrap();
    assert_eq!(scenarios.len(), 5);
    for (s, w) in scenarios.iter().zip(wants) {
        let adj = adj_of(&s["adjust"]);
        assert_eq!(describe_adjust(&adj), w["describe"].as_str().unwrap());
        let r = run_report(ReportOpts {
            as_of: "2025-07-01".to_string(),
            cases: &bk,
            adjust: Some(adj),
            ..ReportOpts::default()
        })
        .unwrap();
        near_v("scenario", r.aggregate.totals.pv[&10], &w["pv10"], MONEY);
    }
    let vars: Vec<SensitivityVar> = a["sensitivities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| SensitivityVar {
            key: sz(v, "key"),
            label: sz(v, "label"),
            low: adj_of(&v["low"]),
            high: adj_of(&v["high"]),
            low_label: sz(v, "lowLabel"),
            high_label: sz(v, "highLabel"),
            enabled: v["enabled"].as_bool().unwrap_or(true),
        })
        .collect();
    assert_eq!(vars.len(), 7);
    let check = |t: &TornadoResult, w: &Value| {
        near_v("base", t.base, &w["base"], MONEY);
        assert_eq!(
            t.decline_partial_cases as u64,
            w["declinePartialCases"].as_u64().unwrap()
        );
        let rows = w["rows"].as_array().unwrap();
        assert_eq!(t.rows.len(), rows.len());
        for (x, y) in t.rows.iter().zip(rows) {
            assert_eq!(x.key, y["key"].as_str().unwrap(), "tornado order");
            near_v(&x.key, x.low, &y["low"], MONEY);
            near_v(&x.key, x.high, &y["high"], MONEY);
            near_v(&x.key, x.swing, &y["swing"], MONEY);
            assert_eq!(x.low_label, y["lowLabel"].as_str().unwrap());
        }
    };
    check(&tornado(&bk, &[], None, &vars).unwrap(), &a["tornado"]);
    let down = Adjust::of(AdjustKey::OilPriceMult, 0.8);
    check(
        &tornado(&gb, &spec, Some(down), &vars).unwrap(),
        &a["tornadoBase"],
    );
}
fn check_mc(what: &str, m: &McResult, w: &Value) {
    let wm = &w["metrics"];
    for (k, x) in [
        ("pv10", &m.metrics.pv10),
        ("atPv10", &m.metrics.at_pv10),
        ("netCf", &m.metrics.net_cf),
        ("netBoe", &m.metrics.net_boe),
        ("ntmCf", &m.metrics.ntm_cf),
    ] {
        let at = format!("{what} {k}");
        near_v(&at, x.p90, &wm[k]["p90"], MONEY);
        near_v(&at, x.p50, &wm[k]["p50"], MONEY);
        near_v(&at, x.p10, &wm[k]["p10"], MONEY);
        near_v(&at, x.mean, &wm[k]["mean"], MONEY);
        near_v(&at, x.sd, &wm[k]["sd"], MONEY);
        near_v(&at, x.min, &wm[k]["min"], MONEY);
        near_v(&at, x.max, &wm[k]["max"], MONEY);
        near_v(&at, x.base, &wm[k]["base"], MONEY);
    }
    for (a, b) in m.histogram.iter().zip(w["histogram"].as_array().unwrap()) {
        assert_eq!(a.n as u64, b["n"].as_u64().unwrap(), "{what} histogram");
        near_v(what, a.lo, &b["lo"], MONEY);
    }
    for (a, b) in m.cdf.iter().zip(w["cdf"].as_array().unwrap()) {
        near_v(what, a.0, &b["x"], MONEY);
    }
    let wd = w["drivers"].as_array().unwrap();
    assert_eq!(m.drivers.len(), wd.len());
    for (a, b) in m.drivers.iter().zip(wd) {
        assert_eq!(a.key, b["key"].as_str().unwrap(), "{what} driver order");
        near_v(what, a.rank_corr, &b["rankCorr"], 1e-9);
    }
    assert_eq!(
        m.clamped as u64,
        w["clamped"].as_u64().unwrap(),
        "{what} clamped"
    );
    near_v(what, m.correlation_shrink, &w["correlationShrink"], 1e-12);
}
#[test]
fn monte_carlo_draws_the_same_numbers() {
    let a = &G["analysis"];
    let bk = book(&a["book"]);
    let gb = book(&a["gbook"]);
    let spec = [group_spec(&a["spec"])];
    let default: McConfig = serde_json::from_value(a["mcDefault"].clone()).unwrap();
    assert_eq!(default, mc_default());
    let small = McConfig {
        iterations: 60.0,
        seed: 3.0,
        ..default.clone()
    };
    check_mc(
        "mc",
        &monte_carlo(&bk, &[], None, &small, 2000).unwrap(),
        &a["mc"],
    );
    let base = Adjust::of(AdjustKey::OilPriceMult, 0.9).with(AdjustKey::DelayMonths, 1.0);
    let cfg = McConfig {
        iterations: 20.0,
        ..small
    };
    check_mc(
        "grouped",
        &monte_carlo(&gb, &spec, Some(base), &cfg, 2000).unwrap(),
        &a["mcGrouped"],
    );
    let cfg: McConfig = serde_json::from_value(a["mcVarsCfg"].clone()).unwrap();
    check_mc(
        "vars",
        &monte_carlo(&bk, &[], None, &cfg, 2000).unwrap(),
        &a["mcVars"],
    );
}
#[test]
fn the_sec_deck_matches() {
    let a = &G["analysis"]["sec"];
    let d = sec_deck(&deck_of(&a["hist"]), "2025-07-01").unwrap();
    near_v("wti", d.wti, &a["wti"], 1e-9);
    near_v("hh", d.hh, &a["hh"], 1e-9);
    assert_eq!(d.note, a["note"].as_str().unwrap());
    assert_eq!(d.curve.len() as u64, a["len"].as_u64().unwrap());
    assert_eq!(d.curve[0].wti, a["first"]["wti"].as_f64().unwrap());
    assert_eq!(d.curve[599].hh, a["last"]["hh"].as_f64().unwrap());
    assert_eq!(d.curve[599].month, a["last"]["month"].as_str().unwrap());
}
fn wells() -> Vec<TypeCurveWell> {
    G["analysis"]["wells"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| TypeCurveWell {
            id: sz(w, "id"),
            name: sz(w, "name"),
            lateral_ft: f(w, "lateralFt"),
            production: prod_of(&w["production"]),
        })
        .collect()
}
fn check_arps(what: &str, p: &ArpsParams, w: &Value) {
    near_v(what, p.qi, &w["qi"], 1e-6);
    near_v(what, p.di, &w["di"], 1e-9);
    near_v(what, p.b, &w["b"], 1e-9);
    near_v(what, p.dmin, &w["dmin"], 1e-12);
}
fn check_derived(what: &str, d: &DerivedTypeCurve, w: &Value) {
    assert_eq!(d.wells as u64, w["wells"].as_u64().unwrap(), "{what}");
    assert_eq!(d.months as u64, w["months"].as_u64().unwrap(), "{what}");
    for (k, (o, g)) in [("p10", &d.p10), ("p50", &d.p50), ("p90", &d.p90)] {
        check_arps(&format!("{what} {k} oil"), o, &w[k]["oil"]);
        check_arps(&format!("{what} {k} gas"), g, &w[k]["gas"]);
    }
    for (a, b) in d.bands.iter().zip(w["bands"].as_array().unwrap()) {
        assert_eq!(i64::from(a.t), b["t"].as_i64().unwrap(), "{what}");
        assert_eq!(a.n as u64, b["n"].as_u64().unwrap(), "{what} band {}", a.t);
        near_v(what, a.oil.p50, &b["oil"]["p50"], 1e-9);
        near_v(what, a.gas.mean, &b["gas"]["mean"], 1e-9);
    }
    for (a, b) in d.per_well.iter().zip(w["perWell"].as_array().unwrap()) {
        near_v(what, a.scale, &b["scale"], 1e-12);
        for (x, y) in a.oil.iter().zip(b["oil"].as_array().unwrap()) {
            near_opt(what, *x, y, 1e-9);
        }
    }
}
#[test]
fn type_curves_match() {
    let w = wells();
    let a = &G["analysis"];
    let d = derive_type_curve(
        &w,
        DeriveOpts {
            align_to: Some(AlignTo::Peak),
            normalize_lateral_ft: Some(10000.0),
            ..DeriveOpts::default()
        },
    )
    .unwrap();
    check_derived("peak", &d, &a["derived"]);
    let d2 = derive_type_curve(
        &w,
        DeriveOpts {
            align_to: Some(AlignTo::First),
            months: Some(24),
            ..DeriveOpts::default()
        },
    )
    .unwrap();
    check_derived("first", &d2, &a["derived2"]);
    let v = type_curve_variance(&w[2].production, &d.p50.0, &d.p50.1).unwrap();
    let wv = &a["variance"];
    assert_eq!(i64::from(v.months), wv["months"].as_i64().unwrap());
    near_v("cum", v.cum_oil, &wv["cumOil"], VOL);
    near_v("type", v.type_oil, &wv["typeOil"], VOL);
    near_opt("var", v.variance_oil, &wv["varianceOil"], 1e-9);
    near_opt("var", v.variance_gas, &wv["varianceGas"], 1e-9);
}
#[test]
fn a_project_is_valued_the_same() {
    let a = &G["analysis"]["project"];
    let v = &a["input"];
    let p = ProjectInput {
        id: sz(v, "id"),
        name: sz(v, "name"),
        kind: sz(v, "kind"),
        status: sz(v, "status"),
        category: sz(v, "category"),
        capex_usd: fz(v, "capexUsd"),
        start_month: sz(v, "startMonth"),
        months_to_first_prod: fz(v, "monthsToFirstProd") as i32,
        risk: fz(v, "risk"),
        wi: f(v, "wi"),
        nri: f(v, "nri"),
        oil: arps(&v["oil"]),
        gas: arps(&v["gas"]),
        loe_delta_month: fz(v, "loeDeltaMonth"),
        aro_delta_usd: fz(v, "aroDeltaUsd"),
        arrest_pct: fz(v, "arrestPct"),
    };
    let parent = input(&a["parent"], &adeck());
    let r = evaluate_project(&p, &parent).unwrap();
    check_econ("project", &r.econ, &a["econ"]);
    near_v("risked", r.risked_pv10, &a["riskedPv10"], MONEY);
    near_v("net capex", r.net_capex, &a["netCapex"], MONEY);
    near_opt("pir", r.pir, &a["pir"], 1e-9);
}
#[test]
fn the_roll_matches() {
    let a = &G["analysis"]["roll"];
    let lines = |v: &Value| SavedReportLines {
        id: sz(v, "id"),
        name: sz(v, "name"),
        as_of: sz(v, "asOf"),
        lines: serde_json::from_value(v["lines"].clone()).unwrap(),
    };
    let r = reconcile(
        &lines(&a["a"]),
        &lines(&a["b"]),
        &RollCtx {
            production_between: &|_, _, _| (9000.0, 18000.0),
            case_info: &|id| RollCaseInfo {
                acquired_in_period: id == "Bought-1",
                recovery_project: id == "A-2",
                excluded: id == "Sold-1",
            },
            boe_gas: None,
        },
    )
    .unwrap();
    let w = &a["result"];
    assert_eq!(r.ties, w["ties"].as_bool().unwrap());
    let check = |got: &[RollLine], want: &Value| {
        for (x, y) in got.iter().zip(want.as_array().unwrap()) {
            let key = serde_json::to_value(x.key).unwrap();
            assert_eq!(key, y["key"]);
            assert_eq!(x.label, y["label"].as_str().unwrap());
            near_v("oil", x.oil, &y["oil"], VOL);
            near_v("gas", x.gas, &y["gas"], VOL);
            near_v("boe", x.boe, &y["boe"], VOL);
            near_v("cases", x.cases, &y["cases"], 0.0);
        }
    };
    check(&r.lines, &w["lines"]);
    for (k, lines) in &r.by_class {
        check(lines, &w["byClass"][*k]);
    }
    let wd = w["detail"].as_array().unwrap();
    assert_eq!(r.detail.len(), wd.len());
    for (x, y) in r.detail.iter().zip(wd) {
        assert_eq!(x.id, y["id"].as_str().unwrap(), "detail order");
        assert_eq!(x.status, y["status"].as_str().unwrap());
        assert_eq!(serde_json::to_value(x.bucket).unwrap(), y["bucket"]);
        assert_eq!(x.note, y["note"].as_str().unwrap());
        near_v("rev", x.rev_oil, &y["revOil"], VOL);
    }
}
#[test]
fn the_budget_matches() {
    let a = &G["analysis"]["budget"];
    let rows: Vec<BudgetRow> = a["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| BudgetRow {
            id: sz(r, "id"),
            name: sz(r, "name"),
            kind: sz(r, "kind"),
            status: sz(r, "status"),
            case_name: s(r, "caseName"),
            net_capex: fz(r, "netCapex"),
            pv10: fz(r, "pv10"),
            risked_pv10: fz(r, "riskedPv10"),
            irr: f(r, "irr"),
            pir: f(r, "pir"),
            payout_months: f(r, "payoutMonths").map(|x| x as usize),
            risk: fz(r, "risk"),
            ..BudgetRow::default()
        })
        .collect();
    for c in a["results"].as_array().unwrap() {
        let rank: RankBy = serde_json::from_value(c["rank"].clone()).unwrap();
        let b = capital_budget(rows.clone(), fz(c, "constraint"), rank);
        let w = &c["result"];
        near_opt("cutoff", b.cutoff, &w["cutoff"], 1e-9);
        assert_eq!(
            b.funded.count as u64,
            w["funded"]["count"].as_u64().unwrap()
        );
        near_v("capex", b.funded.capex, &w["funded"]["capex"], MONEY);
        near_v("pv10", b.unfunded.pv10, &w["unfunded"]["pv10"], MONEY);
        for (x, y) in b.rows.iter().zip(w["rows"].as_array().unwrap()) {
            assert_eq!(x.id, y["id"].as_str().unwrap(), "budget order");
            assert_eq!(x.funded, y["funded"].as_bool().unwrap());
            assert_eq!(x.marginal, y["marginal"].as_bool().unwrap());
            near_v("cum", x.cum_capex, &y["cumCapex"], MONEY);
        }
    }
}
#[test]
fn metric_expressions_evaluate_the_same() {
    let scope: Scope = [
        ("pv10", 1_000_000.0),
        ("capex", 250_000.0),
        ("netBoe", 50_000.0),
        ("revenue", 4_000_000.0),
        ("taxes", 300_000.0),
        ("loe", 900_000.0),
    ]
    .iter()
    .map(|(k, v)| ((*k).to_string(), *v))
    .collect();
    for e in G["analysis"]["exprs"].as_array().unwrap() {
        let src = e[0].as_str().unwrap();
        let r = evaluate_metric(src, &scope);
        near_opt(src, r.value, &e[1]["value"], 1e-9);
        assert_eq!(r.error.as_deref(), e[1]["error"].as_str(), "{src}");
        let used: Vec<&str> = list(&e[1], "used")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(r.used, used, "{src}");
    }
}

// ---------- parsing and exports ----------

fn check_extracted(what: &str, e: &Extracted, w: &Value) {
    let wp = w["production"].as_array().unwrap();
    assert_eq!(e.production.len(), wp.len(), "{what} production");
    for (a, b) in e.production.iter().zip(wp) {
        assert_eq!(a.month, b["month"].as_str().unwrap(), "{what}");
        assert_eq!(a.key.api, sz(b, "api"), "{what}");
        assert_eq!(a.key.well, sz(b, "well"), "{what}");
        near_v(what, a.oil, &b["oil"], 1e-9);
        near_v(what, a.gas, &b["gas"], 1e-9);
        near_v(what, a.water, &b["water"], 1e-9);
        near_v(what, a.ngl, &b["ngl"], 1e-9);
        near_v(what, a.days, &b["days"], 1e-9);
    }
    let wc = w["costs"].as_array().unwrap();
    assert_eq!(e.costs.len(), wc.len(), "{what} costs");
    for (a, b) in e.costs.iter().zip(wc) {
        assert_eq!(a.month, b["month"].as_str().unwrap(), "{what}");
        for (k, v) in [
            ("loe", a.loe),
            ("grossRev", a.gross_rev),
            ("taxes", a.taxes),
            ("net", a.net),
            ("capex", a.capex),
            ("oilRev", a.oil_rev),
            ("gasRev", a.gas_rev),
            ("nglRev", a.ngl_rev),
            ("otherRev", a.other_rev),
            ("oilVol", a.oil_vol),
            ("gasVol", a.gas_vol),
            ("nglVol", a.ngl_vol),
        ] {
            near(&format!("{what} {k}"), v, fz(b, k), 1e-9);
        }
        assert_eq!(
            a.description.as_deref(),
            b["description"].as_str(),
            "{what}"
        );
    }
    let wk = w["keys"].as_array().unwrap();
    assert_eq!(e.keys.len(), wk.len(), "{what} keys");
    for (a, b) in e.keys.iter().zip(wk) {
        assert_eq!(a.api, sz(b, "api"), "{what}");
        assert_eq!(a.lease, sz(b, "lease"), "{what}");
        assert_eq!(a.state, s(b, "state"), "{what}");
        assert_eq!(a.category, s(b, "category"), "{what}");
        near_opt(what, a.lat, &b["lat"], 1e-12);
        near_opt(what, a.wi, &b["wi"], 1e-12);
        near_opt(what, a.nri, &b["nri"], 1e-12);
    }
    let warnings: Vec<&str> = list(w, "warnings")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(e.warnings, warnings, "{what}");
}
#[test]
fn files_read_the_same() {
    let limits = ImportLimits {
        max_rows: 100_000,
        max_bytes: 26_214_400,
    };
    for t in G["parse"]["texts"].as_array().unwrap() {
        let name = t["name"].as_str().unwrap();
        let text = t["text"].as_str().unwrap();
        let rows = parse_csv(text, None);
        let wrows: Vec<Vec<String>> = serde_json::from_value(t["rows"].clone()).unwrap();
        assert_eq!(rows, wrows, "{name}");
        let a = analyze_text(text, limits, &|_| None);
        assert_eq!(
            serde_json::to_value(a.status).unwrap(),
            t["status"],
            "{name}"
        );
        assert_eq!(a.vendor, t["vendor"].as_str(), "{name}");
        assert_eq!(a.reason.as_deref(), t["reason"].as_str(), "{name}");
        if let (Some(d), Some(w)) = (&a.det, t["det"].as_object()) {
            assert_eq!(
                d.header_row as u64,
                w["headerRow"].as_u64().unwrap(),
                "{name}"
            );
            assert_eq!(
                serde_json::to_value(d.layout).unwrap(),
                w["layout"],
                "{name}"
            );
            near(name, d.confidence, w["confidence"].as_f64().unwrap(), 1e-12);
            assert_eq!(d.signature, w["signature"].as_str().unwrap(), "{name}");
            let wm: Mapping = serde_json::from_value(w["mapping"].clone()).unwrap();
            assert_eq!(d.mapping, wm, "{name}");
            let notes: Vec<String> = serde_json::from_value(w["notes"].clone()).unwrap();
            assert_eq!(d.notes, notes, "{name}");
            check_extracted(name, &extract(&rows, d), &t["detExtract"]);
        }
        if let Some(e) = &a.extracted {
            check_extracted(name, e, &t["extracted"]);
        }
    }
}
#[test]
fn small_readers_match() {
    let p = &G["parse"];
    for m in p["months"].as_array().unwrap() {
        let src = m[0].as_str().unwrap();
        if src == "not a date" || src == "13-Foo-2024" {
            assert_eq!(parse_month(src), None);
            continue;
        }
        assert_eq!(parse_month(src).as_deref(), m[1].as_str(), "{src}");
    }
    for m in p["nums"].as_array().unwrap() {
        assert_eq!(
            num(m[0].as_str().unwrap()),
            m[1].as_f64().unwrap(),
            "{}",
            m[0]
        );
    }
    for m in p["apis"].as_array().unwrap() {
        assert_eq!(clean_api(m[0].as_str().unwrap()), m[1].as_str().unwrap());
    }
    for m in p["cells"].as_array().unwrap() {
        let cell = match &m[0] {
            Value::String(x) => Cell::Text(x.clone()),
            x => Cell::Num(x.as_f64().unwrap()),
        };
        assert_eq!(csv_cell(&cell), m[1].as_str().unwrap(), "{}", m[0]);
    }
}
fn export_cases() -> Vec<ExportCase> {
    let p = &G["parse"];
    let deck = Arc::new(flat_deck(
        p["exportDeckStart"].as_str().unwrap(),
        70.0,
        3.5,
        300,
    ));
    p["exportInputs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            let i = input(v, &deck);
            ExportCase {
                propnum: "42329412340000".to_string(),
                name: i.name.clone(),
                lease: "Lease A".to_string(),
                api: "42329412340000".to_string(),
                state: "TX".to_string(),
                county: "Midland".to_string(),
                basin: "Permian".to_string(),
                category: i.category.clone(),
                interest: i.interest_type.clone(),
                econ: run_case(&i).unwrap(),
                input: i,
            }
        })
        .collect()
}
#[test]
fn the_export_files_are_byte_for_byte() {
    let p = &G["parse"];
    let ex = export_cases();
    let a = aries_export(&ex, "2025-06-01", "NAV deck");
    assert_eq!(a.property, p["aries"]["property"].as_str().unwrap());
    assert_eq!(a.economic, p["aries"]["economic"].as_str().unwrap());
    assert_eq!(a.readme, p["aries"]["readme"].as_str().unwrap());
    let d = case_table_export(&ex);
    assert_eq!(d.table, p["case_table"]["table"].as_str().unwrap());
    assert_eq!(d.readme, p["case_table"]["readme"].as_str().unwrap());
    assert_eq!(report_csv(&ex), p["reportCsv"].as_str().unwrap());
    let rows = parse_csv(&d.table, None);
    let back = read_third_party_forecast(&rows[1..]).unwrap();
    for (x, y) in back.iter().zip(p["thirdParty"].as_array().unwrap()) {
        assert_eq!(x.name, y["name"].as_str().unwrap());
        assert_eq!(x.flattened, y["flattened"].as_bool().unwrap());
        near_v("qi", x.qi_oil, &y["qiOil"], 1e-9);
    }
}
