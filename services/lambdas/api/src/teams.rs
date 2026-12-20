//! Teams: people who work on the same projects. A team has an owner, editors and viewers; the owner invites by a
//! code. A shared project is a whole book saved as one JSON object in the uploads bucket under `projects/` (the
//! 30-day expiry there covers only `tenants/`), with its name, version and who saved it in the accounts table. Saves
//! are versioned: a save names the version it started from and is refused when someone saved since, so nobody's
//! work is overwritten without seeing it. No new AWS resource is needed.
//!
//! Accounts-table layout (partition `TenantId`, sort `Key`, JSON in `Data`, version in `Ver`):
//! `TEAM#<team>`: `META`, `MEMBER#<user>`, `PROJ#<project>`; `USERTEAMS#<user>`: `TEAM#<team>`; `INVITES`: `CODE#<code>`.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::routes::{internal, refused, resp};
use crate::{Caller, Expect, Objects, Req, Resp, Store};

pub const NAME_MAX: usize = 80;
pub const PROJECT_MAX_BYTES: u64 = 50 * 1024 * 1024;
pub const INVITE_DAYS: i64 = 14;
pub const TEAMS_PER_USER: usize = 20;
pub const MEMBERS_MAX: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Editor,
    Owner,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub created_by: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub user_id: String,
    #[serde(default)]
    pub email: Option<String>,
    pub role: Role,
    pub joined_at: i64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub code: String,
    pub team_id: String,
    pub team_name: String,
    pub role: Role,
    pub expires_at: i64,
    pub created_by: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shared {
    pub id: String,
    pub name: String,
    pub version: u64,
    pub key: String,
    pub bytes: u64,
    pub wells: u32,
    pub saved_at: i64,
    pub saved_by: String,
    #[serde(default)]
    pub saved_by_email: Option<String>,
}

fn team_pk(t: &str) -> String {
    format!("TEAM#{t}")
}
fn user_pk(u: &str) -> String {
    format!("USERTEAMS#{u}")
}
const INVITES: &str = "INVITES";

/// Ids from the client are short, plain and safe to put in a key.
pub fn safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}
fn clean_name(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty() && t.chars().count() <= NAME_MAX && !t.chars().any(char::is_control))
        .then(|| t.to_string())
}
/// An invite code people can read out: no 0/O or 1/I/L.
pub fn invite_code(rand: &[u8]) -> String {
    const ALPHA: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    rand.iter()
        .copied()
        .take(10)
        .map(|b| ALPHA[usize::from(b) % ALPHA.len()] as char)
        .collect()
}

async fn get<S: Store, T: for<'de> Deserialize<'de>>(
    store: &S,
    pk: &str,
    sk: &str,
) -> Result<Option<(T, u64)>, String> {
    match store.doc(pk, sk).await? {
        Some((json, ver)) => serde_json::from_str(&json)
            .map(|v| Some((v, ver)))
            .map_err(|e| format!("{pk}/{sk}: {e}")),
        None => Ok(None),
    }
}
async fn put<S: Store, T: Serialize>(
    store: &S,
    pk: &str,
    sk: &str,
    v: &T,
    ver: u64,
    expect: Expect,
) -> Result<bool, String> {
    let json = serde_json::to_string(v).map_err(|e| e.to_string())?;
    store.put_doc(pk, sk, &json, ver, expect).await
}
async fn list<S: Store, T: for<'de> Deserialize<'de>>(
    store: &S,
    pk: &str,
    prefix: &str,
) -> Result<Vec<T>, String> {
    let mut out = Vec::new();
    for (_, json, _) in store.docs(pk, prefix).await? {
        match serde_json::from_str(&json) {
            Ok(v) => out.push(v),
            Err(e) => eprintln!("{pk} item skipped: {e}"),
        }
    }
    Ok(out)
}
async fn role_of<S: Store>(store: &S, team: &str, user: &str) -> Result<Option<Role>, String> {
    Ok(
        get::<S, Member>(store, &team_pk(team), &format!("MEMBER#{user}"))
            .await?
            .map(|(m, _)| m.role),
    )
}

