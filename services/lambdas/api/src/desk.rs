//! The Corestake back office: agents who work on a company's records under their own sign-in, and one queue of
//! everything shareholders have asked for across every company they serve.
//!
//! The records stay the owner's. An agent reaches one as `<owner>.<record>` where the owner writes `<record>`; the
//! request is then handled as the owner's own, under the owner's licence, once the agent's place on the desk is checked
//! (`stand_in`). An agent cannot delete a company or change who is on the desk, and a viewer changes nothing.
//!
//! Accounts-table layout, beside `corestake`'s:
//!   `USERLR#<owner>`   `AGENT#<agent>`   who is on the owner's desk (`Agent`)
//!   `USERLR#<owner>`   `QUEUE#<record>`  the record's open requests, as the app last saved them
//!   `LRDESK#<agent>`   `D#<owner>`       a desk the agent is on (`Place`)
//!   `LRJOIN#<hash>`    `C`               an invitation, good once (`Join`)

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::corestake::{ROOT, bad, hash, in_pk, line, pk};
use crate::routes::{internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Expect, Req, Resp, Store};

pub const AGENTS_MAX: usize = 50;
pub const JOIN_DAYS: i64 = 14;
/// Open requests kept for the queue from one record.
pub const QUEUE_MAX: usize = 1_000;
const QUEUE_MAX_BYTES: usize = 300 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Agent,
    Viewer,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Agent {
    id: String,
    email: String,
    role: Role,
    joined: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Place {
    owner: String,
    tenant: String,
    desk: String,
    role: Role,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Join {
    owner: String,
    tenant: String,
    desk: String,
    role: Role,
    expires: i64,
}

pub(crate) fn desk_pk(agent: &str) -> String {
    format!("LRDESK#{agent}")
}
pub(crate) fn join_pk(code: &str) -> String {
    format!("LRJOIN#{}", hash(code))
}
fn read<T: for<'a> Deserialize<'a>>(j: &str) -> Result<T, String> {
    serde_json::from_str(j).map_err(|e| e.to_string())
}
fn write<T: Serialize>(x: &T) -> Result<String, String> {
    serde_json::to_string(x).map_err(|e| e.to_string())
}

/// A request for a record on someone else's desk becomes the owner's own request for it, or is refused.
pub async fn stand_in<S: Store>(store: &S, mut req: Req) -> Result<Req, Resp> {
    let Some(rest) = req
        .path
        .strip_prefix(ROOT)
        .and_then(|r| r.strip_prefix('/'))
    else {
        return Ok(req);
    };
    let (id, tail) = match rest.split_once('/') {
        Some((a, b)) => (a, Some(b.to_string())),
        None => (rest, None),
    };
    let Some((owner, book)) = id
        .split_once('.')
        .map(|(o, b)| (o.to_string(), b.to_string()))
    else {
        return Ok(req);
    };
    let Some(caller) = &req.caller else {
        return Err(refused(401, "signed_out", "Sign in first."));
    };
    let no = || refused(404, "not_found", "No such company record.");
    // The desk itself and the queue are asked for in one's own name only.
    if !safe_id(&owner)
        || !safe_id(&book)
        || !safe_id(&caller.user_id)
        || book == "desk"
        || book == "queue"
    {
        return Err(no());
    }
    let found = store
        .doc(&desk_pk(&caller.user_id), &format!("D#{owner}"))
        .await
        .map_err(internal)?;
    let Some((j, _)) = found else {
        return Err(no());
    };
    let p: Place = read(&j).map_err(internal)?;
    let whole = tail
        .as_deref()
        .unwrap_or_default()
        .trim_matches('/')
        .is_empty();
    if p.role == Role::Viewer && req.method != "GET" {
        return Err(refused(
            403,
            "viewer",
            "You can look at this company, not change it. Ask the desk's owner for more.",
        ));
    }
    if req.method == "DELETE" && whole {
        return Err(refused(
            403,
            "not_owner",
            "Only the desk's owner can delete a company.",
        ));
    }
    req.path = match &tail {
        Some(t) => format!("{ROOT}/{book}/{t}"),
        None => format!("{ROOT}/{book}"),
    };
    req.caller = Some(Caller {
        user_id: owner,
        tenant_id: p.tenant,
        email: caller.email.clone(),
    });
    Ok(req)
}

/// Everyone whose records this person can open: (owner, desk name, may change).
pub(crate) async fn desks<S: Store>(
    store: &S,
    user: &str,
) -> Result<Vec<(String, String, bool)>, String> {
    let mut out = Vec::new();
    for (_, j, _) in store.docs(&desk_pk(user), "D#").await? {
        let p: Place = read(&j)?;
        out.push((p.owner, p.desk, p.role == Role::Agent));
    }
    Ok(out)
}

/// Keeps a record's open requests where the queue can list them without opening the record.
pub(crate) async fn set_queue<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    rows: &[Value],
) -> Result<(), String> {
    let mut rows: Vec<&Value> = rows.iter().take(QUEUE_MAX).collect();
    let mut j = write(&rows)?;
    while j.len() > QUEUE_MAX_BYTES {
        rows.truncate(rows.len() / 2);
        j = write(&rows)?;
    }
    let k = format!("QUEUE#{book}");
    // Written after the save it goes with; the next save puts right a write that was beaten to it.
    let (ver, expect) = match store.doc(&pk(user), &k).await? {
        Some((had, _)) if had == j => return Ok(()),
        Some((_, v)) => (v + 1, Expect::Version(v)),
        None => (1, Expect::Absent),
    };
    store.put_doc(&pk(user), &k, &j, ver, expect).await?;
    Ok(())
}

/// Every open request of one person's records, with what has just come in and no app has taken in yet.
pub(crate) async fn queue_of<S: Store>(
    store: &S,
    user: &str,
    books: &[(String, String)],
) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for (id, name) in books {
        let rows: Vec<Value> = match store.doc(&pk(user), &format!("QUEUE#{id}")).await? {
            Some((j, _)) => read(&j)?,
            None => Vec::new(),
        };
        let mut waiting = Vec::new();
        for (_, j, _) in store.docs(&in_pk(user, id), "E#").await? {
            let e: Value = read(&j)?;
            if e["do"] == "submit" {
                waiting.push(json!({ "id": e["request"], "service": e["service"], "holder": e["holder"], "at": e["at"] }));
            }
        }
        out.push(json!({ "id": id, "name": name, "rows": rows, "waiting": waiting }));
    }
    Ok(out)
}

