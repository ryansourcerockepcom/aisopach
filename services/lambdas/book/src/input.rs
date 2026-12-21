//! A case and the settings into the engine's input (workbench.ts forecastFor, ownershipFor, inputFor).

use std::collections::BTreeSet;
use std::sync::{Arc, LazyLock};

use engine::crown::{CrownProvince, CrownSpec, SkParams, c_star};
use engine::{
    CaseEconInput, DEFAULT_INCOME_TAX, DEFAULT_KNOBS, EResult, FORECAST_HORIZON_MONTHS,
    ForecastInput, ForecastMode, ForecastParams, PricePoint, ProdMonth, RATES, SeveranceTable,
    add_months, build_forecast, flat_deck, js_round, month_index, shapes, to_index,
};
use serde_json::{Value, json};

use crate::{Problem, Project, items, number, object, spread, text};

/// The state tax table the app ships, written by the parity fixture script from applications/app/src/engine.
static STATE_TAXES: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../fixtures/state_severance.json"))
        .expect("the shipped state tax table is valid JSON")
});

/// The shipped table with the project's changes to a state's rates on top.
pub fn state_taxes(settings: &Value) -> Result<Arc<SeveranceTable>, Problem> {
    let mut t = STATE_TAXES.clone();
    for (k, v) in settings["stateTaxes"].as_object().into_iter().flatten() {
        if let Some(st) = t.get_mut(k) {
            st["base"] = spread(&st["base"], v);
        }
    }
    shapes::severance_table(&t)
        .map(Arc::new)
        .map_err(|_| Problem("The project's state tax rates could not be read.".to_string()))
}

pub fn cost_free(c: &Value) -> bool {
    matches!(c["interest"].as_str(), Some(x) if x != "wi")
}

fn history(c: &Value) -> Vec<ProdMonth> {
    items(c, "history")
        .iter()
        .map(|h| ProdMonth {
            month: text(h, "month").to_string(),
            oil: shapes::fz(h, "oil"),
            gas: shapes::fz(h, "gas"),
            water: shapes::fz(h, "water"),
            ngl: shapes::fz(h, "ngl"),
            days: number(h, "days"),
        })
        .collect()
}

pub fn forecast_for(c: &Value, s: &Value) -> EResult<ForecastParams> {
    let hist = history(c);
    let undeveloped = !hist.iter().any(|h| h.oil > 0.0 || h.gas > 0.0);
    let f = &c["forecast"];
    let k = number(c, "typeCurveFactor").unwrap_or(1.0);
    let tc = &c["typeCurve"];
    let type_curve = tc.is_object().then(|| {
        let mut o = shapes::arps(&tc["oil"]);
        let mut g = shapes::arps(&tc["gas"]);
        o.qi *= k;
        g.qi *= k;
        (o, g)
    });
    let last = hist.last().map(|h| h.month.clone());
    let fit_window = match (f["fitFrom"].as_str().filter(|m| !m.is_empty()), &last) {
        (Some(from), Some(last)) if from <= last.as_str() => {
            usize::try_from(month_index(from, last) + 1).ok()
        }
        _ => None,
    };
    let method = |p: &str| f[p].as_str();
    let seg = |p: &str| {
        let x = &f["segments"][p];
        (method(p) == Some("segments") && !items(x, "segments").is_empty())
            .then(|| shapes::segmented(x))
    };
    let water = if method("water") == Some("manual") && f["waterManual"].is_object() {
        let mut one = object(&f["waterManual"]);
        one.insert("kind".to_string(), json!("arps"));
        Some(shapes::segmented(&json!({ "segments": [one] })))
    } else {
        seg("water")
    };
    let trend = |p: &str, k: &str| {
        if p.is_empty() || method(p) == Some("ratio") {
            f["ratios"][k].clone()
        } else {
            Value::Null
        }
    };
    let ratios = json!({ "gor": trend("gas", "gor"), "wor": trend("water", "wor"), "nglYield": trend("", "nglYield") });
    let any_ratio = ratios
        .as_object()
        .into_iter()
        .flatten()
        .any(|(_, v)| v.as_array().is_some_and(|a| !a.is_empty()));
    // A project from before forecast methods has overrides and no method: they still apply.
    let over = |p: &str, k: &str| {
        (matches!(method(p), None | Some("manual")) && c[k].is_object())
            .then(|| shapes::partial(&c[k]))
    };
    build_forecast(&ForecastInput {
        as_of: format!("{}-01", text(s, "asOf")),
        mode: if undeveloped && type_curve.is_some() {
            ForecastMode::TypeCurve
        } else {
            ForecastMode::Auto
        },
        first_prod_date: if undeveloped {
            shapes::s(c, "startMonth").filter(|m| !m.is_empty())
        } else {
            None
        },
        oil_override: over("oil", "oilOverride"),
        gas_override: over("gas", "gasOverride"),
        type_curve,
        seg_oil: seg("oil"),
        seg_gas: seg("gas"),
        seg_water: water,
        ratios: any_ratio.then(|| shapes::ratios(&ratios)).flatten(),
        start_month: None,
        fit_window_months: fit_window,
        form: shapes::form_of_word(f),
        knobs: Some(DEFAULT_KNOBS),
        history: hist,
    })
}

