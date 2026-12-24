//! ais-api's routes, written against `Store`, `Objects` and `Payments` so they run in tests without AWS.
//!
//! | Route                         | Who          | What                                                          |
//! |-------------------------------|--------------|---------------------------------------------------------------|
//! | `GET  /v1/me`                 | signed in    | the modules this account has, its licences and AI credit      |
//! | `POST /v1/uploads`            | licensed     | a presigned PUT for one file, size signed into the URL        |
//! | `POST /v1/intake`             | licensed     | read an uploaded file: kinds, sheets, mapped production       |
//! | `POST /v1/billing/checkout`   | signed in    | a Stripe Checkout URL for the licence or a credit pack        |
//! | `POST /v1/billing/webhook`    | Stripe       | signature-checked; books licences, renewals, refunds, credit  |
//! | `POST /v1/assist/map`         | licensed     | start an AI column-mapping proposal (metered)                 |
//! | `POST /v1/assist/extract`     | licensed     | start an AI read of a PDF or Word file's production (metered) |
//! | `GET  /v1/assist/jobs/{id}`   | signed in    | a job's status, its proposal, and what it cost               |
//! | `POST /v1/requests`           | signed in    | send a request, idea, problem or question from inside the app  |
//! | `GET  /v1/requests/mine`      | signed in    | the caller's own requests, where each stands, and our reply    |
//! | `GET  /v1/admin/requests`     | admin        | every request, newest first                                   |
//! | `POST /v1/admin/requests/{id}`| admin        | set a request's status and reply                              |
//! | `GET  /v1/admin/plans`        | admin        | the plans on sale and where they come from                    |
//! | `POST /v1/admin/plans`        | admin        | set the monthly and annual prices (kept in the table)         |
//! | `GET  /v1/admin/promos`       | admin        | the promo codes made here, with how often each was used       |
//! | `POST /v1/admin/promos`       | admin        | make a code for N free months (a Stripe coupon + promo code)  |
//! | `POST /v1/admin/promos/{id}`  | admin        | switch a code on or off                                       |
//! | `GET  /v1/admin/subscribers`  | admin        | the licence subscriptions in Stripe                           |
//! | `GET  /v1/admin/free`         | admin        | the free licences given by email, and who has taken theirs up |
//! | `POST /v1/admin/free`         | admin        | give an email a free licence and a copy of a project          |
//! | `POST /v1/admin/free/remove`  | admin        | take a free licence back                                      |
//!
//! | `/v1/corestake…`              | signed in    | company ownership records, holder emails, inbox (`corestake`)  |
//! | `POST /v1/holder`             | open         | a shareholder's or data room guest's page and sign-in (`corestake::holder`, `keystone`) |
//!
//! Every `/v1/admin/` path is refused before routing unless the caller's `sub` is in `Config::admins`.

pub mod access;
pub mod admin;
pub mod assist;
pub mod aws;
pub mod corestake;
pub mod desk;
pub mod ended;
pub mod feedback;
pub mod free;
pub mod keystone;
pub mod myevals;
pub mod myprojects;
pub mod payzone;
pub mod routes;
pub mod signing;
pub mod teams;
pub mod trial;

use std::future::Future;

use account::{Entry, Ledger, Licence, Plan};
use serde::{Deserialize, Serialize};

/// Everything configurable, loaded once from SSM (`/ais/config/*`) at cold start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Config {
    /// The licence plan the checkout sells, from before monthly and annual plans; read only when `plans` is empty.
    #[serde(default)]
    pub plan: Option<Plan>,
    /// The plans the checkout sells (id `monthly`, `annual`). Prices the admin sets in the app win over these.
    #[serde(default)]
    pub plans: Vec<Plan>,
    /// Credit packs: id, price in cents, credit in micro-dollars.
    pub packs: Vec<CreditPack>,
    pub upload_max_bytes: u64,
    /// Where checkout sends the customer back to.
    pub app_url: String,
    pub stripe_tolerance_s: i64,
    /// The sign-in module's application id for AIsopach (`custom:applicationId`); a token for any other app is refused.
    #[serde(default = "default_application_id")]
    pub application_id: String,
    /// The company self sign-up puts everyone in (the module's `selfSignup.clientId`). Its members are each their own
    /// tenant; members of any other company share that company's tenant.
    #[serde(default = "default_signup_company")]
    pub signup_company: String,
    /// The AI features (`assist`); absent until Ryan switches them on with their prices.
    #[serde(default)]
    pub assist: Option<assist::AssistConfig>,
    /// PayZone's prices and limits; absent: PayZone answers that it is not switched on.
    #[serde(default)]
    pub payzone: Option<payzone::PayzoneConfig>,
    /// The Cognito subs (`sub`) of the people who may use /v1/admin/* (deploy/14-admin.sh writes Ryan's). The access
    /// token carries no email, so an admin is named by sub, never by an email claim.
    #[serde(default)]
    pub admins: Vec<String>,
}

