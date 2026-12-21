//! Analysis on top of the engine, pure functions over a prepared book: `applications/app/src/engine/analysis.ts`
//! is its spec (rulings 57, 61-65, 68). Nothing here changes a case: every function reads the base
//! inputs and computes something from them.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{
    ADJUST_KEYS, Adjust, AdjustKey, AdjustKind, Aggregate, ArpsParams, CapexEntry, CaseEcon,
    CaseEconInput, DEFAULT_KNOBS, EResult, FitOpts, FitPoint, ForecastMode, ForecastParams, Gross,
    GroupSpec, PricePoint, ProdMonth, ProjectAdd, PvMap, Refused, StreamModel, add_months,
    adjust_meta, aggregate, class_of, days_in_month, default_risk, fit_arps, fixed, group_int,
    irr_monthly, js_round, js_string, js_to_fixed, month_index, rate_at, run_case, run_group, ym,
};

// ---------- the prepared book ----------

#[derive(Clone, Debug, Default)]
pub struct BookCase {
    pub id: String,
    pub name: String,
    pub lease: Option<String>,
    pub group_id: Option<String>,
    pub attrs: BTreeMap<String, Option<String>>,
    pub input: CaseEconInput,
}

/// One consistent answer for a set of cases: grouped members run jointly, the rest alone. Monte Carlo
/// calls this too, so its base case equals the report it is compared with (ruling 64).
pub fn evaluate_book(
    cases: &[BookCase],
    groups: &[GroupSpec],
    adjust_for: &dyn Fn(&BookCase) -> Option<Adjust>,
) -> EResult<HashMap<String, CaseEcon>> {
    let mut out = HashMap::with_capacity(cases.len());
    let with_adjust = |c: &BookCase| -> CaseEconInput {
        let mut input = c.input.clone();
        input.adjust = adjust_for(c).or(c.input.adjust);
        input
    };
    let mut by_group: Vec<(&str, Vec<&BookCase>)> = Vec::new();
    for c in cases {
        match c
            .group_id
            .as_deref()
            .filter(|g| groups.iter().any(|x| x.id == *g))
        {
            Some(gid) => match by_group.iter_mut().find(|(g, _)| *g == gid) {
                Some((_, list)) => list.push(c),
                None => by_group.push((gid, vec![c])),
            },
            None => {
                out.insert(c.id.clone(), run_case(&with_adjust(c))?);
            }
        }
    }
    for (gid, members) in by_group {
        let Some(spec) = groups.iter().find(|g| g.id == gid) else {
            continue;
        };
        let inputs: Vec<CaseEconInput> = members.iter().map(|c| with_adjust(c)).collect();
        let ge = run_group(&inputs, spec)?;
        for (econ, c) in ge.members.into_iter().zip(&members) {
            out.insert(c.id.clone(), econ);
        }
    }
    Ok(out)
}
fn econs_of<'a>(cases: &[BookCase], m: &'a HashMap<String, CaseEcon>) -> Vec<&'a CaseEcon> {
    cases.iter().filter_map(|c| m.get(&c.id)).collect()
}

// ---------- metrics (ruling 65): a small parser, arithmetic only, refusing everything else ----------

