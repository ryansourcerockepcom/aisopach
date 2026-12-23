//! The admin's list of ended licences, and erasing one of those accounts. Nothing here runs by itself: an account is
//! erased only when the admin presses Delete, and only once its days to renew have passed (Messer, 2026-12-22).
//!
//! Erasing removes the person's projects (every kept save), evaluations, company ownership records
//! and AI jobs. What stays: the sign-in and the
//! ended licence, so they can come back and buy but never start another free trial; the credit ledger, which is a record
//! of money paid; and projects they shared with a team, which are the team's.
//!
//! Accounts-table layout: partition `SITE`, sort `ERASED#<tenant>`, JSON in `Data`: who erased it and when.

use account::{Access, Licence, account_access};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::routes::{internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Expect, Objects, Req, Resp, Store, corestake, myevals, myprojects};

const PK: &str = "SITE";
const PREFIX: &str = "ERASED#";

/// `GET /v1/admin/ended`, `POST /v1/admin/ended/delete`. Admins only (checked in `routes`).
pub async fn route<S: Store + Sync, O: Objects + Sync>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Resp {
    let r = match (req.method.as_str(), path) {
        ("GET", "/v1/admin/ended") => list(store, req).await,
        ("POST", "/v1/admin/ended/delete") => erase(store, objects, caller, req).await,
        _ => Ok(refused(404, "not_found", "No such route.")),
    };
    r.unwrap_or_else(internal)
}

async fn list<S: Store>(store: &S, req: &Req) -> Result<Resp, String> {
    let erased: std::collections::HashMap<String, Value> = store
        .docs(PK, PREFIX)
        .await?
        .into_iter()
        .filter_map(|(k, j, _)| {
            Some((
                k.strip_prefix(PREFIX)?.to_string(),
                serde_json::from_str(&j).ok()?,
            ))
        })
        .collect();
    let mut out = Vec::new();
    let mut accounts: std::collections::BTreeMap<String, Vec<Licence>> = Default::default();
    for l in store.licences().await? {
        accounts.entry(l.tenant_id.clone()).or_default().push(l);
    }
    for lics in accounts.values() {
        // The one that ended last. A trial that ended is locked but is not a customer's account to clear.
        let Some(l) = last_bought(lics) else {
            continue;
        };
        // An account with any module still open is not over.
        let (locked, until) = match account_access(lics, &req.today) {
            Access::Open => continue,
            Access::Grace { until } => (false, until),
            Access::Locked => (true, None),
        };
        let company = l.tenant_id.starts_with("CO#");
        let email = if company {
            None
        } else {
            store.email_of(&l.tenant_id).await?
        };
        // Erased since this licence ended; an earlier time, before they came back and bought again, is over.
        let erased_at = erased
            .get(&l.tenant_id)
            .and_then(|e| e["at"].as_i64())
            .filter(|at| crate::routes::day_of(*at) > l.paid_through);
        out.push(json!({
            "tenantId": l.tenant_id,
            "email": email,
            "company": company,
            "plan": l.plan.name,
            "ended": l.paid_through,
            "until": until,
            "locked": locked,
            "erasedAt": erased_at,
        }));
    }
    // The longest ended first.
    out.sort_by_key(|v| v["ended"].as_str().unwrap_or_default().to_string());
    Ok(resp(200, json!({ "ended": out })))
}

/// The account's licence that runs longest, trials aside.
fn last_bought(lics: &[Licence]) -> Option<&Licence> {
    lics.iter()
        .filter(|l| !l.is_trial())
        .max_by_key(|l| (l.paid_through.is_none(), l.paid_through.clone()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Which {
    tenant_id: String,
}

async fn erase<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
) -> Result<Resp, String> {
    let Ok(w) = serde_json::from_slice::<Which>(&req.body) else {
        return Ok(refused(400, "bad_request", "Say which account."));
    };
    // A person's own account is keyed by their user id; a company's is shared, so no one person's work is it.
    if !safe_id(&w.tenant_id) {
        return Ok(refused(
            400,
            "bad_request",
            "Only a person's own account can be deleted here.",
        ));
    }
    let lics = store.licences_of(&w.tenant_id).await?;
    // Read again now, not trusted from the page: they may have renewed since it was opened.
    let ended = last_bought(&lics).is_some() && account_access(&lics, &req.today) == Access::Locked;
    if !ended {
        return Ok(refused(
            409,
            "not_ended",
            "This account still has a licence or days left to renew. Nothing was deleted.",
        ));
    }
    let projects = myprojects::erase_all(store, objects, &w.tenant_id, req.now_s).await?;
    let companies = corestake::erase_all(store, objects, &w.tenant_id).await?;
    let evaluations = myevals::erase_all(store, &w.tenant_id).await?;
    for (k, _, _) in store.docs(&w.tenant_id, "JOB#").await? {
        store.delete_doc(&w.tenant_id, &k).await?;
    }
    let note = json!({ "at": req.now_s, "by": caller.user_id, "projects": projects, "evaluations": evaluations, "companies": companies });
    store
        .put_doc(
            PK,
            &format!("{PREFIX}{}", w.tenant_id),
            &note.to_string(),
            1,
            Expect::Any,
        )
        .await?;
    Ok(resp(
        200,
        json!({ "erasedAt": req.now_s, "projects": projects, "evaluations": evaluations, "companies": companies }),
    ))
}
