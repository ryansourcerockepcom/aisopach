use std::collections::HashMap;
use std::sync::Mutex;

use account::{Ledger, Licence, Plan, Seats, Term};

use super::*;
use crate::CreditPack;

fn sign(secret: &str, t: i64, body: &[u8]) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(format!("{t}.").as_bytes());
    mac.update(body);
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Default)]
struct Mem {
    licences: Mutex<HashMap<String, Licence>>,
    ledgers: Mutex<HashMap<String, Ledger>>,
}
impl Store for Mem {
    async fn licence(&self, t: &str) -> Result<Option<Licence>, String> {
        Ok(self.licences.lock().unwrap().get(t).cloned())
    }
    async fn put_licence(&self, l: &Licence) -> Result<(), String> {
        self.licences
            .lock()
            .unwrap()
            .insert(l.tenant_id.clone(), l.clone());
        Ok(())
    }
    async fn ledger(&self, t: &str) -> Result<Ledger, String> {
        Ok(self
            .ledgers
            .lock()
            .unwrap()
            .get(t)
            .cloned()
            .unwrap_or_default())
    }
    async fn book(&self, t: &str, e: &account::Entry) -> Result<bool, String> {
        self.ledgers
            .lock()
            .unwrap()
            .entry(t.into())
            .or_default()
            .book(e.clone())
            .map_err(|r| r.message)
    }
    async fn users(&self, _: &str) -> Result<u32, String> {
        Ok(1)
    }
}

#[derive(Default)]
struct Bucket(Mutex<HashMap<String, Vec<u8>>>);
impl Objects for Bucket {
    async fn presign_put(&self, key: &str, bytes: u64) -> Result<String, String> {
        Ok(format!("https://uploads.example/{key}?len={bytes}"))
    }
    async fn get(&self, key: &str, _: u64) -> Result<Option<Vec<u8>>, String> {
        Ok(self.0.lock().unwrap().get(key).cloned())
    }
}

struct Pay;
impl Payments for Pay {
    async fn checkout(&self, item: &CheckoutItem) -> Result<String, String> {
        Ok(format!(
            "https://checkout.example/{}?q={}&p={}&r={}",
            item.product,
            item.quantity,
            item.price_cents,
            item.recurring.unwrap_or("once")
        ))
    }
    fn webhook_secret(&self) -> &str {
        "whsec_test"
    }
}

fn cfg(term: Term, seats: Seats) -> Config {
    Config {
        // Test values only.
        plan: Some(Plan {
            id: "std".into(),
            name: "AIsopach Forecast".into(),
            price_cents: 19_900,
            term,
            seats,
            starter_credit_micros: 2_000_000,
        }),
        packs: vec![CreditPack {
            id: "small".into(),
            price_cents: 2_000,
            credit_micros: 20_000_000,
        }],
        upload_max_bytes: 50 * 1_048_576,
        app_url: "https://app.example".into(),
        stripe_tolerance_s: 300,
        application_id: "aisopach".into(),
        signup_company: "AIsopachUsers".into(),
    }
}

const NOW: i64 = 1_797_480_000; // 2026-12-17

fn req(method: &str, path: &str, body: &str, tenant: Option<&str>) -> Req {
    Req {
        method: method.into(),
        path: path.into(),
        body: body.as_bytes().to_vec(),
        caller: tenant.map(|t| Caller {
            user_id: "u1".into(),
            tenant_id: t.into(),
            email: Some("person@example.com".into()),
        }),
        stripe_signature: None,
        today: "2026-12-17".into(),
        now_s: NOW,
    }
}
fn hook(body: &str) -> Req {
    let mut r = req("POST", "/v1/billing/webhook", body, None);
    r.stripe_signature = Some(format!(
        "t={NOW},v1={}",
        sign("whsec_test", NOW, body.as_bytes())
    ));
    r
}

