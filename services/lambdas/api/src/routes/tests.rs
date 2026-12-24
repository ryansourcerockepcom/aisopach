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
    licences: Mutex<std::collections::BTreeMap<(String, &'static str), Licence>>,
    ledgers: Mutex<HashMap<String, Ledger>>,
    jobs: Mutex<HashMap<String, crate::assist::Job>>,
    started: Mutex<Vec<String>>,
    requests: Mutex<Vec<crate::feedback::Request>>,
    site_plans: Mutex<Option<Vec<Plan>>>,
    docs: Mutex<std::collections::BTreeMap<(String, String), (String, u64)>>,
    emails: Mutex<HashMap<String, String>>,
}
impl Store for Mem {
    async fn email_of(&self, user: &str) -> Result<Option<String>, String> {
        Ok(self.emails.lock().unwrap().get(user).cloned())
    }
    async fn doc(&self, pk: &str, sk: &str) -> Result<Option<(String, u64)>, String> {
        Ok(self
            .docs
            .lock()
            .unwrap()
            .get(&(pk.to_string(), sk.to_string()))
            .cloned())
    }
    async fn docs(&self, pk: &str, prefix: &str) -> Result<Vec<(String, String, u64)>, String> {
        Ok(self
            .docs
            .lock()
            .unwrap()
            .iter()
            .filter(|((p, k), _)| p == pk && k.starts_with(prefix))
            .map(|((_, k), (j, v))| (k.clone(), j.clone(), *v))
            .collect())
    }
    async fn put_doc(
        &self,
        pk: &str,
        sk: &str,
        json: &str,
        ver: u64,
        expect: crate::Expect,
    ) -> Result<bool, String> {
        let mut d = self.docs.lock().unwrap();
        let k = (pk.to_string(), sk.to_string());
        let ok = match expect {
            crate::Expect::Any => true,
            crate::Expect::Absent => !d.contains_key(&k),
            crate::Expect::Version(v) => d.get(&k).is_some_and(|x| x.1 == v),
        };
        if ok {
            d.insert(k, (json.to_string(), ver));
        }
        Ok(ok)
    }
    async fn delete_doc(&self, pk: &str, sk: &str) -> Result<bool, String> {
        Ok(self
            .docs
            .lock()
            .unwrap()
            .remove(&(pk.to_string(), sk.to_string()))
            .is_some())
    }
    async fn licences_of(&self, t: &str) -> Result<Vec<Licence>, String> {
        let all = self.licences.lock().unwrap();
        Ok(all
            .iter()
            .filter(|((x, _), _)| x == t)
            .map(|(_, l)| l.clone())
            .collect())
    }
    async fn put_licence(&self, l: &Licence) -> Result<(), String> {
        self.licences
            .lock()
            .unwrap()
            .insert((l.tenant_id.clone(), l.slot()), l.clone());
        Ok(())
    }
    async fn licences(&self) -> Result<Vec<Licence>, String> {
        Ok(self.licences.lock().unwrap().values().cloned().collect())
    }
    async fn put_first_licence(&self, l: &Licence) -> Result<bool, String> {
        let mut m = self.licences.lock().unwrap();
        let k = (l.tenant_id.clone(), l.slot());
        if m.contains_key(&k) {
            return Ok(false);
        }
        m.insert(k, l.clone());
        Ok(true)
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
    async fn site_plans(&self) -> Result<Option<Vec<Plan>>, String> {
        Ok(self.site_plans.lock().unwrap().clone())
    }
    async fn put_site_plans(&self, p: &[Plan]) -> Result<(), String> {
        *self.site_plans.lock().unwrap() = Some(p.to_vec());
        Ok(())
    }
    async fn put_job(&self, j: &crate::assist::Job) -> Result<(), String> {
        self.jobs
            .lock()
            .unwrap()
            .insert(format!("{}|{}", j.tenant_id, j.id), j.clone());
        Ok(())
    }
    async fn job(&self, t: &str, id: &str) -> Result<Option<crate::assist::Job>, String> {
        Ok(self.jobs.lock().unwrap().get(&format!("{t}|{id}")).cloned())
    }
    async fn put_request(&self, r: &crate::feedback::Request) -> Result<(), String> {
        let mut v = self.requests.lock().unwrap();
        v.retain(|x| x.id != r.id);
        v.push(r.clone());
        v.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(())
    }
    async fn request(&self, id: &str) -> Result<Option<crate::feedback::Request>, String> {
        Ok(self
            .requests
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.id == id)
            .cloned())
    }
    async fn requests(&self) -> Result<Vec<crate::feedback::Request>, String> {
        Ok(self.requests.lock().unwrap().clone())
    }
}
impl crate::Jobs for Mem {
    async fn start(&self, t: &str, id: &str) -> Result<(), String> {
        self.started.lock().unwrap().push(format!("{t}|{id}"));
        Ok(())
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
    async fn put(&self, key: &str, body: Vec<u8>) -> Result<(), String> {
        self.0.lock().unwrap().insert(key.into(), body);
        Ok(())
    }
    async fn presign_get(&self, key: &str) -> Result<String, String> {
        Ok(format!("https://uploads.example/{key}?get"))
    }
    async fn delete(&self, key: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .insert(format!("deleted:{key}"), vec![]);
        Ok(())
    }
    /// A test sets a file's scan verdict under "scan:<key>".
    async fn scan_status(&self, key: &str) -> Result<Option<String>, String> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(&format!("scan:{key}"))
            .map(|v| String::from_utf8_lossy(v).into_owned()))
    }
}

#[derive(Default)]
struct Pay {
    made: Mutex<Vec<crate::PromoSpec>>,
    /// Stripe secrets not put yet.
    off: bool,
}
fn promo_from(s: &crate::PromoSpec, n: usize) -> crate::Promo {
    crate::Promo {
        id: format!("promo_{n}"),
        code: s.code.clone(),
        active: true,
        months: Some(s.months),
        times_redeemed: 0,
        max_redemptions: s.max_redemptions,
        expires_at: s.expires_at,
        note: s.note.clone(),
        created: NOW,
    }
}
impl Payments for Pay {
    async fn checkout(&self, item: &CheckoutItem) -> Result<String, String> {
        Ok(format!(
            "https://checkout.example/{}?q={}&p={}&r={}&plan={}&sp={}",
            item.product,
            item.quantity,
            item.price_cents,
            item.recurring.unwrap_or("once"),
            item.plan_id,
            item.stripe_product.as_deref().unwrap_or("-"),
        ))
    }
    fn ready(&self) -> bool {
        !self.off
    }
    fn webhook_secret(&self) -> &str {
        "whsec_test"
    }
    async fn create_promo(&self, s: &crate::PromoSpec) -> Result<crate::Promo, String> {
        let mut made = self.made.lock().unwrap();
        if made.iter().any(|m| m.code == s.code) {
            return Err("stripe said: An active promotion code with `code` already exists.".into());
        }
        made.push(s.clone());
        Ok(promo_from(s, made.len()))
    }
    async fn promos(&self) -> Result<Vec<crate::Promo>, String> {
        let made = self.made.lock().unwrap();
        Ok(made
            .iter()
            .enumerate()
            .map(|(i, s)| promo_from(s, i + 1))
            .collect())
    }
    async fn set_promo_active(&self, id: &str, active: bool) -> Result<crate::Promo, String> {
        let made = self.made.lock().unwrap();
        let n: usize = id["promo_".len()..].parse().map_err(|_| "no such code")?;
        let mut p = promo_from(made.get(n - 1).ok_or("no such code")?, n);
        p.active = active;
        Ok(p)
    }
    async fn subscribers(&self) -> Result<Vec<crate::Subscriber>, String> {
        Ok(vec![])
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
            product: account::Product::Reserves,
        }),
        plans: vec![],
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
        assist: None,
        payzone: None,
        admins: vec!["admin-sub".into()],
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
        Pay::default(),
    );
    let r = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", None)).await;
    assert_eq!(r.status, 401);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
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
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    // Opening the app is what starts the free trial.
    assert_eq!(me.body["licence"]["plan"]["id"], "trial");
    assert_eq!(me.body["isAdmin"], false);
    assert_eq!(me.body["plan"]["price_cents"], 19_900);
}

#[tokio::test]
async fn checkout_then_webhook_starts_the_licence_and_grants_starter_credit_once() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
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
        "https://checkout.example/licence?q=3&p=19900&r=year&plan=std&sp=ais_licence_std"
    );
    let ev = format!(
        r#"{{"id":"evt_1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence","seats":"3"}}}}}}}}"#
    );
    assert_eq!(route(&c, &s, &o, &p, &s, &hook(&ev)).await.status, 200);
    assert_eq!(
        route(&c, &s, &o, &p, &s, &hook(&ev)).await.status,
        200,
        "a replay is accepted and books nothing"
    );
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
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
        Pay::default(),
    );
    let ev = r#"{"id":"evt_x","type":"checkout.session.completed","data":{"object":{"metadata":{"tenant_id":"t1","product":"licence"}}}}"#;
    let mut forged = hook(ev);
    forged.body = ev.replace("t1", "t2").into_bytes();
    assert_eq!(route(&c, &s, &o, &p, &s, &forged).await.status, 400);
    let mut unsigned = hook(ev);
    unsigned.stripe_signature = None;
    assert_eq!(route(&c, &s, &o, &p, &s, &unsigned).await.status, 400);
    assert!(s.licences.lock().unwrap().is_empty());
    let other =
        r#"{"id":"evt_y","type":"checkout.session.completed","data":{"object":{"metadata":{}}}}"#;
    assert_eq!(
        route(&c, &s, &o, &p, &s, &hook(other)).await.body["ignored"],
        "checkout.session.completed"
    );
}

#[tokio::test]
async fn credit_packs_renewals_and_refunds_follow_their_events() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let start = format!(
        r#"{{"id":"evt_1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence"}}}}}}}}"#
    );
    route(&c, &s, &o, &p, &s, &hook(&start)).await;
    let pack = r#"{"id":"evt_2","type":"checkout.session.completed","data":{"object":{"metadata":{"tenant_id":"t1","product":"pack:small"}}}}"#;
    assert_eq!(
        route(&c, &s, &o, &p, &s, &hook(pack)).await.body["credit"],
        "added"
    );
    let renewal = format!(
        r#"{{"id":"evt_3","type":"invoice.paid","created":{},"data":{{"object":{{"billing_reason":"subscription_cycle","parent":{{"subscription_details":{{"metadata":{{"tenant_id":"t1","product":"licence"}}}}}}}}}}}}"#,
        NOW + 30 * 86_400
    );
    assert_eq!(
        route(&c, &s, &o, &p, &s, &hook(&renewal)).await.body["licence"],
        "renewed"
    );
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["licence"]["paid_through"], "2027-02-16");
    assert_eq!(me.body["creditMicros"], 2_000_000 + 20_000_000 + 2_000_000);
    let refund = r#"{"id":"evt_4","type":"charge.refunded","data":{"object":{"metadata":{"tenant_id":"t1","product":"licence"}}}}"#;
    route(&c, &s, &o, &p, &s, &hook(refund)).await;
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["entitled"], false);
}

