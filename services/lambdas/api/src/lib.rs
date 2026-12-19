//! ais-api's routes, written against `Store`, `Objects` and `Payments` so they run in tests without AWS.
//!
//! | Route                         | Who          | What                                                          |
//! |-------------------------------|--------------|---------------------------------------------------------------|
//! | `GET  /v1/me`                 | signed in    | licence, entitlement and AI credit balance                    |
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

pub mod assist;
pub mod aws;
pub mod feedback;
pub mod routes;

use std::future::Future;

use account::{Entry, Ledger, Licence, Plan};
use serde::{Deserialize, Serialize};

/// Everything configurable, loaded once from SSM (`/ais/config/*`) at cold start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Config {
    /// The licence plan the checkout sells. Ryan settles its price, term and seats later.
    pub plan: Option<Plan>,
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
    /// The Cognito subs (`sub`) of the people who may use /v1/admin/*. The access token carries no email, so an
    /// admin is named by sub, never by an email claim.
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
    fn licence(&self, tenant: &str)
    -> impl Future<Output = Result<Option<Licence>, String>> + Send;
    fn put_licence(&self, lic: &Licence) -> impl Future<Output = Result<(), String>> + Send;
    fn ledger(&self, tenant: &str) -> impl Future<Output = Result<Ledger, String>> + Send;
    /// Books one entry; false when its reference was already booked (idempotent).
    fn book(&self, tenant: &str, e: &Entry) -> impl Future<Output = Result<bool, String>> + Send;
    fn users(&self, tenant: &str) -> impl Future<Output = Result<u32, String>> + Send;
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
}

/// Starts an assist job in `ais-assist` without waiting for it.
pub trait Jobs {
    fn start(&self, tenant: &str, id: &str) -> impl Future<Output = Result<(), String>> + Send;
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
}

pub struct CheckoutItem {
    pub tenant_id: String,
    pub user_id: String,
    pub email: Option<String>,
    /// "licence" or "pack:<id>".
    pub product: String,
    pub name: String,
    pub price_cents: i64,
    pub quantity: u32,
    pub recurring: Option<&'static str>,
    pub success_url: String,
    pub cancel_url: String,
}

pub trait Payments {
    fn checkout(&self, item: &CheckoutItem) -> impl Future<Output = Result<String, String>> + Send;
    fn webhook_secret(&self) -> &str;
}