pub type Scope = HashMap<String, f64>;
#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Num(f64),
    Id(String),
    Op(String),
}
fn lex(src: &str) -> Result<Vec<Tok>, String> {
    let c: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let digit = |x: Option<&char>| x.is_some_and(char::is_ascii_digit);
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() || ch == '.' {
            let mut j = i;
            while j < c.len() && (c[j].is_ascii_digit() || c[j] == '.' || c[j] == '_') {
                j += 1;
            }
            if matches!(c.get(j), Some('e' | 'E')) {
                let mut k = j + 1;
                if matches!(c.get(k), Some('+' | '-')) {
                    k += 1;
                }
                if digit(c.get(k)) {
                    j = k;
                    while digit(c.get(j)) {
                        j += 1;
                    }
                }
            }
            let raw: String = c[i..j].iter().filter(|x| **x != '_').collect();
            match raw.parse::<f64>() {
                Ok(n) if n.is_finite() => out.push(Tok::Num(n)),
                _ => return Err(format!("\"{raw}\" is not a number")),
            }
            i = j;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let mut j = i;
            while j < c.len() && (c[j].is_ascii_alphanumeric() || c[j] == '_' || c[j] == '.') {
                j += 1;
            }
            out.push(Tok::Id(c[i..j].iter().collect()));
            i = j;
            continue;
        }
        if let Some(next) = c.get(i + 1) {
            let two: String = [ch, *next].iter().collect();
            if ["<=", ">=", "==", "!=", "&&", "||"].contains(&two.as_str()) {
                out.push(Tok::Op(two));
                i += 2;
                continue;
            }
        }
        if "+-*/%^(),<>!".contains(ch) {
            out.push(Tok::Op(ch.to_string()));
            i += 1;
            continue;
        }
        return Err(format!("Unexpected character \"{ch}\""));
    }
    Ok(out)
}
pub const METRIC_FUNCTIONS: [(&str, &str); 10] = [
    ("abs", "abs(x)"),
    ("min", "min(a, b, …)"),
    ("max", "max(a, b, …)"),
    ("round", "round(x, decimals)"),
    ("floor", "floor(x)"),
    ("ceil", "ceil(x)"),
    ("sqrt", "sqrt(x)"),
    ("pow", "pow(x, y)"),
    ("if", "if(test, then, else)"),
    ("safediv", "safediv(a, b, fallback)"),
];
fn arity(name: &str) -> Option<(usize, usize)> {
    Some(match name {
        "abs" | "floor" | "ceil" | "sqrt" => (1, 1),
        "min" | "max" => (2, 8),
        "round" => (1, 2),
        "pow" => (2, 2),
        "if" => (3, 3),
        "safediv" => (2, 3),
        _ => return None,
    })
}
fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}
fn call(name: &str, a: &[f64]) -> f64 {
    let arg = |i: usize| a.get(i).copied().unwrap_or(0.0);
    match name {
        "abs" => arg(0).abs(),
        "min" => a.iter().copied().fold(f64::INFINITY, |m, x| {
            if x.is_nan() || m.is_nan() {
                f64::NAN
            } else {
                m.min(x)
            }
        }),
        "max" => a.iter().copied().fold(f64::NEG_INFINITY, |m, x| {
            if x.is_nan() || m.is_nan() {
                f64::NAN
            } else {
                m.max(x)
            }
        }),
        "round" => {
            let p = 10f64.powf(arg(1));
            js_round(arg(0) * p) / p
        }
        "floor" => arg(0).floor(),
        "ceil" => arg(0).ceil(),
        "sqrt" => arg(0).max(0.0).sqrt(),
        "pow" => arg(0).powf(arg(1)),
        "if" => {
            if truthy(arg(0)) {
                arg(1)
            } else {
                arg(2)
            }
        }
        _ => {
            if arg(1) == 0.0 {
                arg(2)
            } else {
                arg(0) / arg(1)
            }
        }
    }
}
const MAX_DEPTH: usize = 64;
struct Parser<'a> {
    t: &'a [Tok],
    i: usize,
    scope: &'a Scope,
    used: Vec<String>,
    depth: usize,
}
impl Parser<'_> {
    fn eat(&mut self, v: &str) -> bool {
        if let Some(Tok::Op(x)) = self.t.get(self.i)
            && x == v
        {
            self.i += 1;
            return true;
        }
        false
    }
    fn expect(&mut self, v: &str) -> Result<(), String> {
        if self.eat(v) {
            Ok(())
        } else {
            Err(format!("Expected \"{v}\""))
        }
    }
    fn parse(&mut self) -> Result<f64, String> {
        let v = self.or()?;
        if self.i < self.t.len() {
            return Err("Unexpected trailing input".to_string());
        }
        Ok(v)
    }
    fn or(&mut self) -> Result<f64, String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("Expression is nested too deeply".to_string());
        }
        let mut l = self.and()?;
        while self.eat("||") {
            let r = self.and()?;
            l = if truthy(l) || truthy(r) { 1.0 } else { 0.0 };
        }
        self.depth -= 1;
        Ok(l)
    }
    fn and(&mut self) -> Result<f64, String> {
        let mut l = self.cmp()?;
        while self.eat("&&") {
            let r = self.cmp()?;
            l = if truthy(l) && truthy(r) { 1.0 } else { 0.0 };
        }
        Ok(l)
    }
    fn cmp(&mut self) -> Result<f64, String> {
        let mut l = self.add()?;
        loop {
            let op = match self.t.get(self.i) {
                Some(Tok::Op(x)) if ["<", ">", "<=", ">=", "==", "!="].contains(&x.as_str()) => {
                    x.clone()
                }
                _ => return Ok(l),
            };
            self.i += 1;
            let r = self.add()?;
            let hit = match op.as_str() {
                "<" => l < r,
                ">" => l > r,
                "<=" => l <= r,
                ">=" => l >= r,
                "==" => l == r,
                _ => l != r,
            };
            l = if hit { 1.0 } else { 0.0 };
        }
    }
    fn add(&mut self) -> Result<f64, String> {
        let mut l = self.mul()?;
        loop {
            if self.eat("+") {
                l += self.mul()?;
            } else if self.eat("-") {
                l -= self.mul()?;
            } else {
                return Ok(l);
            }
        }
    }
    fn mul(&mut self) -> Result<f64, String> {
        let mut l = self.unary()?;
        loop {
            if self.eat("*") {
                l *= self.unary()?;
            } else if self.eat("/") {
                let r = self.unary()?;
                l = if r == 0.0 { 0.0 } else { l / r };
            } else if self.eat("%") {
                let r = self.unary()?;
                l = if r == 0.0 { 0.0 } else { l % r };
            } else {
                return Ok(l);
            }
        }
    }
    fn unary(&mut self) -> Result<f64, String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("Expression is nested too deeply".to_string());
        }
        let out = if self.eat("-") {
            -self.unary()?
        } else if self.eat("+") {
            self.unary()?
        } else if self.eat("!") {
            if truthy(self.unary()?) { 0.0 } else { 1.0 }
        } else {
            self.power()?
        };
        self.depth -= 1;
        Ok(out)
    }
    fn power(&mut self) -> Result<f64, String> {
        let b = self.atom()?;
        if self.eat("^") {
            return Ok(b.powf(self.unary()?));
        }
        Ok(b)
    }
    fn atom(&mut self) -> Result<f64, String> {
        let Some(x) = self.t.get(self.i).cloned() else {
            return Err("Unexpected end of expression".to_string());
        };
        match x {
            Tok::Num(v) => {
                self.i += 1;
                Ok(v)
            }
            Tok::Op(o) if o == "(" => {
                self.i += 1;
                let v = self.or()?;
                self.expect(")")?;
                Ok(v)
            }
            Tok::Id(name) => {
                self.i += 1;
                if self.eat("(") {
                    let mut args = Vec::new();
                    if !self.eat(")") {
                        loop {
                            args.push(self.or()?);
                            if !self.eat(",") {
                                break;
                            }
                        }
                        self.expect(")")?;
                    }
                    let lower = name.to_lowercase();
                    let Some((lo, hi)) = arity(&lower) else {
                        return Err(format!("Unknown function \"{name}\""));
                    };
                    if args.len() < lo || args.len() > hi {
                        let span = if lo == hi {
                            lo.to_string()
                        } else {
                            format!("{lo}–{hi}")
                        };
                        return Err(format!("{name}() takes {span} argument(s)"));
                    }
                    return Ok(call(&lower, &args));
                }
                if let Some(v) = self.scope.get(&name) {
                    if !self.used.contains(&name) {
                        self.used.push(name);
                    }
                    return Ok(if v.is_finite() { *v } else { 0.0 });
                }
                Err(format!("Unknown field \"{name}\""))
            }
            Tok::Op(o) => Err(format!("Unexpected \"{o}\"")),
        }
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MetricResult {
    pub value: Option<f64>,
    pub error: Option<String>,
    pub used: Vec<String>,
}
pub fn evaluate_metric(expression: &str, scope: &Scope) -> MetricResult {
    let toks = match lex(expression) {
        Ok(t) => t,
        Err(e) => {
            return MetricResult {
                value: None,
                error: Some(e),
                used: Vec::new(),
            };
        }
    };
    if toks.is_empty() {
        return MetricResult {
            value: None,
            error: Some("Expression is empty".to_string()),
            used: Vec::new(),
        };
    }
    let mut p = Parser {
        t: &toks,
        i: 0,
        scope,
        used: Vec::new(),
        depth: 0,
    };
    match p.parse() {
        Ok(v) if v.is_finite() => MetricResult {
            value: Some(v),
            error: None,
            used: p.used,
        },
        Ok(_) => MetricResult {
            value: None,
            error: Some("Result is not a finite number".to_string()),
            used: p.used,
        },
        Err(e) => MetricResult {
            value: None,
            error: Some(e),
            used: p.used,
        },
    }
}
pub struct MetricCheck {
    pub ok: bool,
    pub error: Option<String>,
    pub used: Vec<String>,
}
pub fn validate_metric(expression: &str, fields: &[&str]) -> MetricCheck {
    let probe: Scope = fields.iter().map(|f| ((*f).to_string(), 1.0)).collect();
    let r = evaluate_metric(expression, &probe);
    MetricCheck {
        ok: r.error.is_none(),
        error: r.error,
        used: r.used,
    }
}
pub const METRIC_FIELDS: [&str; 31] = [
    "netOil",
    "netGas",
    "netNgl",
    "netBoe",
    "grossOil",
    "grossGas",
    "revenue",
    "taxes",
    "loe",
    "capex",
    "aro",
    "netCf",
    "ntmCf",
    "declinePct",
    "pv0",
    "pv5",
    "pv8",
    "pv10",
    "pv12",
    "pv15",
    "pv20",
    "pv25",
    "irr",
    "payoutMonths",
    "discPayoutMonths",
    "lifeMonths",
    "wi",
    "nri",
    "cumOil",
    "cumGas",
    "cases",
];
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricDef {
    pub id: String,
    pub name: String,
    pub expression: String,
    pub unit: String,
    pub decimals: i64,
    pub scope: String,
    pub description: String,
    pub builtin: bool,
    pub enabled: bool,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MetricValue {
    pub id: String,
    pub name: String,
    pub unit: String,
    pub decimals: i64,
    pub value: Option<f64>,
    pub error: Option<String>,
}
struct ScopeInput<'a> {
    net: Gross,
    gross: Gross,
    revenue: f64,
    taxes: f64,
    loe: f64,
    capex: f64,
    aro: f64,
    net_cf: f64,
    ntm_cf: f64,
    decline_pct: f64,
    irr: Option<f64>,
    payout_months: Option<usize>,
    disc_payout_months: Option<usize>,
    life_months: usize,
    pv: &'a PvMap,
}
fn scope_of(e: ScopeInput<'_>, extra: &[(&str, f64)]) -> Scope {
    let mut sc: Scope = [
        ("netOil", e.net.oil),
        ("netGas", e.net.gas),
        ("netNgl", e.net.ngl),
        ("netBoe", e.net.boe),
        ("grossOil", e.gross.oil),
        ("grossGas", e.gross.gas),
        ("revenue", e.revenue),
        ("taxes", e.taxes),
        ("loe", e.loe),
        ("capex", e.capex),
        ("aro", e.aro),
        ("netCf", e.net_cf),
        ("ntmCf", e.ntm_cf),
        ("declinePct", e.decline_pct),
        ("irr", e.irr.unwrap_or(0.0)),
        ("payoutMonths", e.payout_months.unwrap_or(0) as f64),
        ("discPayoutMonths", e.disc_payout_months.unwrap_or(0) as f64),
        ("lifeMonths", e.life_months as f64),
        ("wi", 0.0),
        ("nri", 0.0),
        ("cumOil", 0.0),
        ("cumGas", 0.0),
        ("cases", 1.0),
    ]
    .iter()
    .map(|(k, v)| ((*k).to_string(), *v))
    .collect();
    for (k, v) in extra {
        sc.insert((*k).to_string(), *v);
    }
    for (k, v) in e.pv {
        sc.insert(format!("pv{k}"), *v);
    }
    for f in METRIC_FIELDS {
        sc.entry(f.to_string()).or_insert(0.0);
    }
    sc
}
fn metric_scope(e: &CaseEcon, extra: &[(&str, f64)]) -> Scope {
    scope_of(
        ScopeInput {
            net: e.net,
            gross: e.gross,
            revenue: e.revenue,
            taxes: e.taxes,
            loe: e.loe,
            capex: e.capex,
            aro: e.aro,
            net_cf: e.net_cf,
            ntm_cf: e.ntm_cf,
            decline_pct: e.decline_pct,
            irr: e.irr,
            payout_months: e.payout_months,
            disc_payout_months: e.disc_payout_months,
            life_months: e.life_months,
            pv: &e.pv,
        },
        extra,
    )
}
fn apply_metrics(metrics: &[MetricDef], scope: &Scope, which: &str) -> Vec<MetricValue> {
    metrics
        .iter()
        .filter(|m| m.enabled && (m.scope == "both" || m.scope == which))
        .map(|m| {
            let r = evaluate_metric(&m.expression, scope);
            MetricValue {
                id: m.id.clone(),
                name: m.name.clone(),
                unit: m.unit.clone(),
                decimals: m.decimals,
                value: r.value,
                error: r.error,
            }
        })
        .collect()
}

// ---------- reports (ruling 65) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GroupBy {
    #[default]
    Category,
    Class,
    Lease,
    Operator,
    Basin,
    State,
    County,
    Group,
    InterestType,
}
impl GroupBy {
    pub fn word(self) -> &'static str {
        match self {
            GroupBy::Category => "category",
            GroupBy::Class => "class",
            GroupBy::Lease => "lease",
            GroupBy::Operator => "operator",
            GroupBy::Basin => "basin",
            GroupBy::State => "state",
            GroupBy::County => "county",
            GroupBy::Group => "group",
            GroupBy::InterestType => "interest_type",
        }
    }
}
#[derive(Clone, Debug, Default)]
pub struct ReportCase {
    pub id: String,
    pub name: String,
    pub lease: Option<String>,
    pub category: String,
    pub cls: String,
    pub wi: f64,
    pub nri: f64,
    pub econ: CaseEcon,
    pub metrics: Vec<MetricValue>,
    pub risk_weight: f64,
    pub risked_pv10: f64,
    pub cum_oil: f64,
    pub cum_gas: f64,
    pub group: Option<String>,
}
/// Ruling 65: labelled analysis; the ASC 932 measure is the engineer's and the auditor's.
#[derive(Clone, Copy, Debug, Default)]
pub struct StandardizedMeasure {
    pub future_cash_inflows: f64,
    pub production_costs: f64,
    pub development_costs: f64,
    pub income_taxes: f64,
    pub future_net_cf: f64,
    pub discount: f64,
    pub standardized_measure: f64,
}
#[derive(Clone, Debug, Default)]
pub struct ReportResult {
    pub name: String,
    pub as_of: String,
    pub group_by: GroupBy,
    pub cases: Vec<ReportCase>,
    pub aggregate: Aggregate,
    pub metrics: Vec<MetricValue>,
    pub total_irr: Option<f64>,
    pub total_at_irr: Option<f64>,
    pub risked_pv10: f64,
    pub standardized_measure_analysis: StandardizedMeasure,
    pub warnings: Vec<String>,
    /// Ruling 63.
    pub decline_partial_cases: usize,
}
#[derive(Clone, Default)]
pub struct ReportOpts<'a> {
    pub name: Option<String>,
    pub as_of: String,
    pub cases: &'a [BookCase],
    pub groups: &'a [GroupSpec],
    pub adjust: Option<Adjust>,
    pub group_by: Option<GroupBy>,
    pub metrics: &'a [MetricDef],
    pub risk_weights: Option<&'a BTreeMap<String, f64>>,
}
pub fn run_report(o: ReportOpts<'_>) -> EResult<ReportResult> {
    let groups = o.groups;
    let adjust = o.adjust;
    let econ = evaluate_book(o.cases, groups, &move |_| adjust)?;
    let results = econs_of(o.cases, &econ);
    let by_id: HashMap<&str, &BookCase> = o.cases.iter().map(|c| (c.id.as_str(), c)).collect();
    let group_name = |id: Option<&str>| -> Option<String> {
        let id = id?;
        groups.iter().find(|g| g.id == id).map(|g| g.name.clone())
    };
    let details: Vec<ReportCase> = o
        .cases
        .iter()
        .zip(&results)
        .map(|(c, e)| {
            let rw = match o.risk_weights {
                Some(w) => w.get(&c.input.category).copied().unwrap_or(1.0),
                None => default_risk(&c.input.category),
            };
            let cum_oil = c.input.cum_oil;
            let cum_gas = c.input.cum_gas;
            ReportCase {
                id: c.id.clone(),
                name: c.name.clone(),
                lease: c.lease.clone(),
                category: c.input.category.clone(),
                cls: class_of(&c.input.category).to_string(),
                wi: c.input.wi,
                nri: c.input.nri,
                econ: (*e).clone(),
                metrics: apply_metrics(
                    o.metrics,
                    &metric_scope(
                        e,
                        &[
                            ("wi", c.input.wi),
                            ("nri", c.input.nri),
                            ("cumOil", cum_oil),
                            ("cumGas", cum_gas),
                        ],
                    ),
                    "case",
                ),
                risk_weight: rw,
                risked_pv10: e.pv10() * rw,
                cum_oil,
                cum_gas,
                group: group_name(c.group_id.as_deref()),
            }
        })
        .collect();
    let by = o.group_by.unwrap_or_default();
    let group_key = |r: &CaseEcon| -> String {
        let c = by_id.get(r.id.as_str());
        let v: Option<String> = match by {
            GroupBy::Class => Some(class_of(&r.category).to_string()),
            GroupBy::Lease => c.and_then(|c| c.lease.clone()),
            GroupBy::Group => group_name(c.and_then(|c| c.group_id.as_deref())),
            other => c.and_then(|c| c.attrs.get(other.word()).cloned().flatten()),
        };
        v.unwrap_or_else(|| "(none)".to_string())
    };
    let keyed: Option<&dyn Fn(&CaseEcon) -> String> = if by == GroupBy::Category {
        None
    } else {
        Some(&group_key)
    };
    let agg = aggregate(&results, keyed);
    let t = &agg.totals;
    let monthly_cf: Vec<f64> = agg.monthly.iter().map(|m| m.net_cf).collect();
    let monthly_at: Vec<f64> = agg.monthly.iter().map(|m| m.at_cf).collect();
    let total_irr = irr_monthly(&monthly_cf);
    let total_scope = scope_of(
        ScopeInput {
            net: Gross {
                oil: t.net_oil,
                gas: t.net_gas,
                ngl: t.net_ngl,
                water: 0.0,
                boe: t.net_boe,
            },
            gross: Gross {
                oil: t.gross_oil,
                gas: t.gross_gas,
                ..Gross::default()
            },
            revenue: t.revenue,
            taxes: t.taxes,
            loe: t.loe,
            capex: t.capex,
            aro: t.aro,
            net_cf: t.net_cf,
            ntm_cf: t.ntm_cf,
            decline_pct: 0.0,
            irr: total_irr,
            payout_months: None,
            disc_payout_months: None,
            life_months: agg.monthly.len(),
            pv: &t.pv,
        },
        &[("cases", details.len() as f64)],
    );
    let at_pv10 = t.at_pv.get(&10).copied().unwrap_or(0.0);
    let standardized = StandardizedMeasure {
        future_cash_inflows: t.revenue,
        production_costs: t.taxes + t.loe,
        development_costs: t.capex + t.aro,
        income_taxes: t.income_tax,
        future_net_cf: t.at_net_cf,
        discount: t.at_net_cf - at_pv10,
        standardized_measure: at_pv10,
    };
    let mut warnings: Vec<String> = Vec::new();
    for r in &results {
        for w in &r.warnings {
            let line = format!("{}: {w}", r.name);
            if !warnings.contains(&line) {
                warnings.push(line);
            }
        }
    }
    let metrics = apply_metrics(o.metrics, &total_scope, "total");
    let decline_partial_cases = results.iter().filter(|r| r.decline_partial).count();
    let risked_pv10 = details.iter().map(|d| d.risked_pv10).sum();
    Ok(ReportResult {
        name: o
            .name
            .unwrap_or_else(|| format!("Reserves as of {}", o.as_of)),
        as_of: o.as_of,
        group_by: by,
        total_irr,
        total_at_irr: irr_monthly(&monthly_at),
        risked_pv10,
        standardized_measure_analysis: standardized,
        cases: details,
        aggregate: agg,
        metrics,
        warnings,
        decline_partial_cases,
    })
}

