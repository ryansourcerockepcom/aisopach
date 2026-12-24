use account::{
    Access, Entry, EntryKind, Licence, LicenceStatus, Product, Refusal, Term, account_access,
    entitled, entitled_to, lead, licence_from_checkout, module_access, renew, verify_stripe,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin::{self, plans_on_sale};
use crate::assist::{self, Input, Job, Status};
use crate::feedback;
use crate::payzone;
use crate::{
    Caller, CheckoutItem, Claude, Config, Jobs, Objects, Payments, Req, Resp, Store, is_admin,
};

pub(crate) fn resp(status: u16, body: Value) -> Resp {
    Resp { status, body }
}
pub(crate) fn refused(status: u16, code: &str, message: &str) -> Resp {
    resp(status, json!({ "code": code, "message": message }))
}
pub(crate) fn internal(e: String) -> Resp {
    // The detail goes to the log, never the caller.
    eprintln!("ais-api internal error: {e}");
    refused(
        500,
        "internal",
        "Something went wrong on our side. Nothing was changed.",
    )
}

pub(crate) fn payments_off() -> Resp {
    refused(
        503,
        "payments_off",
        "Payments are not switched on yet. Nothing was charged.",
    )
}

pub async fn route<S: Store + Sync, O: Objects + Sync, P: Payments + Sync, J: Jobs + Sync>(
    cfg: &Config,
    store: &S,
    objects: &O,
    pay: &P,
    jobs: &J,
    req: &Req,
) -> Resp {
    let path = req.path.trim_end_matches('/');
    if req.method == "POST" && path == "/v1/billing/webhook" {
        return webhook(store, pay, cfg, req).await;
    }
    let Some(caller) = &req.caller else {
        return refused(401, "signed_out", "Sign in first.");
    };
    // Everything under /v1/admin/ is for admins only, whatever the route.
    if path.starts_with("/v1/admin/") && !is_admin(cfg, caller) {
        return refused(403, "not_admin", "Only an administrator can do that.");
    }
    // A free licence waiting under this person's email is theirs from their first visit. The app asks for the account
    // and the projects at once, so both look: whichever comes first, the starter project is in the first list.
    if req.method == "GET" && matches!(path, "/v1/me" | "/v1/projects") && !is_admin(cfg, caller) {
        match crate::free::take_up(store, objects, caller, req).await {
            // Nothing waiting and no licence: their first visit starts the free trial.
            Ok(()) => {
                if let Err(e) = crate::trial::start(store, caller, req).await {
                    eprintln!("trial not started: {e}");
                }
            }
            // They still get in; the next visit tries again.
            Err(e) => eprintln!("free licence not given: {e}"),
        }
    }
    // Each module's saved work stays shut until the account has a licence for that module.
    if let Some((_, module)) = [
        ("/v1/teams", Product::Reserves),
        ("/v1/evaluations", Product::Payzone),
        ("/v1/projects", Product::Reserves),
        (crate::corestake::ROOT, Product::Corestake),
    ]
    .into_iter()
    .find(|(p, _)| {
        path.strip_prefix(p)
            .is_some_and(|r| r.is_empty() || r.starts_with('/'))
    }) && !crate::corestake::own_lock(path)
        && let Err(r) = crate::trial::shut(cfg, store, caller, req, module).await
    {
        return r;
    }
    if path == "/v1/admin/free" || path.starts_with("/v1/admin/free/") {
        return crate::free::route(store, caller, req, path).await;
    }
    if path == "/v1/admin/ended" || path.starts_with("/v1/admin/ended/") {
        return crate::ended::route(store, objects, caller, req, path).await;
    }
    if path == "/v1/teams" || path.starts_with("/v1/teams/") {
        return crate::teams::route(store, objects, caller, req, path).await;
    }
    if path == "/v1/evaluations" || path.starts_with("/v1/evaluations/") {
        return crate::myevals::route(store, caller, req, path).await;
    }
    if path == crate::corestake::ROOT || path.starts_with("/v1/corestake/") {
        return crate::corestake::route(cfg, store, objects, caller, req, path).await;
    }
    if path == "/v1/projects" || path.starts_with("/v1/projects/") {
        return crate::myprojects::route(store, objects, caller, req, path).await;
    }
    match (req.method.as_str(), path) {
        ("GET", "/v1/me") => me(cfg, store, caller, req).await,
        // Uploads serve both products: PayZone uploads its data rooms.
        ("POST", "/v1/uploads") => match gate(cfg, store, caller, req, Product::Payzone).await {
            Ok(()) => uploads(cfg, objects, caller, req).await,
            Err(r) => r,
        },
        ("POST", "/v1/intake") => match gate(cfg, store, caller, req, Product::Reserves).await {
            Ok(()) => intake_route(cfg, objects, caller, req).await,
            Err(r) => r,
        },
        ("POST", "/v1/billing/checkout") if !pay.ready() => payments_off(),
        ("POST", "/v1/billing/checkout") => checkout(cfg, store, pay, caller, req).await,
        ("POST", "/v1/assist/map") | ("POST", "/v1/assist/extract") => {
            match gate(cfg, store, caller, req, Product::Reserves).await {
                Ok(()) => assist_start(cfg, store, jobs, caller, req, path.ends_with("map")).await,
                Err(r) => r,
            }
        }
        ("POST", "/v1/payzone/quote") | ("POST", "/v1/payzone/start") => {
            match gate(cfg, store, caller, req, Product::Payzone).await {
                Ok(()) if path.ends_with("quote") => payzone_quote(cfg, caller, req),
                Ok(()) => payzone_start(cfg, store, jobs, caller, req).await,
                Err(r) => r,
            }
        }
        ("GET", p) if p.starts_with("/v1/assist/jobs/") => {
            assist_job(store, caller, &p["/v1/assist/jobs/".len()..]).await
        }
        ("POST", "/v1/requests") => send_request(store, caller, req).await,
        ("GET", "/v1/requests/mine") => my_requests(store, caller).await,
        ("GET", "/v1/admin/requests") => all_requests(store).await,
        ("POST", p) if p.starts_with("/v1/admin/requests/") => {
            update_request(store, req, &p["/v1/admin/requests/".len()..]).await
        }
        // Prices, promo codes and subscribers.
        (_, p) if p.starts_with("/v1/admin/") => admin::route(cfg, store, pay, req, p).await,
        _ => refused(404, "not_found", "No such route."),
    }
}

/// A request, idea, problem or question from inside the app. Any signed-in person may send one, licensed or not:
/// someone stuck before buying should still be able to ask.
async fn send_request<S: Store>(store: &S, caller: &Caller, req: &Req) -> Resp {
    let Ok(n) = serde_json::from_slice::<feedback::New>(&req.body) else {
        return refused(
            400,
            "bad_request",
            "Send what kind it is (idea, change, problem or question) and a summary.",
        );
    };
    let n = match feedback::check(n) {
        Ok(n) => n,
        Err(m) => return refused(400, "bad_request", m),
    };
    let all = match store.requests().await {
        Ok(a) => a,
        Err(e) => return internal(e),
    };
    let today = all
        .iter()
        .filter(|r| r.user_id == caller.user_id && r.at > req.now_s - 86_400)
        .count();
    if today >= feedback::PER_DAY {
        return refused(
            429,
            "too_many",
            "That's a lot for one day. Thank you! Send the rest tomorrow.",
        );
    }
    let r = feedback::Request {
        id: feedback::new_id(req.now_s, &uuid::Uuid::new_v4().simple().to_string()),
        at: req.now_s,
        user_id: caller.user_id.clone(),
        tenant_id: caller.tenant_id.clone(),
        contact: n.contact.or_else(|| caller.email.clone()),
        kind: n.kind,
        title: n.title,
        detail: n.detail,
        screen: n.screen,
        status: feedback::Status::New,
        reply: None,
        updated_at: req.now_s,
    };
    match store.put_request(&r).await {
        Ok(()) => resp(201, json!(r)),
        Err(e) => internal(e),
    }
}

async fn my_requests<S: Store>(store: &S, caller: &Caller) -> Resp {
    match store.requests().await {
        Ok(all) => {
            let mut mine: Vec<_> = all
                .into_iter()
                .filter(|r| r.user_id == caller.user_id)
                .collect();
            mine.reverse();
            resp(200, json!({ "requests": mine }))
        }
        Err(e) => internal(e),
    }
}

async fn all_requests<S: Store>(store: &S) -> Resp {
    match store.requests().await {
        Ok(mut all) => {
            all.reverse();
            resp(200, json!({ "requests": all }))
        }
        Err(e) => internal(e),
    }
}

async fn update_request<S: Store>(store: &S, req: &Req, id: &str) -> Resp {
    if !feedback::valid_id(id) {
        return refused(404, "missing", "No such request.");
    }
    let Ok(u) = serde_json::from_slice::<feedback::Update>(&req.body) else {
        return refused(
            400,
            "bad_request",
            "Send the status, and a reply if you have one.",
        );
    };
    let mut r = match store.request(id).await {
        Ok(Some(r)) => r,
        Ok(None) => return refused(404, "missing", "No such request."),
        Err(e) => return internal(e),
    };
    r.status = u.status;
    r.reply = u
        .reply
        .map(|s| {
            s.trim()
                .chars()
                .take(feedback::NOTE_MAX)
                .collect::<String>()
        })
        .filter(|s| !s.is_empty());
    r.updated_at = req.now_s;
    match store.put_request(&r).await {
        Ok(()) => resp(200, json!(r)),
        Err(e) => internal(e),
    }
}

async fn gate<S: Store>(
    cfg: &Config,
    store: &S,
    caller: &Caller,
    req: &Req,
    wanted: Product,
) -> Result<(), Resp> {
    entitlement(cfg, store, caller, &req.today, wanted)
        .await
        .map_err(internal)?
        .map_err(|r| refused(402, r.code, &r.message))
}

/// May this caller use `wanted` today: `Ok(Err(why))` when their licence says no. ais-mcp asks the same.
pub async fn entitlement<S: Store>(
    cfg: &Config,
    store: &S,
    caller: &Caller,
    today: &str,
    wanted: Product,
) -> Result<Result<(), Refusal>, String> {
    // The admin runs the app without buying a licence of their own.
    if is_admin(cfg, caller) {
        return Ok(Ok(()));
    }
    let lics = store.licences_of(&caller.tenant_id).await?;
    let users = store.users(&caller.tenant_id).await?;
    Ok(entitled_to(&lics, today, users, wanted))
}

fn standing(a: Access) -> Value {
    let (state, until) = match a {
        Access::Open => ("open", None),
        Access::Grace { until } => ("grace", until),
        Access::Locked => ("locked", None),
    };
    json!({ "state": state, "until": until })
}

/// One module as this account has it: where it stands, and the licence behind that.
fn module_json(lics: &[Licence], today: &str, users: u32, m: Product, admin: bool) -> Value {
    let lic = lead(lics, today, users, Some(m));
    let (access, why) = if admin {
        (Access::Open, None)
    } else {
        (
            module_access(lics, today, m),
            entitled_to(lics, today, users, m).err(),
        )
    };
    let mut v = standing(access);
    v["id"] = json!(m);
    v["entitled"] = json!(why.is_none());
    v["reason"] = json!(why.map(|r| json!({ "code": r.code, "message": r.message })));
    v["licence"] = json!(lic);
    v
}

async fn me<S: Store>(cfg: &Config, store: &S, caller: &Caller, req: &Req) -> Resp {
    let lics = match store.licences_of(&caller.tenant_id).await {
        Ok(l) => l,
        Err(e) => return internal(e),
    };
    let users = match store.users(&caller.tenant_id).await {
        Ok(u) => u,
        Err(e) => return internal(e),
    };
    let ledger = match store.ledger(&caller.tenant_id).await {
        Ok(l) => l,
        Err(e) => return internal(e),
    };
    let plans = match plans_on_sale(cfg, store).await {
        Ok(p) => p,
        Err(e) => return internal(e),
    };
    let admin = is_admin(cfg, caller);
    let modules: Vec<Value> = Product::ALL
        .into_iter()
        .map(|m| module_json(&lics, &req.today, users, m, admin))
        .collect();
    // Someone invited to another company's Corestake desk works there without a Corestake licence of their own.
    let desks = match crate::desk::desks(store, &caller.user_id).await {
        Ok(d) => !d.is_empty(),
        Err(e) => return internal(e),
    };
    // The account as a whole: open while any module is.
    let lic = lead(&lics, &req.today, users, None);
    let ent = if admin {
        Ok(())
    } else {
        entitled(lic, &req.today, users)
    };
    let whole = if admin {
        Access::Open
    } else {
        account_access(&lics, &req.today)
    };
    let opens = |m: Product| admin || entitled_to(&lics, &req.today, users, m).is_ok();
    resp(
        200,
        json!({
            "userId": caller.user_id,
            "tenantId": caller.tenant_id,
            "isAdmin": admin,
            "entitled": ent.is_ok(),
            // Every module we sell, whether or not this account has it.
            "modules": modules,
            "desks": desks,
            // The two below are for an app from before modules.
            "products": {
                "reserves": opens(Product::Reserves),
                "payzone": opens(Product::Payzone),
            },
            "licence": lic,
            "reason": ent.err().map(|r| json!({ "code": r.code, "message": r.message })),
            // "grace": over, with until `until` to renew; "locked": nothing opens until they buy.
            "access": standing(whole),
            "users": users,
            "creditMicros": ledger.balance(),
            "plans": plans,
            // The first plan, for an app from before monthly and annual plans.
            "plan": plans.first(),
            "packs": cfg.packs,
        }),
    )
}

/// Object keys are the tenant's own prefix plus a fresh id; the file name is kept only as the last segment,
/// reduced to safe characters.
pub fn upload_key(tenant: &str, id: &str, name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    // No dot-runs, so a name can never read as a path step.
    let mut safe = safe;
    while safe.contains("..") {
        safe = safe.replace("..", "_");
    }
    let safe = safe.trim_start_matches('.').to_string();
    format!(
        "tenants/{tenant}/uploads/{id}/{}",
        if safe.is_empty() { "file" } else { &safe }
    )
}

#[derive(Deserialize)]
struct UploadReq {
    name: String,
    bytes: u64,
}

async fn uploads<O: Objects>(cfg: &Config, objects: &O, caller: &Caller, req: &Req) -> Resp {
    let Ok(u) = serde_json::from_slice::<UploadReq>(&req.body) else {
        return refused(400, "bad_request", "Send the file's name and size.");
    };
    if u.bytes == 0 || u.bytes > cfg.upload_max_bytes {
        return refused(
            413,
            "too_large",
            &format!(
                "Files up to {} MB. Split a larger one, or zip it.",
                cfg.upload_max_bytes / 1_048_576
            ),
        );
    }
    let key = upload_key(
        &caller.tenant_id,
        &uuid::Uuid::new_v4().to_string(),
        &u.name,
    );
    match objects.presign_put(&key, u.bytes).await {
        Ok(url) => resp(200, json!({ "key": key, "url": url })),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
struct IntakeReq {
    key: String,
}

async fn intake_route<O: Objects>(cfg: &Config, objects: &O, caller: &Caller, req: &Req) -> Resp {
    let Ok(r) = serde_json::from_slice::<IntakeReq>(&req.body) else {
        return refused(400, "bad_request", "Send the uploaded file's key.");
    };
    // A tenant reads only its own uploads.
    let own = format!("tenants/{}/uploads/", caller.tenant_id);
    if !r.key.starts_with(&own) || r.key.contains("..") {
        return refused(403, "not_yours", "That file is not in your account.");
    }
    let bytes = match objects.get(&r.key, cfg.upload_max_bytes).await {
        Ok(Some(b)) => b,
        Ok(None) => return refused(404, "missing", "The upload has not arrived yet."),
        Err(e) => return internal(e),
    };
    let name = r.key.rsplit('/').next().unwrap_or("file");
    resp(200, intake_report(name, &bytes, cfg.upload_max_bytes))
}

/// The intake crate's reading of one file, shaped for the app (camelCase, production flattened like the
/// TypeScript `ProdRec`).
pub fn intake_report(name: &str, bytes: &[u8], max_bytes: u64) -> Value {
    let limits = intake::Limits {
        max_bytes: usize::try_from(max_bytes).unwrap_or(usize::MAX),
        ..intake::Limits::default()
    };
    let f = intake::read(name, bytes, limits);
    let analysis = intake::analyze(
        &f,
        engine::parse::ImportLimits {
            max_rows: limits.max_rows as i64,
            max_bytes: max_bytes as i64,
        },
        &|_| None,
    );
    fn file_json(f: &intake::IntakeFile) -> Value {
        json!({
            "name": f.name,
            "kind": f.kind,
            "route": f.route,
            "bytes": f.bytes,
            "sheets": f.sheets.iter().map(|s| json!({ "name": s.name, "rows": s.rows.len() })).collect::<Vec<_>>(),
            "hasText": f.text.as_ref().is_some_and(|t| !t.is_empty()),
            "note": f.note,
            "children": f.children.iter().map(file_json).collect::<Vec<_>>(),
        })
    }
    let sheets: Vec<Value> = analysis
        .iter()
        .map(|(file, s)| {
            let a = &s.analyzed;
            let production: Vec<Value> = a
                .extracted
                .as_ref()
                .map(|x| {
                    x.production
                        .iter()
                        .map(|p| {
                            json!({
                                "api": p.key.api, "well": p.key.well, "lease": p.key.lease,
                                "leaseNo": p.key.lease_no, "operator": p.key.operator,
                                "county": p.key.county, "state": p.key.state,
                                "wi": p.key.wi, "nri": p.key.nri, "category": p.key.category,
                                "month": p.month, "oil": p.oil, "gas": p.gas,
                                "water": p.water, "ngl": p.ngl, "days": p.days,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "file": file,
                "sheet": s.sheet,
                "status": a.status,
                "vendor": a.vendor,
                "confidence": a.det.as_ref().map(|d| d.confidence),
                "reason": a.reason,
                "production": production,
                "warnings": a.extracted.as_ref().map(|x| x.warnings.clone()).unwrap_or_default(),
            })
        })
        .collect();
    json!({ "file": file_json(&f), "sheets": sheets })
}

#[derive(Deserialize)]
struct CheckoutReq {
    /// "licence" or a credit pack id.
    product: String,
    /// For a licence: `monthly` or `annual`. Absent: the first plan on sale.
    #[serde(default)]
    plan: Option<String>,
    #[serde(default)]
    seats: Option<u32>,
}

async fn checkout<S: Store, P: Payments>(
    cfg: &Config,
    store: &S,
    pay: &P,
    caller: &Caller,
    req: &Req,
) -> Resp {
    let Ok(r) = serde_json::from_slice::<CheckoutReq>(&req.body) else {
        return refused(400, "bad_request", "Say what to buy.");
    };
    let back = |what: &str| format!("{}/?checkout={what}", cfg.app_url.trim_end_matches('/'));
    let item = if r.product == "licence" {
        let plans = match plans_on_sale(cfg, store).await {
            Ok(p) => p,
            Err(e) => return internal(e),
        };
        let plan = match &r.plan {
            Some(id) => plans.iter().find(|p| &p.id == id),
            None => plans.first(),
        };
        let Some(plan) = plan else {
            return refused(503, "no_plan", "Licences are not on sale yet.");
        };
        // A second subscription for what a running one already opens would charge twice. Another module is an add-on.
        let lics = match store.licences_of(&caller.tenant_id).await {
            Ok(l) => l,
            Err(e) => return internal(e),
        };
        if let Some(l) = lics.iter().find(|l| {
            l.plan.product.covers(plan.product)
                && l.plan.term != Term::OneTime
                && matches!(l.status, LicenceStatus::Active | LicenceStatus::PastDue)
                && l.paid_through
                    .as_deref()
                    .is_some_and(|end| end >= req.today.as_str())
        }) {
            return refused(
                409,
                "already_licensed",
                &if l.plan.product == plan.product {
                    format!(
                        "This account already has a running {} subscription.",
                        plan.product.name()
                    )
                } else {
                    format!(
                        "This account has {}, which includes {}.",
                        l.plan.product.name(),
                        plan.product.name()
                    )
                },
            );
        }
        let quantity = match plan.seats {
            account::Seats::PerCompany => 1,
            account::Seats::PerUser => r.seats.unwrap_or(1).clamp(1, 500),
        };
        CheckoutItem {
            tenant_id: caller.tenant_id.clone(),
            user_id: caller.user_id.clone(),
            email: caller.email.clone(),
            product: "licence".into(),
            plan_id: plan.id.clone(),
            stripe_product: (plan.term != Term::OneTime).then(|| admin::stripe_product(&plan.id)),
            name: plan.name.clone(),
            price_cents: plan.price_cents,
            quantity,
            recurring: match plan.term {
                Term::OneTime => None,
                Term::Annual => Some("year"),
                Term::Monthly => Some("month"),
            },
            success_url: back("done"),
            cancel_url: back("cancelled"),
        }
    } else {
        let Some(pack) = cfg.packs.iter().find(|p| p.id == r.product) else {
            return refused(404, "no_pack", "No such credit pack.");
        };
        CheckoutItem {
            tenant_id: caller.tenant_id.clone(),
            user_id: caller.user_id.clone(),
            email: caller.email.clone(),
            product: format!("pack:{}", pack.id),
            plan_id: String::new(),
            stripe_product: None,
            name: format!("AI credit ({})", pack.id),
            price_cents: pack.price_cents,
            quantity: 1,
            recurring: None,
            success_url: back("done"),
            cancel_url: back("cancelled"),
        }
    };
    match pay.checkout(&item).await {
        Ok(url) => resp(200, json!({ "url": url })),
        Err(e) => internal(e),
    }
}

pub(crate) fn day_of(unix: i64) -> Option<String> {
    let d = time::OffsetDateTime::from_unix_timestamp(unix).ok()?.date();
    Some(format!(
        "{:04}-{:02}-{:02}",
        d.year(),
        u8::from(d.month()),
        d.day()
    ))
}

/// The metadata the checkout set, wherever this event type carries it.
fn metadata(obj: &Value) -> &Value {
    for p in [
        "/metadata",
        "/subscription_details/metadata",
        "/parent/subscription_details/metadata",
    ] {
        if let Some(m) = obj.pointer(p)
            && m.get("tenant_id").is_some()
        {
            return m;
        }
    }
    &Value::Null
}

/// The licence a Stripe event is about: the tenant's own for the module its plan sells.
async fn bought<S: Store>(
    store: &S,
    tenant: &str,
    meta: &Value,
) -> Result<Option<Licence>, String> {
    let module = admin::module_of(meta["plan"].as_str().unwrap_or_default());
    Ok(store
        .licences_of(tenant)
        .await?
        .into_iter()
        .find(|l| !l.is_trial() && l.plan.product == module))
}

async fn webhook<S: Store, P: Payments>(store: &S, pay: &P, cfg: &Config, req: &Req) -> Resp {
    // Never check a signature against an empty secret.
    if !pay.ready() {
        return payments_off();
    }
    let Some(sig) = &req.stripe_signature else {
        return refused(400, "unsigned", "Missing signature.");
    };
    // No webhook secret yet: refuse rather than check a signature against an empty key.
    if pay.webhook_secret().is_empty() {
        return refused(503, "stripe_not_set_up", "Stripe is not set up yet.");
    }
    if let Err(r) = verify_stripe(
        sig,
        &req.body,
        pay.webhook_secret(),
        req.now_s,
        cfg.stripe_tolerance_s,
    ) {
        return refused(400, r.code, &r.message);
    }
    let Ok(ev) = serde_json::from_slice::<Value>(&req.body) else {
        return refused(400, "bad_json", "Not JSON.");
    };
    let id = ev["id"].as_str().unwrap_or_default().to_string();
    let kind = ev["type"].as_str().unwrap_or_default();
    let obj = &ev["data"]["object"];
    let meta = metadata(obj);
    let Some(tenant) = meta["tenant_id"].as_str() else {
        // Not one of ours (another product on the same Stripe account): acknowledge and ignore.
        return resp(200, json!({ "ignored": kind }));
    };
    let product = meta["product"].as_str().unwrap_or_default();
    let day =
        day_of(ev["created"].as_i64().unwrap_or(req.now_s)).unwrap_or_else(|| req.today.clone());
    let at = format!("{day}T00:00:00Z");
    let result: Result<Value, String> = async {
        match (kind, product) {
            ("checkout.session.completed", "licence") => {
                let plans = plans_on_sale(cfg, store).await?;
                let plan = meta["plan"]
                    .as_str()
                    .and_then(|id| plans.iter().find(|p| p.id == id))
                    .or(plans.first())
                    .ok_or("a licence sold with no plan configured")?;
                let seats = meta["seats"]
                    .as_str()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(1);
                let lic =
                    licence_from_checkout(tenant, plan, &day, seats).map_err(|r| r.message)?;
                let had = store.licences_of(tenant).await?;
                crate::trial::give(store, &had, &lic).await?;
                if plan.starter_credit_micros > 0 {
                    store
                        .book(
                            tenant,
                            &Entry {
                                at,
                                kind: EntryKind::Starter,
                                micros: plan.starter_credit_micros,
                                reference: format!("{id}:starter"),
                            },
                        )
                        .await?;
                }
                Ok(json!({ "licence": "started" }))
            }
            ("checkout.session.completed", p) if p.starts_with("pack:") => {
                let pack = cfg
                    .packs
                    .iter()
                    .find(|x| format!("pack:{}", x.id) == p)
                    .ok_or("unknown pack")?;
                let fresh = store
                    .book(
                        tenant,
                        &Entry {
                            at,
                            kind: EntryKind::Purchase,
                            micros: pack.credit_micros,
                            reference: id.clone(),
                        },
                    )
                    .await?;
                Ok(json!({ "credit": if fresh { "added" } else { "already booked" } }))
            }
            ("invoice.paid", "licence") if obj["billing_reason"] == "subscription_cycle" => {
                let lic = bought(store, tenant, meta)
                    .await?
                    .ok_or("renewal for a tenant with no licence")?;
                store
                    .put_licence(&renew(&lic, &day).map_err(|r| r.message)?)
                    .await?;
                if lic.plan.starter_credit_micros > 0 {
                    store
                        .book(
                            tenant,
                            &Entry {
                                at,
                                kind: EntryKind::Starter,
                                micros: lic.plan.starter_credit_micros,
                                reference: format!("{id}:starter"),
                            },
                        )
                        .await?;
                }
                Ok(json!({ "licence": "renewed" }))
            }
            ("customer.subscription.deleted", "licence") | ("charge.refunded", "licence") => {
                let mut lic = bought(store, tenant, meta)
                    .await?
                    .ok_or("no licence to end")?;
                lic.status = if kind == "charge.refunded" {
                    // Over today: the days to renew count from here.
                    if lic.paid_through.as_ref().is_none_or(|end| *end > day) {
                        lic.paid_through = Some(day.clone());
                    }
                    LicenceStatus::Refunded
                } else {
                    LicenceStatus::Cancelled
                };
                store.put_licence(&lic).await?;
                Ok(json!({ "licence": "ended" }))
            }
            _ => Ok(json!({ "ignored": kind })),
        }
    }
    .await;
    match result {
        Ok(v) => resp(200, v),
        // Stripe retries a non-2xx, which is what an unconfigured or failing store should get.
        Err(e) => internal(e),
    }
}

#[cfg(test)]
mod tests;

// ---------- Claude assist ----------

#[derive(Deserialize)]
struct MapReq {
    rows: Vec<Vec<String>>,
}

#[derive(Deserialize)]
struct ExtractReq {
    key: String,
}

/// Checks the request and the credit, records the job and starts it; the app polls `/v1/assist/jobs/{id}`.
async fn assist_start<S: Store, J: Jobs>(
    cfg: &Config,
    store: &S,
    jobs: &J,
    caller: &Caller,
    req: &Req,
    map: bool,
) -> Resp {
    let Some(a) = &cfg.assist else {
        return refused(503, "ai_off", "AI features are not switched on yet.");
    };
    let (input, estimate) = if map {
        let Ok(r) = serde_json::from_slice::<MapReq>(&req.body) else {
            return refused(400, "bad_request", "Send the file's first rows.");
        };
        if r.rows.is_empty() {
            return refused(400, "bad_request", "Send the file's first rows.");
        }
        let rows = r.rows.into_iter().take(assist::MAP_SAMPLE_ROWS).collect();
        (Input::Map { rows }, a.map_estimate_micros)
    } else {
        let Ok(r) = serde_json::from_slice::<ExtractReq>(&req.body) else {
            return refused(400, "bad_request", "Send the uploaded file's key.");
        };
        let own = format!("tenants/{}/uploads/", caller.tenant_id);
        if !r.key.starts_with(&own) || r.key.contains("..") {
            return refused(403, "not_yours", "That file is not in your account.");
        }
        (Input::Extract { key: r.key }, a.extract_estimate_micros)
    };
    let ledger = match store.ledger(&caller.tenant_id).await {
        Ok(l) => l,
        Err(e) => return internal(e),
    };
    if let Err(r) = ledger.authorize(estimate) {
        return refused(402, r.code, &r.message);
    }
    let job = Job {
        id: uuid::Uuid::new_v4().to_string(),
        tenant_id: caller.tenant_id.clone(),
        user_id: caller.user_id.clone(),
        input,
        status: Status::Pending,
        created: req.now_s,
        result: None,
        message: None,
        charged_micros: 0,
    };
    if let Err(e) = store.put_job(&job).await {
        return internal(e);
    }
    if let Err(e) = jobs.start(&job.tenant_id, &job.id).await {
        return internal(e);
    }
    resp(202, json!({ "jobId": job.id }))
}

async fn assist_job<S: Store>(store: &S, caller: &Caller, id: &str) -> Resp {
    if uuid::Uuid::parse_str(id).is_err() {
        return refused(404, "not_found", "No such job.");
    }
    match store.job(&caller.tenant_id, id).await {
        Ok(Some(j)) => resp(
            200,
            json!({
                "status": j.status,
                "result": j.result,
                "message": j.message,
                "chargedMicros": j.charged_micros,
            }),
        ),
        Ok(None) => refused(404, "not_found", "No such job."),
        Err(e) => internal(e),
    }
}

/// `ais-assist`'s work on one job: call Claude, check the answer, book what it cost, keep the proposal. A job that
/// is no longer pending is left alone (a retried event does nothing twice). A call that fails before Claude answers
/// costs nothing; one that answers is charged even when its answer is refused by the checks, as the tokens were spent.
pub async fn run_job<S: Store, O: Objects, C: Claude>(
    cfg: &Config,
    store: &S,
    objects: &O,
    claude: &C,
    tenant: &str,
    id: &str,
    today: &str,
) -> Result<(), String> {
    let Some(mut job) = store.job(tenant, id).await? else {
        return Ok(());
    };
    if job.status != Status::Pending {
        return Ok(());
    }
    let a = cfg.assist.as_ref().ok_or("assist is not configured")?;
    let fail = |mut job: Job, message: String| async move {
        job.status = Status::Failed;
        job.message = Some(message);
        store.put_job(&job).await
    };
    if let Input::Evaluate { .. } = &job.input {
        return run_evaluation(cfg, store, objects, claude, job, today).await;
    }
    let body = match &job.input {
        Input::Map { rows } => assist::map_request(a, rows),
        Input::Extract { key } => {
            let Some(bytes) = objects.get(key, cfg.upload_max_bytes).await? else {
                return fail(
                    job,
                    "The upload is no longer there. Upload it again.".into(),
                )
                .await;
            };
            let name = key.rsplit('/').next().unwrap_or("file");
            let made = if bytes.starts_with(b"%PDF-") {
                assist::extract_request(a, &assist::Source::Pdf(&bytes), b64)
            } else {
                let f = intake::read(name, &bytes, intake::Limits::default());
                let text = all_text(&f);
                assist::extract_request(a, &assist::Source::Text(&text), b64)
            };
            match made {
                Ok(b) => b,
                Err(m) => return fail(job, m).await,
            }
        }
        Input::Evaluate { .. } => unreachable!("handled above"),
    };
    let response = match claude.messages(&body, assist::beta_header(a)).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("ais-assist: Claude call failed: {e}");
            return fail(
                job,
                "The AI service did not answer. Nothing was charged; try again.".into(),
            )
            .await;
        }
    };
    let charge = assist::charge_of(a, &response);
    store
        .book(
            tenant,
            &Entry {
                at: today.to_string(),
                kind: EntryKind::Usage,
                micros: -charge,
                reference: format!("assist:{}", job.id),
            },
        )
        .await?;
    job.charged_micros = charge;
    let checked = assist::answer(&response).and_then(|ans| match &job.input {
        Input::Map { rows } => assist::check_map(&ans, rows),
        Input::Extract { .. } => assist::check_extract(&ans),
        Input::Evaluate { .. } => unreachable!("handled above"),
    });
    match checked {
        Ok(result) => {
            job.status = Status::Done;
            job.result = Some(result);
            store.put_job(&job).await
        }
        Err(m) => fail(job, m).await,
    }
}

// ---------- PayZone ----------

#[derive(Deserialize)]
struct QuoteReq {
    files: Vec<payzone::FileSize>,
}

/// What a data room would cost to evaluate, before anything is uploaded or run.
fn payzone_quote(cfg: &Config, caller: &Caller, req: &Req) -> Resp {
    let (Some(pz), Some(a)) = (&cfg.payzone, &cfg.assist) else {
        return refused(503, "payzone_off", "PayZone is not switched on yet.");
    };
    let Ok(r) = serde_json::from_slice::<QuoteReq>(&req.body) else {
        return refused(400, "bad_request", "Send the files' names and sizes.");
    };
    if let Err(m) = room_fits(pz, r.files.len(), r.files.iter().map(|f| f.bytes).sum()) {
        return refused(400, "too_big", &m);
    }
    resp(
        200,
        json!(payzone::quote(pz, a, &r.files, is_admin(cfg, caller))),
    )
}

fn room_fits(pz: &payzone::PayzoneConfig, files: usize, bytes: u64) -> Result<(), String> {
    if files == 0 {
        return Err("Add the data room's files first.".into());
    }
    if files > pz.max_files {
        return Err(format!(
            "Up to {} files an evaluation. Leave out what is not needed.",
            pz.max_files
        ));
    }
    if bytes > pz.max_total_bytes {
        return Err(format!(
            "Up to {} MB an evaluation. Leave out what is not needed.",
            pz.max_total_bytes / 1_048_576
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartReq {
    keys: Vec<String>,
    depth: payzone::Depth,
    #[serde(default)]
    valuation_date: Option<String>,
    #[serde(default)]
    strip: Value,
    #[serde(default)]
    note: Option<String>,
}

/// Holds the quote's top from the credit (nothing for the owner), records the job and starts it in `ais-eval`.
async fn payzone_start<S: Store, J: Jobs>(
    cfg: &Config,
    store: &S,
    jobs: &J,
    caller: &Caller,
    req: &Req,
) -> Resp {
    let (Some(pz), Some(a)) = (&cfg.payzone, &cfg.assist) else {
        return refused(503, "payzone_off", "PayZone is not switched on yet.");
    };
    let Ok(r) = serde_json::from_slice::<StartReq>(&req.body) else {
        return refused(
            400,
            "bad_request",
            "Send the uploaded files' keys and the depth.",
        );
    };
    let own = format!("tenants/{}/uploads/", caller.tenant_id);
    if r.keys
        .iter()
        .any(|k| !k.starts_with(&own) || k.contains(".."))
    {
        return refused(403, "not_yours", "A file is not in your account.");
    }
    if let Err(m) = room_fits(pz, r.keys.len(), 0) {
        return refused(400, "too_big", &m);
    }
    let date = r
        .valuation_date
        .filter(|d| d.len() == 10)
        .unwrap_or_else(|| req.today.clone());
    let owner = is_admin(cfg, caller);
    if !(owner && pz.owner_free) {
        // The hold: the quote's top for these files, sized by name only (the sizes were checked at upload).
        let files: Vec<payzone::FileSize> = r
            .keys
            .iter()
            .map(|k| payzone::FileSize {
                name: k.clone(),
                bytes: 2_000_000,
            })
            .collect();
        let q = payzone::quote(pz, a, &files, false);
        let ledger = match store.ledger(&caller.tenant_id).await {
            Ok(l) => l,
            Err(e) => return internal(e),
        };
        if let Err(x) = ledger.authorize(q.hold_micros) {
            return refused(
                402,
                x.code,
                "Not enough credit for this evaluation. Add credit and try again.",
            );
        }
    }
    let job = Job {
        id: uuid::Uuid::new_v4().to_string(),
        tenant_id: caller.tenant_id.clone(),
        user_id: caller.user_id.clone(),
        input: Input::Evaluate {
            keys: r.keys,
            depth: r.depth,
            valuation_date: date,
            strip: r.strip,
            note: r.note,
            owner,
        },
        status: Status::Pending,
        created: req.now_s,
        result: None,
        message: Some("Starting".into()),
        charged_micros: 0,
    };
    if let Err(e) = store.put_job(&job).await {
        return internal(e);
    }
    if let Err(e) = jobs.start_eval(&job.tenant_id, &job.id).await {
        return internal(e);
    }
    resp(202, json!({ "jobId": job.id }))
}

/// Waits for the GuardDuty malware scan to pass one upload (checking every few seconds, up to `wait_s`); any
/// other verdict, or no verdict in time, leaves the file unread with a reason.
async fn scanned<O: Objects>(objects: &O, key: &str, wait_s: u64) -> Result<(), String> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(wait_s);
    loop {
        let status = objects.scan_status(key).await.map_err(|e| {
            eprintln!("ais-eval: scan status of a file failed: {e}");
            payzone::scan_refusal(Some("ACCESS_DENIED"))
        })?;
        match status.as_deref() {
            Some(payzone::SCAN_CLEAN) => return Ok(()),
            Some(other) => return Err(payzone::scan_refusal(Some(other))),
            None if std::time::Instant::now() >= until => return Err(payzone::scan_refusal(None)),
            None => tokio::time::sleep(std::time::Duration::from_secs(3)).await,
        }
    }
}

/// One PayZone run: a digest of each file (a few at a time, progress in the job's message), then the settle call,
/// then the charge. A run that fails before the settle answers charges nothing; tokens spent on a settle the checks
/// refuse are still charged, as with assist.
async fn run_evaluation<S: Store, O: Objects, C: Claude>(
    cfg: &Config,
    store: &S,
    objects: &O,
    claude: &C,
    mut job: Job,
    today: &str,
) -> Result<(), String> {
    use futures_util::stream::{self, StreamExt};
    let (Some(pz), Some(a)) = (&cfg.payzone, &cfg.assist) else {
        job.status = Status::Failed;
        job.message = Some("PayZone is not switched on.".into());
        return store.put_job(&job).await;
    };
    let Input::Evaluate {
        keys,
        depth,
        valuation_date,
        strip,
        note,
        owner,
    } = job.input.clone()
    else {
        return Ok(());
    };
    let total = keys.len();
    let read_one = |key: String| async move {
        let name = key.rsplit('/').next().unwrap_or("file").to_string();
        let digest: Result<(String, Value), String> = async {
            if pz.scan {
                scanned(objects, &key, pz.scan_wait_s).await?;
            }
            let bytes = objects
                .get(&key, cfg.upload_max_bytes)
                .await?
                .ok_or("The upload is no longer there.")?;
            let body = if bytes.starts_with(b"%PDF-") {
                payzone::digest_request(a, pz, &name, &payzone::DigestSource::Pdf(&bytes), b64)?
            } else if let Some(media) = payzone::image_type(&bytes) {
                payzone::digest_request(
                    a,
                    pz,
                    &name,
                    &payzone::DigestSource::Image(&bytes, media),
                    b64,
                )?
            } else {
                let f = intake::read(&name, &bytes, intake::Limits::default());
                let mut text = all_text(&f);
                if text.trim().is_empty() {
                    text = sheets_text(&f);
                }
                payzone::digest_request(a, pz, &name, &payzone::DigestSource::Text(&text), b64)?
            };
            let r = claude
                .messages(&body, assist::beta_header(a))
                .await
                .map_err(|e| {
                    eprintln!("ais-eval: digest of a file failed: {e}");
                    "The AI service did not answer for this file.".to_string()
                })?;
            let t = payzone::text_of(&r)?;
            Ok((t, r))
        }
        .await;
        (name, digest)
    };
    let mut done = 0usize;
    let mut digests: Vec<(String, Result<String, String>)> = Vec::with_capacity(total);
    let mut responses: Vec<Value> = Vec::new();
    let mut reads =
        stream::iter(keys.into_iter().map(read_one)).buffer_unordered(pz.concurrency.max(1));
    while let Some((name, d)) = reads.next().await {
        done += 1;
        match d {
            Ok((t, r)) => {
                responses.push(r);
                digests.push((name, Ok(t)));
            }
            Err(e) => digests.push((name, Err(e))),
        }
        job.message = Some(format!("Read {done} of {total} files"));
        store.put_job(&job).await?;
    }
    digests.sort_by(|x, y| x.0.cmp(&y.0));
    let unread: Vec<Value> = digests
        .iter()
        .filter_map(|(n, d)| d.as_ref().err().map(|e| json!({ "file": n, "why": e })))
        .collect();
    let book = |job: &Job, micros: i64| {
        let entry = Entry {
            at: today.to_string(),
            kind: EntryKind::Usage,
            micros: -micros,
            reference: format!("payzone:{}", job.id),
        };
        let tenant = job.tenant_id.clone();
        async move {
            if micros > 0 {
                store.book(&tenant, &entry).await.map(|_| ())
            } else {
                Ok(())
            }
        }
    };
    if digests.iter().all(|(_, d)| d.is_err()) {
        // Nothing could be read: the digests that answered are not charged to a client, as nothing came of them.
        job.status = Status::Failed;
        job.message = Some("None of the files could be read. Nothing was charged.".into());
        return store.put_job(&job).await;
    }
    job.message = Some("Settling the evaluation".into());
    store.put_job(&job).await?;
    let body = payzone::settle_request(a, pz, &digests, &valuation_date, depth, note.as_deref());
    let settled = match claude.messages(&body, assist::beta_header(a)).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("ais-eval: settle failed: {e}");
            job.status = Status::Failed;
            job.message =
                Some("The AI service did not answer. Nothing was charged; try again.".into());
            return store.put_job(&job).await;
        }
    };
    responses.push(settled.clone());
    let ai_cost = payzone::cost(a, &responses);
    let checked =
        assist::answer(&settled).and_then(|v| payzone::check_settled(v, &valuation_date, &strip));
    let wells = checked.as_ref().map(|(_, w)| *w).unwrap_or(1);
    let charge = payzone::charge(
        pz,
        depth,
        if checked.is_ok() { wells } else { 0 },
        ai_cost,
        owner,
    );
    // A refused settle charges the AI only (no base or well fees): the client got nothing to use.
    let charge = if checked.is_ok() || (owner && pz.owner_free) {
        charge
    } else {
        account::charge_micros(ai_cost, pz.markup_bps)
    };
    book(&job, charge).await?;
    job.charged_micros = charge;
    match checked {
        Ok((inputs, wells)) => {
            job.status = Status::Done;
            job.message = None;
            job.result = Some(json!({
                "inputs": inputs,
                "wells": wells,
                "unread": unread,
                "aiCostMicros": ai_cost,
                "owner": owner && pz.owner_free,
                "depth": depth,
            }));
            store.put_job(&job).await
        }
        Err(m) => {
            job.status = Status::Failed;
            job.message = Some(m);
            store.put_job(&job).await
        }
    }
}

/// A sheet's rows as tab-separated text, for a digest of a spreadsheet.
fn sheets_text(f: &intake::IntakeFile) -> String {
    let mut out = String::new();
    for s in &f.sheets {
        out.push_str(&format!("## {}\n", s.name));
        for row in &s.rows {
            out.push_str(&row.join("\t"));
            out.push('\n');
        }
    }
    for c in &f.children {
        out.push_str(&sheets_text(c));
    }
    out
}

/// The text of a file and everything in it (a Word document, or the documents in a ZIP).
fn all_text(f: &intake::IntakeFile) -> String {
    let mut out = f.text.clone().unwrap_or_default();
    for c in &f.children {
        let t = all_text(c);
        if !t.is_empty() {
            out.push_str("\n\n");
            out.push_str(&t);
        }
    }
    out
}

fn b64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(A[(n >> 18) as usize & 63] as char);
        out.push(A[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            A[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            A[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}
