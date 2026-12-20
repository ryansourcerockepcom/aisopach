//! Inbox reading and the export files (rulings 66, 67): `applications/app/src/engine/parse.ts` is its spec.
//! CSV and TSV are parsed here. Spreadsheets, Word files and the rest of "drop everything" are read by the
//! `intake` crate, which hands its row grids to `analyze_rows`; this module stays free of file formats.
//! Files are data; nothing is executed.

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use regex_lite::Regex;
use serde::{Deserialize, Serialize};

use super::{
    ArpsParams, CaseEcon, CaseEconInput, EResult, Refused, SegKind, StreamModel, Trigger, arps_of,
    effective_annual_decline, fixed, group_int, js_string, normalize_category, rate_in_segment,
    stream_rate,
};

pub const REFUSAL_HEADING: &str = "Company analysis. Not a reserve estimate.";

// ---------- CSV ----------

pub fn parse_csv(text: &str, delimiter: Option<u8>) -> Vec<Vec<String>> {
    let t = text.strip_prefix('\u{feff}').unwrap_or(text);
    let first = t.split('\n').next().unwrap_or("");
    let d = delimiter.unwrap_or_else(|| {
        if first.split('\t').count() > 2 {
            b'\t'
        } else if first.split(';').count() > 2 && first.split(',').count() < 2 {
            b';'
        } else {
            b','
        }
    });
    let b = t.as_bytes();
    let take = |cell: &mut Vec<u8>| String::from_utf8_lossy(&std::mem::take(cell)).into_owned();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell: Vec<u8> = Vec::new();
    let mut q = false;
    let mut i = 0;
    while i < b.len() {
        let ch = b[i];
        if q {
            if ch == b'"' {
                if b.get(i + 1) == Some(&b'"') {
                    cell.push(b'"');
                    i += 1;
                } else {
                    q = false;
                }
            } else {
                cell.push(ch);
            }
            i += 1;
            continue;
        }
        if ch == b'"' {
            q = true;
        } else if ch == d {
            row.push(take(&mut cell));
        } else if ch == b'\n' || ch == b'\r' {
            if ch == b'\r' && b.get(i + 1) == Some(&b'\n') {
                i += 1;
            }
            row.push(take(&mut cell));
            rows.push(std::mem::take(&mut row));
        } else {
            cell.push(ch);
        }
        i += 1;
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(take(&mut cell));
        rows.push(row);
    }
    rows.retain(|r| r.iter().any(|c| !c.trim().is_empty()));
    rows
}

// ---------- column detection ----------

pub const FIELD_LABEL: [(&str, &str); 31] = [
    ("api", "API / UWI"),
    ("well", "Well name"),
    ("lease", "Lease / property"),
    ("lease_no", "Lease number"),
    ("operator", "Operator"),
    ("month", "Production month / date"),
    ("oil", "Oil (bbl)"),
    ("gas", "Gas (mcf)"),
    ("water", "Water (bbl)"),
    ("ngl", "NGL (bbl)"),
    ("days", "Days on"),
    ("loe", "LOE ($)"),
    ("gross_rev", "Gross revenue ($)"),
    ("oil_rev", "Oil revenue ($)"),
    ("gas_rev", "Gas revenue ($)"),
    ("ngl_rev", "NGL revenue ($)"),
    ("taxes", "Production taxes ($)"),
    ("net", "Net ($)"),
    ("capex", "Capex ($)"),
    ("product", "Product (long layout)"),
    ("volume", "Volume (long layout)"),
    ("value", "Value ($, long layout)"),
    ("description", "Line description"),
    ("amount", "Amount ($)"),
    ("lat", "Latitude"),
    ("lon", "Longitude"),
    ("county", "County"),
    ("state", "State"),
    ("wi", "Working interest"),
    ("nri", "Net revenue interest"),
    ("category", "Reserve category"),
];
pub type Mapping = BTreeMap<String, usize>;

