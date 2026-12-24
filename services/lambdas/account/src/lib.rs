//! Licences and AI credits for AIsopach Forecast. Pure rules over values the API loads; no AWS, no clock (the
//! caller passes today's date), no hard-coded prices.
//!
//! - A **plan** is configuration: price, term (one-time, annual or monthly), seat model (per user or per
//!   company) and the AI credit that comes with it. Ryan settles these later; the code reads whatever is set.
//! - A tenant is **entitled** to the evaluation tools while its licence is active, in term, and within its
//!   seats. AI features additionally need a positive credit balance; nothing else does.
//! - **Credits** are a prepaid ledger in micro-dollars (1e-6 USD), so a Claude call debits an exact integer.
//!   A call's cost is its token usage at the configured per-million-token prices, rounded up, times the markup.
//! - **Stripe webhooks** are accepted only with a valid `Stripe-Signature` inside the timestamp tolerance.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub message: String,
}
fn refuse(code: &'static str, message: impl Into<String>) -> Refusal {
    Refusal {
        code,
        message: message.into(),
    }
}

// ---------- plans and licences ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Term {
    OneTime,
    Annual,
    Monthly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Seats {
    PerUser,
    PerCompany,
}

/// A module of the platform. One account holds any of them, each on its own licence, added or ended without touching
/// the others (Messer, 2026-12-23). Forecast (`Reserves`) includes PayZone.
/// Plans and licences saved before PayZone was sold on its own carry no product and are Reserves.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Product {
    #[default]
    Reserves,
    Payzone,
    Corestake,
}

impl Product {
    /// Every module, in the order the app lists them.
    pub const ALL: [Product; 3] = [Product::Reserves, Product::Payzone, Product::Corestake];

    /// Whether a licence for `self` opens `wanted`.
    pub fn covers(self, wanted: Product) -> bool {
        self == wanted || (self == Product::Reserves && wanted == Product::Payzone)
    }
    pub fn name(self) -> &'static str {
        match self {
            Product::Reserves => "Forecast",
            Product::Payzone => "PayZone",
            Product::Corestake => "Corestake",
        }
    }
}

/// The plan id of the free trial, kept as a licence like any other (`api::trial`).
pub const TRIAL_PLAN: &str = "trial";

/// What the checkout sells. Loaded from SSM as JSON.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plan {
    pub id: String,
    pub name: String,
    pub price_cents: i64,
    pub term: Term,
    pub seats: Seats,
    /// AI credit granted with each purchase or renewal, in micro-dollars.
    pub starter_credit_micros: i64,
    #[serde(default)]
    pub product: Product,
}

