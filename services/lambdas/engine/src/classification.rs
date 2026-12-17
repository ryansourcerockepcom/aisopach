//! Reserves and resources classification, and the dashboard built on it. Two reporting modes, switched per
//! report, over the same case economics:
//!
//! - **SEC** (Regulation S-X Rule 4-10(a), Regulation S-K Items 1201-1208). Proved reserves are the figure a
//!   filing must carry; probable and possible may be disclosed but need not be; contingent and prospective
//!   resources may not be disclosed at all. A proved undeveloped location must be scheduled for drilling
//!   within five years of first booking, or it is not proved. Prices are the twelve-month average of
//!   first-day-of-month prices and costs are held at current levels; the report flags a run that used
//!   anything else.
//! - **SPE-PRMS** (2018). Reserves 1P/2P/3P, contingent resources 1C/2C/3C and prospective resources
//!   1U/2U/3U, each cumulative within its class and never summed across classes. Contingent resources may be
//!   risked by the chance of development, prospective by the chance of discovery times the chance of
//!   development. Reserves are never risked.
//!
//! Pure like the rest of the engine: no clock, no I/O. It reads `CaseEcon` and changes none of it, so every
//! number here traces back to a case run.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{
    CaseEcon, DEFAULT_KNOBS, EResult, Refused, add_months, class_of, month_index, resource_class,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportingMode {
    Sec,
    #[default]
    Prms,
}

/// What the price deck behind the run was.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeckBasis {
    /// The SEC twelve-month first-day-of-month average (`analysis::sec_deck`).
    SecAverage,
    /// Any forward or company deck.
    #[default]
    Forecast,
}

/// May this class appear in the report the mode produces?
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Disclosure {
    Required,
    Optional,
    NotPermitted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Info,
    Warning,
    /// The case was left out of the class it was booked in.
    Excluded,
}

/// What the evaluator says about a case beyond its economics.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CaseClassMeta {
    /// The month (YYYY-MM) a PUD location was first booked as proved. SEC five-year rule.
    pub booked_month: Option<String>,
    /// The month development starts. Defaults to the first month with capital, then the first producing month.
    pub development_month: Option<String>,
    /// PRMS chance of development, 0 to 1. Contingent and prospective.
    pub chance_of_development: Option<f64>,
    /// PRMS chance of geologic discovery, 0 to 1. Prospective only.
    pub chance_of_discovery: Option<f64>,
    /// PRMS project maturity sub-class, e.g. "Development Pending", "On Hold", "Prospect", "Lead".
    pub subclass: Option<String>,
}

