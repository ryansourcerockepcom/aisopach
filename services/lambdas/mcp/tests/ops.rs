//! `search` and `execute` on the projects the app's own figures were taken from (book/fixtures/parity.json).

mod common;

use common::*;
use serde_json::{Value, json};

#[track_caller]
fn near(got: &Value, want: &Value) {
    let (g, w) = (got.as_f64().unwrap(), want.as_f64().unwrap());
    assert!(
        (g - w).abs() <= 0.011_f64.max(w.abs() * 1e-9),
        "{g} against the app's {w}"
    );
}

#[tokio::test]
async fn search_finds_projects_wells_and_operations() {
    let r = tool("search", json!({})).await["structuredContent"].clone();
    assert_eq!(r["projectsFound"], 6);
    assert_eq!(
        r["operations"].as_array().unwrap().len(),
        mcp::ops::ALL.len()
    );
    let r = tool("search", json!({ "query": "demo" })).await["structuredContent"].clone();
    assert_eq!(r["projects"][0]["name"], "Demo Field");
    assert_eq!(r["projectsFound"], 2);
    for (words, first) in [
        ("tornado", "sensitivity.tornado"),
        ("cash flow by year", "cashflow.annual"),
        ("full report", "report.full"),
        ("decline curve", "well.economics"),
    ] {
        let r = tool("search", json!({ "query": words })).await["structuredContent"].clone();
        assert_eq!(r["operations"][0]["operation"], first, "{words}");
    }
    let r =
        tool("search", json!({ "project": "demo field", "limit": 2 })).await["structuredContent"]
            .clone();
    let all = BOOKS["demo"]["book"]["cases"].as_array().unwrap();
    assert_eq!(r["wellsFound"], all.len());
    assert_eq!(r["wells"].as_array().unwrap().len(), 2);
    assert_eq!(r["project"]["scenarios"][0]["name"], "Default");
    let name = all[1]["name"].as_str().unwrap();
    let r =
        tool("search", json!({ "project": "p-demo", "query": name })).await["structuredContent"]
            .clone();
    assert_eq!(r["wells"][0]["name"], name);
    // A misspelled argument is said, not ignored.
    let r = tool("search", json!({ "projct": "x" })).await;
    assert_eq!(r["isError"], true);
}

#[tokio::test]
async fn the_figures_are_the_apps() {
    for (id, fixture) in [
        ("p-demo", "demo"),
        ("p-rich", "rich"),
        ("p-edge", "edges"),
        ("p-sec", "demo_sec"),
    ] {
        let want = &BOOKS[fixture]["want"];
        let got = figures("reserves.summary", id, json!({})).await;
        let lines: Vec<&Value> = want["dashboard"]["sections"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["lines"].as_array().unwrap())
            .collect();
        assert_eq!(got["classes"].as_array().unwrap().len(), lines.len());
        for (g, w) in got["classes"].as_array().unwrap().iter().zip(lines) {
            near(&g["netBoe"], &w["netBoe"]);
            near(&g["pv10"], &w["pv10"]);
        }
        assert!(
            got["notice"]
                .as_str()
                .unwrap()
                .contains("independently verified")
        );
        assert_eq!(got["project"]["id"], id);

        let sets = figures("scenarios.compare", id, json!({ "class": "2P" })).await;
        for (g, w) in sets["scenarios"]
            .as_array()
            .unwrap()
            .iter()
            .zip(want["scenarios"].as_array().unwrap())
        {
            near(&g["pv10"], &w["pv10"]);
        }
        let t = figures("sensitivity.tornado", id, json!({ "class": "2P" })).await;
        near(&t["basePv10"], &want["tornado"]["base"]);

        // By well, and by year, add up to the class they are part of.
        let wells = figures("reserves.wells", id, json!({ "limit": 500 })).await;
        let cash = figures("cashflow.annual", id, json!({})).await;
        let proved = ["PDP", "PDNP", "PUD"];
        let sum: f64 = wells["wells"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| proved.contains(&w["category"].as_str().unwrap()))
            .map(|w| w["pv10"].as_f64().unwrap())
            .sum();
        let p1 = &got["classes"][0];
        assert_eq!(p1["class"], "1P");
        assert!((sum - p1["pv10"].as_f64().unwrap()).abs() < 1.0, "{id}");
        assert!(
            (cash["presentValueByRatePct"]["10"].as_f64().unwrap() - sum).abs() < 1.0,
            "{id}"
        );
        assert!(
            (cash["total"]["netCashFlow"].as_f64().unwrap() - p1["netCashFlow"].as_f64().unwrap())
                .abs()
                < 1.0,
            "{id}"
        );
        assert_eq!(cash["wells"], p1["wells"]);
        // Revenue less every cost is the cash flow, so nothing is missing from the table.
        for y in cash["years"].as_array().unwrap() {
            let v = |k: &str| y[k].as_f64().unwrap();
            let net = v("revenue") - v("taxes") - v("operatingCost") - v("capital") - v("plugging")
                + v("salvage");
            assert!((net - v("netCashFlow")).abs() < 0.1, "{id} {y}");
        }
    }
}