#[tokio::test]
async fn uploads_and_intake_stay_inside_the_tenant_and_read_the_file() {
    let (c, s, o, p) = (
        cfg(Term::OneTime, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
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
        &s,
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
            &s,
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
        &s,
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
            &s,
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
            &s,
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

fn with_assist(mut c: Config) -> Config {
    // Test values only; real prices come from SSM.
    c.assist = Some(crate::assist::AssistConfig {
        model: "claude-opus-5-5".into(),
        map_effort: "low".into(),
        extract_effort: "high".into(),
        prices: vec![crate::assist::NamedPrice {
            model: "claude-opus-5-5".into(),
            price: account::ModelPrice {
                input_per_mtok: 4_000_000,
                output_per_mtok: 20_000_000,
                cache_read_per_mtok: 200_000,
                cache_write_per_mtok: 5_000_000,
            },
        }],
        markup_bps: 0,
        map_estimate_micros: 50_000,
        extract_estimate_micros: 500_000,
        max_tokens: 16_000,
        fallbacks: true,
    });
    c
}

/// Answers every request with one fixed response, and remembers what it was sent.
struct Fake(serde_json::Value, Mutex<Vec<serde_json::Value>>);
impl crate::Claude for Fake {
    async fn messages(
        &self,
        body: &serde_json::Value,
        _: Option<&'static str>,
    ) -> Result<serde_json::Value, String> {
        self.1.lock().unwrap().push(body.clone());
        Ok(self.0.clone())
    }
}

#[tokio::test]
async fn an_assist_job_needs_ai_on_a_licence_and_credit_then_charges_once() {
    let (c, s, o, p) = (
        cfg(Term::OneTime, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let rows = r#"{"rows":[["Well","Prod Date","Oil BBL"],["Smith 1H","2025-01","100"]]}"#;
    let start = async |c: &Config| {
        let r = req("POST", "/v1/assist/map", rows, Some("t1"));
        route(c, &s, &o, &p, &s, &r).await
    };
    assert_eq!(start(&c).await.status, 402, "no licence");
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(start(&c).await.body["code"], "ai_off");
    let c = with_assist(c);
    assert_eq!(start(&c).await.body["code"], "credit_low");
    s.book(
        "t1",
        &account::Entry {
            at: "2026-12-01".into(),
            kind: account::EntryKind::Starter,
            micros: 2_000_000,
            reference: "starter".into(),
        },
    )
    .await
    .unwrap();
    let r = start(&c).await;
    assert_eq!(r.status, 202);
    let id = r.body["jobId"].as_str().unwrap().to_string();
    assert_eq!(s.started.lock().unwrap().as_slice(), [format!("t1|{id}")]);
    let poll = async || {
        let r = req("GET", &format!("/v1/assist/jobs/{id}"), "", Some("t1"));
        route(&c, &s, &o, &p, &s, &r).await
    };
    assert_eq!(poll().await.body["status"], "pending");
    let other = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", &format!("/v1/assist/jobs/{id}"), "", Some("t2")),
    )
    .await;
    assert_eq!(other.status, 404, "another tenant cannot see the job");

    let answer = serde_json::json!({"headerRow": 0, "layout": "wide", "confidence": 0.9, "notes": "",
        "columns": [{"column": 0, "field": "well"}, {"column": 1, "field": "month"}, {"column": 2, "field": "oil"}]});
    let claude = Fake(
        serde_json::json!({"model": "claude-opus-5-5", "stop_reason": "end_turn",
            "content": [{"type": "text", "text": answer.to_string()}],
            "usage": {"input_tokens": 10_000, "output_tokens": 1_000}}),
        Mutex::new(vec![]),
    );
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    assert_eq!(
        claude.1.lock().unwrap().len(),
        1,
        "a finished job is not run again"
    );
    let done = poll().await.body;
    assert_eq!(done["status"], "done");
    assert_eq!(done["result"]["mapping"]["oil"], 2);
    assert_eq!(done["chargedMicros"], 60_000);
    assert_eq!(s.ledger("t1").await.unwrap().balance(), 2_000_000 - 60_000);
}

#[tokio::test]
async fn extraction_reads_only_the_tenants_uploads_and_a_refusal_is_reported() {
    let c = with_assist(cfg(Term::OneTime, Seats::PerUser));
    let (s, o, p) = (Mem::default(), Bucket::default(), Pay::default());
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    s.book(
        "t1",
        &account::Entry {
            at: "2026-12-01".into(),
            kind: account::EntryKind::Starter,
            micros: 2_000_000,
            reference: "starter".into(),
        },
    )
    .await
    .unwrap();
    let theirs = r#"{"key":"tenants/t2/uploads/x/report.pdf"}"#;
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/assist/extract", theirs, Some("t1")),
    )
    .await;
    assert_eq!(r.status, 403);
    let key = "tenants/t1/uploads/abc/report.pdf";
    o.0.lock()
        .unwrap()
        .insert(key.into(), b"%PDF-1.7 test".to_vec());
    let body = format!(r#"{{"key":"{key}"}}"#);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/assist/extract", &body, Some("t1")),
    )
    .await;
    assert_eq!(r.status, 202);
    let id = r.body["jobId"].as_str().unwrap().to_string();
    let claude = Fake(
        serde_json::json!({"model": "claude-opus-5-5", "stop_reason": "refusal", "content": [],
            "usage": {"input_tokens": 1_000, "output_tokens": 0}}),
        Mutex::new(vec![]),
    );
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    let sent = claude.1.lock().unwrap()[0].clone();
    assert_eq!(sent["messages"][0]["content"][0]["type"], "document");
    let j = s.job("t1", &id).await.unwrap().unwrap();
    assert_eq!(j.status, crate::assist::Status::Failed);
    assert!(j.message.unwrap().contains("declined"));
    assert_eq!(
        j.charged_micros, 4_000,
        "the tokens the refusal used are charged"
    );
}

fn as_user(mut r: Req, user: &str) -> Req {
    if let Some(c) = r.caller.as_mut() {
        c.user_id = user.into();
        c.email = None;
    }
    r
}

#[tokio::test]
async fn requests_are_sent_by_anyone_signed_in_seen_by_their_sender_and_answered_by_an_admin() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    // Signed out: refused. Unlicensed but signed in: allowed.
    let body = r#"{"kind":"idea","title":"  Add a map of the wells ","detail":"By county","screen":"Wells","contact":"me@example.com"}"#;
    let r = route(&c, &s, &o, &p, &s, &req("POST", "/v1/requests", body, None)).await;
    assert_eq!(r.status, 401);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/requests", body, Some("t1")),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.body);
    assert_eq!(r.body["title"], "Add a map of the wells");
    assert_eq!(r.body["status"], "new");
    assert_eq!(r.body["contact"], "me@example.com");
    let id = r.body["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("20261217T"), "{id}");

    // Too short, unknown kind: refused with a reason.
    let bad = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/requests",
            r#"{"kind":"idea","title":"a"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(bad.status, 400);
    let bad = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/requests",
            r#"{"kind":"rant","title":"abc"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(bad.status, 400);

    // Someone else's request is not in my list.
    let other = as_user(
        req(
            "POST",
            "/v1/requests",
            r#"{"kind":"problem","title":"Chart is blank"}"#,
            Some("t2"),
        ),
        "u2",
    );
    assert_eq!(route(&c, &s, &o, &p, &s, &other).await.status, 201);
    let mine = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/requests/mine", "", Some("t1")),
    )
    .await;
    assert_eq!(mine.body["requests"].as_array().unwrap().len(), 1);

    // Not an admin: every /v1/admin/ path is refused.
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/admin/requests", "", Some("t1")),
    )
    .await;
    assert_eq!(
        (r.status, r.body["code"].as_str()),
        (403, Some("not_admin"))
    );
    let upd = format!("/v1/admin/requests/{id}");
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", &upd, r#"{"status":"live"}"#, Some("t1")),
    )
    .await;
    assert_eq!(r.status, 403);

    // The admin sees both, newest first, and answers one.
    let all = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &as_user(
            req("GET", "/v1/admin/requests", "", Some("t9")),
            "admin-sub",
        ),
    )
    .await;
    assert_eq!(all.status, 200);
    assert_eq!(all.body["requests"].as_array().unwrap().len(), 2);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &as_user(
            req(
                "POST",
                &upd,
                r#"{"status":"in-progress","reply":"On it: maps are next."}"#,
                Some("t9"),
            ),
            "admin-sub",
        ),
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.body);
    let mine = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/requests/mine", "", Some("t1")),
    )
    .await;
    assert_eq!(mine.body["requests"][0]["status"], "in-progress");
    assert_eq!(mine.body["requests"][0]["reply"], "On it: maps are next.");

    // A bad or unknown id.
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &as_user(
            req(
                "POST",
                "/v1/admin/requests/../x",
                r#"{"status":"live"}"#,
                Some("t9"),
            ),
            "admin-sub",
        ),
    )
    .await;
    assert_eq!(r.status, 404);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &as_user(
            req(
                "POST",
                "/v1/admin/requests/20990101T000000Z-aaaaaaaa",
                r#"{"status":"live"}"#,
                Some("t9"),
            ),
            "admin-sub",
        ),
    )
    .await;
    assert_eq!(r.status, 404);
}

#[tokio::test]
async fn one_person_can_send_twenty_requests_a_day() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    for i in 0..crate::feedback::PER_DAY {
        let mut r = req(
            "POST",
            "/v1/requests",
            r#"{"kind":"question","title":"How do I?"}"#,
            Some("t1"),
        );
        r.now_s += i as i64;
        assert_eq!(route(&c, &s, &o, &p, &s, &r).await.status, 201);
    }
    let mut r = req(
        "POST",
        "/v1/requests",
        r#"{"kind":"question","title":"How do I?"}"#,
        Some("t1"),
    );
    r.now_s += 100;
    assert_eq!(route(&c, &s, &o, &p, &s, &r).await.status, 429);
}

fn admin_req(method: &str, path: &str, body: &str) -> Req {
    let mut r = req(method, path, body, Some("admin-sub"));
    r.caller.as_mut().unwrap().user_id = "admin-sub".into();
    r
}

#[tokio::test]
async fn only_the_admin_reaches_the_admin_routes_and_runs_the_app_without_a_licence() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    for (m, path) in [
        ("GET", "/v1/admin/plans"),
        ("POST", "/v1/admin/plans"),
        ("GET", "/v1/admin/promos"),
        ("POST", "/v1/admin/promos"),
        ("POST", "/v1/admin/promos/promo_1"),
        ("GET", "/v1/admin/subscribers"),
        ("GET", "/v1/admin/free"),
        ("POST", "/v1/admin/free"),
        ("POST", "/v1/admin/free/remove"),
    ] {
        let r = route(&c, &s, &o, &p, &s, &req(m, path, "{}", Some("t1"))).await;
        assert_eq!(r.status, 403, "{m} {path} is for the admin only");
        let r = route(&c, &s, &o, &p, &s, &req(m, path, "{}", None)).await;
        assert_eq!(r.status, 401);
    }
    // A customer whose tenant id happens to equal the admin's sub is still not the admin: the user id is checked.
    let mut sneaky = req("GET", "/v1/admin/plans", "", Some("admin-sub"));
    sneaky.caller.as_mut().unwrap().user_id = "someone-else".into();
    assert_eq!(route(&c, &s, &o, &p, &s, &sneaky).await.status, 403);

    let me = route(&c, &s, &o, &p, &s, &admin_req("GET", "/v1/me", "")).await;
    assert_eq!(
        (me.body["isAdmin"].as_bool(), me.body["entitled"].as_bool()),
        (Some(true), Some(true))
    );
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["isAdmin"], false);
    let up = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("POST", "/v1/uploads", r#"{"name":"a.csv","bytes":10}"#),
    )
    .await;
    assert_eq!(up.status, 200, "the admin is let in without a licence");
}

#[tokio::test]
async fn the_admin_sets_monthly_and_annual_prices_and_customers_buy_either() {
    let (mut c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    c.plan = None;
    // With nothing saved or configured, Ryan's prices are on sale: $79 a user a month, $499 a user a year.
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["plans"][0]["price_cents"], 7_900);
    assert_eq!(me.body["plans"][1]["price_cents"], 49_900);
    assert_eq!(me.body["plans"][1]["seats"], "per_user");
    let seats = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","plan":"annual","seats":4}"#,
            Some("t9"),
        ),
    )
    .await;
    assert_eq!(
        seats.body["url"],
        "https://checkout.example/licence?q=4&p=49900&r=year&plan=annual&sp=ais_licence_annual"
    );

    let bad = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req(
            "POST",
            "/v1/admin/plans",
            r#"{"plans":[{"id":"weekly","priceCents":100}]}"#,
        ),
    )
    .await;
    assert_eq!(bad.status, 400);
    let set = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req(
            "POST",
            "/v1/admin/plans",
            r#"{"plans":[{"id":"annual","priceCents":199000},{"id":"monthly","priceCents":19900}]}"#,
        ),
    )
    .await;
    assert_eq!(set.status, 200);
    assert_eq!(set.body["plans"][0]["id"], "monthly");
    assert_eq!(set.body["plans"][1]["term"], "annual");

    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    // Prices saved before PayZone was sold alone still offer PayZone at its default.
    assert_eq!(me.body["plans"].as_array().unwrap().len(), 3);
    assert_eq!(me.body["plans"][2]["id"], "payzone_monthly");
    assert_eq!(me.body["plans"][2]["product"], "payzone");

    let annual = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","plan":"annual"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(
        annual.body["url"],
        "https://checkout.example/licence?q=1&p=199000&r=year&plan=annual&sp=ais_licence_annual"
    );
    // The webhook books the plan the customer chose, from the checkout's metadata.
    let ev = format!(
        r#"{{"id":"evt_a","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence","plan":"annual"}}}}}}}}"#
    );
    route(&c, &s, &o, &p, &s, &hook(&ev)).await;
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["licence"]["plan"]["id"], "annual");
    assert_eq!(me.body["licence"]["paid_through"], "2027-12-16");
    let again = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","plan":"monthly"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(again.body["code"], "already_licensed");

    // Taking every price off takes licences off sale.
    route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req(
            "POST",
            "/v1/admin/plans",
            r#"{"plans":[{"id":"payzone_monthly","priceCents":0}]}"#,
        ),
    )
    .await;
    let off = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence"}"#,
            Some("t2"),
        ),
    )
    .await;
    assert_eq!(off.body["code"], "no_plan");
}

#[tokio::test]
async fn promo_codes_give_free_monthly_months_and_are_checked_before_stripe() {
    let (mut c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    c.plan = None;
    let code = |body: &str| admin_req("POST", "/v1/admin/promos", body);
    route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req(
            "POST",
            "/v1/admin/plans",
            r#"{"plans":[{"id":"annual","priceCents":49900}]}"#,
        ),
    )
    .await;
    let early = route(&c, &s, &o, &p, &s, &code(r#"{"code":"BETA3","months":3}"#)).await;
    assert_eq!(early.body["code"], "no_monthly_plan");
    route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req(
            "POST",
            "/v1/admin/plans",
            r#"{"plans":[{"id":"monthly","priceCents":19900}]}"#,
        ),
    )
    .await;
    for bad in [
        r#"{"code":"no spaces","months":1}"#,
        r#"{"code":"OK","months":1}"#,
        r#"{"code":"BETA","months":0}"#,
        r#"{"code":"BETA","months":25}"#,
        r#"{"code":"BETA","months":1,"maxRedemptions":0}"#,
        r#"{"code":"BETA","months":1,"expiresOn":"2026-12-16"}"#,
        r#"{"code":"BETA","months":1,"expiresOn":"next week"}"#,
    ] {
        let r = route(&c, &s, &o, &p, &s, &code(bad)).await;
        assert_eq!(
            (r.status, r.body["code"].as_str()),
            (400, Some("bad_promo")),
            "{bad}"
        );
    }
    assert!(p.made.lock().unwrap().is_empty(), "nothing reached Stripe");

    let ok = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &code(r#"{"code":" beta-3 ","months":3,"maxRedemptions":20,"expiresOn":"2027-03-31","note":"Permian testers"}"#),
    )
    .await;
    assert_eq!(ok.status, 200, "{}", ok.body);
    assert_eq!(ok.body["promo"]["code"], "BETA-3");
    let spec = p.made.lock().unwrap()[0].clone();
    assert_eq!(spec.months, 3);
    assert_eq!(spec.expires_at, Some(1_806_537_599)); // 2027-03-31T23:59:59Z
    assert_eq!(spec.products[0].0, "ais_licence_monthly");

    let dup = route(&c, &s, &o, &p, &s, &code(r#"{"code":"BETA-3","months":1}"#)).await;
    assert_eq!(dup.status, 409, "Stripe's refusal is passed on");
    assert!(
        dup.body["message"]
            .as_str()
            .unwrap()
            .contains("already exists")
    );

    let list = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("GET", "/v1/admin/promos", ""),
    )
    .await;
    assert_eq!(list.body["promos"].as_array().unwrap().len(), 1);
    let off = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("POST", "/v1/admin/promos/promo_1", r#"{"active":false}"#),
    )
    .await;
    assert_eq!(off.body["promo"]["active"], false);
    let odd = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("POST", "/v1/admin/promos/../coupons", r#"{"active":false}"#),
    )
    .await;
    assert_eq!(odd.status, 404);
}

#[tokio::test]
async fn free_months_renew_on_zero_invoices_and_end_when_stripe_ends_the_subscription() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerCompany),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let start = format!(
        r#"{{"id":"evt_1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"amount_total":0,"metadata":{{"tenant_id":"t1","product":"licence","plan":"std"}}}}}}}}"#
    );
    route(&c, &s, &o, &p, &s, &hook(&start)).await;
    let free = format!(
        r#"{{"id":"evt_2","type":"invoice.paid","created":{},"data":{{"object":{{"amount_paid":0,"billing_reason":"subscription_cycle","parent":{{"subscription_details":{{"metadata":{{"tenant_id":"t1","product":"licence"}}}}}}}}}}}}"#,
        NOW + 31 * 86_400
    );
    route(&c, &s, &o, &p, &s, &hook(&free)).await;
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["licence"]["paid_through"], "2027-02-16");
    let ended = r#"{"id":"evt_3","type":"customer.subscription.deleted","data":{"object":{"metadata":{"tenant_id":"t1","product":"licence"}}}}"#;
    route(&c, &s, &o, &p, &s, &hook(ended)).await;
    let mut later = req("GET", "/v1/me", "", Some("t1"));
    later.today = "2027-02-17".into();
    let me = route(&c, &s, &o, &p, &s, &later).await;
    assert_eq!(me.body["entitled"], false);
}