/// The ownership steps: the interest at start, after payout or a date, and the lease end. Null when there is one.
fn ownership_for(c: &Value, wi: f64) -> Value {
    let by_product = |x: &Value, into: &mut Value| {
        for k in ["nriGas", "nriNgl"] {
            if let Some(v) = number(x, k) {
                into[k] = json!(v);
            }
        }
    };
    let mut first = json!({ "trigger": "start", "wi": wi, "nri": shapes::fz(c, "nri") });
    by_product(c, &mut first);
    let mut steps = vec![first];
    let r = &c["reversion"];
    if r.is_object() && !cost_free(c) {
        let mut st = json!({ "wi": shapes::fz(r, "wi"), "nri": shapes::fz(r, "nri") });
        by_product(r, &mut st);
        let more = match text(r, "trigger") {
            "payout" => json!({
                "trigger": "payout", "payoutMultiple": number(r, "payoutMultiple").unwrap_or(1.0),
                "payoutBasis": r["payoutBasis"], "payoutInvest": r["payoutInvest"],
                "payoutInterest": r["payoutInterest"], "payoutDisc": r["payoutDisc"], "label": "After payout",
            }),
            "irr" => {
                json!({ "trigger": "irr", "irrHurdle": number(r, "irrHurdle").unwrap_or(0.1), "label": "After the return hurdle" })
            }
            "volume" => {
                json!({ "trigger": "volume", "cumBoe": shapes::fz(r, "cumBoe"), "label": "After the volume hurdle" })
            }
            _ => json!({ "trigger": "month", "month": r["month"], "label": "Reversion" }),
        };
        steps.push(spread(&st, &more));
    }
    if let Some(end) = c["leaseEnd"].as_str().filter(|m| !m.is_empty()) {
        let last = steps.last().cloned().unwrap_or(Value::Null);
        steps.push(spread(
            &last,
            &json!({ "trigger": "lease_end", "month": end, "label": null }),
        ));
    }
    if steps.len() > 1 || number(c, "nriGas").is_some() || number(c, "nriNgl").is_some() {
        json!({ "steps": steps })
    } else {
        Value::Null
    }
}

const MATCH_FIELDS: [&str; 5] = ["basin", "state", "county", "formation", "operator"];
fn area_matches(a: &Value, c: &Value) -> bool {
    let clean = |v: &Value, k: &str| text(v, k).trim().to_lowercase();
    let keys: Vec<&str> = MATCH_FIELDS
        .into_iter()
        .filter(|k| !clean(&a["match"], k).is_empty())
        .collect();
    !keys.is_empty() && keys.iter().all(|k| clean(c, k) == clean(&a["match"], k))
}
/// The area whose terms a well takes: its own choice ("none" for no area), else the first that matches.
fn area_for<'a>(c: &Value, s: &'a Value) -> Option<&'a Value> {
    let list = items(s, "areas");
    match text(&c["econ"], "areaId") {
        "none" => None,
        "" => list.iter().find(|a| area_matches(a, c)),
        id => list.iter().find(|a| text(a, "id") == id),
    }
}

