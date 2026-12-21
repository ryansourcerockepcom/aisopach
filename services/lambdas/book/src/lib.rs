//! A saved project, run on the engine. The behavioural spec is the app's `workbench.ts` and the files it uses
//! (`zones.ts`, `qualifiers.ts`, `units.ts`, `decks.ts`, `scenarios.ts`, `operators.ts`); this crate wires the same
//! inputs to the Rust engine and adds no figure of its own.

mod input;
mod prepare;
mod risk;

use std::collections::{HashMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use engine::classification::{
    CaseClassMeta, ClassifyInput, ClassifyOpts, Dashboard, DeckBasis, ReportingMode, dashboard,
};
use engine::{CaseEcon, DEFAULT_KNOBS, ForecastParams, SeveranceTable, is_month, shapes};
use serde_json::{Map, Value, json};

pub use prepare::{scenario_names, scenario_of};
pub use risk::{
    CaseSet, ScenarioResult, WhatIf, adjust_from, book_cases, case_sets, compare, sensitivities,
    what_if,
};

/// Why a project can't be run, in words for the person.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem(pub String);
impl std::fmt::Display for Problem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Problem {}
fn problem<T>(s: impl Into<String>) -> Result<T, Problem> {
    Err(Problem(s.into()))
}

/// Prices for one run, in place of the project's; nothing is saved.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Overrides {
    /// Flat WTI, $/bbl, and Henry Hub, $/MMBtu; the one left out keeps the project's flat price.
    pub wti: Option<f64>,
    pub hh: Option<f64>,
    /// A scenario of the project's, by id or name; `None` is the one the project runs on.
    pub scenario: Option<String>,
}

/// A project ready to run: its settings (scenario and price overrides on top) and its cases.
pub struct Project {
    pub(crate) cases: Vec<Value>,
    pub(crate) settings: Value,
    pub(crate) leases: Vec<Value>,
    pub(crate) severance: Arc<SeveranceTable>,
    /// The scenario the settings came from.
    pub scenario: String,
}

#[derive(Clone, Debug, Default)]
pub struct CaseRun {
    pub forecast: Option<ForecastParams>,
    pub econ: Option<CaseEcon>,
    pub error: Option<String>,
}

pub struct Evaluation {
    pub runs: HashMap<String, CaseRun>,
    /// Cases kept out of every total: members a group reports instead, graph-only groups, and non-economic cases.
    pub left_out: HashSet<String>,
    pub dashboard: Dashboard,
}

pub(crate) fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
pub(crate) fn number(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}
pub(crate) fn items<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}
/// `{...a, ...b}`: a null in `b` overrides, as it does in the app.
pub(crate) fn spread(a: &Value, b: &Value) -> Value {
    let mut out = a.as_object().cloned().unwrap_or_default();
    for (k, v) in b.as_object().into_iter().flatten() {
        out.insert(k.clone(), v.clone());
    }
    Value::Object(out)
}

/// The market terms a new project starts with (workbench.ts DEFAULT_MARKET).
fn default_market() -> Value {
    json!({
        "oil_diff": -3, "gas_diff": -0.6, "btu_factor": 1.05, "ngl_pct_wti": 0.3, "ngl_yield_bbl_per_mmcf": 0,
        "gathering_per_mcf": 0.35, "transport_per_bbl": 1.5, "sev_tax_oil_pct": 0.046, "sev_tax_gas_pct": 0.075,
        "ad_val_pct": 0.02, "water_disposal_per_bbl": 0.9,
    })
}

/// Most cases one run takes, so a request ends well inside the function's time.
pub const MAX_CASES: usize = 5000;

impl Project {
    pub fn read(book: &Value, over: &Overrides) -> Result<Project, Problem> {
        let Some(b) = book.as_object() else {
            return problem("The saved project could not be read.");
        };
        let cases: Vec<Value> = items(book, "cases")
            .iter()
            .filter(|c| c.is_object() && !text(c, "id").is_empty())
            .cloned()
            .collect();
        if cases.len() > MAX_CASES {
            return problem(format!(
                "The project has {} cases; the most one run takes is {MAX_CASES}.",
                cases.len()
            ));
        }
        let given = b.get("settings").cloned().unwrap_or(json!({}));
        let mut settings = spread(
            &json!({ "mode": "prms", "wti": 70, "hh": 3.5, "secPrices": false, "costEscPct": 0 }),
            &given,
        );
        settings["market"] = spread(&default_market(), &given["market"]);
        let chosen = prepare::scenario_of(book, over.scenario.as_deref())?;
        prepare::scenario_settings(book, &chosen, &mut settings);
        if !is_month(text(&settings, "asOf")) {
            return problem("The project has no effective date (a month, YYYY-MM).");
        }
        for (k, v) in [("wti", over.wti), ("hh", over.hh)] {
            if let Some(v) = v {
                if !v.is_finite() || !(0.0..=1000.0).contains(&v) {
                    return problem(format!("{k} must be a price between 0 and 1000."));
                }
                settings[k] = json!(v);
                // A price given for this run is the price: no deck on top, and it is not the SEC average.
                settings["deckId"] = Value::Null;
                settings["secPrices"] = json!(false);
            }
        }
        let flat_only = over.wti.is_some() || over.hh.is_some();
        let mut cases = cases;
        // Asked for by name, a scenario runs its own cases, as it does side by side in the app's reports.
        if over.scenario.is_some()
            && let Some(ids) = prepare::scenario_cases(book, &chosen)
        {
            cases.retain(|c| ids.contains(text(c, "id")));
        }
        if flat_only {
            for c in &mut cases {
                if let Some(e) = c.get_mut("econ").and_then(Value::as_object_mut) {
                    e.remove("deckId");
                }
            }
        }
        let severance = input::state_taxes(&settings)?;
        Ok(Project {
            leases: items(book, "leases").to_vec(),
            scenario: text(&chosen, "name").to_string(),
            cases,
            settings,
            severance,
        })
    }
    pub fn as_of(&self) -> &str {
        text(&self.settings, "asOf")
    }
    pub fn settings(&self) -> &Value {
        &self.settings
    }
    pub fn cases(&self) -> &[Value] {
        &self.cases
    }
    pub(crate) fn case(&self, id: &str) -> Option<&Value> {
        self.cases.iter().find(|c| text(c, "id") == id)
    }