#[tokio::test]
async fn without_stripe_the_account_page_works_and_payments_are_refused_cleanly() {
    let (c, s, o) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
    );
    let p = Pay {
        off: true,
        ..Pay::default()
    };
    // The admin's account page loads: no licence needed, credit shown.
    let me = route(&c, &s, &o, &p, &s, &admin_req("GET", "/v1/me", "")).await;
    assert_eq!(me.status, 200);
    assert_eq!(me.body["isAdmin"], true);
    assert_eq!(me.body["entitled"], true);
    assert_eq!(me.body["creditMicros"], 0);
    // So does anyone else's.
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.status, 200);
    // Checkout and the webhook refuse without calling Stripe.
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","seats":1}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(
        (r.status, r.body["code"].as_str()),
        (503, Some("payments_off"))
    );
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &hook(r#"{"id":"evt_1","type":"checkout.session.completed"}"#),
    )
    .await;
    assert_eq!(
        (r.status, r.body["code"].as_str()),
        (503, Some("payments_off"))
    );
    // The admin panel shows no codes or subscribers yet, and making a code is refused.
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("GET", "/v1/admin/promos", ""),
    )
    .await;
    assert_eq!(
        (r.status, r.body["paymentsOff"].as_bool()),
        (200, Some(true))
    );
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("GET", "/v1/admin/subscribers", ""),
    )
    .await;
    assert_eq!(r.status, 200);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("POST", "/v1/admin/promos", r#"{"code":"FREE3","months":3}"#),
    )
    .await;
    assert_eq!(
        (r.status, r.body["code"].as_str()),
        (503, Some("payments_off"))
    );
    // Prices can still be read.
    let r = route(&c, &s, &o, &p, &s, &admin_req("GET", "/v1/admin/plans", "")).await;
    assert_eq!(r.status, 200);
}

fn team_req(method: &str, path: &str, body: &str, user: &str) -> Req {
    let mut r = req(method, path, body, Some("t1"));
    if let Some(c) = r.caller.as_mut() {
        c.user_id = user.into();
        c.email = Some(format!("{user}@example.com"));
    }
    r
}

#[tokio::test]
async fn a_team_shares_projects_by_invite_and_refuses_a_save_over_someone_elses() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let go = |r: Req| {
        let (c, s, o, p) = (&c, &s, &o, &p);
        async move { route(c, s, o, p, s, &r).await }
    };
    // Ann makes a team and invites Bob as an editor.
    let r = go(team_req(
        "POST",
        "/v1/teams",
        r#"{"name":"Permian team"}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 201);
    let team = r.body["team"]["id"].as_str().unwrap().to_string();
    let r = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/invites"),
        r#"{"role":"owner"}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 201);
    assert_eq!(
        r.body["invite"]["role"], "editor",
        "an invite never makes an owner"
    );
    let code = r.body["invite"]["code"].as_str().unwrap().to_string();
    // Bob cannot see the team before joining, then joins; the code is spent.
    assert_eq!(
        go(team_req(
            "GET",
            &format!("/v1/teams/{team}/projects"),
            "",
            "bob"
        ))
        .await
        .status,
        404
    );
    let r = go(team_req(
        "POST",
        "/v1/teams/join",
        &format!(r#"{{"code":"{}"}}"#, code.to_lowercase()),
        "bob",
    ))
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body["role"], "editor");
    assert_eq!(
        go(team_req(
            "POST",
            "/v1/teams/join",
            &format!(r#"{{"code":"{code}"}}"#),
            "cat"
        ))
        .await
        .status,
        404
    );
    // Ann shares a project (version 1).
    let up = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/projects/p1/upload"),
        r#"{"bytes":100,"baseVersion":0}"#,
        "ann",
    ))
    .await;
    assert_eq!(up.status, 200);
    let key = up.body["key"].as_str().unwrap().to_string();
    assert!(key.starts_with(&format!("projects/{team}/p1/v1-")));
    let commit = |key: &str, base: u64, who: &str| {
        team_req(
            "POST",
            &format!("/v1/teams/{team}/projects/p1/commit"),
            &format!(
                r#"{{"name":"Midland","key":"{key}","bytes":100,"baseVersion":{base},"wells":3}}"#
            ),
            who,
        )
    };
    assert_eq!(go(commit(&key, 0, "ann")).await.status, 200);
    // Bob saves version 2 from version 1.
    let up = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/projects/p1/upload"),
        r#"{"bytes":120,"baseVersion":1}"#,
        "bob",
    ))
    .await;
    let k2 = up.body["key"].as_str().unwrap().to_string();
    let r = go(commit(&k2, 1, "bob")).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body["project"]["version"], 2);
    // Ann, still on version 1, is refused and told who saved.
    let r = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/projects/p1/upload"),
        r#"{"bytes":100,"baseVersion":1}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 409);
    assert_eq!(r.body["project"]["savedBy"], "bob");
    let r = go(commit(&key.replace("/v1-", "/v2-"), 1, "ann")).await;
    assert_eq!(r.status, 409);
    // A commit for another project's key is refused.
    let r = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/projects/p1/commit"),
        r#"{"name":"x","key":"projects/other/p1/v3-aa.json","bytes":1,"baseVersion":2}"#,
        "bob",
    ))
    .await;
    assert_eq!(r.status, 400);
    // Opening gives a download link; the list shows both people.
    let r = go(team_req(
        "GET",
        &format!("/v1/teams/{team}/projects/p1"),
        "",
        "bob",
    ))
    .await;
    assert!(r.body["url"].as_str().unwrap().contains("/v2-"));
    let r = go(team_req("GET", "/v1/teams", "", "bob")).await;
    assert_eq!(r.body["teams"][0]["members"].as_array().unwrap().len(), 2);
    // A viewer cannot save; the last owner cannot leave; Bob can leave.
    let r = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/members/bob"),
        r#"{"role":"viewer"}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 200);
    let r = go(team_req(
        "POST",
        &format!("/v1/teams/{team}/projects/p1/upload"),
        r#"{"bytes":1,"baseVersion":2}"#,
        "bob",
    ))
    .await;
    assert_eq!(r.status, 403);
    assert_eq!(
        go(team_req(
            "DELETE",
            &format!("/v1/teams/{team}/members/ann"),
            "",
            "ann"
        ))
        .await
        .status,
        409
    );
    assert_eq!(
        go(team_req(
            "DELETE",
            &format!("/v1/teams/{team}/members/bob"),
            "",
            "bob"
        ))
        .await
        .status,
        200
    );
    assert_eq!(
        go(team_req(
            "GET",
            &format!("/v1/teams/{team}/projects"),
            "",
            "bob"
        ))
        .await
        .status,
        404
    );
}