/// The well's deck (its own, else the project's active one) month by month, or the flat prices in Settings.
/// Under the SEC the project keeps its flat twelve-month average, as the rules require.
fn deck_for(c: &Value, s: &Value) -> Result<Vec<PricePoint>, String> {
    let start = add_months(text(s, "asOf"), 1);
    let own = &c["econ"]["deckId"];
    let id = if own.is_null() { &s["deckId"] } else { own };
    let deck = id
        .as_str()
        .filter(|id| !id.is_empty() && text(s, "mode") != "sec")
        .and_then(|id| items(s, "priceDecks").iter().find(|d| text(d, "id") == id));
    match deck {
        Some(d) => deck_points(d, &start, FORECAST_HORIZON_MONTHS),
        None => Ok(flat_deck(
            &start,
            shapes::fz(s, "wti"),
            shapes::fz(s, "hh"),
            FORECAST_HORIZON_MONTHS,
        )),
    }
}

fn is_period(p: &str) -> bool {
    engine::is_month(p) || (p.len() == 4 && p.bytes().all(|b| b.is_ascii_digit()))
}
/// A deck (by year or by month) from `start`, escalating past its last point at its rates, with optional caps.
fn deck_points(deck: &Value, start: &str, months: i32) -> Result<Vec<PricePoint>, String> {
    let mut pts: Vec<(&str, f64, f64)> = items(deck, "points")
        .iter()
        .filter(|p| is_period(text(p, "period")))
        .map(|p| (text(p, "period"), shapes::fz(p, "wti"), shapes::fz(p, "hh")))
        .collect();
    pts.sort_by(|a, b| a.0.cmp(b.0));
    let (Some(first), Some(last)) = (pts.first().copied(), pts.last().copied()) else {
        return Err(format!(
            "The deck \"{}\" has no prices.",
            text(deck, "name")
        ));
    };
    let last_month = if last.0.len() == 4 {
        format!("{}-12", last.0)
    } else {
        last.0.to_string()
    };
    let capped = |v: f64, cap: Option<f64>, held: f64| cap.map_or(v, |c| v.min(c.max(held)));
    let (oil_esc, gas_esc) = (shapes::fz(deck, "oilEscPct"), shapes::fz(deck, "gasEscPct"));
    let mut prev = first;
    let mut out = Vec::with_capacity(usize::try_from(months).unwrap_or(0));
    for i in 0..months {
        let month = add_months(start, i);
        let hit = pts
            .iter()
            .find(|p| p.0 == month)
            .or_else(|| pts.iter().find(|p| p.0 == &month[..4]));
        let (wti, hh) = if let Some(p) = hit {
            prev = *p;
            (p.1, p.2)
        } else if month > last_month {
            let yrs = f64::from(month_index(&last_month, &month)) / 12.0;
            (
                capped(
                    last.1 * (1.0 + oil_esc).powf(yrs),
                    number(deck, "capWti"),
                    last.1,
                ),
                capped(
                    last.2 * (1.0 + gas_esc).powf(yrs),
                    number(deck, "capHh"),
                    last.2,
                ),
            )
        } else {
            // A month before the first point, or a gap in a monthly strip: carry the nearest earlier price.
            (prev.1, prev.2)
        };
        out.push(PricePoint { month, wti, hh });
    }
    Ok(out)
}

/// The rates every run carries: the standard ones plus the project's present worth profile, in order.
fn rates_for(s: &Value) -> Vec<f64> {
    let own = items(s, "pwRates")
        .iter()
        .filter_map(Value::as_f64)
        .filter(|r| (0.0..=1.0).contains(r));
    let pct: BTreeSet<i64> = RATES
        .into_iter()
        .chain(own)
        .map(|r| js_round(r * 100.0) as i64)
        .collect();
    pct.into_iter().map(|p| p as f64 / 100.0).collect()
}

/// The intangible share a line runs on: its own, else its category's (if the project set categories), else none.
fn intangible_for(k: &Value, s: &Value) -> Option<f64> {
    number(k, "intangiblePct").or_else(|| {
        let name = k["category"].as_str().filter(|x| !x.is_empty())?;
        let cat = items(s, "investCats")
            .iter()
            .find(|c| text(c, "name") == name)?;
        number(cat, "intangiblePct")
    })
}

