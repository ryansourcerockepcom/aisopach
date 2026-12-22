//! Free licences the admin gives by email. The person need not have an account yet: the grant waits under their email
//! and is taken up the first time they are signed in, when they get the licence and, if the admin chose one, their own
//! copy of one of the admin's projects to look around in.
//!
//! The email matched is the one the sign-in module verified (`Store::email_of`), never one the caller sends.
//!
//! Accounts-table layout: partition `SITE`, sort `FREE#<email>`, JSON in `Data`, version in `Ver`.

use std::collections::BTreeMap;

use account::{Licence, LicenceStatus, Plan, Product, Seats, TRIAL_PLAN, Term, entitled};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue};

use crate::routes::{internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Expect, Objects, Req, Resp, Store, myprojects};

const PK: &str = "SITE";
const PREFIX: &str = "FREE#";
/// The plan id a free licence carries, so it is never taken for a bought one.
pub const FREE_PLAN: &str = "free";

/// The admin's project a new person gets a copy of.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Starter {
    pub owner: String,
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub email: String,
    /// YYYY-MM-DD, the last free day; None: no end.
    #[serde(default)]
    pub until: Option<String>,
    #[serde(default)]
    pub project: Option<Starter>,
    pub made_at: i64,
    /// The tenant that took it up, and when.
    #[serde(default)]
    pub tenant_id: Option<String>,
    #[serde(default)]
    pub taken_at: Option<i64>,
    /// Whether the project was copied; false when it was gone by then.
    #[serde(default)]
    pub project_given: bool,
}

fn sk(email: &str) -> String {
    format!("{PREFIX}{email}")
}

fn clean_email(s: &str) -> Option<String> {
    let e = s.trim().to_lowercase();
    let (name, domain) = e.split_once('@')?;
    (!name.is_empty()
        && domain.contains('.')
        && !domain.contains('@')
        && e.len() <= 254
        && !e.chars().any(|c| c.is_whitespace() || c.is_control()))
    .then_some(e)
}

fn licence_for(tenant: &str, g: &Grant, today: &str) -> Licence {
    Licence {
        tenant_id: tenant.to_string(),
        plan: Plan {
            id: FREE_PLAN.into(),
            name: "AIsopach Forecast (free)".into(),
            price_cents: 0,
            term: Term::OneTime,
            seats: Seats::PerUser,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        status: LicenceStatus::Active,
        starts: today.to_string(),
        paid_through: g.until.clone(),
        seats: 1,
    }
}

async fn read<S: Store>(store: &S, email: &str) -> Result<Option<(Grant, u64)>, String> {
    match store.doc(PK, &sk(email)).await? {
        Some((j, v)) => serde_json::from_str(&j)
            .map(|g| Some((g, v)))
            .map_err(|e| format!("free licence json: {e}")),
        None => Ok(None),
    }
}

/// Gives the caller the free licence waiting under their verified email, if there is one and they have no working
/// licence. Safe to run twice at once: the project is written only where there is none, and the licence is the same.
pub async fn take_up<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
) -> Result<(), String> {
    let lic = store.licence(&caller.tenant_id).await?;
    // A trial, running or over, gives way to the free licence.
    if lic.as_ref().is_some_and(|l| l.plan.id != TRIAL_PLAN) {
        let users = store.users(&caller.tenant_id).await?;
        if entitled(lic.as_ref(), &req.today, users).is_ok() {
            return Ok(());
        }
    }
    let Some(email) = store
        .email_of(&caller.user_id)
        .await?
        .and_then(|e| clean_email(&e))
    else {
        return Ok(());
    };
    let Some((mut g, ver)) = read(store, &email).await? else {
        return Ok(());
    };
    if g.tenant_id.is_some() || g.until.as_deref().is_some_and(|u| u < req.today.as_str()) {
        return Ok(());
    }
    if let Some(p) = &g.project {
        g.project_given =
            myprojects::give_copy(store, objects, &p.owner, &p.id, caller, req.now_s).await?;
    }
    // Marked as taken before the licence is written, so a grant the admin takes back meanwhile gives nothing.
    // Losing this write to the same person's other request is fine: that one gives the licence.
    let until = g.clone();
    g.tenant_id = Some(caller.tenant_id.clone());
    g.taken_at = Some(req.now_s);
    let j = serde_json::to_string(&g).map_err(|e| e.to_string())?;
    if store
        .put_doc(PK, &sk(&email), &j, ver + 1, Expect::Version(ver))
        .await?
        && let Err(e) = store
            .put_licence(&licence_for(&caller.tenant_id, &until, &req.today))
            .await
    {
        // Put back as it was, so the next visit tries again.
        let j = serde_json::to_string(&until).map_err(|e| e.to_string())?;
        store
            .put_doc(PK, &sk(&email), &j, ver + 2, Expect::Version(ver + 1))
            .await?;
        return Err(e);
    }
    Ok(())
}