// ---------- scenarios and sensitivities (ruling 63) ----------

#[derive(Clone, Debug, Default)]
pub struct SensitivityVar {
    pub key: String,
    pub label: String,
    pub low: Adjust,
    pub high: Adjust,
    pub low_label: String,
    pub high_label: String,
    pub enabled: bool,
}
#[derive(Clone, Debug, Default)]
pub struct TornadoRow {
    pub key: String,
    pub label: String,
    pub base: f64,
    pub low: f64,
    pub high: f64,
    pub low_label: String,
    pub high_label: String,
    pub swing: f64,
}
pub fn describe_adjust(adj: &Adjust) -> String {
    let mut parts: Vec<String> = Vec::new();
    for k in &ADJUST_KEYS {
        let Some(v) = adj.get(k.key) else { continue };
        if v == k.neutral {
            continue;
        }
        let sign = if v > 0.0 { "+" } else { "" };
        parts.push(match k.kind {
            AdjustKind::Mult => format!("×{}", js_to_fixed(v, 2)),
            AdjustKind::Months => format!("{sign}{} mo", js_string(v)),
            AdjustKind::AddUsd => format!(
                "{}${}",
                if v > 0.0 { "+" } else { "−" },
                js_to_fixed(v.abs(), 2)
            ),
            AdjustKind::Pct => format!("{}%/yr", js_to_fixed(v * 100.0, 1)),
            AdjustKind::AddFrac => format!("{sign}{} pts", js_to_fixed(v * 100.0, 1)),
        });
    }
    if parts.is_empty() {
        "no change".to_string()
    } else {
        parts.join(" ")
    }
}
fn pv10_total(econs: &[&CaseEcon]) -> f64 {
    econs.iter().map(|e| e.pv10()).sum()
}
pub struct TornadoResult {
    pub base: f64,
    pub rows: Vec<TornadoRow>,
    pub decline_partial_cases: usize,
}
/// Each variable moved alone, ranked by swing. Never touches a case.
pub fn tornado(
    cases: &[BookCase],
    groups: &[GroupSpec],
    base_adjust: Option<Adjust>,
    vars: &[SensitivityVar],
) -> EResult<TornadoResult> {
    let run = |a: Option<Adjust>| evaluate_book(cases, groups, &move |_| a);
    let base_run = run(base_adjust)?;
    let b = pv10_total(&econs_of(cases, &base_run));
    let mut partial = 0usize;
    let mut rows: Vec<TornadoRow> = Vec::new();
    let base_or = base_adjust.unwrap_or_default();
    for v in vars.iter().filter(|v| v.enabled) {
        let lo_run = run(Some(base_or.over(&v.low)))?;
        let hi_run = run(Some(base_or.over(&v.high)))?;
        let lo_e = econs_of(cases, &lo_run);
        let hi_e = econs_of(cases, &hi_run);
        partial = partial
            .max(lo_e.iter().filter(|e| e.decline_partial).count())
            .max(hi_e.iter().filter(|e| e.decline_partial).count());
        let low = pv10_total(&lo_e);
        let high = pv10_total(&hi_e);
        rows.push(TornadoRow {
            key: v.key.clone(),
            label: v.label.clone(),
            base: b,
            low,
            high,
            low_label: v.low_label.clone(),
            high_label: v.high_label.clone(),
            swing: (high - low).abs(),
        });
    }
    rows.sort_by(|x, y| y.swing.total_cmp(&x.swing));
    Ok(TornadoResult {
        base: b,
        rows,
        decline_partial_cases: partial,
    })
}