/// Is the caller an admin: their `sub` is on `Config.admins`.
pub fn is_admin(cfg: &Config, caller: &Caller) -> bool {
    !caller.user_id.is_empty() && cfg.admins.iter().any(|a| a == &caller.user_id)
}

fn default_application_id() -> String {
    "aisopach".into()
}

fn default_signup_company() -> String {
    "AIsopachUsers".into()
}

/// The tenant a signed-in person works in, from the sign-in module's claims. Someone who signed themselves up (or has
/// no company yet) is a tenant of one: their `sub`, which is also the key the module's stake probe reads. A member of a
/// company set up for them shares `CO#<clientId>`, which no `sub` (a UUID) can equal. A token from another
/// application is refused.
pub fn caller_from(
    cfg: &Config,
    sub: &str,
    application_id: Option<&str>,
    client_id: Option<&str>,
    email: Option<&str>,
) -> Option<Caller> {
    if sub.is_empty() || application_id != Some(cfg.application_id.as_str()) {
        return None;
    }
    let tenant_id = match client_id {
        Some(c) if !c.is_empty() && c != cfg.signup_company => format!("CO#{c}"),
        _ => sub.to_string(),
    };
    Some(Caller {
        user_id: sub.to_string(),
        tenant_id,
        email: email.map(str::to_string),
    })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreditPack {
    pub id: String,
    pub price_cents: i64,
    pub credit_micros: i64,
}

/// The caller, from the JWT authorizer's claims. None on the webhook.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub user_id: String,
    pub tenant_id: String,
    pub email: Option<String>,
}

pub struct Req {
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
    pub caller: Option<Caller>,
    /// `Stripe-Signature`, on the webhook only.
    pub stripe_signature: Option<String>,
    /// Today (YYYY-MM-DD) and now (Unix seconds), from the request time.
    pub today: String,
    pub now_s: i64,
}

#[derive(Debug, PartialEq)]
pub struct Resp {
    pub status: u16,
    pub body: serde_json::Value,
}

pub trait Store {
    /// The account's licences: at most one for each module, and its trial.
    fn licences_of(
        &self,
        tenant: &str,
    ) -> impl Future<Output = Result<Vec<Licence>, String>> + Send;
    /// Writes a licence over the one the account has under the same `Licence::slot`.
    fn put_licence(&self, lic: &Licence) -> impl Future<Output = Result<(), String>> + Send;
    /// Every account's licences, for the admin.
    fn licences(&self) -> impl Future<Output = Result<Vec<Licence>, String>> + Send;
    /// Writes a licence where the account has none under that slot; false, and nothing written, when it has.
    fn put_first_licence(&self, lic: &Licence)
    -> impl Future<Output = Result<bool, String>> + Send;
    fn ledger(&self, tenant: &str) -> impl Future<Output = Result<Ledger, String>> + Send;
    /// Books one entry; false when its reference was already booked (idempotent).
    fn book(&self, tenant: &str, e: &Entry) -> impl Future<Output = Result<bool, String>> + Send;
    fn users(&self, tenant: &str) -> impl Future<Output = Result<u32, String>> + Send;
    /// The plans the admin set in the app, if any (`SITE` / `PLANS`).
    fn site_plans(&self) -> impl Future<Output = Result<Option<Vec<Plan>>, String>> + Send;
    fn put_site_plans(&self, plans: &[Plan]) -> impl Future<Output = Result<(), String>> + Send;
    fn put_job(&self, job: &assist::Job) -> impl Future<Output = Result<(), String>> + Send;
    fn job(
        &self,
        tenant: &str,
        id: &str,
    ) -> impl Future<Output = Result<Option<assist::Job>, String>> + Send;
    /// Requests from inside the app (`feedback`), all in one partition.
    fn put_request(&self, r: &feedback::Request)
    -> impl Future<Output = Result<(), String>> + Send;
    fn request(
        &self,
        id: &str,
    ) -> impl Future<Output = Result<Option<feedback::Request>, String>> + Send;
    /// Every request, oldest first.
    fn requests(&self) -> impl Future<Output = Result<Vec<feedback::Request>, String>> + Send;
    /// A JSON document and its version, by partition and key (teams).
    fn doc(
        &self,
        pk: &str,
        sk: &str,
    ) -> impl Future<Output = Result<Option<(String, u64)>, String>> + Send;
    /// Every document in a partition whose key starts with `prefix`: (key, JSON, version).
    fn docs(
        &self,
        pk: &str,
        prefix: &str,
    ) -> impl Future<Output = Result<Vec<(String, String, u64)>, String>> + Send;
    /// Writes a document at `ver`; false when `expect` does not hold (someone wrote it since).
    fn put_doc(
        &self,
        pk: &str,
        sk: &str,
        json: &str,
        ver: u64,
        expect: Expect,
    ) -> impl Future<Output = Result<bool, String>> + Send;
    /// Deletes a document; false when it was not there.
    fn delete_doc(&self, pk: &str, sk: &str) -> impl Future<Output = Result<bool, String>> + Send;
    /// A person's sign-in email by their `sub`, from the sign-in module's `PROFILE` (teams name people by it,
    /// because the access token the app sends carries no email). None when it is not known.
    fn email_of(&self, user: &str) -> impl Future<Output = Result<Option<String>, String>> + Send;
}