impl Plan {
    pub fn validate(&self) -> Result<(), Refusal> {
        if self.price_cents <= 0 {
            return Err(refuse("plan_price", "A plan's price must be above zero."));
        }
        if self.starter_credit_micros < 0 {
            return Err(refuse(
                "plan_credit",
                "A plan's starter credit cannot be negative.",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenceStatus {
    Active,
    /// Stripe could not collect a renewal; access continues to the end of the paid term.
    PastDue,
    Cancelled,
    Refunded,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Licence {
    pub tenant_id: String,
    /// The plan as bought, so a later price change does not rewrite what a customer paid for.
    pub plan: Plan,
    pub status: LicenceStatus,
    /// YYYY-MM-DD, the first day of access.
    pub starts: String,
    /// YYYY-MM-DD, the last day of access; None for a one-time licence.
    pub paid_through: Option<String>,
    /// Seats bought: 1 for a per-company licence, which covers every user in the tenant.
    pub seats: u32,
}

impl Licence {
    pub fn is_trial(&self) -> bool {
        self.plan.id == TRIAL_PLAN
    }
    /// Whether this licence is for `wanted`. The free trial tries every module.
    pub fn opens(&self, wanted: Product) -> bool {
        self.is_trial() || self.plan.product.covers(wanted)
    }
    /// The name an account keeps it under: one licence for each module, and the trial beside them, so buying one
    /// module leaves the trial of the others running. Forecast has the name every licence had before there were
    /// modules (trials from then are under it too).
    pub fn slot(&self) -> &'static str {
        match self.plan.product {
            _ if self.is_trial() => "LICENCE#trial",
            Product::Reserves => "LICENCE",
            Product::Payzone => "LICENCE#payzone",
            Product::Corestake => "LICENCE#corestake",
        }
    }
}

fn is_day(d: &str) -> bool {
    let b = d.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
        && (1..=12).contains(&d[5..7].parse::<u32>().unwrap_or(0))
        && (1..=31).contains(&d[8..].parse::<u32>().unwrap_or(0))
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        4 | 6 | 9 | 11 => 30,
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        _ => 31,
    }
}

/// The day before the same day `months` later, clamped to month end: a term bought on 2026-01-31 for one
/// month runs through 2026-02-27, and one bought on 2026-03-15 for twelve runs through 2027-03-14.
pub fn term_end(start: &str, months: u32) -> String {
    let y: i32 = start[..4].parse().unwrap_or(1970);
    let m: u32 = start[5..7].parse().unwrap_or(1);
    let d: u32 = start[8..].parse().unwrap_or(1);
    let total = (y * 12 + m as i32 - 1) + months as i32;
    let (ny, nm) = (total.div_euclid(12), total.rem_euclid(12) as u32 + 1);
    let nd = d.min(days_in_month(ny, nm));
    // The day before (ny, nm, nd).
    if nd > 1 {
        format!("{ny:04}-{nm:02}-{:02}", nd - 1)
    } else {
        let (py, pm) = if nm == 1 { (ny - 1, 12) } else { (ny, nm - 1) };
        format!("{py:04}-{pm:02}-{:02}", days_in_month(py, pm))
    }
}

/// Start a licence from a completed checkout.
pub fn licence_from_checkout(
    tenant_id: &str,
    plan: &Plan,
    paid_on: &str,
    seats: u32,
) -> Result<Licence, Refusal> {
    plan.validate()?;
    if !is_day(paid_on) {
        return Err(refuse("bad_date", "The payment date must be YYYY-MM-DD."));
    }
    let seats = match plan.seats {
        Seats::PerCompany => 1,
        Seats::PerUser if seats == 0 => {
            return Err(refuse(
                "no_seats",
                "A per-user licence needs at least one seat.",
            ));
        }
        Seats::PerUser => seats,
    };
    Ok(Licence {
        tenant_id: tenant_id.to_string(),
        plan: plan.clone(),
        status: LicenceStatus::Active,
        starts: paid_on.to_string(),
        paid_through: match plan.term {
            Term::OneTime => None,
            Term::Annual => Some(term_end(paid_on, 12)),
            Term::Monthly => Some(term_end(paid_on, 1)),
        },
        seats,
    })
}

/// A renewal Stripe collected: extend from the later of the old end and the payment date.
pub fn renew(lic: &Licence, paid_on: &str) -> Result<Licence, Refusal> {
    let months = match lic.plan.term {
        Term::OneTime => {
            return Err(refuse(
                "not_renewable",
                "A one-time licence does not renew.",
            ));
        }
        Term::Annual => 12,
        Term::Monthly => 1,
    };
    if !is_day(paid_on) {
        return Err(refuse("bad_date", "The payment date must be YYYY-MM-DD."));
    }
    let from = match &lic.paid_through {
        Some(end) if end.as_str() >= paid_on => next_day(end),
        _ => paid_on.to_string(),
    };
    Ok(Licence {
        status: LicenceStatus::Active,
        paid_through: Some(term_end(&from, months)),
        ..lic.clone()
    })
}

fn next_day(d: &str) -> String {
    let y: i32 = d[..4].parse().unwrap_or(1970);
    let m: u32 = d[5..7].parse().unwrap_or(1);
    let day: u32 = d[8..].parse().unwrap_or(1);
    if day < days_in_month(y, m) {
        format!("{y:04}-{m:02}-{:02}", day + 1)
    } else if m < 12 {
        format!("{y:04}-{:02}-01", m + 1)
    } else {
        format!("{:04}-01-01", y + 1)
    }
}

/// Days a running subscription stays open past its last paid day, while Stripe collects the renewal.
pub const RENEWAL_DAYS: u32 = 2;
/// Days an ended licence leaves to renew before the account is locked (Messer, 2026-12-22).
pub const GRACE_DAYS: u32 = 30;

/// What an account may do with the work it already has.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Access {
    Open,
    /// The licence is over: projects open and save, nothing comes in or goes out. Locked after `until` (YYYY-MM-DD;
    /// None when no end date is on record, which never locks).
    Grace {
        until: Option<String>,
    },
    /// Nothing opens until they buy: the trial is over, or the days to renew are.
    Locked,
}

pub fn access(lic: Option<&Licence>, today: &str) -> Access {
    // One user: too many people for the seats refuses the tools, but is not an ended licence.
    match (entitled(lic, today, 1), lic) {
        (Err(r), _) if r.code == "trial_ended" => Access::Locked,
        (Err(r), Some(l)) if matches!(r.code, "licence_expired" | "licence_ended") => {
            let until = l.paid_through.as_ref().map(|d| days_after(d, GRACE_DAYS));
            if until.as_deref().is_some_and(|u| today > u) {
                Access::Locked
            } else {
                Access::Grace { until }
            }
        }
        _ => Access::Open,
    }
}

/// How much `a` still allows: open, then the longest time left to renew, then locked.
fn rank(a: &Access) -> (u8, Option<String>) {
    match a {
        Access::Open => (3, None),
        Access::Grace { until: None } => (2, None),
        Access::Grace { until: Some(u) } => (1, Some(u.clone())),
        Access::Locked => (0, None),
    }
}
fn best<'a>(lics: impl Iterator<Item = &'a Licence>, today: &str) -> Option<Access> {
    lics.map(|l| access(Some(l), today))
        .max_by(|a, b| rank(a).cmp(&rank(b)))
}

/// What the account may do with its work in one module. A module it has no licence for is locked, unless the account
/// has no licence of any kind yet: its first visit starts the trial.
pub fn module_access(lics: &[Licence], today: &str, wanted: Product) -> Access {
    if lics.is_empty() {
        return Access::Open;
    }
    best(lics.iter().filter(|l| l.opens(wanted)), today).unwrap_or(Access::Locked)
}

/// What the account may do as a whole: locked only once every module is.
pub fn account_access(lics: &[Licence], today: &str) -> Access {
    best(lics.iter(), today).unwrap_or(Access::Open)
}

/// The licence that speaks for a module (or, with None, for the account): a working one before an ended one, one of its
/// own before the trial or another module's.
pub fn lead<'a>(
    lics: &'a [Licence],
    today: &str,
    users: u32,
    wanted: Option<Product>,
) -> Option<&'a Licence> {
    lics.iter()
        .filter(|l| wanted.is_none_or(|w| l.opens(w)))
        .max_by_key(|l| {
            (
                entitled(Some(l), today, users).is_ok(),
                rank(&access(Some(l), today)),
                !l.is_trial(),
                l.plan.product == wanted.unwrap_or_default(),
            )
        })
}

