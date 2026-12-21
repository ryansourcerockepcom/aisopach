//! What happens to the project before and around the runs: scenarios (scenarios.ts), versions of a well's inputs
//! (qualifiers.ts), behind-pipe zones (zones.ts), leases with one limit (workbench.ts) and group cases (units.ts).

use std::collections::{HashMap, HashSet};

use engine::{Allocation, CaseEcon, GroupSpec, add_months, run_group, shapes};
use serde_json::{Value, json};

use crate::{CaseRun, Problem, Project, input, items, number, object, problem, spread, text};

// ---------- scenarios ----------

fn default_scenario() -> Value {
    json!({ "id": "default", "name": "Default" })
}
fn scenarios_of(book: &Value) -> Vec<Value> {
    let mut out = vec![default_scenario()];
    out.extend(
        items(book, "scenarios")
            .iter()
            .filter(|s| text(s, "id") != "default")
            .cloned(),
    );
    out
}
/// Every scenario's id and name, the Default one first, and which one the project runs on.
pub fn scenario_names(book: &Value) -> Vec<(String, String, bool)> {
    let active = scenario_of(book, None).unwrap_or_else(|_| default_scenario());
    scenarios_of(book)
        .iter()
        .map(|s| {
            (
                text(s, "id").to_string(),
                text(s, "name").to_string(),
                text(s, "id") == text(&active, "id"),
            )
        })
        .collect()
}
/// A scenario by id or name; `None` is the one the project runs on (Default when it names none that exists).
pub fn scenario_of(book: &Value, pick: Option<&str>) -> Result<Value, Problem> {
    let all = scenarios_of(book);
    match pick {
        None => Ok(all
            .iter()
            .find(|s| text(s, "id") == text(book, "scenarioId"))
            .cloned()
            .unwrap_or_else(default_scenario)),
        Some(p) => match all
            .iter()
            .find(|s| text(s, "id") == p || text(s, "name").eq_ignore_ascii_case(p.trim()))
        {
            Some(s) => Ok(s.clone()),
            None => problem(format!(
                "There is no scenario \"{p}\". The project has: {}.",
                all.iter()
                    .map(|s| text(s, "name"))
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        },
    }
}
/// Follow a chain of links (no loops) to the scenario that holds the setting.
fn follow(book: &Value, s: &Value, key: &str) -> Value {
    let all = scenarios_of(book);
    let mut seen: HashSet<String> = HashSet::from([text(s, "id").to_string()]);
    let mut cur = s.clone();
    while !text(&cur, key).is_empty() {
        let Some(next) = all.iter().find(|x| text(x, "id") == text(&cur, key)) else {
            break;
        };
        if !seen.insert(text(next, "id").to_string()) {
            break;
        }
        cur = next.clone();
    }
    cur
}
pub fn scenario_settings(book: &Value, s: &Value, out: &mut Value) {
    let src = follow(book, s, "linkSettings");
    if !text(&src, "asOf").is_empty() {
        out["asOf"] = src["asOf"].clone();
    }
    if let Some(m) = number(&src, "maxLifeMonths").filter(|m| *m > 0.0) {
        out["econLimit"] = spread(&out["econLimit"], &json!({ "maxLifeMonths": m }));
    }
    for k in ["discount", "discountDate"] {
        if !text(&src, k).is_empty() {
            out["conventions"] = spread(&out["conventions"], &json!({ k: src[k] }));
        }
    }
    if let Some(d) = src["deckId"].as_str() {
        out["deckId"] = if d.is_empty() { Value::Null } else { json!(d) };
    }
    if src["qualifiers"].is_object() {
        out["qualifiers"] = src["qualifiers"].clone();
    }
}
/// The case ids in a scenario, or `None` for every case.
pub fn scenario_cases(book: &Value, s: &Value) -> Option<HashSet<String>> {
    let src = follow(book, s, "linkCases");
    if text(&src, "id") == "default" {
        return None;
    }
    src["caseIds"].as_array().map(|a| {
        a.iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect()
    })
}

// ---------- versions of a well's inputs ----------

type SectionKeys = (
    &'static str,
    &'static [&'static str],
    &'static [&'static str],
);
/// Each section: its name, the well's own fields in it, and the well's economics settings in it.
const SECTIONS: [SectionKeys; 4] = [
    (
        "forecast",
        &[
            "oilOverride",
            "gasOverride",
            "typeCurve",
            "typeCurveFactor",
            "typeCurveName",
            "forecast",
            "startMonth",
        ],
        &["multipliers"],
    ),
    (
        "ownership",
        &[
            "interest",
            "wi",
            "nri",
            "nriGas",
            "nriNgl",
            "reversion",
            "leaseEnd",
            "deductions",
            "netAcres",
        ],
        &["npi"],
    ),
    (
        "costs",
        &["loeFixed", "loeVarBoe", "capex"],
        &[
            "streams",
            "overheadPerMonth",
            "aroUsd",
            "salvageUsd",
            "econLimit",
            "tax",
            "loeOilBbl",
            "loeGasMcf",
            "costSteps",
            "capexEscPct",
            "escStart",
        ],
    ),
    (
        "prices",
        &[],
        &[
            "areaId",
            "deckId",
            "market",
            "severance",
            "taxModelId",
            "marketSteps",
            "priceSteps",
        ],
    ),
];