/// What a conditional write expects to find.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Expect {
    Any,
    Absent,
    Version(u64),
}

/// Starts an assist job in `ais-assist` without waiting for it.
pub trait Jobs {
    fn start(&self, tenant: &str, id: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// A PayZone job, in `ais-eval` (its 15-minute limit); the assist function where none is set.
    fn start_eval(
        &self,
        tenant: &str,
        id: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        self.start(tenant, id)
    }
}

/// The Messages API: one request body in, the response JSON out.
pub trait Claude {
    fn messages(
        &self,
        body: &serde_json::Value,
        beta: Option<&'static str>,
    ) -> impl Future<Output = Result<serde_json::Value, String>> + Send;
}

pub trait Objects {
    fn presign_put(
        &self,
        key: &str,
        bytes: u64,
    ) -> impl Future<Output = Result<String, String>> + Send;
    /// Returns None when the object is missing; refuses objects over `max`.
    fn get(
        &self,
        key: &str,
        max: u64,
    ) -> impl Future<Output = Result<Option<Vec<u8>>, String>> + Send;
    /// Writes one JSON object (a copy of a project for a new person).
    fn put(&self, key: &str, body: Vec<u8>) -> impl Future<Output = Result<(), String>> + Send;
    /// A short-lived link to download one object.
    fn presign_get(&self, key: &str) -> impl Future<Output = Result<String, String>> + Send;
    /// The same, saved or shown under its own name: `show` opens it in the browser instead of saving it.
    fn presign_file(
        &self,
        key: &str,
        _name: &str,
        _kind: &str,
        _show: bool,
    ) -> impl Future<Output = Result<String, String>> + Send {
        self.presign_get(key)
    }
    /// Deletes one object (an old save of a person's project); a missing object is not an error.
    fn delete(&self, key: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// The malware scan's verdict on one object (the `GuardDutyMalwareScanStatus` tag GuardDuty writes),
    /// or None while the scan has not finished or no scan is set up.
    fn scan_status(
        &self,
        _key: &str,
    ) -> impl Future<Output = Result<Option<String>, String>> + Send {
        async { Ok(None) }
    }
}

pub struct CheckoutItem {
    pub tenant_id: String,
    pub user_id: String,
    pub email: Option<String>,
    /// "licence" or "pack:<id>".
    pub product: String,
    /// The licence plan's id (`monthly`, `annual`); empty for a credit pack.
    pub plan_id: String,
    /// A fixed Stripe product to sell under (`ais_licence_<plan>`), so promo codes can be limited to it.
    pub stripe_product: Option<String>,
    pub name: String,
    pub price_cents: i64,
    pub quantity: u32,
    pub recurring: Option<&'static str>,
    pub success_url: String,
    pub cancel_url: String,
}

/// A promo code to make: `months` free months of the plans in `products`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PromoSpec {
    pub code: String,
    pub months: u32,
    pub max_redemptions: Option<u32>,
    /// Unix seconds; the code stops working after this.
    pub expires_at: Option<i64>,
    pub note: String,
    /// The Stripe products the free months apply to, with their display names.
    pub products: Vec<(String, String)>,
}

/// A promo code as the admin panel shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Promo {
    pub id: String,
    pub code: String,
    pub active: bool,
    pub months: Option<u32>,
    pub times_redeemed: u32,
    pub max_redemptions: Option<u32>,
    pub expires_at: Option<i64>,
    pub note: String,
    pub created: i64,
}

/// A licence subscription as the admin panel shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subscriber {
    pub id: String,
    pub email: Option<String>,
    pub tenant_id: String,
    pub plan: String,
    pub status: String,
    pub created: i64,
    pub current_period_end: Option<i64>,
    /// A promo code (or other discount) is on the subscription.
    pub discounted: bool,
    pub cancel_at_period_end: bool,
}

pub trait Payments {
    /// Are payments set up (both Stripe secrets present)? When not, checkout, the webhook and the admin's Stripe
    /// views refuse with `payments_off` instead of calling Stripe.
    fn ready(&self) -> bool {
        true
    }
    fn checkout(&self, item: &CheckoutItem) -> impl Future<Output = Result<String, String>> + Send;
    fn webhook_secret(&self) -> &str;
    fn create_promo(&self, spec: &PromoSpec) -> impl Future<Output = Result<Promo, String>> + Send;
    fn promos(&self) -> impl Future<Output = Result<Vec<Promo>, String>> + Send;
    fn set_promo_active(
        &self,
        id: &str,
        active: bool,
    ) -> impl Future<Output = Result<Promo, String>> + Send;
    fn subscribers(&self) -> impl Future<Output = Result<Vec<Subscriber>, String>> + Send;
}