/// A project's book as a new person gets it: without its link to a team or its log of who changed what.
pub fn clean_book(book: &[u8]) -> Result<Vec<u8>, String> {
    // Raw values, so every number stays exactly as the app wrote it.
    let mut m: BTreeMap<String, Box<RawValue>> =
        serde_json::from_slice(book).map_err(|e| format!("book json: {e}"))?;
    m.remove("shared");
    m.remove("audit");
    serde_json::to_vec(&m).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct New {
    email: String,
    #[serde(default)]
    until: Option<String>,
    /// One of the admin's own projects.
    #[serde(default)]
    project_id: Option<String>,
}

#[derive(Deserialize)]
struct Which {
    email: String,
}

/// `GET /v1/admin/free`, `POST /v1/admin/free`, `POST /v1/admin/free/remove`. Admins only (checked in `routes`).
pub async fn route<S: Store>(store: &S, caller: &Caller, req: &Req, path: &str) -> Resp {
    let r = match (req.method.as_str(), path) {
        ("GET", "/v1/admin/free") => list(store).await,
        ("POST", "/v1/admin/free") => give(store, caller, req).await,
        ("POST", "/v1/admin/free/remove") => remove(store, req).await,
        _ => Ok(refused(404, "not_found", "No such route.")),
    };
    r.unwrap_or_else(internal)
}

async fn list<S: Store>(store: &S) -> Result<Resp, String> {
    let mut all: Vec<Grant> = Vec::new();
    for (_, j, _) in store.docs(PK, PREFIX).await? {
        match serde_json::from_str(&j) {
            Ok(g) => all.push(g),
            Err(e) => eprintln!("free licence skipped: {e}"),
        }
    }
    all.sort_by_key(|g| std::cmp::Reverse(g.made_at));
    Ok(resp(200, json!({ "free": all })))
}

async fn give<S: Store>(store: &S, caller: &Caller, req: &Req) -> Result<Resp, String> {
    let bad = |m: &str| Ok(refused(400, "bad_request", m));
    let Ok(n) = serde_json::from_slice::<New>(&req.body) else {
        return bad("Send the person's email.");
    };
    let Some(email) = clean_email(&n.email) else {
        return bad("That does not look like an email address.");
    };
    let until = n
        .until
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());
    if let Some(u) = &until {
        let fmt = time::macros::format_description!("[year]-[month]-[day]");
        if time::Date::parse(u, fmt).is_err() {
            return bad("The last day must be YYYY-MM-DD.");
        }
        if u.as_str() < req.today.as_str() {
            return bad("The last day has already passed.");
        }
    }
    let project = match n.project_id.filter(|p| !p.is_empty()) {
        None => None,
        Some(id) => {
            let mine = if safe_id(&id) {
                myprojects::list(store, &caller.user_id).await?
            } else {
                vec![]
            };
            let Some(p) = mine.into_iter().find(|p| p.id == id) else {
                return bad("That project is not saved in your account.");
            };
            Some(Starter {
                owner: caller.user_id.clone(),
                id,
                name: p.name,
            })
        }
    };
    let g = Grant {
        email: email.clone(),
        until,
        project,
        made_at: req.now_s,
        tenant_id: None,
        taken_at: None,
        project_given: false,
    };
    let j = serde_json::to_string(&g).map_err(|e| e.to_string())?;
    if !store
        .put_doc(PK, &sk(&email), &j, 1, Expect::Absent)
        .await?
    {
        return Ok(refused(
            409,
            "already_given",
            "That email already has a free licence. Take it back first to change it.",
        ));
    }
    Ok(resp(200, json!({ "free": g })))
}

/// Takes a free licence back. A licence the person has bought since is left alone, and so are their projects.
async fn remove<S: Store>(store: &S, req: &Req) -> Result<Resp, String> {
    let email = serde_json::from_slice::<Which>(&req.body)
        .ok()
        .and_then(|w| clean_email(&w.email));
    let Some(email) = email else {
        return Ok(refused(400, "bad_request", "Send the person's email."));
    };
    let missing = || refused(404, "not_found", "That email has no free licence.");
    let Some((g, _)) = read(store, &email).await? else {
        return Ok(missing());
    };
    if let Some(t) = &g.tenant_id
        && let Some(mut lic) = store.licence(t).await?
        && lic.plan.id == FREE_PLAN
    {
        lic.status = LicenceStatus::Cancelled;
        // A cancelled licence runs to its last day; a free one stops now, so its last day was yesterday. The days to
        // renew count from there.
        lic.paid_through = Some(account::term_end(&req.today, 0));
        store.put_licence(&lic).await?;
    }
    store.delete_doc(PK, &sk(&email)).await?;
    Ok(resp(200, json!({ "removed": email })))
}