#[tokio::test]
async fn signed_out_and_unlicensed_callers_are_refused_before_anything_runs() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay,
    );
    let r = route(&c, &s, &o, &p, &req("GET", "/v1/me", "", None)).await;
    assert_eq!(r.status, 401);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &req(
            "POST",
            "/v1/uploads",
            r#"{"name":"a.xlsx","bytes":10}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(
        (r.status, r.body["code"].as_str()),
        (402, Some("no_licence"))
    );
    let me = route(&c, &s, &o, &p, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["entitled"], false);
    assert_eq!(me.body["plan"]["price_cents"], 19_900);
}

#[tokio::test]
async fn checkout_then_webhook_starts_the_licence_and_grants_starter_credit_once() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay,
    );
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","seats":3}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(
        r.body["url"],
        "https://checkout.example/licence?q=3&p=19900&r=year"
    );
    let ev = format!(
        r#"{{"id":"evt_1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence","seats":"3"}}}}}}}}"#
    );
    assert_eq!(route(&c, &s, &o, &p, &hook(&ev)).await.status, 200);
    assert_eq!(
        route(&c, &s, &o, &p, &hook(&ev)).await.status,
        200,
        "a replay is accepted and books nothing"
    );
    let me = route(&c, &s, &o, &p, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["entitled"], true);
    assert_eq!(me.body["licence"]["seats"], 3);
    assert_eq!(me.body["licence"]["paid_through"], "2027-12-16");
    assert_eq!(me.body["creditMicros"], 2_000_000);
}

#[tokio::test]
async fn bad_signatures_and_foreign_events_change_nothing() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay,
    );
    let ev = r#"{"id":"evt_x","type":"checkout.session.completed","data":{"object":{"metadata":{"tenant_id":"t1","product":"licence"}}}}"#;
    let mut forged = hook(ev);
    forged.body = ev.replace("t1", "t2").into_bytes();
    assert_eq!(route(&c, &s, &o, &p, &forged).await.status, 400);
    let mut unsigned = hook(ev);
    unsigned.stripe_signature = None;
    assert_eq!(route(&c, &s, &o, &p, &unsigned).await.status, 400);
    assert!(s.licences.lock().unwrap().is_empty());
    let other =
        r#"{"id":"evt_y","type":"checkout.session.completed","data":{"object":{"metadata":{}}}}"#;
    assert_eq!(
        route(&c, &s, &o, &p, &hook(other)).await.body["ignored"],
        "checkout.session.completed"
    );
}

#[tokio::test]
async fn credit_packs_renewals_and_refunds_follow_their_events() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay,
    );
    let start = format!(
        r#"{{"id":"evt_1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence"}}}}}}}}"#
    );
    route(&c, &s, &o, &p, &hook(&start)).await;
    let pack = r#"{"id":"evt_2","type":"checkout.session.completed","data":{"object":{"metadata":{"tenant_id":"t1","product":"pack:small"}}}}"#;
    assert_eq!(
        route(&c, &s, &o, &p, &hook(pack)).await.body["credit"],
        "added"
    );
    let renewal = format!(
        r#"{{"id":"evt_3","type":"invoice.paid","created":{},"data":{{"object":{{"billing_reason":"subscription_cycle","parent":{{"subscription_details":{{"metadata":{{"tenant_id":"t1","product":"licence"}}}}}}}}}}}}"#,
        NOW + 30 * 86_400
    );
    assert_eq!(
        route(&c, &s, &o, &p, &hook(&renewal)).await.body["licence"],
        "renewed"
    );
    let me = route(&c, &s, &o, &p, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["licence"]["paid_through"], "2027-02-16");
    assert_eq!(me.body["creditMicros"], 2_000_000 + 20_000_000 + 2_000_000);
    let refund = r#"{"id":"evt_4","type":"charge.refunded","data":{"object":{"metadata":{"tenant_id":"t1","product":"licence"}}}}"#;
    route(&c, &s, &o, &p, &hook(refund)).await;
    let me = route(&c, &s, &o, &p, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["entitled"], false);
}