struct Syn {
    field: &'static str,
    re: Regex,
    /// regex-lite has no look-ahead: the match counts only if none of these follow it.
    not_after: &'static [&'static str],
}
fn syn(field: &'static str, pattern: &str) -> Syn {
    Syn {
        field,
        re: Regex::new(&format!("(?i){pattern}")).expect("a valid column pattern"),
        not_after: &[],
    }
}
fn syn_not(field: &'static str, pattern: &str, not_after: &'static [&'static str]) -> Syn {
    Syn {
        not_after,
        ..syn(field, pattern)
    }
}
impl Syn {
    fn test(&self, h: &str) -> bool {
        if self.not_after.is_empty() {
            return self.re.is_match(h);
        }
        let lower = h.to_lowercase();
        self.re.find_iter(&lower).any(|m| {
            !self
                .not_after
                .iter()
                .any(|n| lower[m.start()..].contains(n))
        })
    }
}
static SYN: LazyLock<Vec<Syn>> = LazyLock::new(|| {
    vec![
        syn(
            "api",
            r"^(api|uwi|api\s*(#|no|number|10|12|14)|api_?num|well\s*api)$",
        ),
        syn("api", r"\bapi\b"),
        syn("api", r"\buwi\b"),
        syn(
            "lease_no",
            r"lease\s*(no|#|number|id|code)|propnum|prop\s*num|property\s*(no|#|id|code)|case\s*(id|no)",
        ),
        syn("well", r"^(well|well\s*name|wellname|well_name|name)$"),
        syn("well", r"well\s*name|case\s*name|wellname"),
        syn(
            "lease",
            r"^(lease|lease\s*name|property|property\s*name|unit|prospect|case)$",
        ),
        syn("lease", r"lease\s*name|property\s*name|lease"),
        syn("operator", r"operator|oper\b"),
        syn(
            "month",
            r"^(p_?date|prod\s*(month|date|period|dt)|production\s*(month|date|period)|month|date|period|yyyymm|prod_?mo|sales\s*(month|date)|service\s*(month|date)|accounting\s*(month|period))$",
        ),
        syn(
            "month",
            r"prod\w*\s*(month|date|period)|\bmonth\b|\bdate\b|period",
        ),
        syn(
            "oil",
            r"^(oil|oil\s*\(?bbls?\)?|oil\s*prod\w*|oil\s*vol\w*|crude|gross\s*oil|net\s*oil|oil_?bbl|bbls?)$",
        ),
        syn_not("oil", r"\boil\b", &["price", "rev", "$", "value", "sales"]),
        syn(
            "gas",
            r"^(gas|gas\s*\(?mcf\)?|gas\s*prod\w*|gas\s*vol\w*|gross\s*gas|net\s*gas|gas_?mcf|mcf)$",
        ),
        syn_not(
            "gas",
            r"\bgas\b",
            &["price", "rev", "$", "value", "sales", "lift"],
        ),
        syn("water", r"\b(water|wtr|bw|bbls?\s*water)\b"),
        syn("ngl", r"\bngls?\b|plant\s*products?"),
        syn("days", r"days\s*(on|prod\w*)?|\bdays\b"),
        syn(
            "loe",
            r"\b(loe|lease\s*operating|operating\s*(expense|cost)s?|opex|lifting\s*cost|lease\s*op\w*)\b",
        ),
        syn(
            "oil_rev",
            r"\b(oil|crude|cond\w*)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b|\b(rev\w*|value|sales|income)\b.*\boil\b",
        ),
        syn(
            "gas_rev",
            r"\b(gas|resid\w*|casinghead)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b|\b(rev\w*|value|sales|income)\b.*\bgas\b",
        ),
        syn(
            "ngl_rev",
            r"\b(ngls?|plant\s*products?|liquids?)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b",
        ),
        syn(
            "gross_rev",
            r"gross\s*(rev\w*|value|sales|amount|\$)|\brevenue\b|sales\s*value|gross\s*proceeds",
        ),
        syn(
            "taxes",
            r"\b(sev\w*|production|ad\s*val\w*|severance)?\s*tax(es)?\b",
        ),
        syn(
            "net",
            r"net\s*(rev\w*|value|amount|check|proceeds|\$)|check\s*amount|owner\s*net|net\s*to\s*owner",
        ),
        syn(
            "capex",
            r"capex|capital|drilling|workover|afe|completion\s*cost|intangible|tangible",
        ),
        syn(
            "product",
            r"^(product|prod|commodity|product\s*code|prod\s*code|type)$",
        ),
        syn(
            "volume",
            r"^(volume|vol|quantity|qty|units|owner\s*volume|gross\s*volume|net\s*volume)$",
        ),
        syn(
            "value",
            r"^(value|amount|owner\s*value|net\s*value|gross\s*value|dollars|\$)$",
        ),
        syn(
            "category",
            r"reserve\s*(cat|class)|res[_\s]?cat|^(category|class)$|reserves?\s*category",
        ),
        syn(
            "description",
            r"descr\w*|line\s*item|expense\s*(type|category)|account\s*(name|desc)|category|memo|detail",
        ),
        syn(
            "amount",
            r"^(amount|amt|total|charge|expense|cost|dollars)$",
        ),
        syn("lat", r"^(lat|latitude|surf\w*\s*lat\w*|lat_?deg)$"),
        syn("lat", r"latitude|\blat\b"),
        syn(
            "lon",
            r"^(lon|long|longitude|surf\w*\s*lon\w*|lon_?deg|lng)$",
        ),
        syn("lon", r"longitude|\blong?\b"),
        syn("county", r"county"),
        syn("state", r"^state$|state\s*(code|name)"),
        syn("wi", r"^(wi|working\s*interest|w\.i\.)$"),
        syn(
            "nri",
            r"^(nri|net\s*revenue\s*interest|n\.r\.i\.|royalty\s*interest|decimal\s*interest|owner\s*decimal)$",
        ),
    ]
});
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Layout {
    Wide,
    LongProduct,
    LongDescription,
    #[default]
    Unknown,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DetectResult {
    pub header_row: usize,
    pub headers: Vec<String>,
    pub mapping: Mapping,
    pub layout: Layout,
    pub confidence: f64,
    pub signature: String,
    pub notes: Vec<String>,
}
const NUMERIC_FIELDS: [&str; 17] = [
    "oil",
    "gas",
    "water",
    "ngl",
    "loe",
    "gross_rev",
    "taxes",
    "net",
    "capex",
    "amount",
    "volume",
    "value",
    "days",
    "lat",
    "lon",
    "wi",
    "nri",
];
fn only_figure_chars(s: &str) -> bool {
    !s.is_empty()
        && s.chars().all(|c| {
            c.is_ascii_digit()
                || c.is_whitespace()
                || matches!(c, '-' | '.' | ',' | '$' | '%' | '(' | ')')
        })
}
pub fn detect_columns(rows: &[Vec<String>]) -> DetectResult {
    let mut best = DetectResult {
        headers: rows.first().cloned().unwrap_or_default(),
        ..DetectResult::default()
    };
    for r in 0..rows.len().min(30) {
        let hdr: Vec<String> = rows[r].iter().map(|h| h.trim().to_string()).collect();
        if hdr
            .iter()
            .filter(|h| !h.is_empty() && !only_figure_chars(h))
            .count()
            < 2
        {
            continue;
        }
        let mut mapping = Mapping::new();
        let mut taken: Vec<usize> = Vec::new();
        for s in SYN.iter() {
            if mapping.contains_key(s.field) {
                continue;
            }
            let found = hdr
                .iter()
                .enumerate()
                .find(|(i, h)| !h.is_empty() && !taken.contains(i) && s.test(h))
                .map(|(i, _)| i);
            if let Some(idx) = found {
                mapping.insert(s.field.to_string(), idx);
                taken.push(idx);
            }
        }
        let data = &rows[(r + 1).min(rows.len())..(r + 12).min(rows.len())];
        let numeric = |i: usize| -> bool {
            data.iter().any(|d| d.get(i).is_some_and(|v| !v.is_empty()))
                && data.iter().all(|d| match d.get(i) {
                    None => true,
                    Some(v) => v.is_empty() || only_figure_chars(v),
                })
        };
        for f in NUMERIC_FIELDS {
            if let Some(i) = mapping.get(f).copied()
                && !numeric(i)
            {
                mapping.remove(f);
            }
        }
        let has = |m: &Mapping, f: &str| m.contains_key(f);
        if has(&mapping, "description")
            && !has(&mapping, "amount")
            && has(&mapping, "value")
            && !has(&mapping, "product")
            && let Some(v) = mapping.remove("value")
        {
            mapping.insert("amount".to_string(), v);
        }
        let has_key = ["api", "well", "lease", "lease_no"]
            .iter()
            .any(|f| has(&mapping, f));
        let has_month = mapping.get("month").is_some_and(|c| {
            data.iter()
                .any(|d| d.get(*c).is_some_and(|v| parse_month(v).is_some()))
        });
        let mut layout = Layout::Unknown;
        let mut conf: f64 = 0.0;
        if has_month
            && ["oil", "gas", "loe", "gross_rev", "net"]
                .iter()
                .any(|f| has(&mapping, f))
        {
            layout = Layout::Wide;
            conf = 0.6
                + if has_key { 0.2 } else { 0.0 }
                + if has(&mapping, "oil") && has(&mapping, "gas") {
                    0.1
                } else {
                    0.0
                }
                + if has(&mapping, "loe") { 0.1 } else { 0.0 };
        } else if has_month
            && has(&mapping, "product")
            && (has(&mapping, "volume") || has(&mapping, "value"))
        {
            layout = Layout::LongProduct;
            conf = 0.7 + if has_key { 0.2 } else { 0.0 };
        } else if has_month && has(&mapping, "description") && has(&mapping, "amount") {
            layout = Layout::LongDescription;
            conf = 0.65 + if has_key { 0.2 } else { 0.0 };
        } else if has_key && (has(&mapping, "lat") || has(&mapping, "wi")) {
            layout = Layout::Wide;
            conf = 0.4;
        }
        let mut notes = Vec::new();
        if !has_key {
            notes.push(
                "No API / well / lease column found — rows will attach to the case chosen at import time."
                    .to_string(),
            );
        }
        if !has_month {
            notes.push("No production month column recognised.".to_string());
        }
        let signature = hdr
            .iter()
            .filter(|h| !h.is_empty())
            .map(|h| {
                h.to_lowercase()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .collect::<Vec<_>>()
            .join("|");
        let res = DetectResult {
            header_row: r,
            headers: hdr,
            mapping,
            layout,
            confidence: conf.min(1.0),
            signature,
            notes,
        };
        if res.confidence > best.confidence {
            best = res;
        }
        if best.confidence >= 0.9 {
            break;
        }
    }
    best
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
/// Days from 1899-12-30, the spreadsheet epoch, to an ISO date.
fn excel_serial_to_iso(n: f64) -> String {
    // Howard Hinnant's civil-from-days; 1899-12-30 is day -25569 from 1970-01-01.
    let z = n.floor() as i64 - 25_569 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y}-{m:02}-{d:02}")
}
static RE_SERIAL: LazyLock<Regex> = LazyLock::new(|| re(r"^\d{5}(\.\d+)?$"));
static RE_YMD: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?(?:[T\s].*)?$"));
static RE_MDY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$"));
static RE_MY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[-/.](\d{4})$"));
static RE_MDY2: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$"));
static RE_YYYYMM: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4})(\d{2})$"));
static RE_NAME_Y: LazyLock<Regex> =
    LazyLock::new(|| re(r"^([A-Za-z]{3})[A-Za-z]*[-\s/']*(\d{2}|\d{4})$"));
static RE_D_NAME_Y: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$"));
// The reference's last resort is JavaScript's `new Date(s)`, which has no port. This is the one form it
// accepts that the patterns above do not: "January 15, 2024". Listed in the hand-over.
static RE_NAME_D_Y: LazyLock<Regex> =
    LazyLock::new(|| re(r"^([A-Za-z]{3})[A-Za-z]*\.?\s+\d{1,2},?\s+(\d{4})$"));
fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid month pattern")
}
fn pad2(s: &str) -> String {
    format!("{s:0>2}")
}
fn name_month(name: &str, year: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let mi = MONTHS.iter().position(|m| *m == lower)?;
    let y = if year.len() == 2 {
        format!("20{year}")
    } else {
        year.to_string()
    };
    Some(format!("{y}-{:02}", mi + 1))
}
pub fn parse_month(v: &str) -> Option<String> {
    let mut s = v.trim().to_string();
    if s.is_empty() {
        return None;
    }
    if RE_SERIAL.is_match(&s)
        && let Ok(n) = s.parse::<f64>()
        && n > 20000.0
        && n < 80000.0
    {
        s = excel_serial_to_iso(n);
    }
    if let Some(m) = RE_YMD.captures(&s) {
        return Some(format!("{}-{}", &m[1], pad2(&m[2])));
    }
    if let Some(m) = RE_MDY.captures(&s) {
        return Some(format!("{}-{}", &m[3], pad2(&m[1])));
    }
    if let Some(m) = RE_MY.captures(&s) {
        return Some(format!("{}-{}", &m[2], pad2(&m[1])));
    }
    if let Some(m) = RE_MDY2.captures(&s) {
        return Some(format!("20{}-{}", &m[3], pad2(&m[1])));
    }
    if let Some(m) = RE_YYYYMM.captures(&s) {
        return Some(format!("{}-{}", &m[1], &m[2]));
    }
    if let Some(m) = RE_NAME_Y.captures(&s)
        && let Some(out) = name_month(&m[1], &m[2])
    {
        return Some(out);
    }
    if let Some(m) = RE_D_NAME_Y.captures(&s)
        && let Some(out) = name_month(&m[2], &m[3])
    {
        return Some(out);
    }
    if let Some(m) = RE_NAME_D_Y.captures(&s)
        && m[2].parse::<i32>().is_ok_and(|y| y > 1950)
        && let Some(out) = name_month(&m[1], &m[2])
    {
        return Some(out);
    }
    None
}
pub fn num(v: &str) -> f64 {
    let s = v.trim();
    if s.is_empty() || s == "-" || s == "—" {
        return 0.0;
    }
    let neg = (s.starts_with('(') && s.ends_with(')')) || s.starts_with('-');
    let digits: String = s
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    if digits.is_empty() {
        return 0.0;
    }
    match digits.parse::<f64>() {
        Ok(n) if n.is_finite() => {
            if neg {
                -n
            } else {
                n
            }
        }
        _ => 0.0,
    }
}
pub fn clean_api(v: &str) -> String {
    let s: String = v.chars().filter(char::is_ascii_digit).collect();
    if s.len() >= 10 {
        s[..14.min(s.len())].to_string()
    } else if s.len() >= 8 {
        s
    } else {
        String::new()
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RecKey {
    pub api: String,
    pub well: String,
    pub lease: String,
    pub lease_no: String,
    pub operator: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub county: Option<String>,
    pub state: Option<String>,
    pub wi: Option<f64>,
    pub nri: Option<f64>,
    pub category: Option<String>,
}
impl RecKey {
    /// `Object.assign(e, {...k, ...truthy fields of e})`.
    fn merge_from(&mut self, k: &RecKey) {
        fn text(e: &mut String, k: &str) {
            if e.is_empty() {
                *e = k.to_string();
            }
        }
        fn opt_f(e: &mut Option<f64>, k: Option<f64>) {
            if !e.is_some_and(|v| v != 0.0) {
                *e = k;
            }
        }
        fn opt_s(e: &mut Option<String>, k: &Option<String>) {
            if !e.as_deref().is_some_and(|v| !v.is_empty()) {
                e.clone_from(k);
            }
        }
        text(&mut self.api, &k.api);
        text(&mut self.well, &k.well);
        text(&mut self.lease, &k.lease);
        text(&mut self.lease_no, &k.lease_no);
        text(&mut self.operator, &k.operator);
        opt_f(&mut self.lat, k.lat);
        opt_f(&mut self.lon, k.lon);
        opt_s(&mut self.county, &k.county);
        opt_s(&mut self.state, &k.state);
        opt_f(&mut self.wi, k.wi);
        opt_f(&mut self.nri, k.nri);
        opt_s(&mut self.category, &k.category);
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProdRec {
    pub key: RecKey,
    pub month: String,
    pub oil: f64,
    pub gas: f64,
    pub water: f64,
    pub ngl: f64,
    pub days: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CostRec {
    pub api: String,
    pub well: String,
    pub lease: String,
    pub lease_no: String,
    pub operator: String,
    pub month: String,
    pub loe: f64,
    pub gross_rev: f64,
    pub taxes: f64,
    pub net: f64,
    pub capex: f64,
    pub oil_rev: f64,
    pub gas_rev: f64,
    pub ngl_rev: f64,
    pub other_rev: f64,
    pub oil_vol: f64,
    pub gas_vol: f64,
    pub ngl_vol: f64,
    pub description: Option<String>,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Extracted {
    pub production: Vec<ProdRec>,
    pub costs: Vec<CostRec>,
    pub keys: Vec<RecKey>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineClass {
    Loe,
    Taxes,
    OilRev,
    GasRev,
    NglRev,
    GrossRev,
    Capex,
    Skip,
}
static RE_TAX: LazyLock<Regex> =
    LazyLock::new(|| re(r"sever|ad val|production tax|conservation|gpt|excise|tax"));
static RE_CAPEX: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"capex|capital|afe|workover|drill|complet|frac|recomplet|plug|abandon|p&a|tangible|intangible|facilit",
    )
});
static RE_LOE: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"loe|lease op|operating|pumper|chemical|electric|power|compress|repair|maint|saltwater|swd|disposal|haul|treat|supervision|overhead|copas|insurance|road|rental|contract labor|supplies|fuel|gauge|well service|expense",
    )
});
static RE_NGL: LazyLock<Regex> =
    LazyLock::new(|| re(r"\bngls?\b|plant\s*products?|plant\s*liquids?"));
static RE_OIL: LazyLock<Regex> = LazyLock::new(|| re(r"\boil\b|crude|condensate"));
static RE_GAS: LazyLock<Regex> = LazyLock::new(|| re(r"\bgas\b|casinghead|residue"));
static RE_REV: LazyLock<Regex> = LazyLock::new(|| re(r"revenue|sales|proceeds"));
static RE_TOTAL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)total|subtotal|grand"));
fn classify_line(desc: &str) -> LineClass {
    let d = desc.to_lowercase();
    if RE_TAX.is_match(&d) {
        LineClass::Taxes
    } else if RE_CAPEX.is_match(&d) {
        LineClass::Capex
    } else if RE_LOE.is_match(&d) {
        LineClass::Loe
    } else if RE_NGL.is_match(&d) {
        LineClass::NglRev
    } else if RE_OIL.is_match(&d) {
        LineClass::OilRev
    } else if RE_GAS.is_match(&d) {
        LineClass::GasRev
    } else if RE_REV.is_match(&d) {
        LineClass::GrossRev
    } else {
        LineClass::Skip
    }
}
fn any_of(s: &str, words: &[&str]) -> bool {
    words.iter().any(|w| s.contains(w))
}
fn dedupe_id(api: &str, well: &str, lease_no: &str, lease: &str, month: &str) -> String {
    format!("{api}|{well}|{lease_no}|{lease}|{month}")
}
pub fn extract(rows: &[Vec<String>], det: &DetectResult) -> Extracted {
    let m = &det.mapping;
    let has = |f: &str| m.contains_key(f);
    let get = |r: &[String], f: &str| -> String {
        m.get(f)
            .and_then(|i| r.get(*i))
            .map_or_else(String::new, |s| s.trim().to_string())
    };
    let pct = |s: &str| {
        let n = num(s);
        if n > 1.0 { n / 100.0 } else { n }
    };
    let non_empty = |s: String| if s.is_empty() { None } else { Some(s) };
    let mut production: Vec<ProdRec> = Vec::new();
    let mut costs: Vec<CostRec> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut keys: Vec<(String, RecKey)> = Vec::new();
    for r in rows.iter().skip(det.header_row + 1) {
        if r.iter().all(|c| c.trim().is_empty()) {
            continue;
        }
        let joined = r.join(" ");
        let head: String = joined.chars().take(40).collect();
        if RE_TOTAL.is_match(&head) && get(r, "month").is_empty() {
            continue;
        }
        let month = parse_month(&get(r, "month"));
        let nonzero = |n: f64| if n != 0.0 { Some(n) } else { None };
        let k = RecKey {
            api: clean_api(&get(r, "api")),
            well: get(r, "well"),
            lease: get(r, "lease"),
            lease_no: get(r, "lease_no"),
            operator: get(r, "operator"),
            lat: if has("lat") {
                nonzero(num(&get(r, "lat")))
            } else {
                None
            },
            lon: if has("lon") {
                nonzero(num(&get(r, "lon")))
            } else {
                None
            },
            county: non_empty(get(r, "county")),
            state: non_empty(get(r, "state")),
            wi: if has("wi") {
                Some(pct(&get(r, "wi")))
            } else {
                None
            },
            nri: if has("nri") {
                Some(pct(&get(r, "nri")))
            } else {
                None
            },
            category: non_empty(get(r, "category")),
        };
        let id = [&k.api, &k.well, &k.lease_no, &k.lease]
            .iter()
            .find(|s| !s.is_empty())
            .map_or("_".to_string(), |s| (*s).clone());
        match keys.iter_mut().find(|(x, _)| *x == id) {
            Some((_, e)) => e.merge_from(&k),
            None => keys.push((id, k.clone())),
        }
        let Some(month) = month else {
            if has("lat") || has("wi") {
                continue;
            }
            warnings.push(format!(
                "Row skipped (no month): {}",
                r.iter().take(4).cloned().collect::<Vec<_>>().join(" | ")
            ));
            continue;
        };
        let base_cost = || CostRec {
            api: k.api.clone(),
            well: k.well.clone(),
            lease: k.lease.clone(),
            lease_no: k.lease_no.clone(),
            operator: k.operator.clone(),
            month: month.clone(),
            ..CostRec::default()
        };
        let bare_key = || RecKey {
            api: k.api.clone(),
            well: k.well.clone(),
            lease: k.lease.clone(),
            lease_no: k.lease_no.clone(),
            operator: k.operator.clone(),
            ..RecKey::default()
        };
        match det.layout {
            Layout::Wide => {
                if has("oil") || has("gas") || has("water") {
                    production.push(ProdRec {
                        key: k.clone(),
                        month: month.clone(),
                        oil: num(&get(r, "oil")),
                        gas: num(&get(r, "gas")),
                        water: num(&get(r, "water")),
                        ngl: num(&get(r, "ngl")),
                        days: num(&get(r, "days")),
                    });
                }
                let has_money = [
                    "loe",
                    "gross_rev",
                    "oil_rev",
                    "gas_rev",
                    "ngl_rev",
                    "taxes",
                    "net",
                    "capex",
                ]
                .iter()
                .any(|f| has(f));
                if has_money {
                    let oil_rev = num(&get(r, "oil_rev"));
                    let gas_rev = num(&get(r, "gas_rev"));
                    let ngl_rev = num(&get(r, "ngl_rev"));
                    let stated = num(&get(r, "gross_rev"));
                    let gross_rev = if stated != 0.0 {
                        stated
                    } else {
                        oil_rev + gas_rev + ngl_rev
                    };
                    costs.push(CostRec {
                        loe: num(&get(r, "loe")),
                        gross_rev,
                        oil_rev,
                        gas_rev,
                        ngl_rev,
                        other_rev: (gross_rev - oil_rev - gas_rev - ngl_rev).max(0.0),
                        oil_vol: num(&get(r, "oil")),
                        gas_vol: num(&get(r, "gas")),
                        ngl_vol: num(&get(r, "ngl")),
                        taxes: num(&get(r, "taxes")),
                        net: num(&get(r, "net")),
                        capex: num(&get(r, "capex")),
                        ..base_cost()
                    });
                }
            }
            Layout::LongProduct => {
                let p = get(r, "product").to_lowercase();
                let vol = num(&get(r, "volume"));
                let val = num(&get(r, "value"));
                let mut rec = ProdRec {
                    key: bare_key(),
                    month: month.clone(),
                    ..ProdRec::default()
                };
                if any_of(&p, &["oil", "crude", "cond"]) {
                    rec.oil = vol;
                } else if any_of(&p, &["gas", "mcf", "resid"]) {
                    rec.gas = vol;
                } else if any_of(&p, &["ngl", "plant", "liquid"]) {
                    rec.ngl = vol;
                } else if any_of(&p, &["water", "wtr"]) {
                    rec.water = vol;
                } else if any_of(&p, &["loe", "expense", "opex", "operating"]) {
                    costs.push(CostRec {
                        loe: val.abs(),
                        description: Some(p),
                        ..base_cost()
                    });
                    continue;
                } else if p.contains("tax") {
                    costs.push(CostRec {
                        taxes: val.abs(),
                        description: Some(p),
                        ..base_cost()
                    });
                    continue;
                }
                if vol != 0.0 {
                    production.push(rec.clone());
                }
                if val != 0.0 && (rec.oil != 0.0 || rec.gas != 0.0 || rec.ngl != 0.0) {
                    let of = |x: f64| if x != 0.0 { val } else { 0.0 };
                    costs.push(CostRec {
                        gross_rev: val,
                        oil_rev: of(rec.oil),
                        gas_rev: of(rec.gas),
                        ngl_rev: of(rec.ngl),
                        oil_vol: rec.oil,
                        gas_vol: rec.gas,
                        ngl_vol: rec.ngl,
                        description: Some(p),
                        ..base_cost()
                    });
                }
            }
            Layout::LongDescription => {
                let desc = get(r, "description");
                let amt = num(&get(r, "amount"));
                let cls = classify_line(&desc);
                if cls == LineClass::Skip || amt == 0.0 {
                    continue;
                }
                let a = amt.abs();
                let is_rev = matches!(
                    cls,
                    LineClass::OilRev | LineClass::GasRev | LineClass::NglRev | LineClass::GrossRev
                );
                let of = |c: LineClass| if cls == c { a } else { 0.0 };
                costs.push(CostRec {
                    loe: of(LineClass::Loe),
                    taxes: of(LineClass::Taxes),
                    capex: of(LineClass::Capex),
                    gross_rev: if is_rev { a } else { 0.0 },
                    oil_rev: of(LineClass::OilRev),
                    gas_rev: of(LineClass::GasRev),
                    ngl_rev: of(LineClass::NglRev),
                    other_rev: of(LineClass::GrossRev),
                    oil_vol: num(&get(r, "oil")),
                    gas_vol: num(&get(r, "gas")),
                    description: Some(desc),
                    ..base_cost()
                });
                if has("oil") || has("gas") {
                    production.push(ProdRec {
                        key: bare_key(),
                        month: month.clone(),
                        oil: num(&get(r, "oil")),
                        gas: num(&get(r, "gas")),
                        water: num(&get(r, "water")),
                        ngl: 0.0,
                        days: num(&get(r, "days")),
                    });
                }
            }
            Layout::Unknown => {}
        }
    }
    let mut prod_at: HashMap<String, usize> = HashMap::new();
    let mut prod_out: Vec<ProdRec> = Vec::new();
    for x in production {
        let id = dedupe_id(
            &x.key.api,
            &x.key.well,
            &x.key.lease_no,
            &x.key.lease,
            &x.month,
        );
        match prod_at.get(&id) {
            Some(i) => {
                let e = &mut prod_out[*i];
                e.oil += x.oil;
                e.gas += x.gas;
                e.water += x.water;
                e.ngl += x.ngl;
                e.days += x.days;
            }
            None => {
                prod_at.insert(id, prod_out.len());
                prod_out.push(x);
            }
        }
    }
    let mut cost_at: HashMap<String, usize> = HashMap::new();
    let mut cost_out: Vec<CostRec> = Vec::new();
    for x in costs {
        let id = dedupe_id(&x.api, &x.well, &x.lease_no, &x.lease, &x.month);
        match cost_at.get(&id) {
            Some(i) => {
                let e = &mut cost_out[*i];
                e.loe += x.loe;
                e.gross_rev += x.gross_rev;
                e.oil_rev += x.oil_rev;
                e.gas_rev += x.gas_rev;
                e.ngl_rev += x.ngl_rev;
                e.other_rev += x.other_rev;
                e.oil_vol += x.oil_vol;
                e.gas_vol += x.gas_vol;
                e.ngl_vol += x.ngl_vol;
                e.taxes += x.taxes;
                e.net += x.net;
                e.capex += x.capex;
            }
            None => {
                cost_at.insert(id, cost_out.len());
                cost_out.push(x);
            }
        }
    }
    warnings.truncate(50);
    Extracted {
        production: prod_out,
        costs: cost_out,
        keys: keys.into_iter().map(|(_, k)| k).collect(),
        warnings,
    }
}
static RE_V_CASE: LazyLock<Regex> = LazyLock::new(|| re(r"case\s*name|econ\s*id"));
static RE_V_EL: LazyLock<Regex> =
    LazyLock::new(|| re(r"owner\s*(decimal|volume|value)|check\s*(no|number)"));
static RE_V_JIB: LazyLock<Regex> = LazyLock::new(|| re(r"afe|jib|joint"));
pub fn vendor_hint(headers: &[String]) -> Option<&'static str> {
    let h: Vec<String> = headers.iter().map(|x| x.to_lowercase()).collect();
    if h.iter().any(|x| x == "propnum" || x == "p_date") {
        return Some("ARIES");
    }
    if h.iter().any(|x| RE_V_CASE.is_match(x)) {
        return Some("Case table");
    }
    if h.iter().any(|x| RE_V_EL.is_match(x)) {
        return Some("EnergyLink / revenue statement");
    }
    if h.iter().any(|x| RE_V_JIB.is_match(x)) {
        return Some("JIB");
    }
    None
}

