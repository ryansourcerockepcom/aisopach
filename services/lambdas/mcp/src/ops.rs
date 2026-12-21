//! `execute`: the operations a bot can run on a saved project. Each one prepares the project (`book`), lets the engine
//! do the figures, and reports them. Prices and changes given for a run apply to that run only.

use std::fmt::Write as _;

use api::myprojects::Saved;
use book::{
    CaseSet, Evaluation, Overrides, Problem, Project, WhatIf, adjust_from, book_cases, case_sets,
    compare, scenario_names, sensitivities, what_if,
};
use engine::analysis::BookCase;
use engine::classification::Dashboard;
use engine::{ADJUST_KEYS, AdjustKind, CaseEcon};
use serde_json::{Map, Value, json};

use crate::server::Outcome;
use crate::{Action, Books, Bot, notice};

/// Rows on one page of a list, and at most.
const PAGE: usize = 100;
const MOST: usize = 500;
/// Well runs one call may take: about a millisecond each, and API Gateway waits 29 seconds. A tornado runs every well
/// 15 times.
const MOST_RUNS: usize = 7500;

pub struct Operation {
    pub name: &'static str,
    pub title: &'static str,
    pub about: &'static str,
    /// More words people use for it.
    pub words: &'static str,
    pub action: Action,
    args: &'static [Arg],
    run: fn(&Ctx) -> Result<Outcome, Problem>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Arg {
    Scenario,
    Wti,
    Hh,
    Class,
    Wells,
    Well,
    Monthly,
    Limit,
    Offset,
    Changes,
    BankPrices,
}
use Arg::*;
impl Arg {
    fn name(self) -> &'static str {
        match self {
            Scenario => "scenario",
            Wti => "wti",
            Hh => "hh",
            Class => "class",
            Wells => "wells",
            Well => "well",
            Monthly => "monthly",
            Limit => "limit",
            Offset => "offset",
            Changes => "changes",
            BankPrices => "bankPrices",
        }
    }
    fn schema(self) -> Value {
        let price = |what: &str| json!({ "type": "number", "minimum": 0, "maximum": 1000, "description": what });
        match self {
            Scenario => {
                json!({ "type": "string", "description": "One of the project's scenarios, by id or name. Default: the one the project is on." })
            }
            Wti => {
                price("Flat WTI oil price for this run, $/bbl. Default: the project's own prices.")
            }
            Hh => price(
                "Flat Henry Hub gas price for this run, $/MMBtu. Default: the project's own prices.",
            ),
            Class => {
                json!({ "type": "string", "enum": ["1P", "2P", "3P", "1C", "2C", "3C", "1U", "2U", "3U"], "default": "1P", "description": "Cumulative class: 1P is proved, 2P adds probable, 3P adds possible; C is contingent, U prospective." })
            }
            Wells => {
                json!({ "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": MOST, "description": "Only these wells, by id or name. Default: every well the totals count." })
            }
            Well => json!({ "type": "string", "description": "The well, by id or name." }),
            Monthly => {
                json!({ "type": "boolean", "default": false, "description": "Also give every month." })
            }
            Limit => {
                json!({ "type": "integer", "minimum": 1, "maximum": MOST, "default": PAGE, "description": "Most wells to return." })
            }
            Offset => {
                json!({ "type": "integer", "minimum": 0, "default": 0, "description": "Skip this many, for the next page." })
            }
            Changes => {
                json!({ "type": "object", "additionalProperties": false, "minProperties": 1, "description": "What to change for this run. A multiplier of 1 changes nothing.", "properties": changes_schema() })
            }
            BankPrices => {
                json!({ "type": "boolean", "default": false, "description": "Also swap the prices for the lenders' screening deck (a bank downside)." })
            }
        }
    }
}