/// The well as it runs: each section from the first version in the project's order that the well has, else the base.
pub fn resolve_well(c: &Value, uses: &Value) -> Value {
    if !c["versions"].is_object() || !uses.is_object() {
        return c.clone();
    }
    let mut out = c.clone();
    for (section, fields, econ) in SECTIONS {
        let version = items(&uses["use"], section)
            .iter()
            .filter_map(Value::as_str)
            .filter(|q| !q.is_empty())
            .map(|q| &c["versions"][q][section])
            .find(|v| v.is_object());
        let Some(v) = version else { continue };
        // The section is replaced whole: a field the version leaves out is blank in it, not the base's.
        let mut o = object(&out);
        for k in fields {
            o.remove(*k);
        }
        for (k, x) in v["fields"].as_object().into_iter().flatten() {
            o.insert(k.clone(), x.clone());
        }
        // Required fields keep a value even if an old version lacks them.
        for k in ["wi", "nri", "loeFixed", "loeVarBoe", "capex"] {
            if !o.contains_key(k)
                && let Some(x) = c.get(k)
            {
                o.insert(k.to_string(), x.clone());
            }
        }
        let mut e = object(&c["econ"]);
        if let Some(now) = out["econ"].as_object() {
            e.clone_from(now);
        }
        for k in econ {
            e.remove(*k);
        }
        for (k, x) in v["econ"].as_object().into_iter().flatten() {
            e.insert(k.clone(), x.clone());
        }
        o.insert("econ".to_string(), Value::Object(e));
        out = Value::Object(o);
    }
    out
}

// ---------- behind-pipe zones ----------

pub(crate) struct Ready {
    /// The cases with every zone's start, recompletion cost and plugging settled, in the project's order.
    pub cases: Vec<Value>,
    pub runs: HashMap<String, CaseRun>,
}

/// When a zone starts and when its recompletion is paid, from the run of the zone above.
fn zone_start(
    z: &Value,
    above: Option<&CaseEcon>,
    as_of: &str,
) -> (Option<String>, Option<String>) {
    let delay = number(z, "delayMonths").unwrap_or(0.0).clamp(0.0, 1200.0) as i32;
    if text(z, "start") == "date" && !text(z, "month").is_empty() {
        let m = text(z, "month");
        return (Some(m.to_string()), Some(add_months(m, -delay)));
    }
    // A zone above that reaches the end of the forecast horizon never makes room.
    let horizon = add_months(as_of, 600);
    match above {
        Some(CaseEcon {
            last_month: Some(last),
            economic_limit_hit: true,
            ..
        }) if *last < horizon => {
            let stop = input::next(last);
            (Some(add_months(&stop, delay)), Some(stop))
        }
        _ => (None, None),
    }
}

