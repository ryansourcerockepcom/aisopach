//! Each person's own projects, kept on the server so nothing lives only in one browser. A project is its whole book,
//! saved as one JSON object in the uploads bucket under `projects/users/<user>/<project>/` (the 30-day expiry there
//! covers only `tenants/`), with its name, version and list details in the accounts table. The app saves a couple of
//! seconds after every change. Saves are versioned like team saves: a save names the version it started from and is
//! refused when another computer saved since, so neither copy is overwritten. The last `KEEP` saves are kept; older
//! objects are deleted. Deleting a project only marks it deleted, so every computer drops it and the data stays.
//! No new AWS resource is needed.
//!
//! Accounts-table layout: partition `USERPROJ#<user>`, sort `PROJ#<project>`, JSON in `Data`, version in `Ver`.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::routes::{internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Expect, Objects, Req, Resp, Store};

pub const PROJECT_MAX_BYTES: u64 = 50 * 1024 * 1024;
/// The project's list details (icon, colour, notes, settings, figures) as the app keeps them.
pub const INFO_MAX_BYTES: usize = 64 * 1024;
pub const PROJECTS_PER_USER: usize = 1000;
/// Saves kept per project; older objects are deleted.
pub const KEEP: usize = 10;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    pub name: String,
    pub version: u64,
    pub key: String,
    pub bytes: u64,
    pub wells: u32,
    pub saved_at: i64,
    /// The app's list details for the project, stored as given.
    #[serde(default)]
    pub info: serde_json::Value,
    #[serde(default)]
    pub deleted: bool,
    /// Earlier saves' keys, newest first, up to `KEEP - 1`. Stored, never sent to the app.
    #[serde(default)]
    pub history: Vec<String>,
}

/// A project as the app sees it: without the server's list of earlier saves.
fn shown(s: &Saved) -> serde_json::Value {
    let mut v = json!(s);
    if let Some(o) = v.as_object_mut() {
        o.remove("history");
    }
    v
}

fn pk(user: &str) -> String {
    format!("USERPROJ#{user}")
}
fn sk(p: &str) -> String {
    format!("PROJ#{p}")
}
fn prefix(user: &str, p: &str) -> String {
    format!("projects/users/{user}/{p}/")
}
fn clean_name(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty() && t.chars().count() <= 120 && !t.chars().any(char::is_control))
        .then(|| t.to_string())
}

async fn get<S: Store>(store: &S, user: &str, p: &str) -> Result<Option<Saved>, String> {
    match store.doc(&pk(user), &sk(p)).await? {
        Some((j, _)) => serde_json::from_str(&j)
            .map(Some)
            .map_err(|e| format!("{user}/{p}: {e}")),
        None => Ok(None),
    }
}

/// A person's projects, without the deleted ones: what ais-mcp shows a bot they connected.
pub async fn list<S: Store>(store: &S, user: &str) -> Result<Vec<Saved>, String> {
    if !safe_id(user) {
        return Ok(vec![]);
    }
    let mut out: Vec<Saved> = Vec::new();
    for (_, j, _) in store.docs(&pk(user), "PROJ#").await? {
        match serde_json::from_str::<Saved>(&j) {
            Ok(s) if !s.deleted => out.push(s),
            Ok(_) => {}
            Err(e) => eprintln!("project skipped: {e}"),
        }
    }
    Ok(out)
}

/// Puts a copy of one person's project into another's account, under the same id, unless they have (or had) one by
/// that id. False when the original is gone.
pub async fn give_copy<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    owner: &str,
    p: &str,
    to: &Caller,
    now_s: i64,
) -> Result<bool, String> {
    let me = to.user_id.as_str();
    if !safe_id(me) {
        return Ok(false);
    }
    if get(store, me, p).await?.is_some() {
        return Ok(true);
    }
    let Some(from) = get(store, owner, p).await?.filter(|s| !s.deleted) else {
        return Ok(false);
    };
    let Some(book) = objects.get(&from.key, PROJECT_MAX_BYTES).await? else {
        return Ok(false);
    };
    let book = crate::free::clean_book(&book)?;
    let key = format!(
        "{}v1-{}.json",
        prefix(me, p),
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );
    let s = Saved {
        id: p.to_string(),
        version: 1,
        key: key.clone(),
        bytes: book.len() as u64,
        saved_at: now_s,
        history: vec![],
        ..from
    };
    objects.put(&key, book).await?;
    let j = serde_json::to_string(&s).map_err(|e| e.to_string())?;
    if !store
        .put_doc(&pk(me), &sk(p), &j, 1, Expect::Absent)
        .await?
    {
        // Their other request put it there first; this copy is not needed.
        objects.delete(&key).await?;
    }
    Ok(true)
}