fn changes_schema() -> Value {
    ADJUST_KEYS
        .iter()
        .map(|m| {
            let unit = match m.kind {
                AdjustKind::Mult => "a multiplier: 0.9 is 10% lower",
                AdjustKind::AddUsd => "dollars added",
                AdjustKind::Months => "months later",
                AdjustKind::Pct => "a fraction a year: 0.03 is 3%",
                AdjustKind::AddFrac => "a fraction added: 0.01 is one point",
            };
            (
                m.key.name().to_string(),
                json!({ "type": "number", "description": format!("{}, {unit}", m.label) }),
            )
        })
        .collect::<Map<_, _>>()
        .into()
}
pub const ALL: [Operation; 9] = [
    Operation {
        name: "project.overview",
        title: "What is in a project",
        about: "The project's effective date, reporting rules, prices, scenarios and how many wells it holds by reserves category. Runs nothing.",
        words: "settings describe summary info about",
        action: Action::ReadProjects,
        args: &[Scenario],
        run: overview,
    },
    Operation {
        name: "reserves.summary",
        title: "Reserves and value by class",
        about: "Net reserves and PV10 by class (1P, 2P, 3P, contingent, prospective) and category, production and cash flow by year, the top wells, and anything the reporting rules flag.",
        words: "dashboard pv10 pdp pud proved probable possible value total sec prms",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Wells],
        run: summary,
    },
    Operation {
        name: "reserves.wells",
        title: "Reserves and value by well",
        about: "One line per well, highest PV10 first: net volumes, EUR, PV10, cash flow, payout, IRR and economic life.",
        words: "oneline one-line table list ranking cases rank",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Wells, Limit, Offset],
        run: by_well,
    },
    Operation {
        name: "cashflow.annual",
        title: "Cash flow by year",
        about: "The wells of a class added up by year: net volumes, revenue, taxes, operating cost, capital, plugging and net cash flow, with present value at each discount rate.",
        words: "consolidated lease operating statement economics revenue opex loe capex npv present value",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Class, Wells],
        run: cash_flow,
    },
    Operation {
        name: "well.economics",
        title: "One well's economics and forecast",
        about: "A well's decline forecast, reserves, cash flow by year (by month on request), present value at each rate, payout, IRR and economic limit.",
        words: "case forecast decline curve eur payout irr monthly production type curve",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Well, Monthly],
        run: well,
    },
    Operation {
        name: "scenarios.compare",
        title: "Standard scenarios side by side",
        about: "A class of reserves as it stands, on bank prices, with prices 30% lower and higher, costs 20% higher, volumes 15% lower, and new wells a year late.",
        words: "downside upside stress bank price deck",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Class],
        run: scenarios,
    },
    Operation {
        name: "sensitivity.tornado",
        title: "What moves the value most",
        about: "Each input moved alone, low and high (prices, volumes, decline, operating cost, capital, timing), ranked by how far PV10 swings.",
        words: "sensitivities sensitivity risk swing",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Class],
        run: tornado,
    },
    Operation {
        name: "whatif.run",
        title: "A what-if of your own",
        about: "A class of reserves with changes you choose to prices, costs, volumes, decline or timing, next to the class as it stands.",
        words: "adjust change sensitivity case price cost delay",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh, Class, Changes, BankPrices],
        run: whatif,
    },
    Operation {
        name: "report.full",
        title: "A written report",
        about: "The whole evaluation as one document, ready to read or send: basis, reserves by class and category, cash flow by year, top wells, flags and the notices.",
        words: "reserves report document markdown export print",
        action: Action::RunReserves,
        args: &[Scenario, Wti, Hh],
        run: report,
    },
];

impl Operation {
    pub fn json(&self) -> Value {
        json!({ "operation": self.name, "title": self.title, "description": self.about, "arguments": self.schema() })
    }
    fn schema(&self) -> Value {
        let props: Map<_, _> = self
            .args
            .iter()
            .map(|a| (a.name().to_string(), a.schema()))
            .collect();
        let need: Vec<_> = self
            .args
            .iter()
            .filter(|a| matches!(a, Well | Changes))
            .filter(|a| !(self.args.contains(&BankPrices) && **a == Changes))
            .map(|a| a.name())
            .collect();
        json!({ "type": "object", "additionalProperties": false, "properties": props, "required": need })
    }
}

pub fn schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "operation": { "type": "string", "enum": ALL.iter().map(|o| o.name).collect::<Vec<_>>(), "description": "What to run. `search` describes each one." },
            "project": { "type": "string", "description": "The project's id or name, from `search`." },
            "arguments": { "type": "object", "description": "The operation's own arguments, as `search` lists them. All optional unless it says so." },
        },
        "required": ["operation", "project"],
    })
}

fn problem<T>(s: impl Into<String>) -> Result<T, Problem> {
    Err(Problem(s.into()))
}

pub fn find(name: &str) -> Result<&'static Operation, Problem> {
    match ALL.iter().find(|o| o.name == name) {
        Some(o) => Ok(o),
        None => problem(format!(
            "There is no operation \"{name}\". Use one of: {}.",
            ALL.iter().map(|o| o.name).collect::<Vec<_>>().join(", ")
        )),
    }
}

/// Refuses an argument the schema doesn't name, so a misspelled one is never silently ignored.
pub fn known(args: &Map<String, Value>, schema: &Value) -> Result<(), Problem> {
    let props = schema["properties"].as_object();
    for k in args.keys() {
        if !props.is_some_and(|p| p.contains_key(k)) {
            let names: Vec<_> = props
                .into_iter()
                .flat_map(Map::keys)
                .map(String::as_str)
                .collect();
            return problem(format!(
                "There is no argument \"{k}\" here. It takes: {}.",
                names.join(", ")
            ));
        }
    }
    Ok(())
}