impl Project {
    /// Zones start when the zone above stops, so cases run in that order.
    pub(crate) fn zone_ready(&self) -> Ready {
        let has: HashSet<&str> = self.cases.iter().map(|c| text(c, "id")).collect();
        let has_below: HashSet<&str> = self
            .cases
            .iter()
            .map(|c| text(&c["zone"], "parentId"))
            .filter(|p| has.contains(p))
            .collect();
        let mut done: HashMap<String, Value> = HashMap::new();
        let mut runs: HashMap<String, CaseRun> = HashMap::new();
        for c in &self.cases {
            // The chain up to the producing zone (or to a case already settled), then down it again.
            let mut chain: Vec<&Value> = vec![c];
            let mut seen: HashSet<&str> = HashSet::from([text(c, "id")]);
            let mut looped = false;
            while let Some(p) = chain
                .last()
                .filter(|x| x["zone"].is_object())
                .and_then(|x| self.case(text(&x["zone"], "parentId")))
            {
                if done.contains_key(text(p, "id")) {
                    break;
                }
                if !seen.insert(text(p, "id")) {
                    looped = true;
                    break;
                }
                chain.push(p);
            }
            for (k, z) in chain.iter().rev().enumerate() {
                let id = text(z, "id");
                if done.contains_key(id) {
                    continue;
                }
                let mut out = (*z).clone();
                // Plugged once, after the last zone: zones with a zone below carry no plugging or salvage.
                if has_below.contains(id) {
                    out["econ"] = spread(&out["econ"], &json!({ "aroUsd": 0, "salvageUsd": 0 }));
                }
                let above = text(&z["zone"], "parentId");
                // Zones that name each other in a ring: the first one runs as an ordinary case.
                let ring = looped && k == 0;
                if z["zone"].is_object() && has.contains(above) && !ring {
                    let econ = runs.get(above).and_then(|r| r.econ.as_ref());
                    let (start, spend) = zone_start(&z["zone"], econ, self.as_of());
                    // No start within the forecast: the zone waits past the horizon and books nothing.
                    out["startMonth"] =
                        json!(start.unwrap_or_else(|| add_months(self.as_of(), 601)));
                    let usd = shapes::fz(&z["zone"], "recompleteUsd");
                    if let Some(m) = spend.filter(|_| usd > 0.0) {
                        let mut capex = items(&out, "capex").to_vec();
                        capex.push(json!({ "month": m, "usd": usd, "note": "Recompletion" }));
                        out["capex"] = json!(capex);
                    }
                }
                runs.insert(id.to_string(), self.run_one(&out));
                done.insert(id.to_string(), out);
            }
        }
        Ready {
            cases: self
                .cases
                .iter()
                .map(|c| done.get(text(c, "id")).unwrap_or(c).clone())
                .collect(),
            runs,
        }
    }

    /// Members that ran, together under one limit; each keeps its own run when they can't be.
    fn run_together(
        &self,
        members: &[&Value],
        spec: &GroupSpec,
        runs: &mut HashMap<String, CaseRun>,
    ) {
        let mut ids = Vec::new();
        let mut inputs = Vec::new();
        for c in members {
            let id = text(c, "id");
            let Some(CaseRun {
                forecast: Some(fc),
                econ: Some(_),
                ..
            }) = runs.get(id)
            else {
                continue;
            };
            let c = resolve_well(c, &self.settings["qualifiers"]);
            let Ok(i) = self.input_for(&c, fc.clone()) else {
                return;
            };
            ids.push(id.to_string());
            inputs.push(i);
        }
        let Ok(g) = run_group(&inputs, spec) else {
            return;
        };
        for (id, econ) in ids.iter().zip(g.members) {
            if let Some(r) = runs.get_mut(id) {
                r.econ = Some(econ);
            }
        }
    }

