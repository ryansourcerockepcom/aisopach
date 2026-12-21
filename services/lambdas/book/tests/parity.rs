//! The figures the app gives (fixtures/gen_parity.ts wrote them) from the same saved projects, to the cent.

use std::sync::LazyLock;

use book::{CaseSet, Evaluation, Overrides, Project, book_cases, compare, sensitivities};
use engine::classification::Severity;
use serde_json::{Value, json};

static P: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../fixtures/parity.json")).unwrap());

/// A cent on money, a hundredth of a barrel on volumes; both also allow the last digit of a very large sum.
#[track_caller]
fn near(what: &str, got: f64, want: &Value) {
    let w = want
        .as_f64()
        .unwrap_or_else(|| panic!("{what}: want {want}, got {got}"));
    assert!(
        (got - w).abs() <= 0.01_f64.max(w.abs() * 1e-9),
        "{what}: {got} against the app's {w}"
    );
}

fn project(name: &str) -> Project {
    Project::read(&P[name]["book"], &Overrides::default()).unwrap()
}

fn check_runs(name: &str, ev: &Evaluation, want: &Value) {
    for (id, w) in want["runs"].as_object().unwrap() {
        let r = &ev.runs[id];
        let at = |k: &str| format!("{name}/{id} {k}");
        assert_eq!(r.error.as_deref(), w["error"].as_str(), "{}", at("error"));
        let Some(e) = &r.econ else {
            assert!(w["econ"].is_null(), "{}", at("has no run"));
            continue;
        };
        let w = &w["econ"];
        assert_eq!(json!(e.rows.len()), w["rows"], "{}", at("rows"));
        assert_eq!(json!(e.life_months), w["lifeMonths"], "{}", at("life"));
        assert_eq!(json!(e.first_month), w["firstMonth"], "{}", at("first"));
        assert_eq!(json!(e.last_month), w["lastMonth"], "{}", at("last"));
        assert_eq!(json!(e.limit_reason), w["limitReason"], "{}", at("limit"));
        assert_eq!(
            json!(e.reversion_month),
            w["reversionMonth"],
            "{}",
            at("reversion")
        );
        assert_eq!(json!(e.warnings), w["warnings"], "{}", at("warnings"));
        assert_eq!(
            json!(e.payout_months),
            w["payoutMonths"],
            "{}",
            at("payout")
        );
        for (k, g) in [("gross", &e.gross), ("net", &e.net)] {
            near(&at(k), g.oil, &w[k]["oil"]);
            near(&at(k), g.gas, &w[k]["gas"]);
            near(&at(k), g.ngl, &w[k]["ngl"]);
            near(&at(k), g.boe, &w[k]["boe"]);
        }
        for (k, v) in [
            ("revenue", e.revenue),
            ("taxes", e.taxes),
            ("loe", e.loe),
            ("capex", e.capex),
            ("aro", e.aro),
            ("salvage", e.salvage),
            ("netCf", e.net_cf),
            ("incomeTax", e.income_tax),
        ] {
            near(&at(k), v, &w[k]);
        }
        for (k, m) in [("pv", &e.pv), ("atPv", &e.at_pv)] {
            let o = w[k].as_object().unwrap();
            assert_eq!(m.len(), o.len(), "{}", at(k));
            for (rate, x) in o {
                near(&at(&format!("{k}{rate}")), m[&rate.parse().unwrap()], x);
            }
        }
        match (e.irr, w["irr"].as_f64()) {
            (Some(a), Some(b)) => assert!((a - b).abs() < 1e-6, "{}: {a} {b}", at("irr")),
            (a, b) => assert_eq!(a, b, "{}", at("irr")),
        }
    }
}