#[derive(Deserialize)]
struct NewTeam {
    name: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewInvite {
    role: Role,
}
#[derive(Deserialize)]
struct Join {
    code: String,
}
#[derive(Deserialize)]
struct SetRole {
    role: Role,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveStart {
    bytes: u64,
    /// The version this save started from; 0 for a project new to the team.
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

/// The caller's email: the token's when it has one, otherwise their sign-in profile's. A lookup that fails names
/// nobody; it never fails the request.
async fn email_for<S: Store>(store: &S, caller: &Caller) -> Option<String> {
    match &caller.email {
        Some(e) => Some(e.clone()),
        None => store.email_of(&caller.user_id).await.ok().flatten(),
    }
}

/// A person's email from their sign-in profile, looked up once per request.
async fn known_email<S: Store>(
    store: &S,
    seen: &mut std::collections::HashMap<String, Option<String>>,
    user: &str,
) -> Option<String> {
    if let Some(e) = seen.get(user) {
        return e.clone();
    }
    let e = store.email_of(user).await.ok().flatten();
    seen.insert(user.to_string(), e.clone());
    e
}

async fn run<S: Store + Sync, O: Objects + Sync>(
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Result<Resp, String> {
    let me = caller.user_id.as_str();
    let rest = path.trim_start_matches("/v1/teams").trim_start_matches('/');
    let parts: Vec<&str> = if rest.is_empty() {
        vec![]
    } else {
        rest.split('/').collect()
    };
    let m = req.method.as_str();
    let body = |code: &str| refused(400, "bad_request", code);
    match (m, parts.as_slice()) {
        ("GET", []) => {
            let mine: Vec<Team> = list(store, &user_pk(me), "TEAM#").await?;
            let mut out = Vec::new();
            let mut emails = std::collections::HashMap::new();
            for t in mine {
                let pk = team_pk(&t.id);
                let Some(role) = role_of(store, &t.id, me).await? else {
                    continue;
                };
                let mut members: Vec<Member> = list(store, &pk, "MEMBER#").await?;
                let mut projects: Vec<Shared> = list(store, &pk, "PROJ#").await?;
                // Records written before emails were looked up have none: fill them from the sign-in profile.
                for m in members.iter_mut().filter(|m| m.email.is_none()) {
                    m.email = known_email(store, &mut emails, &m.user_id).await;
                }
                for p in projects.iter_mut().filter(|p| p.saved_by_email.is_none()) {
                    p.saved_by_email = known_email(store, &mut emails, &p.saved_by).await;
                }
                out.push(
                    json!({ "team": t, "role": role, "members": members, "projects": projects }),
                );
            }
            Ok(resp(200, json!({ "teams": out })))
        }
        ("POST", []) => {
            let Ok(n) = serde_json::from_slice::<NewTeam>(&req.body) else {
                return Ok(body("Give the team a name."));
            };
            let Some(name) = clean_name(&n.name) else {
                return Ok(body("A team name is 1 to 80 characters."));
            };
            if store.docs(&user_pk(me), "TEAM#").await?.len() >= TEAMS_PER_USER {
                return Ok(refused(
                    429,
                    "too_many",
                    "You are in as many teams as one person can be.",
                ));
            }
            let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
            let t = Team {
                id: id.clone(),
                name,
                created_at: req.now_s,
                created_by: me.to_string(),
            };
            let pk = team_pk(&id);
            put(store, &pk, "META", &t, 1, Expect::Absent).await?;
            let mem = Member {
                user_id: me.to_string(),
                email: email_for(store, caller).await,
                role: Role::Owner,
                joined_at: req.now_s,
            };
            put(store, &pk, &format!("MEMBER#{me}"), &mem, 1, Expect::Any).await?;
            put(
                store,
                &user_pk(me),
                &format!("TEAM#{id}"),
                &t,
                1,
                Expect::Any,
            )
            .await?;
            Ok(resp(201, json!({ "team": t, "role": Role::Owner })))
        }
        ("POST", ["join"]) => {
            let Ok(j) = serde_json::from_slice::<Join>(&req.body) else {
                return Ok(body("Type the invite code."));
            };
            let code = j.code.trim().to_uppercase();
            let not_found = refused(
                404,
                "not_found",
                "That invite code is not right, or it has been used or has run out.",
            );
            if !safe_id(&code) {
                return Ok(not_found);
            }
            let Some((inv, _)) = get::<S, Invite>(store, INVITES, &format!("CODE#{code}")).await?
            else {
                return Ok(not_found);
            };
            if inv.expires_at < req.now_s {
                return Ok(not_found);
            }
            let pk = team_pk(&inv.team_id);
            let Some((t, _)) = get::<S, Team>(store, &pk, "META").await? else {
                return Ok(not_found);
            };
            if let Some(r) = role_of(store, &t.id, me).await? {
                return Ok(resp(200, json!({ "team": t, "role": r })));
            }
            if store.docs(&pk, "MEMBER#").await?.len() >= MEMBERS_MAX {
                return Ok(refused(409, "team_full", "This team is full."));
            }
            // One code, one person: it is spent before the member is added, so two people cannot both use it.
            if !store.delete_doc(INVITES, &format!("CODE#{code}")).await? {
                return Ok(not_found);
            }
            let mem = Member {
                user_id: me.to_string(),
                email: email_for(store, caller).await,
                role: inv.role.min(Role::Editor),
                joined_at: req.now_s,
            };
            put(store, &pk, &format!("MEMBER#{me}"), &mem, 1, Expect::Any).await?;
            put(
                store,
                &user_pk(me),
                &format!("TEAM#{}", t.id),
                &t,
                1,
                Expect::Any,
            )
            .await?;
            Ok(resp(200, json!({ "team": t, "role": mem.role })))
        }
        (_, [team, tail @ ..]) => {
            if !safe_id(team) {
                return Ok(refused(404, "not_found", "No such team."));
            }
            let Some(role) = role_of(store, team, me).await? else {
                return Ok(refused(
                    404,
                    "not_found",
                    "No such team, or you are not in it.",
                ));
            };
            let pk = team_pk(team);
            match (m, tail) {
                ("POST", ["invites"]) => {
                    if role != Role::Owner {
                        return Ok(refused(
                            403,
                            "forbidden",
                            "Only the team's owner can invite people.",
                        ));
                    }
                    let Ok(n) = serde_json::from_slice::<NewInvite>(&req.body) else {
                        return Ok(body("Say what role the person gets."));
                    };
                    let Some((t, _)) = get::<S, Team>(store, &pk, "META").await? else {
                        return Ok(refused(404, "not_found", "No such team."));
                    };
                    let code = invite_code(uuid::Uuid::new_v4().as_bytes());
                    let inv = Invite {
                        code: code.clone(),
                        team_id: t.id.clone(),
                        team_name: t.name.clone(),
                        role: n.role.min(Role::Editor),
                        expires_at: req.now_s + INVITE_DAYS * 86_400,
                        created_by: me.to_string(),
                    };
                    put(
                        store,
                        INVITES,
                        &format!("CODE#{code}"),
                        &inv,
                        1,
                        Expect::Absent,
                    )
                    .await?;
                    Ok(resp(201, json!({ "invite": inv })))
                }
                ("POST", ["members", who]) | ("DELETE", ["members", who]) => {
                    // "me" names the caller, so the app can leave a team without knowing its own id.
                    let user: &str = if *who == "me" { me } else { who };
                    let leaving = user == me;
                    if role != Role::Owner && !(leaving && m == "DELETE") {
                        return Ok(refused(
                            403,
                            "forbidden",
                            "Only the team's owner can change who is in it.",
                        ));
                    }
                    let sk = format!("MEMBER#{user}");
                    let Some((mut mem, ver)) = get::<S, Member>(store, &pk, &sk).await? else {
                        return Ok(refused(404, "not_found", "That person is not in the team."));
                    };
                    let members: Vec<Member> = list(store, &pk, "MEMBER#").await?;
                    let owners = members.iter().filter(|x| x.role == Role::Owner).count();
                    let losing_owner = mem.role == Role::Owner
                        && (m == "DELETE"
                            || serde_json::from_slice::<SetRole>(&req.body)
                                .is_ok_and(|r| r.role != Role::Owner));
                    if losing_owner && owners <= 1 {
                        return Ok(refused(
                            409,
                            "last_owner",
                            "A team needs an owner. Make someone else an owner first.",
                        ));
                    }
                    if m == "DELETE" {
                        store.delete_doc(&pk, &sk).await?;
                        store
                            .delete_doc(&user_pk(user), &format!("TEAM#{team}"))
                            .await?;
                        return Ok(resp(200, json!({ "removed": user })));
                    }
                    let Ok(r) = serde_json::from_slice::<SetRole>(&req.body) else {
                        return Ok(body("Say the role."));
                    };
                    mem.role = r.role;
                    put(store, &pk, &sk, &mem, ver + 1, Expect::Version(ver)).await?;
                    Ok(resp(200, json!({ "member": mem })))
                }
                ("GET", ["projects"]) => {
                    let projects: Vec<Shared> = list(store, &pk, "PROJ#").await?;
                    Ok(resp(200, json!({ "projects": projects })))
                }
                ("GET", ["projects", p]) => {
                    if !safe_id(p) {
                        return Ok(refused(404, "not_found", "No such project."));
                    }
                    let Some((s, _)) = get::<S, Shared>(store, &pk, &format!("PROJ#{p}")).await?
                    else {
                        return Ok(refused(404, "not_found", "No such project in this team."));
                    };
                    let url = objects.presign_get(&s.key).await?;
                    Ok(resp(200, json!({ "project": s, "url": url })))
                }
                ("POST", ["projects", p, "upload"]) => {
                    if role == Role::Viewer {
                        return Ok(refused(
                            403,
                            "forbidden",
                            "Viewers can open the team's projects but not save them.",
                        ));
                    }
                    let Ok(s) = serde_json::from_slice::<SaveStart>(&req.body) else {
                        return Ok(body("Say the size and the version it started from."));
                    };
                    if !safe_id(p) || s.bytes == 0 || s.bytes > PROJECT_MAX_BYTES {
                        return Ok(refused(
                            413,
                            "too_large",
                            "A shared project can be up to 50 MB.",
                        ));
                    }
                    let now = get::<S, Shared>(store, &pk, &format!("PROJ#{p}"))
                        .await?
                        .map_or(0, |(x, _)| x.version);
                    if now != s.base_version {
                        return conflict(store, &pk, p).await;
                    }
                    let key = format!(
                        "projects/{team}/{p}/v{}-{}.json",
                        s.base_version + 1,
                        &uuid::Uuid::new_v4().simple().to_string()[..8]
                    );
                    let url = objects.presign_put(&key, s.bytes).await?;
                    Ok(resp(200, json!({ "url": url, "key": key })))
                }
                ("POST", ["projects", p, "commit"]) => {
                    if role == Role::Viewer {
                        return Ok(refused(
                            403,
                            "forbidden",
                            "Viewers can open the team's projects but not save them.",
                        ));
                    }
                    let Ok(c) = serde_json::from_slice::<SaveCommit>(&req.body) else {
                        return Ok(body("Send what was saved."));
                    };
                    let want = format!("projects/{team}/{p}/v{}-", c.base_version + 1);
                    let Some(name) = clean_name(&c.name) else {
                        return Ok(body("A project name is 1 to 80 characters."));
                    };
                    if !safe_id(p) || !c.key.starts_with(&want) || c.key.contains("..") {
                        return Ok(body("That save does not belong to this project."));
                    }
                    let s = Shared {
                        id: (*p).to_string(),
                        name,
                        version: c.base_version + 1,
                        key: c.key,
                        bytes: c.bytes,
                        wells: c.wells,
                        saved_at: req.now_s,
                        saved_by: me.to_string(),
                        saved_by_email: email_for(store, caller).await,
                    };
                    let expect = if c.base_version == 0 {
                        Expect::Absent
                    } else {
                        Expect::Version(c.base_version)
                    };
                    if !put(store, &pk, &format!("PROJ#{p}"), &s, s.version, expect).await? {
                        return conflict(store, &pk, p).await;
                    }
                    Ok(resp(200, json!({ "project": s })))
                }
                ("DELETE", ["projects", p]) => {
                    if role != Role::Owner {
                        return Ok(refused(
                            403,
                            "forbidden",
                            "Only the team's owner can take a project out of the team.",
                        ));
                    }
                    store.delete_doc(&pk, &format!("PROJ#{p}")).await?;
                    Ok(resp(200, json!({ "removed": p })))
                }
                _ => Ok(refused(404, "not_found", "Nothing here.")),
            }
        }
        _ => Ok(refused(404, "not_found", "Nothing here.")),
    }
}

async fn conflict<S: Store>(store: &S, pk: &str, p: &str) -> Result<Resp, String> {
    let now = get::<S, Shared>(store, pk, &format!("PROJ#{p}"))
        .await?
        .map(|(x, _)| x);
    Ok(resp(
        409,
        json!({
            "code": "conflict",
            "message": "Someone saved this project since you opened it. Open their version, then make your changes again.",
            "project": now,
        }),
    ))
}