#[tokio::test]
async fn a_persons_projects_save_on_the_server_by_version_and_stay_their_own() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let go = |r: Req| {
        let (c, s, o, p) = (&c, &s, &o, &p);
        async move { route(c, s, o, p, s, &r).await }
    };
    let save = |base: u64, who: &'static str| {
        let go = &go;
        async move {
            let up = go(team_req(
                "POST",
                "/v1/projects/p1/upload",
                &format!(r#"{{"bytes":100,"baseVersion":{base}}}"#),
                who,
            ))
            .await;
            if up.status != 200 {
                return up;
            }
            let key = up.body["key"].as_str().unwrap().to_string();
            assert!(key.starts_with(&format!("projects/users/{who}/p1/v{}-", base + 1)));
            go(team_req(
                "POST",
                "/v1/projects/p1/commit",
                &format!(
                    r#"{{"name":"Midland","key":"{key}","bytes":100,"baseVersion":{base},"wells":4,"info":{{"icon":"rig"}}}}"#
                ),
                who,
            ))
            .await
        }
    };
    // Nothing saved yet; the first save is version 1, with the app's details kept as given.
    let r = go(team_req("GET", "/v1/projects", "", "ann")).await;
    assert_eq!(r.body["projects"].as_array().unwrap().len(), 0);
    let r = save(0, "ann").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body["project"]["version"], 1);
    assert_eq!(r.body["project"]["info"]["icon"], "rig");
    assert!(r.body["project"].get("history").is_none());
    // Another computer, still on version 0, is refused and told the version now saved.
    let r = save(0, "ann").await;
    assert_eq!(r.status, 409);
    assert_eq!(r.body["project"]["version"], 1);
    // Bob has none of Ann's projects, and cannot open hers.
    let r = go(team_req("GET", "/v1/projects", "", "bob")).await;
    assert_eq!(r.body["projects"].as_array().unwrap().len(), 0);
    assert_eq!(
        go(team_req("GET", "/v1/projects/p1", "", "bob"))
            .await
            .status,
        404
    );
    // A commit naming someone else's key is refused.
    let r = go(team_req(
        "POST",
        "/v1/projects/p1/commit",
        r#"{"name":"x","key":"projects/users/ann/p1/v2-aa.json","bytes":1,"baseVersion":1}"#,
        "bob",
    ))
    .await;
    assert_eq!(r.status, 400);
    // Twelve more saves: only the last ten objects are kept.
    for v in 1..13 {
        assert_eq!(save(v, "ann").await.status, 200);
    }
    let deleted =
        o.0.lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with("deleted:"))
            .count();
    assert_eq!(deleted, 3);
    let r = go(team_req("GET", "/v1/projects/p1", "", "ann")).await;
    assert!(r.body["url"].as_str().unwrap().contains("/v13-"));
    // Deleting marks it deleted (other computers drop it); it no longer opens; saving again brings it back.
    let r = go(team_req(
        "DELETE",
        "/v1/projects/p1",
        r#"{"baseVersion":12}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 409);
    let r = go(team_req(
        "DELETE",
        "/v1/projects/p1",
        r#"{"baseVersion":13}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 200);
    let r = go(team_req("GET", "/v1/projects", "", "ann")).await;
    assert_eq!(r.body["projects"][0]["deleted"], true);
    assert_eq!(r.body["projects"][0]["version"], 14);
    assert_eq!(
        go(team_req("GET", "/v1/projects/p1", "", "ann"))
            .await
            .status,
        404
    );
    let r = save(14, "ann").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body["project"]["deleted"], false);
    // Ids that cannot be keys are refused.
    let r = go(team_req(
        "POST",
        "/v1/projects/a..b/upload",
        r#"{"bytes":1,"baseVersion":0}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 400);
}

// ---------- PayZone ----------

fn with_payzone(c: Config) -> Config {
    let mut c = with_assist(c);
    c.payzone = Some(crate::payzone::PayzoneConfig {
        base_fee_cents: 4_900,
        per_well_quick_cents: 200,
        per_well_full_cents: 400,
        markup_bps: 20_000,
        owner_free: true,
        max_files: 60,
        max_total_bytes: 250 * 1_048_576,
        hold_wells: 10,
        digest_effort: "medium".into(),
        settle_effort: "high".into(),
        concurrency: 3,
        scan: false,
        scan_wait_s: 0,
    });
    c
}

/// Inputs as the settle call returns them (nulls included), for a two-well override.
fn settled() -> serde_json::Value {
    let d = |qi: f64| serde_json::json!({"qi": qi, "de": 0.3, "b": 1.0, "dmin": 0.08});
    let sc = serde_json::json!({"gas": d(38000.0), "oil": d(4800.0), "why": "recent trend"});
    serde_json::json!({
        "title": "Lot 1 - two wells", "interestType": "Override", "county": "Howard", "state": "TX", "operator": null,
        "effectiveMonth": "2026-12", "lagMonths": 2, "decimal": 0.00038,
        "netback": {"btu": 1.229, "gasDiff": -1.04, "gasDed": -1.25, "gasTax": 0.06, "nglYield": 6.36, "nglPctWti": 0.292,
                    "nglProc": 0.162, "nglTax": 0.066, "oilPct": 1.017, "oilDed": 0.014, "oilTax": 0.047},
        "floor": 40000, "scenarios": {"Low": sc, "Base": sc, "High": sc},
        "history": [{"month": "2026-09", "oil": 4963, "gas": 37620, "water": null}],
        "checks": [{"date": "2026-11-20", "month": "2026-09", "gross": 264.92, "net": 227.44, "face": null}],
        "wells": [{"name": "A 1H", "api": null, "decimal": null, "firstProd": null, "status": null, "note": null},
                  {"name": "A 2H", "api": null, "decimal": null, "firstProd": null, "status": null, "note": null}],
        "costFree": false, "bid": null,
        "narrative": {"bottomLine": "Small override.", "whatIsSold": [], "history": [], "pricing": [], "risks": [],
                      "upside": [], "diligence": [], "method": [], "sources": []}
    })
}

#[test]
fn payzone_quote_prices_a_client_and_frees_the_owner() {
    let c = with_payzone(cfg(Term::OneTime, Seats::PerUser));
    let (pz, a) = (c.payzone.as_ref().unwrap(), c.assist.as_ref().unwrap());
    let files = [
        crate::payzone::FileSize {
            name: "stubs.pdf".into(),
            bytes: 3_000_000,
        },
        crate::payzone::FileSize {
            name: "prod.xlsx".into(),
            bytes: 60_000,
        },
    ];
    let q = crate::payzone::quote(pz, a, &files, false);
    assert!(q.ai_low_micros > 0 && q.ai_high_micros > q.ai_low_micros);
    assert!(!q.owner);
    assert_eq!(q.hold_micros, q.price_high_micros);
    // $49 + 10 wells at $4 + 3x AI.
    assert_eq!(
        q.price_high_micros,
        49_000_000 + 40_000_000 + q.ai_high_micros * 3
    );
    let o = crate::payzone::quote(pz, a, &files, true);
    assert!(o.owner);
    assert_eq!(o.hold_micros, 0);
    use crate::payzone::{Depth, charge};
    assert_eq!(
        charge(pz, Depth::Full, 2, 2_000_000, false),
        49_000_000 + 8_000_000 + 6_000_000
    );
    assert_eq!(
        charge(pz, Depth::Quick, 2, 2_000_000, false),
        49_000_000 + 4_000_000 + 6_000_000
    );
    assert_eq!(charge(pz, Depth::Full, 2, 2_000_000, true), 0);
}

#[test]
fn payzone_settled_inputs_are_checked_and_completed() {
    let strip = serde_json::json!([{"month": "2027-01", "hh": 3.9, "wti": 78.3}]);
    let (v, wells) = crate::payzone::check_settled(settled(), "2026-12-17", &strip).unwrap();
    assert_eq!(wells, 2);
    assert_eq!(v["valuationDate"], "2026-12-17");
    assert_eq!(v["strip"], strip);
    assert!(v.get("operator").is_none(), "nulls are dropped");
    assert!(v["wells"][0].get("api").is_none());
    let mut bad = settled();
    bad["decimal"] = serde_json::json!(1.5);
    assert!(crate::payzone::check_settled(bad, "2026-12-17", &strip).is_err());
    let mut bad = settled();
    bad["scenarios"]["Low"]["gas"]["de"] = serde_json::json!(1.2);
    assert!(crate::payzone::check_settled(bad, "2026-12-17", &strip).is_err());
}

#[tokio::test]
async fn a_payzone_run_reads_every_file_settles_and_charges_a_client_once() {
    let c = with_payzone(cfg(Term::OneTime, Seats::PerUser));
    let (s, o, p) = (Mem::default(), Bucket::default(), Pay::default());
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    let k1 = "tenants/t1/uploads/a/stubs.pdf".to_string();
    let k2 = "tenants/t1/uploads/b/prod.csv".to_string();
    o.0.lock()
        .unwrap()
        .insert(k1.clone(), b"%PDF-1.7 stub".to_vec());
    o.0.lock()
        .unwrap()
        .insert(k2.clone(), b"Month,Oil\n2026-09,4963\n".to_vec());
    let body = serde_json::json!({"keys": [k1, k2], "depth": "full", "valuationDate": "2026-12-17",
        "strip": [{"month": "2027-01", "hh": 3.9, "wti": 78.3}]})
    .to_string();
    let start = async || {
        route(
            &c,
            &s,
            &o,
            &p,
            &s,
            &req("POST", "/v1/payzone/start", &body, Some("t1")),
        )
        .await
    };
    assert_eq!(start().await.body["code"], "credit_low");
    s.book(
        "t1",
        &account::Entry {
            at: "2026-12-01".into(),
            kind: account::EntryKind::Purchase,
            micros: 500_000_000,
            reference: "pack".into(),
        },
    )
    .await
    .unwrap();
    let r = start().await;
    assert_eq!(r.status, 202);
    let id = r.body["jobId"].as_str().unwrap().to_string();
    let theirs =
        serde_json::json!({"keys": ["tenants/t2/uploads/x/a.pdf"], "depth": "quick"}).to_string();
    assert_eq!(
        route(
            &c,
            &s,
            &o,
            &p,
            &s,
            &req("POST", "/v1/payzone/start", &theirs, Some("t1"))
        )
        .await
        .status,
        403
    );
    let claude = Fake(
        serde_json::json!({"model": "claude-opus-5-5", "stop_reason": "end_turn",
            "content": [{"type": "text", "text": settled().to_string()}],
            "usage": {"input_tokens": 100_000, "output_tokens": 10_000}}),
        Mutex::new(vec![]),
    );
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    let sent = claude.1.lock().unwrap().clone();
    assert_eq!(sent.len(), 3, "two digests and one settle, once");
    assert!(
        sent.iter()
            .any(|b| b["messages"][0]["content"][0]["type"] == "document"),
        "the PDF goes as a document"
    );
    assert!(
        sent[2]["output_config"]["format"].is_object(),
        "the settle asks for structured inputs"
    );
    let done = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", &format!("/v1/assist/jobs/{id}"), "", Some("t1")),
    )
    .await
    .body;
    assert_eq!(done["status"], "done");
    assert_eq!(done["result"]["wells"], 2);
    assert_eq!(done["result"]["inputs"]["strip"][0]["month"], "2027-01");
    // AI: 3 calls x (100K in at $4 + 10K out at $20) = 3 x $0.60 = $1.80; client: $49 + 2 x $4 + 3 x $1.80.
    assert_eq!(done["result"]["aiCostMicros"], 1_800_000);
    assert_eq!(done["chargedMicros"], 49_000_000 + 8_000_000 + 5_400_000);
    assert_eq!(
        s.ledger("t1").await.unwrap().balance(),
        500_000_000 - 62_400_000
    );
}

#[tokio::test]
async fn with_the_virus_scan_on_only_files_it_passed_are_read() {
    let mut c = with_payzone(cfg(Term::OneTime, Seats::PerUser));
    c.payzone.as_mut().unwrap().scan = true;
    let (s, o, p) = (Mem::default(), Bucket::default(), Pay::default());
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    s.book(
        "t1",
        &account::Entry {
            at: "2026-12-01".into(),
            kind: account::EntryKind::Purchase,
            micros: 500_000_000,
            reference: "pack".into(),
        },
    )
    .await
    .unwrap();
    let clean = "tenants/t1/uploads/a/prod.csv".to_string();
    let bad = "tenants/t1/uploads/b/bad.pdf".to_string();
    let waiting = "tenants/t1/uploads/c/late.csv".to_string();
    {
        let mut m = o.0.lock().unwrap();
        m.insert(clean.clone(), b"Month,Oil\n2026-09,4963\n".to_vec());
        m.insert(bad.clone(), b"%PDF-1.7 stub".to_vec());
        m.insert(waiting.clone(), b"Month,Oil\n2026-10,4800\n".to_vec());
        m.insert(format!("scan:{clean}"), b"NO_THREATS_FOUND".to_vec());
        m.insert(format!("scan:{bad}"), b"THREATS_FOUND".to_vec());
    }
    let body = serde_json::json!({"keys": [clean, bad, waiting], "depth": "full",
        "valuationDate": "2026-12-17", "strip": [{"month": "2027-01", "hh": 3.9, "wti": 78.3}]})
    .to_string();
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/payzone/start", &body, Some("t1")),
    )
    .await;
    assert_eq!(r.status, 202);
    let id = r.body["jobId"].as_str().unwrap().to_string();
    let claude = Fake(
        serde_json::json!({"model": "claude-opus-5-5", "stop_reason": "end_turn",
            "content": [{"type": "text", "text": settled().to_string()}],
            "usage": {"input_tokens": 1_000, "output_tokens": 100}}),
        Mutex::new(vec![]),
    );
    run_job(&c, &s, &o, &claude, "t1", &id, "2026-12-17")
        .await
        .unwrap();
    let sent = claude.1.lock().unwrap().clone();
    assert_eq!(sent.len(), 2, "one digest (the clean file) and the settle");
    assert!(
        !sent
            .iter()
            .any(|b| b["messages"][0]["content"][0]["type"] == "document"),
        "the flagged PDF never goes to the AI"
    );
    let done = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", &format!("/v1/assist/jobs/{id}"), "", Some("t1")),
    )
    .await
    .body;
    assert_eq!(done["status"], "done");
    let unread = done["result"]["unread"].to_string();
    assert!(
        unread.contains("bad.pdf") && unread.contains("flagged"),
        "{unread}"
    );
    assert!(
        unread.contains("late.csv") && unread.contains("did not finish"),
        "{unread}"
    );
}

#[tokio::test]
async fn the_owner_runs_payzone_without_credit_or_charge() {
    let c = with_payzone(cfg(Term::OneTime, Seats::PerUser));
    let (s, o, p) = (Mem::default(), Bucket::default(), Pay::default());
    let k = "tenants/t9/uploads/a/stubs.pdf".to_string();
    o.0.lock()
        .unwrap()
        .insert(k.clone(), b"%PDF-1.7 stub".to_vec());
    let mut r = req(
        "POST",
        "/v1/payzone/start",
        &serde_json::json!({"keys": [k], "depth": "full"}).to_string(),
        Some("t9"),
    );
    r.caller.as_mut().unwrap().user_id = "admin-sub".into();
    let started = route(&c, &s, &o, &p, &s, &r).await;
    assert_eq!(
        started.status, 202,
        "no licence, no credit: the owner still runs"
    );
    let id = started.body["jobId"].as_str().unwrap().to_string();
    let claude = Fake(
        serde_json::json!({"model": "claude-opus-5-5", "stop_reason": "end_turn",
            "content": [{"type": "text", "text": settled().to_string()}],
            "usage": {"input_tokens": 100_000, "output_tokens": 10_000}}),
        Mutex::new(vec![]),
    );
    run_job(&c, &s, &o, &claude, "t9", &id, "2026-12-17")
        .await
        .unwrap();
    let j = s.job("t9", &id).await.unwrap().unwrap();
    assert_eq!(j.status, crate::assist::Status::Done);
    assert_eq!(j.charged_micros, 0);
    assert_eq!(j.result.as_ref().unwrap()["owner"], true);
    assert_eq!(
        j.result.as_ref().unwrap()["aiCostMicros"],
        1_200_000,
        "the raw cost is recorded"
    );
    assert_eq!(s.ledger("t9").await.unwrap().balance(), 0);
}

#[tokio::test]
async fn teammates_are_named_by_their_sign_in_email_when_the_token_has_none() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    s.emails
        .lock()
        .unwrap()
        .insert("ann".into(), "ann@example.com".into());
    let go = |r: Req| {
        let (c, s, o, p) = (&c, &s, &o, &p);
        async move { route(c, s, o, p, s, &r).await }
    };
    // The app sends the access token, which carries no email claim.
    let no_email = |method: &str, path: &str, body: &str, user: &str| {
        let mut r = team_req(method, path, body, user);
        if let Some(c) = r.caller.as_mut() {
            c.email = None;
        }
        r
    };
    let r = go(no_email(
        "POST",
        "/v1/teams",
        r#"{"name":"Permian team"}"#,
        "ann",
    ))
    .await;
    assert_eq!(r.status, 201);
    let team = r.body["team"]["id"].as_str().unwrap().to_string();
    let r = go(no_email("GET", "/v1/teams", "", "ann")).await;
    let m = &r.body["teams"][0]["members"][0];
    assert_eq!(m["email"], "ann@example.com", "written from the profile");
    // A member saved before the lookup existed has no email: it is filled in when the team is read.
    let pk = format!("TEAM#{team}");
    let (json, ver) = s.doc(&pk, "MEMBER#ann").await.unwrap().unwrap();
    let mut v: serde_json::Value = serde_json::from_str(&json).unwrap();
    v["email"] = serde_json::Value::Null;
    s.put_doc(&pk, "MEMBER#ann", &v.to_string(), ver, crate::Expect::Any)
        .await
        .unwrap();
    let r = go(no_email("GET", "/v1/teams", "", "ann")).await;
    assert_eq!(r.body["teams"][0]["members"][0]["email"], "ann@example.com");
    // Someone with no profile stays unnamed rather than failing the request.
    s.emails.lock().unwrap().clear();
    let r = go(no_email("GET", "/v1/teams", "", "ann")).await;
    assert_eq!(r.status, 200);
    assert!(r.body["teams"][0]["members"][0]["email"].is_null());
}

#[tokio::test]
async fn a_payzone_plan_opens_payzone_but_not_the_reserves_tools() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let pz = crate::admin::default_payzone_plan();
    s.put_licence(&account::licence_from_checkout("t1", &pz, "2026-12-01", 1).unwrap())
        .await
        .unwrap();
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["products"]["payzone"], true);
    assert_eq!(me.body["products"]["reserves"], false);
    // Uploads (for the data room) and PayZone pass the licence check; PayZone itself is off in this config.
    let up = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/uploads",
            r#"{"name":"a.pdf","bytes":10}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(up.status, 200);
    let q = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/payzone/quote", r#"{"files":[]}"#, Some("t1")),
    )
    .await;
    assert_eq!(q.body["code"], "payzone_off");
    // The reserves tools are refused, saying why.
    let intake = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/intake",
            r#"{"key":"tenants/t1/uploads/x/a.csv"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(intake.status, 402);
    assert_eq!(intake.body["code"], "wrong_product");
    // Forecast can be added beside it.
    let buy = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req(
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence","plan":"std"}"#,
            Some("t1"),
        ),
    )
    .await;
    assert_eq!(buy.status, 200);
}

/// The module's state in a `/v1/me` answer.
fn state(me: &Resp, module: &str) -> String {
    let all = me.body["modules"].as_array().unwrap();
    let m = all.iter().find(|m| m["id"] == module).unwrap();
    m["state"].as_str().unwrap().into()
}