/// The day `days` after `d`.
pub fn days_after(d: &str, days: u32) -> String {
    (0..days).fold(d.to_string(), |d, _| next_day(&d))
}

/// May this tenant use the evaluation tools today, with this many users signed up?
pub fn entitled(lic: Option<&Licence>, today: &str, users: u32) -> Result<(), Refusal> {
    let Some(lic) = lic else {
        return Err(refuse("no_licence", "This account has no licence yet."));
    };
    match lic.status {
        LicenceStatus::Cancelled | LicenceStatus::Refunded if lic.paid_through.is_none() => {
            return Err(refuse("licence_ended", "This licence has ended."));
        }
        LicenceStatus::Refunded => {
            return Err(refuse("licence_ended", "This licence was refunded."));
        }
        _ => {}
    }
    if today < lic.starts.as_str() {
        return Err(refuse(
            "licence_not_started",
            format!("The licence starts on {}.", lic.starts),
        ));
    }
    // Stripe collects a renewal some hours into the day after the last paid one, so a running subscription is not over
    // until that has had time to arrive. One that ended for good is marked Cancelled and gets no such days.
    let slack = match (lic.status, lic.plan.term) {
        (LicenceStatus::Active, Term::Monthly | Term::Annual) => RENEWAL_DAYS,
        _ => 0,
    };
    if let Some(end) = &lic.paid_through
        && today > days_after(end, slack).as_str()
    {
        if lic.plan.id == TRIAL_PLAN {
            return Err(refuse(
                "trial_ended",
                format!("Your free trial ended on {end}. Buy a licence to carry on."),
            ));
        }
        return Err(refuse(
            "licence_expired",
            format!("The licence ran through {end}. Renew to continue."),
        ));
    }
    if lic.plan.seats == Seats::PerUser && users > lic.seats {
        return Err(refuse(
            "seats_exceeded",
            format!(
                "{users} users share {} seat(s). Add seats or remove a user.",
                lic.seats
            ),
        ));
    }
    Ok(())
}

/// May this account use `wanted` today, on any of its licences?
pub fn entitled_to(
    lics: &[Licence],
    today: &str,
    users: u32,
    wanted: Product,
) -> Result<(), Refusal> {
    match lead(lics, today, users, Some(wanted)) {
        Some(l) => entitled(Some(l), today, users),
        None if lics.is_empty() => entitled(None, today, users),
        None => Err(refuse(
            "wrong_product",
            format!(
                "This account does not have {} yet. Add it on the Account page.",
                wanted.name()
            ),
        )),
    }
}

// ---------- AI credits ----------

/// Per million tokens, in micro-dollars. Set from the published price list for the model in use; nothing here
/// assumes a value.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelPrice {
    pub input_per_mtok: i64,
    pub output_per_mtok: i64,
    pub cache_read_per_mtok: i64,
    pub cache_write_per_mtok: i64,
}