fn add_of(p: &Value) -> Value {
    let month = engine::ym(text(p, "startMonth"));
    let usd = shapes::fz(p, "capexUsd");
    let wait = js_round(shapes::fz(p, "monthsToFirstProd")).clamp(0.0, 1200.0) as i32;
    json!({
        "id": p["id"], "name": p["name"], "kind": p["kind"],
        "firstProdMonth": add_months(month, wait),
        "risk": shapes::fz(p, "risk").clamp(0.0, 1.0), "oil": p["oil"], "gas": p["gas"],
        "capex": if usd == 0.0 { json!([]) } else { json!([{ "month": month, "usd": usd }]) },
        "loeDeltaMonth": p["loeDeltaMonth"], "aroDeltaUsd": p["aroDeltaUsd"],
        "arrestPct": shapes::fz(p, "arrestPct").clamp(0.0, 1.0),
    })
}

fn default_tax() -> Value {
    let d = DEFAULT_INCOME_TAX;
    json!({
        "federalRate": d.federal_rate, "stateRate": d.state_rate, "idcPct": d.idc_pct,
        "idcExpensePct": d.idc_expense_pct, "tangibleMethod": "macrs7", "depletionMethod": "greater",
        "percentageDepletionRate": d.percentage_depletion_rate,
        "percentageDepletionNetIncomeCap": d.percentage_depletion_net_income_cap,
        "leaseholdCostUsd": d.leasehold_cost_usd, "lossCarryforward": d.loss_carryforward,
        "severanceDeductible": d.severance_deductible,
    })
}

/// The engine's Crown royalty input for a Canadian well on Crown land (canada.ts crownSpecFor).
fn crown_for(c: &Value, s: &Value) -> Option<CrownSpec> {
    let k = &c["canada"];
    let province = match k["province"].as_str()? {
        "AB" => CrownProvince::Ab,
        "BC" => CrownProvince::Bc,
        "SK" => CrownProvince::Sk,
        _ => return None,
    };
    let share = number(k, "crownShare").filter(|x| *x > 0.0)?;
    if cost_free(c) {
        return None;
    }
    let cfg = &s["canada"];
    let display = &s["display"];
    let sk = spread(
        &json!({ "incentiveRate": 0.025, "incentiveM3": 8000, "minRate": 0.05, "maxRate": 0.35, "lowPriceCadM3": 250, "highPriceCadM3": 700 }),
        &cfg["sk"],
    );
    let lateral_m = number(c, "lateralFt").map_or(0.0, |ft| ft * 0.3048);
    Some(CrownSpec {
        province,
        share: share.min(1.0),
        allowance_cad: c_star(
            shapes::fz(k, "tvdM"),
            number(k, "tllM").unwrap_or(lateral_m),
            shapes::fz(k, "proppantT"),
        ),
        prior_revenue_cad: number(k, "priorRevenueCad"),
        cad_per_usd: number(cfg, "cadPerUsd").unwrap_or_else(|| {
            if text(display, "currency") == "CAD" {
                number(display, "perUsd").unwrap_or(1.37)
            } else {
                1.37
            }
        }),
        sk: SkParams {
            incentive_rate: shapes::fz(&sk, "incentiveRate"),
            incentive_m3: shapes::fz(&sk, "incentiveM3"),
            min_rate: shapes::fz(&sk, "minRate"),
            max_rate: shapes::fz(&sk, "maxRate"),
            low_price_cad_m3: shapes::fz(&sk, "lowPriceCadM3"),
            high_price_cad_m3: shapes::fz(&sk, "highPriceCadM3"),
        },
    })
}