pub fn pick_project<'a>(all: &'a [Saved], pick: &str) -> Result<&'a Saved, Problem> {
    let pick = pick.trim();
    if let Some(p) = all.iter().find(|p| p.id == pick) {
        return Ok(p);
    }
    let named: Vec<&Saved> = all
        .iter()
        .filter(|p| p.name.to_lowercase() == pick.to_lowercase())
        .collect();
    match named.as_slice() {
        [one] => Ok(one),
        [] => problem(format!(
            "This person has no project \"{pick}\". Call search to list their projects."
        )),
        many => problem(format!(
            "{} projects are called \"{pick}\". Use an id: {}.",
            many.len(),
            many.iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

struct Ctx<'a> {
    saved: &'a Saved,
    book: &'a Value,
    project: Project,
    args: &'a Map<String, Value>,
}

pub async fn run<B: Books + Sync>(
    books: &B,
    bot: &Bot,
    args: &Value,
) -> Result<Result<Outcome, Problem>, String> {
    let empty = Map::new();
    let args = args.as_object().unwrap_or(&empty);
    let ask = || -> Result<_, Problem> {
        known(args, &schema())?;
        let op = find(args.get("operation").and_then(Value::as_str).unwrap_or(""))?;
        let Some(pick) = args.get("project").and_then(Value::as_str) else {
            return problem("Say which project, by id or name. Call search to list them.");
        };
        let own = match args.get("arguments") {
            None | Some(Value::Null) => &empty,
            Some(Value::Object(o)) => o,
            Some(_) => return problem("arguments must be an object."),
        };
        known(own, &op.schema())?;
        Ok((op, pick, own))
    };
    let (op, pick, own) = match ask() {
        Ok(a) => a,
        Err(p) => return Ok(Err(p)),
    };
    let projects = books.projects(&bot.user_id).await?;
    let saved = match pick_project(&projects, pick) {
        Ok(s) => s,
        Err(p) => return Ok(Err(p)),
    };
    let book = books.book(saved).await?;
    let done = || -> Result<Outcome, Problem> {
        let project = Project::read(
            &book,
            &Overrides {
                wti: number(own, Wti)?,
                hh: number(own, Hh)?,
                scenario: words(own, Scenario)?,
            },
        )?;
        let ctx = Ctx {
            saved,
            book: &book,
            project,
            args: own,
        };
        let mut out = (op.run)(&ctx)?;
        out.data["operation"] = json!(op.name);
        out.data["project"] =
            json!({ "id": saved.id, "name": saved.name, "version": saved.version });
        out.data["basis"] = ctx.basis();
        out.data["notice"] = json!(notice::SHORT);
        Ok(out)
    };
    Ok(done())
}

// ---------- arguments ----------

fn number(a: &Map<String, Value>, k: Arg) -> Result<Option<f64>, Problem> {
    match a.get(k.name()) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_f64() {
            Some(n) => Ok(Some(n)),
            None => problem(format!("{} must be a number.", k.name())),
        },
    }
}
fn words(a: &Map<String, Value>, k: Arg) -> Result<Option<String>, Problem> {
    match a.get(k.name()) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => problem(format!("{} must be text.", k.name())),
    }
}
fn flag(a: &Map<String, Value>, k: Arg) -> Result<bool, Problem> {
    match a.get(k.name()) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => problem(format!("{} must be true or false.", k.name())),
    }
}
fn count(a: &Map<String, Value>, k: Arg, default: usize) -> Result<usize, Problem> {
    match a.get(k.name()) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => match v.as_u64().and_then(|n| usize::try_from(n).ok()) {
            Some(n) => Ok(n),
            None => problem(format!(
                "{} must be a whole number, zero or more.",
                k.name()
            )),
        },
    }
}