#[tokio::test]
async fn one_account_adds_modules_one_at_a_time_and_ends_them_one_at_a_time() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let go = async |r: Req| route(&c, &s, &o, &p, &s, &r).await;
    let on = |day: &str, method: &str, path: &str, body: &str| {
        let mut r = req(method, path, body, Some("t1"));
        r.today = day.into();
        r
    };
    let event = |id: &str, kind: &str, plan: &str| {
        hook(&format!(
            r#"{{"id":"{id}","type":"{kind}","created":{NOW},"data":{{"object":{{"billing_reason":"subscription_cycle","metadata":{{"tenant_id":"t1","product":"licence","plan":"{plan}","seats":"1"}}}}}}}}"#
        ))
    };
    // Corestake is not on sale until it has a price.
    let buy = r#"{"product":"licence","plan":"corestake_monthly"}"#;
    assert_eq!(
        go(on("2026-12-17", "POST", "/v1/billing/checkout", buy))
            .await
            .body["code"],
        "no_plan"
    );
    let prices = r#"{"plans":[{"id":"monthly","priceCents":7900},{"id":"payzone_monthly","priceCents":2900},{"id":"corestake_monthly","priceCents":5000}]}"#;
    let set = go(admin_req("POST", "/v1/admin/plans", prices)).await;
    assert_eq!(set.body["plans"][2]["product"], "corestake");

    // The trial opens everything. Buying Corestake during it leaves the rest of the trial alone.
    let me = go(on("2026-12-17", "GET", "/v1/me", "")).await;
    for m in ["reserves", "payzone", "corestake"] {
        assert_eq!(state(&me, m), "open", "{m}");
    }
    assert_eq!(
        go(on("2026-12-17", "POST", "/v1/billing/checkout", buy))
            .await
            .status,
        200
    );
    let sold = event("e1", "checkout.session.completed", "corestake_monthly");
    assert_eq!(go(sold).await.status, 200);
    let me = go(on("2026-12-20", "GET", "/v1/me", "")).await;
    assert_eq!(state(&me, "reserves"), "open");
    assert_eq!(
        me.body["modules"][2]["licence"]["plan"]["id"],
        "corestake_monthly"
    );
    assert_eq!(me.body["modules"][0]["licence"]["plan"]["id"], "trial");

    // The trial over: Corestake opens, the other two do not, and the account is not locked.
    let me = go(on("2027-01-05", "GET", "/v1/me", "")).await;
    assert_eq!(
        (state(&me, "reserves"), state(&me, "corestake")),
        ("locked".into(), "open".into())
    );
    assert_eq!(me.body["access"]["state"], "open");
    assert_eq!(me.body["entitled"], true);
    for (path, status) in [
        ("/v1/projects", 402),
        ("/v1/teams", 402),
        ("/v1/evaluations", 402),
        ("/v1/corestake", 200),
    ] {
        assert_eq!(
            go(on("2027-01-05", "GET", path, "")).await.status,
            status,
            "{path}"
        );
    }
    // Buying the same module twice is refused; another is an add-on.
    let again = go(on("2027-01-05", "POST", "/v1/billing/checkout", buy)).await;
    assert_eq!(again.body["code"], "already_licensed");
    let more = r#"{"product":"licence","plan":"monthly"}"#;
    assert_eq!(
        go(on("2027-01-05", "POST", "/v1/billing/checkout", more))
            .await
            .status,
        200
    );
    go(event("e2", "checkout.session.completed", "monthly")).await;
    let pz = r#"{"product":"licence","plan":"payzone_monthly"}"#;
    let has = go(on("2027-01-05", "POST", "/v1/billing/checkout", pz)).await;
    assert_eq!(has.status, 409);
    assert!(
        has.body["message"]
            .as_str()
            .unwrap()
            .contains("Forecast, which includes PayZone")
    );

    // A renewal and an end each touch their own module.
    go(event("e3", "invoice.paid", "monthly")).await;
    go(event("e4", "charge.refunded", "corestake_monthly")).await;
    let me = go(on("2027-02-10", "GET", "/v1/me", "")).await;
    assert_eq!(
        me.body["modules"][0]["licence"]["paid_through"],
        "2027-02-16"
    );
    assert_eq!(state(&me, "corestake"), "locked");
    assert_eq!(state(&me, "payzone"), "open");
    // Still a customer: not on the admin's list of ended accounts, and not to be deleted.
    let mut ended = admin_req("GET", "/v1/admin/ended", "");
    ended.today = "2027-02-10".into();
    assert_eq!(go(ended).await.body["ended"], json!([]));
    let mut del = admin_req("POST", "/v1/admin/ended/delete", r#"{"tenantId":"t1"}"#);
    del.today = "2027-02-10".into();
    assert_eq!(go(del).await.status, 409);
}

#[tokio::test]
async fn a_trial_kept_under_the_old_name_survives_buying_forecast() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    // As written before modules: the trial sits where Forecast's licence goes.
    let first = req("GET", "/v1/me", "", Some("t1"));
    route(&c, &s, &o, &p, &s, &first).await;
    {
        let mut m = s.licences.lock().unwrap();
        let t = m.remove(&("t1".to_string(), "LICENCE#trial")).unwrap();
        m.insert(("t1".into(), "LICENCE"), t);
    }
    let body = format!(
        r#"{{"id":"e1","type":"checkout.session.completed","created":{NOW},"data":{{"object":{{"metadata":{{"tenant_id":"t1","product":"licence","plan":"std"}}}}}}}}"#
    );
    assert_eq!(route(&c, &s, &o, &p, &s, &hook(&body)).await.status, 200);
    let me = route(&c, &s, &o, &p, &s, &first).await;
    assert_eq!(me.body["licence"]["plan"]["id"], "std");
    assert_eq!(state(&me, "corestake"), "open");
}

#[tokio::test]
async fn a_free_licence_gives_the_modules_the_admin_ticked() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let go = async |r: Req| route(&c, &s, &o, &p, &s, &r).await;
    s.emails
        .lock()
        .unwrap()
        .insert("u1".into(), "a@b.com".into());
    for bad in [
        r#"{"email":"a@b.com","modules":[]}"#,
        r#"{"email":"a@b.com","modules":["landman"]}"#,
        r#"{"email":"a@b.com","modules":["corestake"],"projectId":"demo1"}"#,
    ] {
        assert_eq!(
            go(admin_req("POST", "/v1/admin/free", bad)).await.status,
            400,
            "{bad}"
        );
    }
    let give = r#"{"email":"a@b.com","modules":["corestake","payzone"]}"#;
    let r = go(admin_req("POST", "/v1/admin/free", give)).await;
    assert_eq!(r.body["free"]["modules"], json!(["payzone", "corestake"]));
    let mut late = req("GET", "/v1/me", "", Some("t1"));
    late.today = "2027-06-01".into();
    let me = go(late).await;
    assert_eq!(
        [
            state(&me, "reserves"),
            state(&me, "payzone"),
            state(&me, "corestake")
        ],
        ["locked", "open", "open"]
    );
    // Taken back: both stop, with the days to renew.
    let mut back = admin_req("POST", "/v1/admin/free/remove", r#"{"email":"a@b.com"}"#);
    back.today = "2027-06-02".into();
    assert_eq!(go(back).await.status, 200);
    let mut then = req("GET", "/v1/me", "", Some("t1"));
    then.today = "2027-06-02".into();
    let me = go(then).await;
    assert_eq!(
        [state(&me, "payzone"), state(&me, "corestake")],
        ["grace", "grace"]
    );
}

#[tokio::test]
async fn a_reserves_plan_opens_both_products() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    s.put_licence(
        &account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-01", 1).unwrap(),
    )
    .await
    .unwrap();
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["products"]["payzone"], true);
    assert_eq!(me.body["products"]["reserves"], true);
}

#[test]
fn the_admin_can_take_payzone_off_sale_and_it_stays_off() {
    let plans = crate::admin::plans_from(&serde_json::json!({"plans":[
        {"id":"monthly","priceCents":7900},{"id":"payzone_monthly","priceCents":0}]}))
    .unwrap();
    assert_eq!(plans.len(), 2);
    assert_eq!(plans[1].price_cents, 0);
    let priced = crate::admin::plans_from(&serde_json::json!({"plans":[
        {"id":"payzone_monthly","priceCents":3900}]}))
    .unwrap();
    assert_eq!(priced[0].product, account::Product::Payzone);
    assert_eq!(priced[0].name, "AIsopach PayZone (monthly)");
}

#[tokio::test]
async fn each_person_keeps_their_own_evaluations_on_the_server() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let ev = r#"{"id":"ev-1","saved":"2026-12-21T20:00:00Z","source":"ai","inputs":{"title":"Lot 169085"}}"#;
    let put = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/evaluations/ev-1", ev, Some("t1")),
    )
    .await;
    assert_eq!(put.status, 200);
    assert_eq!(put.body["evaluation"]["title"], "Lot 169085");
    let list = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/evaluations", "", Some("t1")),
    )
    .await;
    assert_eq!(list.body["evaluations"][0]["id"], "ev-1");
    assert!(list.body["evaluations"][0].get("inputs").is_none());
    let one = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/evaluations/ev-1", "", Some("t1")),
    )
    .await;
    assert_eq!(one.body["evaluation"]["inputs"]["title"], "Lot 169085");
    // The id in the path must be the evaluation's own, and a safe one.
    let wrong = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/evaluations/ev-2", ev, Some("t1")),
    )
    .await;
    assert_eq!(wrong.status, 400);
    let big = format!(
        r#"{{"id":"ev-3","inputs":{{"title":"{}"}}}}"#,
        "x".repeat(crate::myevals::EVAL_MAX_BYTES)
    );
    let too = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("POST", "/v1/evaluations/ev-3", &big, Some("t1")),
    )
    .await;
    assert_eq!(too.status, 413);
    let del = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("DELETE", "/v1/evaluations/ev-1", "", Some("t1")),
    )
    .await;
    assert_eq!(del.status, 200);
    let gone = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &req("GET", "/v1/evaluations/ev-1", "", Some("t1")),
    )
    .await;
    assert_eq!(gone.status, 404);
}

#[tokio::test]
async fn a_free_licence_waits_for_an_email_and_comes_with_a_copy_of_a_project() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let go = async |r: Req| route(&c, &s, &o, &p, &s, &r).await;
    let by = |user: &str, method: &str, path: &str| {
        let mut r = req(method, path, "", Some(user));
        r.caller.as_mut().unwrap().user_id = user.into();
        r
    };
    // The admin's own project, linked to a team and with its log of changes.
    let up = go(admin_req(
        "POST",
        "/v1/projects/demo1/upload",
        r#"{"bytes":10,"baseVersion":0}"#,
    ))
    .await;
    let key = up.body["key"].as_str().unwrap().to_string();
    o.0.lock().unwrap().insert(
        key.clone(),
        br#"{"shared":{"teamId":"t"},"cases":[{"qi":0.1000}],"audit":[{"who":"admin"}]}"#.to_vec(),
    );
    let done = go(admin_req(
        "POST",
        "/v1/projects/demo1/commit",
        &json!({"name":"Map demo","key":key,"bytes":10,"baseVersion":0,"wells":7,"info":{"icon":"map"}})
            .to_string(),
    ))
    .await;
    assert_eq!(done.status, 200);

    for bad in [
        r#"{"email":"nobody"}"#,
        r#"{"email":"a@b.com","until":"2026-01-01"}"#,
        r#"{"email":"a@b.com","until":"soon"}"#,
        r#"{"email":"a@b.com","projectId":"not-mine"}"#,
    ] {
        assert_eq!(
            go(admin_req("POST", "/v1/admin/free", bad)).await.status,
            400,
            "{bad}"
        );
    }
    let give = r#"{"email":" Friend@Example.com ","projectId":"demo1"}"#;
    let r = go(admin_req("POST", "/v1/admin/free", give)).await;
    assert_eq!(
        (r.status, r.body["free"]["email"].as_str()),
        (200, Some("friend@example.com"))
    );
    assert_eq!(
        go(admin_req("POST", "/v1/admin/free", give)).await.status,
        409
    );

    // Someone else gets only the trial, even with the email in their token: only the verified profile counts.
    let mut other = by("other", "GET", "/v1/me");
    other.caller.as_mut().unwrap().email = Some("friend@example.com".into());
    assert_eq!(go(other).await.body["licence"]["plan"]["id"], "trial");

    // The person signs up: their first project list already has the copy, and they are licensed.
    s.emails
        .lock()
        .unwrap()
        .insert("friend".into(), "Friend@example.com".into());
    let mine = go(by("friend", "GET", "/v1/projects")).await;
    let list = mine.body["projects"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(
        (list[0]["name"].as_str(), list[0]["wells"].as_u64()),
        (Some("Map demo"), Some(7))
    );
    let theirs = list[0]["key"].as_str().unwrap();
    assert!(theirs.starts_with("projects/users/friend/demo1/v1-"));
    assert_eq!(
        String::from_utf8(o.0.lock().unwrap()[theirs].clone()).unwrap(),
        r#"{"cases":[{"qi":0.1000}]}"#,
        "no team link or change log, and the numbers untouched"
    );
    let me = go(by("friend", "GET", "/v1/me")).await;
    assert_eq!(me.body["entitled"], true);
    assert_eq!(me.body["licence"]["plan"]["id"], "free");
    assert_eq!(me.body["licence"]["paid_through"], Value::Null);
    assert_eq!(me.body["creditMicros"], 0);
    let seen = go(admin_req("GET", "/v1/admin/free", "")).await;
    assert_eq!(seen.body["free"][0]["takenAt"], NOW);
    assert_eq!(seen.body["free"][0]["projectGiven"], true);

    // Deleting the copy does not bring it back, and the admin's own project is untouched.
    let mut del = by("friend", "DELETE", "/v1/projects/demo1");
    del.body = br#"{"baseVersion":1}"#.to_vec();
    assert_eq!(go(del).await.status, 200);
    let left = go(by("friend", "GET", "/v1/projects")).await;
    assert_eq!(left.body["projects"][0]["deleted"], true);
    let admins = go(admin_req("GET", "/v1/projects", "")).await;
    assert_eq!(admins.body["projects"][0]["deleted"], false);

    // Taken back: the licence stops at once and the grant is gone.
    let back = r#"{"email":"friend@example.com"}"#;
    assert_eq!(
        go(admin_req("POST", "/v1/admin/free/remove", back))
            .await
            .status,
        200
    );
    assert_eq!(
        go(by("friend", "GET", "/v1/me")).await.body["entitled"],
        false
    );
    assert_eq!(
        go(admin_req("POST", "/v1/admin/free/remove", back))
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn a_free_licence_ends_on_its_last_day_and_never_replaces_a_bought_one() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    s.emails
        .lock()
        .unwrap()
        .insert("u1".into(), "a@b.com".into());
    let bought = account::licence_from_checkout("t1", c.plan.as_ref().unwrap(), "2026-12-10", 1);
    s.put_licence(&bought.unwrap()).await.unwrap();
    let give = r#"{"email":"a@b.com","until":"2027-01-31"}"#;
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &admin_req("POST", "/v1/admin/free", give),
    )
    .await;
    assert_eq!(r.status, 200);
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("t1"))).await;
    assert_eq!(me.body["licence"]["plan"]["id"], "std");
    // The bought month ran out: the free licence, still waiting, takes over.
    let mut later = req("GET", "/v1/me", "", Some("t1"));
    later.today = "2027-01-15".into();
    let me = route(&c, &s, &o, &p, &s, &later).await;
    assert_eq!(
        (
            me.body["licence"]["plan"]["id"].as_str(),
            me.body["entitled"].as_bool()
        ),
        (Some("free"), Some(true))
    );
    later.today = "2027-02-01".into();
    let me = route(&c, &s, &o, &p, &s, &later).await;
    assert_eq!(me.body["entitled"], false, "over, and not taken up again");
}

