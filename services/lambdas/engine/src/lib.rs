//! The AIsopach Forecast engine, lifted from Fifth Meridian's reserves workbench (whose ruling numbers the
//! comments keep): pure, no AWS, no clock, no I/O. It reproduces `applications/app/src/engine/engine.ts`,
//! which is its spec, and `fixtures/golden.json` pins the two together. Floats are allowed here: anything
//! that leaves the engine for storage or the wire is rounded by the service that stores it.

// `max` then `min` turns a NaN into the lower bound, as the spec does; `clamp` would pass it on.
#![allow(clippy::manual_clamp)]

pub mod analysis;
pub mod classification;
pub mod crown;
pub mod parse;
pub mod shapes;

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

pub const ENGINE_VERSION: &str = "reserves-engine/1";

/// Anything the rulings say to refuse. The handler turns it into the contract's refusal.
#[derive(Clone, Debug, PartialEq)]
pub struct Refused {
    pub code: String,
    pub message: String,
}
impl Refused {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Refused {
            code: code.to_string(),
            message: message.into(),
        }
    }
}
impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
pub type EResult<T> = Result<T, Refused>;

// ---------- number formatting the spec depends on ----------

/// JavaScript's `Math.round`: halves go up, not away from zero.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}
/// JavaScript's `toFixed`: an exact tie picks the larger magnitude, where Rust's formatter goes to even.
pub fn js_to_fixed(x: f64, places: usize) -> String {
    let scale = 10f64.powi(places as i32);
    let scaled = x.abs() * scale;
    let tie = scaled.is_finite() && (scaled - scaled.floor()) == 0.5 && scaled / scale == x.abs();
    let out = if tie {
        let n = (scaled.floor() + 1.0) / scale;
        format!("{:.*}", places, if x < 0.0 { -n } else { n })
    } else {
        format!("{x:.places$}")
    };
    // JavaScript drops the sign when the result is zero only for -0 itself; "-0.00" from a small
    // negative stays as JavaScript prints it.
    if x == 0.0 { out.replace('-', "") } else { out }
}
/// `Number(x.toFixed(places))`.
pub fn fixed(x: f64, places: usize) -> f64 {
    js_to_fixed(x, places).parse().unwrap_or(0.0)
}
/// `String(x)` for the plain range this module produces.
pub fn js_string(x: f64) -> String {
    if x == 0.0 {
        return "0".to_string();
    }
    format!("{x}")
}
/// `String(Number(x.toFixed(places)))`, the wire's decimal string.
pub fn dec(x: f64, places: usize) -> String {
    js_string(fixed(x, places))
}
/// `toLocaleString("en-US")` of a whole number.
pub fn group_int(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 { format!("-{out}") } else { out }
}

// ---------- knobs (ruling 60): passed in and copied into each run's inputs ----------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReserveKnobs {
    pub boe_gas: f64,
    pub dmin_default: f64,
    pub anchor_months: f64,
    pub fit_b_max: f64,
}
pub const DEFAULT_KNOBS: ReserveKnobs = ReserveKnobs {
    boe_gas: 6.0,
    dmin_default: 0.06,
    anchor_months: 3.0,
    fit_b_max: 2.0,
};
impl Default for ReserveKnobs {
    fn default() -> Self {
        DEFAULT_KNOBS
    }
}
pub struct KnobRange {
    pub key: &'static str,
    pub label: &'static str,
    pub help: &'static str,
    pub min: f64,
    pub max: f64,
}
pub const KNOB_RANGE: [KnobRange; 4] = [
    KnobRange {
        key: "boeGas",
        label: "Gas-to-oil equivalence (mcf per BOE)",
        help: "6 is the energy-equivalent convention. Every BOE figure and BOE/d limit follows it.",
        min: 1.0,
        max: 30.0,
    },
    KnobRange {
        key: "dminDefault",
        label: "Default terminal decline (annual)",
        help: "Where a fit or an override gives no Dmin, the hyperbolic switches to this exponential rate.",
        min: 0.01,
        max: 0.5,
    },
    KnobRange {
        key: "anchorMonths",
        label: "Anchor months for the fitted rate",
        help: "The fit's qi is scaled to reproduce the average of this many recent producing months.",
        min: 1.0,
        max: 24.0,
    },
    KnobRange {
        key: "fitBMax",
        label: "Maximum b the fit may choose",
        help: "2.0 admits early transient flow in tight rock. Cap at 1.0 for a conventional book.",
        min: 0.5,
        max: 3.0,
    },
];
impl ReserveKnobs {
    pub fn get(&self, key: &str) -> f64 {
        match key {
            "boeGas" => self.boe_gas,
            "dminDefault" => self.dmin_default,
            "anchorMonths" => self.anchor_months,
            "fitBMax" => self.fit_b_max,
            _ => 0.0,
        }
    }
    fn set(&mut self, key: &str, v: f64) {
        match key {
            "boeGas" => self.boe_gas = v,
            "dminDefault" => self.dmin_default = v,
            "anchorMonths" => self.anchor_months = v,
            "fitBMax" => self.fit_b_max = v,
            _ => {}
        }
    }
}
/// Only known keys, only finite numbers, clamped to each knob's range.
pub fn clamp_knobs(given: &[(String, f64)]) -> ReserveKnobs {
    let mut out = DEFAULT_KNOBS;
    for k in &KNOB_RANGE {
        if let Some((_, v)) = given.iter().rfind(|(n, _)| n == k.key)
            && v.is_finite()
        {
            out.set(k.key, v.max(k.min).min(k.max));
        }
    }
    out
}

// ---------- months ----------

pub fn ym(d: &str) -> &str {
    d.get(..7).unwrap_or(d)
}
pub fn to_index(m: &str) -> i32 {
    let y: i32 = m.get(..4).and_then(|s| s.parse().ok()).unwrap_or(0);
    let mo: i32 = m.get(5..7).and_then(|s| s.parse().ok()).unwrap_or(1);
    y * 12 + mo - 1
}
pub fn from_index(i: i32) -> String {
    let y = i.div_euclid(12);
    format!("{y}-{:02}", i.rem_euclid(12) + 1)
}
pub fn month_index(from: &str, to: &str) -> i32 {
    to_index(to) - to_index(from)
}
pub fn add_months(m: &str, n: i32) -> String {
    from_index(to_index(m) + n)
}
fn days_of_index(i: i32) -> f64 {
    let y = i.div_euclid(12);
    match i.rem_euclid(12) + 1 {
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29.0
            } else {
                28.0
            }
        }
        4 | 6 | 9 | 11 => 30.0,
        _ => 31.0,
    }
}
/// Ruling 55: forecast volumes use the calendar days of the month.
pub fn days_in_month(m: &str) -> f64 {
    days_of_index(to_index(m))
}

// ---------- decline (ruling 55) ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArpsForm {
    Exponential,
    Hyperbolic,
    Harmonic,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ArpsParams {
    pub qi: f64,
    pub di: f64,
    pub b: f64,
    pub dmin: f64,
    pub form: Option<ArpsForm>,
}
pub const DAYS_PER_MONTH: f64 = 30.4375;
pub const FORECAST_HORIZON_MONTHS: i32 = 600;

pub fn form_of(b: f64, form: Option<ArpsForm>) -> ArpsForm {
    form.unwrap_or(if b <= 0.001 {
        ArpsForm::Exponential
    } else if (b - 1.0).abs() < 0.001 {
        ArpsForm::Harmonic
    } else {
        ArpsForm::Hyperbolic
    })
}
fn effective_b(p: &ArpsParams) -> f64 {
    match p.form {
        Some(ArpsForm::Exponential) => 0.0,
        Some(ArpsForm::Harmonic) => 1.0,
        _ => p.b,
    }
}

pub fn rate_at(p: &ArpsParams, t_months: f64) -> f64 {
    let t = t_months.max(0.0) / 12.0;
    if p.qi <= 0.0 {
        return 0.0;
    }
    let b = effective_b(p);
    // Ruling 55: Di at or below Dmin is exponential at Dmin, not an unbounded hyperbola.
    if p.dmin > 0.0 && p.di <= p.dmin {
        return p.qi * (-p.dmin * t).exp();
    }
    if b <= 0.001 {
        return p.qi * (-p.di * t).exp();
    }
    let t_star = if p.dmin > 0.0 {
        (p.di / p.dmin - 1.0) / (b * p.di)
    } else {
        f64::INFINITY
    };
    if t <= t_star {
        return p.qi / (1.0 + b * p.di * t).powf(1.0 / b);
    }
    let q_star = p.qi / (1.0 + b * p.di * t_star).powf(1.0 / b);
    q_star * (-p.dmin * (t - t_star)).exp()
}

/// Ruling 55: qi >= 0, Di > 0, 0 <= b <= fitBMax, and b >= 1 needs Dmin > 0, which closes the infinite EUR.
pub fn arps_problems(p: &ArpsParams, knobs: &ReserveKnobs) -> Vec<String> {
    let mut out = Vec::new();
    let b = effective_b(p);
    if p.qi.is_nan() || p.qi < 0.0 {
        out.push("qi must be zero or more".to_string());
    }
    if p.di.is_nan() || p.di <= 0.0 {
        out.push("Di must be above zero".to_string());
    }
    if b.is_nan() || b < 0.0 || b > knobs.fit_b_max {
        out.push(format!(
            "b must be between 0 and {}",
            js_string(knobs.fit_b_max)
        ));
    }
    if b >= 1.0 && (p.dmin.is_nan() || p.dmin <= 0.0) {
        out.push("b of 1 or more needs a Dmin above zero, or the EUR is infinite".to_string());
    }
    out
}
pub fn assert_arps(p: &ArpsParams, label: &str, knobs: &ReserveKnobs) -> EResult<()> {
    let bad = arps_problems(p, knobs);
    if bad.is_empty() {
        return Ok(());
    }
    Err(Refused::new(
        "curve_invalid",
        format!("{label}: {}.", bad.join("; ")),
    ))
}

