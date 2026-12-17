//! ais-api's routes, written against `Store`, `Objects` and `Payments` so they run in tests without AWS.
//!
//! | Route                         | Who          | What                                                          |
//! |-------------------------------|--------------|---------------------------------------------------------------|
//! | `GET  /v1/me`                 | signed in    | licence, entitlement and AI credit balance                    |
//! | `POST /v1/uploads`            | licensed     | a presigned PUT for one file, size signed into the URL        |
//! | `POST /v1/intake`             | licensed     | read an uploaded file: kinds, sheets, mapped production       |
//! | `POST /v1/billing/checkout`   | signed in    | a Stripe Checkout URL for the licence or a credit pack        |
//! | `POST /v1/billing/webhook`    | Stripe       | signature-checked; books licences, renewals, refunds, credit  |

pub mod aws;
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