#[derive(Default)]
struct Outbox {
    sent: Mutex<Vec<[String; 3]>>,
    down: bool,
}
impl crate::access::Mail for Outbox {
    async fn send(&self, reply_to: &str, subject: &str, text: &str) -> Result<(), String> {
        if self.down {
            return Err("ses is down".into());
        }
        self.sent
            .lock()
            .unwrap()
            .push([reply_to.into(), subject.into(), text.into()]);
        Ok(())
    }
}
fn access_req(email: &str) -> Req {
    let body = json!({
        "name": "Jane\r\nBcc: x@y.z", "firm": "Whitfield Capital", "email": email,
        "interest": "Basin list", "contact_ok": "yes", "page": "https://aisopach.com/"
    });
    req("POST", crate::access::PATH, &body.to_string(), None)
}

#[tokio::test]
async fn an_access_request_is_kept_and_emailed_with_the_sender_as_reply_to() {
    let (s, m) = (Mem::default(), Outbox::default());
    let r = crate::access::route(&s, &m, &access_req("jane@whitfield.com")).await;
    assert_eq!(r.status, 201);
    let sent = m.sent.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][0], "jane@whitfield.com");
    assert_eq!(
        sent[0][1],
        "Access request: Jane  Bcc: x@y.z, Whitfield Capital"
    );
    assert!(sent[0][2].contains("Role: (not given)"));
    assert!(sent[0][2].contains("Basin list"));
    assert_eq!(s.docs.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn an_access_request_is_kept_when_its_email_fails_and_the_sender_is_told() {
    let (s, m) = (
        Mem::default(),
        Outbox {
            down: true,
            ..Default::default()
        },
    );
    let r = crate::access::route(&s, &m, &access_req("jane@whitfield.com")).await;
    assert_eq!(r.status, 502);
    assert_eq!(s.docs.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn bad_and_repeated_access_requests_send_nothing() {
    let (s, m) = (Mem::default(), Outbox::default());
    for bad in ["", "jane", "jane@host", "a@b.c,d@e.f", "a@b.c\nBcc: d@e.f"] {
        let r = crate::access::route(&s, &m, &access_req(bad)).await;
        assert_eq!(r.status, 400, "{bad}");
    }
    let r = crate::access::route(&s, &m, &req("POST", crate::access::PATH, "{}", None)).await;
    assert_eq!(r.status, 400);
    for _ in 0..crate::access::PER_EMAIL_DAY {
        let r = crate::access::route(&s, &m, &access_req("jane@whitfield.com")).await;
        assert_eq!(r.status, 201);
    }
    let r = crate::access::route(&s, &m, &access_req("JANE@whitfield.com")).await;
    assert_eq!(r.status, 429);
    for i in crate::access::PER_EMAIL_DAY..crate::access::PER_DAY {
        let r = crate::access::route(&s, &m, &access_req(&format!("p{i}@firm.com"))).await;
        assert_eq!(r.status, 201);
    }
    let r = crate::access::route(&s, &m, &access_req("late@firm.com")).await;
    assert_eq!(r.status, 429);
    assert_eq!(m.sent.lock().unwrap().len(), crate::access::PER_DAY);
}

#[tokio::test]
async fn a_new_person_gets_one_14_day_trial_then_everything_shuts_until_they_buy() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    let on = |day: &str, method: &str, path: &str, body: &str| {
        let mut r = req(method, path, body, Some("new"));
        r.today = day.into();
        r
    };
    let upload = r#"{"name":"a.xlsx","bytes":10}"#;
    // The first look starts it; it opens everything a licence does.
    let me = route(&c, &s, &o, &p, &s, &on("2026-12-17", "GET", "/v1/me", "")).await;
    assert_eq!(me.body["entitled"], true);
    assert_eq!(me.body["licence"]["plan"]["id"], "trial");
    assert_eq!(me.body["licence"]["paid_through"], "2026-12-31");
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on("2026-12-31", "POST", "/v1/uploads", upload),
    )
    .await;
    assert_eq!(r.status, 200);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on("2026-12-31", "GET", "/v1/projects", ""),
    )
    .await;
    assert_eq!(r.status, 200);

    // The day after, it is over, and coming back does not start another.
    let me = route(&c, &s, &o, &p, &s, &on("2027-01-01", "GET", "/v1/me", "")).await;
    assert_eq!(me.status, 200);
    assert_eq!(me.body["entitled"], false);
    assert_eq!(me.body["reason"]["code"], "trial_ended");
    assert_eq!(me.body["access"]["state"], "locked");
    for (m, path, body) in [
        ("GET", "/v1/projects", ""),
        ("GET", "/v1/projects/p1", ""),
        ("POST", "/v1/projects/p1/upload", "{}"),
        ("GET", "/v1/teams", ""),
        ("GET", "/v1/evaluations", ""),
    ] {
        let r = route(&c, &s, &o, &p, &s, &on("2027-01-01", m, path, body)).await;
        assert_eq!(
            (r.status, &r.body["code"]),
            (402, &json!("locked")),
            "{m} {path}"
        );
    }
    // They can still buy and still ask for help.
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on(
            "2027-01-01",
            "POST",
            "/v1/billing/checkout",
            r#"{"product":"licence"}"#,
        ),
    )
    .await;
    assert_eq!(r.status, 200);
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on("2027-01-01", "GET", "/v1/requests/mine", ""),
    )
    .await;
    assert_eq!(r.status, 200);

    // Buying opens it all again.
    let lic = account::licence_from_checkout("new", c.plan.as_ref().unwrap(), "2027-01-01", 1);
    s.put_licence(&lic.unwrap()).await.unwrap();
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on("2027-01-01", "GET", "/v1/projects", ""),
    )
    .await;
    assert_eq!(r.status, 200);
}

#[tokio::test]
async fn a_trial_never_replaces_a_licence_and_a_free_licence_replaces_a_trial() {
    let (c, s, o, p) = (
        cfg(Term::Annual, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    // A bought licence that ran out gets no trial. For 30 days its projects still open, but no file comes in.
    let old = account::licence_from_checkout("old", c.plan.as_ref().unwrap(), "2025-12-15", 1);
    s.put_licence(&old.unwrap()).await.unwrap();
    let on = |day: &str, method: &str, path: &str, body: &str| {
        let mut r = req(method, path, body, Some("old"));
        r.today = day.into();
        r
    };
    let me = route(&c, &s, &o, &p, &s, &on("2026-12-20", "GET", "/v1/me", "")).await;
    assert_eq!(me.body["reason"]["code"], "licence_expired");
    assert_eq!(
        me.body["access"],
        json!({ "state": "grace", "until": "2027-01-13" })
    );
    let up = r#"{"name":"a.xlsx","bytes":10}"#;
    let r = route(
        &c,
        &s,
        &o,
        &p,
        &s,
        &on("2026-12-20", "POST", "/v1/uploads", up),
    )
    .await;
    assert_eq!(r.status, 402);
    for (day, status) in [("2027-01-13", 200), ("2027-01-14", 402)] {
        let r = route(&c, &s, &o, &p, &s, &on(day, "GET", "/v1/projects", "")).await;
        assert_eq!(r.status, status, "{day}");
    }
    // The admin gets none.
    let mut a = req("GET", "/v1/me", "", Some("admin-sub"));
    a.caller.as_mut().unwrap().user_id = "admin-sub".into();
    let me = route(&c, &s, &o, &p, &s, &a).await;
    assert_eq!(me.body["licence"], Value::Null);

    // On a trial when the admin gives them a free licence: the next visit takes it up.
    s.emails
        .lock()
        .unwrap()
        .insert("u1".into(), "pat@example.com".into());
    route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("new"))).await;
    let mut g = req(
        "POST",
        "/v1/admin/free",
        r#"{"email":"pat@example.com"}"#,
        Some("admin-sub"),
    );
    g.caller.as_mut().unwrap().user_id = "admin-sub".into();
    assert_eq!(route(&c, &s, &o, &p, &s, &g).await.status, 200);
    let me = route(&c, &s, &o, &p, &s, &req("GET", "/v1/me", "", Some("new"))).await;
    assert_eq!(me.body["licence"]["plan"]["id"], "free");
}

#[tokio::test]
async fn the_admin_erases_an_account_only_after_its_days_to_renew() {
    let (c, s, o, p) = (
        cfg(Term::Monthly, Seats::PerUser),
        Mem::default(),
        Bucket::default(),
        Pay::default(),
    );
    // u1's licence ran through 2026-11-14; 30 days to renew end 2026-12-14. u2 is still in theirs.
    for (t, from) in [("u1", "2026-10-15"), ("u2", "2026-11-10")] {
        let l = account::licence_from_checkout(t, c.plan.as_ref().unwrap(), from, 1).unwrap();
        s.put_licence(&l).await.unwrap();
    }
    s.emails
        .lock()
        .unwrap()
        .insert("u1".into(), "pat@example.com".into());
    for u in ["u1", "u2"] {
        let saved = json!({ "id": "p1", "name": "Mine", "version": 2, "key": format!("projects/users/{u}/p1/v2.json"),
            "bytes": 5, "wells": 1, "savedAt": 1, "history": [format!("projects/users/{u}/p1/v1.json")] });
        let pk = format!("USERPROJ#{u}");
        s.put_doc(&pk, "PROJ#p1", &saved.to_string(), 2, crate::Expect::Any)
            .await
            .unwrap();
    }
    let me = &admin_req("GET", "/v1/admin/ended", "");
    let r = route(&c, &s, &o, &p, &s, me).await;
    assert_eq!(r.body["ended"][0]["email"], "pat@example.com");
    assert_eq!(r.body["ended"][0]["locked"], true);
    assert_eq!(r.body["ended"][1]["locked"], false);

    let del = |t: &str| {
        let b = json!({ "tenantId": t }).to_string();
        admin_req("POST", "/v1/admin/ended/delete", &b)
    };
    // Still in the days to renew, a company, or someone who is not the admin: nothing goes.
    assert_eq!(route(&c, &s, &o, &p, &s, &del("u2")).await.status, 409);
    assert_eq!(route(&c, &s, &o, &p, &s, &del("nobody")).await.status, 409);
    assert_eq!(route(&c, &s, &o, &p, &s, &del("CO#acme")).await.status, 400);
    let mut other = del("u1");
    other.caller.as_mut().unwrap().user_id = "u9".into();
    assert_eq!(route(&c, &s, &o, &p, &s, &other).await.status, 403);
    assert!(o.0.lock().unwrap().is_empty());

    let r = route(&c, &s, &o, &p, &s, &del("u1")).await;
    assert_eq!((r.status, &r.body["projects"]), (200, &json!(1)));
    let gone: Vec<String> = {
        let mut g: Vec<_> = o.0.lock().unwrap().keys().cloned().collect();
        g.sort();
        g
    };
    assert_eq!(
        gone,
        [
            "deleted:projects/users/u1/p1/v1.json",
            "deleted:projects/users/u1/p1/v2.json"
        ]
    );
    assert!(crate::myprojects::list(&s, "u1").await.unwrap().is_empty());
    assert_eq!(crate::myprojects::list(&s, "u2").await.unwrap().len(), 1);
    let r = route(&c, &s, &o, &p, &s, me).await;
    assert_eq!(r.body["ended"][0]["erasedAt"], NOW);
    // The ended licence stays, so signing in again starts no trial.
    let mut again = req("GET", "/v1/me", "", Some("u1"));
    again.now_s += 1;
    let r = route(&c, &s, &o, &p, &s, &again).await;
    assert_eq!(r.body["access"]["state"], "locked");
}

// ---------- Corestake ----------