impl Ctx<'_> {
    /// What the figures stand on, so a reader can tell two runs apart.
    fn basis(&self) -> Value {
        let s = self.project.settings();
        let given = |k: Arg| self.args.get(k.name()).is_some_and(|v| !v.is_null());
        let deck = text(s, "deckId");
        let prices = if s["secPrices"] == true {
            "The SEC twelve-month average".to_string()
        } else if deck.is_empty() {
            "Flat, unless a well has its own".to_string()
        } else {
            format!("Price deck {deck}")
        };
        let mut b = json!({
            "effectiveDate": self.project.as_of(),
            "rules": if text(s, "mode") == "sec" { "SEC" } else { "SPE-PRMS" },
            "scenario": self.project.scenario,
            "prices": prices,
            "units": "Oil, NGL and BOE in barrels; gas in mcf; money in US dollars before income tax unless it says after tax",
            "engine": "AIsopach reserves engine",
        });
        if deck.is_empty() && s["secPrices"] != true {
            b["wti"] = s["wti"].clone();
            b["hh"] = s["hh"].clone();
        }
        if given(Wti) || given(Hh) {
            b["prices"] = json!("Flat, given for this run");
        }
        b
    }
    fn class(&self) -> Result<CaseSet, Problem> {
        let code = words(self.args, Class)?.unwrap_or_else(|| "1P".into());
        CaseSet::pick(&self.project, &code)
    }
    /// The case a bot means, by id or name.
    fn case_id(&self, pick: &str) -> Result<&str, Problem> {
        let cases = self.project.cases();
        if let Some(c) = cases.iter().find(|c| text(c, "id") == pick) {
            return Ok(text(c, "id"));
        }
        let low = pick.trim().to_lowercase();
        let named: Vec<&Value> = cases
            .iter()
            .filter(|c| text(c, "name").to_lowercase() == low)
            .collect();
        match named.as_slice() {
            [one] => Ok(text(one, "id")),
            [] => problem(format!(
                "There is no well \"{pick}\" in {}. Call search with this project to list its wells.",
                self.saved.name
            )),
            many => problem(format!(
                "{} wells are called \"{pick}\". Use an id: {}.",
                many.len(),
                many.iter()
                    .map(|c| text(c, "id"))
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        }
    }
    fn picked(&self) -> Result<Option<Vec<&str>>, Problem> {
        let Some(v) = self.args.get(Wells.name()).filter(|v| !v.is_null()) else {
            return Ok(None);
        };
        let Some(list) = v.as_array().filter(|l| !l.is_empty()) else {
            return problem("wells must be a list of well ids or names.");
        };
        let mut out: Vec<&str> = Vec::new();
        for w in list {
            let Some(w) = w.as_str() else {
                return problem("wells must be a list of well ids or names.");
            };
            let id = self.case_id(w)?;
            if !out.contains(&id) {
                out.push(id);
            }
        }
        Ok(Some(out))
    }
    /// The class ready for the engine's what-ifs, and the wells it had to leave out.
    fn ready(&self, set: CaseSet, times: usize) -> Result<(Vec<BookCase>, Value), Problem> {
        let (cases, skipped) = book_cases(&self.project, set);
        if cases.is_empty() {
            return problem(format!("The project has no {} wells to run.", set.label));
        }
        let most = MOST_RUNS / times;
        if cases.len() > most {
            return problem(format!(
                "This runs every well {times} times and takes up to {most} wells; {} has {}. Use a scenario with fewer wells.",
                set.label,
                cases.len()
            ));
        }
        let skipped = skipped
            .iter()
            .map(|(name, why)| json!({ "well": name, "why": why }))
            .collect();
        Ok((cases, skipped))
    }
}

// ---------- shapes ----------

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
/// Two decimals: cents, and hundredths of a barrel.
fn r2(x: f64) -> Value {
    json!((x * 100.0).round() / 100.0)
}
/// A Unix time as its UTC day.
pub fn day(s: i64) -> String {
    time::OffsetDateTime::from_unix_timestamp(s).map_or(String::new(), |t| t.date().to_string())
}
pub fn well_json(c: &Value) -> Value {
    let mut o = json!({ "id": c["id"], "name": c["name"], "category": c["category"] });
    for k in [
        "api", "field", "operator", "county", "state", "zone", "lease",
    ] {
        if !text(c, k).is_empty() {
            o[k] = c[k].clone();
        }
    }
    if c["unit"].is_object() {
        o["group"] = c["unit"]["type"].clone();
    }
    o
}
fn volumes(g: &engine::Gross) -> Value {
    json!({ "oilBbl": r2(g.oil), "gasMcf": r2(g.gas), "nglBbl": r2(g.ngl), "boe": r2(g.boe) })
}
fn rates(pv: &engine::PvMap) -> Value {
    pv.iter()
        .map(|(k, v)| (k.to_string(), r2(*v)))
        .collect::<Map<_, _>>()
        .into()
}

fn board_json(p: &Project, d: &Dashboard) -> Value {
    let name = |id: &str| {
        p.cases()
            .iter()
            .find(|c| text(c, "id") == id)
            .map(|c| text(c, "name").to_string())
    };
    json!({
        "classes": d.report.sections.iter().flat_map(|s| s.lines.iter().map(|l| json!({
            "class": l.class, "label": l.label, "resourceClass": s.resource_class, "wells": l.cases,
            "netOilBbl": r2(l.net_oil), "netGasMcf": r2(l.net_gas), "netNglBbl": r2(l.net_ngl), "netBoe": r2(l.net_boe),
            "pv10": r2(l.pv10), "netCashFlow": r2(l.undiscounted_cf),
            "riskedBoe": r2(l.risked_boe), "riskedPv10": r2(l.risked_pv10),
        }))).collect::<Vec<_>>(),
        "categories": d.report.by_category.iter().map(|l| json!({
            "category": l.category, "class": l.class, "wells": l.cases, "netBoe": r2(l.net_boe), "pv10": r2(l.pv10),
        })).collect::<Vec<_>>(),
        "years": d.annual.iter().map(|y| json!({
            "year": y.year, "netCashFlow": r2(y.net_cf), "netBoe": r2(y.boe.values().sum()),
            "netBoeByCategory": y.boe.iter().map(|(k, v)| (k.clone(), r2(*v))).collect::<Map<_, _>>(),
        })).collect::<Vec<_>>(),
        "topWells": d.top_cases.iter().map(|t| json!({
            "id": t.id, "name": t.name, "category": t.category, "netBoe": r2(t.net_boe), "pv10": r2(t.pv10),
        })).collect::<Vec<_>>(),
        "flags": d.report.findings.iter().map(|f| json!({
            "code": f.code, "severity": f.severity, "well": f.case_id.as_deref().and_then(name), "message": f.message,
        })).collect::<Vec<_>>(),
    })
}

/// Wells the totals leave out because they could not be run, and why.
fn failed(p: &Project, ev: &Evaluation) -> Value {
    p.cases()
        .iter()
        .filter_map(|c| {
            let why = ev.runs.get(text(c, "id"))?.error.as_ref()?;
            Some(json!({ "id": c["id"], "well": c["name"], "why": why }))
        })
        .collect()
}

fn plain(data: Value) -> Result<Outcome, Problem> {
    Ok(Outcome { text: None, data })
}

// ---------- the operations ----------

fn overview(x: &Ctx) -> Result<Outcome, Problem> {
    let p = &x.project;
    let mut by: Map<String, Value> = Map::new();
    for c in p.cases() {
        let n = by
            .entry(text(c, "category").to_string())
            .or_insert(json!(0));
        *n = json!(n.as_u64().unwrap_or(0) + 1);
    }
    plain(json!({
        "savedAt": day(x.saved.saved_at),
        "wells": p.cases().len(),
        "wellsByCategory": by,
        "scenarios": scenario_names(x.book).into_iter()
            .map(|(id, name, active)| json!({ "id": id, "name": name, "active": active })).collect::<Vec<_>>(),
        "classes": case_sets(p).iter().map(|s| json!({ "class": s.code, "label": s.label })).collect::<Vec<_>>(),
        "costEscalation": p.settings()["costEscPct"],
    }))
}

fn summary(x: &Ctx) -> Result<Outcome, Problem> {
    let p = &x.project;
    let ev = p.evaluate()?;
    let mut data = match x.picked()? {
        None => board_json(p, &ev.dashboard),
        Some(ids) => board_json(p, &p.dashboard_of(&ev.runs, &ev.left_out, &ids)?),
    };
    data["couldNotRun"] = failed(p, &ev);
    plain(data)
}

/// The wells the totals count, or the ones asked for, whether or not the totals count them.
fn counted<'a>(x: &'a Ctx, ev: &'a Evaluation) -> Result<Vec<(&'a Value, &'a CaseEcon)>, Problem> {
    let only = x.picked()?;
    Ok(x.project
        .cases()
        .iter()
        .filter_map(|c| {
            let id = text(c, "id");
            let e = ev.runs.get(id)?.econ.as_ref()?;
            let keep = match &only {
                Some(ids) => ids.contains(&id),
                None => {
                    !ev.left_out.contains(id)
                        && !ev.dashboard.report.excluded.iter().any(|e| e == id)
                }
            };
            keep.then_some((c, e))
        })
        .collect())
}