// ---------- decks (ruling 61) ----------

#[derive(Clone, Debug)]
pub struct SecDeck {
    pub curve: Vec<PricePoint>,
    pub wti: f64,
    pub hh: f64,
    pub months: Vec<String>,
    pub note: String,
}
/// The twelve settled months before the as-of, flat for the horizon; refuses with fewer.
pub fn sec_deck(hist: &[PricePoint], as_of: &str) -> EResult<SecDeck> {
    let as_of_m = ym(as_of);
    let mut sorted: Vec<&PricePoint> = hist.iter().collect();
    sorted.sort_by(|a, b| a.month.cmp(&b.month));
    let settled: Vec<&PricePoint> = sorted
        .into_iter()
        .filter(|h| h.month.as_str() < as_of_m)
        .collect();
    let window = &settled[settled.len().saturating_sub(12)..];
    if window.len() < 12 {
        return Err(Refused::new(
            "sec_needs_twelve_months",
            format!(
                "SEC pricing needs twelve settled months before {as_of_m}; only {} are stored.",
                window.len()
            ),
        ));
    }
    let wti = window.iter().map(|h| h.wti).sum::<f64>() / 12.0;
    let hh = window.iter().map(|h| h.hh).sum::<f64>() / 12.0;
    let curve = (0..600)
        .map(|i| PricePoint {
            month: add_months(as_of_m, i),
            wti: fixed(wti, 2),
            hh: fixed(hh, 3),
        })
        .collect();
    Ok(SecDeck {
        curve,
        wti,
        hh,
        months: window.iter().map(|h| h.month.clone()).collect(),
        note: format!(
            "Twelve-month average of settled monthly benchmarks {} to {}, held flat.",
            window[0].month, window[11].month
        ),
    })
}

