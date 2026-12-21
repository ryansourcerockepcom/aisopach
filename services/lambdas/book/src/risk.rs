//! What-ifs and sensitivities over a class of cases (operators.ts): each prepares the project for an engine function
//! in `engine::analysis` and reads the answer back.

use engine::analysis::{BookCase, SensitivityVar, TornadoResult, evaluate_book, tornado};
use engine::{Adjust, AdjustKey, stress_deck};
use serde::Serialize;
use serde_json::Value;

use crate::{Problem, Project, input, prepare, problem, text};

/// A cumulative class, as PRMS and the SEC define them: 2P is proved plus probable, 2C is C1 plus C2.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CaseSet {
    pub code: &'static str,
    pub label: &'static str,
    pub categories: &'static [&'static str],
}
const SETS: [CaseSet; 9] = [
    CaseSet {
        code: "1P",
        label: "Proved (1P)",
        categories: &["PDP", "PDNP", "PUD"],
    },
    CaseSet {
        code: "2P",
        label: "Proved + probable (2P)",
        categories: &["PDP", "PDNP", "PUD", "PROB"],
    },
    CaseSet {
        code: "3P",
        label: "Proved + probable + possible (3P)",
        categories: &["PDP", "PDNP", "PUD", "PROB", "POSS"],
    },
    CaseSet {
        code: "1C",
        label: "Contingent, low (1C)",
        categories: &["C1"],
    },
    CaseSet {
        code: "2C",
        label: "Contingent, best (2C)",
        categories: &["C1", "C2"],
    },
    CaseSet {
        code: "3C",
        label: "Contingent, high (3C)",
        categories: &["C1", "C2", "C3"],
    },
    CaseSet {
        code: "1U",
        label: "Prospective, low (1U)",
        categories: &["U1"],
    },
    CaseSet {
        code: "2U",
        label: "Prospective, best (2U)",
        categories: &["U1", "U2"],
    },
    CaseSet {
        code: "3U",
        label: "Prospective, high (3U)",
        categories: &["U1", "U2", "U3"],
    },
];
/// The classes a project can be run on: under the SEC only reserves are reported.
pub fn case_sets(p: &Project) -> &'static [CaseSet] {
    if text(&p.settings, "mode") == "sec" {
        &SETS[..3]
    } else {
        &SETS
    }
}
impl CaseSet {
    pub fn pick(p: &Project, code: &str) -> Result<CaseSet, Problem> {
        match case_sets(p)
            .iter()
            .find(|s| s.code.eq_ignore_ascii_case(code.trim()))
        {
            Some(s) => Ok(*s),
            None => problem(format!(
                "\"{code}\" is not a class this project reports. Use one of: {}.",
                case_sets(p)
                    .iter()
                    .map(|s| s.code)
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        }
    }
}

/// The project's cases in a class, prepared for the engine; a case it cannot forecast is listed apart.
pub fn book_cases(p: &Project, set: CaseSet) -> (Vec<BookCase>, Vec<(String, String)>) {
    let mut cases = Vec::new();
    let mut skipped = Vec::new();
    for c in p.zone_ready().cases {
        // Group cases have no forecast of their own; their members run instead.
        if !set.categories.contains(&text(&c, "category")) || c["unit"].is_object() {
            continue;
        }
        let c = prepare::resolve_well(&c, &p.settings["qualifiers"]);
        let made = input::forecast_for(&c, &p.settings)
            .map_err(|e| e.to_string())
            .and_then(|fc| p.input_for(&c, fc));
        let name = text(&c, "name").to_string();
        match made {
            Ok(input) => cases.push(BookCase {
                id: text(&c, "id").to_string(),
                name,
                input,
                ..BookCase::default()
            }),
            Err(why) => skipped.push((name, why)),
        }
    }
    (cases, skipped)
}

/// One change to the inputs, run over every case of a class.
#[derive(Clone, Debug, Default)]
pub struct WhatIf {
    pub key: String,
    pub label: String,
    pub adjust: Adjust,
    /// Replace the price deck with the lenders' screening deck (the bank downside).
    pub stress: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioResult {
    pub key: String,
    pub label: String,
    pub pv10: f64,
    pub net_boe: f64,
    pub net_cf: f64,
    pub capex: f64,
    /// Cases with value at all (PV10 above zero).
    pub economic: usize,
    pub cases: usize,
}

pub fn what_if(cases: &[BookCase], w: &WhatIf) -> Result<ScenarioResult, Problem> {
    let mut stressed = Vec::new();
    if w.stress {
        stressed = cases.to_vec();
        for c in &mut stressed {
            c.input.deck = stress_deck(&c.input.deck).into();
        }
    }
    let list = if w.stress { &stressed } else { cases };
    let adjust = w.adjust;
    let runs = evaluate_book(list, &[], &|_| Some(adjust)).map_err(|e| Problem(e.to_string()))?;
    // A case that loses money counts as zero, as it does in the reserves totals. In the project's order, so the
    // same request always adds up the same way.
    let econ: Vec<_> = list
        .iter()
        .filter_map(|c| runs.get(&c.id))
        .filter(|e| e.net_cf > 0.0 && e.life_months > 0)
        .collect();
    Ok(ScenarioResult {
        key: w.key.clone(),
        label: w.label.clone(),
        pv10: econ.iter().map(|e| e.pv10()).sum(),
        net_boe: econ.iter().map(|e| e.net.boe).sum(),
        net_cf: econ.iter().map(|e| e.net_cf).sum(),
        capex: econ.iter().map(|e| e.capex).sum(),
        economic: econ.iter().filter(|e| e.pv10() > 0.0).count(),
        cases: runs.len(),
    })
}

/// The app's scenarios side by side: your case, the bank downside, prices, costs, volumes and timing.
pub fn compare(cases: &[BookCase]) -> Result<Vec<ScenarioResult>, Problem> {
    use AdjustKey as K;
    let price = |k: f64| Adjust::of(K::OilPriceMult, k).with(K::GasPriceMult, k);
    let list: [(&str, &str, Adjust); 7] = [
        ("base", "Your case", Adjust::default()),
        ("bank", "Bank downside", Adjust::default()),
        ("low", "Prices 30% lower", price(0.7)),
        ("high", "Prices 30% higher", price(1.3)),
        (
            "costs",
            "Costs 20% higher",
            Adjust::of(K::LoeMult, 1.2).with(K::CapexMult, 1.2),
        ),
        (
            "volumes",
            "Volumes 15% lower",
            Adjust::of(K::VolumeMult, 0.85),
        ),
        (
            "delay",
            "New wells a year late",
            Adjust::of(K::DelayMonths, 12.0),
        ),
    ];
    list.into_iter()
        .map(|(key, label, adjust)| {
            what_if(
                cases,
                &WhatIf {
                    key: key.to_string(),
                    label: label.to_string(),
                    adjust,
                    stress: key == "bank",
                },
            )
        })
        .collect()
}

/// Each input moved alone, low and high, ranked by how far PV10 swings (the app's tornado).
pub fn sensitivities(cases: &[BookCase]) -> Result<TornadoResult, Problem> {
    use AdjustKey as K;
    let vars: Vec<SensitivityVar> = [
        (
            "oil",
            "Oil price",
            K::OilPriceMult,
            0.7,
            1.3,
            "−30%",
            "+30%",
        ),
        (
            "gas",
            "Gas price",
            K::GasPriceMult,
            0.7,
            1.3,
            "−30%",
            "+30%",
        ),
        (
            "volume",
            "Volumes",
            K::VolumeMult,
            0.85,
            1.15,
            "−15%",
            "+15%",
        ),
        (
            "decline",
            "Decline rate",
            K::DeclineMult,
            1.2,
            0.8,
            "+20%",
            "−20%",
        ),
        (
            "loe",
            "Operating cost",
            K::LoeMult,
            1.2,
            0.8,
            "+20%",
            "−20%",
        ),
        ("capex", "Capital", K::CapexMult, 1.2, 0.8, "+20%", "−20%"),
        (
            "delay",
            "Timing of new wells",
            K::DelayMonths,
            12.0,
            0.0,
            "12 months late",
            "on time",
        ),
    ]
    .into_iter()
    .map(|(key, label, k, low, high, lo, hi)| SensitivityVar {
        key: key.to_string(),
        label: label.to_string(),
        low: Adjust::of(k, low),
        high: Adjust::of(k, high),
        low_label: lo.to_string(),
        high_label: hi.to_string(),
        enabled: true,
    })
    .collect();
    tornado(cases, &[], None, &vars).map_err(|e| Problem(e.to_string()))
}

/// The engine's knobs from a JSON object, refusing a name it doesn't know.
pub fn adjust_from(v: &Value) -> Result<Adjust, Problem> {
    let mut a = Adjust::default();
    for (k, x) in v.as_object().into_iter().flatten() {
        match (AdjustKey::parse(k), x.as_f64()) {
            (Some(key), Some(x)) if x.is_finite() => a.set(key, x),
            (None, _) => return problem(format!("There is no change called \"{k}\".")),
            _ => return problem(format!("{k} must be a number.")),
        }
    }
    Ok(a)
}