fn econ_json(c: &Value, e: &CaseEcon) -> Value {
    let mut o = well_json(c);
    o["net"] = volumes(&e.net);
    o["eurOilBbl"] = r2(e.eur_oil);
    o["eurGasMcf"] = r2(e.eur_gas);
    o["pv10"] = r2(e.pv10());
    o["netCashFlow"] = r2(e.net_cf);
    o["capital"] = r2(e.capex);
    o["payoutMonths"] = json!(e.payout_months);
    // The engine's IRR is a fraction a year.
    o["irr"] = json!(e.irr.map(|i| (i * 1e4).round() / 1e4));
    o["lifeMonths"] = json!(e.life_months);
    o["lastMonth"] = json!(e.last_month);
    o
}

fn by_well(x: &Ctx) -> Result<Outcome, Problem> {
    let limit = count(x.args, Limit, PAGE)?.clamp(1, MOST);
    let offset = count(x.args, Offset, 0)?;
    let ev = x.project.evaluate()?;
    let mut list = counted(x, &ev)?;
    list.sort_by(|a, b| b.1.pv10().total_cmp(&a.1.pv10()));
    plain(json!({
        "wellsFound": list.len(),
        "wells": list.iter().skip(offset).take(limit).map(|(c, e)| econ_json(c, e)).collect::<Vec<_>>(),
        "notEconomic": x.project.cases().iter().filter(|c| {
            let id = text(c, "id");
            ev.left_out.contains(id) && ev.runs.get(id).is_some_and(|r| r.econ.is_some())
        }).map(|c| json!({ "id": c["id"], "well": c["name"] })).collect::<Vec<_>>(),
        "couldNotRun": failed(&x.project, &ev),
    }))
}