/// The `usage` block of a Claude API response.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    pub input_tokens: i64,
    pub output_tokens: i64,
    #[serde(default)]
    pub cache_read_input_tokens: i64,
    #[serde(default)]
    pub cache_creation_input_tokens: i64,
}

fn ceil_div(a: i128, b: i128) -> i128 {
    (a + b - 1).div_euclid(b)
}

/// What the call cost us, in micro-dollars, rounded up.
pub fn cost_micros(p: &ModelPrice, u: &Usage) -> i64 {
    let sum = i128::from(u.input_tokens) * i128::from(p.input_per_mtok)
        + i128::from(u.output_tokens) * i128::from(p.output_per_mtok)
        + i128::from(u.cache_read_input_tokens) * i128::from(p.cache_read_per_mtok)
        + i128::from(u.cache_creation_input_tokens) * i128::from(p.cache_write_per_mtok);
    ceil_div(sum.max(0), 1_000_000) as i64
}

/// What the customer is charged: cost times (1 + markup), markup in basis points, rounded up.
pub fn charge_micros(cost: i64, markup_bps: u32) -> i64 {
    ceil_div(
        i128::from(cost.max(0)) * (10_000 + i128::from(markup_bps)),
        10_000,
    ) as i64
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    /// Granted with a licence purchase or renewal.
    Starter,
    /// A credit pack bought through checkout.
    Purchase,
    /// A Claude call.
    Usage,
    /// Returned by support, or a refunded pack (negative).
    Adjustment,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub at: String,
    pub kind: EntryKind,
    /// Positive adds credit, negative spends it.
    pub micros: i64,
    /// Stripe event id, or the assist call id. Unique: a replayed webhook or retried call books nothing twice.
    pub reference: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ledger {
    pub entries: Vec<Entry>,
}

impl Ledger {
    pub fn balance(&self) -> i64 {
        self.entries.iter().map(|e| e.micros).sum()
    }
    /// Idempotent on `reference`: booking the same reference again changes nothing and says so.
    pub fn book(&mut self, e: Entry) -> Result<bool, Refusal> {
        if self.entries.iter().any(|x| x.reference == e.reference) {
            return Ok(false);
        }
        let sign_ok = match e.kind {
            EntryKind::Starter | EntryKind::Purchase => e.micros > 0,
            EntryKind::Usage => e.micros <= 0,
            EntryKind::Adjustment => true,
        };
        if !sign_ok {
            return Err(refuse(
                "entry_sign",
                "Purchases add credit and usage spends it.",
            ));
        }
        self.entries.push(e);
        Ok(true)
    }
    /// Before a Claude call: is there enough for a call estimated to cost this much?
    pub fn authorize(&self, estimate_micros: i64) -> Result<(), Refusal> {
        if self.balance() <= 0 || self.balance() < estimate_micros {
            return Err(refuse(
                "credit_low",
                "Not enough AI credit for this. Add credit to use AI features; everything else keeps working.",
            ));
        }
        Ok(())
    }
}

// ---------- Stripe webhooks ----------

/// Verify a `Stripe-Signature` header (`t=TIMESTAMP,v1=HEX[,v1=HEX...]`) over the raw body, with the
/// endpoint's signing secret, within `tolerance_s` of `now_s`. Comparison is constant-time.
pub fn verify_stripe(
    header: &str,
    body: &[u8],
    secret: &str,
    now_s: i64,
    tolerance_s: i64,
) -> Result<(), Refusal> {
    let mut t: Option<i64> = None;
    let mut sigs: Vec<&str> = Vec::new();
    for part in header.split(',') {
        match part.trim().split_once('=') {
            Some(("t", v)) => t = v.parse().ok(),
            Some(("v1", v)) => sigs.push(v),
            _ => {}
        }
    }
    let t = t.ok_or_else(|| refuse("stripe_signature", "The signature has no timestamp."))?;
    if (now_s - t).abs() > tolerance_s {
        return Err(refuse(
            "stripe_stale",
            "The webhook is outside the time tolerance.",
        ));
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .map_err(|_| refuse("stripe_secret", "The signing secret is unusable."))?;
    mac.update(t.to_string().as_bytes());
    mac.update(b".");
    mac.update(body);
    let expected: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if sigs
        .iter()
        .any(|s| s.as_bytes().ct_eq(expected.as_bytes()).into())
    {
        Ok(())
    } else {
        Err(refuse(
            "stripe_signature",
            "The webhook signature does not match.",
        ))
    }
}

#[cfg(test)]
mod tests;