#[derive(Default)]
struct Post(Mutex<Vec<[String; 5]>>);
impl crate::corestake::HolderMail for Post {
    async fn send_to(&self, n: &str, to: &str, re: &str, s: &str, t: &str) -> Result<(), String> {
        if to.starts_with("bounce") {
            return Err("refused".into());
        }
        self.0
            .lock()
            .unwrap()
            .push([n.into(), to.into(), re.into(), s.into(), t.into()]);
        Ok(())
    }
}
fn lr_book(hashes: &[&str]) -> Value {
    let entries: Vec<Value> = hashes
        .iter()
        .enumerate()
        .map(|(i, h)| json!({ "hash": h, "prev": if i == 0 { "0" } else { hashes[i - 1] } }))
        .collect();
    json!({ "id": "lr-1", "company": { "name": "Red Mesa" }, "entries": entries })
}
struct Lr {
    c: Config,
    s: Mem,
    o: Bucket,
    p: Pay,
    m: Post,
}
impl Lr {
    fn new() -> Self {
        Lr {
            c: cfg(Term::Annual, Seats::PerUser),
            s: Mem::default(),
            o: Bucket::default(),
            p: Pay::default(),
            m: Post::default(),
        }
    }
    fn at(&self, method: &str, path: &str, body: Value) -> Req {
        let mut r = req(method, path, &body.to_string(), Some("admin-sub"));
        r.caller.as_mut().unwrap().user_id = "admin-sub".into();
        r
    }
    async fn go(&self, method: &str, path: &str, body: Value) -> Resp {
        let r = self.at(method, path, body);
        route(&self.c, &self.s, &self.o, &self.p, &self.s, &r).await
    }
    async fn save(&self, base: u64, hashes: &[&str]) -> Resp {
        self.go(
            "POST",
            "/v1/corestake/lr-1",
            json!({ "baseVersion": base, "book": lr_book(hashes) }),
        )
        .await
    }
    async fn send(&self, message: &str, to: &str) -> Resp {
        let r = self.at(
            "POST",
            "/v1/corestake/lr-1/send",
            json!({ "message": message, "replyTo": "ir@redmesa.example", "emails": [{
                "holder": "h-1", "to": to, "subject": "Notice\r\nBcc: x@y.z", "text": "Dear Jane",
                "packet": { "name": "Jane", "messages": [{ "id": message }],
                    "ballots": [{ "id": "v-1", "closes": "2026-12-20", "proposals": [{ "id": "a" }, { "id": "b" }] },
                                { "id": "v-old", "closes": "2026-12-01", "proposals": [{ "id": "a" }] }] } }] }),
        );
        crate::corestake::send(&self.c, &self.s, &self.m, &r, "lr-1").await
    }
    /// The token in the last email sent.
    fn token(&self) -> String {
        let m = self.m.0.lock().unwrap();
        let text = &m.last().unwrap()[4];
        let at = text.find("https://app.example/holder#").unwrap() + 27;
        text[at..at + 64].to_string()
    }
    async fn holder(&self, token: &str, mut body: Value) -> Resp {
        body["token"] = json!(token);
        crate::corestake::holder(
            &self.c,
            &self.s,
            &self.o,
            &self.m,
            &req(
                "POST",
                crate::corestake::HOLDER_PATH,
                &body.to_string(),
                None,
            ),
        )
        .await
    }
}

#[tokio::test]
async fn a_company_record_can_be_added_to_but_its_history_never_rewritten() {
    let l = Lr::new();
    assert_eq!(l.save(0, &["a", "b"]).await.status, 200);
    let r = l.save(0, &["a", "b", "c"]).await;
    assert_eq!((r.status, r.body["code"].as_str()), (409, Some("changed")));
    for rewritten in [&["a"][..], &["a", "x"], &["x", "y", "z"]] {
        let r = l.save(1, rewritten).await;
        assert_eq!(r.body["code"], "ledger_changed", "{rewritten:?}");
    }
    let r = l.save(1, &["a", "b", "c"]).await;
    assert_eq!((r.status, &r.body["version"]), (200, &json!(2)));
    let r = l.go("GET", "/v1/corestake/lr-1", Value::Null).await;
    assert_eq!(r.body["book"]["entries"].as_array().unwrap().len(), 3);
    // Links that do not follow on are refused even in a first save.
    let mut b = lr_book(&["a", "b"]);
    b["id"] = json!("lr-2");
    b["entries"][1]["prev"] = json!("q");
    let r = l
        .go(
            "POST",
            "/v1/corestake/lr-2",
            json!({ "baseVersion": 0, "book": b }),
        )
        .await;
    assert_eq!(r.body["code"], "ledger_changed");
    // Another person's record is not there for this one.
    let r = route(
        &l.c,
        &l.s,
        &l.o,
        &l.p,
        &l.s,
        &req("GET", "/v1/corestake/lr-1", "", Some("t9")),
    )
    .await;
    assert_eq!(r.status, 404);
}

#[tokio::test]
async fn old_saves_are_deleted_and_a_deleted_company_stays_deleted() {
    let l = Lr::new();
    for v in 0..(crate::corestake::KEEP as u64 + 3) {
        assert_eq!(l.save(v, &["a"]).await.status, 200);
    }
    let gone = |l: &Lr| {
        l.o.0
            .lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with("deleted:"))
            .count()
    };
    assert_eq!(gone(&l), 3);
    assert_eq!(
        l.go("DELETE", "/v1/corestake/lr-1", Value::Null)
            .await
            .status,
        200
    );
    assert_eq!(
        l.go("GET", "/v1/corestake/lr-1", Value::Null).await.status,
        404
    );
    assert_eq!(l.save(24, &["a"]).await.status, 410);
    assert_eq!(
        crate::corestake::erase_all(&l.s, &l.o, "admin-sub").await,
        Ok(1)
    );
    assert!(l.s.docs.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_holder_gets_one_email_and_what_they_do_reaches_the_company() {
    let l = Lr::new();
    assert_eq!(l.send("m-1", "jane@x.example").await.status, 404);
    l.save(0, &["a"]).await;
    let r = l.send("m-1", "jane@x.example").await;
    assert_eq!(r.body["emails"][0]["sent"], true);
    // Asked again, as after a lost answer: said to be sent, and not sent twice.
    assert_eq!(
        l.send("m-1", "jane@x.example").await.body["emails"][0]["sent"],
        true
    );
    {
        let m = l.m.0.lock().unwrap();
        assert_eq!(m.len(), 1);
        assert_eq!(m[0][0], "Red Mesa");
        assert_eq!(m[0][3], "Notice  Bcc: x@y.z");
    }
    let t = l.token();
    // Nothing kept on the server holds the link itself.
    assert!(
        l.s.docs
            .lock()
            .unwrap()
            .iter()
            .all(|((p, k), (j, _))| !p.contains(&t) && !k.contains(&t) && !j.contains(&t))
    );
    let r = l.holder(&t, json!({ "do": "view" })).await;
    assert_eq!((r.status, &r.body["page"]["name"]), (200, &json!("Jane")));
    l.holder(&t, json!({ "do": "view" })).await;
    assert_eq!(
        l.holder(&t, json!({ "do": "ack", "message": "m-1" }))
            .await
            .status,
        200
    );
    assert_eq!(
        l.holder(&t, json!({ "do": "ack", "message": "m-9" }))
            .await
            .status,
        400
    );
    for bad in [
        json!({ "do": "vote", "meeting": "v-1", "choices": { "a": "for" } }),
        json!({ "do": "vote", "meeting": "v-1", "choices": { "a": "for", "b": "maybe" } }),
        json!({ "do": "vote", "meeting": "v-1", "choices": { "a": "for", "z": "for" } }),
        json!({ "do": "vote", "meeting": "v-old", "choices": { "a": "for" } }),
        json!({ "do": "vote", "meeting": "v-x", "choices": {} }),
        json!({ "do": "write", "kind": "other", "text": "  " }),
        json!({ "do": "drop" }),
    ] {
        assert_eq!(l.holder(&t, bad.clone()).await.status, 400, "{bad}");
    }
    let vote = json!({ "do": "vote", "meeting": "v-1", "choices": { "a": "for", "b": "against" } });
    let r = l.holder(&t, vote).await;
    assert_eq!(r.body["votes"]["v-1"]["b"], "against");
    l.holder(
        &t,
        json!({ "do": "write", "kind": "payment", "text": "Where is my check?" }),
    )
    .await;
    let r = l.go("GET", "/v1/corestake/lr-1/inbox", Value::Null).await;
    let ev = r.body["events"].as_array().unwrap();
    // One open a day, one receipt, one vote, one question.
    let mut did: Vec<&str> = ev.iter().map(|e| e["do"].as_str().unwrap()).collect();
    did.sort();
    assert_eq!(did, ["ack", "open", "vote", "write"]);
    assert!(ev.iter().all(|e| e["holder"] == "h-1"));
    let ids: Vec<&Value> = ev.iter().map(|e| &e["id"]).collect();
    l.go("POST", "/v1/corestake/lr-1/inbox", json!({ "done": ids }))
        .await;
    let r = l.go("GET", "/v1/corestake/lr-1/inbox", Value::Null).await;
    assert_eq!(r.body["events"], json!([]));
}

#[tokio::test]
async fn holder_links_expire_end_when_revoked_and_are_capped() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    l.send("m-1", "jane@x.example").await;
    let t = l.token();
    let mut late = req(
        "POST",
        "/v1/holder",
        &json!({ "token": t, "do": "view" }).to_string(),
        None,
    );
    late.now_s += (crate::corestake::PAGE_DAYS + 1) * 86_400;
    assert_eq!(
        crate::corestake::holder(&l.c, &l.s, &l.o, &l.m, &late)
            .await
            .status,
        404
    );
    for wrong in ["", "abc", &"0".repeat(64), &"é".repeat(32)] {
        assert_eq!(l.holder(wrong, json!({ "do": "view" })).await.status, 404);
    }
    let mut last = 200;
    for _ in 0..=crate::corestake::ACTS_PER_DAY {
        last = l
            .holder(&t, json!({ "do": "consent", "yes": true }))
            .await
            .status;
    }
    assert_eq!(last, 429);
    l.go(
        "POST",
        "/v1/corestake/lr-1/revoke",
        json!({ "holder": "h-1" }),
    )
    .await;
    assert_eq!(l.holder(&t, json!({ "do": "view" })).await.status, 404);
    // An address that fails is reported, and can be tried again.
    let r = l.send("m-2", "bounce@x.example").await;
    assert_eq!(r.body["emails"][0]["sent"], false);
    assert_eq!(
        l.send("m-2", "jane@x.example").await.body["emails"][0]["sent"],
        true
    );
    assert_eq!(l.send("m-3", "not an email").await.status, 400);
    // Deleting the company shuts its holders' pages.
    let t = l.token();
    l.go("DELETE", "/v1/corestake/lr-1", Value::Null).await;
    assert_eq!(l.holder(&t, json!({ "do": "view" })).await.status, 404);
}

#[tokio::test]
async fn sending_needs_a_licence_and_a_trial_sends_few() {
    let l = Lr::new();
    let send = |tenant: Option<&str>, n: usize| {
        req("POST", "/v1/corestake/lr-1/send", &json!({ "message": format!("m-{n}"), "replyTo": "a@b.example",
            "emails": (0..20).map(|i| json!({ "holder": format!("h-{i}"), "to": "j@x.example", "subject": "S", "text": "T", "packet": {} })).collect::<Vec<_>>() }).to_string(), tenant)
    };
    let go = async |r: &Req| crate::corestake::send(&l.c, &l.s, &l.m, r, "lr-1").await;
    assert_eq!(go(&send(None, 0)).await.status, 401);
    assert_eq!(go(&send(Some("u1"), 0)).await.status, 402);
    // The first visit starts the trial.
    route(
        &l.c,
        &l.s,
        &l.o,
        &l.p,
        &l.s,
        &req("GET", "/v1/me", "", Some("u1")),
    )
    .await;
    let body = json!({ "baseVersion": 0, "book": lr_book(&["a"]) }).to_string();
    let r = route(
        &l.c,
        &l.s,
        &l.o,
        &l.p,
        &l.s,
        &req("POST", "/v1/corestake/lr-1", &body, Some("u1")),
    )
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(go(&send(Some("u1"), 1)).await.status, 200);
    let r = go(&send(Some("u1"), 2)).await;
    assert_eq!((r.status, r.body["code"].as_str()), (429, Some("too_many")));
    assert_eq!(l.m.0.lock().unwrap().len(), 20);
}

impl Lr {
    /// Anyone's request, stood in for the owner first, as the Lambda does.
    async fn by(&self, who: &str, method: &str, path: &str, body: Value) -> Resp {
        let mut r = req(method, path, &body.to_string(), Some(who));
        r.caller.as_mut().unwrap().user_id = who.into();
        match crate::desk::stand_in(&self.s, r).await {
            Ok(r) => route(&self.c, &self.s, &self.o, &self.p, &self.s, &r).await,
            Err(r) => r,
        }
    }
    /// The six digits in the last email sent.
    fn code(&self) -> String {
        let m = self.m.0.lock().unwrap();
        m.last().unwrap()[4]
            .split("code is ")
            .nth(1)
            .unwrap()
            .chars()
            .take(6)
            .collect()
    }
    async fn open_door(&self, body: Value) -> Resp {
        self.holder("", body).await
    }
    async fn sign_in(&self, email: &str) -> String {
        let r = self
            .open_door(json!({ "do": "code", "email": email }))
            .await;
        assert_eq!(r.status, 200);
        let r = self
            .open_door(json!({ "do": "signin", "email": email, "code": self.code() }))
            .await;
        r.body["token"].as_str().unwrap().to_string()
    }
    async fn give_login(&self, holder: &str, email: &str, packet: Value) -> Resp {
        self.go(
            "POST",
            "/v1/corestake/lr-1/pages",
            json!({ "pages": [{ "holder": holder, "login": email, "packet": packet }] }),
        )
        .await
    }
}