#[derive(Default)]
struct Year {
    oil: f64,
    gas: f64,
    ngl: f64,
    revenue: f64,
    taxes: f64,
    opex: f64,
    capex: f64,
    plugging: f64,
    salvage: f64,
    net: f64,
}
impl Year {
    fn add(&mut self, r: &engine::EconRow) {
        self.oil += r.net_oil;
        self.gas += r.net_gas;
        self.ngl += r.net_ngl;
        self.revenue += r.gross_rev;
        self.taxes += r.taxes;
        self.opex += r.loe + r.water_cost + r.overhead;
        self.capex += r.capex;
        self.plugging += r.aro;
        self.salvage += r.salvage;
        self.net += r.net_cf;
    }
    fn json(&self) -> Value {
        json!({
            "netOilBbl": r2(self.oil), "netGasMcf": r2(self.gas), "netNglBbl": r2(self.ngl),
            "revenue": r2(self.revenue), "taxes": r2(self.taxes), "operatingCost": r2(self.opex),
            "capital": r2(self.capex), "plugging": r2(self.plugging), "salvage": r2(self.salvage), "netCashFlow": r2(self.net),
        })
    }
}
/// Rows added up by calendar year, and all together.
fn by_year<'a>(econs: impl Iterator<Item = &'a CaseEcon>) -> (Vec<(String, Year)>, Year) {
    let mut years: std::collections::BTreeMap<String, Year> = Default::default();
    let mut total = Year::default();
    for r in econs.flat_map(|e| &e.rows) {
        years.entry(r.month[..4].to_string()).or_default().add(r);
        total.add(r);
    }
    (years.into_iter().collect(), total)
}
fn years_json(years: &[(String, Year)]) -> Value {
    years
        .iter()
        .map(|(y, v)| {
            let mut o = v.json();
            o["year"] = json!(y);
            o
        })
        .collect()
}

fn cash_flow(x: &Ctx) -> Result<Outcome, Problem> {
    let set = x.class()?;
    let ev = x.project.evaluate()?;
    let mut list = counted(x, &ev)?;
    // Wells asked for by name are the list; otherwise the class is.
    let named = x.picked()?.is_some();
    if !named {
        list.retain(|(_, e)| set.categories.contains(&e.category.as_str()));
    }
    if list.is_empty() {
        return problem(format!(
            "The project has no {} wells with value.",
            set.label
        ));
    }
    let (years, total) = by_year(list.iter().map(|(_, e)| *e));
    let mut pv = engine::PvMap::new();
    for (_, e) in &list {
        for (k, v) in &e.pv {
            *pv.entry(*k).or_default() += v;
        }
    }
    plain(json!({
        "class": if named { Value::Null } else { json!(set.code) },
        "wells": list.len(),
        "years": years_json(&years),
        "total": total.json(),
        "presentValueByRatePct": rates(&pv),
        "couldNotRun": failed(&x.project, &ev),
    }))
}

fn well(x: &Ctx) -> Result<Outcome, Problem> {
    let Some(pick) = words(x.args, Well)? else {
        return problem("Say which well, by id or name.");
    };
    let monthly = flag(x.args, Monthly)?;
    let id = x.case_id(&pick)?;
    let ev = x.project.evaluate()?;
    let case = x
        .project
        .cases()
        .iter()
        .find(|c| text(c, "id") == id)
        .unwrap_or(&Value::Null);
    let run = ev.runs.get(id).cloned().unwrap_or_default();
    let Some(e) = &run.econ else {
        return problem(match run.error {
            Some(why) => format!("{} could not be run: {why}", text(case, "name")),
            None => format!(
                "{} has no economics of its own; its group or members report them.",
                text(case, "name")
            ),
        });
    };
    let (years, total) = by_year(std::iter::once(e));
    let mut o = econ_json(case, e);
    o["gross"] = volumes(&e.gross);
    o["firstMonth"] = json!(e.first_month);
    o["limitReason"] = json!(e.limit_reason);
    o["firstYearDecline"] = json!((e.decline_pct * 1e4).round() / 1e4);
    o["nextTwelveMonthsCashFlow"] = r2(e.ntm_cf);
    o["afterTaxCashFlow"] = r2(e.at_net_cf);
    o["inTotals"] = json!(!ev.left_out.contains(id));
    let mut data = json!({
        "well": o,
        "years": years_json(&years),
        "total": total.json(),
        "presentValueByRatePct": rates(&e.pv),
        "afterTaxPresentValueByRatePct": rates(&e.at_pv),
        "warnings": e.warnings,
        "forecastNotes": run.forecast.as_ref().map(|f| f.notes.clone()).unwrap_or_default(),
    });
    if monthly {
        data["months"] = e
            .rows
            .iter()
            .map(|r| {
                json!({
                    "month": r.month, "grossOilBbl": r2(r.oil), "grossGasMcf": r2(r.gas), "grossNglBbl": r2(r.ngl), "grossWaterBbl": r2(r.water),
                    "netOilBbl": r2(r.net_oil), "netGasMcf": r2(r.net_gas), "netNglBbl": r2(r.net_ngl),
                    "oilPrice": r2(r.oil_price), "gasPrice": r2(r.gas_price), "revenue": r2(r.gross_rev), "taxes": r2(r.taxes),
                    "operatingCost": r2(r.loe + r.water_cost + r.overhead), "capital": r2(r.capex), "netCashFlow": r2(r.net_cf),
                })
            })
            .collect();
    }
    plain(data)
}