#[tokio::test]
async fn a_well_by_name_by_month() {
    let c = &BOOKS["demo"]["book"]["cases"][0];
    let want = &BOOKS["demo"]["want"]["runs"][c["id"].as_str().unwrap()]["econ"];
    let r = figures(
        "well.economics",
        "p-demo",
        json!({ "well": c["name"], "monthly": true }),
    )
    .await;
    assert_eq!(r["well"]["id"], c["id"]);
    near(&r["well"]["net"]["boe"], &want["net"]["boe"]);
    assert_eq!(json!(r["months"].as_array().unwrap().len()), want["rows"]);
    let r = figures("well.economics", "p-demo", json!({ "well": c["id"] })).await;
    assert!(r.get("months").is_none());
}

#[tokio::test]
async fn a_change_applies_to_that_run_only() {
    let base = figures("cashflow.annual", "p-demo", json!({})).await;
    let pv = |v: &Value| v["presentValueByRatePct"]["10"].as_f64().unwrap();
    let high = figures("cashflow.annual", "p-demo", json!({ "wti": 100, "hh": 5 })).await;
    assert!(pv(&high) > pv(&base));
    assert_eq!(high["basis"]["prices"], "Flat, given for this run");
    assert_eq!(high["basis"]["wti"], json!(100.0));
    let again = figures("cashflow.annual", "p-demo", json!({})).await;
    assert_eq!(again, base);

    let w = figures(
        "whatif.run",
        "p-demo",
        json!({ "changes": { "oilPriceMult": 0.7, "gasPriceMult": 0.7 } }),
    )
    .await;
    let s = figures("scenarios.compare", "p-demo", json!({})).await;
    assert_eq!(w["withTheChanges"]["pv10"], s["scenarios"][2]["pv10"]);
    assert_eq!(w["asItStands"]["pv10"], s["scenarios"][0]["pv10"]);
    let bank = figures("whatif.run", "p-demo", json!({ "bankPrices": true })).await;
    assert_eq!(bank["withTheChanges"]["pv10"], s["scenarios"][1]["pv10"]);
}

#[tokio::test]
async fn every_change_it_offers_is_one_the_engine_takes() {
    let schema = tool("search", json!({ "query": "whatif" })).await["structuredContent"]["operations"][0]["arguments"].clone();
    let props = schema["properties"]["changes"]["properties"]
        .as_object()
        .unwrap()
        .clone();
    assert_eq!(props.len(), 15);
    for k in props.keys() {
        figures(
            "whatif.run",
            "p-demo",
            json!({ "changes": { k.as_str(): 1 } }),
        )
        .await;
    }
}

#[tokio::test]
async fn the_report_carries_the_basis_and_the_whole_notice() {
    let r = tool(
        "execute",
        json!({ "operation": "report.full", "project": "p-rich" }),
    )
    .await;
    let t = r["content"][0]["text"].as_str().unwrap();
    assert_eq!(r["structuredContent"]["report"], t);
    // A name can't put markup in the page.
    assert!(
        t.starts_with("# Rich \\| Unit \\<b\\>: reserves and economics\n"),
        "{t}"
    );
    for part in [
        "## Basis",
        "## Reserves and value by class",
        "## Proved (1P) cash flow by year",
        "## Top wells by PV10",
    ] {
        assert!(t.contains(part), "{part}");
    }
    for p in mcp::notice::PARAS {
        assert!(t.contains(p));
    }
}

#[tokio::test]
async fn refusals_say_what_to_do() {
    for (op, project, args, says) in [
        (
            "reserves.all",
            "p-demo",
            json!({}),
            "Use one of: project.overview",
        ),
        ("reserves.summary", "nope", json!({}), "Call search"),
        ("reserves.summary", "TWIN", json!({}), "p-twin-1, p-twin-2"),
        (
            "reserves.summary",
            "p-demo",
            json!({ "price": 60 }),
            "It takes: ",
        ),
        (
            "reserves.summary",
            "p-demo",
            json!({ "wti": "60" }),
            "wti must be a number",
        ),
        (
            "reserves.summary",
            "p-demo",
            json!({ "wti": -1 }),
            "between 0 and 1000",
        ),
        (
            "reserves.summary",
            "p-demo",
            json!({ "scenario": "zz" }),
            "Default",
        ),
        (
            "reserves.summary",
            "p-demo",
            json!({ "wells": ["zz"] }),
            "no well \"zz\"",
        ),
        (
            "reserves.summary",
            "p-demo",
            json!({ "wells": [] }),
            "list of well",
        ),
        ("well.economics", "p-demo", json!({}), "Say which well"),
        ("whatif.run", "p-demo", json!({}), "Say what to change"),
        (
            "whatif.run",
            "p-demo",
            json!({ "changes": { "magic": 2 } }),
            "magic",
        ),
        (
            "cashflow.annual",
            "p-demo",
            json!({ "class": "9P" }),
            "Use one of: 1P",
        ),
        (
            "cashflow.annual",
            "p-sec",
            json!({ "class": "2C" }),
            "Use one of: 1P, 2P, 3P",
        ),
    ] {
        let said = refusal(op, project, args).await;
        assert!(said.contains(says), "{op}: {said}");
    }
}