/// Erases every project a person has: each kept save, then the entry, which stays only as a "deleted" mark so their
/// computers drop their copies too. Returns how many there were. Safe to run again if it stops part way.
pub async fn erase_all<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    user: &str,
    now_s: i64,
) -> Result<usize, String> {
    let mut n = 0;
    for (k, j, ver) in store.docs(&pk(user), "PROJ#").await? {
        let s: Saved = serde_json::from_str(&j).map_err(|e| format!("{user}/{k}: {e}"))?;
        if s.key.is_empty() {
            continue;
        }
        for key in std::iter::once(&s.key).chain(&s.history) {
            // Only ever this person's own saves.
            if key.starts_with(&format!("projects/users/{user}/")) {
                objects.delete(key).await?;
            }
        }
        let gone = Saved {
            id: s.id,
            name: String::new(),
            version: s.version + 1,
            key: String::new(),
            bytes: 0,
            wells: 0,
            saved_at: now_s,
            info: serde_json::Value::Null,
            deleted: true,
            history: vec![],
        };
        let j = serde_json::to_string(&gone).map_err(|e| e.to_string())?;
        if !store
            .put_doc(&pk(user), &k, &j, gone.version, Expect::Version(ver))
            .await?
        {
            return Err(format!("{user}/{k} changed while it was being erased"));
        }
        n += 1;
    }
    Ok(n)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveStart {
    bytes: u64,
    base_version: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveCommit {
    name: String,
    key: String,
    bytes: u64,
    base_version: u64,
    #[serde(default)]
    wells: u32,
    #[serde(default)]
    info: serde_json::Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Remove {
    #[serde(default)]
    base_version: Option<u64>,
}

pub async fn route<S: Store + Sync, O: Objects + Sync>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Resp {
    match run(store, objects, caller, req, path).await {
        Ok(r) => r,
        Err(e) => internal(e),
    }
}

async fn run<S: Store + Sync, O: Objects + Sync>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Result<Resp, String> {
    let me = caller.user_id.as_str();
    if !safe_id(me) {
        return Ok(refused(
            400,
            "bad_request",
            "This account cannot save projects.",
        ));
    }
    let rest = path
        .trim_start_matches("/v1/projects")
        .trim_start_matches('/');
    let parts: Vec<&str> = if rest.is_empty() {
        vec![]
    } else {
        rest.split('/').collect()
    };
    let bad = |m: &str| refused(400, "bad_request", m);
    let missing = || refused(404, "not_found", "No such project.");
    match (req.method.as_str(), parts.as_slice()) {
        ("GET", []) => {
            let mut out: Vec<serde_json::Value> = Vec::new();
            for (_, j, _) in store.docs(&pk(me), "PROJ#").await? {
                match serde_json::from_str(&j) {
                    Ok(v) => out.push(shown(&v)),
                    Err(e) => eprintln!("project skipped: {e}"),
                }
            }
            Ok(resp(200, json!({ "projects": out })))
        }
        ("GET", [p]) => {
            if !safe_id(p) {
                return Ok(missing());
            }
            let Some(s) = get(store, me, p).await?.filter(|s| !s.deleted) else {
                return Ok(missing());
            };
            let url = objects.presign_get(&s.key).await?;
            Ok(resp(200, json!({ "project": shown(&s), "url": url })))
        }
        ("POST", [p, "upload"]) => {
            let Ok(s) = serde_json::from_slice::<SaveStart>(&req.body) else {
                return Ok(bad("Say the size and the version it started from."));
            };
            if !safe_id(p) {
                return Ok(bad("That is not a project id."));
            }
            if s.bytes == 0 || s.bytes > PROJECT_MAX_BYTES {
                return Ok(refused(413, "too_large", "A project can be up to 50 MB."));
            }
            let now = get(store, me, p).await?;
            let at = now.as_ref().map_or(0, |x| x.version);
            if at != s.base_version {
                return Ok(conflict(now));
            }
            if now.is_none() && store.docs(&pk(me), "PROJ#").await?.len() >= PROJECTS_PER_USER {
                return Ok(refused(
                    429,
                    "too_many",
                    "You have as many projects as one account can hold.",
                ));
            }
            let key = format!(
                "{}v{}-{}.json",
                prefix(me, p),
                s.base_version + 1,
                &uuid::Uuid::new_v4().simple().to_string()[..8]
            );
            let url = objects.presign_put(&key, s.bytes).await?;
            Ok(resp(200, json!({ "url": url, "key": key })))
        }
        ("POST", [p, "commit"]) => {
            let Ok(c) = serde_json::from_slice::<SaveCommit>(&req.body) else {
                return Ok(bad("Send what was saved."));
            };
            let Some(name) = clean_name(&c.name) else {
                return Ok(bad("A project name is 1 to 120 characters."));
            };
            let want = format!("{}v{}-", prefix(me, p), c.base_version + 1);
            if !safe_id(p) || !c.key.starts_with(&want) || c.key.contains("..") {
                return Ok(bad("That save does not belong to this project."));
            }
            if c.info.to_string().len() > INFO_MAX_BYTES {
                return Ok(bad("The project's details are too large."));
            }
            let before = get(store, me, p).await?;
            let mut history: Vec<String> = Vec::new();
            if let Some(b) = &before {
                history.push(b.key.clone());
                history.extend(b.history.iter().cloned());
            }
            let dropped: Vec<String> = history.split_off(history.len().min(KEEP - 1));
            let s = Saved {
                id: (*p).to_string(),
                name,
                version: c.base_version + 1,
                key: c.key,
                bytes: c.bytes,
                wells: c.wells,
                saved_at: req.now_s,
                info: c.info,
                deleted: false,
                history,
            };
            let expect = if c.base_version == 0 {
                Expect::Absent
            } else {
                Expect::Version(c.base_version)
            };
            let j = serde_json::to_string(&s).map_err(|e| e.to_string())?;
            if !store
                .put_doc(&pk(me), &sk(p), &j, s.version, expect)
                .await?
            {
                return Ok(conflict(get(store, me, p).await?));
            }
            // Old saves are tidied after the new one is in place; a failure here only leaves an extra object.
            for k in dropped {
                if let Err(e) = objects.delete(&k).await {
                    eprintln!("old save {k} not deleted: {e}");
                }
            }
            Ok(resp(200, json!({ "project": shown(&s) })))
        }
        ("DELETE", [p]) => {
            if !safe_id(p) {
                return Ok(missing());
            }
            let base = serde_json::from_slice::<Remove>(&req.body)
                .ok()
                .and_then(|r| r.base_version);
            let Some(mut s) = get(store, me, p).await? else {
                return Ok(resp(200, json!({ "removed": p })));
            };
            if base.is_some_and(|b| b != s.version) {
                return Ok(conflict(Some(s)));
            }
            let ver = s.version;
            s.deleted = true;
            s.version += 1;
            s.saved_at = req.now_s;
            let j = serde_json::to_string(&s).map_err(|e| e.to_string())?;
            if !store
                .put_doc(&pk(me), &sk(p), &j, s.version, Expect::Version(ver))
                .await?
            {
                return Ok(conflict(get(store, me, p).await?));
            }
            Ok(resp(200, json!({ "removed": p, "project": shown(&s) })))
        }
        _ => Ok(refused(404, "not_found", "Nothing here.")),
    }
}

fn conflict(now: Option<Saved>) -> Resp {
    resp(
        409,
        json!({
            "code": "conflict",
            "message": "This project was saved from another computer since you opened it.",
            "project": now.as_ref().map(shown),
        }),
    )
}