/// `/v1/corestake/desk`: who is on this person's desk, invitations, and taking one up.
pub(crate) async fn route<S: Store>(store: &S, caller: &Caller, req: &Req) -> Result<Resp, String> {
    let me = caller.user_id.as_str();
    if req.method == "GET" {
        let mut agents: Vec<Agent> = Vec::new();
        for (_, j, _) in store.docs(&pk(me), "AGENT#").await? {
            agents.push(read(&j)?);
        }
        let on: Vec<Value> = desks(store, me)
            .await?
            .into_iter()
            .map(|(id, desk, edits)| json!({ "owner": id, "desk": desk, "edits": edits }))
            .collect();
        return Ok(resp(200, json!({ "agents": agents, "desks": on })));
    }
    #[derive(Deserialize)]
    #[serde(tag = "do", rename_all = "lowercase")]
    enum Do {
        Invite { role: Role, desk: String },
        Join { code: String },
        Role { agent: String, role: Role },
        Remove { agent: String },
        Leave { owner: String },
    }
    let Ok(d) = serde_json::from_slice::<Do>(&req.body) else {
        return Ok(bad("That could not be read."));
    };
    match d {
        Do::Invite { role, desk } => {
            let desk = line(&desk, 100);
            if desk.is_empty() {
                return Ok(bad("Give your desk a name."));
            }
            if store.docs(&pk(me), "AGENT#").await?.len() >= AGENTS_MAX {
                return Ok(refused(429, "too_many", "A desk can have up to 50 agents."));
            }
            let code = uuid::Uuid::new_v4().simple().to_string();
            let j = Join {
                owner: me.into(),
                tenant: caller.tenant_id.clone(),
                desk,
                role,
                expires: req.now_s + JOIN_DAYS * 86_400,
            };
            store
                .put_doc(&join_pk(&code), "C", &write(&j)?, 1, Expect::Absent)
                .await?;
            Ok(resp(200, json!({ "code": code, "days": JOIN_DAYS })))
        }
        Do::Join { code } => {
            let gone = || {
                Ok(refused(
                    404,
                    "no_invite",
                    "That invitation has been used or has run out. Ask for a new one.",
                ))
            };
            let Some((j, _)) = store.doc(&join_pk(&code), "C").await? else {
                return gone();
            };
            let i: Join = read(&j)?;
            if i.expires < req.now_s {
                return gone();
            }
            if i.owner == me {
                return Ok(bad("This is your own desk. Send the link to your agent."));
            }
            // Used up first, so it cannot let two people in.
            store.delete_doc(&join_pk(&code), "C").await?;
            seat(store, caller, &i, req.now_s).await?;
            Ok(resp(200, json!({ "desk": i.desk })))
        }
        Do::Role { agent, role } => {
            let k = format!("AGENT#{agent}");
            let (Some((a, av)), Some((p, pv))) = (
                store.doc(&pk(me), &k).await?,
                store.doc(&desk_pk(&agent), &format!("D#{me}")).await?,
            ) else {
                return Ok(refused(404, "not_found", "They are not on your desk."));
            };
            let a = Agent {
                role,
                ..read::<Agent>(&a)?
            };
            let p = Place {
                role,
                ..read::<Place>(&p)?
            };
            let done = store
                .put_doc(
                    &desk_pk(&agent),
                    &format!("D#{me}"),
                    &write(&p)?,
                    pv + 1,
                    Expect::Version(pv),
                )
                .await?
                && store
                    .put_doc(&pk(me), &k, &write(&a)?, av + 1, Expect::Version(av))
                    .await?;
            Ok(if done {
                resp(200, json!({ "ok": true }))
            } else {
                refused(409, "changed", "Try that once more.")
            })
        }
        Do::Remove { agent } => {
            store
                .delete_doc(&desk_pk(&agent), &format!("D#{me}"))
                .await?;
            store.delete_doc(&pk(me), &format!("AGENT#{agent}")).await?;
            Ok(resp(200, json!({ "ok": true })))
        }
        Do::Leave { owner } => {
            store
                .delete_doc(&desk_pk(me), &format!("D#{owner}"))
                .await?;
            store
                .delete_doc(&pk(&owner), &format!("AGENT#{me}"))
                .await?;
            Ok(resp(200, json!({ "ok": true })))
        }
    }
}
async fn seat<S: Store>(store: &S, caller: &Caller, i: &Join, now_s: i64) -> Result<(), String> {
    let me = &caller.user_id;
    let a = Agent {
        id: me.clone(),
        email: caller.email.clone().unwrap_or_default(),
        role: i.role,
        joined: now_s,
    };
    let p = Place {
        owner: i.owner.clone(),
        tenant: i.tenant.clone(),
        desk: i.desk.clone(),
        role: i.role,
    };
    for (pk, sk, j) in [
        (pk(&i.owner), format!("AGENT#{me}"), write(&a)?),
        (desk_pk(me), format!("D#{}", i.owner), write(&p)?),
    ] {
        store.delete_doc(&pk, &sk).await?;
        store.put_doc(&pk, &sk, &j, 1, Expect::Absent).await?;
    }
    Ok(())
}
/// Takes a person off every desk and everyone off theirs, before their records are erased.
pub(crate) async fn erase<S: Store>(store: &S, user: &str) -> Result<(), String> {
    for (_, j, _) in store.docs(&pk(user), "AGENT#").await? {
        let a: Agent = read(&j)?;
        store
            .delete_doc(&desk_pk(&a.id), &format!("D#{user}"))
            .await?;
    }
    for (owner, _, _) in desks(store, user).await? {
        store
            .delete_doc(&desk_pk(user), &format!("D#{owner}"))
            .await?;
        store
            .delete_doc(&pk(&owner), &format!("AGENT#{user}"))
            .await?;
    }
    Ok(())
}