fn result_json(r: &book::ScenarioResult) -> Value {
    json!({
        "key": r.key, "label": r.label, "pv10": r2(r.pv10), "netBoe": r2(r.net_boe), "netCashFlow": r2(r.net_cf),
        "capital": r2(r.capex), "economicWells": r.economic, "wells": r.cases,
    })
}

fn scenarios(x: &Ctx) -> Result<Outcome, Problem> {
    let set = x.class()?;
    let (cases, skipped) = x.ready(set, 7)?;
    plain(json!({
        "class": set.code,
        "scenarios": compare(&cases)?.iter().map(result_json).collect::<Vec<_>>(),
        "couldNotRun": skipped,
    }))
}

fn tornado(x: &Ctx) -> Result<Outcome, Problem> {
    let set = x.class()?;
    let (cases, skipped) = x.ready(set, 15)?;
    let t = sensitivities(&cases)?;
    plain(json!({
        "class": set.code,
        "basePv10": r2(t.base),
        "inputs": t.rows.iter().map(|r| json!({
            "input": r.label, "low": r.low_label, "high": r.high_label,
            "pv10Low": r2(r.low), "pv10High": r2(r.high), "swing": r2(r.swing),
        })).collect::<Vec<_>>(),
        "couldNotRun": skipped,
    }))
}

fn whatif(x: &Ctx) -> Result<Outcome, Problem> {
    let set = x.class()?;
    let stress = flag(x.args, BankPrices)?;
    let changes = match x.args.get(Changes.name()) {
        None | Some(Value::Null) => json!({}),
        Some(v) if v.is_object() => v.clone(),
        Some(_) => return problem("changes must be an object."),
    };
    if !stress && changes.as_object().is_none_or(Map::is_empty) {
        return problem("Say what to change: give changes, bankPrices, or both.");
    }
    let adjust = adjust_from(&changes)?;
    let (cases, skipped) = x.ready(set, 2)?;
    let run = |key: &str, label: &str, w: WhatIf| {
        what_if(
            &cases,
            &WhatIf {
                key: key.into(),
                label: label.into(),
                ..w
            },
        )
    };
    let base = run("base", "As it stands", WhatIf::default())?;
    let new = run(
        "whatif",
        "With the changes",
        WhatIf {
            adjust,
            stress,
            ..WhatIf::default()
        },
    )?;
    plain(json!({
        "class": set.code,
        "changes": changes,
        "bankPrices": stress,
        "asItStands": result_json(&base),
        "withTheChanges": result_json(&new),
        "difference": { "pv10": r2(new.pv10 - base.pv10), "netBoe": r2(new.net_boe - base.net_boe), "netCashFlow": r2(new.net_cf - base.net_cf) },
        "couldNotRun": skipped,
    }))
}

// ---------- the report ----------

/// 1234567.8 as 1,234,568.
fn whole(x: f64) -> String {
    let digits = format!("{:.0}", x.abs());
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    if x < 0.0 && digits != "0" {
        format!("-{out}")
    } else {
        out
    }
}
fn usd(x: f64) -> String {
    let w = whole(x);
    match w.strip_prefix('-') {
        Some(n) => format!("-${n}"),
        None => format!("${w}"),
    }
}
/// A name inside a table or a heading: one line, and no markup of its own.
fn cell(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            c if c.is_control() => out.push(' '),
            '|' | '\\' | '`' | '*' | '_' | '<' | '>' | '[' | ']' | '#' => {
                out.push('\\');
                out.push(c);
            }
            c => out.push(c),
        }
    }
    out
}
fn table(out: &mut String, head: &[&str], rows: &[Vec<String>]) {
    let _ = writeln!(out, "| {} |", head.join(" | "));
    let _ = writeln!(out, "|---|{}", "---:|".repeat(head.len() - 1));
    for r in rows {
        let _ = writeln!(out, "| {} |", r.join(" | "));
    }
    out.push('\n');
}