fn check_dashboard(name: &str, ev: &Evaluation, want: &Value) {
    let w = &want["dashboard"];
    let kpis = w["kpis"].as_array().unwrap();
    assert_eq!(ev.dashboard.kpis.len(), kpis.len());
    for (k, w) in ev.dashboard.kpis.iter().zip(kpis) {
        assert_eq!(json!(k.key), w["key"]);
        near(&format!("{name} {}", k.key), k.value, &w["value"]);
    }
    let sections = w["sections"].as_array().unwrap();
    assert_eq!(ev.dashboard.report.sections.len(), sections.len());
    for (s, w) in ev.dashboard.report.sections.iter().zip(sections) {
        for (l, w) in s.lines.iter().zip(w["lines"].as_array().unwrap()) {
            let at = |k: &str| format!("{name} {} {k}", l.class);
            assert_eq!(json!(l.class), w["class"]);
            assert_eq!(json!(l.cases), w["cases"], "{}", at("cases"));
            near(&at("oil"), l.net_oil, &w["netOil"]);
            near(&at("gas"), l.net_gas, &w["netGas"]);
            near(&at("boe"), l.net_boe, &w["netBoe"]);
            near(&at("pv10"), l.pv10, &w["pv10"]);
            near(&at("risked"), l.risked_pv10, &w["riskedPv10"]);
        }
    }
    let findings: Vec<(&str, &str)> = ev
        .dashboard
        .report
        .findings
        .iter()
        .map(|f| {
            let s = match f.severity {
                Severity::Info => "info",
                Severity::Warning => "warning",
                Severity::Excluded => "excluded",
            };
            (f.code.as_str(), s)
        })
        .collect();
    let wanted: Vec<(&str, &str)> = w["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["code"].as_str().unwrap(), f["severity"].as_str().unwrap()))
        .collect();
    assert_eq!(findings, wanted, "{name} findings");
    assert_eq!(json!(ev.dashboard.report.excluded), w["excluded"], "{name}");
}

#[test]
fn every_project_gives_the_figures_the_app_shows() {
    for (name, p) in P.as_object().unwrap() {
        let ev = project(name).evaluate().unwrap();
        check_runs(name, &ev, &p["want"]);
        let mut out: Vec<&String> = ev.left_out.iter().collect();
        out.sort();
        assert_eq!(
            json!(out),
            p["want"]["leftOut"],
            "{name} left out of totals"
        );
        check_dashboard(name, &ev, &p["want"]);
    }
}

#[test]
fn scenarios_and_sensitivities_match_the_risk_screens() {
    for (name, p) in P.as_object().unwrap() {
        let pr = project(name);
        let (cases, _) = book_cases(&pr, CaseSet::pick(&pr, "2p").unwrap());
        let got = compare(&cases).unwrap();
        for (g, w) in got.iter().zip(p["want"]["scenarios"].as_array().unwrap()) {
            let at = |k: &str| format!("{name} {} {k}", g.key);
            assert_eq!(json!(g.key), w["key"]);
            assert_eq!(json!(g.cases), w["cases"], "{}", at("cases"));
            assert_eq!(json!(g.economic), w["economic"], "{}", at("economic"));
            near(&at("pv10"), g.pv10, &w["pv10"]);
            near(&at("boe"), g.net_boe, &w["netBoe"]);
            near(&at("netCf"), g.net_cf, &w["netCf"]);
            near(&at("capex"), g.capex, &w["capex"]);
        }
        let t = sensitivities(&cases).unwrap();
        let w = &p["want"]["tornado"];
        near(name, t.base, &w["base"]);
        for (r, w) in t.rows.iter().zip(w["rows"].as_array().unwrap()) {
            assert_eq!(json!(r.key), w["key"], "{name}");
            near(name, r.low, &w["low"]);
            near(name, r.high, &w["high"]);
        }
    }
}

#[test]
fn a_run_can_take_its_own_prices_and_scenario_without_touching_the_project() {
    let b = &P["rich"]["book"];
    let at = |over: Overrides| Project::read(b, &over).unwrap();
    let low = at(Overrides {
        scenario: Some("low case".into()),
        ..Overrides::default()
    });
    assert_eq!(low.scenario, "Low case");
    assert_eq!(low.cases().len(), 3);
    let pv = |wti: f64| {
        let p = at(Overrides {
            wti: Some(wti),
            ..Overrides::default()
        });
        let ev = p.evaluate().unwrap();
        ev.runs["demo-7"].econ.as_ref().unwrap().pv10()
    };
    assert!(pv(90.0) > pv(60.0));
    let refused = |o: Overrides| Project::read(b, &o).err().unwrap().0;
    assert!(
        refused(Overrides {
            scenario: Some("nope".into()),
            ..Overrides::default()
        })
        .contains("Low case")
    );
    assert!(
        refused(Overrides {
            wti: Some(f64::NAN),
            ..Overrides::default()
        })
        .contains("price")
    );
}

#[test]
fn a_damaged_project_is_refused_or_loses_one_well_and_never_stops_the_server() {
    let none = Overrides::default();
    assert!(Project::read(&json!("x"), &none).is_err());
    assert!(Project::read(&json!({ "cases": [] }), &none).is_err());
    let mut b = P["demo"]["book"].clone();
    b["cases"][0]["history"] = json!([{ "month": "é", "oil": 5 }, { "month": 7, "oil": "x" }, 3]);
    b["cases"][1]["capex"] = json!([{ "month": "20", "usd": 1e300 }]);
    b["cases"][2]["econ"] = json!({ "econLimit": { "stopMonth": "zz", "consecutiveMonths": -4 } });
    b["cases"][3]["zone"] = json!({ "parentId": "demo-5", "start": "after", "delayMonths": -9 });
    b["cases"][4]["zone"] = json!({ "parentId": "demo-4", "start": "after", "delayMonths": 1e18 });
    b["cases"][5] = json!({ "id": "bare" });
    b["cases"][6]["typeCurve"] = json!({ "oil": null });
    let ev = Project::read(&b, &none).unwrap().evaluate().unwrap();
    assert!(ev.runs["demo-9"].econ.is_some());
}