pub struct ClassifyInput<'a> {
    pub case: &'a CaseEcon,
    pub meta: CaseClassMeta,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClassifyOpts {
    pub mode: ReportingMode,
    /// The evaluation's effective date, YYYY-MM.
    pub as_of: String,
    pub deck_basis: DeckBasis,
    pub costs_escalated: bool,
    /// Mcf per BOE. Defaults to the engine knob.
    pub boe_gas: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClassLine {
    /// 1P, 2P, 3P, 1C, 2C, 3C, 1U, 2U or 3U.
    pub class: String,
    pub label: String,
    pub disclosure: Disclosure,
    pub cases: usize,
    pub net_oil: f64,
    pub net_gas: f64,
    pub net_ngl: f64,
    pub net_boe: f64,
    pub pv10: f64,
    pub undiscounted_cf: f64,
    /// Volumes and value times the chance of commerciality. Equal to unrisked for reserves.
    pub risked_boe: f64,
    pub risked_pv10: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClassSection {
    /// reserves, contingent or prospective.
    pub resource_class: String,
    pub disclosure: Disclosure,
    /// Cumulative: low, best, high.
    pub lines: Vec<ClassLine>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub code: String,
    pub severity: Severity,
    pub case_id: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CategoryLine {
    pub category: String,
    pub class: String,
    pub resource_class: String,
    pub cases: usize,
    pub net_boe: f64,
    pub pv10: f64,
    pub risked_boe: f64,
    pub risked_pv10: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClassificationReport {
    pub mode: ReportingMode,
    pub as_of: String,
    pub sections: Vec<ClassSection>,
    /// Incremental, one line per category booked, in RESOURCE_CATEGORIES order.
    pub by_category: Vec<CategoryLine>,
    pub findings: Vec<Finding>,
    /// Case ids left out of the figures (an SEC PUD past five years, a resource in SEC mode).
    pub excluded: Vec<String>,
}

const LABELS: [(&str, &str); 9] = [
    ("1P", "Proved (1P)"),
    ("2P", "Proved + Probable (2P)"),
    ("3P", "Proved + Probable + Possible (3P)"),
    ("1C", "Contingent low (1C)"),
    ("2C", "Contingent best (2C)"),
    ("3C", "Contingent high (3C)"),
    ("1U", "Prospective low (1U)"),
    ("2U", "Prospective best (2U)"),
    ("3U", "Prospective high (3U)"),
];
fn label(class: &str) -> String {
    LABELS
        .iter()
        .find(|(k, _)| *k == class)
        .map_or(class, |(_, v)| v)
        .to_string()
}

fn check_chance(v: Option<f64>, what: &str, id: &str) -> EResult<()> {
    if let Some(x) = v
        && !(x.is_finite() && (0.0..=1.0).contains(&x))
    {
        return Err(Refused::new(
            "chance_out_of_range",
            format!("Case {id}: the {what} must be between 0 and 1."),
        ));
    }
    Ok(())
}

/// The chance a resource becomes commercial, or None when the evaluator has not set it.
fn chance_of_commerciality(category: &str, m: &CaseClassMeta) -> Option<f64> {
    match resource_class(category) {
        "reserves" => Some(1.0),
        "contingent" => m.chance_of_development,
        _ => match (m.chance_of_discovery, m.chance_of_development) {
            (Some(g), Some(d)) => Some(g * d),
            (Some(g), None) => Some(g),
            _ => None,
        },
    }
}

/// The first month the case spends capital, else its first producing month.
fn development_month(c: &CaseEcon) -> Option<String> {
    c.rows
        .iter()
        .find(|r| r.capex > 0.0)
        .map(|r| r.month.clone())
        .or_else(|| (!c.first_month.is_empty()).then(|| c.first_month.clone()))
}

/// Which cumulative classes an incremental category adds to: PDP adds to 1P, 2P and 3P; PROB to 2P and 3P.
fn targets(category: &str) -> &'static [&'static str] {
    match class_of(category) {
        "1P" => &["1P", "2P", "3P"],
        "2P" => &["2P", "3P"],
        "3P" => &["3P"],
        "1C" => &["1C", "2C", "3C"],
        "2C" => &["2C", "3C"],
        "3C" => &["3C"],
        "1U" => &["1U", "2U", "3U"],
        "2U" => &["2U", "3U"],
        _ => &["3U"],
    }
}

pub fn classify(
    inputs: &[ClassifyInput<'_>],
    opts: &ClassifyOpts,
) -> EResult<ClassificationReport> {
    if !super::is_month(&opts.as_of) {
        return Err(Refused::new(
            "bad_as_of",
            "The effective date must be a month, YYYY-MM.",
        ));
    }
    let sec = opts.mode == ReportingMode::Sec;
    let mut findings: Vec<Finding> = Vec::new();
    let mut excluded: Vec<String> = Vec::new();
    let mut lines: BTreeMap<&'static str, ClassLine> = LABELS
        .iter()
        .map(|(k, _)| {
            (
                *k,
                ClassLine {
                    class: k.to_string(),
                    label: label(k),
                    disclosure: Disclosure::Required,
                    cases: 0,
                    net_oil: 0.0,
                    net_gas: 0.0,
                    net_ngl: 0.0,
                    net_boe: 0.0,
                    pv10: 0.0,
                    undiscounted_cf: 0.0,
                    risked_boe: 0.0,
                    risked_pv10: 0.0,
                },
            )
        })
        .collect();
    let mut cats: BTreeMap<String, CategoryLine> = BTreeMap::new();

    if sec && opts.deck_basis != DeckBasis::SecAverage {
        findings.push(Finding {
            code: "sec_price_basis".into(),
            severity: Severity::Warning,
            case_id: None,
            message:
                "SEC reserves are priced at the twelve-month average of first-day-of-month prices \
                      (Rule 4-10(a)(22)(v)). This run used another deck."
                    .into(),
        });
    }
    if sec && opts.costs_escalated {
        findings.push(Finding {
            code: "sec_cost_escalation".into(),
            severity: Severity::Warning,
            case_id: None,
            message: "SEC reserves hold costs at current levels. This run escalated them.".into(),
        });
    }

    for input in inputs {
        let c = input.case;
        let m = &input.meta;
        check_chance(m.chance_of_development, "chance of development", &c.id)?;
        check_chance(m.chance_of_discovery, "chance of discovery", &c.id)?;
        // Cases carry the canonical code (`normalize_category` maps vendor spellings at import), so anything
        // else is refused rather than landing silently in 3P.
        if !super::RESOURCE_CATEGORIES.contains(&c.category.as_str()) {
            return Err(Refused::new(
                "unknown_category",
                format!(
                    "Case {}: category {} is not in the SPE-PRMS tree.",
                    c.id, c.category
                ),
            ));
        }
        let rc = resource_class(&c.category);

        if sec && rc != "reserves" {
            excluded.push(c.id.clone());
            findings.push(Finding {
                code: "sec_resources_not_disclosed".into(),
                severity: Severity::Excluded,
                case_id: Some(c.id.clone()),
                message: format!(
                    "{}: SEC filings may not disclose resources other than reserves, so this {} case is left out.",
                    c.name, rc
                ),
            });
            continue;
        }
        if sec && c.category == "PUD" {
            let booked = m.booked_month.clone().unwrap_or_else(|| opts.as_of.clone());
            let dev = m.development_month.clone().or_else(|| development_month(c));
            if let Some(dev) = dev {
                let limit = add_months(&booked, 60);
                if month_index(&limit, &dev) > 0 {
                    excluded.push(c.id.clone());
                    findings.push(Finding {
                        code: "sec_pud_five_year".into(),
                        severity: Severity::Excluded,
                        case_id: Some(c.id.clone()),
                        message: format!(
                            "{}: development starts {dev}, more than five years after booking in {booked}. \
                             Under Rule 4-10(a)(31)(ii) it is not proved undeveloped and is left out of 1P.",
                            c.name
                        ),
                    });
                    continue;
                }
            }
            if m.booked_month.is_none() {
                findings.push(Finding {
                    code: "sec_pud_booking_assumed".into(),
                    severity: Severity::Info,
                    case_id: Some(c.id.clone()),
                    message: format!(
                        "{}: no booking month given, so the five-year clock starts at the effective date.",
                        c.name
                    ),
                });
            }
        }

        let chance = chance_of_commerciality(&c.category, m);
        if !sec && rc != "reserves" && chance.is_none() {
            findings.push(Finding {
                code: "prms_unrisked".into(),
                severity: Severity::Info,
                case_id: Some(c.id.clone()),
                message: format!(
                    "{}: no chance of {} set, so the risked figures leave this case out.",
                    c.name,
                    if rc == "contingent" {
                        "development"
                    } else {
                        "discovery"
                    }
                ),
            });
        }
        let ch = chance.unwrap_or(0.0);
        let boe = c.net.boe;
        let pv10 = c.pv10();
        for t in targets(&c.category) {
            let l = lines.get_mut(t).expect("every class has a line");
            l.cases += 1;
            l.net_oil += c.net.oil;
            l.net_gas += c.net.gas;
            l.net_ngl += c.net.ngl;
            l.net_boe += boe;
            l.pv10 += pv10;
            l.undiscounted_cf += c.net_cf;
            l.risked_boe += boe * ch;
            l.risked_pv10 += pv10 * ch;
        }
        let cl = cats
            .entry(c.category.clone())
            .or_insert_with(|| CategoryLine {
                category: c.category.clone(),
                class: class_of(&c.category).to_string(),
                resource_class: rc.to_string(),
                ..CategoryLine::default()
            });
        cl.cases += 1;
        cl.net_boe += boe;
        cl.pv10 += pv10;
        cl.risked_boe += boe * ch;
        cl.risked_pv10 += pv10 * ch;
    }

    let take = |keys: [&str; 3]| keys.iter().map(|k| lines[k].clone()).collect::<Vec<_>>();
    let mut sections = vec![ClassSection {
        resource_class: "reserves".into(),
        disclosure: Disclosure::Required,
        lines: take(["1P", "2P", "3P"]),
    }];
    if sec {
        // Item 1202(a)(2): proved must be disclosed; probable and possible may be.
        for l in &mut sections[0].lines[1..] {
            l.disclosure = Disclosure::Optional;
            l.label.push_str(" (optional disclosure)");
        }
    } else {
        sections.push(ClassSection {
            resource_class: "contingent".into(),
            disclosure: Disclosure::Required,
            lines: take(["1C", "2C", "3C"]),
        });
        sections.push(ClassSection {
            resource_class: "prospective".into(),
            disclosure: Disclosure::Required,
            lines: take(["1U", "2U", "3U"]),
        });
    }
    let order = |c: &str| {
        super::RESOURCE_CATEGORIES
            .iter()
            .position(|k| *k == c)
            .unwrap_or(99)
    };
    let mut by_category: Vec<CategoryLine> = cats.into_values().collect();
    by_category.sort_by_key(|l| order(&l.category));
    Ok(ClassificationReport {
        mode: opts.mode,
        as_of: opts.as_of.clone(),
        sections,
        by_category,
        findings,
        excluded,
    })
}

// ---------- the dashboard ----------

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Kpi {
    pub key: String,
    pub label: String,
    pub value: f64,
    /// boe, usd or count.
    pub unit: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct YearByClass {
    pub year: String,
    /// Net BOE produced that year by each incremental category that counts in the mode.
    pub boe: BTreeMap<String, f64>,
    pub net_cf: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TopCase {
    pub id: String,
    pub name: String,
    pub category: String,
    pub net_boe: f64,
    pub pv10: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Dashboard {
    pub mode: ReportingMode,
    pub as_of: String,
    pub kpis: Vec<Kpi>,
    pub report: ClassificationReport,
    pub annual: Vec<YearByClass>,
    pub top_cases: Vec<TopCase>,
}

/// Everything the dashboard screen draws, from one call.
pub fn dashboard(inputs: &[ClassifyInput<'_>], opts: &ClassifyOpts) -> EResult<Dashboard> {
    let report = classify(inputs, opts)?;
    let boe_gas = opts.boe_gas.unwrap_or(DEFAULT_KNOBS.boe_gas);
    let line = |class: &str| {
        report
            .sections
            .iter()
            .flat_map(|s| &s.lines)
            .find(|l| l.class == class)
            .map_or((0.0, 0.0, 0.0), |l| (l.net_boe, l.pv10, l.risked_boe))
    };
    let kpi = |key: &str, label: &str, value: f64, unit: &str| Kpi {
        key: key.into(),
        label: label.into(),
        value,
        unit: unit.into(),
    };
    let (p1, p2, p3) = (line("1P"), line("2P"), line("3P"));
    let mut kpis = vec![
        kpi("1p_boe", "Proved (1P) net reserves", p1.0, "boe"),
        kpi("1p_pv10", "Proved (1P) PV10", p1.1, "usd"),
        kpi("2p_boe", "2P net reserves", p2.0, "boe"),
        kpi("2p_pv10", "2P PV10", p2.1, "usd"),
        kpi("3p_boe", "3P net reserves", p3.0, "boe"),
        kpi("3p_pv10", "3P PV10", p3.1, "usd"),
    ];
    if opts.mode == ReportingMode::Prms {
        let (c2, u2) = (line("2C"), line("2U"));
        kpis.push(kpi("2c_boe", "Contingent best (2C)", c2.0, "boe"));
        kpis.push(kpi("2c_risked_boe", "2C risked", c2.2, "boe"));
        kpis.push(kpi(
            "2u_risked_boe",
            "Prospective best (2U) risked",
            u2.2,
            "boe",
        ));
    }
    let counted: Vec<&ClassifyInput<'_>> = inputs
        .iter()
        .filter(|i| !report.excluded.contains(&i.case.id))
        .collect();
    kpis.push(kpi("cases", "Cases", counted.len() as f64, "count"));

    let mut annual: BTreeMap<String, YearByClass> = BTreeMap::new();
    for i in &counted {
        for r in &i.case.rows {
            let y = r.month[..4].to_string();
            let a = annual.entry(y.clone()).or_insert_with(|| YearByClass {
                year: y,
                ..YearByClass::default()
            });
            *a.boe.entry(i.case.category.clone()).or_insert(0.0) +=
                r.net_oil + r.net_ngl + r.net_gas / boe_gas;
            a.net_cf += r.net_cf;
        }
    }
    let mut top: Vec<TopCase> = counted
        .iter()
        .map(|i| TopCase {
            id: i.case.id.clone(),
            name: i.case.name.clone(),
            category: i.case.category.clone(),
            net_boe: i.case.net.boe,
            pv10: i.case.pv10(),
        })
        .collect();
    top.sort_by(|a, b| b.pv10.total_cmp(&a.pv10));
    top.truncate(10);
    Ok(Dashboard {
        mode: opts.mode,
        as_of: opts.as_of.clone(),
        kpis,
        report,
        annual: annual.into_values().collect(),
        top_cases: top,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{EconRow, Gross};
    use super::*;

    fn case(id: &str, cat: &str, boe: f64, pv10: f64, capex_month: Option<&str>) -> CaseEcon {
        let mut rows = vec![EconRow {
            month: "2027-01".into(),
            net_oil: boe,
            net_cf: pv10,
            ..EconRow::default()
        }];
        if let Some(m) = capex_month {
            rows.insert(
                0,
                EconRow {
                    month: m.into(),
                    capex: 1.0e6,
                    ..EconRow::default()
                },
            );
        }
        CaseEcon {
            id: id.into(),
            name: id.into(),
            category: cat.into(),
            first_month: "2027-01".into(),
            net: Gross {
                oil: boe,
                boe,
                ..Gross::default()
            },
            net_cf: pv10,
            pv: [(10, pv10)].into_iter().collect(),
            rows,
            ..CaseEcon::default()
        }
    }
    fn opts(mode: ReportingMode) -> ClassifyOpts {
        ClassifyOpts {
            mode,
            as_of: "2026-12".into(),
            deck_basis: DeckBasis::SecAverage,
            costs_escalated: false,
            boe_gas: None,
        }
    }
    fn inp(c: &CaseEcon, meta: CaseClassMeta) -> ClassifyInput<'_> {
        ClassifyInput { case: c, meta }
    }
    fn line<'a>(r: &'a ClassificationReport, class: &str) -> &'a ClassLine {
        r.sections
            .iter()
            .flat_map(|s| &s.lines)
            .find(|l| l.class == class)
            .unwrap()
    }
    fn book() -> Vec<CaseEcon> {
        vec![
            case("a", "PDP", 100.0, 1000.0, None),
            case("b", "PUD", 50.0, 400.0, Some("2028-06")),
            case("c", "PROB", 30.0, 200.0, None),
            case("d", "POSS", 10.0, 50.0, None),
            case("e", "C1", 80.0, 300.0, None),
            case("f", "C2", 40.0, 100.0, None),
            case("g", "U2", 500.0, 900.0, None),
        ]
    }

    #[test]
    fn prms_classes_are_cumulative_within_each_class_and_never_cross() {
        let b = book();
        let meta = |pd: Option<f64>, pg: Option<f64>| CaseClassMeta {
            chance_of_development: pd,
            chance_of_discovery: pg,
            ..CaseClassMeta::default()
        };
        let ins: Vec<_> = b
            .iter()
            .map(|c| match c.category.as_str() {
                "C1" | "C2" => inp(c, meta(Some(0.5), None)),
                "U2" => inp(c, meta(Some(0.8), Some(0.25))),
                _ => inp(c, CaseClassMeta::default()),
            })
            .collect();
        let r = classify(&ins, &opts(ReportingMode::Prms)).unwrap();
        assert_eq!(line(&r, "1P").net_boe, 150.0);
        assert_eq!(line(&r, "2P").net_boe, 180.0);
        assert_eq!(line(&r, "3P").net_boe, 190.0);
        assert_eq!(line(&r, "3P").pv10, 1650.0);
        assert_eq!(line(&r, "1C").net_boe, 80.0);
        assert_eq!(line(&r, "2C").net_boe, 120.0);
        assert_eq!(line(&r, "2C").risked_boe, 60.0);
        assert_eq!(line(&r, "1U").net_boe, 0.0);
        assert_eq!(line(&r, "2U").net_boe, 500.0);
        assert_eq!(line(&r, "2U").risked_boe, 100.0);
        // Reserves are never risked.
        assert_eq!(line(&r, "1P").risked_boe, 150.0);
        assert!(r.excluded.is_empty());
        assert_eq!(r.sections.len(), 3);
        let cats: Vec<&str> = r.by_category.iter().map(|l| l.category.as_str()).collect();
        assert_eq!(cats, ["PDP", "PUD", "PROB", "POSS", "C1", "C2", "U2"]);
    }

    #[test]
    fn sec_reports_reserves_only_and_marks_probable_and_possible_optional() {
        let b = book();
        let ins: Vec<_> = b.iter().map(|c| inp(c, CaseClassMeta::default())).collect();
        let r = classify(&ins, &opts(ReportingMode::Sec)).unwrap();
        assert_eq!(r.sections.len(), 1);
        assert_eq!(line(&r, "1P").disclosure, Disclosure::Required);
        assert_eq!(line(&r, "2P").disclosure, Disclosure::Optional);
        assert_eq!(line(&r, "1P").net_boe, 150.0);
        assert_eq!(r.excluded, ["e", "f", "g"]);
        assert!(
            r.findings
                .iter()
                .any(|f| f.code == "sec_pud_booking_assumed")
        );
    }

    #[test]
    fn sec_drops_a_pud_developed_more_than_five_years_after_booking() {
        let late = case("late", "PUD", 50.0, 400.0, Some("2032-01"));
        let edge = case("edge", "PUD", 20.0, 100.0, Some("2031-12"));
        let meta = CaseClassMeta {
            booked_month: Some("2026-12".into()),
            ..CaseClassMeta::default()
        };
        let ins = vec![inp(&late, meta.clone()), inp(&edge, meta.clone())];
        let r = classify(&ins, &opts(ReportingMode::Sec)).unwrap();
        assert_eq!(r.excluded, ["late"]);
        assert_eq!(line(&r, "1P").net_boe, 20.0);
        // PRMS has no five-year rule: both count.
        let p = classify(&ins, &opts(ReportingMode::Prms)).unwrap();
        assert_eq!(line(&p, "1P").net_boe, 70.0);
    }

    #[test]
    fn sec_flags_a_forward_deck_and_escalated_costs() {
        let b = book();
        let ins: Vec<_> = b.iter().map(|c| inp(c, CaseClassMeta::default())).collect();
        let mut o = opts(ReportingMode::Sec);
        o.deck_basis = DeckBasis::Forecast;
        o.costs_escalated = true;
        let r = classify(&ins, &o).unwrap();
        assert!(r.findings.iter().any(|f| f.code == "sec_price_basis"));
        assert!(r.findings.iter().any(|f| f.code == "sec_cost_escalation"));
        let p = classify(
            &ins,
            &ClassifyOpts {
                mode: ReportingMode::Prms,
                ..o
            },
        )
        .unwrap();
        assert!(!p.findings.iter().any(|f| f.code.starts_with("sec_")));
    }

    #[test]
    fn bad_chances_and_unknown_categories_are_refused() {
        let c = case("x", "C1", 1.0, 1.0, None);
        let meta = CaseClassMeta {
            chance_of_development: Some(1.5),
            ..CaseClassMeta::default()
        };
        let e = classify(&[inp(&c, meta)], &opts(ReportingMode::Prms)).unwrap_err();
        assert_eq!(e.code, "chance_out_of_range");
        let u = case("y", "Proved Undeveloped", 1.0, 1.0, None);
        let e = classify(
            &[inp(&u, CaseClassMeta::default())],
            &opts(ReportingMode::Prms),
        )
        .unwrap_err();
        assert_eq!(e.code, "unknown_category");
    }

    #[test]
    fn unrisked_resources_are_flagged_and_count_zero_when_risked() {
        let c = case("x", "C2", 10.0, 5.0, None);
        let r = classify(
            &[inp(&c, CaseClassMeta::default())],
            &opts(ReportingMode::Prms),
        )
        .unwrap();
        assert_eq!(line(&r, "2C").net_boe, 10.0);
        assert_eq!(line(&r, "2C").risked_boe, 0.0);
        assert!(r.findings.iter().any(|f| f.code == "prms_unrisked"));
    }

    #[test]
    fn the_dashboard_carries_kpis_years_and_top_cases_in_the_mode() {
        let b = book();
        let ins: Vec<_> = b.iter().map(|c| inp(c, CaseClassMeta::default())).collect();
        let d = dashboard(&ins, &opts(ReportingMode::Prms)).unwrap();
        let k = |key: &str| d.kpis.iter().find(|k| k.key == key).unwrap().value;
        assert_eq!(k("1p_boe"), 150.0);
        assert_eq!(k("2c_boe"), 120.0);
        assert_eq!(k("cases"), 7.0);
        assert_eq!(d.top_cases[0].id, "a");
        assert_eq!(
            d.annual.iter().find(|y| y.year == "2027").unwrap().boe["U2"],
            500.0
        );
        let s = dashboard(&ins, &opts(ReportingMode::Sec)).unwrap();
        assert!(s.kpis.iter().all(|k| !k.key.starts_with("2c")));
        assert_eq!(s.kpis.iter().find(|k| k.key == "cases").unwrap().value, 4.0);
        assert!(
            serde_json::to_string(&s)
                .unwrap()
                .contains("\"mode\":\"sec\"")
        );
    }

    #[test]
    fn vendor_spellings_of_resource_categories_normalise() {
        use super::super::normalize_category;
        assert_eq!(normalize_category("2C"), Some("C2"));
        assert_eq!(normalize_category("Contingent High"), Some("C3"));
        assert_eq!(normalize_category("1U"), Some("U1"));
        assert_eq!(normalize_category("prospective best"), Some("U2"));
        assert_eq!(class_of("C3"), "3C");
        assert_eq!(resource_class("U1"), "prospective");
    }
}