// ---------- the reserve roll (ruling 65) ----------

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLine {
    pub id: String,
    pub name: String,
    pub category: String,
    pub net_oil: f64,
    pub net_gas: f64,
    pub nri: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SavedReportLines {
    pub id: String,
    pub name: String,
    pub as_of: String,
    pub lines: Vec<SavedLine>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RollKey {
    #[default]
    Beginning,
    Revisions,
    ImprovedRecovery,
    Purchases,
    Extensions,
    Production,
    Sales,
    Ending,
}
const ROLL_LABELS: [(RollKey, &str); 8] = [
    (RollKey::Beginning, "Beginning of period"),
    (RollKey::Revisions, "Revisions of previous estimates"),
    (RollKey::ImprovedRecovery, "Improved recovery"),
    (RollKey::Purchases, "Purchases of minerals in place"),
    (RollKey::Extensions, "Extensions and discoveries"),
    (RollKey::Production, "Production"),
    (RollKey::Sales, "Sales of minerals in place"),
    (RollKey::Ending, "End of period"),
];
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct RollLine {
    pub key: RollKey,
    pub label: String,
    pub oil: f64,
    pub gas: f64,
    pub boe: f64,
    pub cases: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RollDetail {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: &'static str,
    pub bucket: RollKey,
    pub begin_oil: f64,
    pub begin_gas: f64,
    pub prod_oil: f64,
    pub prod_gas: f64,
    pub end_oil: f64,
    pub end_gas: f64,
    pub rev_oil: f64,
    pub rev_gas: f64,
    pub note: String,
}
#[derive(Clone, Debug, Default)]
pub struct Roll {
    pub from: (String, String, String),
    pub to: (String, String, String),
    pub lines: Vec<RollLine>,
    pub by_class: [(&'static str, Vec<RollLine>); 3],
    pub detail: Vec<RollDetail>,
    pub ties: bool,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct RollCaseInfo {
    pub acquired_in_period: bool,
    pub recovery_project: bool,
    pub excluded: bool,
}
pub struct RollCtx<'a> {
    pub production_between: &'a dyn Fn(&str, &str, &str) -> (f64, f64),
    pub case_info: &'a dyn Fn(&str) -> RollCaseInfo,
    pub boe_gas: Option<f64>,
}
fn roll_table() -> Vec<RollLine> {
    ROLL_LABELS
        .iter()
        .map(|(key, label)| RollLine {
            key: *key,
            label: (*label).to_string(),
            ..RollLine::default()
        })
        .collect()
}
/// Beginning, what moved, ending, and the arithmetic ties. Labelled analysis (ruling 65). A report as of
/// month M forecasts from M+1 (ruling 58), so the period's production is (from, to] in months.
pub fn reconcile(a: &SavedReportLines, b: &SavedReportLines, ctx: &RollCtx<'_>) -> EResult<Roll> {
    if a.as_of >= b.as_of {
        return Err(Refused::new(
            "roll_order",
            "The first report must be the earlier one.",
        ));
    }
    let boe_gas = ctx.boe_gas.unwrap_or(DEFAULT_KNOBS.boe_gas);
    let mut total = roll_table();
    let mut by_class = [roll_table(), roll_table(), roll_table()];
    let mut add = |key: RollKey, cls: &str, oil: f64, gas: f64, count: f64| {
        let targets: &[usize] = match cls {
            "1P" => &[0, 1, 2],
            "2P" => &[1, 2],
            "3P" => &[2],
            // Contingent and prospective resources roll in the total only, never in a reserves class.
            _ => &[],
        };
        let k = key as usize;
        let one = |t: &mut Vec<RollLine>| {
            t[k].oil += oil;
            t[k].gas += gas;
            t[k].boe += oil + gas / boe_gas;
            t[k].cases += count;
        };
        one(&mut total);
        for i in targets {
            one(&mut by_class[*i]);
        }
    };
    let a_lines: HashMap<&str, &SavedLine> = a.lines.iter().map(|l| (l.id.as_str(), l)).collect();
    let b_lines: HashMap<&str, &SavedLine> = b.lines.iter().map(|l| (l.id.as_str(), l)).collect();
    let first = add_months(ym(&a.as_of), 1);
    let last = ym(&b.as_of).to_string();
    let mut detail: Vec<RollDetail> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for id in a.lines.iter().chain(&b.lines).map(|l| l.id.as_str()) {
        if !seen.insert(id) {
            continue;
        }
        let x = a_lines.get(id).copied();
        let y = b_lines.get(id).copied();
        let info = (ctx.case_info)(id);
        let name = y.or(x).map_or(id, |l| l.name.as_str()).to_string();
        let category = y.or(x).map_or("PDP", |l| l.category.as_str()).to_string();
        let cls = class_of(&category);
        let nri = y.or(x).map_or(0.0, |l| l.nri);
        let (p_oil, p_gas) = (ctx.production_between)(id, &first, &last);
        let prod_oil = p_oil * nri;
        let prod_gas = p_gas * nri;
        match (x, y) {
            (Some(x), Some(y)) => {
                add(
                    RollKey::Beginning,
                    class_of(&x.category),
                    x.net_oil,
                    x.net_gas,
                    1.0,
                );
                add(RollKey::Production, cls, -prod_oil, -prod_gas, 0.0);
                let rev_oil = y.net_oil - (x.net_oil - prod_oil);
                let rev_gas = y.net_gas - (x.net_gas - prod_gas);
                let ir = x.category != y.category
                    && (y.category == "PDP" || y.category == "PDNP")
                    && info.recovery_project;
                let bucket = if ir {
                    RollKey::ImprovedRecovery
                } else {
                    RollKey::Revisions
                };
                add(bucket, cls, rev_oil, rev_gas, 0.0);
                add(RollKey::Ending, cls, y.net_oil, y.net_gas, 0.0);
                detail.push(RollDetail {
                    id: id.to_string(),
                    name,
                    category,
                    status: "continuing",
                    bucket,
                    begin_oil: x.net_oil,
                    begin_gas: x.net_gas,
                    prod_oil,
                    prod_gas,
                    end_oil: y.net_oil,
                    end_gas: y.net_gas,
                    rev_oil,
                    rev_gas,
                    note: if x.category != y.category {
                        format!("{} → {}", x.category, y.category)
                    } else {
                        String::new()
                    },
                });
            }
            (None, Some(y)) => {
                let key = if info.acquired_in_period {
                    RollKey::Purchases
                } else {
                    RollKey::Extensions
                };
                add(RollKey::Production, cls, -prod_oil, -prod_gas, 0.0);
                add(key, cls, y.net_oil + prod_oil, y.net_gas + prod_gas, 1.0);
                add(RollKey::Ending, cls, y.net_oil, y.net_gas, 0.0);
                detail.push(RollDetail {
                    id: id.to_string(),
                    name,
                    category,
                    status: "added",
                    bucket: key,
                    prod_oil,
                    prod_gas,
                    end_oil: y.net_oil,
                    end_gas: y.net_gas,
                    note: if info.acquired_in_period {
                        "acquired during the period".to_string()
                    } else {
                        "new location or discovery".to_string()
                    },
                    ..RollDetail::default()
                });
            }
            (Some(x), None) => {
                add(
                    RollKey::Beginning,
                    class_of(&x.category),
                    x.net_oil,
                    x.net_gas,
                    1.0,
                );
                add(RollKey::Production, cls, -prod_oil, -prod_gas, 0.0);
                add(
                    RollKey::Sales,
                    cls,
                    -(x.net_oil - prod_oil),
                    -(x.net_gas - prod_gas),
                    1.0,
                );
                detail.push(RollDetail {
                    id: id.to_string(),
                    name,
                    category,
                    status: "removed",
                    bucket: RollKey::Sales,
                    begin_oil: x.net_oil,
                    begin_gas: x.net_gas,
                    prod_oil,
                    prod_gas,
                    note: if info.excluded {
                        "excluded from the book".to_string()
                    } else {
                        "sold or dropped".to_string()
                    },
                    ..RollDetail::default()
                });
            }
            (None, None) => {}
        }
    }
    let moves = total[RollKey::Beginning as usize].oil
        + total[RollKey::Revisions as usize].oil
        + total[RollKey::ImprovedRecovery as usize].oil
        + total[RollKey::Purchases as usize].oil
        + total[RollKey::Extensions as usize].oil
        + total[RollKey::Production as usize].oil
        + total[RollKey::Sales as usize].oil;
    let ties = (moves - total[RollKey::Ending as usize].oil).abs() < 1e-3;
    detail.sort_by(|p, q| {
        let v = |d: &RollDetail| (d.rev_oil + d.rev_gas / boe_gas).abs();
        v(q).total_cmp(&v(p))
    });
    let [c1, c2, c3] = by_class;
    Ok(Roll {
        from: (a.id.clone(), a.name.clone(), a.as_of.clone()),
        to: (b.id.clone(), b.name.clone(), b.as_of.clone()),
        lines: total,
        by_class: [("1P", c1), ("2P", c2), ("3P", c3)],
        detail,
        ties,
    })
}

// ---------- type curves (ruling 57) ----------

#[derive(Clone, Debug, Default)]
pub struct TypeCurveWell {
    pub id: String,
    pub name: String,
    pub lateral_ft: Option<f64>,
    pub production: Vec<ProdMonth>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BandStat {
    pub p10: f64,
    pub p50: f64,
    pub p90: f64,
    pub mean: f64,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Band {
    pub t: i32,
    pub n: usize,
    pub oil: BandStat,
    pub gas: BandStat,
}
#[derive(Clone, Debug, Default)]
pub struct PerWell {
    pub id: String,
    pub name: String,
    pub lateral_ft: Option<f64>,
    pub scale: f64,
    pub oil: Vec<Option<f64>>,
    pub gas: Vec<Option<f64>>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlignTo {
    #[default]
    Peak,
    First,
}
#[derive(Clone, Debug, Default)]
pub struct DerivedTypeCurve {
    pub wells: usize,
    pub months: usize,
    pub aligned_at: AlignTo,
    pub normalized_to: Option<f64>,
    pub p10: (ArpsParams, ArpsParams),
    pub p50: (ArpsParams, ArpsParams),
    pub p90: (ArpsParams, ArpsParams),
    pub bands: Vec<Band>,
    pub per_well: Vec<PerWell>,
}
pub(crate) fn pct(xs: &[f64], p: f64) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    let mut s = xs.to_vec();
    s.sort_by(f64::total_cmp);
    let i = (s.len() - 1) as f64 * p;
    let lo = i.floor();
    let hi = i.ceil();
    s[lo as usize] + (s[hi as usize] - s[lo as usize]) * (i - lo)
}
fn stats(xs: &[f64]) -> BandStat {
    BandStat {
        p10: pct(xs, 0.9),
        p50: pct(xs, 0.5),
        p90: pct(xs, 0.1),
        mean: if xs.is_empty() {
            0.0
        } else {
            xs.iter().sum::<f64>() / xs.len() as f64
        },
    }
}
fn rate_of_month(vol: f64, p: &ProdMonth) -> f64 {
    vol / match p.days {
        Some(d) if d > 0.0 => d,
        _ => days_in_month(&p.month),
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct DeriveOpts {
    pub align_to: Option<AlignTo>,
    pub normalize_lateral_ft: Option<f64>,
    pub min_wells: Option<usize>,
    pub months: Option<i32>,
    pub boe_gas: Option<f64>,
}
/// Ruling 57, defect 25: each well on its real months from the alignment point, so a shut-in month is a
/// gap at that t and does not slide later months left. P10 means the high case.
pub fn derive_type_curve(wells: &[TypeCurveWell], opts: DeriveOpts) -> EResult<DerivedTypeCurve> {
    let align_to = opts.align_to.unwrap_or_default();
    let n_months = opts.months.unwrap_or(120);
    let min_wells = opts.min_wells.unwrap_or(3).max(3);
    let boe_gas = opts.boe_gas.unwrap_or(DEFAULT_KNOBS.boe_gas);
    let mut per_well: Vec<PerWell> = Vec::new();
    for w in wells {
        let mut hist: Vec<&ProdMonth> = w
            .production
            .iter()
            .filter(|p| p.oil > 0.0 || p.gas > 0.0)
            .collect();
        hist.sort_by(|a, b| a.month.cmp(&b.month));
        if hist.len() < 3 {
            continue;
        }
        let boe = |p: &ProdMonth| rate_of_month(p.oil + p.gas / boe_gas, p);
        let mut start = hist[0];
        if align_to == AlignTo::Peak {
            for p in &hist {
                if boe(p) > boe(start) {
                    start = p;
                }
            }
        }
        let scale = match (opts.normalize_lateral_ft, w.lateral_ft) {
            (Some(n), Some(l)) if n != 0.0 && l != 0.0 => n / l,
            _ => 1.0,
        };
        let span = (month_index(&start.month, &hist[hist.len() - 1].month) + 1).max(0) as usize;
        let mut oil = vec![None; span];
        let mut gas = vec![None; span];
        for p in &hist {
            let t = month_index(&start.month, &p.month);
            if t < 0 {
                continue;
            }
            oil[t as usize] = Some(rate_of_month(p.oil, p) * scale);
            gas[t as usize] = Some(rate_of_month(p.gas, p) * scale);
        }
        per_well.push(PerWell {
            id: w.id.clone(),
            name: w.name.clone(),
            lateral_ft: w.lateral_ft,
            scale,
            oil,
            gas,
        });
    }
    if per_well.len() < min_wells {
        return Err(Refused::new(
            "type_curve_needs_wells",
            format!(
                "A type curve needs at least {min_wells} wells with production history; {} qualify.",
                per_well.len()
            ),
        ));
    }
    let mut bands: Vec<Band> = Vec::new();
    let need = (min_wells / 2).max(2);
    for t in 0..n_months.max(0) as usize {
        if per_well.iter().filter(|w| w.oil.len() > t).count() < need {
            break;
        }
        let o: Vec<f64> = per_well
            .iter()
            .filter_map(|w| w.oil.get(t).copied().flatten())
            .collect();
        let g: Vec<f64> = per_well
            .iter()
            .filter_map(|w| w.gas.get(t).copied().flatten())
            .collect();
        if o.len() < need {
            continue;
        }
        bands.push(Band {
            t: t as i32,
            n: o.len(),
            oil: stats(&o),
            gas: stats(&g),
        });
    }
    let fit = |pts: Vec<FitPoint>| -> ArpsParams {
        match fit_arps(
            &pts,
            FitOpts {
                dmin: Some(0.06),
                ..FitOpts::default()
            },
        ) {
            Ok(f) => ArpsParams { form: None, ..f.p },
            Err(_) => ArpsParams {
                qi: 0.0,
                di: 0.3,
                b: 0.8,
                dmin: 0.06,
                form: None,
            },
        }
    };
    let side = |pick: fn(&BandStat) -> f64| -> (ArpsParams, ArpsParams) {
        let points = |stream: fn(&Band) -> &BandStat| -> Vec<FitPoint> {
            bands
                .iter()
                .map(|b| FitPoint {
                    t: f64::from(b.t),
                    rate: pick(stream(b)),
                })
                .collect()
        };
        (fit(points(|b| &b.oil)), fit(points(|b| &b.gas)))
    };
    let p10 = side(|s| s.p10);
    let p50 = side(|s| s.p50);
    let p90 = side(|s| s.p90);
    Ok(DerivedTypeCurve {
        wells: per_well.len(),
        months: bands.len(),
        aligned_at: align_to,
        normalized_to: opts.normalize_lateral_ft,
        p10,
        p50,
        p90,
        bands,
        per_well,
    })
}
#[derive(Clone, Debug, Default)]
pub struct VarianceMonth {
    pub month: String,
    pub t: i32,
    pub actual_oil: f64,
    pub type_oil: f64,
    pub actual_gas: f64,
    pub type_gas: f64,
}
#[derive(Clone, Debug, Default)]
pub struct Variance {
    pub months: i32,
    pub cum_oil: f64,
    pub type_oil: f64,
    pub cum_gas: f64,
    pub type_gas: f64,
    pub variance_oil: Option<f64>,
    pub variance_gas: Option<f64>,
    pub series: Vec<VarianceMonth>,
}
/// Cumulative volume against the curve by real month; a shut-in month adds to the curve and not the well.
pub fn type_curve_variance(
    production: &[ProdMonth],
    oil: &ArpsParams,
    gas: &ArpsParams,
) -> Option<Variance> {
    let mut hist: Vec<&ProdMonth> = production
        .iter()
        .filter(|p| p.oil > 0.0 || p.gas > 0.0)
        .collect();
    hist.sort_by(|a, b| a.month.cmp(&b.month));
    let first = hist.first()?.month.clone();
    let end = hist.last()?.month.clone();
    let by_month: HashMap<&str, &ProdMonth> = hist.iter().map(|p| (p.month.as_str(), *p)).collect();
    let (mut cum_o, mut cum_g, mut tc_o, mut tc_g) = (0.0, 0.0, 0.0, 0.0);
    let mut series = Vec::new();
    let span = month_index(&first, &end);
    for t in 0..=span {
        let month = add_months(&first, t);
        let p = by_month.get(month.as_str());
        let days = days_in_month(&month);
        cum_o += p.map_or(0.0, |p| p.oil);
        cum_g += p.map_or(0.0, |p| p.gas);
        tc_o += rate_at(oil, f64::from(t) + 0.5) * days;
        tc_g += rate_at(gas, f64::from(t) + 0.5) * days;
        series.push(VarianceMonth {
            month,
            t,
            actual_oil: cum_o,
            type_oil: tc_o,
            actual_gas: cum_g,
            type_gas: tc_g,
        });
    }
    Some(Variance {
        months: span + 1,
        cum_oil: cum_o,
        type_oil: tc_o,
        cum_gas: cum_g,
        type_gas: tc_g,
        variance_oil: if tc_o > 0.0 {
            Some(cum_o / tc_o - 1.0)
        } else {
            None
        },
        variance_gas: if tc_g > 0.0 {
            Some(cum_g / tc_g - 1.0)
        } else {
            None
        },
        series,
    })
}

// ---------- projects and the capital budget (rulings 62, 65) ----------

/// Ruling 62, defect 29: `selected`, not `approved`. The real approval of spending is afe.approve.
pub const PROJECT_ACTIVE: [&str; 3] = ["selected", "executing", "complete"];
pub struct ProjectKind {
    pub id: &'static str,
    pub label: &'static str,
    pub default_risk: f64,
    pub category: &'static str,
}
pub const PROJECT_KINDS: [ProjectKind; 7] = [
    ProjectKind {
        id: "workover",
        label: "Workover",
        default_risk: 0.85,
        category: "PDNP",
    },
    ProjectKind {
        id: "recompletion",
        label: "Recompletion",
        default_risk: 0.7,
        category: "PDNP",
    },
    ProjectKind {
        id: "refrac",
        label: "Refrac",
        default_risk: 0.6,
        category: "PDNP",
    },
    ProjectKind {
        id: "new_drill",
        label: "New drill",
        default_risk: 0.9,
        category: "PUD",
    },
    ProjectKind {
        id: "conversion",
        label: "Conversion",
        default_risk: 0.9,
        category: "PDNP",
    },
    ProjectKind {
        id: "artificial_lift",
        label: "Artificial lift",
        default_risk: 0.8,
        category: "PDNP",
    },
    ProjectKind {
        id: "facility",
        label: "Facility",
        default_risk: 0.95,
        category: "PDNP",
    },
];
#[derive(Clone, Debug, Default)]
pub struct ProjectInput {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub category: String,
    pub capex_usd: f64,
    pub start_month: String,
    pub months_to_first_prod: i32,
    pub risk: f64,
    pub wi: Option<f64>,
    pub nri: Option<f64>,
    pub oil: ArpsParams,
    pub gas: ArpsParams,
    pub loe_delta_month: f64,
    pub aro_delta_usd: f64,
    pub arrest_pct: f64,
}
pub fn project_first_prod(p: &ProjectInput) -> String {
    add_months(ym(&p.start_month), p.months_to_first_prod.max(0))
}
pub fn project_add(p: &ProjectInput) -> ProjectAdd {
    ProjectAdd {
        id: p.id.clone(),
        name: p.name.clone(),
        kind: p.kind.clone(),
        first_prod_month: project_first_prod(p),
        risk: p.risk.max(0.0).min(1.0),
        oil: p.oil,
        gas: p.gas,
        capex: vec![(ym(&p.start_month).to_string(), p.capex_usd)],
        loe_delta_month: p.loe_delta_month,
        aro_delta_usd: p.aro_delta_usd,
        arrest_pct: p.arrest_pct,
    }
}
pub struct ProjectEcon {
    pub econ: CaseEcon,
    pub risk: f64,
    pub net_capex: f64,
    pub risked_pv10: f64,
    pub irr: Option<f64>,
    pub payout_months: Option<usize>,
    pub pir: Option<f64>,
}
/// One project alone: the increment priced at the parent's interest and market, against its capital.
pub fn evaluate_project(p: &ProjectInput, parent: &CaseEconInput) -> EResult<ProjectEcon> {
    let wi = p.wi.unwrap_or(parent.wi);
    let nri = p.nri.unwrap_or(parent.nri);
    let first = project_first_prod(p);
    let mut input = parent.clone();
    input.id = p.id.clone();
    input.name = p.name.clone();
    input.category = p.category.clone();
    input.wi = wi;
    input.nri = nri;
    input.ownership = None;
    input.forecast = ForecastParams {
        oil: StreamModel::arps(p.oil),
        gas: StreamModel::arps(p.gas),
        water: None,
        ratios: None,
        t_start: 0,
        first_prod_month: first.clone(),
        mode: ForecastMode::TypeCurve,
        notes: Vec::new(),
        has_history: false,
    };
    input.start_month = Some(first);
    input.loe_fixed = p.loe_delta_month;
    input.loe_var_boe = 0.0;
    input.overhead_per_month = 0.0;
    input.capex = vec![CapexEntry {
        month: ym(&p.start_month).to_string(),
        usd: p.capex_usd,
        note: Some(p.name.clone()),
        escalate: true,
        ..CapexEntry::default()
    }];
    input.aro_usd = p.aro_delta_usd;
    input.salvage_usd = 0.0;
    input.adds = Vec::new();
    input.cum_oil = 0.0;
    input.cum_gas = 0.0;
    input.adjust = None;
    let econ = run_case(&input)?;
    let risk = p.risk.max(0.0).min(1.0);
    let net_capex = p.capex_usd * wi;
    let pv10 = econ.pv10();
    Ok(ProjectEcon {
        risk,
        net_capex,
        risked_pv10: pv10 * risk - (1.0 - risk) * net_capex,
        irr: econ.irr,
        payout_months: econ.payout_months,
        pir: if net_capex > 0.0 {
            Some(pv10 / net_capex)
        } else {
            None
        },
        econ,
    })
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum RankBy {
    #[default]
    #[serde(rename = "pir")]
    Pir,
    #[serde(rename = "pv10")]
    Pv10,
    #[serde(rename = "riskedPv10")]
    RiskedPv10,
    #[serde(rename = "irr")]
    Irr,
}
#[derive(Clone, Debug, Default)]
pub struct BudgetRow {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub case_name: Option<String>,
    pub net_capex: f64,
    pub pv10: f64,
    pub risked_pv10: f64,
    pub irr: Option<f64>,
    pub pir: Option<f64>,
    pub payout_months: Option<usize>,
    pub risk: f64,
    pub cum_capex: f64,
    pub funded: bool,
    pub marginal: bool,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Tally {
    pub count: usize,
    pub capex: f64,
    pub pv10: f64,
    pub risked_pv10: f64,
}
#[derive(Clone, Debug, Default)]
pub struct Budget {
    pub rows: Vec<BudgetRow>,
    pub constraint: f64,
    pub rank_by: RankBy,
    pub funded: Tally,
    pub unfunded: Tally,
    pub cutoff: Option<f64>,
}
/// Ruling 65, defect 30: the constraint is entered; no cash or ledger figure is read.
pub fn capital_budget(input: Vec<BudgetRow>, constraint_usd: f64, rank_by: RankBy) -> Budget {
    let mut rows = input;
    for r in &mut rows {
        r.cum_capex = 0.0;
        r.funded = false;
        r.marginal = false;
    }
    let val = |r: &BudgetRow| match rank_by {
        RankBy::Pv10 => r.pv10,
        RankBy::RiskedPv10 => r.risked_pv10,
        RankBy::Irr => r.irr.unwrap_or(-1.0),
        RankBy::Pir => r.pir.unwrap_or(-1.0),
    };
    rows.sort_by(|a, b| val(b).total_cmp(&val(a)));
    let mut cum = 0.0;
    let mut cutoff = None;
    for r in &mut rows {
        let worth = match rank_by {
            RankBy::RiskedPv10 => r.risked_pv10 > 0.0,
            RankBy::Irr => r.irr.unwrap_or(-1.0) > 0.1,
            _ => r.pv10 > 0.0,
        };
        if worth && cum + r.net_capex <= constraint_usd {
            cum += r.net_capex;
            r.funded = true;
            r.cum_capex = cum;
        } else {
            r.cum_capex = cum + r.net_capex;
            if worth && cutoff.is_none() {
                cutoff = Some(val(r));
                r.marginal = true;
            }
        }
    }
    let tally = |f: bool| {
        let mut t = Tally::default();
        for r in rows.iter().filter(|r| r.funded == f) {
            t.count += 1;
            t.capex += r.net_capex;
            t.pv10 += r.pv10;
            t.risked_pv10 += r.risked_pv10;
        }
        t
    };
    let funded = tally(true);
    let unfunded = tally(false);
    Budget {
        rows,
        constraint: constraint_usd,
        rank_by,
        funded,
        unfunded,
        cutoff,
    }
}

// ---------- Monte Carlo (ruling 64, defect 26) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Dist {
    #[default]
    Normal,
    Lognormal,
    Triangular,
    Uniform,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McScope {
    #[default]
    Portfolio,
    Case,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct McVar {
    pub key: String,
    pub dist: Dist,
    pub low: f64,
    pub high: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<f64>,
    /// Ruling 64: portfolio is one draw an iteration; case is a draw per case, correlated within it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<McScope>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct McCorrelation {
    pub a: String,
    pub b: String,
    pub rho: f64,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct McConfig {
    pub iterations: f64,
    pub seed: f64,
    pub vars: Vec<McVar>,
    pub correlations: Vec<McCorrelation>,
}
pub fn default_scope(key: &str) -> McScope {
    match key {
        "oilPriceMult" | "gasPriceMult" | "oilPriceAdd" | "gasPriceAdd" => McScope::Portfolio,
        _ => McScope::Case,
    }
}
pub fn mc_default() -> McConfig {
    let v = |key: &str, dist: Dist, low: f64, high: f64, mode: Option<f64>| McVar {
        key: key.to_string(),
        dist,
        low,
        high,
        mode,
        scope: None,
    };
    let c = |a: &str, b: &str, rho: f64| McCorrelation {
        a: a.to_string(),
        b: b.to_string(),
        rho,
    };
    McConfig {
        iterations: 300.0,
        seed: 7.0,
        vars: vec![
            v("oilPriceMult", Dist::Lognormal, 0.7, 1.35, None),
            v("gasPriceMult", Dist::Lognormal, 0.6, 1.5, None),
            v("volumeMult", Dist::Lognormal, 0.85, 1.15, None),
            v("declineMult", Dist::Normal, 0.8, 1.25, None),
            v("loeMult", Dist::Normal, 0.85, 1.2, None),
            v("capexMult", Dist::Triangular, 0.9, 1.3, Some(1.0)),
        ],
        correlations: vec![
            c("oilPriceMult", "gasPriceMult", 0.55),
            c("volumeMult", "declineMult", -0.5),
            c("loeMult", "capexMult", 0.35),
        ],
    }
}
/// mulberry32: small, seedable, reproducible.
pub struct Rng(u32);
impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng(seed)
    }
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}
const Z90: f64 = 1.281_551_565_544_600_4;
pub fn norm_cdf(z: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.231_641_9 * z.abs());
    let d = 0.398_942_280_401_432_7 * (-z * z / 2.0).exp();
    let p = d
        * t
        * (0.319_381_53
            + t * (-0.356_563_782
                + t * (1.781_477_937 + t * (-1.821_255_978 + t * 1.330_274_429))));
    if z >= 0.0 { 1.0 - p } else { p }
}
fn box_muller(u1: f64, u2: f64) -> f64 {
    (-2.0 * u1.max(1e-12).ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
}
/// Ruling 64: the correlation adjustment is reported, and a matrix that would need the identity fallback
/// is refused rather than silently made uncorrelated.
pub fn cholesky(r: &[Vec<f64>]) -> EResult<(Vec<Vec<f64>>, f64)> {
    let n = r.len();
    let mut shrink: f64 = 0.0;
    for _ in 0..10 {
        let s = shrink;
        let m: Vec<Vec<f64>> = r
            .iter()
            .enumerate()
            .map(|(i, row)| {
                row.iter()
                    .enumerate()
                    .map(|(j, v)| if i == j { 1.0 } else { v * (1.0 - s) })
                    .collect()
            })
            .collect();
        let mut l = vec![vec![0.0; n]; n];
        let mut ok = true;
        'outer: for i in 0..n {
            for j in 0..=i {
                let mut sum = m[i][j];
                for (a, b) in l[i].iter().zip(&l[j]).take(j) {
                    sum -= a * b;
                }
                if i == j {
                    if sum <= 1e-10 {
                        ok = false;
                        break 'outer;
                    }
                    l[i][i] = sum.sqrt();
                } else {
                    l[i][j] = sum / l[j][j];
                }
            }
        }
        if ok {
            return Ok((l, s));
        }
        shrink = js_round((shrink + 0.1) * 10.0) / 10.0;
    }
    Err(Refused::new(
        "correlation_not_usable",
        "The correlation matrix cannot be made positive-definite without discarding it.",
    ))
}
pub fn marginal(v: &McVar, z: f64) -> f64 {
    let u = norm_cdf(z);
    match v.dist {
        Dist::Normal => {
            let mean = (v.low + v.high) / 2.0;
            let sd = (v.high - v.low) / (2.0 * Z90);
            mean + sd * z
        }
        Dist::Lognormal => {
            let lo = v.low.ln();
            let hi = v.high.ln();
            ((lo + hi) / 2.0 + ((hi - lo) / (2.0 * Z90)) * z).exp()
        }
        Dist::Uniform => v.low + (v.high - v.low) * u,
        Dist::Triangular => {
            let (a, b) = (v.low, v.high);
            let c = v.mode.unwrap_or((a + b) / 2.0);
            let fc = (c - a) / (b - a);
            if u < fc {
                a + (u * (b - a) * (c - a)).sqrt()
            } else {
                b - ((1.0 - u) * (b - a) * (b - c)).sqrt()
            }
        }
    }
}
/// Ruling 64: unknown keys, low >= high, a mode outside the range, lognormal low <= 0, duplicate or out-of-range rho.
pub fn mc_problems(cfg: &McConfig, max_iterations: i64) -> Vec<String> {
    let mut out = Vec::new();
    if cfg.iterations.fract() != 0.0
        || !cfg.iterations.is_finite()
        || cfg.iterations < 20.0
        || cfg.iterations > max_iterations as f64
    {
        out.push(format!(
            "iterations must be a whole number from 20 to {max_iterations}"
        ));
    }
    let mut seen: Vec<&str> = Vec::new();
    for v in &cfg.vars {
        if AdjustKey::parse(&v.key).is_none() {
            out.push(format!("unknown variable {}", v.key));
        }
        if seen.contains(&v.key.as_str()) {
            out.push(format!("{} is listed twice", v.key));
        }
        seen.push(&v.key);
        if v.low.is_nan() || v.high.is_nan() || v.low >= v.high {
            out.push(format!("{}: low must be below high", v.key));
        }
        if v.dist == Dist::Lognormal && (v.low.is_nan() || v.low <= 0.0) {
            out.push(format!("{}: a lognormal low must be above zero", v.key));
        }
        if v.dist == Dist::Triangular
            && let Some(mode) = v.mode
            && (mode.is_nan() || mode < v.low || mode > v.high)
        {
            out.push(format!("{}: the mode is outside the range", v.key));
        }
    }
    let mut pairs: Vec<String> = Vec::new();
    for c in &cfg.correlations {
        if !seen.contains(&c.a.as_str()) || !seen.contains(&c.b.as_str()) || c.a == c.b {
            out.push(format!(
                "correlation {}/{} does not name two of the variables",
                c.a, c.b
            ));
        }
        if c.rho.is_nan() || c.rho <= -1.0 || c.rho >= 1.0 {
            out.push(format!(
                "correlation {}/{}: rho must be strictly between -1 and 1",
                c.a, c.b
            ));
        }
        let mut both = [c.a.as_str(), c.b.as_str()];
        both.sort_unstable();
        let key = both.join("/");
        if pairs.contains(&key) {
            out.push(format!("correlation {key} is listed twice"));
        }
        pairs.push(key);
    }
    out
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct McMetric {
    pub p90: f64,
    pub p50: f64,
    pub p10: f64,
    pub mean: f64,
    pub sd: f64,
    pub min: f64,
    pub max: f64,
    pub base: f64,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct McMetrics {
    pub pv10: McMetric,
    pub at_pv10: McMetric,
    pub net_cf: McMetric,
    pub net_boe: McMetric,
    pub ntm_cf: McMetric,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HistBin {
    pub lo: f64,
    pub hi: f64,
    pub n: usize,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct McDriver {
    pub key: String,
    pub label: String,
    pub scope: McScope,
    pub rank_corr: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct McResult {
    pub iterations: f64,
    pub seed: f64,
    pub cases: usize,
    pub metrics: McMetrics,
    pub histogram: Vec<HistBin>,
    pub cdf: Vec<(f64, f64)>,
    pub drivers: Vec<McDriver>,
    pub vars: Vec<McVar>,
    pub correlations: Vec<McCorrelation>,
    /// Ruling 64: draws below zero clamped at zero.
    pub clamped: usize,
    /// Ruling 64: 0 when the matrix was used as given; otherwise the fraction off-diagonals were shrunk.
    pub correlation_shrink: f64,
}
fn metrics_of(xs: &[f64], base: f64) -> McMetric {
    let n = xs.len() as f64;
    let m = xs.iter().sum::<f64>() / n;
    let sd = (xs.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (n - 1.0).max(1.0)).sqrt();
    McMetric {
        p90: pct(xs, 0.1),
        p50: pct(xs, 0.5),
        p10: pct(xs, 0.9),
        mean: m,
        sd,
        min: xs.iter().copied().fold(f64::INFINITY, f64::min),
        max: xs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        base,
    }
}
fn ranks(xs: &[f64]) -> Vec<f64> {
    let mut idx: Vec<usize> = (0..xs.len()).collect();
    idx.sort_by(|a, b| xs[*a].total_cmp(&xs[*b]));
    let mut r = vec![0.0; xs.len()];
    for (k, i) in idx.into_iter().enumerate() {
        r[i] = (k + 1) as f64;
    }
    r
}
pub fn spearman(a: &[f64], b: &[f64]) -> f64 {
    let ra = ranks(a);
    let rb = ranks(b);
    let ma = (a.len() as f64 + 1.0) / 2.0;
    let (mut num, mut da, mut db) = (0.0, 0.0, 0.0);
    for i in 0..a.len() {
        let x = ra[i] - ma;
        let y = rb[i] - ma;
        num += x * y;
        da += x * x;
        db += y * y;
    }
    if da != 0.0 && db != 0.0 {
        num / (da * db).sqrt()
    } else {
        0.0
    }
}
#[derive(Clone, Copy, Default)]
struct Sums {
    pv10: f64,
    at_pv10: f64,
    net_cf: f64,
    net_boe: f64,
    ntm_cf: f64,
}
fn sums(econs: &[&CaseEcon]) -> Sums {
    let mut s = Sums::default();
    for e in econs {
        s.pv10 += e.pv10();
        s.at_pv10 += e.at_pv10();
        s.net_cf += e.net_cf;
        s.net_boe += e.net.boe;
        s.ntm_cf += e.ntm_cf;
    }
    s
}
/// Same engine as every report; nothing approximated. Portfolio-scoped variables come first in the
/// Cholesky order, so a case's draws can correlate with prices while every case sees the same prices.
pub fn monte_carlo(
    cases: &[BookCase],
    groups: &[GroupSpec],
    base_adjust: Option<Adjust>,
    cfg: &McConfig,
    max_iterations: i64,
) -> EResult<McResult> {
    let bad = mc_problems(cfg, max_iterations);
    if !bad.is_empty() {
        return Err(Refused::new(
            "monte_carlo_config",
            format!("{}.", bad.join("; ")),
        ));
    }
    let scoped: Vec<McVar> = cfg
        .vars
        .iter()
        .map(|v| McVar {
            scope: Some(v.scope.unwrap_or_else(|| default_scope(&v.key))),
            ..v.clone()
        })
        .collect();
    let vars: Vec<McVar> = scoped
        .iter()
        .filter(|v| v.scope == Some(McScope::Portfolio))
        .chain(scoped.iter().filter(|v| v.scope == Some(McScope::Case)))
        .cloned()
        .collect();
    let keys: Vec<AdjustKey> = vars
        .iter()
        .filter_map(|v| AdjustKey::parse(&v.key))
        .collect();
    let n_port = vars
        .iter()
        .filter(|v| v.scope == Some(McScope::Portfolio))
        .count();
    let r: Vec<Vec<f64>> = vars
        .iter()
        .enumerate()
        .map(|(i, a)| {
            vars.iter()
                .enumerate()
                .map(|(j, b)| {
                    if i == j {
                        return 1.0;
                    }
                    cfg.correlations
                        .iter()
                        .find(|x| (x.a == a.key && x.b == b.key) || (x.a == b.key && x.b == a.key))
                        .map_or(0.0, |c| c.rho)
                })
                .collect()
        })
        .collect();
    let (l, shrink) = cholesky(&r)?;
    let mut rng = Rng::new(cfg.seed as i64 as u32);
    let mut clamped = 0usize;
    let mut draw = |i: usize, y: f64| -> f64 {
        let mut x = marginal(&vars[i], y);
        let kind = adjust_meta(keys[i]).kind;
        if kind == AdjustKind::Mult && x < 0.0 {
            x = 0.0;
            clamped += 1;
        }
        if kind == AdjustKind::Months {
            js_round(x).max(0.0)
        } else {
            x
        }
    };
    let merge = |adj: &Adjust| -> Adjust {
        let mut merged = base_adjust.unwrap_or_default();
        for meta in &ADJUST_KEYS {
            let Some(v) = adj.get(meta.key) else { continue };
            let b = base_adjust.and_then(|a| a.get(meta.key));
            merged.set(
                meta.key,
                match b {
                    None => v,
                    Some(b) if meta.kind == AdjustKind::Mult => b * v,
                    Some(b) => b + v,
                },
            );
        }
        merged
    };
    // Groups stay on, so the base equals the report it sits beside (ruling 64).
    let base_run = evaluate_book(cases, groups, &move |_| base_adjust)?;
    let baseline = sums(&econs_of(cases, &base_run));
    let its = cfg.iterations as usize;
    let mut series_pv = Vec::with_capacity(its);
    let mut series_at = Vec::with_capacity(its);
    let mut series_cf = Vec::with_capacity(its);
    let mut series_boe = Vec::with_capacity(its);
    let mut series_ntm = Vec::with_capacity(its);
    let mut draws: Vec<Vec<f64>> = vec![Vec::with_capacity(its); vars.len()];
    let n = vars.len();
    let combine = |z: &[f64], i: usize| -> f64 { l[i].iter().zip(z).map(|(a, b)| a * b).sum() };
    for _ in 0..its {
        let mut z_port = Vec::with_capacity(n);
        for _ in 0..n_port {
            let u1 = rng.next();
            let u2 = rng.next();
            z_port.push(box_muller(u1, u2));
        }
        let mut padded = z_port.clone();
        padded.resize(n, 0.0);
        let mut portfolio_adj = Adjust::default();
        for i in 0..n_port {
            let x = draw(i, combine(&padded, i));
            portfolio_adj.set(keys[i], x);
            draws[i].push(x);
        }
        let mut per_case: HashMap<&str, Adjust> = HashMap::with_capacity(cases.len());
        let mut case_draws: Vec<Vec<f64>> = vec![Vec::new(); n];
        for c in cases {
            let mut z = z_port.clone();
            for _ in n_port..n {
                let u1 = rng.next();
                let u2 = rng.next();
                z.push(box_muller(u1, u2));
            }
            let mut adj = portfolio_adj;
            for i in n_port..n {
                let x = draw(i, combine(&z, i));
                adj.set(keys[i], x);
                case_draws[i].push(x);
            }
            per_case.insert(c.id.as_str(), merge(&adj));
        }
        for i in n_port..n {
            let ds = &case_draws[i];
            draws[i].push(if ds.is_empty() {
                0.0
            } else {
                ds.iter().sum::<f64>() / ds.len() as f64
            });
        }
        let run = evaluate_book(cases, groups, &|c: &BookCase| {
            per_case.get(c.id.as_str()).copied()
        })?;
        let s = sums(&econs_of(cases, &run));
        series_pv.push(s.pv10);
        series_at.push(s.at_pv10);
        series_cf.push(s.net_cf);
        series_boe.push(s.net_boe);
        series_ntm.push(s.ntm_cf);
    }
    let lo = series_pv.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = series_pv.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let bins = 24usize;
    let width = (hi - lo) / bins as f64;
    let w = if width != 0.0 && !width.is_nan() {
        width
    } else {
        1.0
    };
    let mut histogram: Vec<HistBin> = (0..bins)
        .map(|i| HistBin {
            lo: lo + i as f64 * w,
            hi: lo + (i + 1) as f64 * w,
            n: 0,
        })
        .collect();
    for v in &series_pv {
        let at = (((v - lo) / w).floor() as usize).min(bins - 1);
        histogram[at].n += 1;
    }
    let cdf: Vec<(f64, f64)> = (0..41)
        .map(|i| {
            let p = f64::from(i) / 40.0;
            (pct(&series_pv, p), p)
        })
        .collect();
    let mut drivers: Vec<McDriver> = vars
        .iter()
        .enumerate()
        .map(|(i, v)| McDriver {
            key: v.key.clone(),
            label: adjust_meta(keys[i]).label.to_string(),
            scope: v.scope.unwrap_or_default(),
            rank_corr: spearman(&draws[i], &series_pv),
        })
        .collect();
    drivers.sort_by(|a, b| b.rank_corr.abs().total_cmp(&a.rank_corr.abs()));
    Ok(McResult {
        iterations: cfg.iterations,
        seed: cfg.seed,
        cases: cases.len(),
        metrics: McMetrics {
            pv10: metrics_of(&series_pv, baseline.pv10),
            at_pv10: metrics_of(&series_at, baseline.at_pv10),
            net_cf: metrics_of(&series_cf, baseline.net_cf),
            net_boe: metrics_of(&series_boe, baseline.net_boe),
            ntm_cf: metrics_of(&series_ntm, baseline.ntm_cf),
        },
        histogram,
        cdf,
        drivers,
        correlations: cfg.correlations.clone(),
        clamped,
        correlation_shrink: shrink,
        vars,
    })
}
/// Ruling 68: refused up front, with the arithmetic shown, so a run cannot time out silently.
pub fn assert_evaluations(cases: i64, iterations: i64, months: i64, max: i64) -> EResult<i64> {
    let total = cases.saturating_mul(iterations).saturating_mul(months);
    if total > max {
        return Err(Refused::new(
            "run_too_large",
            format!(
                "{cases} cases × {iterations} iterations × {months} months = {} evaluations, over the limit of {}.",
                group_int(total),
                group_int(max)
            ),
        ));
    }
    Ok(total)
}