    /// One case, as it runs under the settings (its sections from the versions the project picks).
    fn run_one(&self, well: &Value) -> CaseRun {
        let c = prepare::resolve_well(well, &self.settings["qualifiers"]);
        let mut forecast = None;
        // A value no screen would have let in must end as this well's problem, not the whole request's.
        let done = catch_unwind(AssertUnwindSafe(|| {
            let fc = input::forecast_for(&c, &self.settings).map_err(|e| e.to_string())?;
            forecast = Some(fc.clone());
            let i = self.input_for(&c, fc)?;
            engine::run_case(&i).map_err(|e| e.to_string())
        }));
        match done {
            Ok(Ok(econ)) => CaseRun {
                forecast,
                econ: Some(econ),
                error: None,
            },
            Ok(Err(e)) => CaseRun {
                forecast,
                econ: None,
                error: Some(e),
            },
            Err(_) => CaseRun {
                forecast,
                econ: None,
                error: Some("This well's inputs could not be read.".to_string()),
            },
        }
    }

    /// Every case run as the app's evaluate() runs it: zones after the zone above, leases and GEL units together.
    pub fn evaluate(&self) -> Result<Evaluation, Problem> {
        let ready = self.zone_ready();
        let mut runs = ready.runs;
        self.lease_limits(&mut runs);
        for c in &self.cases {
            let t = text(&c["unit"], "type");
            if prepare::runs_as_members(t) || t == "sumPlot" {
                runs.insert(text(c, "id").to_string(), CaseRun::default());
            }
        }
        self.gel_runs(&mut runs);
        let mut left_out = prepare::left_out(&self.cases);
        for (id, r) in &runs {
            if r.econ
                .as_ref()
                .is_some_and(|e| !(e.net_cf > 0.0 && e.life_months > 0))
            {
                left_out.insert(id.clone());
            }
        }
        let all: Vec<&str> = self.cases.iter().map(|c| text(c, "id")).collect();
        let board = self.dashboard_of(&runs, &left_out, &all)?;
        Ok(Evaluation {
            runs,
            left_out,
            dashboard: board,
        })
    }

    /// The dashboard for some of the project's cases. One case on its own shows even when totals leave it out.
    pub fn dashboard_of(
        &self,
        runs: &HashMap<String, CaseRun>,
        left_out: &HashSet<String>,
        ids: &[&str],
    ) -> Result<Dashboard, Problem> {
        let only: HashSet<&str> = ids.iter().copied().collect();
        let inputs: Vec<ClassifyInput<'_>> = self
            .cases
            .iter()
            .filter_map(|c| {
                let id = text(c, "id");
                if !only.contains(id) || (left_out.contains(id) && only.len() != 1) {
                    return None;
                }
                Some(ClassifyInput {
                    case: runs.get(id)?.econ.as_ref()?,
                    meta: meta_of(&c["meta"]),
                })
            })
            .collect();
        dashboard(&inputs, &self.classify_opts()).map_err(|e| Problem(e.to_string()))
    }
    fn classify_opts(&self) -> ClassifyOpts {
        let s = &self.settings;
        ClassifyOpts {
            mode: if text(s, "mode") == "sec" {
                ReportingMode::Sec
            } else {
                ReportingMode::Prms
            },
            as_of: self.as_of().to_string(),
            deck_basis: if s["secPrices"] == true {
                DeckBasis::SecAverage
            } else {
                DeckBasis::Forecast
            },
            costs_escalated: number(s, "costEscPct").unwrap_or(0.0) != 0.0,
            boe_gas: Some(DEFAULT_KNOBS.boe_gas),
        }
    }
}

fn meta_of(v: &Value) -> CaseClassMeta {
    CaseClassMeta {
        booked_month: shapes::s(v, "bookedMonth"),
        development_month: shapes::s(v, "developmentMonth"),
        chance_of_development: number(v, "chanceOfDevelopment"),
        chance_of_discovery: number(v, "chanceOfDiscovery"),
        subclass: shapes::s(v, "subclass"),
    }
}

/// An object, ready to add keys to.
pub(crate) fn object(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}