impl Project {
    /// The engine's input for a case already resolved to its versions.
    pub(crate) fn input_for(
        &self,
        c: &Value,
        forecast: ForecastParams,
    ) -> Result<CaseEconInput, String> {
        let s = &self.settings;
        let free = cost_free(c);
        // A cost-free owner never pays operating costs or capital: the engine charges neither when WI is zero.
        let wi = if free { 0.0 } else { shapes::fz(c, "wi") };
        let e = &c["econ"];
        let paid = |k: &str| if free { 0.0 } else { shapes::fz(e, k) };
        let area = area_for(c, s).map_or(&Value::Null, |a| &a["market"]);
        let mut market = spread(&spread(&s["market"], area), &e["market"]);
        // A lease clause free of deductions: the owner is paid before gathering and transport are taken out.
        if free && text(c, "deductions") == "free" {
            market["gathering_per_mcf"] = json!(0);
            market["transport_per_bbl"] = json!(0);
        }
        let capex: Vec<Value> = items(c, "capex")
            .iter()
            .map(|k| {
                json!({
                    "month": k["month"], "usd": shapes::fz(k, "usd") * number(k, "mult").unwrap_or(1.0),
                    "note": k["note"], "intangiblePct": intangible_for(k, s), "wi": number(k, "wi"),
                    "inServiceMonths": number(k, "inServiceDays").map(|d| js_round(d / 30.4375)),
                })
            })
            .collect();
        let model = e["taxModelId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .and_then(|id| items(s, "taxModels").iter().find(|m| text(m, "id") == id));
        let sev = &e["severance"];
        let severance = match model {
            Some(m) => json!({ "source": "model", "model": m }),
            None if !text(sev, "state").is_empty() => json!({
                "source": "state", "state": sev["state"], "incentive": sev["incentive"], "incentiveUntil": sev["until"],
            }),
            None => Value::Null,
        };
        let either = |k: &str| {
            if s[k].is_object() || e[k].is_object() {
                spread(&s[k], &e[k])
            } else {
                Value::Null
            }
        };
        let tax = if e["tax"].is_object() {
            spread(&default_tax(), &e["tax"])
        } else {
            Value::Null
        };
        let hist = items(c, "history");
        let cum = |k: &str| hist.iter().map(|h| shapes::fz(h, k)).sum::<f64>();
        let adds: Vec<Value> = items(c, "projects")
            .iter()
            .filter(|p| p["include"] == true && text(p, "status") != "dropped")
            .map(add_of)
            .collect();
        let mut v = json!({
            "id": c["id"], "name": c["name"], "category": c["category"],
            "interestType": match c["interest"].as_str() { Some("orri") => "orri", Some("royalty") => "royalty", _ => "op_wi" },
            "wi": wi, "nri": shapes::fz(c, "nri"), "ownership": ownership_for(c, wi), "market": market,
            "asOf": format!("{}-01", self.as_of()),
            "loeFixed": shapes::fz(c, "loeFixed"), "loeVarBoe": shapes::fz(c, "loeVarBoe"),
            "overheadPerMonth": paid("overheadPerMonth"), "capex": capex,
            "aroUsd": paid("aroUsd"), "salvageUsd": paid("salvageUsd"), "econLimitUsd": 0,
            "econLimit": either("econLimit"), "severance": severance, "streams": either("streams"), "tax": tax,
            "costEscPct": shapes::fz(s, "costEscPct"), "cumOil": cum("oil"), "cumGas": cum("gas"), "adds": adds,
            "conventions": s["conventions"], "multipliers": e["multipliers"],
            // Economics that change over time; a cost-free interest takes prices only.
            "priceSteps": e["priceSteps"], "marketSteps": e["marketSteps"],
            "capexEscPct": number(e, "capexEscPct").or(number(s, "capexEscPct")),
            "escStart": Some(text(e, "escStart")).filter(|m| !m.is_empty()).or(Some(text(s, "escStart"))).filter(|m| !m.is_empty()),
        });
        if !free {
            v["costSteps"] = e["costSteps"].clone();
            for k in ["loeOilBbl", "loeGasMcf"] {
                v[k] = json!(number(e, k).filter(|x| *x != 0.0));
            }
            if number(&e["npi"], "pct").is_some_and(|p| p > 0.0) {
                v["npi"] = e["npi"].clone();
            }
        }
        let deck = Arc::new(deck_for(c, s)?);
        let mut i = shapes::input(&v, &deck);
        i.forecast = forecast;
        i.crown = crown_for(c, s);
        i.rates = Some(rates_for(s));
        i.severance_table = Some(self.severance.clone());
        Ok(i)
    }
}

/// The month after `m`, by index; used where the app compares months as text.
pub(crate) fn next(m: &str) -> String {
    engine::from_index(to_index(m) + 1)
}