#[tokio::test]
async fn uploads_and_intake_stay_inside_the_tenant_and_read_the_file() {
    let (c, s, o, p) = (
        cfg(Term::OneTime, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay,
    );
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &req(
            "POST",
            "/v1/uploads",
            r#"{"name":"../Prod 2025.csv","bytes":120}"#,
            Some("t1"),
        ),
    )
    .await;
    let key = r.body["key"].as_str().unwrap().to_string();
    assert!(
        key.starts_with("tenants/t1/uploads/") && key.ends_with("/__Prod_2025.csv"),
        "{key}"
    );
    let big = format!(r#"{{"name":"x","bytes":{}}}"#, 51 * 1_048_576);
    assert_eq!(
        route(
            &c,
            &s,
            &o,
            &p,
            &req("POST", "/v1/uploads", &big, Some("t1"))
        )
        .await
        .status,
        413
    );

    let csv = "API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf)\n42-329-41234,HENSLEY 1H,HENSLEY,Demo,2025-01,1200,2400\n42-329-41234,HENSLEY 1H,HENSLEY,Demo,2025-02,1150,2300\n";
    o.0.lock()
        .unwrap()
        .insert(key.clone(), csv.as_bytes().to_vec());
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &req(
            "POST",
            "/v1/intake",
            &format!(r#"{{"key":"{key}"}}"#),
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body["file"]["kind"], "csv");
    assert_eq!(r.body["sheets"][0]["status"], "ready");
    assert_eq!(r.body["sheets"][0]["production"][1]["month"], "2025-02");
    assert_eq!(r.body["sheets"][0]["production"][1]["api"], "4232941234");

    let theirs = r#"{"key":"tenants/t2/uploads/x/a.csv"}"#;
    assert_eq!(
        route(
            &c,
            &s,
            &o,
            &p,
            &req("POST", "/v1/intake", theirs, Some("t1"))
        )
        .await
        .status,
        403
    );
    let sneaky = r#"{"key":"tenants/t1/uploads/../../t2/uploads/a.csv"}"#;
    assert_eq!(
        route(
            &c,
            &s,
            &o,
            &p,
            &req("POST", "/v1/intake", sneaky, Some("t1"))
        )
        .await
        .status,
        403
    );
}

#[test]
fn the_xlsx_fixture_reads_through_the_report_shape() {
    let bytes = include_bytes!("../../../intake/fixtures/production.xlsx");
    let v = intake_report("production.xlsx", bytes, 50 * 1_048_576);
    assert_eq!(v["file"]["kind"], "xlsx");
    let prod = v["sheets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["sheet"] == "Production")
        .unwrap();
    assert_eq!(prod["production"][0]["month"], "2025-01");
}

#[test]
fn tenant_comes_from_the_sign_in_claims() {
    let c = cfg(Term::Annual, Seats::PerUser);
    let me = crate::caller_from(&c, "u-1", Some("aisopach"), Some("AIsopachUsers"), None).unwrap();
    assert_eq!(me.tenant_id, "u-1");
    let none = crate::caller_from(&c, "u-1", Some("aisopach"), None, None).unwrap();
    assert_eq!(none.tenant_id, "u-1");
    let co = crate::caller_from(&c, "u-1", Some("aisopach"), Some("Acme"), Some("a@b.c")).unwrap();
    assert_eq!(co.tenant_id, "CO#Acme");
    assert_eq!(co.email.as_deref(), Some("a@b.c"));
    assert!(crate::caller_from(&c, "u-1", Some("fifthmeridian"), Some("Acme"), None).is_none());
    assert!(crate::caller_from(&c, "u-1", None, None, None).is_none());
    assert!(crate::caller_from(&c, "", Some("aisopach"), None, None).is_none());
}