    /// Leases with their own limit: their wells (not behind-pipe zones) run together and stop together.
    pub(crate) fn lease_limits(&self, runs: &mut HashMap<String, CaseRun>) {
        let norm = |s: &str| {
            s.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        };
        let lease_of = |c: &Value| {
            let n = norm(text(c, "lease"));
            self.leases
                .iter()
                .find(|l| !n.is_empty() && norm(text(l, "name")) == n)
                .map(|l| text(l, "id"))
        };
        for l in self.leases.iter().filter(|l| l["limit"]["on"] == true) {
            let members: Vec<&Value> = self
                .cases
                .iter()
                .filter(|c| !c["zone"].is_object() && lease_of(c) == Some(text(l, "id")))
                .collect();
            let lim = &l["limit"];
            let spec = GroupSpec {
                id: text(l, "id").to_string(),
                name: text(l, "name").to_string(),
                shared_fixed_per_month: shapes::fz(lim, "sharedFixedPerMonth"),
                allocation: Allocation::Boe,
                consecutive_months: (shapes::fz(lim, "consecutiveMonths") as i64).max(1),
                aro_usd: shapes::fz(lim, "aroUsd"),
                cost_esc_pct: number(&self.settings, "costEscPct"),
                cut_max: false,
            };
            self.run_together(&members, &spec, runs);
        }
    }

    /// Group economic limits: each GEL unit's members run together and stop at one limit.
    pub(crate) fn gel_runs(&self, runs: &mut HashMap<String, CaseRun>) {
        for uc in &self.cases {
            let u = &uc["unit"];
            let shared = text(u, "type") == "allocGel";
            if !shared && text(u, "type") != "gel" {
                continue;
            }
            let members: Vec<&Value> = items(u, "members")
                .iter()
                .filter_map(|id| self.case(id.as_str()?))
                .filter(|c| !c["unit"].is_object())
                .collect();
            let limit = &self.settings["econLimit"];
            let own = |k: &str| if shared { shapes::fz(u, k) } else { 0.0 };
            let spec = GroupSpec {
                id: text(uc, "id").to_string(),
                name: text(uc, "name").to_string(),
                shared_fixed_per_month: own("sharedFixedPerMonth"),
                allocation: match text(u, "allocation") {
                    "equal" => Allocation::Equal,
                    "nri" => Allocation::Nri,
                    _ => Allocation::Boe,
                },
                consecutive_months: (number(u, "consecutiveMonths")
                    .or(number(limit, "consecutiveMonths"))
                    .unwrap_or(3.0) as i64)
                    .max(1),
                aro_usd: own("aroUsd"),
                cost_esc_pct: number(&self.settings, "costEscPct"),
                cut_max: text(limit, "cut") == "max",
            };
            self.run_together(&members, &spec, runs);
        }
    }
}

// ---------- group cases ----------

/// Group cases that are not run as a case of their own (their members run).
pub fn runs_as_members(t: &str) -> bool {
    matches!(t, "gel" | "allocGel" | "incomeTax")
}
/// The cases to leave out of totals: members a group reports instead, and graph-only and member-run groups.
pub fn left_out(cases: &[Value]) -> HashSet<String> {
    let mut out = HashSet::new();
    for c in cases {
        let u = &c["unit"];
        let t = text(u, "type");
        if matches!(t, "projection" | "aggregate" | "nonGel" | "waterflood")
            && u["replaceMembers"] != false
        {
            out.extend(
                items(u, "members")
                    .iter()
                    .filter_map(|m| m.as_str().map(str::to_string)),
            );
        }
        if t == "sumPlot" || runs_as_members(t) {
            out.insert(text(c, "id").to_string());
        }
    }
    out
}