#[tokio::test]
async fn a_shareholder_signs_in_with_a_code_and_sends_a_request_with_papers() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    // An address nobody gave a login gets the same answer, and no email.
    let r = l
        .open_door(json!({ "do": "code", "email": "jane@x.example" }))
        .await;
    assert_eq!((r.status, l.m.0.lock().unwrap().len()), (200, 0));
    let file = l
        .go(
            "POST",
            "/v1/corestake/lr-1/files",
            json!({ "id": "f-1", "name": "Bylaws.pdf", "kind": "application/pdf", "bytes": 10 }),
        )
        .await;
    assert!(
        file.body["url"]
            .as_str()
            .unwrap()
            .contains("projects/users/admin-sub/corestake-lr-1/files/f-1")
    );
    let packet = json!({ "name": "Jane", "documents": [{ "id": "f-1" }] });
    assert_eq!(
        l.give_login("h-1", "Jane@X.example", packet).await.status,
        200
    );
    let t = l.sign_in("jane@x.example").await;
    let r = l.holder(&t, json!({ "do": "view" })).await;
    let key = r.body["pages"][0]["key"].clone();
    assert_eq!(r.body["pages"][0]["page"]["name"], "Jane");
    assert!(!r.body.to_string().contains("admin-sub"));
    let doc = |id: &str| json!({ "do": "doc", "page": key, "document": id });
    assert!(
        l.holder(&t, doc("f-1")).await.body["url"]
            .as_str()
            .is_some()
    );
    assert_eq!(l.holder(&t, doc("f-2")).await.status, 400);
    // Papers go up first; a request can name only what this holder sent.
    let up = l
        .holder(
            &t,
            json!({ "do": "upload", "page": key, "name": "deed.pdf", "bytes": 20 }),
        )
        .await;
    let ask = |f: &Value| json!({ "do": "submit", "page": key, "service": "gift", "fields": { "to": "Ann" }, "files": [{ "id": f, "paper": "deed" }] });
    assert_eq!(l.holder(&t, ask(&json!("f-1"))).await.status, 400);
    let r = l.holder(&t, ask(&up.body["id"])).await;
    let id = r.body["asked"][0]["id"].clone();
    assert!(id.as_str().unwrap().starts_with("r-"));
    let more = json!({ "do": "reply", "page": key, "request": id, "text": "And this" });
    assert_eq!(l.holder(&t, more).await.status, 200);
    assert_eq!(
        l.holder(
            &t,
            json!({ "do": "reply", "page": key, "request": "r-x", "text": "x" })
        )
        .await
        .status,
        400
    );
    let q = l.go("GET", "/v1/corestake/queue", Value::Null).await;
    assert_eq!(q.body["books"][0]["waiting"][0]["service"], "gift");
    // A changed address moves the login; an ended one shuts the door.
    l.give_login("h-1", "new@x.example", json!({})).await;
    let r = l.holder(&t, json!({ "do": "view" })).await;
    assert_eq!(r.body["pages"], json!([]));
    assert_eq!(l.holder(&t, doc("f-1")).await.status, 404);
    let t = l.sign_in("new@x.example").await;
    l.holder(&t, json!({ "do": "signout" })).await;
    assert_eq!(l.holder(&t, json!({ "do": "view" })).await.status, 404);
    // Erasing the account leaves nothing behind but sign-in codes and visits.
    crate::corestake::erase_all(&l.s, &l.o, "admin-sub")
        .await
        .unwrap();
    assert!(
        l.s.docs
            .lock()
            .unwrap()
            .keys()
            .all(|(_, k)| k == "CODE" || k == "S")
    );
}

#[tokio::test]
async fn a_sign_in_code_works_once_and_guessing_runs_out() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    l.give_login("h-1", "jane@x.example", json!({})).await;
    l.open_door(json!({ "do": "code", "email": "jane@x.example" }))
        .await;
    let code = l.code();
    let try_it =
        |c: &str| l.open_door(json!({ "do": "signin", "email": "jane@x.example", "code": c }));
    let wrong = if code == "000000" { "111111" } else { "000000" };
    for _ in 0..crate::keystone::CODE_TRIES {
        assert_eq!(try_it(wrong).await.status, 400);
    }
    assert_eq!(try_it(&code).await.status, 400, "too many wrong tries");
    l.open_door(json!({ "do": "code", "email": "jane@x.example" }))
        .await;
    let code = l.code();
    assert_eq!(try_it(&code).await.status, 200);
    assert_eq!(try_it(&code).await.status, 400, "used");
    for _ in 0..20 {
        l.open_door(json!({ "do": "code", "email": "jane@x.example" }))
            .await;
    }
    assert_eq!(
        l.m.0.lock().unwrap().len(),
        crate::keystone::CODES_PER_DAY as usize
    );
}

#[tokio::test]
async fn a_data_room_shows_each_guest_only_what_they_may_see() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    for f in ["f-1", "f-2"] {
        l.go(
            "POST",
            "/v1/corestake/lr-1/files",
            json!({ "id": f, "name": "x.pdf", "kind": "application/pdf", "bytes": 10 }),
        )
        .await;
    }
    let room = |open: bool, guests: Value| {
        json!({ "rooms": [{ "id": "k-1", "name": "Sale", "company": "Red Mesa", "open": open, "terms": "Keep it secret", "welcome": "Hello",
            "documents": [{ "id": "f-1", "folder": "Wells" }, { "id": "f-2", "folder": "Tax" }],
            "questions": [{ "guest": "g-2", "text": "Private?", "everyone": false }, { "guest": "g-2", "text": "Shared?", "everyone": true }], "guests": guests }] })
    };
    let guests = json!([{ "id": "g-1", "email": "buyer@x.example", "folders": ["Wells"] }, { "id": "g-2", "email": "bank@x.example", "download": true }]);
    let set = async |b: Value| l.go("POST", "/v1/corestake/lr-1/rooms", b).await.status;
    assert_eq!(set(room(true, guests.clone())).await, 200);
    let t = l.sign_in("buyer@x.example").await;
    let r = l.holder(&t, json!({ "do": "view" })).await;
    let seen = &r.body["rooms"][0];
    assert_eq!(
        (&seen["agreed"], seen.get("documents")),
        (&json!(false), None)
    );
    let key = seen["key"].clone();
    let act = |what: &str, more: Value| {
        let mut b = json!({ "do": what, "room": key });
        b.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        b
    };
    let doc = |f: &str| act("doc", json!({ "document": f }));
    assert_eq!(l.holder(&t, doc("f-1")).await.status, 400, "terms first");
    let r = l.holder(&t, act("agree", json!({}))).await;
    assert_eq!(r.body["documents"].as_array().unwrap().len(), 1);
    assert_eq!(r.body["questions"].as_array().unwrap().len(), 1);
    assert!(!r.body.to_string().contains("g-2") && !r.body.to_string().contains("bank@x.example"));
    assert_eq!(l.holder(&t, doc("f-1")).await.status, 200);
    assert_eq!(l.holder(&t, doc("f-2")).await.status, 400);
    let save = act("doc", json!({ "document": "f-1", "save": true }));
    assert_eq!(l.holder(&t, save).await.status, 400, "read only");
    let r = l.go("GET", "/v1/corestake/lr-1/inbox", Value::Null).await;
    assert!(
        r.body["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["guest"] == "g-1")
    );
    // Only people with a place can be invited by email.
    let ask = |to: &str| {
        l.at("POST", "/v1/corestake/lr-1/invite", json!({ "replyTo": "ir@x.example", "emails": [{ "to": to, "subject": "Room", "text": "Hi" }] }))
    };
    let go = async |to: &str| {
        crate::keystone::invite(&l.c, &l.s, &l.m, &ask(to), "lr-1")
            .await
            .status
    };
    assert_eq!(
        (go("buyer@x.example").await, go("else@x.example").await),
        (200, 400)
    );
    // Shut, or without them, it opens to them no more.
    set(room(false, guests)).await;
    assert_eq!(l.holder(&t, doc("f-1")).await.status, 404);
    set(room(true, json!([]))).await;
    let r = l.holder(&t, json!({ "do": "view" })).await;
    assert_eq!(r.body["rooms"], json!([]));
}

#[tokio::test]
async fn an_agent_works_on_the_owners_records_and_no_further() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    assert_eq!(
        l.by("agent", "GET", "/v1/corestake/admin-sub.lr-1", Value::Null)
            .await
            .status,
        404
    );
    let desk = "/v1/corestake/desk";
    let r = l
        .go(
            "POST",
            desk,
            json!({ "do": "invite", "role": "agent", "desk": "Mesa Transfer" }),
        )
        .await;
    let join = json!({ "do": "join", "code": r.body["code"] });
    assert_eq!(l.by("agent", "POST", desk, join.clone()).await.status, 200);
    assert_eq!(
        l.by("other", "POST", desk, join).await.status,
        404,
        "good once"
    );
    // The agent has no licence: the owner's covers the work.
    let r = l
        .by("agent", "GET", "/v1/corestake/queue", Value::Null)
        .await;
    assert_eq!(
        (&r.body["books"][0]["desk"], &r.body["books"][0]["owner"]),
        (&json!("Mesa Transfer"), &json!("admin-sub"))
    );
    let save =
        json!({ "baseVersion": 1, "book": lr_book(&["a", "b"]), "queue": [{ "id": "r-1" }] });
    let path = "/v1/corestake/admin-sub.lr-1";
    assert_eq!(l.by("agent", "POST", path, save.clone()).await.status, 200);
    let q = l.go("GET", "/v1/corestake/queue", Value::Null).await;
    assert_eq!(q.body["books"][0]["rows"][0]["id"], "r-1");
    assert_eq!(l.by("agent", "DELETE", path, Value::Null).await.status, 403);
    for closed in ["admin-sub.queue", "admin-sub.desk", "x.lr-1"] {
        let p = format!("/v1/corestake/{closed}");
        assert_eq!(
            l.by("agent", "GET", &p, Value::Null).await.status,
            404,
            "{closed}"
        );
    }
    let set = |v: Value| l.go("POST", desk, v);
    let r = set(json!({ "do": "role", "agent": "agent", "role": "viewer" })).await;
    assert_eq!(r.status, 200, "{}", r.body);
    assert_eq!(l.by("agent", "POST", path, save).await.status, 403);
    assert_eq!(l.by("agent", "GET", path, Value::Null).await.status, 200);
    set(json!({ "do": "remove", "agent": "agent" })).await;
    assert_eq!(l.by("agent", "GET", path, Value::Null).await.status, 404);
}

#[tokio::test]
async fn a_resolution_is_signed_from_each_persons_own_link_and_only_for_the_words_sent() {
    let l = Lr::new();
    l.save(0, &["a"]).await;
    let text = "RESOLVED, that Jane Doe is elected Chief Financial Officer.";
    let seal = crate::corestake::hash(text);
    let ask = |text: &str, seal: &str, email: &str| {
        json!({ "do": "send", "paper": "n-1", "title": "Appoint an officer", "text": text, "seal": seal, "replyTo": "ir@redmesa.example",
            "signers": [{ "id": "g-1", "name": "Luis Ortega", "email": email, "role": "Director" }] })
    };
    let go = async |b: Value| {
        let r = l.at("POST", "/v1/corestake/lr-1/sign", b);
        crate::signing::send(&l.c, &l.s, &l.m, &r, "lr-1").await
    };
    let token = |at: usize| {
        let m = l.m.0.lock().unwrap();
        let t = &m[at][4];
        let i = t.find("https://app.example/sign#").unwrap() + 25;
        t[i..i + 64].to_string()
    };
    // The seal has to be the seal of the words.
    assert_eq!(go(ask(text, "00", "luis@x.example")).await.status, 400);
    assert_eq!(go(ask(text, &seal, "luis")).await.status, 400);
    let r = go(ask(text, &seal, "wrong@x.example")).await;
    assert_eq!(r.body["signers"][0]["sent"], true);
    // The company is never given the link.
    assert!(!r.body.to_string().contains(&token(0)));
    // Sent again to the right address: the first link stops working.
    assert_eq!(go(ask(text, &seal, "luis@x.example")).await.status, 200);
    let view = json!({ "do": "paper" });
    assert_eq!(l.holder(&token(0), view.clone()).await.status, 404);
    let t = token(1);
    let r = l.holder(&t, view.clone()).await;
    assert_eq!((r.status, &r.body["text"]), (200, &json!(text)));
    // Other words cannot go out under the same document.
    let other = "RESOLVED, that Jane Doe is paid $1.";
    let r = go(ask(other, &crate::corestake::hash(other), "luis@x.example")).await;
    assert_eq!(r.status, 409);
    let sign = |seal: &str, agree: bool, mark: Value| json!({ "do": "sign", "name": "Luis Ortega", "seal": seal, "agree": agree, "mark": mark });
    assert_eq!(
        l.holder(&t, sign(&seal, false, json!([]))).await.status,
        400
    );
    assert_eq!(l.holder(&t, sign("x", true, json!([]))).await.status, 409);
    for m in [json!([[1, 2, 3]]), json!([[1, 5000]]), json!("x")] {
        assert_eq!(l.holder(&t, sign(&seal, true, m)).await.status, 400);
    }
    let r = l
        .holder(&t, sign(&seal, true, json!([[0, 0, 10, 20]])))
        .await;
    assert_eq!(
        (r.status, &r.body["signedAs"]),
        (200, &json!("Luis Ortega"))
    );
    // A second press, or a change of mind, changes nothing.
    l.holder(&t, sign(&seal, true, json!([]))).await;
    l.holder(&t, json!({ "do": "decline", "why": "No" })).await;
    let r = l.go("GET", "/v1/corestake/lr-1/inbox", Value::Null).await;
    let ev = r.body["events"].as_array().unwrap();
    assert_eq!(
        ev.iter()
            .filter(|e| e["do"] == "sign" && e["hash"] == json!(seal) && e["signer"] == "g-1")
            .count(),
        1
    );
    assert!(ev.iter().all(|e| e["do"] != "decline"));
    // A signing link is not a holder's page, and stops when the document is called back.
    assert_eq!(l.holder(&t, json!({ "do": "view" })).await.status, 404);
    let r = go(json!({ "do": "cancel", "paper": "n-1" })).await;
    assert_eq!(r.status, 200);
    assert_eq!(l.holder(&t, view.clone()).await.status, 404);
    // Deleting the company ends the links to everything it had out.
    go(ask(text, &seal, "luis@x.example")).await;
    let t = token(2);
    assert_eq!(l.holder(&t, view.clone()).await.status, 200);
    l.go("DELETE", "/v1/corestake/lr-1", Value::Null).await;
    assert_eq!(l.holder(&t, view).await.status, 404);
}