// ---------- the inbox's decisions (ruling 66) ----------

pub const READY_CONFIDENCE: f64 = 0.85;
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportStatus {
    #[default]
    Pending,
    Ready,
    NeedsMapping,
    Failed,
    Ignored,
    Applied,
}
#[derive(Clone, Debug, Default)]
pub struct Analyzed {
    pub status: ImportStatus,
    pub det: Option<DetectResult>,
    pub vendor: Option<&'static str>,
    pub rows: Vec<Vec<String>>,
    pub extracted: Option<Extracted>,
    pub reason: Option<String>,
}
#[derive(Clone, Copy, Debug)]
pub struct ImportLimits {
    pub max_rows: i64,
    pub max_bytes: i64,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remembered {
    pub mapping: Mapping,
    pub layout: Layout,
    pub header_row: usize,
}
fn failed(reason: String) -> Analyzed {
    Analyzed {
        status: ImportStatus::Failed,
        reason: Some(reason),
        ..Analyzed::default()
    }
}
/// Over the row or byte limit is refused whole, never truncated (ruling 66, defect 27).
pub fn analyze_text(
    text: &str,
    limits: ImportLimits,
    remembered: &dyn Fn(&str) -> Option<Remembered>,
) -> Analyzed {
    let bytes = text.len() as i64;
    if bytes > limits.max_bytes {
        return failed(format!(
            "The file is {} bytes, over the limit of {}. Refused whole.",
            group_int(bytes),
            group_int(limits.max_bytes)
        ));
    }
    analyze_rows(parse_csv(text, None), limits, remembered)
}
/// The same as `analyze_text` for a grid that is already rows: a spreadsheet sheet read by the intake crate.
/// The caller has already applied the byte limit to the file.
pub fn analyze_rows(
    rows: Vec<Vec<String>>,
    limits: ImportLimits,
    remembered: &dyn Fn(&str) -> Option<Remembered>,
) -> Analyzed {
    if rows.len() as i64 > limits.max_rows {
        return failed(format!(
            "The file has {} rows, over the limit of {}. Refused whole, not truncated.",
            group_int(rows.len() as i64),
            group_int(limits.max_rows)
        ));
    }
    if rows.is_empty() {
        return failed("The file has no rows.".to_string());
    }
    let mut det = detect_columns(&rows);
    if let Some(known) = remembered(&det.signature) {
        det.mapping = known.mapping;
        det.layout = known.layout;
        det.header_row = known.header_row;
        det.confidence = 1.0;
        det.notes
            .push("Mapping remembered from this file layout.".to_string());
    }
    let ready = det.confidence >= READY_CONFIDENCE && det.layout != Layout::Unknown;
    Analyzed {
        status: if ready {
            ImportStatus::Ready
        } else {
            ImportStatus::NeedsMapping
        },
        vendor: vendor_hint(&det.headers),
        extracted: if ready {
            Some(extract(&rows, &det))
        } else {
            None
        },
        det: Some(det),
        rows,
        reason: None,
    }
}
/// A case as the matcher sees it.
pub struct MatchCase<'a> {
    pub id: &'a str,
    pub api: Option<&'a str>,
    pub lease_no: Option<&'a str>,
    pub name: &'a str,
}
/// Ruling 66: match by API, then lease number, then name.
pub fn match_case<'a, 'b>(
    api: &str,
    lease_no: &str,
    well: &str,
    lease: &str,
    cases: &'b [MatchCase<'a>],
) -> Option<&'b MatchCase<'a>> {
    if !api.is_empty()
        && let Some(m) = cases
            .iter()
            .find(|c| c.api.is_some_and(|x| !x.is_empty() && clean_api(x) == api))
    {
        return Some(m);
    }
    if !lease_no.is_empty()
        && let Some(m) = cases.iter().find(|c| c.lease_no == Some(lease_no))
    {
        return Some(m);
    }
    let name = if well.is_empty() { lease } else { well }.to_lowercase();
    if !name.is_empty() {
        return cases.iter().find(|c| c.name.to_lowercase() == name);
    }
    None
}
/// Ruling 66, defect 27: a new case with no NRI is unusable with a warning, and a missing category needs a choice.
pub fn new_case_problems(k: &RecKey, chosen_category: Option<&str>) -> Vec<String> {
    let who = [&k.well, &k.lease, &k.api]
        .iter()
        .find(|s| !s.is_empty())
        .map_or(String::new(), |s| (*s).clone());
    let mut out = Vec::new();
    if !k.nri.is_some_and(|n| n > 0.0) {
        out.push(format!(
            "{who}: no NRI in the file, so the new case is unusable until one is entered."
        ));
    }
    let chosen = chosen_category.or(k.category.as_deref()).unwrap_or("");
    if normalize_category(chosen).is_none() {
        out.push(format!(
            "{who}: the reserve category \"{}\" is missing or not recognised, and needs a choice.",
            k.category.as_deref().unwrap_or("")
        ));
    }
    out
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ThirdPartyForecast {
    pub name: String,
    pub qi_oil: f64,
    pub di_oil: f64,
    pub b_oil: f64,
    pub dmin_oil: f64,
    pub flattened: bool,
}
/// The third party's forecast parameters from a flat case table in ruling 67's form, marked as theirs.
pub fn read_third_party_forecast(rows: &[Vec<String>]) -> EResult<Vec<ThirdPartyForecast>> {
    let h: Vec<&str> = rows
        .first()
        .map(|r| r.iter().map(|x| x.trim()).collect())
        .unwrap_or_default();
    let col = |n: &str| h.iter().position(|x| *x == n);
    if col("Case Name").is_none() || col("Oil Qi (bbl/d)").is_none() {
        return Err(Refused::new(
            "not_a_forecast_table",
            "This is not a forecast table in the form the export writes.",
        ));
    }
    let cell = |r: &[String], n: &str| -> String {
        col(n).and_then(|i| r.get(i)).cloned().unwrap_or_default()
    };
    Ok(rows
        .iter()
        .skip(1)
        .map(|r| ThirdPartyForecast {
            name: cell(r, "Case Name"),
            qi_oil: num(&cell(r, "Oil Qi (bbl/d)")),
            di_oil: num(&cell(r, "Oil Di Nominal")),
            b_oil: num(&cell(r, "Oil b")),
            dmin_oil: num(&cell(r, "Oil Dmin (%/yr)")) / 100.0,
            flattened: cell(r, "FLATTENED") == "Y",
        })
        .collect())
}

// ---------- exports (ruling 67) ----------

#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Num(f64),
    Text(String),
}
impl From<&str> for Cell {
    fn from(s: &str) -> Self {
        Cell::Text(s.to_string())
    }
}
impl From<&String> for Cell {
    fn from(s: &String) -> Self {
        Cell::Text(s.clone())
    }
}
/// Ruling 67, defect 28: a text cell beginning =, +, -, @ is escaped; a negative number stays a number.
pub fn csv_cell(v: &Cell) -> String {
    match v {
        Cell::Num(n) => {
            if n.is_finite() {
                js_string(*n)
            } else {
                String::new()
            }
        }
        Cell::Text(s) => {
            let mut s = s.clone();
            if s.starts_with(['=', '+', '-', '@']) {
                s = format!("'{s}");
            }
            if s.contains(['"', ',', '\r', '\n']) {
                format!("\"{}\"", s.replace('"', "\"\""))
            } else {
                s
            }
        }
    }
}
pub fn csv_row(vals: &[Cell]) -> String {
    vals.iter().map(csv_cell).collect::<Vec<_>>().join(",")
}
fn texts(vals: &[&str]) -> String {
    csv_row(&vals.iter().map(|v| Cell::from(*v)).collect::<Vec<_>>())
}
/// `n(v, d)` in a CSV cell.
fn cn(v: f64, d: usize) -> Cell {
    if v.is_finite() {
        Cell::Num(fixed(v, d))
    } else {
        Cell::Text(String::new())
    }
}
/// `n(v, d)` inside a template string.
fn sn(v: f64, d: usize) -> String {
    if v.is_finite() {
        js_string(fixed(v, d))
    } else {
        String::new()
    }
}
fn mm_yyyy(m: &str) -> String {
    format!("{}/{}", m.get(5..7).unwrap_or(""), m.get(..4).unwrap_or(""))
}
#[derive(Clone, Debug, Default)]
pub struct ExportCase {
    pub propnum: String,
    pub name: String,
    pub lease: String,
    pub api: String,
    pub state: String,
    pub county: String,
    pub basin: String,
    pub category: String,
    pub interest: String,
    pub input: CaseEconInput,
    pub econ: CaseEcon,
}
fn flattened(c: &ExportCase) -> bool {
    c.input.forecast.oil.is_segmented()
        || c.input.forecast.gas.is_segmented()
        || c.input
            .ownership
            .as_ref()
            .is_some_and(|o| o.steps.len() > 1)
}
const ARIES_MONTHLY_CAP: f64 = 600.0;
fn aries_de(p: &ArpsParams, rate: f64) -> String {
    let at = ArpsParams { qi: rate, ..*p };
    sn(effective_annual_decline(&at, 0.0) * 100.0, 2)
}
/// The decline over the next year from the forecast start, not from first production: the line starts at today's rate.
fn aries_de_now(p: &ArpsParams, tf: f64) -> String {
    sn(effective_annual_decline(p, tf) * 100.0, 2)
}
fn aries_lines(kw: &str, s: &StreamModel, t: i32, unit: &str) -> Vec<String> {
    let tf = f64::from(t) + 0.5;
    // Ruling 67, defect 28: segments leave as sequential forecast lines, never as their last Arps.
    if let StreamModel::Seg(seg) = s
        && !seg.segments.is_empty()
    {
        let mut carry = stream_rate(s, tf);
        return seg
            .segments
            .iter()
            .flat_map(|x| {
                let qi = x.qi.unwrap_or(carry);
                let life = match x.months {
                    Some(m) if m != 0.0 => format!("{} MO", js_string(m)),
                    _ => "LIFE".to_string(),
                };
                carry = x.q_end.unwrap_or(qi);
                // ARIES has no line for a stretched exponential, a Duong curve or a typed table: they leave as
                // one flat line a month for their length (at most 50 years).
                if matches!(x.kind, SegKind::Sedm | SegKind::Duong | SegKind::Table) {
                    #[allow(clippy::cast_precision_loss)]
                    let own = x.months.unwrap_or(match (&x.kind, x.rates.as_deref()) {
                        (SegKind::Table, Some(r)) if !r.is_empty() => r.len() as f64,
                        _ => ARIES_MONTHLY_CAP,
                    });
                    let len = own.min(ARIES_MONTHLY_CAP);
                    let mut lines = Vec::new();
                    let mut k = 0.0;
                    while k < len {
                        lines.push(format!(
                            "{kw} {} X {unit} 1 MO FLAT 0",
                            sn(rate_in_segment(x, qi, k + 0.5), 3)
                        ));
                        k += 1.0;
                    }
                    carry = rate_in_segment(x, qi, len);
                    return lines;
                }
                vec![match x.kind {
                    SegKind::Flat => format!("{kw} {} X {unit} {life} FLAT 0", sn(qi, 3)),
                    SegKind::Ramp => format!(
                        "{kw} {} {} {unit} {life} LIN",
                        sn(qi, 3),
                        sn(x.q_end.unwrap_or(qi), 3)
                    ),
                    SegKind::Linear => format!(
                        "{kw} {} X {unit} {life} LIN {}",
                        sn(qi, 3),
                        sn(x.slope.unwrap_or(0.0), 3)
                    ),
                    SegKind::Arps => {
                        let a = ArpsParams {
                            qi,
                            di: x.di.unwrap_or(0.3),
                            b: x.b.unwrap_or(0.8),
                            dmin: x.dmin.unwrap_or(0.06),
                            form: x.form,
                        };
                        format!(
                            "{kw} {} X {unit} {life} B/{} {} EXP {}",
                            sn(qi, 3),
                            sn(a.b, 2),
                            aries_de(&a, qi),
                            sn(a.dmin * 100.0, 2)
                        )
                    }
                    SegKind::Sedm | SegKind::Duong | SegKind::Table => unreachable!(),
                }]
            })
            .collect();
    }
    let rate = stream_rate(s, tf);
    if rate <= 0.0 {
        return Vec::new();
    }
    let p = arps_of(Some(s)).p;
    vec![if p.b == 0.0 {
        format!(
            "{kw} {} X {unit} TO LIFE EXP {}",
            sn(rate, 3),
            aries_de_now(&p, tf)
        )
    } else {
        format!(
            "{kw} {} X {unit} TO LIFE B/{} {} EXP {}",
            sn(rate, 3),
            sn(p.b, 2),
            aries_de_now(&p, tf),
            sn(p.dmin * 100.0, 2)
        )
    }]
}
pub struct AriesFiles {
    pub property: String,
    pub economic: String,
    pub readme: String,
}
pub fn aries_export(cases: &[ExportCase], as_of: &str, deck: &str) -> AriesFiles {
    let mut prop = vec![
        REFUSAL_HEADING.to_string(),
        texts(&[
            "PROPNUM",
            "PROPNAME",
            "LEASE",
            "API",
            "STATE",
            "COUNTY",
            "BASIN",
            "RSV_CAT",
            "INTEREST",
            "WI",
            "NRI",
            "START",
            "PV10_COMPANY_ANALYSIS",
        ]),
    ];
    let mut econ = vec![
        REFUSAL_HEADING.to_string(),
        texts(&[
            "PROPNUM",
            "SECTION",
            "SEQUENCE",
            "QUALIFIER",
            "KEYWORD",
            "EXPRESSION",
        ]),
    ];
    for c in cases {
        let m = &c.input.market;
        let start = &c.econ.first_month;
        prop.push(csv_row(&[
            (&c.propnum).into(),
            (&c.name).into(),
            (&c.lease).into(),
            (&c.api).into(),
            (&c.state).into(),
            (&c.county).into(),
            (&c.basin).into(),
            (&c.category).into(),
            (&c.interest).into(),
            cn(c.input.wi, 6),
            cn(c.input.nri, 6),
            Cell::Text(mm_yyyy(start)),
            cn(c.econ.pv10(), 0),
        ]));
        let mut seq = 0.0;
        let mut line = |section: f64, keyword: &str, expr: String| {
            seq += 1.0;
            econ.push(csv_row(&[
                (&c.propnum).into(),
                Cell::Num(section),
                Cell::Num(seq),
                "FME".into(),
                keyword.into(),
                Cell::Text(expr),
            ]));
        };
        line(2.0, "START", mm_yyyy(start));
        let t = c.input.forecast.t_start;
        for (kw, s, unit) in [
            ("OIL", &c.input.forecast.oil, "B/D"),
            ("GAS", &c.input.forecast.gas, "M/D"),
        ] {
            for l in aries_lines(kw, s, t, unit) {
                line(2.0, kw, l[4..].to_string());
            }
        }
        if m.ngl_yield_bbl_per_mmcf > 0.0 {
            line(
                2.0,
                "NGL/GAS",
                format!(
                    "{} X B/M TO LIFE FLAT",
                    sn(m.ngl_yield_bbl_per_mmcf / 1000.0, 4)
                ),
            );
        }
        line(
            4.0,
            "PRI/OIL",
            format!("{} X $/B TO LIFE PC 0", sn(m.oil_diff, 2)),
        );
        line(
            4.0,
            "PAJ/GAS",
            format!("{} X $/M TO LIFE PC 0", sn(m.gas_diff, 2)),
        );
        line(
            4.0,
            "BTU",
            format!("{} X FRAC TO LIFE FLAT", sn(m.btu_factor, 3)),
        );
        // Ruling 67, defect 28: every ownership step leaves as a dated NET line.
        let simple = super::simple_ownership(c.input.wi, c.input.nri);
        let steps = match &c.input.ownership {
            Some(o) if !o.steps.is_empty() => &o.steps,
            _ => &simple.steps,
        };
        for s in steps {
            if s.trigger == Trigger::LeaseEnd {
                let when = s
                    .month
                    .as_deref()
                    .filter(|m| !m.is_empty())
                    .map_or("AD".to_string(), mm_yyyy);
                line(5.0, "NET", format!("0 0 X FRAC {when} LEASE END"));
                continue;
            }
            let when = match (s.trigger, s.month.as_deref().filter(|m| !m.is_empty())) {
                (Trigger::Start, _) => "TO LIFE".to_string(),
                (Trigger::Month, Some(mo)) => format!("{} TO LIFE", mm_yyyy(mo)),
                _ => format!(
                    "AFTER PAYOUT {}",
                    c.econ
                        .reversion_month
                        .as_deref()
                        .map_or(String::new(), mm_yyyy)
                )
                .trim()
                .to_string(),
            };
            line(
                5.0,
                "NET",
                format!(
                    "{} {} X FRAC {when}",
                    sn(s.wi, 6),
                    sn(s.nri.unwrap_or(c.input.nri), 6)
                ),
            );
        }
        let esc = sn(c.input.cost_esc_pct.unwrap_or(0.0) * 100.0, 2);
        line(
            6.0,
            "STX/OIL",
            format!("{} X % TO LIFE", sn(m.sev_tax_oil_pct * 100.0, 3)),
        );
        line(
            6.0,
            "STX/GAS",
            format!("{} X % TO LIFE", sn(m.sev_tax_gas_pct * 100.0, 3)),
        );
        if m.ad_val_pct != 0.0 {
            line(
                6.0,
                "ATX",
                format!("{} X % TO LIFE", sn(m.ad_val_pct * 100.0, 3)),
            );
        }
        if c.input.loe_fixed != 0.0 {
            line(
                6.0,
                "OPC/T",
                format!("{} X $/M TO LIFE PC {esc}", sn(c.input.loe_fixed, 2)),
            );
        }
        if c.input.loe_var_boe != 0.0 {
            line(
                6.0,
                "OPC/BOE",
                format!("{} X $/B TO LIFE PC {esc}", sn(c.input.loe_var_boe, 3)),
            );
        }
        if c.input.overhead_per_month != 0.0 {
            line(
                6.0,
                "OPC/OH",
                format!(
                    "{} X $/M TO LIFE PC {esc}",
                    sn(c.input.overhead_per_month, 2)
                ),
            );
        }
        for k in &c.input.capex {
            line(
                8.0,
                "INV",
                format!(
                    "{} X M$ {} {}",
                    sn(k.usd / 1000.0, 3),
                    mm_yyyy(&k.month),
                    k.note.as_deref().unwrap_or("")
                )
                .trim()
                .to_string(),
            );
        }
        if c.input.aro_usd != 0.0 {
            line(
                9.0,
                "ABAN",
                format!("{} X M$ TO LIFE", sn(c.input.aro_usd / 1000.0, 3)),
            );
        }
    }
    let readme = [
        REFUSAL_HEADING.to_string(),
        String::new(),
        format!(
            "Reserves workbench export for ARIES, as of {as_of}, deck {deck}, {} cases.",
            cases.len()
        ),
        "AC_PROPERTY.csv: one row per case (PROPNUM is the API number where one exists).".to_string(),
        "AC_ECONOMIC.csv: keyword lines by section (2 production, 4 pricing, 5 ownership, 6 expense, 8 investment, 9 abandonment).".to_string(),
        "Segments are sequential forecast lines and ownership steps are dated NET lines.".to_string(),
        "Load the price deck separately. Check the first case against the engineer's ARIES version before a bulk load.".to_string(),
    ]
    .join("\n");
    AriesFiles {
        property: prop.join("\r\n"),
        economic: econ.join("\r\n"),
        readme,
    }
}
pub struct CaseTableFiles {
    pub table: String,
    pub readme: String,
}
pub fn case_table_export(cases: &[ExportCase]) -> CaseTableFiles {
    let mut lines = vec![
        REFUSAL_HEADING.to_string(),
        texts(&[
            "Case Name",
            "Lease",
            "API",
            "State",
            "County",
            "Basin",
            "Reserve Category",
            "Interest Type",
            "WI",
            "NRI",
            "Forecast Start",
            "Oil Qi (bbl/d)",
            "Oil Di Nominal",
            "Oil b",
            "Oil Dmin (%/yr)",
            "Gas Qi (mcf/d)",
            "Gas Di Nominal",
            "Gas b",
            "Gas Dmin (%/yr)",
            "Oil Diff ($/bbl)",
            "Gas Diff ($/MMBtu)",
            "BTU Factor",
            "Fixed LOE ($/mo)",
            "Variable LOE ($/BOE)",
            "Overhead ($/mo)",
            "Capex Total ($)",
            "ARO ($)",
            "PV10_COMPANY_ANALYSIS",
            "FLATTENED",
        ]),
    ];
    let mut flat = 0;
    for c in cases {
        let t = f64::from(c.input.forecast.t_start) + 0.5;
        let o = arps_of(Some(&c.input.forecast.oil)).p;
        let g = arps_of(Some(&c.input.forecast.gas)).p;
        let f = flattened(c);
        if f {
            flat += 1;
        }
        lines.push(csv_row(&[
            (&c.name).into(),
            (&c.lease).into(),
            (&c.api).into(),
            (&c.state).into(),
            (&c.county).into(),
            (&c.basin).into(),
            (&c.category).into(),
            (&c.interest).into(),
            cn(c.input.wi, 6),
            cn(c.input.nri, 6),
            (&c.econ.first_month).into(),
            cn(stream_rate(&c.input.forecast.oil, t), 3),
            cn(o.di, 4),
            cn(o.b, 3),
            cn(o.dmin * 100.0, 2),
            cn(stream_rate(&c.input.forecast.gas, t), 2),
            cn(g.di, 4),
            cn(g.b, 3),
            cn(g.dmin * 100.0, 2),
            cn(c.input.market.oil_diff, 2),
            cn(c.input.market.gas_diff, 2),
            cn(c.input.market.btu_factor, 3),
            cn(c.input.loe_fixed, 2),
            cn(c.input.loe_var_boe, 3),
            cn(c.input.overhead_per_month, 2),
            cn(c.input.capex.iter().map(|k| k.usd).sum(), 0),
            cn(c.input.aro_usd, 0),
            cn(c.econ.pv10(), 0),
            if f { "Y".into() } else { "N".into() },
        ]));
    }
    let readme = [
        REFUSAL_HEADING.to_string(),
        String::new(),
        format!("Reserves workbench case table export, {} cases.", cases.len()),
        if flat > 0 {
            format!(
                "WARNING: {flat} case(s) have segments or ownership steps this flat table cannot hold. They export their current stream and interest with FLATTENED = Y. Use the ARIES export for those."
            )
        } else {
            "No case was flattened.".to_string()
        },
    ]
    .join("\n");
    CaseTableFiles {
        table: lines.join("\r\n"),
        readme,
    }
}
/// A plain CSV of a report's cases.
pub fn report_csv(cases: &[ExportCase]) -> String {
    let mut out = vec![
        REFUSAL_HEADING.to_string(),
        texts(&[
            "Case",
            "Lease",
            "Category",
            "Net oil (bbl)",
            "Net gas (mcf)",
            "Net BOE",
            "Net cash ($)",
            "PV10_COMPANY_ANALYSIS",
            "After-tax PV-10 ($)",
        ]),
    ];
    for c in cases {
        out.push(csv_row(&[
            (&c.name).into(),
            (&c.lease).into(),
            (&c.category).into(),
            cn(c.econ.net.oil, 1),
            cn(c.econ.net.gas, 1),
            cn(c.econ.net.boe, 1),
            cn(c.econ.net_cf, 2),
            cn(c.econ.pv10(), 2),
            cn(c.econ.at_pv10(), 2),
        ]));
    }
    out.join("\r\n")
}
