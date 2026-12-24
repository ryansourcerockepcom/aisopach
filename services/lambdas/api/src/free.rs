//! Free licences the admin gives by email. The person need not have an account yet: the grant waits under their email
//! and is taken up the first time they are signed in, when they get the licence and, if the admin chose one, their own
//! copy of one of the admin's projects to look around in.
//!
//! The email matched is the one the sign-in module verified (`Store::email_of`), never one the caller sends.
//!
//! Accounts-table layout: partition `SITE`, sort `FREE#<email>`, JSON in `Data`, version in `Ver`.

use std::collections::BTreeMap;

use account::{Licence, LicenceStatus, Plan, Product, Seats, Term, entitled};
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
    /// The modules given, each as its own licence. Grants from before there were modules gave Forecast.
    #[serde(default = "forecast")]
    pub modules: Vec<Product>,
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

fn forecast() -> Vec<Product> {
    vec![Product::Reserves]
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

fn licence_for(tenant: &str, g: &Grant, module: Product, today: &str) -> Licence {
    Licence {
        tenant_id: tenant.to_string(),
        plan: Plan {
            id: FREE_PLAN.into(),
            name: format!("AIsopach {} (free)", module.name()),
            price_cents: 0,
            term: Term::OneTime,
            seats: Seats::PerUser,
            starter_credit_micros: 0,
            product: module,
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

/// Gives the caller the free licences waiting under their verified email, for the modules they have no working licence
/// for. Safe to run twice at once: the project is written only where there is none, and the licence is the same.
pub async fn take_up<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
) -> Result<(), String> {
    let lics = store.licences_of(&caller.tenant_id).await?;
    let users = store.users(&caller.tenant_id).await?;
    // The trial does not count: a free licence outlasts it.
    let has = |m: Product| {
        lics.iter()
            .any(|l| !l.is_trial() && l.opens(m) && entitled(Some(l), &req.today, users).is_ok())
    };
    if Product::ALL.into_iter().all(has) {
        return Ok(());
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
    let new: Vec<Licence> = g
        .modules
        .iter()
        .filter(|m| !has(**m))
        .map(|m| licence_for(&caller.tenant_id, &g, *m, &req.today))
        .collect();
    // They have a working licence for all of it: the free one waits until that ends.
    if new.is_empty() {
        return Ok(());
    }
    if let Some(p) = &g.project {
        g.project_given =
            myprojects::give_copy(store, objects, &p.owner, &p.id, caller, req.now_s).await?;
    }
    // Marked as taken before the licences are written, so a grant the admin takes back meanwhile gives nothing.
    // Losing this write to the same person's other request is fine: that one gives them.
    let until = g.clone();
    g.tenant_id = Some(caller.tenant_id.clone());
    g.taken_at = Some(req.now_s);
    let j = serde_json::to_string(&g).map_err(|e| e.to_string())?;
    if store
        .put_doc(PK, &sk(&email), &j, ver + 1, Expect::Version(ver))
        .await?
        && let Err(e) = write_all(store, &lics, &new).await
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

async fn write_all<S: Store>(store: &S, had: &[Licence], new: &[Licence]) -> Result<(), String> {
    for l in new {
        crate::trial::give(store, had, l).await?;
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
    /// Left out: Forecast.
    #[serde(default = "forecast")]
    modules: Vec<Product>,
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
        return bad("Send the person's email, and the modules they get.");
    };
    // In the app's order, each once, and without what another one already includes.
    let modules: Vec<Product> = Product::ALL
        .into_iter()
        .filter(|m| {
            n.modules.contains(m) && !n.modules.iter().any(|other| other != m && other.covers(*m))
        })
        .collect();
    if modules.is_empty() {
        return bad("Choose at least one module.");
    }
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
        Some(_) if !modules.contains(&Product::Reserves) => {
            return bad("A copy of a project needs Forecast: tick it, or choose no project.");
        }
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
        modules,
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

/// Takes a free licence back, every module of it. What the person has bought is left alone, and so are their projects.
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
    let theirs = match &g.tenant_id {
        Some(t) => store.licences_of(t).await?,
        None => vec![],
    };
    for mut lic in theirs.into_iter().filter(|l| l.plan.id == FREE_PLAN) {
        lic.status = LicenceStatus::Cancelled;
        // A cancelled licence runs to its last day; a free one stops now, so its last day was yesterday. The days to
        // renew count from there.
        lic.paid_through = Some(account::term_end(&req.today, 0));
        store.put_licence(&lic).await?;
    }
    store.delete_doc(PK, &sk(&email)).await?;
    Ok(resp(200, json!({ "removed": email })))
}