fn report(x: &Ctx) -> Result<Outcome, Problem> {
    let p = &x.project;
    let ev = p.evaluate()?;
    let d = &ev.dashboard;
    let b = x.basis();
    let mut t = String::new();
    let _ = writeln!(t, "# {}: reserves and economics\n", cell(&x.saved.name));
    let _ = writeln!(t, "*{}*\n", notice::SHORT);
    let _ = writeln!(t, "## Basis\n");
    let _ = writeln!(t, "- Effective date: {}", text(&b, "effectiveDate"));
    let _ = writeln!(t, "- Reporting rules: {}", text(&b, "rules"));
    let _ = writeln!(t, "- Scenario: {}", cell(text(&b, "scenario")));
    let _ = writeln!(t, "- Prices: {}", cell(text(&b, "prices")));
    if let (Some(w), Some(h)) = (b["wti"].as_f64(), b["hh"].as_f64()) {
        let _ = writeln!(t, "- WTI ${w:.2} a barrel, Henry Hub ${h:.2} an MMBtu");
    }
    let _ = writeln!(
        t,
        "- Project version {}, saved {}\n",
        x.saved.version,
        day(x.saved.saved_at)
    );

    let _ = writeln!(t, "## Reserves and value by class\n");
    let rows: Vec<Vec<String>> = d
        .report
        .sections
        .iter()
        .flat_map(|s| &s.lines)
        .filter(|l| l.cases > 0)
        .map(|l| {
            vec![
                l.label.clone(),
                l.cases.to_string(),
                whole(l.net_oil),
                whole(l.net_gas),
                whole(l.net_ngl),
                whole(l.net_boe),
                usd(l.undiscounted_cf),
                usd(l.pv10),
            ]
        })
        .collect();
    table(
        &mut t,
        &[
            "Class",
            "Wells",
            "Net oil, bbl",
            "Net gas, mcf",
            "Net NGL, bbl",
            "Net BOE",
            "Cash flow",
            "PV10",
        ],
        &rows,
    );

    let _ = writeln!(t, "## By category\n");
    let rows: Vec<Vec<String>> = d
        .report
        .by_category
        .iter()
        .map(|l| {
            vec![
                l.category.clone(),
                l.cases.to_string(),
                whole(l.net_boe),
                usd(l.pv10),
            ]
        })
        .collect();
    table(&mut t, &["Category", "Wells", "Net BOE", "PV10"], &rows);

    // Proved cash flow: the class a buyer or a lender reads first.
    let proved = CaseSet::pick(p, "1P")?;
    let list = counted(x, &ev)?;
    let proved: Vec<&CaseEcon> = list
        .iter()
        .map(|(_, e)| *e)
        .filter(|e| proved.categories.contains(&e.category.as_str()))
        .collect();
    if !proved.is_empty() {
        let (years, total) = by_year(proved.iter().copied());
        let _ = writeln!(t, "## Proved (1P) cash flow by year\n");
        let line = |name: &str, y: &Year| {
            vec![
                name.to_string(),
                whole(y.oil),
                whole(y.gas),
                usd(y.revenue),
                usd(y.taxes),
                usd(y.opex),
                usd(y.capex),
                usd(y.plugging - y.salvage),
                usd(y.net),
            ]
        };
        let mut rows: Vec<Vec<String>> = years.iter().map(|(y, v)| line(y, v)).collect();
        rows.push(line("Total", &total));
        table(
            &mut t,
            &[
                "Year",
                "Net oil, bbl",
                "Net gas, mcf",
                "Revenue",
                "Taxes",
                "Operating cost",
                "Capital",
                "Plugging less salvage",
                "Net cash flow",
            ],
            &rows,
        );
    }

    let _ = writeln!(t, "## Top wells by PV10\n");
    let rows: Vec<Vec<String>> = d
        .top_cases
        .iter()
        .map(|c| {
            vec![
                cell(&c.name),
                c.category.clone(),
                whole(c.net_boe),
                usd(c.pv10),
            ]
        })
        .collect();
    table(&mut t, &["Well", "Category", "Net BOE", "PV10"], &rows);

    let bad = failed(p, &ev);
    let bad = bad.as_array().map_or(&[][..], Vec::as_slice);
    if !d.report.findings.is_empty() || !bad.is_empty() {
        let _ = writeln!(t, "## Flags\n");
        for f in &d.report.findings {
            let _ = writeln!(t, "- {}", cell(&f.message));
        }
        for w in bad {
            let _ = writeln!(
                t,
                "- {} could not be run and is not in these figures: {}",
                cell(text(w, "well")),
                cell(text(w, "why"))
            );
        }
        t.push('\n');
    }
    let _ = writeln!(t, "## {}\n", notice::TITLE);
    for para in notice::PARAS {
        let _ = writeln!(t, "{para}\n");
    }
    Ok(Outcome {
        text: Some(t.clone()),
        data: json!({ "format": "markdown", "report": t, "couldNotRun": bad }),
    })
}
