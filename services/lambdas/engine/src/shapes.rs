//! The app's own JSON shapes (camelCase, as `applications/app/src/engine` and a saved project write them) into the
//! engine's types. The golden test reads its cases through here, so a shape read wrongly shows as a wrong figure.

use std::sync::Arc;

use serde_json::Value;

use super::*;

pub fn f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}
pub fn fz(v: &Value, k: &str) -> f64 {
    f(v, k).unwrap_or(0.0)
}
pub fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}
pub fn sz(v: &Value, k: &str) -> String {
    s(v, k).unwrap_or_default()
}
pub fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}
pub fn form_of_word(v: &Value) -> Option<ArpsForm> {
    match v.get("form").and_then(Value::as_str)? {
        "exponential" => Some(ArpsForm::Exponential),
        "harmonic" => Some(ArpsForm::Harmonic),
        "hyperbolic" => Some(ArpsForm::Hyperbolic),
        _ => None,
    }
}
pub fn arps(v: &Value) -> ArpsParams {
    ArpsParams {
        qi: fz(v, "qi"),
        di: fz(v, "di"),
        b: fz(v, "b"),
        dmin: f(v, "dmin").unwrap_or(0.06),
        form: form_of_word(v),
    }
}
pub fn partial(v: &Value) -> PartialArps {
    PartialArps {
        qi: f(v, "qi"),
        di: f(v, "di"),
        b: f(v, "b"),
        dmin: f(v, "dmin"),
        form: form_of_word(v),
    }
}
pub fn segmented(v: &Value) -> SegmentedStream {
    SegmentedStream {
        shift: f(v, "shift"),
        end_months: f(v, "endMonths"),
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
pub fn stream(v: &Value) -> StreamModel {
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
pub fn trend(v: &Value) -> Option<Trend> {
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
pub fn ratios(v: &Value) -> Option<Ratios> {
    v.as_object()?;
    Some(Ratios {
        gor: trend(&v["gor"]),
        ngl_yield: trend(&v["nglYield"]),
        wor: trend(&v["wor"]),
        water_cut: trend(&v["waterCut"]),
    })
}
pub fn mode_of(v: &Value) -> ForecastMode {
    match v.as_str().unwrap_or("auto") {
        "manual" => ForecastMode::Manual,
        "type_curve" => ForecastMode::TypeCurve,
        "segments" => ForecastMode::Segments,
        _ => ForecastMode::Auto,
    }
}
pub fn forecast(v: &Value) -> ForecastParams {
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
pub fn ownership(v: &Value) -> Option<Ownership> {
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
                payout_gross: x["payoutBasis"] == "gross",
                payout_invest: x["payoutInvest"].as_bool(),
                payout_interest: f(x, "payoutInterest"),
                payout_disc: f(x, "payoutDisc"),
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
pub fn market(v: &Value) -> Market {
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
pub fn adjust(v: &Value) -> Option<Adjust> {
    let o = v.as_object()?;
    let mut a = Adjust::default();
    for (k, x) in o {
        a.set(AdjustKey::parse(k)?, x.as_f64()?);
    }
    Some(a)
}
pub fn tax(v: &Value) -> Option<IncomeTaxParams> {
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
pub fn add(v: &Value) -> ProjectAdd {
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
pub fn deck_of(v: &Value) -> Vec<PricePoint> {
    v.as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .map(|p| PricePoint {
            month: sz(p, "month"),
            wti: fz(p, "wti"),
            hh: fz(p, "hh"),
        })
        .collect()
}
pub fn input(v: &Value, deck: &Arc<Vec<PricePoint>>) -> CaseEconInput {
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
                wi: f(c, "wi"),
                in_service_months: f(c, "inServiceMonths")
                    .map_or(0, |x| js_round(x).max(0.0) as usize),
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
                    "model" => SevSource::Model,
                    _ => SevSource::Market,
                },
                model: c.get("model").filter(|m| m.is_object()).map(|m| {
                    (
                        s(m, "name").unwrap_or_else(|| "tax model".to_string()),
                        rates(m),
                    )
                }),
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
        streams: streams(&v["streams"]),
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
pub fn group_spec(v: &Value) -> GroupSpec {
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
        cut_max: v["cut"] == "max",
    }
}

/// A state tax table as the app keeps it: incentives keyed by id, which the engine lists with the id inside.
pub fn severance_table(v: &Value) -> Result<SeveranceTable, serde_json::Error> {
    let mut v = v.clone();
    for st in v.as_object_mut().into_iter().flat_map(|o| o.values_mut()) {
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
    serde_json::from_value(v)
}
/// A tax model's rates.
pub fn rates(v: &Value) -> SeveranceRates {
    SeveranceRates {
        oil: fz(v, "oil"),
        gas: fz(v, "gas"),
        ngl: f(v, "ngl"),
        note: s(v, "note"),
        terms: serde_json::from_value(v.clone()).unwrap_or_default(),
    }
}
pub fn streams(v: &Value) -> Streams {
    let basis = |k: &str| match v[k].as_str() {
        Some("nri") => Some(StreamBasis::Nri),
        Some("wi") => Some(StreamBasis::Wi),
        Some("gross") => Some(StreamBasis::Gross),
        _ => None,
    };
    Streams {
        tax: basis("tax"),
        ad_val: basis("adVal"),
        opex: basis("opex"),
        capex: basis("capex"),
    }
}