pub fn monthly_volumes(p: &ArpsParams, start: f64, n: usize, days: f64) -> Vec<f64> {
    (0..n)
        .map(|m| rate_at(p, start + m as f64 + 0.5) * days)
        .collect()
}
pub fn effective_annual_decline(p: &ArpsParams, t_months: f64) -> f64 {
    let q0 = rate_at(p, t_months);
    let q1 = rate_at(p, t_months + 12.0);
    if q0 > 0.0 { 1.0 - q1 / q0 } else { 0.0 }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SegKind {
    #[default]
    Arps,
    Flat,
    Ramp,
    Linear,
    /// Stretched exponential, q = qi·exp(-(t/tau)^n), tau in months.
    Sedm,
    /// Duong, q = qi·t^-m·exp(a/(1-m)·(t^(1-m)-1)), t from 1 at the segment start.
    Duong,
    /// Monthly rates typed in, then the last one.
    Table,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Segment {
    pub kind: SegKind,
    pub months: Option<f64>,
    pub tau: Option<f64>,
    pub n: Option<f64>,
    pub a: Option<f64>,
    pub m: Option<f64>,
    /// For sedm and duong: months already run on the curve at the segment start.
    pub t0: Option<f64>,
    pub rates: Option<Vec<f64>>,
    pub qi: Option<f64>,
    pub q_end: Option<f64>,
    pub slope: Option<f64>,
    pub di: Option<f64>,
    pub b: Option<f64>,
    pub dmin: Option<f64>,
    pub form: Option<ArpsForm>,
    pub note: Option<String>,
}
impl Segment {
    fn arps(&self, qi: f64) -> ArpsParams {
        ArpsParams {
            qi,
            di: self.di.unwrap_or(0.3),
            b: self.b.unwrap_or(0.8),
            dmin: self.dmin.unwrap_or(0.06),
            form: self.form,
        }
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SegmentedStream {
    pub segments: Vec<Segment>,
    /// Segments are authored from the forecast start; the engine measures t from first production.
    pub shift: Option<f64>,
    /// A minor product's own end, months from the forecast start. `None`: it runs until the case ends.
    pub end_months: Option<f64>,
}

/// Stretched exponential with an exponential tail at dmin (nominal, a year). tau in months.
pub fn sedm_rate(qi: f64, tau: f64, n: f64, dmin: f64, t_months: f64) -> f64 {
    if qi <= 0.0 || tau <= 0.0 || n <= 0.0 {
        return 0.0;
    }
    let t = t_months.max(0.0);
    let q = |x: f64| qi * (-(x / tau).powf(n)).exp();
    let dm = dmin / 12.0;
    if dm > 0.0 && n < 1.0 {
        let t_star = tau * ((dm * tau) / n).powf(1.0 / (n - 1.0));
        if t > t_star {
            return q(t_star) * (-dm * (t - t_star)).exp();
        }
    }
    q(t)
}
/// Duong with an exponential tail at dmin (nominal, a year); t counts from 1 at the segment start.
#[allow(clippy::float_cmp)]
pub fn duong_rate(qi: f64, a: f64, m: f64, dmin: f64, t_months: f64) -> f64 {
    if qi <= 0.0 || m == 1.0 {
        return 0.0;
    }
    let q = |x: f64| qi * x.powf(-m) * ((a / (1.0 - m)) * (x.powf(1.0 - m) - 1.0)).exp();
    let t = t_months.max(0.0) + 1.0;
    let dm = dmin / 12.0;
    let d = |x: f64| m / x - a * x.powf(-m);
    // The decline rises to its peak at x = a^(1/(m-1)) (for m > 1), then falls: look for dmin after the peak.
    let from = if m > 1.0 && a > 0.0 {
        a.powf(1.0 / (m - 1.0)).max(1.0)
    } else {
        1.0
    };
    if dm > 0.0 && from.is_finite() && d(from) > dm {
        let mut lo = from;
        let mut hi = from * 2.0;
        let mut k = 0;
        while d(hi) > dm && k < 60 {
            lo = hi;
            hi *= 2.0;
            k += 1;
        }
        if d(hi) <= dm {
            for _ in 0..100 {
                let mid = (lo + hi) / 2.0;
                if d(mid) > dm {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let t_star = hi;
            if t > t_star {
                return q(t_star) * (-dm * (t - t_star)).exp();
            }
        }
    }
    q(t)
}

pub fn rate_in_segment(seg: &Segment, qi: f64, t_local: f64) -> f64 {
    match seg.kind {
        SegKind::Sedm | SegKind::Duong => {
            // The curve from where it stands at the segment start, scaled so it starts at qi.
            let t0 = seg.t0.unwrap_or(0.0).max(0.0);
            let g = |x: f64| {
                if seg.kind == SegKind::Sedm {
                    sedm_rate(
                        1.0,
                        seg.tau.unwrap_or(12.0),
                        seg.n.unwrap_or(0.5),
                        seg.dmin.unwrap_or(0.06),
                        x,
                    )
                } else {
                    duong_rate(
                        1.0,
                        seg.a.unwrap_or(1.0),
                        seg.m.unwrap_or(1.1),
                        seg.dmin.unwrap_or(0.06),
                        x,
                    )
                }
            };
            let g0 = if t0 > 0.0 { g(t0) } else { 1.0 };
            if g0 > 0.0 {
                (qi * g(t_local + t0)) / g0
            } else {
                0.0
            }
        }
        SegKind::Table => match seg.rates.as_deref() {
            Some(r) if !r.is_empty() => {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let k = (t_local.max(0.0).floor() as usize).min(r.len() - 1);
                r[k].max(0.0)
            }
            _ => qi,
        },
        SegKind::Flat => qi,
        SegKind::Ramp => {
            let len = seg.months.unwrap_or(1.0);
            let qe = seg.q_end.unwrap_or(qi);
            if len <= 0.0 {
                qe
            } else {
                qi + (qe - qi) * (t_local / len).min(1.0)
            }
        }
        SegKind::Linear => (qi + seg.slope.unwrap_or(0.0) * t_local).max(0.0),
        SegKind::Arps => rate_at(&seg.arps(qi), t_local),
    }
}
pub fn segment_rate(s: &SegmentedStream, t_months: f64) -> f64 {
    let mut t = t_months.max(0.0);
    if s.end_months.is_some_and(|end| end >= 0.0 && t >= end) {
        return 0.0;
    }
    let mut carry = 0.0;
    for (i, seg) in s.segments.iter().enumerate() {
        let last = i + 1 == s.segments.len();
        #[allow(clippy::cast_precision_loss)]
        let own = seg.months.or(match (&seg.kind, seg.rates.as_deref()) {
            (SegKind::Table, Some(r)) if !r.is_empty() => Some(r.len() as f64),
            _ => None,
        });
        let len = match own {
            Some(m) if !last => m.max(0.0),
            _ => f64::INFINITY,
        };
        let qi = seg.qi.unwrap_or(carry);
        if t < len || last {
            return rate_in_segment(seg, qi, t);
        }
        carry = rate_in_segment(seg, qi, len);
        t -= len;
    }
    0.0
}

// ---------- fit (ruling 56) ----------

/// One observed month: t is the real index from first production, rate is per day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FitPoint {
    pub t: f64,
    pub rate: f64,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct ArpsFit {
    pub p: ArpsParams,
    pub rmse: f64,
    pub r2: f64,
    pub months: usize,
    /// The t of the peak the fit runs from.
    pub shift: f64,
}
pub const NOT_ENOUGH_HISTORY: &str = "Not enough production history to fit (need ≥3 producing months) — enter parameters manually or assign a type curve.";
const B_GRID: [f64; 20] = [
    0.0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2.0, 2.5,
    3.0,
];
const DI_GRID: [f64; 21] = [
    0.05, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3, 0.4, 0.5, 0.65, 0.8, 1.0, 1.2, 1.5, 1.8, 2.2, 2.5, 3.0,
    3.5, 4.5, 6.0,
];
#[derive(Clone, Copy, Debug, Default)]
pub struct FitOpts {
    pub dmin: Option<f64>,
    pub form: Option<ArpsForm>,
    pub b_max: Option<f64>,
}
/// Grid search, then a second finer pass around the best point. Runs from the peak forward on real t.
pub fn fit_arps(points: &[FitPoint], opts: FitOpts) -> EResult<ArpsFit> {
    let producing: Vec<FitPoint> = points.iter().copied().filter(|p| p.rate > 0.0).collect();
    if producing.len() < 3 {
        return Err(Refused::new("fit_refused", NOT_ENOUGH_HISTORY));
    }
    let dmin = opts.dmin.unwrap_or(DEFAULT_KNOBS.dmin_default);
    let b_max = opts.b_max.unwrap_or(DEFAULT_KNOBS.fit_b_max);
    let mut peak = producing[0];
    for p in &producing {
        if p.rate > peak.rate {
            peak = *p;
        }
    }
    let series: Vec<FitPoint> = producing
        .iter()
        .filter(|p| p.t >= peak.t)
        .map(|p| FitPoint {
            t: p.t - peak.t,
            rate: p.rate,
        })
        .collect();
    let n = series.len() as f64;
    let mean = series.iter().map(|p| p.rate).sum::<f64>() / n;
    let sst: f64 = series.iter().map(|p| (p.rate - mean).powi(2)).sum();
    let mut best = ArpsFit {
        p: ArpsParams {
            qi: series[0].rate,
            di: 0.3,
            b: 0.8,
            dmin,
            form: None,
        },
        rmse: f64::INFINITY,
        r2: 0.0,
        months: series.len(),
        shift: peak.t,
    };
    let trial = |b: f64, di: f64, best: &mut ArpsFit| {
        if b >= 1.0 && dmin.is_nan() || b >= 1.0 && dmin <= 0.0 {
            return;
        }
        let unit = ArpsParams {
            qi: 1.0,
            di,
            b,
            dmin,
            form: None,
        };
        let f: Vec<f64> = series.iter().map(|p| rate_at(&unit, p.t + 0.5)).collect();
        let denom: f64 = f.iter().map(|x| x * x).sum();
        if denom <= 0.0 {
            return;
        }
        let qi = series.iter().zip(&f).map(|(p, x)| p.rate * x).sum::<f64>() / denom;
        let sse: f64 = series
            .iter()
            .zip(&f)
            .map(|(p, x)| (p.rate - qi * x).powi(2))
            .sum();
        let rmse = (sse / n).sqrt();
        if rmse < best.rmse {
            *best = ArpsFit {
                p: ArpsParams {
                    qi,
                    di,
                    b,
                    dmin,
                    form: None,
                },
                rmse,
                r2: if sst > 0.0 {
                    (1.0 - sse / sst).max(0.0)
                } else {
                    0.0
                },
                months: series.len(),
                shift: peak.t,
            };
        }
    };
    let forced = match opts.form {
        Some(ArpsForm::Exponential) => Some(0.0),
        Some(ArpsForm::Harmonic) => Some(1.0),
        _ => None,
    };
    let bs: Vec<f64> = match forced {
        Some(b) => vec![b],
        None => B_GRID
            .iter()
            .copied()
            .filter(|b| *b <= b_max + 1e-9)
            .collect(),
    };
    for b in &bs {
        for di in &DI_GRID {
            trial(*b, *di, &mut best);
        }
    }
    let (coarse_b, coarse_di) = (best.p.b, best.p.di);
    let fine_b: Vec<f64> = match forced {
        Some(b) => vec![b],
        None => (0..9)
            .map(|i| coarse_b + (f64::from(i) - 4.0) * 0.025)
            .filter(|b| *b >= 0.0 && *b <= b_max + 1e-9)
            .collect(),
    };
    let fine_di: Vec<f64> = (0..9)
        .map(|i| coarse_di * (1.0 + (f64::from(i) - 4.0) * 0.04))
        .collect();
    for b in &fine_b {
        for di in &fine_di {
            trial(*b, *di, &mut best);
        }
    }
    best.p.form = Some(form_of(best.p.b, None));
    Ok(best)
}
/// Consecutive monthly volumes as fit points; a helper for tests and pasted series.
pub fn volumes_to_points(vols: &[f64], days: f64) -> Vec<FitPoint> {
    vols.iter()
        .enumerate()
        .map(|(t, v)| FitPoint {
            t: t as f64,
            rate: v / days,
        })
        .collect()
}
#[derive(Clone, Debug)]
pub struct RateCum {
    pub qi: f64,
    pub di: f64,
    pub eur: f64,
    pub r2: f64,
}
pub fn fit_rate_cum(monthly: &[f64], days: f64) -> Option<RateCum> {
    let mut pts: Vec<(f64, f64)> = Vec::new();
    let mut cum = 0.0;
    for v in monthly {
        if *v > 0.0 {
            cum += v;
            pts.push((cum - v / 2.0, v / days));
        }
    }
    if pts.len() < 3 {
        return None;
    }
    let mut peak = 0;
    for (i, p) in pts.iter().enumerate() {
        if p.1 > pts[peak].1 {
            peak = i;
        }
    }
    let tail = &pts[peak..];
    if tail.len() < 3 {
        return None;
    }
    let n = tail.len() as f64;
    let mx = tail.iter().map(|p| p.0).sum::<f64>() / n;
    let my = tail.iter().map(|p| p.1).sum::<f64>() / n;
    let sxx: f64 = tail.iter().map(|p| (p.0 - mx).powi(2)).sum();
    let sxy: f64 = tail.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum();
    if sxx <= 0.0 {
        return None;
    }
    let slope = sxy / sxx;
    let intercept = my - slope * mx;
    if slope >= 0.0 {
        return None;
    }
    let sst: f64 = tail.iter().map(|p| (p.1 - my).powi(2)).sum();
    let sse: f64 = tail
        .iter()
        .map(|p| (p.1 - (intercept + slope * p.0)).powi(2))
        .sum();
    Some(RateCum {
        qi: intercept,
        di: -slope * 365.0,
        eur: -intercept / slope,
        r2: if sst > 0.0 {
            (1.0 - sse / sst).max(0.0)
        } else {
            0.0
        },
    })
}

// ---------- ratio trends ----------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TrendSegment {
    pub value: f64,
    pub end_value: Option<f64>,
    pub months: Option<f64>,
}
pub type Trend = Vec<TrendSegment>;
pub fn trend_at(trend: Option<&Trend>, t_months: f64) -> Option<f64> {
    let trend = trend?;
    if trend.is_empty() {
        return None;
    }
    let mut t = t_months.max(0.0);
    for (i, s) in trend.iter().enumerate() {
        let last = i + 1 == trend.len();
        let len = match s.months {
            Some(m) if !last => m,
            _ => f64::INFINITY,
        };
        if t < len || last {
            return match s.end_value {
                Some(end) if len.is_finite() => {
                    Some(s.value + (end - s.value) * (t / len).min(1.0))
                }
                _ => Some(s.value),
            };
        }
        t -= len;
    }
    trend.last().map(|s| s.value)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProdMonth {
    pub month: String,
    pub oil: f64,
    pub gas: f64,
    pub water: f64,
    pub ngl: f64,
    /// Days on, when known.
    pub days: Option<f64>,
}

/// Ruling 56, defect 25: WOR against real month, so a shut-in month no longer shifts the trend.
pub fn fit_wor_trend(hist: &[ProdMonth]) -> Option<Trend> {
    let mut sorted: Vec<&ProdMonth> = hist.iter().collect();
    sorted.sort_by(|a, b| a.month.cmp(&b.month));
    let first = sorted.first()?.month.clone();
    let pts: Vec<(f64, f64)> = sorted
        .iter()
        .filter(|h| h.oil > 0.0 && h.water > 0.0)
        .map(|h| (f64::from(month_index(&first, &h.month)), h.water / h.oil))
        .collect();
    if pts.len() < 6 {
        return None;
    }
    let tail = &pts[pts.len().saturating_sub(24)..];
    let n = tail.len() as f64;
    let ys: Vec<f64> = tail.iter().map(|p| p.1.ln()).collect();
    let mx = tail.iter().map(|p| p.0).sum::<f64>() / n;
    let my = ys.iter().sum::<f64>() / n;
    let sxx: f64 = tail.iter().map(|p| (p.0 - mx).powi(2)).sum();
    let sxy: f64 = tail
        .iter()
        .zip(&ys)
        .map(|(p, y)| (p.0 - mx) * (y - my))
        .sum();
    let k = if sxx > 0.0 {
        (sxy / sxx).min(0.05).max(-0.05)
    } else {
        0.0
    };
    let last_x = tail[tail.len() - 1].0;
    let wor_now = (my + k * (last_x - mx)).exp();
    let cap = (wor_now * 4.0).max(50.0);
    let in120 = cap.min(wor_now * (k * 120.0).exp());
    Some(vec![
        TrendSegment {
            value: wor_now,
            end_value: Some(in120),
            months: Some(120.0),
        },
        TrendSegment {
            value: in120,
            end_value: None,
            months: None,
        },
    ])
}

// ---------- reserve categories ----------

/// The reserves categories Fifth Meridian's workbench knew. Reserves only: see `RESOURCE_CATEGORIES` for the
/// whole SPE-PRMS tree this product carries.
pub const CATEGORIES: [&str; 5] = ["PDP", "PDNP", "PUD", "PROB", "POSS"];
/// The whole SPE-PRMS (2018) tree, reserves then contingent then prospective. Contingent and prospective are
/// incremental like probable and possible: 2C is C1 + C2, 3U is U1 + U2 + U3.
pub const RESOURCE_CATEGORIES: [&str; 11] = [
    "PDP", "PDNP", "PUD", "PROB", "POSS", "C1", "C2", "C3", "U1", "U2", "U3",
];
/// The cumulative class a category first counts in: 1P, 2P, 3P, 1C, 2C, 3C, 1U, 2U or 3U.
pub fn class_of(c: &str) -> &'static str {
    match c {
        "PDP" | "PDNP" | "PUD" => "1P",
        "PROB" => "2P",
        "C1" => "1C",
        "C2" => "2C",
        "C3" => "3C",
        "U1" => "1U",
        "U2" => "2U",
        "U3" => "3U",
        _ => "3P",
    }
}
/// Reserves, contingent resources or prospective resources (SPE-PRMS section 2.1).
pub fn resource_class(c: &str) -> &'static str {
    match c {
        "C1" | "C2" | "C3" => "contingent",
        "U1" | "U2" | "U3" => "prospective",
        _ => "reserves",
    }
}
pub fn is_reserves(c: &str) -> bool {
    resource_class(c) == "reserves"
}
/// Ruling 65: labelled the company's, never the engineer's risk factors.
pub fn default_risk(c: &str) -> f64 {
    match c {
        "PDP" => 1.0,
        "PDNP" => 0.9,
        "PUD" => 0.75,
        "PROB" => 0.5,
        "POSS" => 0.1,
        // Placeholders until the evaluator sets a chance of development (contingent) or of discovery times
        // development (prospective) on the case.
        "C1" | "C2" | "C3" => 0.5,
        "U1" | "U2" | "U3" => 0.2,
        _ => 1.0,
    }
}
/// Anything unrecognised is None, so the caller refuses it (ruling 66).
pub fn normalize_category(raw: &str) -> Option<&'static str> {
    let s: String = raw
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect();
    Some(match s.as_str() {
        "PDP" | "PROVEDDEVELOPEDPRODUCING" | "PDPRODUCING" | "DEVELOPEDPRODUCING" | "1PDP" => "PDP",
        "PDNP"
        | "PDBP"
        | "BEHINDPIPE"
        | "PDSI"
        | "SHUTIN"
        | "PDNPRODUCING"
        | "PROVEDDEVELOPEDNONPRODUCING" => "PDNP",
        "PUD" | "PROVEDUNDEVELOPED" | "UNDEVELOPED" => "PUD",
        "PROB" | "PROBABLE" | "2P" | "PRB" | "PROBABLEUNDEVELOPED" | "PRUD" => "PROB",
        "POSS" | "POSSIBLE" | "3P" | "PS" | "POSSIBLEUNDEVELOPED" | "PSUD" => "POSS",
        "C1" | "1C" | "CONTINGENT" | "CONTINGENTLOW" | "CONTINGENT1C" | "LOWCONTINGENT" => "C1",
        "C2" | "2C" | "CONTINGENTBEST" | "CONTINGENT2C" | "BESTCONTINGENT" => "C2",
        "C3" | "3C" | "CONTINGENTHIGH" | "CONTINGENT3C" | "HIGHCONTINGENT" => "C3",
        "U1" | "1U" | "PROSPECTIVE" | "PROSPECTIVELOW" | "PROSPECTIVE1U" | "LOWPROSPECTIVE" => "U1",
        "U2" | "2U" | "PROSPECTIVEBEST" | "PROSPECTIVE2U" | "BESTPROSPECTIVE" => "U2",
        "U3" | "3U" | "PROSPECTIVEHIGH" | "PROSPECTIVE3U" | "HIGHPROSPECTIVE" => "U3",
        _ => return None,
    })
}

// ---------- decks (ruling 61) ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PricePoint {
    pub month: String,
    pub wti: f64,
    pub hh: f64,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DeckExtend {
    pub oil_pct: Option<f64>,
    pub gas_pct: Option<f64>,
}
/// Extension beyond the last point is explicit on the deck and defaults to flat (ruling 61).
pub struct DeckReader {
    points: Vec<(i32, f64, f64)>,
    oil: f64,
    gas: f64,
}
impl DeckReader {
    pub fn new(deck: &[PricePoint], extend: Option<DeckExtend>) -> EResult<Self> {
        if deck.is_empty() {
            return Err(Refused::new("deck_empty", "The price deck is empty."));
        }
        let mut points: Vec<(i32, f64, f64)> = deck
            .iter()
            .map(|p| (to_index(&p.month), p.wti, p.hh))
            .collect();
        points.sort_by_key(|p| p.0);
        // A repeated month keeps its last price, as a map built in order would.
        points.reverse();
        points.dedup_by_key(|p| p.0);
        points.reverse();
        Ok(DeckReader {
            points,
            oil: extend.and_then(|e| e.oil_pct).unwrap_or(0.0),
            gas: extend.and_then(|e| e.gas_pct).unwrap_or(0.0),
        })
    }
    /// (WTI, Henry Hub) for a month index. A hole inside the deck holds the point before it.
    pub fn at(&self, month: i32) -> (f64, f64) {
        let first = self.points[0];
        let last = self.points[self.points.len() - 1];
        if month < first.0 {
            return (first.1, first.2);
        }
        if month > last.0 {
            if self.oil == 0.0 && self.gas == 0.0 {
                return (last.1, last.2);
            }
            let years = f64::from((month - last.0).max(0)) / 12.0;
            return (
                last.1 * (1.0 + self.oil).powf(years),
                last.2 * (1.0 + self.gas).powf(years),
            );
        }
        let i = self.points.partition_point(|p| p.0 <= month) - 1;
        (self.points[i].1, self.points[i].2)
    }
}
pub fn price_at(
    deck: &[PricePoint],
    month: &str,
    extend: Option<DeckExtend>,
) -> EResult<(f64, f64)> {
    Ok(DeckReader::new(deck, extend)?.at(to_index(month)))
}

pub fn is_month(m: &str) -> bool {
    let b = m.as_bytes();
    b.len() == 7
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..].iter().all(u8::is_ascii_digit)
        && matches!(m[5..].parse::<u32>(), Ok(1..=12))
}
pub fn validate_deck_curve(curve: &[PricePoint], min_points: usize) -> Vec<String> {
    let mut problems = Vec::new();
    if curve.len() < min_points {
        problems.push(format!(
            "only {} month(s); at least {min_points} are needed",
            curve.len()
        ));
        return problems;
    }
    let mut seen: Vec<&str> = Vec::new();
    for p in curve {
        if !is_month(&p.month) {
            problems.push(format!("\"{}\" is not a month", p.month));
        }
        if seen.contains(&p.month.as_str()) {
            problems.push(format!("{} appears twice", p.month));
        }
        seen.push(&p.month);
        if p.wti.is_nan() || p.wti <= 0.0 || p.wti >= 500.0 {
            problems.push(format!(
                "{}: WTI {} is out of range",
                p.month,
                js_string(p.wti)
            ));
        }
        if p.hh.is_nan() || p.hh <= 0.0 || p.hh >= 100.0 {
            problems.push(format!(
                "{}: Henry Hub {} is out of range",
                p.month,
                js_string(p.hh)
            ));
        }
    }
    seen.sort_unstable();
    for w in seen.windows(2) {
        if month_index(w[0], w[1]) != 1 {
            problems.push(format!("a gap after {}", w[0]));
        }
    }
    problems
}
/// Ruling 61: the stress deck, seeded WTI min(curve, $55), gas $3.25, for F-1 §4 screening.
pub const STRESS_WTI: f64 = 55.0;
pub const STRESS_HH: f64 = 3.25;
pub fn stress_deck(curve: &[PricePoint]) -> Vec<PricePoint> {
    curve
        .iter()
        .map(|p| PricePoint {
            month: p.month.clone(),
            wti: p.wti.min(STRESS_WTI),
            hh: STRESS_HH,
        })
        .collect()
}
pub fn flat_deck(start: &str, wti: f64, hh: f64, months: i32) -> Vec<PricePoint> {
    (0..months)
        .map(|i| PricePoint {
            month: add_months(start, i),
            wti,
            hh,
        })
        .collect()
}

// ---------- realized pricing and LOE statistics (ruling 60) ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CostMonth {
    pub month: String,
    pub loe: f64,
    pub oil_rev: f64,
    pub gas_rev: f64,
    pub ngl_rev: f64,
    pub oil_vol: f64,
    pub gas_vol: f64,
    pub ngl_vol: f64,
}
#[derive(Clone, Debug, Default)]
pub struct RealizedMonth {
    pub month: String,
    pub wti: f64,
    pub hh: f64,
    pub oil_vol: f64,
    pub oil_rev: f64,
    pub oil_price: f64,
    pub oil_diff: f64,
    pub oil_pct_wti: f64,
    pub gas_vol: f64,
    pub gas_rev: f64,
    pub gas_price: f64,
    pub gas_diff: f64,
    pub ngl_vol: f64,
    pub ngl_rev: f64,
    pub ngl_price: f64,
    pub ngl_pct_wti: f64,
    pub derived: bool,
    pub outlier: bool,
}
#[derive(Clone, Debug, Default)]
pub struct RealizedStat {
    pub months: usize,
    pub usable: usize,
    pub value: f64,
    pub stdev: f64,
    pub confidence: &'static str,
}
#[derive(Clone, Debug, Default)]
pub struct RealizedPricing {
    pub series: Vec<RealizedMonth>,
    pub oil_diff: RealizedStat,
    pub gas_diff: RealizedStat,
    pub oil_pct_wti: RealizedStat,
    pub ngl_pct_wti: RealizedStat,
    pub ngl_yield: RealizedStat,
    pub first_month: Option<String>,
    pub last_month: Option<String>,
    pub window_months: usize,
}
fn mean_of(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        0.0
    } else {
        xs.iter().sum::<f64>() / xs.len() as f64
    }
}
fn stdev_of(xs: &[f64]) -> f64 {
    if xs.len() < 2 {
        return 0.0;
    }
    let m = mean_of(xs);
    (xs.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (xs.len() - 1) as f64).sqrt()
}
fn stat(values: &[f64], usable: usize, months: usize) -> RealizedStat {
    let value = mean_of(values);
    let sd = stdev_of(values);
    let confidence = if values.is_empty() {
        "none"
    } else if values.len() >= 9 && (value == 0.0 || (sd / value).abs() < 0.25) {
        "high"
    } else if values.len() >= 6 {
        "medium"
    } else {
        "low"
    };
    RealizedStat {
        months,
        usable,
        value,
        stdev: sd,
        confidence,
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct RealizedOpts<'a> {
    pub nri: Option<f64>,
    pub window: Option<usize>,
    pub as_of: Option<&'a str>,
}
/// `a || b`, for the volumes a statement may or may not state.
fn or_else(a: f64, b: f64) -> f64 {
    if a != 0.0 && !a.is_nan() { a } else { b }
}
pub fn realized_pricing(
    costs: &[CostMonth],
    prod: &[ProdMonth],
    deck: &[PricePoint],
    opts: RealizedOpts<'_>,
) -> RealizedPricing {
    let window = opts.window.unwrap_or(12);
    let nri = match opts.nri {
        Some(n) if n > 0.0 => n,
        _ => 1.0,
    };
    let pm: HashMap<&str, &ProdMonth> = prod.iter().map(|p| (p.month.as_str(), p)).collect();
    let dm: HashMap<&str, &PricePoint> = deck.iter().map(|d| (d.month.as_str(), d)).collect();
    let as_of_month = ym(opts.as_of.unwrap_or("9999-12"));
    let mut sorted: Vec<&CostMonth> = costs.iter().collect();
    sorted.sort_by(|a, b| a.month.cmp(&b.month));
    let mut series: Vec<RealizedMonth> = Vec::new();
    for c in sorted {
        if c.month.as_str() > as_of_month {
            continue;
        }
        let Some(bench) = dm.get(c.month.as_str()) else {
            continue;
        };
        let p = pm.get(c.month.as_str());
        if c.oil_rev == 0.0 && c.gas_rev == 0.0 && c.ngl_rev == 0.0 {
            continue;
        }
        let derived = c.oil_vol == 0.0 && c.gas_vol == 0.0 && c.ngl_vol == 0.0;
        let oil_vol = or_else(c.oil_vol, p.map_or(0.0, |p| p.oil * nri));
        let gas_vol = or_else(c.gas_vol, p.map_or(0.0, |p| p.gas * nri));
        let ngl_vol = or_else(c.ngl_vol, p.map_or(0.0, |p| p.ngl * nri));
        let price = |rev: f64, vol: f64| {
            if vol > 0.0 && rev > 0.0 {
                rev / vol
            } else {
                0.0
            }
        };
        let oil_price = price(c.oil_rev, oil_vol);
        let gas_price = price(c.gas_rev, gas_vol);
        let ngl_price = price(c.ngl_rev, ngl_vol);
        let pct = |p: f64| {
            if p != 0.0 && bench.wti != 0.0 {
                p / bench.wti
            } else {
                0.0
            }
        };
        series.push(RealizedMonth {
            month: c.month.clone(),
            wti: bench.wti,
            hh: bench.hh,
            oil_vol,
            oil_rev: c.oil_rev,
            oil_price,
            oil_diff: if oil_price != 0.0 {
                oil_price - bench.wti
            } else {
                0.0
            },
            oil_pct_wti: pct(oil_price),
            gas_vol,
            gas_rev: c.gas_rev,
            gas_price,
            gas_diff: if gas_price != 0.0 {
                gas_price - bench.hh
            } else {
                0.0
            },
            ngl_vol,
            ngl_rev: c.ngl_rev,
            ngl_price,
            ngl_pct_wti: pct(ngl_price),
            derived,
            outlier: false,
        });
    }
    for r in &mut series {
        r.outlier = (r.oil_price > 0.0 && (r.oil_pct_wti < 0.3 || r.oil_pct_wti > 1.6))
            || (r.gas_price > 0.0
                && r.hh > 0.0
                && (r.gas_price / r.hh < 0.2 || r.gas_price / r.hh > 2.5));
    }
    let win = &series[series.len().saturating_sub(window)..];
    let clean: Vec<&RealizedMonth> = win.iter().filter(|r| !r.outlier).collect();
    let oil_rows: Vec<&RealizedMonth> = clean
        .iter()
        .copied()
        .filter(|r| r.oil_price > 0.0)
        .collect();
    let gas_rows: Vec<&RealizedMonth> = clean
        .iter()
        .copied()
        .filter(|r| r.gas_price > 0.0)
        .collect();
    let ngl_rows: Vec<&RealizedMonth> = clean
        .iter()
        .copied()
        .filter(|r| r.ngl_price > 0.0)
        .collect();
    let weighted = |rows: &[&RealizedMonth],
                    rev: fn(&RealizedMonth) -> f64,
                    vol: fn(&RealizedMonth) -> f64,
                    bench: fn(&RealizedMonth) -> f64| {
        let v: f64 = rows.iter().map(|r| vol(r)).sum();
        if v == 0.0 {
            return 0.0;
        }
        let realized = rows.iter().map(|r| rev(r)).sum::<f64>() / v;
        let b = rows.iter().map(|r| bench(r) * vol(r)).sum::<f64>() / v;
        realized - b
    };
    let yields: Vec<f64> = clean
        .iter()
        .filter(|r| r.gas_vol > 0.0)
        .map(|r| (r.ngl_vol / r.gas_vol) * 1000.0)
        .collect();
    let values = |rows: &[&RealizedMonth], f: fn(&RealizedMonth) -> f64| -> Vec<f64> {
        rows.iter().map(|r| f(r)).collect()
    };
    let mut oil_diff = stat(
        &values(&oil_rows, |r| r.oil_diff),
        oil_rows.len(),
        win.len(),
    );
    oil_diff.value = weighted(&oil_rows, |r| r.oil_rev, |r| r.oil_vol, |r| r.wti);
    let mut gas_diff = stat(
        &values(&gas_rows, |r| r.gas_diff),
        gas_rows.len(),
        win.len(),
    );
    gas_diff.value = weighted(&gas_rows, |r| r.gas_rev, |r| r.gas_vol, |r| r.hh);
    let oil_pct_wti = stat(
        &values(&oil_rows, |r| r.oil_pct_wti),
        oil_rows.len(),
        win.len(),
    );
    let ngl_pct_wti = stat(
        &values(&ngl_rows, |r| r.ngl_pct_wti),
        ngl_rows.len(),
        win.len(),
    );
    let ngl_yield = stat(&yields, yields.len(), win.len());
    let first_month = win.first().map(|r| r.month.clone());
    let last_month = win.last().map(|r| r.month.clone());
    RealizedPricing {
        oil_diff,
        gas_diff,
        oil_pct_wti,
        ngl_pct_wti,
        ngl_yield,
        first_month,
        last_month,
        window_months: window,
        series,
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LoeMonth {
    pub month: String,
    pub loe: f64,
    pub boe: f64,
    pub per_boe: f64,
}
#[derive(Clone, Debug, Default)]
pub struct LoeStats {
    pub months: usize,
    pub avg_monthly: f64,
    pub avg_monthly12: f64,
    pub per_boe: f64,
    pub fixed: f64,
    pub var_per_boe: f64,
    pub r2: f64,
    pub series: Vec<LoeMonth>,
    pub last12_loe: f64,
    pub last12_boe: f64,
}
pub fn loe_stats(costs: &[CostMonth], prod: &[ProdMonth], knobs: &ReserveKnobs) -> LoeStats {
    let pm: HashMap<&str, &ProdMonth> = prod.iter().map(|p| (p.month.as_str(), p)).collect();
    let mut rows: Vec<LoeMonth> = costs
        .iter()
        .filter(|c| c.loe > 0.0)
        .map(|c| {
            let boe = pm
                .get(c.month.as_str())
                .map_or(0.0, |p| p.oil + p.gas / knobs.boe_gas + p.ngl);
            LoeMonth {
                month: c.month.clone(),
                loe: c.loe,
                boe,
                per_boe: if boe > 0.0 { c.loe / boe } else { 0.0 },
            }
        })
        .collect();
    rows.sort_by(|a, b| a.month.cmp(&b.month));
    let n = rows.len();
    if n == 0 {
        return LoeStats::default();
    }
    let avg = rows.iter().map(|r| r.loe).sum::<f64>() / n as f64;
    let l12 = &rows[n.saturating_sub(12)..];
    let loe12: f64 = l12.iter().map(|r| r.loe).sum();
    let boe12: f64 = l12.iter().map(|r| r.boe).sum();
    let avg12 = if l12.is_empty() {
        avg
    } else {
        loe12 / l12.len() as f64
    };
    let with_boe: Vec<(f64, f64)> = rows
        .iter()
        .filter(|r| r.boe > 0.0)
        .map(|r| (r.boe, r.loe))
        .collect();
    let mut fixed = avg;
    let mut var_per_boe = 0.0;
    let mut r2 = 0.0;
    if with_boe.len() >= 6 {
        let m = with_boe.len() as f64;
        let mx = with_boe.iter().map(|r| r.0).sum::<f64>() / m;
        let my = with_boe.iter().map(|r| r.1).sum::<f64>() / m;
        let sxx: f64 = with_boe.iter().map(|r| (r.0 - mx).powi(2)).sum();
        let sxy: f64 = with_boe.iter().map(|r| (r.0 - mx) * (r.1 - my)).sum();
        let mut b = if sxx > 0.0 { sxy / sxx } else { 0.0 };
        let mut a = my - b * mx;
        if b < 0.0 {
            b = 0.0;
            a = my;
        }
        if a < 0.0 {
            a = 0.0;
            b = with_boe.iter().map(|r| r.1).sum::<f64>()
                / with_boe.iter().map(|r| r.0).sum::<f64>().max(1.0);
        }
        let sst: f64 = with_boe.iter().map(|r| (r.1 - my).powi(2)).sum();
        let sse: f64 = with_boe.iter().map(|r| (r.1 - (a + b * r.0)).powi(2)).sum();
        r2 = if sst > 0.0 {
            (1.0 - sse / sst).max(0.0)
        } else {
            0.0
        };
        fixed = a;
        var_per_boe = b;
    }
    LoeStats {
        months: n,
        avg_monthly: avg,
        avg_monthly12: avg12,
        per_boe: if boe12 > 0.0 { loe12 / boe12 } else { 0.0 },
        fixed,
        var_per_boe,
        r2,
        series: rows,
        last12_loe: loe12,
        last12_boe: boe12,
    }
}

// ---------- forecasts (rulings 55, 56) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StreamFit {
    pub p: ArpsParams,
    pub rmse: Option<f64>,
    pub r2: Option<f64>,
    pub months: Option<usize>,
    pub anchor_rate: Option<f64>,
    pub shift: Option<f64>,
    /// Ruling 56: the 0.33-3 anchor clamp bound, and the result says so.
    pub anchor_clamped: bool,
    /// Fewer than three producing months: this stream was not fitted.
    pub refused: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub enum StreamModel {
    Fit(StreamFit),
    Seg(SegmentedStream),
}
impl Default for StreamModel {
    fn default() -> Self {
        StreamModel::Fit(StreamFit {
            p: DEF_STREAM,
            ..StreamFit::default()
        })
    }
}
impl StreamModel {
    pub fn arps(p: ArpsParams) -> Self {
        StreamModel::Fit(StreamFit {
            p,
            ..StreamFit::default()
        })
    }
    pub fn is_segmented(&self) -> bool {
        matches!(self, StreamModel::Seg(s) if !s.segments.is_empty())
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ratios {
    pub gor: Option<Trend>,
    pub ngl_yield: Option<Trend>,
    pub wor: Option<Trend>,
    pub water_cut: Option<Trend>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForecastMode {
    #[default]
    Auto,
    Manual,
    TypeCurve,
    Segments,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ForecastParams {
    pub oil: StreamModel,
    pub gas: StreamModel,
    pub water: Option<StreamModel>,
    pub ratios: Option<Ratios>,
    /// Month index of the first forecast month, from first production.
    pub t_start: i32,
    pub first_prod_month: String,
    pub mode: ForecastMode,
    pub notes: Vec<String>,
    /// Ruling 58, defect 24: the clock comes from data. True when the case has production history.
    pub has_history: bool,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PartialArps {
    pub qi: Option<f64>,
    pub di: Option<f64>,
    pub b: Option<f64>,
    pub dmin: Option<f64>,
    pub form: Option<ArpsForm>,
}
impl PartialArps {
    fn stripped(&self) -> PartialArps {
        let f = |v: Option<f64>| v.filter(|x| x.is_finite());
        PartialArps {
            qi: f(self.qi),
            di: f(self.di),
            b: f(self.b),
            dmin: f(self.dmin),
            form: self.form,
        }
    }
    fn is_empty(&self) -> bool {
        self.qi.is_none()
            && self.di.is_none()
            && self.b.is_none()
            && self.dmin.is_none()
            && self.form.is_none()
    }
}
#[derive(Clone, Debug, Default)]
pub struct ForecastInput {
    pub history: Vec<ProdMonth>,
    pub as_of: String,
    pub mode: ForecastMode,
    pub oil_override: Option<PartialArps>,
    pub gas_override: Option<PartialArps>,
    pub type_curve: Option<(ArpsParams, ArpsParams)>,
    pub seg_oil: Option<SegmentedStream>,
    pub seg_gas: Option<SegmentedStream>,
    pub seg_water: Option<SegmentedStream>,
    pub ratios: Option<Ratios>,
    pub start_month: Option<String>,
    pub first_prod_date: Option<String>,
    pub fit_window_months: Option<usize>,
    pub form: Option<ArpsForm>,
    pub knobs: Option<ReserveKnobs>,
}
/// One month of a stream on its real time axis (ruling 56).
#[derive(Clone, Debug)]
pub struct StreamMonth {
    pub t: i32,
    pub month: String,
    pub vol: f64,
    /// Days on, or 0 when unknown (the calendar is used then).
    pub days_on: f64,
}
pub struct StreamOpts {
    pub dmin: f64,
    pub anchor_months: usize,
    pub b_max: f64,
    pub window: Option<usize>,
    pub form: Option<ArpsForm>,
}
/// Ruling 56: true time. A shut-in month neither shifts later months left nor counts as a zero in the
/// error; the rate is volume over days on where known. Qi is anchored to the last `anchorMonths`
/// producing months and if the 0.33-3 clamp binds the fit says so.
pub fn fit_stream(months: &[StreamMonth], opts: &StreamOpts) -> EResult<StreamFit> {
    let pts: Vec<FitPoint> = months
        .iter()
        .filter(|m| m.vol > 0.0)
        .map(|m| FitPoint {
            t: f64::from(m.t),
            rate: m.vol
                / if m.days_on > 0.0 {
                    m.days_on
                } else {
                    days_in_month(&m.month)
                },
        })
        .collect();
    if pts.len() < 3 {
        return Ok(StreamFit {
            p: ArpsParams {
                qi: 0.0,
                di: 0.3,
                b: 0.8,
                dmin: opts.dmin,
                form: None,
            },
            rmse: Some(0.0),
            r2: Some(0.0),
            months: Some(pts.len()),
            refused: true,
            ..StreamFit::default()
        });
    }
    let win: &[FitPoint] = match opts.window {
        Some(w) if w > 0 => &pts[pts.len().saturating_sub(w)..],
        _ => &pts,
    };
    let f = fit_arps(
        win,
        FitOpts {
            dmin: Some(opts.dmin),
            form: opts.form,
            b_max: Some(opts.b_max),
        },
    )?;
    let mut params = StreamFit {
        p: f.p,
        rmse: Some(f.rmse),
        r2: Some(f.r2),
        months: Some(f.months),
        shift: Some(f.shift),
        ..StreamFit::default()
    };
    let recent = &pts[pts.len().saturating_sub(opts.anchor_months)..];
    let m = recent.len() as f64;
    let actual = recent.iter().map(|p| p.rate).sum::<f64>() / m;
    let model = recent
        .iter()
        .map(|p| rate_at(&params.p, (p.t - f.shift).max(0.0) + 0.5))
        .sum::<f64>()
        / m;
    let scale = if model > 0.0 && actual > 0.0 {
        actual / model
    } else {
        1.0
    };
    let clamped = scale.max(0.33).min(3.0);
    params.p.qi *= clamped;
    params.anchor_rate = Some(actual);
    if clamped != scale {
        params.anchor_clamped = true;
    }
    Ok(params)
}
pub const DEF_STREAM: ArpsParams = ArpsParams {
    qi: 0.0,
    di: 0.3,
    b: 0.8,
    dmin: 0.06,
    form: None,
};
/// The Arps view of any stream. A segmented stream reports its last Arps segment, for display.
pub fn arps_of(s: Option<&StreamModel>) -> StreamFit {
    match s {
        None => StreamFit {
            p: DEF_STREAM,
            ..StreamFit::default()
        },
        Some(StreamModel::Fit(f)) => *f,
        Some(StreamModel::Seg(seg)) => {
            let last = seg
                .segments
                .iter()
                .rev()
                .find(|x| x.kind == SegKind::Arps)
                .or(seg.segments.last());
            let Some(last) = last else {
                return StreamFit {
                    p: DEF_STREAM,
                    ..StreamFit::default()
                };
            };
            StreamFit {
                p: ArpsParams {
                    qi: last.qi.unwrap_or(0.0),
                    di: last.di.unwrap_or(0.3),
                    b: last.b.unwrap_or(0.8),
                    dmin: last.dmin.unwrap_or(0.06),
                    form: last.form,
                },
                shift: seg.shift,
                ..StreamFit::default()
            }
        }
    }
}
fn model_rate(s: &StreamModel, t: f64) -> f64 {
    match s {
        StreamModel::Seg(seg) => segment_rate(seg, t - seg.shift.unwrap_or(0.0)),
        StreamModel::Fit(f) => rate_at(&f.p, (t - f.shift.unwrap_or(0.0)).max(0.0)),
    }
}
pub fn stream_rate(s: &StreamModel, t: f64) -> f64 {
    model_rate(s, t)
}

pub fn build_forecast(i: &ForecastInput) -> EResult<ForecastParams> {
    let knobs = i.knobs.unwrap_or(DEFAULT_KNOBS);
    let dmin = knobs.dmin_default;
    let anchor_months = knobs.anchor_months.max(1.0) as usize;
    let mut notes: Vec<String> = Vec::new();
    let mut hist = i.history.clone();
    hist.sort_by(|a, b| a.month.cmp(&b.month));
    let first_producing = hist
        .iter()
        .find(|h| h.oil > 0.0 || h.gas > 0.0)
        .map(|h| h.month.clone());
    let first_forecast = add_months(ym(&i.as_of), 1); // Ruling 58, defect 21.
    let first_prod = i
        .first_prod_date
        .as_deref()
        .map(|d| ym(d).to_string())
        .or_else(|| first_producing.clone())
        .or_else(|| i.start_month.as_deref().map(|d| ym(d).to_string()))
        .unwrap_or_else(|| first_forecast.clone());
    let t_of = |m: &str| month_index(&first_prod, m);
    let t_as_of = t_of(&first_forecast).max(0);
    let mut t_start = t_as_of;
    let mut mode = i.mode;
    let mut water: Option<StreamModel> = None;
    let mut has_history = first_producing.is_some();
    let mut oil: StreamModel;
    let mut gas: StreamModel;
    if mode == ForecastMode::TypeCurve || (hist.is_empty() && i.type_curve.is_some()) {
        let Some((tc_oil, tc_gas)) = i.type_curve else {
            return Err(Refused::new(
                "type_curve_required",
                "Type curve mode needs a type curve.",
            ));
        };
        oil = StreamModel::arps(tc_oil);
        gas = StreamModel::arps(tc_gas);
        t_start = 0;
        mode = ForecastMode::TypeCurve;
        has_history = false;
        notes.push("Type curve from first production".to_string());
    } else {
        let series = |f: fn(&ProdMonth) -> f64| -> Vec<StreamMonth> {
            hist.iter()
                .map(|h| StreamMonth {
                    t: t_of(&h.month),
                    month: h.month.clone(),
                    vol: f(h),
                    days_on: h.days.unwrap_or(0.0),
                })
                .collect()
        };
        let opts = StreamOpts {
            dmin,
            anchor_months,
            b_max: knobs.fit_b_max,
            window: i.fit_window_months,
            form: i.form,
        };
        let oil_fit = fit_stream(&series(|h| h.oil), &opts)?;
        let gas_fit = fit_stream(&series(|h| h.gas), &opts)?;
        if hist.iter().any(|h| h.water > 0.0) {
            let water_opts = StreamOpts {
                form: None,
                dmin,
                anchor_months,
                b_max: knobs.fit_b_max,
                window: i.fit_window_months,
            };
            water = Some(StreamModel::Fit(fit_stream(
                &series(|h| h.water),
                &water_opts,
            )?));
        }
        if oil_fit.refused && gas_fit.refused {
            notes.push(NOT_ENOUGH_HISTORY.to_string());
        } else {
            let used = oil_fit.months.unwrap_or(0).max(gas_fit.months.unwrap_or(0));
            notes.push(format!(
                "Auto-fit on {used} months; qi anchored to the last {anchor_months} months' average rate."
            ));
            for (name, s) in [("Oil", &oil_fit), ("Gas", &gas_fit)] {
                if s.anchor_clamped {
                    notes.push(format!(
                        "{name}: the 0.33-3 anchor clamp bound, so the fit does not reach the recent rate."
                    ));
                }
            }
        }
        oil = StreamModel::Fit(oil_fit);
        gas = StreamModel::Fit(gas_fit);
    }
    let rebase = |s: &StreamModel, o: &PartialArps| -> EResult<StreamModel> {
        let given = o.stripped();
        let rate_now = stream_rate(s, f64::from(t_start) + 0.5);
        let mut next = match s {
            StreamModel::Seg(_) => StreamFit {
                p: DEF_STREAM,
                ..StreamFit::default()
            },
            StreamModel::Fit(f) => *f,
        };
        next.p.qi = given.qi.unwrap_or(next.p.qi);
        next.p.di = given.di.unwrap_or(next.p.di);
        next.p.b = given.b.unwrap_or(next.p.b);
        next.p.dmin = given.dmin.unwrap_or(next.p.dmin);
        if given.form.is_some() {
            next.p.form = given.form;
        }
        next.refused = false;
        if given.qi.is_none() {
            next.p.qi = rate_now;
        }
        next.shift = Some(f64::from(t_start));
        assert_arps(&next.p, "Override", &knobs)?;
        Ok(StreamModel::Fit(next))
    };
    if let Some(o) = &i.oil_override
        && !o.stripped().is_empty()
    {
        oil = rebase(&oil, o)?;
        notes.push(if o.qi.is_some() {
            "Oil rate set manually from the forecast start.".to_string()
        } else {
            "Oil decline set manually; the rate is held at today's forecast rate.".to_string()
        });
        if mode != ForecastMode::TypeCurve {
            mode = ForecastMode::Manual;
        }
    }
    if let Some(o) = &i.gas_override
        && !o.stripped().is_empty()
    {
        gas = rebase(&gas, o)?;
        notes.push(if o.qi.is_some() {
            "Gas rate set manually from the forecast start.".to_string()
        } else {
            "Gas decline set manually; the rate is held at today's forecast rate.".to_string()
        });
        if mode != ForecastMode::TypeCurve {
            mode = ForecastMode::Manual;
        }
    }
    let shift = Some(f64::from(t_start));
    if let Some(s) = &i.seg_oil
        && !s.segments.is_empty()
    {
        oil = StreamModel::Seg(SegmentedStream {
            segments: s.segments.clone(),
            shift,
            end_months: s.end_months,
        });
        mode = ForecastMode::Segments;
        notes.push(format!(
            "Oil: {} segment(s) from the forecast start.",
            s.segments.len()
        ));
    }
    if let Some(s) = &i.seg_gas
        && !s.segments.is_empty()
    {
        gas = StreamModel::Seg(SegmentedStream {
            segments: s.segments.clone(),
            shift,
            end_months: s.end_months,
        });
        mode = ForecastMode::Segments;
        notes.push(format!(
            "Gas: {} segment(s) from the forecast start.",
            s.segments.len()
        ));
    }
    if let Some(s) = &i.seg_water
        && !s.segments.is_empty()
    {
        water = Some(StreamModel::Seg(SegmentedStream {
            segments: s.segments.clone(),
            shift,
            end_months: s.end_months,
        }));
    }
    let ratios = i.ratios.clone();
    if let Some(r) = &ratios {
        if r.gor.as_ref().is_some_and(|t| !t.is_empty()) {
            notes.push("Gas forecast from oil × GOR trend.".to_string());
        }
        if r.wor.as_ref().is_some_and(|t| !t.is_empty())
            || r.water_cut.as_ref().is_some_and(|t| !t.is_empty())
        {
            notes.push("Water forecast from a ratio trend.".to_string());
        }
    }
    Ok(ForecastParams {
        oil,
        gas,
        water,
        ratios,
        t_start,
        first_prod_month: first_prod,
        mode,
        notes,
        has_history,
    })
}

// ---------- ownership (ruling 59) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    #[default]
    Start,
    Month,
    Payout,
    LeaseEnd,
    /// Starts once the cash flow so far, discounted at `irr_hurdle`, is worth at least nothing.
    Irr,
    /// Starts once `cum_boe` gross BOE has been produced from the first forecast month.
    Volume,
}
impl Trigger {
    /// The triggers that move the interest on a result of the run (not on a date).
    pub fn is_hurdle(self) -> bool {
        matches!(self, Trigger::Payout | Trigger::Irr | Trigger::Volume)
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OwnershipStep {
    /// Ruling 59: `lease_end` is new. An ORRI's revenue ends at that month; a working interest ends with ARO.
    pub trigger: Trigger,
    pub month: Option<String>,
    pub payout_multiple: Option<f64>,
    pub payout_usd: Option<f64>,
    /// Payout on the gross (8/8) cash flow instead of the net.
    pub payout_gross: bool,
    /// Investments count in what must be paid out (`None`: yes). Off, payout is the first month cash flow is positive.
    pub payout_invest: Option<bool>,
    /// Interest on the balance still to pay out, and a discount rate on the flows counted, a year.
    pub payout_interest: Option<f64>,
    pub payout_disc: Option<f64>,
    pub irr_hurdle: Option<f64>,
    pub cum_boe: Option<f64>,
    pub wi: f64,
    pub nri: Option<f64>,
    /// Revenue interests by product; `None` means `nri`.
    pub nri_oil: Option<f64>,
    pub nri_gas: Option<f64>,
    pub nri_ngl: Option<f64>,
    pub capex_wi: Option<f64>,
    pub label: Option<String>,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ownership {
    pub royalty: f64,
    pub orri: f64,
    pub other: f64,
    pub steps: Vec<OwnershipStep>,
}
/// Which interest a stream is figured on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StreamBasis {
    #[default]
    Nri,
    Wi,
    Gross,
}
/// Streams settings; `None` is the usual basis (taxes on NRI, costs on WI).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Streams {
    /// Severance and production taxes (and a tax model's dollar rates and local tax).
    pub tax: Option<StreamBasis>,
    pub ad_val: Option<StreamBasis>,
    /// Operating costs: lease operating, water, overhead.
    pub opex: Option<StreamBasis>,
    pub capex: Option<StreamBasis>,
}
pub fn nri_of(step: &OwnershipStep, o: &Ownership) -> f64 {
    step.nri
        .unwrap_or_else(|| (step.wi * (1.0 - o.royalty - o.orri - o.other)).max(0.0))
}
pub fn simple_ownership(wi: f64, nri: f64) -> Ownership {
    Ownership {
        steps: vec![OwnershipStep {
            trigger: Trigger::Start,
            wi,
            nri: Some(nri),
            ..OwnershipStep::default()
        }],
        ..Ownership::default()
    }
}

// ---------- taxes (ruling 60) ----------

/// The rest of a tax model, on top of the percentages.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SevTerms {
    /// $ a barrel of oil and NGL, $ an mcf of gas.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oil_per_bbl: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gas_per_mcf: Option<f64>,
    /// Local (county, school, ad valorem) tax, a fraction of revenue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local: Option<f64>,
    /// Local tax on revenue less the severance tax paid, not on the whole revenue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_after_sev: Option<bool>,
    /// Sliding scales and tranches: the oil or gas rate set by price or by daily rate (see `scaled_rate`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scales: Option<Vec<TaxScale>>,
    /// Dollars of tax credit used up month by month before any of these taxes is paid.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit_pool: Option<f64>,
}
impl SevTerms {
    fn any(&self) -> bool {
        let set = |x: Option<f64>| x.is_some_and(|v| v != 0.0);
        set(self.oil_per_bbl)
            || set(self.gas_per_mcf)
            || set(self.local)
            || self.scales.as_ref().is_some_and(|x| !x.is_empty())
            || set(self.credit_pool)
    }
    /// These terms, with `base` where one is missing.
    fn over(&self, base: &SevTerms) -> SevTerms {
        SevTerms {
            oil_per_bbl: self.oil_per_bbl.or(base.oil_per_bbl),
            gas_per_mcf: self.gas_per_mcf.or(base.gas_per_mcf),
            local: self.local.or(base.local),
            local_after_sev: self.local_after_sev.or(base.local_after_sev),
            scales: self.scales.clone().or_else(|| base.scales.clone()),
            credit_pool: self.credit_pool.or(base.credit_pool),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScaleStream {
    Oil,
    Gas,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScaleBy {
    Price,
    Rate,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScaleKind {
    /// The whole volume at the tier's rate.
    Sliding,
    /// Each slice of the daily rate at its own rate.
    Tranche,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxTier {
    pub up_to: Option<f64>,
    pub rate: f64,
}
/// Tiers in order; the last may have no top. Price in $/bbl or $/mcf; rate in bbl/d or mcf/d, gross.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TaxScale {
    pub stream: ScaleStream,
    pub by: ScaleBy,
    pub kind: ScaleKind,
    pub tiers: Vec<TaxTier>,
}
/// The rate a scale gives at this price and gross daily rate.
pub fn scaled_rate(sc: &TaxScale, price: f64, per_day: f64) -> f64 {
    let v = if sc.by == ScaleBy::Price {
        price
    } else {
        per_day
    };
    let (Some(first), Some(last)) = (sc.tiers.first(), sc.tiers.last()) else {
        return 0.0;
    };
    if sc.kind == ScaleKind::Sliding || sc.by == ScaleBy::Price {
        return sc
            .tiers
            .iter()
            .find(|x| x.up_to.is_none_or(|top| v <= top))
            .unwrap_or(last)
            .rate;
    }
    if v.is_nan() || v <= 0.0 {
        return first.rate;
    }
    let mut left = v;
    let mut from = 0.0;
    let mut tax = 0.0;
    for t in &sc.tiers {
        let top = t.up_to.unwrap_or(f64::INFINITY);
        let slice = left.min(top - from).max(0.0);
        tax += slice * t.rate;
        left -= slice;
        from = top;
        if left <= 0.0 {
            break;
        }
    }
    tax / v
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SeveranceRates {
    pub oil: f64,
    pub gas: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ngl: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(flatten)]
    pub terms: SevTerms,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Incentive {
    pub id: String,
    pub label: String,
    pub oil: f64,
    pub gas: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ngl: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(flatten)]
    pub terms: SevTerms,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateSeverance {
    pub state: String,
    pub name: String,
    /// Ruling 60: the seed values are the old app's and unverified (section 5 #20).
    pub reviewed_on: Option<String>,
    pub base: SeveranceRates,
    #[serde(default)]
    pub incentives: Vec<Incentive>,
}
pub type SeveranceTable = BTreeMap<String, StateSeverance>;
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SevSource {
    #[default]
    Market,
    State,
    Case,
    /// A tax model of the project's, given in `model`.
    Model,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SeveranceChoice {
    pub source: SevSource,
    /// For `Model`: its rates, and its name for the basis.
    pub model: Option<(String, SeveranceRates)>,
    pub state: Option<String>,
    pub incentive: Option<String>,
    pub incentive_until: Option<String>,
    pub oil: Option<f64>,
    pub gas: Option<f64>,
    pub ngl: Option<f64>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct SeveranceResult {
    pub oil: f64,
    pub gas: f64,
    pub ngl: f64,
    pub basis: String,
    /// The rest of the model, when it has it.
    pub extra: Option<SevTerms>,
    /// Ruling 60, defect 23: said when NGL falls back to the oil rate.
    pub ngl_note: Option<&'static str>,
}
const NGL_FALLBACK: &str = "NGL at the oil rate, since no NGL rate is given.";
/// Precedence: case over state over market. An incentive with an end month reverts to base after it.
pub fn severance_for(
    choice: &SeveranceChoice,
    market: &Market,
    month: &str,
    table: Option<&SeveranceTable>,
) -> SeveranceResult {
    let out =
        |oil: f64, gas: f64, ngl: Option<f64>, basis: String, extra: SevTerms| SeveranceResult {
            oil,
            gas,
            ngl: ngl.unwrap_or(oil),
            basis,
            extra: extra.any().then_some(extra),
            ngl_note: if ngl.is_none() {
                Some(NGL_FALLBACK)
            } else {
                None
            },
        };
    let none = SevTerms::default;
    if choice.source == SevSource::Model
        && let Some((name, m)) = &choice.model
    {
        return out(m.oil, m.gas, m.ngl, name.clone(), m.terms.clone());
    }
    if choice.source == SevSource::Case
        && let (Some(o), Some(g)) = (choice.oil, choice.gas)
    {
        return out(o, g, choice.ngl, "case".to_string(), none());
    }
    if choice.source == SevSource::State
        && let Some(state) = choice.state.as_deref().filter(|s| !s.is_empty())
        && let Some(st) = table.and_then(|t| t.get(&state.to_uppercase()))
    {
        let inc = choice
            .incentive
            .as_deref()
            .and_then(|id| st.incentives.iter().find(|i| i.id == id));
        if let Some(inc) = inc {
            let active = match choice.incentive_until.as_deref().filter(|u| !u.is_empty()) {
                None => true,
                Some(u) => month <= ym(u),
            };
            if active {
                return out(
                    inc.oil,
                    inc.gas,
                    inc.ngl,
                    format!("{} · {}", st.state, inc.label),
                    inc.terms.over(&st.base.terms),
                );
            }
        }
        return out(
            st.base.oil,
            st.base.gas,
            st.base.ngl,
            format!("{} statutory", st.state),
            st.base.terms.clone(),
        );
    }
    out(
        market.sev_tax_oil_pct,
        market.sev_tax_gas_pct,
        market.sev_tax_ngl_pct,
        "market".to_string(),
        none(),
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TangibleMethod {
    Macrs7,
    Uop,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DepletionMethod {
    Cost,
    Percentage,
    Greater,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IncomeTaxParams {
    pub enabled: bool,
    pub federal_rate: f64,
    pub state_rate: f64,
    pub idc_pct: f64,
    pub idc_expense_pct: f64,
    pub tangible_method: TangibleMethod,
    pub depletion_method: DepletionMethod,
    pub percentage_depletion_rate: f64,
    pub percentage_depletion_net_income_cap: f64,
    pub leasehold_cost_usd: f64,
    pub loss_carryforward: bool,
    pub severance_deductible: bool,
}
/// On by default for analysis and shown both ways; never a NAV concept (rulings 15, 60).
pub const DEFAULT_INCOME_TAX: IncomeTaxParams = IncomeTaxParams {
    enabled: true,
    federal_rate: 0.21,
    state_rate: 0.0,
    idc_pct: 0.7,
    idc_expense_pct: 1.0,
    tangible_method: TangibleMethod::Macrs7,
    depletion_method: DepletionMethod::Greater,
    percentage_depletion_rate: 0.15,
    percentage_depletion_net_income_cap: 1.0,
    leasehold_cost_usd: 0.0,
    loss_carryforward: true,
    severance_deductible: true,
};
pub const MACRS_7: [f64; 8] = [
    0.1429, 0.2449, 0.1749, 0.1249, 0.0893, 0.0892, 0.0893, 0.0446,
];
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TaxRow {
    pub idc_expense: f64,
    pub depreciation: f64,
    pub depletion: f64,
    pub taxable_income: f64,
    pub income_tax: f64,
    pub carryforward_used: f64,
}
fn idc_of(r: &EconRow, p: &IncomeTaxParams) -> f64 {
    match r.capex_split {
        Some((cap, idc)) => idc + (r.capex - cap) * p.idc_pct,
        None => r.capex * p.idc_pct,
    }
}
pub fn income_tax_rows(
    rows: &[EconRow],
    p: &IncomeTaxParams,
    remaining_boe_at_start: f64,
    boe_gas: f64,
) -> Vec<TaxRow> {
    if !p.enabled {
        return vec![TaxRow::default(); rows.len()];
    }
    let rate = p.federal_rate + p.state_rate * (1.0 - p.federal_rate);
    let mut dep = vec![0.0; rows.len()];
    let mut idc_deferred = vec![0.0; rows.len()];
    let mut basis_left = p.leasehold_cost_usd;
    let mut boe_left = remaining_boe_at_start;
    let mut carry = 0.0;
    for (i, row) in rows.iter().enumerate() {
        let capex = row.capex;
        if capex <= 0.0 {
            continue;
        }
        let idc = idc_of(row, p);
        let tangible = capex - idc;
        let deferred_idc = idc * (1.0 - p.idc_expense_pct);
        for k in 0..60 {
            if i + k < rows.len() {
                idc_deferred[i + k] += deferred_idc / 60.0;
            }
        }
        if p.tangible_method == TangibleMethod::Macrs7 {
            // Capital that goes into service later depreciates from then (its tangible share, pro rata).
            let tang_share = tangible / capex;
            let mut parts: Vec<(f64, usize)> = row
                .capex_later
                .iter()
                .map(|(usd, months)| (usd * tang_share, i + months))
                .collect();
            let later: f64 = parts.iter().map(|x| x.0).sum();
            parts.push((tangible - later, i));
            for (amt, from) in parts {
                for (y, share) in MACRS_7.iter().enumerate() {
                    for m in 0..12 {
                        let idx = from + y * 12 + m;
                        if idx < rows.len() {
                            dep[idx] += (amt * share) / 12.0;
                        }
                    }
                }
            }
        } else {
            basis_left += tangible;
        }
    }
    rows.iter()
        .enumerate()
        .map(|(i, r)| {
            let idc_expense = if r.capex > 0.0 {
                idc_of(r, p) * p.idc_expense_pct
            } else {
                0.0
            };
            let boe_this_month = r.net_oil + r.net_gas / boe_gas;
            let mut cost_depl = 0.0;
            if basis_left > 0.0 && boe_left > 0.0 && boe_this_month > 0.0 {
                cost_depl = basis_left.min(basis_left * (boe_this_month / boe_left));
            }
            let gross_income = r.gross_rev - if p.severance_deductible { r.taxes } else { 0.0 };
            let net_before_depl =
                gross_income - r.loe - r.overhead - idc_expense - dep[i] - idc_deferred[i];
            let pct_depl = (gross_income * p.percentage_depletion_rate)
                .min(net_before_depl * p.percentage_depletion_net_income_cap)
                .max(0.0);
            let depletion = match p.depletion_method {
                DepletionMethod::Cost => cost_depl,
                DepletionMethod::Percentage => pct_depl,
                DepletionMethod::Greater => cost_depl.max(pct_depl),
            };
            if depletion > 0.0 && cost_depl > 0.0 && depletion == cost_depl {
                basis_left -= cost_depl;
            }
            boe_left = (boe_left - boe_this_month).max(0.0);
            let mut taxable = net_before_depl - depletion - r.aro;
            let mut carry_used = 0.0;
            if p.loss_carryforward {
                if taxable < 0.0 {
                    carry += -taxable;
                    taxable = 0.0;
                } else if carry > 0.0 {
                    carry_used = carry.min(taxable);
                    carry -= carry_used;
                    taxable -= carry_used;
                }
            } else {
                taxable = taxable.max(0.0);
            }
            TaxRow {
                idc_expense,
                depreciation: dep[i] + idc_deferred[i],
                depletion,
                taxable_income: taxable,
                income_tax: taxable * rate,
                carryforward_used: carry_used,
            }
        })
        .collect()
}

// ---------- case economics (ruling 58) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Market {
    pub oil_diff: f64,
    pub gas_diff: f64,
    pub btu_factor: f64,
    pub ngl_pct_wti: f64,
    pub ngl_yield_bbl_per_mmcf: f64,
    pub gathering_per_mcf: f64,
    pub transport_per_bbl: f64,
    pub sev_tax_oil_pct: f64,
    pub sev_tax_gas_pct: f64,
    pub sev_tax_ngl_pct: Option<f64>,
    pub ad_val_pct: f64,
    pub water_disposal_per_bbl: Option<f64>,
    /// Share of wellhead gas used as fuel, flared or taken out in processing (0 when `None`).
    pub shrink_pct: Option<f64>,
    /// Processing fee per wellhead mcf.
    pub processing_per_mcf: Option<f64>,
    /// Percent-of-proceeds: the producer's share of residue gas and NGL value (1 when `None`).
    pub pop_pct: Option<f64>,
    /// NGL transport and fractionation, per bbl.
    pub ngl_tf_per_bbl: Option<f64>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LimitMode {
    #[default]
    Cashflow,
    Rate,
    Both,
    None,
}
/// What a case says of its limit; anything unsaid falls to the defaults of ruling 58.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct EconLimit {
    pub mode: Option<LimitMode>,
    pub loss_usd: Option<f64>,
    pub consecutive_months: Option<i64>,
    pub min_rate_boe_per_day: Option<f64>,
    pub max_life_months: Option<i32>,
    /// The limit is not tested before this many months from the first forecast month.
    pub min_life_months: Option<i32>,
    /// Minimum gross oil (bbl/d) and gas (mcf/d) rates; with the BOE rate, the case ends when every minimum set is missed.
    pub min_oil_per_day: Option<f64>,
    pub min_gas_per_day: Option<f64>,
    /// Leave overhead out of the cash flow the limit tests (it is still charged).
    pub exclude_overhead: Option<bool>,
    /// First run of losing months, or on to the last month that clears the limit.
    pub cut: Option<LimitCut>,
    /// The month (as a month index, see `to_index`) the case stops whatever its cash flow.
    pub stop_month: Option<i32>,
}
/// Where a cash-flow limit cuts the case.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LimitCut {
    #[default]
    First,
    Last,
    /// Stop where cumulative cash flow peaks (max cum cash flow).
    Max,
}
/// Ruling 63: all fifteen knobs, each neutral by default. Scenarios never touch the case.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AdjustKey {
    OilPriceMult,
    GasPriceMult,
    OilPriceAdd,
    GasPriceAdd,
    LoeMult,
    CapexMult,
    VolumeMult,
    DeclineMult,
    DelayMonths,
    CostEscPct,
    OverheadMult,
    AroMult,
    WaterMult,
    NglYieldMult,
    DminAdd,
}
impl AdjustKey {
    pub fn name(self) -> &'static str {
        match self {
            AdjustKey::OilPriceMult => "oilPriceMult",
            AdjustKey::GasPriceMult => "gasPriceMult",
            AdjustKey::OilPriceAdd => "oilPriceAdd",
            AdjustKey::GasPriceAdd => "gasPriceAdd",
            AdjustKey::LoeMult => "loeMult",
            AdjustKey::CapexMult => "capexMult",
            AdjustKey::VolumeMult => "volumeMult",
            AdjustKey::DeclineMult => "declineMult",
            AdjustKey::DelayMonths => "delayMonths",
            AdjustKey::CostEscPct => "costEscPct",
            AdjustKey::OverheadMult => "overheadMult",
            AdjustKey::AroMult => "aroMult",
            AdjustKey::WaterMult => "waterMult",
            AdjustKey::NglYieldMult => "nglYieldMult",
            AdjustKey::DminAdd => "dminAdd",
        }
    }
    pub fn parse(s: &str) -> Option<AdjustKey> {
        ADJUST_KEYS.iter().map(|m| m.key).find(|k| k.name() == s)
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Adjust(pub [Option<f64>; 15]);
impl Adjust {
    pub fn get(&self, k: AdjustKey) -> Option<f64> {
        self.0[k as usize]
    }
    pub fn set(&mut self, k: AdjustKey, v: f64) {
        self.0[k as usize] = Some(v);
    }
    pub fn with(mut self, k: AdjustKey, v: f64) -> Self {
        self.set(k, v);
        self
    }
    pub fn of(k: AdjustKey, v: f64) -> Self {
        Adjust::default().with(k, v)
    }
    /// `{...self, ...over}`.
    pub fn over(&self, over: &Adjust) -> Adjust {
        let mut out = *self;
        for (i, v) in over.0.iter().enumerate() {
            if v.is_some() {
                out.0[i] = *v;
            }
        }
        out
    }
    fn or(&self, k: AdjustKey, neutral: f64) -> f64 {
        self.get(k).unwrap_or(neutral)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdjustKind {
    Mult,
    AddUsd,
    Months,
    Pct,
    AddFrac,
}
impl AdjustKind {
    pub fn word(self) -> &'static str {
        match self {
            AdjustKind::Mult => "mult",
            AdjustKind::AddUsd => "add_usd",
            AdjustKind::Months => "months",
            AdjustKind::Pct => "pct",
            AdjustKind::AddFrac => "add_frac",
        }
    }
}
pub struct AdjustMeta {
    pub key: AdjustKey,
    pub label: &'static str,
    pub kind: AdjustKind,
    pub neutral: f64,
}
pub const ADJUST_KEYS: [AdjustMeta; 15] = [
    AdjustMeta {
        key: AdjustKey::OilPriceMult,
        label: "Oil price",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::GasPriceMult,
        label: "Gas price",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::OilPriceAdd,
        label: "Oil price adder ($/bbl)",
        kind: AdjustKind::AddUsd,
        neutral: 0.0,
    },
    AdjustMeta {
        key: AdjustKey::GasPriceAdd,
        label: "Gas price adder ($/MMBtu)",
        kind: AdjustKind::AddUsd,
        neutral: 0.0,
    },
    AdjustMeta {
        key: AdjustKey::LoeMult,
        label: "Operating cost",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::CapexMult,
        label: "Capital",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::VolumeMult,
        label: "Volumes / EUR",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::DeclineMult,
        label: "Decline rate (Di)",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::DelayMonths,
        label: "Development timing (months)",
        kind: AdjustKind::Months,
        neutral: 0.0,
    },
    AdjustMeta {
        key: AdjustKey::CostEscPct,
        label: "Cost escalation (annual)",
        kind: AdjustKind::Pct,
        neutral: 0.0,
    },
    AdjustMeta {
        key: AdjustKey::OverheadMult,
        label: "Overhead",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::AroMult,
        label: "Plugging cost",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::WaterMult,
        label: "Water volumes",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::NglYieldMult,
        label: "NGL yield",
        kind: AdjustKind::Mult,
        neutral: 1.0,
    },
    AdjustMeta {
        key: AdjustKey::DminAdd,
        label: "Terminal decline (additive)",
        kind: AdjustKind::AddFrac,
        neutral: 0.0,
    },
];
pub fn adjust_meta(k: AdjustKey) -> &'static AdjustMeta {
    &ADJUST_KEYS[k as usize]
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CapexEntry {
    pub month: String,
    pub usd: f64,
    pub note: Option<String>,
    /// `escalate !== false`.
    pub escalate: bool,
    /// The intangible (IDC) share of this investment for income tax; `None` uses the tax's IDC share.
    pub intangible_pct: Option<f64>,
    /// This investment's own working interest instead of the case's.
    pub wi: Option<f64>,
    /// Months after it is spent before it goes into service, when its tangible part starts to depreciate.
    pub in_service_months: usize,
}
/// How volumes and discounting are figured (see the TypeScript `Conventions`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VolumeConv {
    #[default]
    Midpoint,
    Calendar,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DiscountConv {
    #[default]
    MidMonth,
    EndMonth,
    Continuous,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Conventions {
    pub volumes: VolumeConv,
    pub discount: DiscountConv,
    /// Days since 1970-01-01 of the discount date; `None`: the first day of the first forecast month.
    pub discount_day: Option<i64>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Multipliers {
    pub case: f64,
    pub oil: f64,
    pub gas: f64,
    pub water: f64,
}
impl Default for Multipliers {
    fn default() -> Self {
        Self {
            case: 1.0,
            oil: 1.0,
            gas: 1.0,
            water: 1.0,
        }
    }
}
/// Days since 1970-01-01 of a civil date.
pub fn day_number(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}
/// Days since 1970-01-01 of the first day of month index `i` (see `to_index`).
pub fn month_day(i: i32) -> i64 {
    day_number(
        i64::from(i.div_euclid(12)),
        i64::from(i.rem_euclid(12) + 1),
        1,
    )
}
/// Days since 1970-01-01 of a date "YYYY-MM-DD".
pub fn date_day(d: &str) -> i64 {
    let y: i64 = d.get(..4).and_then(|s| s.parse().ok()).unwrap_or(1970);
    let m: i64 = d.get(5..7).and_then(|s| s.parse().ok()).unwrap_or(1);
    let dd: i64 = d.get(8..10).and_then(|s| s.parse().ok()).unwrap_or(1);
    day_number(y, m, dd)
}
const GL_X: [f64; 5] = [
    -0.906179845938664,
    -0.5384693101056831,
    0.0,
    0.5384693101056831,
    0.906179845938664,
];
const GL_W: [f64; 5] = [
    0.23692688505618908,
    0.47862867049936647,
    0.5688888888888889,
    0.47862867049936647,
    0.23692688505618908,
];
/// Integral of f from a to b (five-point Gauss-Legendre in two halves), as the TypeScript `integrate`.
pub fn integrate(f: impl Fn(f64) -> f64, a: f64, b: f64) -> f64 {
    let mut out = 0.0;
    let half = (b - a) / 2.0;
    for (lo, hi) in [(a, a + half), (a + half, b)] {
        let c = (lo + hi) / 2.0;
        let h = (hi - lo) / 2.0;
        for k in 0..5 {
            out += GL_W[k] * f(c + h * GL_X[k]) * h;
        }
    }
    out
}
/// Discount factors for cash at the end of each row's month and capital at its start (TypeScript `discountFactors`).
pub fn discount_factors(months: &[i32], rate: f64, conv: &Conventions) -> (Vec<f64>, Vec<f64>) {
    if conv.discount == DiscountConv::MidMonth {
        let mr = (1.0 + rate).powf(1.0 / 12.0) - 1.0;
        let f: Vec<f64> = (0..months.len())
            .map(|i| 1.0 / (1.0 + mr).powf(i as f64 + 0.5))
            .collect();
        return (f.clone(), f);
    }
    let d0 = conv
        .discount_day
        .unwrap_or_else(|| months.first().map_or(0, |m| month_day(*m)));
    let fac = |days: i64| {
        let d = days as f64;
        if conv.discount == DiscountConv::Continuous {
            (-rate * d / 365.25).exp()
        } else {
            (1.0 + rate).powf(-d / 365.25)
        }
    };
    (
        months.iter().map(|m| fac(month_day(m + 1) - d0)).collect(),
        months.iter().map(|m| fac(month_day(*m) - d0)).collect(),
    )
}
/// Present value of rows' flows, capital split out to sit at the start of its month (TypeScript `pvRows`).
pub fn pv_rows(months: &[i32], capex: &[f64], flow: &[f64], rate: f64, conv: &Conventions) -> f64 {
    if conv.discount == DiscountConv::MidMonth {
        return pv_of(flow, rate);
    }
    let (cash, cap) = discount_factors(months, rate, conv);
    let mut out = 0.0;
    for i in 0..flow.len() {
        out += (flow[i] + capex[i]) * cash[i] - capex[i] * cap[i];
    }
    out
}
fn irr_rows(months: &[i32], capex: &[f64], flow: &[f64], conv: &Conventions) -> Option<f64> {
    if !flow.iter().any(|x| *x < 0.0) || !flow.iter().any(|x| *x > 0.0) {
        return None;
    }
    let f = |r: f64| pv_rows(months, capex, flow, r, conv);
    let (mut lo, mut hi) = (-0.99, IRR_CEILING);
    if f(hi) > 0.0 {
        return Some(IRR_CEILING);
    }
    if f(lo) < 0.0 {
        return None;
    }
    for _ in 0..200 {
        let m = (lo + hi) / 2.0;
        if f(m) > 0.0 {
            lo = m;
        } else {
            hi = m;
        }
    }
    Some(((lo + hi) / 2.0).min(IRR_CEILING).max(-0.9999))
}
/// Scale a case by its case multiplier: costs and capital here, volumes (folded into the product multipliers) in
/// the monthly loop. As the TypeScript `scaleCase`.
fn scale_case(c: &CaseEconInput) -> Option<CaseEconInput> {
    let k = c.multipliers.case;
    if k == 1.0 || k.is_nan() || k < 0.0 {
        return None;
    }
    let mut o = c.clone();
    o.loe_fixed *= k;
    o.overhead_per_month *= k;
    o.aro_usd *= k;
    o.salvage_usd *= k;
    for x in &mut o.capex {
        x.usd *= k;
    }
    for x in &mut o.cost_steps {
        x.loe_fixed = x.loe_fixed.map(|v| v * k);
        x.overhead_per_month = x.overhead_per_month.map(|v| v * k);
    }
    for a in &mut o.adds {
        for x in &mut a.capex {
            x.1 *= k;
        }
        a.loe_delta_month *= k;
        a.aro_delta_usd *= k;
    }
    o.multipliers = Multipliers {
        case: 1.0,
        oil: c.multipliers.oil * k,
        gas: c.multipliers.gas * k,
        water: c.multipliers.water * k,
    };
    Some(o)
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProjectAdd {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub first_prod_month: String,
    pub risk: f64,
    pub oil: ArpsParams,
    pub gas: ArpsParams,
    pub capex: Vec<(String, f64)>,
    pub loe_delta_month: f64,
    pub aro_delta_usd: f64,
    pub arrest_pct: f64,
}
#[derive(Clone, Debug, Default)]
pub struct CaseEconInput {
    pub id: String,
    pub name: String,
    pub category: String,
    pub interest_type: String,
    pub wi: f64,
    pub nri: f64,
    pub ownership: Option<Ownership>,
    pub forecast: ForecastParams,
    pub market: Market,
    pub deck: Arc<Vec<PricePoint>>,
    pub as_of: String,
    pub months: Option<i32>,
    pub deck_extend: Option<DeckExtend>,
    pub rates: Option<Vec<f64>>,
    pub loe_fixed: f64,
    pub loe_var_boe: f64,
    pub overhead_per_month: f64,
    pub capex: Vec<CapexEntry>,
    pub aro_usd: f64,
    pub salvage_usd: f64,
    pub water_disposal_per_bbl: Option<f64>,
    pub econ_limit_usd: f64,
    pub econ_limit: Option<EconLimit>,
    pub cost_esc_pct: Option<f64>,
    pub sev_tax_oil_pct: Option<f64>,
    pub sev_tax_gas_pct: Option<f64>,
    pub sev_tax_ngl_pct: Option<f64>,
    pub ad_val_pct: Option<f64>,
    pub severance: Option<SeveranceChoice>,
    pub severance_table: Option<Arc<SeveranceTable>>,
    pub tax: Option<IncomeTaxParams>,
    pub adjust: Option<Adjust>,
    pub start_month: Option<String>,
    pub cum_oil: f64,
    pub cum_gas: f64,
    pub adds: Vec<ProjectAdd>,
    pub knobs: Option<ReserveKnobs>,
    /// Canadian Crown royalty, charged with the severance taxes (see `crown`).
    pub crown: Option<crown::CrownSpec>,
    /// Operating cost per gross barrel of oil and per mcf of sales gas.
    pub loe_oil_bbl: Option<f64>,
    pub loe_gas_mcf: Option<f64>,
    /// Costs, market terms and fixed prices that change by date (release 2: economics over time).
    pub cost_steps: Vec<CostStep>,
    pub market_steps: Vec<MarketStep>,
    pub price_steps: Vec<PriceStep>,
    /// Capital escalates at its own annual rate (`None`: `cost_esc_pct`).
    pub capex_esc_pct: Option<f64>,
    /// Escalation runs from this month (`None`: the first forecast month).
    pub esc_start: Option<String>,
    /// A net profits interest this working interest pays.
    pub npi: Option<NpiBurden>,
    pub conventions: Conventions,
    pub multipliers: Multipliers,
    /// Which interest taxes and costs are figured on.
    pub streams: Streams,
}

// ---------- economics over time (release 2) ----------

/// Operating costs from a month on. Each step holds until the next; a field left out keeps the value in
/// force before it. Values are in money of the step's own month: escalation runs from the later of the
/// step's month and the escalation start.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CostStep {
    pub from: String,
    pub loe_fixed: Option<f64>,
    pub loe_var_boe: Option<f64>,
    pub loe_oil_bbl: Option<f64>,
    pub loe_gas_mcf: Option<f64>,
    pub overhead_per_month: Option<f64>,
    pub water_per_bbl: Option<f64>,
}
/// Market terms that change from a month on; fields left out keep earlier values.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MarketPatch {
    pub oil_diff: Option<f64>,
    pub gas_diff: Option<f64>,
    pub btu_factor: Option<f64>,
    pub ngl_pct_wti: Option<f64>,
    pub ngl_yield_bbl_per_mmcf: Option<f64>,
    pub gathering_per_mcf: Option<f64>,
    pub transport_per_bbl: Option<f64>,
    pub sev_tax_oil_pct: Option<f64>,
    pub sev_tax_gas_pct: Option<f64>,
    pub sev_tax_ngl_pct: Option<f64>,
    pub ad_val_pct: Option<f64>,
    pub water_disposal_per_bbl: Option<f64>,
    pub shrink_pct: Option<f64>,
    pub processing_per_mcf: Option<f64>,
    pub pop_pct: Option<f64>,
    pub ngl_tf_per_bbl: Option<f64>,
}
impl MarketPatch {
    pub fn apply(&self, m: &mut Market) {
        macro_rules! set {
            ($($f:ident),*) => { $( if let Some(v) = self.$f { m.$f = v; } )* };
        }
        macro_rules! set_opt {
            ($($f:ident),*) => { $( if self.$f.is_some() { m.$f = self.$f; } )* };
        }
        set!(
            oil_diff,
            gas_diff,
            btu_factor,
            ngl_pct_wti,
            ngl_yield_bbl_per_mmcf,
            gathering_per_mcf,
            transport_per_bbl,
            sev_tax_oil_pct,
            sev_tax_gas_pct,
            ad_val_pct
        );
        set_opt!(
            sev_tax_ngl_pct,
            water_disposal_per_bbl,
            shrink_pct,
            processing_per_mcf,
            pop_pct,
            ngl_tf_per_bbl
        );
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MarketStep {
    pub from: String,
    pub market: MarketPatch,
}
/// A fixed realized price for a period, in place of deck less differential.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PriceStep {
    pub from: String,
    /// Last month the price holds, inclusive; `None` holds to the end.
    pub to: Option<String>,
    pub oil: Option<f64>,
    pub gas: Option<f64>,
    pub ngl: Option<f64>,
}
/// A net profits interest: the holder takes `pct` of profit once earlier losses (and capital, when
/// `recover_capex`) are made good. Paid as a burden in `taxes`, shown in `npi`.
#[derive(Clone, Debug, PartialEq)]
pub struct NpiBurden {
    pub pct: f64,
    pub recover_capex: bool,
    pub from: Option<String>,
}
impl Default for NpiBurden {
    fn default() -> Self {
        NpiBurden {
            pct: 0.0,
            recover_capex: true,
            from: None,
        }
    }
}
const COST_FIELDS: usize = 6;
/// The operating costs in force at month index `mi`, each with the month index its escalation runs from.
/// Order: fixed, per BOE, per bbl oil, per mcf gas, overhead, water per bbl.
fn costs_at(
    base: [f64; COST_FIELDS],
    steps: &[(i32, &CostStep)],
    mi: i32,
    esc_from: i32,
) -> ([f64; COST_FIELDS], [i32; COST_FIELDS]) {
    let mut v = base;
    let mut since = [esc_from; COST_FIELDS];
    for (from, st) in steps {
        if *from > mi {
            break;
        }
        let vals = [
            st.loe_fixed,
            st.loe_var_boe,
            st.loe_oil_bbl,
            st.loe_gas_mcf,
            st.overhead_per_month,
            st.water_per_bbl,
        ];
        for (k, x) in vals.iter().enumerate() {
            if let Some(x) = x {
                v[k] = *x;
                since[k] = (*from).max(esc_from);
            }
        }
    }
    (v, since)
}
fn sorted_by_from<T>(xs: &[T], from: impl Fn(&T) -> &str) -> Vec<(i32, &T)> {
    let mut out: Vec<(i32, &T)> = xs
        .iter()
        .filter(|x| !from(x).is_empty())
        .map(|x| (to_index(ym(from(x))), x))
        .collect();
    out.sort_by_key(|(k, _)| *k);
    out
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct EconRow {
    pub month: String,
    pub t: i32,
    pub oil: f64,
    pub gas: f64,
    pub ngl: f64,
    pub water: f64,
    pub net_oil: f64,
    pub net_gas: f64,
    pub net_ngl: f64,
    pub wi: f64,
    pub nri: f64,
    pub wti: f64,
    pub hh: f64,
    pub oil_price: f64,
    pub gas_price: f64,
    pub ngl_price: f64,
    pub gross_rev: f64,
    pub taxes: f64,
    pub sev_basis: String,
    pub loe: f64,
    pub water_cost: f64,
    pub overhead: f64,
    pub capex: f64,
    pub aro: f64,
    pub salvage: f64,
    pub net_cf: f64,
    pub cum_cf: f64,
    pub income_tax: f64,
    pub at_cf: f64,
    pub cum_at_cf: f64,
    pub payout: bool,
    /// The Crown royalty in this month, US dollars, included in `taxes`.
    pub crown: f64,
    /// The net profits interest paid this month, US dollars, included in `taxes`.
    pub npi: f64,
    /// Capital this month that carries its own intangible share, and that intangible amount (income tax).
    pub capex_split: Option<(f64, f64)>,
    /// Capital this month that goes into service later, and how many months on.
    pub capex_later: Vec<(f64, usize)>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Gross {
    pub oil: f64,
    pub gas: f64,
    pub ngl: f64,
    pub water: f64,
    pub boe: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AnnualRow {
    pub year: String,
    pub oil: f64,
    pub gas: f64,
    pub net_cf: f64,
    pub at_cf: f64,
}
/// By whole-percent discount rate.
pub type PvMap = BTreeMap<u32, f64>;
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CaseEcon {
    pub id: String,
    pub name: String,
    pub category: String,
    pub rows: Vec<EconRow>,
    pub life_months: usize,
    pub last_month: Option<String>,
    pub first_month: String,
    pub gross: Gross,
    pub net: Gross,
    pub eur_oil: f64,
    pub eur_gas: f64,
    pub revenue: f64,
    pub taxes: f64,
    pub loe: f64,
    pub water_cost: f64,
    pub capex: f64,
    pub aro: f64,
    pub salvage: f64,
    pub net_cf: f64,
    pub income_tax: f64,
    pub at_net_cf: f64,
    pub pv: PvMap,
    pub at_pv: PvMap,
    pub payout_months: Option<usize>,
    pub disc_payout_months: Option<usize>,
    pub irr: Option<f64>,
    pub at_irr: Option<f64>,
    pub ntm_cf: f64,
    pub decline_pct: f64,
    pub annual: Vec<AnnualRow>,
    pub economic_limit_hit: bool,
    pub limit_reason: Option<String>,
    pub projects: usize,
    pub reversion_month: Option<String>,
    pub tax_detail: Vec<TaxRow>,
    /// Ruling 59: an ORRI with no lease end, and any other note the run must carry.
    pub warnings: Vec<String>,
    /// Ruling 63: a decline knob moved and this case has flat, ramp or linear segments it did not reach.
    pub decline_partial: bool,
}
impl CaseEcon {
    pub fn pv10(&self) -> f64 {
        self.pv.get(&10).copied().unwrap_or(0.0)
    }
    pub fn at_pv10(&self) -> f64 {
        self.at_pv.get(&10).copied().unwrap_or(0.0)
    }
}

/// Ruling 58.
pub const RATES: [f64; 8] = [0.0, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25];
pub const IRR_CEILING: f64 = 20.0;
pub fn irr_monthly(cf: &[f64]) -> Option<f64> {
    if cf.len() < 2 {
        return None;
    }
    if !cf.iter().any(|x| *x < 0.0) || !cf.iter().any(|x| *x > 0.0) {
        return None;
    }
    let npv = |r: f64| -> f64 {
        cf.iter()
            .enumerate()
            .map(|(i, x)| x / (1.0 + r).powf(i as f64 + 0.5))
            .sum()
    };
    let v0 = npv(0.0);
    if !v0.is_finite() {
        return None;
    }
    if v0 == 0.0 {
        return Some(0.0);
    }
    let bisect = |a0: f64, b0: f64| -> f64 {
        let mut a = a0;
        let mut b = b0;
        for _ in 0..120 {
            let m = (a + b) / 2.0;
            if npv(a) * npv(m) <= 0.0 {
                b = m;
            } else {
                a = m;
            }
        }
        (a + b) / 2.0
    };
    let mut monthly: Option<f64> = None;
    if v0 > 0.0 {
        let mut lo = 0.0;
        let mut r = 0.0025;
        while r <= 2.0001 {
            if npv(r) <= 0.0 {
                monthly = Some(bisect(lo, r));
                break;
            }
            lo = r;
            r += if r < 0.1 { 0.0025 } else { 0.02 };
        }
        if monthly.is_none() {
            return Some(IRR_CEILING);
        }
    } else {
        let mut hi = 0.0;
        let mut r = -0.005;
        while r >= -0.95 {
            if npv(r) >= 0.0 {
                monthly = Some(bisect(r, hi));
                break;
            }
            hi = r;
            r -= 0.005;
        }
        monthly?;
    }
    let annual = (1.0 + monthly?).powi(12) - 1.0;
    if !annual.is_finite() {
        return None;
    }
    Some(annual.min(IRR_CEILING).max(-0.9999))
}
/// Mid-month, annual effective. i = 0 is the first forecast month (ruling 58).
pub fn pv_of(cf: &[f64], rate: f64) -> f64 {
    let mr = (1.0 + rate).powf(1.0 / 12.0) - 1.0;
    cf.iter()
        .enumerate()
        .map(|(i, x)| x / (1.0 + mr).powf(i as f64 + 0.5))
        .sum()
}

fn interest_dies_with_lease(t: &str) -> bool {
    t == "orri" || t == "other"
}

fn validate_streams(c: &CaseEconInput, knobs: &ReserveKnobs) -> EResult<()> {
    let streams = [
        ("Oil stream", Some(&c.forecast.oil)),
        ("Gas stream", Some(&c.forecast.gas)),
        ("Water stream", c.forecast.water.as_ref()),
    ];
    for (label, s) in streams {
        match s {
            Some(StreamModel::Seg(seg)) if !seg.segments.is_empty() => {
                for x in &seg.segments {
                    if x.kind == SegKind::Arps {
                        assert_arps(&x.arps(x.qi.unwrap_or(0.0)), label, knobs)?;
                    }
                }
            }
            Some(StreamModel::Fit(f)) => assert_arps(&f.p, label, knobs)?,
            _ => {}
        }
    }
    for a in &c.adds {
        assert_arps(&a.oil, &format!("{} oil", a.name), knobs)?;
        assert_arps(&a.gas, &format!("{} gas", a.name), knobs)?;
        if a.arrest_pct.is_nan() || a.arrest_pct < 0.0 || a.arrest_pct > 1.0 {
            return Err(Refused::new(
                "arrest_out_of_range",
                format!("{}: arrest must be between 0 and 1 (ruling 62).", a.name),
            ));
        }
    }
    if let Some(o) = &c.ownership {
        for s in &o.steps {
            if s.trigger == Trigger::LeaseEnd && s.month.as_deref().unwrap_or("").is_empty() {
                return Err(Refused::new(
                    "lease_end_month_required",
                    "A lease_end step needs its month (ruling 59).",
                ));
            }
        }
    }
    Ok(())
}

pub struct FinishMeta {
    pub hit: bool,
    pub limit_reason: Option<String>,
    pub reversion_month: Option<String>,
    pub projects: usize,
    pub warnings: Vec<String>,
    pub decline_partial: bool,
}

/// The minimum rates set, as words: "5 BOE/d", "2 bbl/d oil and 20 mcf/d gas".
fn rate_min_text(min_boe: f64, min_oil: f64, min_gas: f64) -> String {
    let mut xs: Vec<String> = Vec::new();
    if min_boe > 0.0 {
        xs.push(format!("{} BOE/d", js_string(min_boe)));
    }
    if min_oil > 0.0 {
        xs.push(format!("{} bbl/d oil", js_string(min_oil)));
    }
    if min_gas > 0.0 {
        xs.push(format!("{} mcf/d gas", js_string(min_gas)));
    }
    xs.join(" and ")
}

/// The limit cut at the last month that clears it: run with no cash-flow test (rate, stop date and lease end still
/// apply), find the last producing month whose operating cash flow clears the limit, and stop the month after it.
fn run_to_last_profit(
    c: &CaseEconInput,
    over: EconLimit,
    mode: LimitMode,
    loss: f64,
) -> EResult<CaseEcon> {
    let rest = EconLimit {
        cut: Some(LimitCut::First),
        mode: Some(if mode == LimitMode::Both {
            LimitMode::Rate
        } else {
            LimitMode::None
        }),
        ..over
    };
    let mut free_in = c.clone();
    free_in.econ_limit = Some(rest);
    let free = run_case(&free_in)?;
    let min_life = over.min_life_months.unwrap_or(0).max(1) as usize;
    let excl = over.exclude_overhead.unwrap_or(false);
    let mut last: Option<usize> = None;
    let mut produced_after = false;
    let max_cut = over.cut == Some(LimitCut::Max);
    let mut cum_cf = 0.0;
    let mut best = f64::NEG_INFINITY;
    for (i, r) in free.rows.iter().enumerate() {
        if max_cut {
            cum_cf += r.net_cf + if excl { r.overhead } else { 0.0 } + r.aro - r.salvage + loss;
            if !(r.oil > 0.0 || r.gas > 0.0) {
                continue;
            }
            if cum_cf >= best || i < min_life {
                best = best.max(cum_cf);
                last = Some(i);
                produced_after = false;
            } else {
                produced_after = true;
            }
            continue;
        }
        if !(r.oil > 0.0 || r.gas > 0.0) {
            continue;
        }
        let op = op_cf_of(r) + if excl { r.overhead } else { 0.0 };
        if op >= -loss || i < min_life {
            last = Some(i);
            produced_after = false;
        } else {
            produced_after = true;
        }
    }
    let is_wi = free.rows.iter().any(|r| r.wi > 0.0);
    // Max cum cash flow: a case that never produces has no economic life, so it carries no costs either.
    if max_cut
        && last.is_none()
        && is_wi
        && !free.rows.iter().any(|r| r.oil > 0.0 || r.gas > 0.0)
        && c.capex.is_empty()
    {
        let mut none = c.clone();
        none.econ_limit = Some(rest);
        none.months = Some(0);
        let mut out = run_case(&none)?;
        out.limit_reason = Some("it never produces".to_string());
        return Ok(out);
    }
    let Some(last) = last else { return Ok(free) };
    if !is_wi || !produced_after {
        return Ok(free);
    }
    let stop = free.rows[last + 1].month.clone();
    let stop_idx = to_index(&stop);
    if over.stop_month.is_some_and(|s| s <= stop_idx) {
        return Ok(free);
    }
    let mut again = c.clone();
    again.econ_limit = Some(EconLimit {
        stop_month: Some(stop_idx),
        ..rest
    });
    let mut out = run_case(&again)?;
    out.limit_reason = Some(if max_cut {
        format!("cumulative cash flow peaks in {}", free.rows[last].month)
    } else {
        format!(
            "the last month that clears the cash-flow limit is {}",
            free.rows[last].month
        )
    });
    Ok(out)
}

/// One line of capital in its month.
#[derive(Clone, Copy)]
struct Spend {
    usd: f64,
    escalate: bool,
    idc: Option<f64>,
    wi: Option<f64>,
    in_service: usize,
}
pub fn run_case(input: &CaseEconInput) -> EResult<CaseEcon> {
    let scaled = scale_case(input);
    let c = scaled.as_ref().unwrap_or(input);
    let knobs = c.knobs.unwrap_or(DEFAULT_KNOBS);
    validate_streams(c, &knobs)?;
    let over = c.econ_limit.unwrap_or_default();
    let lim_mode = over.mode.unwrap_or(LimitMode::Cashflow);
    let lim_loss = over.loss_usd.unwrap_or(c.econ_limit_usd);
    if matches!(over.cut, Some(LimitCut::Last | LimitCut::Max))
        && matches!(lim_mode, LimitMode::Cashflow | LimitMode::Both)
    {
        return run_to_last_profit(c, over, lim_mode, lim_loss);
    }
    let lim_min_oil = over.min_oil_per_day.unwrap_or(0.0);
    let lim_min_gas = over.min_gas_per_day.unwrap_or(0.0);
    let lim_excl_oh = over.exclude_overhead.unwrap_or(false);
    let lim_consecutive = over.consecutive_months.unwrap_or(3);
    let lim_min_rate = over.min_rate_boe_per_day.unwrap_or(0.0);
    let lim_max_life = over.max_life_months.unwrap_or(FORECAST_HORIZON_MONTHS);
    let lim_min_life = over.min_life_months.unwrap_or(0);
    let n = c
        .months
        .unwrap_or(FORECAST_HORIZON_MONTHS)
        .min(if lim_max_life != 0 {
            lim_max_life
        } else {
            FORECAST_HORIZON_MONTHS
        });
    // Ruling 58, defects 1 and 21: the first forecast month is the month after the as-of date.
    let start = to_index(ym(&c.as_of)) + 1;
    let adj = c.adjust.unwrap_or_default();
    let simple;
    let own: &Ownership = match &c.ownership {
        Some(o) if !o.steps.is_empty() => o,
        _ => {
            simple = simple_ownership(c.wi, c.nri);
            &simple
        }
    };
    let delay_f = adj.or(AdjustKey::DelayMonths, 0.0).max(0.0);
    let delay = js_round(delay_f) as i32;
    // Ruling 58, defect 24: the clock comes from data, not the category. A case with history continues
    // from its own months; one without starts at its start month, delayed by scenario.
    let clock_start = if c.forecast.has_history {
        to_index(&c.forecast.first_prod_month)
    } else {
        to_index(ym(c
            .start_month
            .as_deref()
            .unwrap_or(&c.forecast.first_prod_month)))
            + delay
    };
    let esc = adj
        .get(AdjustKey::CostEscPct)
        .or(c.cost_esc_pct)
        .unwrap_or(0.0);
    let cap_esc = adj
        .get(AdjustKey::CostEscPct)
        .or(c.capex_esc_pct)
        .or(c.cost_esc_pct)
        .unwrap_or(0.0);
    // Escalation runs from the first forecast month unless the case names its own start.
    let esc_from = c.esc_start.as_deref().map_or(start, |m| to_index(ym(m)));
    let esc_since =
        |from: i32, mi: i32, rate: f64| (1.0 + rate).powf(f64::from((mi - from).max(0)) / 12.0);
    let cost_steps = sorted_by_from(&c.cost_steps, |x| &x.from);
    let market_steps = sorted_by_from(&c.market_steps, |x| &x.from);
    let price_steps = sorted_by_from(&c.price_steps, |x| &x.from);
    let npi = c.npi.as_ref().filter(|k| k.pct > 0.0);
    let npi_from = npi
        .and_then(|k| k.from.as_deref())
        .filter(|m| !m.is_empty())
        .map(|m| to_index(ym(m)));
    let mut npi_acct = 0.0;
    let mut hurdle_flows: Vec<f64> = Vec::new();
    let mut hurdle_boe = 0.0;
    let cap_mult = adj.or(AdjustKey::CapexMult, 1.0);
    let loe_mult = adj.or(AdjustKey::LoeMult, 1.0);
    let vol_mult = adj.or(AdjustKey::VolumeMult, 1.0);
    let dec_mult = adj.or(AdjustKey::DeclineMult, 1.0);
    let oh_mult = adj.or(AdjustKey::OverheadMult, 1.0);
    let aro_mult = adj.or(AdjustKey::AroMult, 1.0);
    let water_mult = adj.or(AdjustKey::WaterMult, 1.0);
    let ngl_mult = adj.or(AdjustKey::NglYieldMult, 1.0);
    let dmin_add = adj.or(AdjustKey::DminAdd, 0.0);
    let oil_add = adj.or(AdjustKey::OilPriceAdd, 0.0);
    let oil_price_mult = adj.or(AdjustKey::OilPriceMult, 1.0);
    let gas_add = adj.or(AdjustKey::GasPriceAdd, 0.0);
    let gas_price_mult = adj.or(AdjustKey::GasPriceMult, 1.0);
    let price = DeckReader::new(&c.deck, c.deck_extend)?;
    let mut warnings: Vec<String> = Vec::new();

    let mut capex_by: HashMap<i32, Vec<Spend>> = HashMap::new();
    let mut push_cap = |month: &str, x: Spend| {
        let k = to_index(ym(month)) + delay;
        capex_by.entry(k).or_default().push(Spend {
            usd: x.usd * cap_mult,
            ..x
        });
    };
    for k in &c.capex {
        if !k.month.is_empty() {
            push_cap(
                &k.month,
                Spend {
                    usd: k.usd,
                    escalate: k.escalate,
                    idc: k.intangible_pct,
                    wi: k.wi,
                    in_service: k.in_service_months,
                },
            );
        }
    }
    for a in &c.adds {
        for (month, usd) in &a.capex {
            if !month.is_empty() {
                push_cap(
                    month,
                    Spend {
                        usd: *usd,
                        escalate: true,
                        idc: None,
                        wi: None,
                        in_service: 0,
                    },
                );
            }
        }
    }
    let calendar = c.conventions.volumes == VolumeConv::Calendar;
    let (k_oil, k_gas, k_water) = (c.multipliers.oil, c.multipliers.gas, c.multipliers.water);
    // A month's volume of a stream whose clock starts at month index `clock`, t months in.
    let vol_of = |rate: &dyn Fn(f64) -> f64, clock: i32, t: f64, mi: i32, days: f64| -> f64 {
        if !calendar {
            return rate(t + 0.5) * days;
        }
        let a = (month_day(mi) - month_day(clock)) as f64 / DAYS_PER_MONTH;
        integrate(rate, a, a + days / DAYS_PER_MONTH) * DAYS_PER_MONTH
    };
    let capex_last = capex_by.keys().copied().max();

    // Ruling 63: decline knobs reach a segmented stream's arps segments, not its flat, ramp or linear
    // ones, and the run says how many cases were only partly affected.
    let decline_moved = dec_mult != 1.0 || dmin_add != 0.0;
    let mut decline_partial = false;
    let bump = |dmin: Option<f64>| (dmin.unwrap_or(knobs.dmin_default) + dmin_add).max(0.005);
    let mut with_decline = |s: &StreamModel| -> StreamModel {
        if !decline_moved {
            return s.clone();
        }
        match s {
            StreamModel::Seg(seg) if !seg.segments.is_empty() => {
                if seg.segments.iter().any(|x| x.kind != SegKind::Arps) {
                    decline_partial = true;
                }
                StreamModel::Seg(SegmentedStream {
                    shift: seg.shift,
                    end_months: seg.end_months,
                    segments: seg
                        .segments
                        .iter()
                        .map(|x| {
                            if x.kind == SegKind::Arps {
                                Segment {
                                    di: Some(x.di.unwrap_or(0.3) * dec_mult),
                                    dmin: Some(bump(x.dmin)),
                                    ..x.clone()
                                }
                            } else {
                                x.clone()
                            }
                        })
                        .collect(),
                })
            }
            StreamModel::Seg(_) => s.clone(),
            StreamModel::Fit(f) => {
                let mut next = *f;
                next.p.di *= dec_mult;
                next.p.dmin = bump(Some(f.p.dmin));
                StreamModel::Fit(next)
            }
        }
    };
    let oil_s = with_decline(&c.forecast.oil);
    let gas_s = with_decline(&c.forecast.gas);
    let water_s = c.forecast.water.as_ref().map(&mut with_decline);
    let no_ratios = Ratios::default();
    let ratios = c.forecast.ratios.as_ref().unwrap_or(&no_ratios);

    let lease_end: Option<String> = own
        .steps
        .iter()
        .find(|s| s.trigger == Trigger::LeaseEnd)
        .and_then(|s| s.month.as_deref())
        .map(|m| ym(m).to_string());
    let lease_end_idx = lease_end.as_deref().map(to_index);
    if interest_dies_with_lease(&c.interest_type) && lease_end.is_none() {
        warnings.push(
            "This interest dies with the lease and no lease end is entered, so the figure assumes perpetuity (ruling 59)."
                .to_string(),
        );
    }

    let mut step_idx = 0usize;
    let mut payout_cum = 0.0;
    let mut payout_capex = 0.0;
    let mut payout_bal = 0.0;
    let mut payout_k = 0;
    let mut reversion_month: Option<String> = None;

    let mut rows: Vec<EconRow> = Vec::with_capacity(n.max(0) as usize);
    let mut cum = 0.0;
    let mut spent = 0.0;
    let mut neg_run: i64 = 0;
    let mut dead = false;
    let mut hit = false;
    let mut limit_reason: Option<String> = None;
    let mut ngl_note: Option<&'static str> = None;
    let mut pool_left: Option<f64> = None;
    let mut crown_st = crown::CrownState {
        cum_rev_cad: c
            .crown
            .as_ref()
            .and_then(|k| k.prior_revenue_cad)
            .unwrap_or(f64::NAN),
        cum_oil_m3: c.cum_oil * crown::M3_PER_BBL,
    };
    let fallback_choice = SeveranceChoice {
        source: if c.sev_tax_oil_pct.is_some() {
            SevSource::Case
        } else {
            SevSource::Market
        },
        oil: c.sev_tax_oil_pct,
        gas: c.sev_tax_gas_pct.or(c.sev_tax_oil_pct),
        ngl: c.sev_tax_ngl_pct,
        ..SeveranceChoice::default()
    };
    let choice = c.severance.as_ref().unwrap_or(&fallback_choice);
    let table = if c.severance.is_some() {
        c.severance_table.as_deref()
    } else {
        None
    };
    let mut i = 0;
    while i < n {
        let mi = start + i;
        let m = from_index(mi);
        let days = days_of_index(mi); // Ruling 55.
        let t = mi - clock_start;
        let tf = f64::from(t);
        let (p_wti, p_hh) = price.at(mi);
        for s in step_idx + 1..own.steps.len() {
            let st = &own.steps[s];
            if st.trigger == Trigger::Month
                && let Some(when) = st.month.as_deref()
                && !when.is_empty()
                && m.as_str() >= ym(when)
            {
                step_idx = s;
            }
        }
        let mut mk = c.market;
        for (from, st) in &market_steps {
            if *from > mi {
                break;
            }
            st.market.apply(&mut mk);
        }
        let step = &own.steps[step_idx];
        let wi = step.wi;
        let nri = nri_of(step, own);
        let nri_o = step.nri_oil.unwrap_or(nri);
        let nri_g = step.nri_gas.unwrap_or(nri);
        let nri_n = step.nri_ngl.unwrap_or(nri);
        let one_nri = nri_o == nri && nri_g == nri && nri_n == nri;
        let cap_wi = step.capex_wi.unwrap_or(wi);
        let is_wi = wi > 0.0;
        let e = esc_since(esc_from, mi, esc);
        let e_cap = esc_since(esc_from, mi, cap_esc);
        let (cs, cs_since) = costs_at(
            [
                c.loe_fixed,
                c.loe_var_boe,
                c.loe_oil_bbl.unwrap_or(0.0),
                c.loe_gas_mcf.unwrap_or(0.0),
                c.overhead_per_month,
                c.water_disposal_per_bbl
                    .or(mk.water_disposal_per_bbl)
                    .unwrap_or(0.0),
            ],
            &cost_steps,
            mi,
            esc_from,
        );
        let e_of = |k: usize| {
            if cs_since[k] == esc_from {
                e
            } else {
                esc_since(cs_since[k], mi, esc)
            }
        };
        // Ruling 58, defect 22: a cost-free interest never bears capital.
        let mut capex = 0.0;
        let mut capex_split: Option<(f64, f64)> = None;
        let mut capex_later: Vec<(f64, usize)> = Vec::new();
        if is_wi {
            for k in capex_by.get(&mi).into_iter().flatten() {
                let share = match c.streams.capex {
                    Some(StreamBasis::Nri) => nri,
                    Some(StreamBasis::Gross) => 1.0,
                    _ => k.wi.unwrap_or(cap_wi),
                };
                let amt = k.usd * if k.escalate { e_cap } else { 1.0 } * share;
                capex += amt;
                if k.in_service > 0 {
                    capex_later.push((amt, k.in_service));
                }
                if let Some(pct) = k.idc {
                    let (c0, i0) = capex_split.unwrap_or((0.0, 0.0));
                    capex_split = Some((c0 + amt, i0 + amt * pct));
                }
            }
        }

        // Ruling 59: lease_end. Revenue stops from that month; a working interest books ARO there.
        let mut book_aro = false;
        if !dead
            && let (Some(end), Some(end_idx)) = (lease_end.as_deref(), lease_end_idx)
            && mi >= end_idx
        {
            dead = true;
            hit = true;
            limit_reason = Some(format!("the lease ends {end}"));
            book_aro = is_wi;
        }
        if !dead
            && let Some(stop) = over.stop_month
            && mi >= stop
        {
            dead = true;
            hit = true;
            limit_reason = Some(format!("stopped at {}", from_index(stop)));
            book_aro = is_wi;
        }

        let mut oil = 0.0;
        let mut gas = 0.0;
        let mut water = 0.0;
        if !dead && t >= 0 {
            oil = vol_of(&|x| model_rate(&oil_s, x), clock_start, tf, mi, days) * vol_mult * k_oil;
            gas = match trend_at(ratios.gor.as_ref(), tf) {
                Some(gor) => (oil * gor) / 1000.0,
                None => {
                    vol_of(&|x| model_rate(&gas_s, x), clock_start, tf, mi, days) * vol_mult * k_gas
                }
            };
            let wor = trend_at(ratios.wor.as_ref(), tf);
            let wcut = trend_at(ratios.water_cut.as_ref(), tf);
            water = (match (wor, wcut, &water_s) {
                (Some(w), _, _) => oil * w,
                (None, Some(cut), _) if cut < 1.0 => (oil * cut) / (1.0 - cut),
                (_, _, Some(ws)) => {
                    vol_of(&|x| model_rate(ws, x), clock_start, tf, mi, days) * k_water
                }
                _ => 0.0,
            }) * water_mult;
        }
        let mut add_loe = 0.0;
        let mut add_aro = 0.0;
        for a in &c.adds {
            let jt = mi - (to_index(&a.first_prod_month) + delay);
            if jt < 0 {
                continue;
            }
            let jf = f64::from(jt);
            if !dead {
                let a_clock = to_index(&a.first_prod_month) + delay;
                oil += vol_of(&|x| rate_at(&a.oil, x), a_clock, jf, mi, days)
                    * a.risk
                    * vol_mult
                    * k_oil;
                gas += vol_of(&|x| rate_at(&a.gas, x), a_clock, jf, mi, days)
                    * a.risk
                    * vol_mult
                    * k_gas;
                if a.arrest_pct > 0.0 && t >= 0 {
                    let t_job = tf - jf;
                    let slowed = t_job + (1.0 - a.arrest_pct) * jf;
                    let held_o = (model_rate(&oil_s, slowed + 0.5) - model_rate(&oil_s, tf + 0.5))
                        .max(0.0)
                        * days;
                    let held_g = (model_rate(&gas_s, slowed + 0.5) - model_rate(&gas_s, tf + 0.5))
                        .max(0.0)
                        * days;
                    oil += held_o * a.risk * vol_mult * k_oil;
                    gas += held_g * a.risk * vol_mult * k_gas;
                }
                add_loe += a.loe_delta_month;
            }
            add_aro += a.aro_delta_usd;
        }
        let yield_t = trend_at(ratios.ngl_yield.as_ref(), tf);
        let mut ngl = (gas / 1000.0) * yield_t.unwrap_or(mk.ngl_yield_bbl_per_mmcf) * ngl_mult;
        // Shrink: NGL comes from the wellhead gas; the sales gas left after fuel, flare and processing is
        // what is paid for and booked.
        let shrink = mk.shrink_pct.unwrap_or(0.0).clamp(0.0, 0.99);
        gas *= 1.0 - shrink;
        let pop = mk.pop_pct.unwrap_or(1.0).clamp(0.0, 1.0);
        let processing = mk.processing_per_mcf.unwrap_or(0.0) / (1.0 - shrink);

        let mut oil_price =
            ((p_wti + oil_add) * oil_price_mult + mk.oil_diff - mk.transport_per_bbl).max(0.0);
        let mut gas_price =
            (((p_hh + gas_add) * gas_price_mult + mk.gas_diff) * mk.btu_factor * pop
                - mk.gathering_per_mcf
                - processing)
                .max(0.0);
        let mut ngl_price = ((p_wti + oil_add) * oil_price_mult * mk.ngl_pct_wti * pop
            - mk.ngl_tf_per_bbl.unwrap_or(0.0))
        .max(0.0);
        for (from, st) in &price_steps {
            if *from > mi {
                break;
            }
            if let Some(to) = st.to.as_deref()
                && !to.is_empty()
                && mi > to_index(ym(to))
            {
                continue;
            }
            if let Some(x) = st.oil {
                oil_price = x.max(0.0);
            }
            if let Some(x) = st.gas {
                gas_price = x.max(0.0);
            }
            if let Some(x) = st.ngl {
                ngl_price = x.max(0.0);
            }
        }
        let mut gross_rev = if one_nri {
            (oil * oil_price + gas * gas_price + ngl * ngl_price) * nri
        } else {
            oil * oil_price * nri_o + gas * gas_price * nri_g + ngl * ngl_price * nri_n
        };
        let sev = severance_for(choice, &mk, &m, table);
        if sev.ngl_note.is_some() && ngl > 0.0 {
            ngl_note = sev.ngl_note;
        }
        let adv = c.ad_val_pct.unwrap_or(mk.ad_val_pct);
        // Ruling 60, defect 23: NGL at its own severance rate.
        // Streams settings: taxes on another interest than the revenue interest.
        let on = |b: Option<StreamBasis>, n: f64| match b {
            Some(StreamBasis::Wi) => wi,
            Some(StreamBasis::Gross) => 1.0,
            _ => n,
        };
        let on_nri = |b: Option<StreamBasis>| matches!(b, None | Some(StreamBasis::Nri));
        let value = oil * oil_price + gas * gas_price + ngl * ngl_price;
        let tax_b = c.streams.tax;
        let sev8 =
            oil * oil_price * sev.oil + gas * gas_price * sev.gas + ngl * ngl_price * sev.ngl;
        let sev_tax = if one_nri || !on_nri(tax_b) {
            sev8 * on(tax_b, nri)
        } else {
            oil * oil_price * sev.oil * nri_o
                + gas * gas_price * sev.gas * nri_g
                + ngl * ngl_price * sev.ngl * nri_n
        };
        let mut taxes = sev_tax
            + adv
                * if on_nri(c.streams.ad_val) {
                    gross_rev
                } else {
                    value * on(c.streams.ad_val, nri)
                };
        // A tax model's dollar rates, local tax, sliding scales and tranches, and its balance (credit) pool.
        if let Some(x) = &sev.extra {
            let (n_o, n_g, n_n) = (on(tax_b, nri_o), on(tax_b, nri_g), on(tax_b, nri_n));
            let local_base = if on_nri(tax_b) {
                gross_rev
            } else {
                value * on(tax_b, nri)
            } - if x.local_after_sev == Some(true) {
                sev_tax
            } else {
                0.0
            };
            taxes += (oil * n_o + ngl * n_n) * x.oil_per_bbl.unwrap_or(0.0)
                + gas * n_g * x.gas_per_mcf.unwrap_or(0.0)
                + local_base * x.local.unwrap_or(0.0);
            for sc in x.scales.iter().flatten() {
                let (vol, price, share, flat) = match sc.stream {
                    ScaleStream::Oil => (oil, oil_price, n_o, sev.oil),
                    ScaleStream::Gas => (gas, gas_price, n_g, sev.gas),
                };
                // The scale replaces the stream's flat rate.
                taxes += vol * price * share * (scaled_rate(sc, price, vol / days) - flat);
            }
            if let Some(pool) = x.credit_pool.filter(|p| *p > 0.0) {
                let left = pool_left.unwrap_or(pool);
                let used = left.min(taxes.max(0.0));
                taxes -= used;
                pool_left = Some(left - used);
            }
        }
        // Canada: the Crown takes its royalty on the working interest's Crown share, at this month's rates.
        let mut crown_usd = 0.0;
        let mut crown_vol = (0.0, 0.0, 0.0);
        if let Some(k) = c.crown.as_ref().filter(|k| k.share > 0.0 && is_wi) {
            let cm = crown::CrownMonth {
                oil,
                gas,
                ngl,
                oil_price,
                gas_price,
                ngl_price,
                btu: if mk.btu_factor != 0.0 {
                    mk.btu_factor
                } else {
                    1.0
                },
                boe_gas: knobs.boe_gas,
            };
            if crown_st.cum_rev_cad.is_nan() {
                crown_st.cum_rev_cad =
                    (c.cum_oil * oil_price + c.cum_gas * gas_price) * k.cad_per_usd;
            }
            if !dead {
                let r = crown::crown_rates(k, &crown_st, &cm);
                let sh = k.share * wi;
                crown_vol = (sh * oil * r.oil, sh * gas * r.gas, sh * ngl * r.ngl);
                crown_usd =
                    crown_vol.0 * oil_price + crown_vol.1 * gas_price + crown_vol.2 * ngl_price;
                taxes += crown_usd;
                crown::crown_advance(k, &mut crown_st, &cm);
            }
        }
        let boe8 = oil + gas / knobs.boe_gas + ngl;
        let producing = !dead && t >= 0;
        let op_wi = match c.streams.opex {
            Some(StreamBasis::Nri) => nri,
            Some(StreamBasis::Gross) => 1.0,
            _ => wi,
        };
        let unit_loe = cs[2] * oil + cs[3] * gas;
        let mut loe = if !(producing && is_wi) {
            0.0
        } else if cost_steps.is_empty() {
            (cs[0] + cs[1] * boe8 + unit_loe + add_loe) * loe_mult * e * op_wi
        } else {
            (cs[0] * e_of(0)
                + cs[1] * boe8 * e_of(1)
                + cs[2] * oil * e_of(2)
                + cs[3] * gas * e_of(3)
                + add_loe * e)
                * loe_mult
                * op_wi
        };
        let mut w_cost = if producing && is_wi {
            water * cs[5] * loe_mult * e_of(5) * op_wi
        } else {
            0.0
        };
        let mut overhead = if producing && is_wi {
            cs[4] * oh_mult * e_of(4) * op_wi
        } else {
            0.0
        };
        let mut aro = 0.0;
        let mut salvage = 0.0;
        let mut op_cf = gross_rev - taxes - loe - w_cost - overhead;

        if producing && i > 0 && i >= lim_min_life && lim_mode != LimitMode::None {
            let boed = boe8 / days;
            let cash_dead = is_wi
                && matches!(lim_mode, LimitMode::Cashflow | LimitMode::Both)
                && op_cf + if lim_excl_oh { overhead } else { 0.0 } < -lim_loss;
            // Every minimum set must be missed.
            let mut mins: Vec<bool> = Vec::new();
            if lim_min_rate > 0.0 {
                mins.push(boed < lim_min_rate);
            }
            if lim_min_oil > 0.0 {
                mins.push(oil / days < lim_min_oil);
            }
            if lim_min_gas > 0.0 {
                mins.push(gas / days < lim_min_gas);
            }
            let rate_dead = matches!(lim_mode, LimitMode::Rate | LimitMode::Both)
                && !mins.is_empty()
                && mins.iter().all(|x| *x);
            if cash_dead || rate_dead {
                neg_run += 1;
                let need = if rate_dead && !cash_dead {
                    1
                } else {
                    lim_consecutive
                };
                if neg_run >= need {
                    dead = true;
                    hit = true;
                    limit_reason = Some(if rate_dead && !cash_dead {
                        format!(
                            "rate below {}",
                            rate_min_text(lim_min_rate, lim_min_oil, lim_min_gas)
                        )
                    } else {
                        format!("{lim_consecutive} consecutive months below the cash-flow limit")
                    });
                    book_aro = is_wi;
                }
            } else {
                neg_run = 0;
            }
            if !dead && !is_wi && gross_rev < 1.0 {
                dead = true;
                limit_reason = Some("no revenue left to a cost-free interest".to_string());
            }
        }
        if dead && (book_aro || op_cf != 0.0) {
            // The month the case ends carries no operating figures, so rows sum to the net cash flow.
            oil = 0.0;
            gas = 0.0;
            water = 0.0;
            ngl = 0.0;
            gross_rev = 0.0;
            taxes = 0.0;
            loe = 0.0;
            w_cost = 0.0;
            overhead = 0.0;
            op_cf = 0.0;
            crown_usd = 0.0;
            crown_vol = (0.0, 0.0, 0.0);
        }
        if book_aro {
            aro = (c.aro_usd + add_aro) * aro_mult * e * wi;
            salvage = c.salvage_usd * e * wi;
        }
        // Net profits interest: the holder's share of profit once earlier losses (and capital) are made good.
        let mut npi_paid = 0.0;
        if let Some(k) = npi
            && is_wi
            && npi_from.is_none_or(|f| mi >= f)
        {
            npi_acct += op_cf - if k.recover_capex { capex } else { 0.0 };
            if npi_acct > 0.0 {
                npi_paid = npi_acct * k.pct;
                npi_acct = 0.0;
                taxes += npi_paid;
                op_cf -= npi_paid;
            }
        }
        let net_cf = op_cf - capex - aro + salvage;
        cum += net_cf;
        spent += capex;

        hurdle_boe += oil + gas / knobs.boe_gas + ngl;
        let next_idx = own
            .steps
            .iter()
            .enumerate()
            .position(|(k, s)| k > step_idx && s.trigger.is_hurdle());
        if let Some(next_idx) = next_idx.filter(|x| *x > 0) {
            payout_cum += op_cf;
            payout_capex += capex;
            hurdle_flows.push(op_cf - capex);
            let nxt = &own.steps[next_idx];
            let set = |x: Option<f64>| x.filter(|v| *v != 0.0);
            let reached = match nxt.trigger {
                Trigger::Payout
                    if nxt.payout_gross
                        || nxt.payout_invest == Some(false)
                        || set(nxt.payout_interest).is_some()
                        || set(nxt.payout_disc).is_some() =>
                {
                    // Payout options: the balance still to pay out grows at the interest rate; flows count
                    // discounted.
                    let g = if nxt.payout_gross && wi > 0.0 {
                        1.0 / wi
                    } else {
                        1.0
                    };
                    let df = set(nxt.payout_disc).map_or(1.0, |r| {
                        1.0 / (1.0 + r).powf((f64::from(payout_k) + 0.5) / 12.0)
                    });
                    let ri =
                        set(nxt.payout_interest).map_or(0.0, |r| (1.0 + r).powf(1.0 / 12.0) - 1.0);
                    let no_invest = nxt.payout_invest == Some(false);
                    let inv = if no_invest {
                        0.0
                    } else {
                        capex * nxt.payout_multiple.unwrap_or(1.0)
                    };
                    payout_bal = payout_bal * (1.0 + ri) + (inv - op_cf) * g * df;
                    payout_k += 1;
                    if no_invest {
                        op_cf > 0.0
                    } else {
                        payout_capex > 0.0 && payout_bal <= 0.0
                    }
                }
                Trigger::Volume => hurdle_boe >= nxt.cum_boe.unwrap_or(f64::INFINITY),
                Trigger::Irr => {
                    // Earned the hurdle rate: the flows so far, discounted at it, are worth at least nothing.
                    let rm = (1.0 + nxt.irr_hurdle.unwrap_or(0.0)).powf(1.0 / 12.0) - 1.0;
                    payout_capex > 0.0
                        && payout_cum >= payout_capex
                        && hurdle_flows
                            .iter()
                            .enumerate()
                            .map(|(k, x)| x / (1.0 + rm).powf(k as f64 + 0.5))
                            .sum::<f64>()
                            >= 0.0
                }
                _ => match nxt.payout_usd {
                    Some(usd) => payout_cum >= usd,
                    None => {
                        payout_capex > 0.0
                            && payout_cum >= payout_capex * nxt.payout_multiple.unwrap_or(1.0)
                    }
                },
            };
            if reached {
                step_idx = next_idx;
                reversion_month = Some(from_index(mi + 1));
            }
        }
        rows.push(EconRow {
            month: m,
            t,
            oil,
            gas,
            ngl,
            water,
            net_oil: (oil * nri_o - crown_vol.0).max(0.0),
            net_gas: (gas * nri_g - crown_vol.1).max(0.0),
            net_ngl: (ngl * nri_n - crown_vol.2).max(0.0),
            wi,
            nri,
            wti: p_wti,
            hh: p_hh,
            oil_price,
            gas_price,
            ngl_price,
            gross_rev,
            taxes,
            sev_basis: match c.crown.as_ref() {
                Some(k) if crown_usd > 0.0 => {
                    format!("{} + Crown royalty {}", sev.basis, k.province.code())
                }
                _ => sev.basis,
            },
            loe,
            water_cost: w_cost,
            overhead,
            capex,
            aro,
            salvage,
            net_cf,
            cum_cf: cum,
            income_tax: 0.0,
            at_cf: net_cf,
            cum_at_cf: 0.0,
            payout: false,
            crown: crown_usd,
            npi: npi_paid,
            capex_split: if capex > 0.0 { capex_split } else { None },
            capex_later: if capex > 0.0 { capex_later } else { Vec::new() },
        });
        let _ = spent;
        if dead && capex_last.is_none_or(|k| k <= mi) {
            break;
        }
        i += 1;
    }
    if let Some(note) = ngl_note {
        warnings.push(note.to_string());
    }
    finish_case(
        c,
        rows,
        FinishMeta {
            hit,
            limit_reason,
            reversion_month,
            projects: c.adds.len(),
            warnings,
            decline_partial,
        },
    )
}

/// Rows to summary: split from run_case so group economics can truncate and re-summarise honestly.
pub fn finish_case(
    c: &CaseEconInput,
    mut rows: Vec<EconRow>,
    meta: FinishMeta,
) -> EResult<CaseEcon> {
    let knobs = c.knobs.unwrap_or(DEFAULT_KNOBS);
    let start = add_months(ym(&c.as_of), 1);
    let mut cum = 0.0;
    let mut spent = 0.0;
    let mut payout: Option<usize> = None;
    for (i, r) in rows.iter_mut().enumerate() {
        cum += r.net_cf;
        spent += r.capex;
        r.cum_cf = cum;
        r.payout = false;
        if payout.is_none() && spent > 0.0 && cum >= 0.0 && i > 0 {
            payout = Some(i);
            r.payout = true;
        }
    }
    let remaining_boe: f64 = rows
        .iter()
        .map(|r| r.net_oil + r.net_gas / knobs.boe_gas)
        .sum();
    let taxing = c.tax.as_ref().filter(|t| t.enabled);
    let tax_rows = match taxing {
        Some(t) => income_tax_rows(&rows, t, remaining_boe, knobs.boe_gas),
        None => vec![TaxRow::default(); rows.len()],
    };
    let mut cum_at = 0.0;
    for (r, t) in rows.iter_mut().zip(&tax_rows) {
        r.income_tax = t.income_tax;
        r.at_cf = r.net_cf - r.income_tax;
        cum_at += r.at_cf;
        r.cum_at_cf = cum_at;
    }
    let rates: &[f64] = match &c.rates {
        Some(r) if !r.is_empty() => r,
        _ => &RATES,
    };
    let net_flow: Vec<f64> = rows.iter().map(|x| x.net_cf).collect();
    let at_flow: Vec<f64> = rows.iter().map(|x| x.at_cf).collect();
    let mut pv = PvMap::new();
    let mut at_pv = PvMap::new();
    let conv = &c.conventions;
    let months: Vec<i32> = rows.iter().map(|r| to_index(&r.month)).collect();
    let capexs: Vec<f64> = rows.iter().map(|r| r.capex).collect();
    for r in rates {
        let key = js_round(r * 100.0) as u32;
        pv.insert(key, pv_rows(&months, &capexs, &net_flow, *r, conv));
        at_pv.insert(key, pv_rows(&months, &capexs, &at_flow, *r, conv));
    }
    let (f10_cash, f10_cap) = discount_factors(&months, 0.1, conv);
    let mut dcum = 0.0;
    let mut dspent = 0.0;
    let mut disc_payout: Option<usize> = None;
    for (i, r) in rows.iter().enumerate() {
        dcum += (r.net_cf + r.capex) * f10_cash[i] - r.capex * f10_cap[i];
        dspent += r.capex;
        if dspent > 0.0 && dcum >= 0.0 && i > 0 {
            disc_payout = Some(i);
            break;
        }
    }
    let plain = conv.discount == DiscountConv::MidMonth;
    let irr_of = |flow: &[f64]| {
        if plain {
            irr_monthly(flow)
        } else {
            irr_rows(&months, &capexs, flow, conv)
        }
    };
    let irr = irr_of(&net_flow);
    let at_irr = if taxing.is_some() {
        irr_of(&at_flow)
    } else {
        irr
    };
    let sum = |f: fn(&EconRow) -> f64| -> f64 { rows.iter().map(f).sum() };
    let mut gross = Gross {
        oil: sum(|r| r.oil),
        gas: sum(|r| r.gas),
        ngl: sum(|r| r.ngl),
        water: sum(|r| r.water),
        boe: 0.0,
    };
    gross.boe = gross.oil + gross.gas / knobs.boe_gas + gross.ngl;
    let mut net = Gross {
        oil: sum(|r| r.net_oil),
        gas: sum(|r| r.net_gas),
        ngl: sum(|r| r.net_ngl),
        water: 0.0,
        boe: 0.0,
    };
    net.boe = net.oil + net.gas / knobs.boe_gas + net.ngl;
    let mut annual: Vec<AnnualRow> = Vec::new();
    for r in &rows {
        let y = &r.month[..4];
        let a = match annual.iter().position(|a| a.year == y) {
            Some(i) => &mut annual[i],
            None => {
                annual.push(AnnualRow {
                    year: y.to_string(),
                    ..AnnualRow::default()
                });
                let last = annual.len() - 1;
                &mut annual[last]
            }
        };
        a.oil += r.oil;
        a.gas += r.gas;
        a.net_cf += r.net_cf;
        a.at_cf += r.at_cf;
    }
    let ntm: f64 = rows.iter().take(12).map(|r| r.net_cf).sum();
    let yr2: f64 = rows.iter().skip(12).take(12).map(|r| r.net_cf).sum();
    let flowing = |r: &&EconRow| r.oil > 0.0 || r.gas > 0.0;
    let last_month = rows.iter().rev().find(flowing).map(|r| r.month.clone());
    let first_month = rows.iter().find(flowing).map_or(start, |r| r.month.clone());
    Ok(CaseEcon {
        id: c.id.clone(),
        name: c.name.clone(),
        category: c.category.clone(),
        life_months: rows.iter().filter(flowing).count(),
        last_month,
        first_month,
        gross,
        net,
        eur_oil: c.cum_oil + gross.oil,
        eur_gas: c.cum_gas + gross.gas,
        revenue: sum(|r| r.gross_rev),
        taxes: sum(|r| r.taxes),
        loe: sum(|r| r.loe + r.overhead + r.water_cost),
        water_cost: sum(|r| r.water_cost),
        capex: sum(|r| r.capex),
        aro: sum(|r| r.aro),
        salvage: sum(|r| r.salvage),
        net_cf: sum(|r| r.net_cf),
        income_tax: sum(|r| r.income_tax),
        at_net_cf: sum(|r| r.at_cf),
        pv,
        at_pv,
        payout_months: payout,
        disc_payout_months: disc_payout,
        irr,
        at_irr,
        ntm_cf: ntm,
        decline_pct: if ntm > 0.0 { 1.0 - yr2 / ntm } else { 0.0 },
        annual,
        economic_limit_hit: meta.hit,
        limit_reason: meta.limit_reason,
        projects: meta.projects,
        reversion_month: meta.reversion_month,
        tax_detail: tax_rows,
        warnings: meta.warnings,
        decline_partial: meta.decline_partial,
        rows,
    })
}

// ---------- groups (ruling 52) ----------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Allocation {
    #[default]
    Boe,
    Equal,
    Nri,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroupSpec {
    pub id: String,
    pub name: String,
    pub shared_fixed_per_month: f64,
    pub allocation: Allocation,
    pub consecutive_months: i64,
    pub aro_usd: f64,
    pub cost_esc_pct: Option<f64>,
    /// Stop where the group's cumulative operating cash flow peaks (max cum cash flow).
    pub cut_max: bool,
}
#[derive(Clone, Debug, Default)]
pub struct GroupEcon {
    pub members: Vec<CaseEcon>,
    pub limit_index: Option<usize>,
    pub limit_month: Option<String>,
    pub shared_cost_total: f64,
}
fn op_cf_of(r: &EconRow) -> f64 {
    r.gross_rev - r.taxes - r.loe - r.water_cost - r.overhead
}
fn member_share(rows: &[&EconRow], k: usize, basis: Allocation, boe_gas: f64) -> f64 {
    let Some(row) = rows.get(k) else {
        return 0.0;
    };
    let even = 1.0 / rows.len() as f64;
    match basis {
        Allocation::Equal => even,
        Allocation::Nri => {
            let t: f64 = rows.iter().map(|r| r.nri).sum();
            if t > 0.0 { row.nri / t } else { even }
        }
        Allocation::Boe => {
            let boe = |r: &EconRow| r.oil + r.gas / boe_gas + r.ngl;
            let t: f64 = rows.iter().map(|r| boe(r)).sum();
            if t > 0.0 { boe(row) / t } else { even }
        }
    }
}
pub fn run_group(members: &[CaseEconInput], group: &GroupSpec) -> EResult<GroupEcon> {
    if members.is_empty() {
        return Ok(GroupEcon::default());
    }
    let boe_gas = members[0].knobs.unwrap_or(DEFAULT_KNOBS).boe_gas;
    let mut runs: Vec<CaseEcon> = Vec::with_capacity(members.len());
    for c in members {
        let mut m = c.clone();
        m.aro_usd = 0.0;
        m.salvage_usd = 0.0;
        let mut lim = m.econ_limit.unwrap_or_default();
        lim.mode = Some(LimitMode::None);
        m.econ_limit = Some(lim);
        runs.push(run_case(&m)?);
    }
    let n = runs.iter().map(|r| r.rows.len()).max().unwrap_or(0);
    let esc = group.cost_esc_pct.unwrap_or(0.0);
    let esc_at = |i: usize| (1.0 + esc).powf(i as f64 / 12.0);
    let mut combined_month: Vec<String> = Vec::with_capacity(n);
    let (mut cum_op, mut best_op, mut best_at) = (0.0, 0.0, None);
    let mut neg_run: i64 = 0;
    let mut limit_index: Option<usize> = None;
    for i in 0..n {
        let rows: Vec<&EconRow> = runs.iter().filter_map(|r| r.rows.get(i)).collect();
        let producing = rows.iter().any(|r| r.oil > 0.0 || r.gas > 0.0);
        let shared = if producing {
            group.shared_fixed_per_month * esc_at(i)
        } else {
            0.0
        };
        let weight: f64 = rows
            .iter()
            .enumerate()
            .map(|(k, r)| {
                if r.wi > 0.0 {
                    member_share(&rows, k, group.allocation, boe_gas) * r.wi
                } else {
                    0.0
                }
            })
            .sum();
        let op_cf = rows.iter().map(|r| op_cf_of(r)).sum::<f64>() - shared * weight;
        cum_op += op_cf;
        if cum_op > best_op + 1e-9 {
            best_op = cum_op;
            best_at = Some(i);
        }
        combined_month.push(rows.first().map_or_else(String::new, |r| r.month.clone()));
        if i > 0 && producing {
            if op_cf < 0.0 {
                neg_run += 1;
                if neg_run >= group.consecutive_months && limit_index.is_none() {
                    limit_index = Some(i + 1 - group.consecutive_months as usize);
                }
            } else {
                neg_run = 0;
            }
        }
    }
    let mut shared_cost_total = 0.0;
    if group.cut_max {
        limit_index = match best_at {
            Some(i) => (i + 1 < n).then_some(i + 1),
            None => Some(0),
        };
    }
    let limit = limit_index;
    let mut finished: Vec<CaseEcon> = Vec::with_capacity(runs.len());
    for (k, r) in runs.iter().enumerate() {
        let c = &members[k];
        let mut rows: Vec<EconRow> = r.rows.clone();
        for (i, row) in rows.iter_mut().enumerate() {
            let all: Vec<&EconRow> = runs.iter().filter_map(|x| x.rows.get(i)).collect();
            if row.wi.is_nan() || row.wi <= 0.0 || !all.iter().any(|x| x.oil > 0.0 || x.gas > 0.0) {
                continue;
            }
            // `all.indexOf(this run's row)`: runs before this one that still have a row i.
            let at = runs[..k].iter().filter(|x| x.rows.len() > i).count();
            let mine = group.shared_fixed_per_month
                * esc_at(i)
                * member_share(&all, at, group.allocation, boe_gas)
                * row.wi;
            row.overhead += mine;
            row.net_cf -= mine;
            shared_cost_total += mine;
        }
        let mut kept = rows;
        let mut hit = false;
        let mut reason: Option<String> = None;
        if let Some(limit) = limit
            && limit < kept.len()
        {
            let last = kept[limit].clone();
            kept.truncate(limit);
            let e = (1.0 + c.cost_esc_pct.unwrap_or(0.0)).powf(limit as f64 / 12.0);
            let share_rows: Vec<&EconRow> = runs
                .iter()
                .filter_map(|x| x.rows.get(limit.saturating_sub(1)))
                .collect();
            let wi = last.wi.max(0.0);
            let aro_mult = c
                .adjust
                .and_then(|a| a.get(AdjustKey::AroMult))
                .unwrap_or(1.0);
            let aro = (c.aro_usd
                + group.aro_usd * member_share(&share_rows, k, group.allocation, boe_gas))
                * aro_mult
                * e
                * wi;
            let salvage = c.salvage_usd * e * wi;
            kept.push(EconRow {
                oil: 0.0,
                gas: 0.0,
                ngl: 0.0,
                water: 0.0,
                net_oil: 0.0,
                net_gas: 0.0,
                net_ngl: 0.0,
                gross_rev: 0.0,
                taxes: 0.0,
                loe: 0.0,
                water_cost: 0.0,
                overhead: 0.0,
                capex: 0.0,
                aro,
                salvage,
                net_cf: -aro + salvage,
                income_tax: 0.0,
                at_cf: -aro + salvage,
                crown: 0.0,
                npi: 0.0,
                ..last
            });
            hit = true;
            reason = Some(format!(
                "group limit: {} consecutive months of combined operating loss on {}",
                group.consecutive_months, group.name
            ));
        }
        finished.push(finish_case(
            c,
            kept,
            FinishMeta {
                hit,
                limit_reason: reason.or_else(|| r.limit_reason.clone()),
                reversion_month: r.reversion_month.clone(),
                projects: r.projects,
                warnings: r.warnings.clone(),
                decline_partial: r.decline_partial,
            },
        )?);
    }
    Ok(GroupEcon {
        members: finished,
        limit_index: limit,
        limit_month: limit.and_then(|l| combined_month.get(l).cloned()),
        shared_cost_total,
    })
}

// ---------- aggregation (ruling 65) ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CatSummary {
    pub cases: usize,
    pub net_oil: f64,
    pub net_gas: f64,
    pub net_ngl: f64,
    pub net_boe: f64,
    pub pv10: f64,
    pub pv: PvMap,
    pub at_pv: PvMap,
    pub net_cf: f64,
    pub at_net_cf: f64,
    pub capex: f64,
    pub revenue: f64,
    pub taxes: f64,
    pub loe: f64,
    pub aro: f64,
    pub income_tax: f64,
}
impl CatSummary {
    pub fn add(&mut self, r: &CaseEcon) {
        self.cases += 1;
        self.net_oil += r.net.oil;
        self.net_gas += r.net.gas;
        self.net_ngl += r.net.ngl;
        self.net_boe += r.net.boe;
        self.pv10 += r.pv10();
        self.net_cf += r.net_cf;
        self.at_net_cf += r.at_net_cf;
        self.capex += r.capex;
        self.revenue += r.revenue;
        self.taxes += r.taxes;
        self.loe += r.loe;
        self.aro += r.aro;
        self.income_tax += r.income_tax;
        add_record(&mut self.pv, &r.pv);
        add_record(&mut self.at_pv, &r.at_pv);
    }
}
fn add_record(into: &mut PvMap, from: &PvMap) {
    for (k, v) in from {
        *into.entry(*k).or_insert(0.0) += v;
    }
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AggTotals {
    pub net_oil: f64,
    pub net_gas: f64,
    pub net_ngl: f64,
    pub net_boe: f64,
    pub gross_oil: f64,
    pub gross_gas: f64,
    pub revenue: f64,
    pub taxes: f64,
    pub loe: f64,
    pub capex: f64,
    pub aro: f64,
    pub net_cf: f64,
    pub income_tax: f64,
    pub at_net_cf: f64,
    pub pv: PvMap,
    pub at_pv: PvMap,
    pub ntm_cf: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AggAnnual {
    pub year: String,
    pub oil: f64,
    pub gas: f64,
    pub revenue: f64,
    pub taxes: f64,
    pub loe: f64,
    pub capex: f64,
    pub net_cf: f64,
    pub cum_cf: f64,
    pub income_tax: f64,
    pub at_cf: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AggMonthly {
    pub month: String,
    pub oil: f64,
    pub gas: f64,
    pub net_cf: f64,
    pub at_cf: f64,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Aggregate {
    pub cases: usize,
    /// In first-seen order, as the spec's object keeps them.
    pub by_category: Vec<(String, CatSummary)>,
    pub by_class: [(&'static str, CatSummary); 3],
    pub by_group: Option<Vec<(String, CatSummary)>>,
    pub totals: AggTotals,
    pub annual: Vec<AggAnnual>,
    pub monthly: Vec<AggMonthly>,
}
fn entry<'a>(list: &'a mut Vec<(String, CatSummary)>, key: &str) -> &'a mut CatSummary {
    let at = match list.iter().position(|(k, _)| k == key) {
        Some(i) => i,
        None => {
            list.push((key.to_string(), CatSummary::default()));
            list.len() - 1
        }
    };
    &mut list[at].1
}
pub fn aggregate(
    results: &[&CaseEcon],
    group_key: Option<&dyn Fn(&CaseEcon) -> String>,
) -> Aggregate {
    let mut by_category: Vec<(String, CatSummary)> = Vec::new();
    let mut by_group: Vec<(String, CatSummary)> = Vec::new();
    let mut by_class = [
        ("1P", CatSummary::default()),
        ("2P", CatSummary::default()),
        ("3P", CatSummary::default()),
    ];
    let mut totals = AggTotals::default();
    let mut annual: BTreeMap<String, AggAnnual> = BTreeMap::new();
    let mut monthly: BTreeMap<String, AggMonthly> = BTreeMap::new();
    for r in results {
        entry(&mut by_category, &r.category).add(r);
        match class_of(&r.category) {
            "1P" => {
                by_class[0].1.add(r);
                by_class[1].1.add(r);
                by_class[2].1.add(r);
            }
            "2P" => {
                by_class[1].1.add(r);
                by_class[2].1.add(r);
            }
            "3P" => by_class[2].1.add(r),
            // Contingent and prospective resources are never reserves: `classification` reports them.
            _ => {}
        }
        if let Some(f) = group_key {
            entry(&mut by_group, &f(r)).add(r);
        }
        totals.net_oil += r.net.oil;
        totals.net_gas += r.net.gas;
        totals.net_ngl += r.net.ngl;
        totals.net_boe += r.net.boe;
        totals.gross_oil += r.gross.oil;
        totals.gross_gas += r.gross.gas;
        totals.revenue += r.revenue;
        totals.taxes += r.taxes;
        totals.loe += r.loe;
        totals.capex += r.capex;
        totals.aro += r.aro;
        totals.net_cf += r.net_cf;
        totals.income_tax += r.income_tax;
        totals.at_net_cf += r.at_net_cf;
        totals.ntm_cf += r.ntm_cf;
        add_record(&mut totals.pv, &r.pv);
        add_record(&mut totals.at_pv, &r.at_pv);
        for row in &r.rows {
            let y = row.month[..4].to_string();
            let a = annual.entry(y.clone()).or_insert_with(|| AggAnnual {
                year: y,
                ..AggAnnual::default()
            });
            a.oil += row.oil;
            a.gas += row.gas;
            a.revenue += row.gross_rev;
            a.taxes += row.taxes;
            a.loe += row.loe + row.overhead + row.water_cost;
            a.capex += row.capex + row.aro - row.salvage;
            a.net_cf += row.net_cf;
            a.income_tax += row.income_tax;
            a.at_cf += row.at_cf;
            let mo = monthly
                .entry(row.month.clone())
                .or_insert_with(|| AggMonthly {
                    month: row.month.clone(),
                    ..AggMonthly::default()
                });
            mo.oil += row.oil;
            mo.gas += row.gas;
            mo.net_cf += row.net_cf;
            mo.at_cf += row.at_cf;
        }
    }
    let mut ann: Vec<AggAnnual> = annual.into_values().collect();
    let mut cum = 0.0;
    for a in &mut ann {
        cum += a.net_cf;
        a.cum_cf = cum;
    }
    Aggregate {
        cases: results.len(),
        by_category,
        by_class,
        by_group: group_key.map(|_| by_group),
        totals,
        annual: ann,
        monthly: monthly.into_values().collect(),
    }
}

pub fn distance_miles(a: (f64, f64), b: (f64, f64)) -> f64 {
    let r = 3958.8;
    let d_lat = (b.0 - a.0).to_radians();
    let d_lon = (b.1 - a.1).to_radians();
    let h = (d_lat / 2.0).sin().powi(2)
        + a.0.to_radians().cos() * b.0.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * r * h.sqrt().asin()
}
/// Ruling 65's plain chart wants a coordinate check.
pub fn valid_lat_lon(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (24.0..=72.0).contains(&lat)
        && (-170.0..=-60.0).contains(&lon)
}

#[cfg(test)]
mod golden;
#[cfg(test)]
mod tests;
