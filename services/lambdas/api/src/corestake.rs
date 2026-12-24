//! Corestake: a company's ownership record kept on the server, email to its holders, and each holder's own page.
//!
//! A record is saved whole, like a project: one JSON object in the uploads bucket under
//! `projects/users/<user>/corestake-<id>/`, its details in the accounts table. Two things are checked on every save. It
//! must start from the version on the server, so two computers cannot overwrite each other; and its ledger must begin
//! with exactly the entries already saved, so history can be added to but never rewritten.
//!
//! A holder has no AIsopach account. Their page opens with a long random token that is emailed to them, of which only the
//! hash is kept, or by signing in with their email and a code (`keystone`), when the company gave them a login.
//! What the page shows (`packet`) is made by the company's app and holds only that holder's own figures. What a holder
//! does there (reads, confirms, votes, writes) waits in an inbox until the company's app takes it into the record.
//!
//! Accounts-table layout, JSON in `Data`, version in `Ver`. No new AWS resource is needed.
//!   `USERLR#<user>`          `BOOK#<book>`            a record's details (`Saved`)
//!   `USERLR#<user>`          `DAY#<yyyy-mm-dd>`       emails sent that day
//!   `USERLR#<user>`          `SENT#<message>#<holder>` an email sent, so a retry never sends it twice
//!   `LRHOLD#<user>#<book>`   `H#<holder>`             a holder's page (`Hold`)
//!   `LRPAGE#<token hash>`    `PAGE`                   which page a token opens (`Page`)
//!   `USERLR#<user>`          `FILE#<book>#<file>`     a document's size and name (`keystone`)
//!   `LRIN#<user>#<book>`     `E#<time>-<random>`      what holders did, waiting

use std::future::Future;

use account::{Product, lead};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::access::is_email;
use crate::feedback::new_id;
use crate::routes::{entitlement, internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Config, Expect, Objects, Req, Resp, Store, is_admin};

pub const ROOT: &str = "/v1/corestake";
/// The one open route: a holder's page. Everything it needs, the token too, is in the body, so nothing reaches a log.
pub const HOLDER_PATH: &str = "/v1/holder";

/// A request reaches Lambda in one piece of at most 6 MB.
pub const BOOK_MAX_BYTES: usize = 5 * 1024 * 1024;
pub const BOOKS_PER_USER: usize = 50;
/// Saves kept per record; older objects are deleted.
pub const KEEP: usize = 20;
pub const PACKET_MAX_BYTES: usize = 200 * 1024;
/// Emails in one request, few enough to finish inside the API's 30 seconds.
pub const BATCH: usize = 20;
pub const EMAILS_PER_DAY: u32 = 1_000;
pub const EMAILS_PER_DAY_TRIAL: u32 = 25;
const SUBJECT_MAX: usize = 200;
const TEXT_MAX: usize = 20_000;
/// A link in an email works for this long; every email carries a new one.
pub const PAGE_DAYS: i64 = 180;
const LINKS_PER_HOLDER: usize = 12;
/// What one holder can do in a day.
pub const ACTS_PER_DAY: u32 = 200;
const INBOX_PAGE: usize = 500;

/// Sends one plain-text email to a holder, under the company's name.
pub trait HolderMail {
    fn send_to(
        &self,
        from_name: &str,
        to: &str,
        reply_to: &str,
        subject: &str,
        text: &str,
    ) -> impl Future<Output = Result<(), String>> + Send;
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Saved {
    id: String,
    pub(crate) name: String,
    version: u64,
    #[serde(default)]
    key: String,
    /// Ledger entries saved, and the seal of the last one.
    entries: usize,
    head: String,
    saved_at: i64,
    #[serde(default)]
    pub(crate) deleted: bool,
    #[serde(default)]
    history: Vec<String>,
}
fn shown(s: &Saved) -> Value {
    json!({ "id": s.id, "name": s.name, "version": s.version, "entries": s.entries, "savedAt": s.saved_at, "deleted": s.deleted })
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Hold {
    pub(crate) packet: Value,
    /// The address they sign in with; empty: they have no login.
    pub(crate) login: String,
    /// Hashes of the links that open it, oldest first.
    links: Vec<String>,
    day: String,
    acts: u32,
    opened: String,
    /// The holder's own answers, shown back to them until the company's app has taken them in.
    votes: serde_json::Map<String, Value>,
    acks: Vec<String>,
    wrote: Vec<Value>,
    /// Requests they made, shown as received until the company's app lists them.
    asked: Vec<Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Page {
    pub(crate) user: String,
    pub(crate) book: String,
    pub(crate) holder: String,
    #[serde(default)]
    pub(crate) expires: i64,
}

pub(crate) fn pk(user: &str) -> String {
    format!("USERLR#{user}")
}
pub(crate) fn hold_pk(user: &str, book: &str) -> String {
    format!("LRHOLD#{user}#{book}")
}
pub(crate) fn in_pk(user: &str, book: &str) -> String {
    format!("LRIN#{user}#{book}")
}
pub(crate) fn page_pk(hash: &str) -> String {
    format!("LRPAGE#{hash}")
}
pub(crate) fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub(crate) fn line(s: &str, max: usize) -> String {
    let s: String = s
        .chars()
        .take(max)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    s.trim().to_string()
}
pub(crate) fn words(s: &str, max: usize) -> String {
    let s: String = s
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(max)
        .collect();
    s.trim().to_string()
}
pub(crate) fn bad(m: &str) -> Resp {
    refused(400, "bad_request", m)
}
pub(crate) fn missing() -> Resp {
    refused(404, "not_found", "No such company record.")
}

pub(crate) async fn saved<S: Store>(
    store: &S,
    user: &str,
    id: &str,
) -> Result<Option<Saved>, String> {
    if !safe_id(id) {
        return Ok(None);
    }
    match store.doc(&pk(user), &format!("BOOK#{id}")).await? {
        Some((j, _)) => serde_json::from_str(&j)
            .map(Some)
            .map_err(|e| format!("{user}/{id}: {e}")),
        None => Ok(None),
    }
}
async fn put_saved<S: Store>(
    store: &S,
    user: &str,
    s: &Saved,
    expect: Expect,
) -> Result<bool, String> {
    let j = serde_json::to_string(s).map_err(|e| e.to_string())?;
    store
        .put_doc(&pk(user), &format!("BOOK#{}", s.id), &j, s.version, expect)
        .await
}

/// Paths that look at the lock themselves: an agent whose own account is locked still works on other people's desks.
pub(crate) fn own_lock(path: &str) -> bool {
    matches!(path, ROOT | "/v1/corestake/queue" | "/v1/corestake/desk")
}

/// `/v1/corestake` and everything under it but `/send`. Locked accounts were refused before this.
pub async fn route<S: Store + Sync, O: Objects + Sync>(
    cfg: &Config,
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Resp {
    run(cfg, store, objects, caller, req, path)
        .await
        .unwrap_or_else(internal)
}

async fn run<S: Store + Sync, O: Objects + Sync>(
    cfg: &Config,
    store: &S,
    objects: &O,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Result<Resp, String> {
    let me = caller.user_id.as_str();
    if !safe_id(me) {
        return Ok(bad("This account cannot save company records."));
    }
    let rest = path.trim_start_matches(ROOT).trim_matches('/');
    let parts: Vec<&str> = rest.split('/').filter(|p| !p.is_empty()).collect();
    match (req.method.as_str(), parts.as_slice()) {
        (_, ["desk"]) => crate::desk::route(store, caller, req).await,
        ("GET", [] | ["queue"]) => {
            let desks = crate::desk::desks(store, me).await?;
            // A locked account may still work on the desks it was invited to, under their licences.
            let shut = crate::trial::shut(cfg, store, caller, req, Product::Corestake)
                .await
                .err();
            if desks.is_empty()
                && let Some(r) = shut
            {
                return Ok(r);
            }
            let mut all: Vec<(String, String, bool)> = desks;
            if shut.is_none() {
                all.insert(0, (String::new(), String::new(), true));
            }
            let mut out = Vec::new();
            for (owner, desk, edits) in all {
                let user = if owner.is_empty() { me } else { &owner };
                let mut books = Vec::new();
                for (_, j, _) in store.docs(&pk(user), "BOOK#").await? {
                    match serde_json::from_str::<Saved>(&j) {
                        Ok(s) => books.push(s),
                        Err(e) => eprintln!("company record skipped: {e}"),
                    }
                }
                let rows = if parts.is_empty() {
                    books.iter().map(shown).collect()
                } else {
                    let live: Vec<_> = books
                        .into_iter()
                        .filter(|s| !s.deleted)
                        .map(|s| (s.id, s.name))
                        .collect();
                    crate::desk::queue_of(store, user, &live).await?
                };
                for mut x in rows {
                    if !owner.is_empty() {
                        x["owner"] = json!(owner);
                        x["desk"] = json!(desk);
                        x["edits"] = json!(edits);
                    }
                    out.push(x);
                }
            }
            Ok(resp(200, json!({ "books": out })))
        }
        ("GET", [id]) => {
            let Some(s) = saved(store, me, id).await?.filter(|s| !s.deleted) else {
                return Ok(missing());
            };
            let Some(b) = objects.get(&s.key, BOOK_MAX_BYTES as u64).await? else {
                return Err(format!("{me}/{id}: {} is gone", s.key));
            };
            let book: Value = serde_json::from_slice(&b).map_err(|e| e.to_string())?;
            Ok(resp(200, json!({ "book": book, "version": s.version })))
        }
        ("POST", [id]) => {
            // Saving is part of a licence, or its days to renew; locked accounts never get here.
            save(store, objects, me, req, id).await
        }
        ("DELETE", [id]) => {
            let Some(mut s) = saved(store, me, id).await?.filter(|s| !s.deleted) else {
                return Ok(missing());
            };
            let was = s.version;
            s.version += 1;
            s.deleted = true;
            s.saved_at = req.now_s;
            if !put_saved(store, me, &s, Expect::Version(was)).await? {
                return Ok(changed());
            }
            close_pages(store, me, id).await?;
            crate::keystone::close_rooms(store, me, id).await?;
            crate::signing::close(store, me, id, "S#").await?;
            store.delete_doc(&pk(me), &format!("QUEUE#{id}")).await?;
            Ok(resp(200, json!({ "deleted": id })))
        }
        ("GET", [id, "inbox"]) => {
            let Some(s) = saved(store, me, id).await? else {
                return Ok(missing());
            };
            let mut events = Vec::new();
            for (k, j, _) in store.docs(&in_pk(me, id), "E#").await? {
                if events.len() >= INBOX_PAGE {
                    break;
                }
                let mut v: Value = serde_json::from_str(&j).map_err(|e| e.to_string())?;
                v["id"] = json!(k.trim_start_matches("E#"));
                events.push(v);
            }
            Ok(resp(200, json!({ "events": events, "version": s.version })))
        }
        // The app has taken these in and saved: they need not wait here any longer.
        ("POST", [id, "inbox"]) => {
            #[derive(Deserialize)]
            struct Done {
                done: Vec<String>,
            }
            let Ok(d) = serde_json::from_slice::<Done>(&req.body) else {
                return Ok(bad("Say which were taken in."));
            };
            if !safe_id(id) || d.done.len() > INBOX_PAGE || !d.done.iter().all(|x| safe_id(x)) {
                return Ok(bad("Say which were taken in."));
            }
            for x in &d.done {
                store.delete_doc(&in_pk(me, id), &format!("E#{x}")).await?;
            }
            Ok(resp(200, json!({ "done": d.done.len() })))
        }
        // New figures for holders who already have a page.
        ("POST", [id, "pages"]) => {
            #[derive(Deserialize)]
            struct One {
                holder: String,
                packet: Value,
                /// Given: they sign in with this address. Empty: their login ends. Left out: as it was.
                login: Option<String>,
            }
            #[derive(Deserialize)]
            struct Pages {
                pages: Vec<One>,
            }
            if let Err(r) = entitlement(cfg, store, caller, &req.today, Product::Corestake).await? {
                return Ok(refused(402, r.code, &r.message));
            }
            let Ok(p) = serde_json::from_slice::<Pages>(&req.body) else {
                return Ok(bad("Send the pages."));
            };
            if saved(store, me, id).await?.is_none_or(|s| s.deleted) {
                return Ok(missing());
            }
            let mut n = 0;
            for x in p.pages.iter().take(200) {
                if !safe_id(&x.holder) || x.packet.to_string().len() > PACKET_MAX_BYTES {
                    return Ok(bad("One of these pages is too large."));
                }
                if x.login
                    .as_ref()
                    .is_some_and(|l| !l.is_empty() && !is_email(l))
                {
                    return Ok(bad("One of these holders has no working email address."));
                }
                let k = format!("H#{}", x.holder);
                let gives = x.login.as_ref().is_some_and(|l| !l.is_empty());
                if gives || store.doc(&hold_pk(me, id), &k).await?.is_some() {
                    if let Some(l) = &x.login {
                        crate::keystone::set_login(store, me, id, &x.holder, l).await?;
                    }
                    change(store, me, id, &x.holder, |h| h.packet = x.packet.clone()).await?;
                    n += 1;
                }
            }
            Ok(resp(200, json!({ "updated": n })))
        }
        // Ends every link one holder has.
        ("POST", [id, "revoke"]) => {
            #[derive(Deserialize)]
            struct Who {
                holder: String,
            }
            let Ok(w) = serde_json::from_slice::<Who>(&req.body) else {
                return Ok(bad("Say which holder."));
            };
            if !safe_id(id) || !safe_id(&w.holder) {
                return Ok(bad("Say which holder."));
            }
            let k = format!("H#{}", w.holder);
            if let Some((j, _)) = store.doc(&hold_pk(me, id), &k).await? {
                let h: Hold = serde_json::from_str(&j).map_err(|e| e.to_string())?;
                for l in &h.links {
                    store.delete_doc(&page_pk(l), "PAGE").await?;
                }
                crate::keystone::set_login(store, me, id, &w.holder, "").await?;
                store.delete_doc(&hold_pk(me, id), &k).await?;
            }
            Ok(resp(200, json!({ "ok": true })))
        }
        ("POST", [id, "rooms" | "files"]) | ("GET" | "DELETE", [id, "files", _]) => {
            if req.method == "POST"
                && let Err(r) =
                    entitlement(cfg, store, caller, &req.today, Product::Corestake).await?
            {
                return Ok(refused(402, r.code, &r.message));
            }
            if saved(store, me, id).await?.is_none_or(|s| s.deleted) {
                return Ok(missing());
            }
            crate::keystone::owner(store, objects, me, id, req, &parts[1..]).await
        }
        _ => Ok(refused(404, "not_found", "No such route.")),
    }
}

fn changed() -> Resp {
    refused(
        409,
        "changed",
        "This company was changed on another computer since you opened it. Open the newest copy, then make your change again.",
    )
}

async fn save<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    me: &str,
    req: &Req,
    id: &str,
) -> Result<Resp, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Save {
        base_version: u64,
        book: Value,
        /// Its open requests, for the back office queue.
        #[serde(default)]
        queue: Vec<Value>,
    }
    if !safe_id(id) {
        return Ok(bad("That is not a company record's id."));
    }
    if req.body.len() > BOOK_MAX_BYTES {
        return Ok(refused(
            413,
            "too_large",
            "This company record is over 5 MB, too large to save on the server. Download its record package to keep it.",
        ));
    }
    let Ok(s) = serde_json::from_slice::<Save>(&req.body) else {
        return Ok(bad("Send the company record."));
    };
    let name = line(s.book["company"]["name"].as_str().unwrap_or_default(), 200);
    let Some(entries) = s.book["entries"].as_array() else {
        return Ok(bad("Send the company record with its ledger."));
    };
    if s.book["id"].as_str() != Some(id) || name.is_empty() {
        return Ok(bad("Send the company record with its id and name."));
    }
    let seal = |i: usize| entries[i]["hash"].as_str().unwrap_or_default().to_string();
    // Every entry names the one before it.
    for i in 1..entries.len() {
        if entries[i]["prev"].as_str() != entries[i - 1]["hash"].as_str() {
            return Ok(broken());
        }
    }
    let old = saved(store, me, id).await?;
    if old.as_ref().is_some_and(|o| o.deleted) {
        return Ok(refused(410, "deleted", "This company was deleted."));
    }
    match &old {
        Some(o) => {
            if o.version != s.base_version {
                return Ok(changed());
            }
            if entries.len() < o.entries || (o.entries > 0 && seal(o.entries - 1) != o.head) {
                return Ok(broken());
            }
        }
        None => {
            if s.base_version != 0 {
                return Ok(changed());
            }
            if store.docs(&pk(me), "BOOK#").await?.len() >= BOOKS_PER_USER {
                return Ok(refused(
                    429,
                    "too_many",
                    "Delete a company record to save another.",
                ));
            }
        }
    }
    let version = s.base_version + 1;
    let key = format!(
        "projects/users/{me}/corestake-{id}/v{version}-{}.json",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );
    objects.put(&key, s.book.to_string().into_bytes()).await?;
    let mut history: Vec<String> = old
        .iter()
        .flat_map(|o| std::iter::once(o.key.clone()).chain(o.history.clone()))
        .collect();
    let drop = history.split_off(history.len().min(KEEP - 1));
    let next = Saved {
        id: id.to_string(),
        name,
        version,
        key: key.clone(),
        entries: entries.len(),
        head: entries.len().checked_sub(1).map(seal).unwrap_or_default(),
        saved_at: req.now_s,
        deleted: false,
        history,
    };
    let expect = match &old {
        Some(o) => Expect::Version(o.version),
        None => Expect::Absent,
    };
    if !put_saved(store, me, &next, expect).await? {
        objects.delete(&key).await?;
        return Ok(changed());
    }
    // The save is done; the queue is put right by the next one if this fails.
    if let Err(e) = crate::desk::set_queue(store, me, id, &s.queue).await {
        eprintln!("queue not kept: {e}");
    }
    for k in drop {
        // The save is done; an old copy left behind harms nothing.
        if let Err(e) = objects.delete(&k).await {
            eprintln!("old save not deleted: {e}");
        }
    }
    Ok(resp(200, shown(&next)))
}
fn broken() -> Resp {
    refused(
        409,
        "ledger_changed",
        "The ledger entries already saved do not match these. Entries can be added or voided, never changed or removed. Open the newest copy.",
    )
}

/// Changes a holder's page, trying again when something else changed it in between.
pub(crate) async fn change<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    holder: &str,
    f: impl Fn(&mut Hold),
) -> Result<Hold, String> {
    let (p, k) = (hold_pk(user, book), format!("H#{holder}"));
    for _ in 0..8 {
        let (mut h, ver) = match store.doc(&p, &k).await? {
            Some((j, v)) => (
                serde_json::from_str::<Hold>(&j).map_err(|e| e.to_string())?,
                v,
            ),
            None => (Hold::default(), 0),
        };
        f(&mut h);
        let j = serde_json::to_string(&h).map_err(|e| e.to_string())?;
        let expect = if ver == 0 {
            Expect::Absent
        } else {
            Expect::Version(ver)
        };
        if store.put_doc(&p, &k, &j, ver + 1, expect).await? {
            return Ok(h);
        }
    }
    Err(format!("{p}/{k} kept changing"))
}

async fn close_pages<S: Store>(store: &S, user: &str, book: &str) -> Result<(), String> {
    for (k, j, _) in store.docs(&hold_pk(user, book), "H#").await? {
        if let Ok(h) = serde_json::from_str::<Hold>(&j) {
            for l in &h.links {
                store.delete_doc(&page_pk(l), "PAGE").await?;
            }
            crate::keystone::set_login(store, user, book, k.trim_start_matches("H#"), "").await?;
        }
        store.delete_doc(&hold_pk(user, book), &k).await?;
    }
    Ok(())
}

/// Erases every company record a person has, with its holders' pages and waiting answers. Returns how many there were.
pub async fn erase_all<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    user: &str,
) -> Result<usize, String> {
    let mut n = 0;
    crate::desk::erase(store, user).await?;
    for (k, j, _) in store.docs(&pk(user), "").await? {
        if k.starts_with("BOOK#") {
            let s: Saved = serde_json::from_str(&j).map_err(|e| format!("{user}/{k}: {e}"))?;
            close_pages(store, user, &s.id).await?;
            crate::keystone::close_rooms(store, user, &s.id).await?;
            crate::signing::close(store, user, &s.id, "S#").await?;
            crate::keystone::erase_files(store, objects, user, &s.id).await?;
            for (e, _, _) in store.docs(&in_pk(user, &s.id), "E#").await? {
                store.delete_doc(&in_pk(user, &s.id), &e).await?;
            }
            for key in std::iter::once(&s.key).chain(&s.history) {
                if key.starts_with(&format!("projects/users/{user}/corestake-")) {
                    objects.delete(key).await?;
                }
            }
            n += 1;
        }
        // Its files' own entries went with it.
        if !k.starts_with("FILE#") {
            store.delete_doc(&pk(user), &k).await?;
        }
    }
    Ok(n)
}

// ---------- email ----------

/// `/v1/corestake/<book>/send`, the id when the path is one.
pub fn send_path(path: &str) -> Option<&str> {
    path.trim_end_matches('/')
        .strip_prefix(ROOT)?
        .strip_prefix('/')?
        .strip_suffix("/send")
        .filter(|id| safe_id(id))
}

/// `/v1/corestake/<book>/invite`, the id when the path is one.
pub fn invite_path(path: &str) -> Option<&str> {
    path.trim_end_matches('/')
        .strip_prefix(ROOT)?
        .strip_prefix('/')?
        .strip_suffix("/invite")
        .filter(|id| safe_id(id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Batch {
    /// The message's id: with the holder's, it makes each email go once.
    message: String,
    reply_to: String,
    emails: Vec<Email>,
}
#[derive(Deserialize)]
struct Email {
    holder: String,
    to: String,
    subject: String,
    text: String,
    packet: Value,
}

/// Sends up to `BATCH` holders their email, each with a new link to their own page.
pub async fn send<S: Store + Sync, M: HolderMail + Sync>(
    cfg: &Config,
    store: &S,
    mail: &M,
    req: &Req,
    book: &str,
) -> Resp {
    let Some(caller) = &req.caller else {
        return refused(401, "signed_out", "Sign in first.");
    };
    if let Err(r) = crate::trial::shut(cfg, store, caller, req, Product::Corestake).await {
        return r;
    }
    send_all(cfg, store, mail, caller, req, book)
        .await
        .unwrap_or_else(internal)
}

async fn send_all<S: Store + Sync, M: HolderMail + Sync>(
    cfg: &Config,
    store: &S,
    mail: &M,
    caller: &Caller,
    req: &Req,
    book: &str,
) -> Result<Resp, String> {
    if let Err(r) = entitlement(cfg, store, caller, &req.today, Product::Corestake).await? {
        return Ok(refused(402, r.code, &r.message));
    }
    let me = caller.user_id.as_str();
    if !safe_id(me) {
        return Ok(bad("This account cannot send messages."));
    }
    let Some(s) = saved(store, me, book).await?.filter(|s| !s.deleted) else {
        return Ok(missing());
    };
    let Ok(b) = serde_json::from_slice::<Batch>(&req.body) else {
        return Ok(bad("Send the message and who it goes to."));
    };
    if !safe_id(&b.message) || b.emails.is_empty() || b.emails.len() > BATCH {
        return Ok(bad("Send between 1 and 20 emails at a time."));
    }
    if !is_email(&b.reply_to) {
        return Ok(bad("Give the company a reply address."));
    }
    // Checked before anything is counted or sent, so a mistake stops the whole batch.
    for e in &b.emails {
        if !safe_id(&e.holder) || !is_email(&e.to) {
            return Ok(bad("One of these holders has no working email address."));
        }
        if line(&e.subject, SUBJECT_MAX).is_empty() || e.text.chars().count() > TEXT_MAX {
            return Ok(bad(
                "Check the subject, and keep the message under 20,000 characters.",
            ));
        }
        if e.packet.to_string().len() > PACKET_MAX_BYTES {
            return Ok(bad("One holder's page is too large to send."));
        }
    }
    let cap = daily(cfg, store, caller, &req.today).await?;
    if !count(store, me, &req.today, b.emails.len() as u32, cap).await? {
        return Ok(refused(
            429,
            "too_many",
            &format!("This account can send {cap} emails a day. The rest can go tomorrow."),
        ));
    }
    let mut out = Vec::new();
    for e in &b.emails {
        let sent = format!("SENT#{}#{}", b.message, e.holder);
        let stamp = json!({ "at": req.now_s }).to_string();
        // Claimed first: if this request is repeated, nobody gets the same email twice.
        if !store
            .put_doc(&pk(me), &sent, &stamp, 1, Expect::Absent)
            .await?
        {
            out.push(json!({ "holder": e.holder, "sent": true }));
            continue;
        }
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let h = hash(&token);
        let page = json!(Page {
            user: me.to_string(),
            book: book.to_string(),
            holder: e.holder.clone(),
            expires: req.now_s + PAGE_DAYS * 86_400,
        });
        store
            .put_doc(&page_pk(&h), "PAGE", &page.to_string(), 1, Expect::Absent)
            .await?;
        let hold = change(store, me, book, &e.holder, |x| {
            x.packet = e.packet.clone();
            x.links.push(h.clone());
        })
        .await?;
        if hold.links.len() > LINKS_PER_HOLDER {
            for old in &hold.links[..hold.links.len() - LINKS_PER_HOLDER] {
                store.delete_doc(&page_pk(old), "PAGE").await?;
            }
            change(store, me, book, &e.holder, |x| {
                let cut = x.links.len().saturating_sub(LINKS_PER_HOLDER);
                x.links.drain(..cut);
            })
            .await?;
        }
        let text = format!(
            "{}\n\nYour page:\n{}/holder#{token}\n\n--\n{} sent this because you are on its ownership record. The message is the \
             company's own; AIsopach delivers it. To answer, reply to this email or use your page. Keep the link to \
             yourself: anyone who has it can see your holding and vote for you.\n",
            words(&e.text, TEXT_MAX),
            cfg.app_url.trim_end_matches('/'),
            s.name,
        );
        match mail
            .send_to(
                &s.name,
                &e.to,
                &b.reply_to,
                &line(&e.subject, SUBJECT_MAX),
                &text,
            )
            .await
        {
            Ok(()) => out.push(json!({ "holder": e.holder, "sent": true })),
            Err(why) => {
                eprintln!("holder email not sent: {why}");
                // Not sent, so it may be tried again.
                store.delete_doc(&pk(me), &sent).await?;
                store.delete_doc(&page_pk(&h), "PAGE").await?;
                out.push(json!({ "holder": e.holder, "sent": false }));
            }
        }
    }
    Ok(resp(200, json!({ "emails": out })))
}

/// Emails this account can send in a day.
pub(crate) async fn daily<S: Store>(
    cfg: &Config,
    store: &S,
    caller: &Caller,
    today: &str,
) -> Result<u32, String> {
    let trial = !is_admin(cfg, caller)
        && lead(
            &store.licences_of(&caller.tenant_id).await?,
            today,
            1,
            Some(Product::Corestake),
        )
        .is_some_and(|l| l.is_trial());
    Ok(if trial {
        EMAILS_PER_DAY_TRIAL
    } else {
        EMAILS_PER_DAY
    })
}

/// Books `n` emails against today's allowance; false when they would pass it.
pub(crate) async fn count<S: Store>(
    store: &S,
    user: &str,
    today: &str,
    n: u32,
    cap: u32,
) -> Result<bool, String> {
    let k = format!("DAY#{today}");
    for _ in 0..8 {
        let (had, ver) = match store.doc(&pk(user), &k).await? {
            Some((j, v)) => (j.parse::<u32>().map_err(|e| e.to_string())?, v),
            None => (0, 0),
        };
        if had + n > cap {
            return Ok(false);
        }
        let expect = if ver == 0 {
            Expect::Absent
        } else {
            Expect::Version(ver)
        };
        if store
            .put_doc(&pk(user), &k, &(had + n).to_string(), ver + 1, expect)
            .await?
        {
            return Ok(true);
        }
    }
    Err("the day's email count kept changing".into())
}

// ---------- a holder's page ----------

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
enum Act {
    View,
    /// They received and read a message.
    Ack {
        message: String,
    },
    Vote {
        meeting: String,
        choices: serde_json::Map<String, Value>,
    },
    /// A question.
    Write {
        kind: String,
        text: String,
    },
    /// New contact details, for the company to accept.
    Details {
        text: String,
    },
    /// Yes or no to notices by email.
    Consent {
        yes: bool,
    },
    /// Opens a document the company put on their page.
    Doc {
        document: String,
    },
    /// Asks where to send one file that goes with a request.
    Upload {
        name: String,
        #[serde(default)]
        kind: String,
        bytes: u64,
    },
    /// Asks the company for a transfer or a change. Nothing on the record moves until the company acts on it.
    Submit {
        service: String,
        fields: serde_json::Map<String, Value>,
        #[serde(default)]
        files: Vec<Paper>,
    },
    /// Adds words or files to a request made before.
    Reply {
        request: String,
        #[serde(default)]
        text: String,
        #[serde(default)]
        files: Vec<Paper>,
    },
}

/// A file sent with a request, and which of the papers asked for it is.
#[derive(Serialize, Deserialize)]
struct Paper {
    id: String,
    paper: String,
}
const PAPERS_MAX: usize = 20;
const FIELDS_MAX: usize = 30;

/// `POST /v1/holder`, open: the token in the body is the only key, a link's or a sign-in's (`keystone`).
pub async fn holder<S: Store + Sync, O: Objects + Sync, M: HolderMail + Sync>(
    cfg: &Config,
    store: &S,
    objects: &O,
    mail: &M,
    req: &Req,
) -> Resp {
    enter(cfg, store, objects, mail, req)
        .await
        .unwrap_or_else(internal)
}

pub(crate) fn closed() -> Resp {
    refused(
        404,
        "closed",
        "This link no longer works. Use the link in the newest email from the company, or ask the company for one.",
    )
}

async fn enter<S: Store + Sync, O: Objects + Sync, M: HolderMail + Sync>(
    cfg: &Config,
    store: &S,
    objects: &O,
    mail: &M,
    req: &Req,
) -> Result<Resp, String> {
    let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
        return Ok(closed());
    };
    if let Some(r) = crate::keystone::door(cfg, store, mail, req, &v).await? {
        return Ok(r);
    }
    if let Some(r) = crate::signing::door(store, req, &v).await? {
        return Ok(r);
    }
    let token = v["token"].as_str().unwrap_or_default();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(closed());
    }
    let Some((j, _)) = store.doc(&page_pk(&hash(token)), "PAGE").await? else {
        return crate::keystone::signed_in(store, objects, req, &v, &hash(token)).await;
    };
    let p: Page = serde_json::from_str(&j).map_err(|e| e.to_string())?;
    if p.expires < req.now_s {
        return Ok(closed());
    }
    act(store, objects, req, &p, &v).await
}

/// One thing a holder does on one page.
pub(crate) async fn act<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    req: &Req,
    p: &Page,
    v: &Value,
) -> Result<Resp, String> {
    let Some((j, _)) = store
        .doc(&hold_pk(&p.user, &p.book), &format!("H#{}", p.holder))
        .await?
    else {
        return Ok(closed());
    };
    let h: Hold = serde_json::from_str(&j).map_err(|e| e.to_string())?;
    let Ok(a) = serde_json::from_value::<Act>(v.clone()) else {
        return Ok(bad("That could not be read."));
    };
    let has = |list: &str, id: &str| {
        h.packet[list]
            .as_array()
            .and_then(|l| l.iter().find(|x| x["id"].as_str() == Some(id)))
            .cloned()
    };
    let spent = if h.day == req.today { h.acts } else { 0 };
    let much = || {
        refused(
            429,
            "too_many",
            "That is a lot for one day. Write to the company directly, or come back tomorrow.",
        )
    };
    if let Act::Upload { name, kind, bytes } = &a {
        if spent >= ACTS_PER_DAY {
            return Ok(much());
        }
        let id = format!("u-{}", uuid::Uuid::new_v4().simple());
        let r = crate::keystone::take_file(
            store,
            objects,
            &p.user,
            &p.book,
            crate::keystone::NewFile {
                id: id.clone(),
                name: name.clone(),
                kind: kind.clone(),
                bytes: *bytes,
                from: p.holder.clone(),
            },
            req.now_s,
        )
        .await?;
        if r.status != 200 {
            return Ok(r);
        }
        change(store, &p.user, &p.book, &p.holder, |h| {
            if h.day != req.today {
                h.day = req.today.clone();
                h.acts = 0;
            }
            h.acts += 1;
        })
        .await?;
        return Ok(resp(200, json!({ "id": id, "url": r.body["url"] })));
    }
    let mut url_out = None;
    // What goes to the company, if anything.
    let event = match &a {
        Act::View if h.opened == req.today => None,
        Act::View => Some(json!({ "do": "open" })),
        Act::Ack { message } => {
            if has("messages", message).is_none() {
                return Ok(bad("That message is not on your page."));
            }
            Some(json!({ "do": "ack", "message": message }))
        }
        Act::Vote { meeting, choices } => {
            let Some(m) = has("ballots", meeting) else {
                return Ok(bad("Voting on this has closed."));
            };
            if m["closes"].as_str().unwrap_or_default() < req.today.as_str() {
                return Ok(bad("Voting on this has closed."));
            }
            let asked: Vec<&str> = m["proposals"]
                .as_array()
                .map(|l| l.iter().filter_map(|x| x["id"].as_str()).collect())
                .unwrap_or_default();
            let good = choices.len() == asked.len()
                && choices.iter().all(|(k, c)| {
                    asked.contains(&k.as_str())
                        && matches!(c.as_str(), Some("for" | "against" | "abstain"))
                });
            if !good {
                return Ok(bad("Answer every item."));
            }
            Some(json!({ "do": "vote", "meeting": meeting, "choices": choices }))
        }
        Act::Write { kind, text } => {
            let text = words(text, 4_000);
            if text.is_empty() || !safe_id(kind) {
                return Ok(bad("Write your question first."));
            }
            Some(json!({ "do": "write", "kind": kind, "text": text }))
        }
        Act::Details { text } => {
            let text = words(text, 1_000);
            if text.is_empty() {
                return Ok(bad("Write what has changed."));
            }
            Some(json!({ "do": "details", "text": text }))
        }
        Act::Consent { yes } => Some(json!({ "do": "consent", "yes": yes })),
        Act::Doc { document } => {
            let Some(d) = has("documents", document) else {
                return Ok(bad("That document is not on your page."));
            };
            let Some(url) =
                crate::keystone::file_url(store, objects, &p.user, &p.book, document, true).await?
            else {
                return Ok(bad(
                    "That document is no longer kept here. Ask the company for it.",
                ));
            };
            url_out = Some(url);
            Some(json!({ "do": "doc", "document": d["id"] }))
        }
        Act::Upload { .. } => None,
        Act::Submit {
            service,
            fields,
            files,
        } => {
            if !safe_id(service) || fields.len() > FIELDS_MAX {
                return Ok(bad("That request could not be read."));
            }
            let mut clean = serde_json::Map::new();
            for (k, x) in fields {
                let (true, Some(x)) = (safe_id(k), x.as_str()) else {
                    return Ok(bad("That request could not be read."));
                };
                clean.insert(k.clone(), json!(words(x, 2_000)));
            }
            let Some(files) = papers(store, p, files).await? else {
                return Ok(bad("One of the files did not arrive. Add it again."));
            };
            let id = format!("r-{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
            Some(
                json!({ "do": "submit", "request": id, "service": service, "fields": clean, "files": files }),
            )
        }
        Act::Reply {
            request,
            text,
            files,
        } => {
            let known = has("requests", request).is_some()
                || h.asked.iter().any(|x| x["id"] == json!(request));
            let text = words(text, 4_000);
            if !known || (text.is_empty() && files.is_empty()) {
                return Ok(bad("Write something, or add a file."));
            }
            let Some(files) = papers(store, p, files).await? else {
                return Ok(bad("One of the files did not arrive. Add it again."));
            };
            Some(json!({ "do": "reply", "request": request, "text": text, "files": files }))
        }
    };
    let Some(mut event) = event else {
        return Ok(resp(200, seen(&h)));
    };
    if spent >= ACTS_PER_DAY {
        return Ok(much());
    }
    event["holder"] = json!(p.holder);
    event["at"] = json!(req.now_s);
    let id = new_id(req.now_s, &uuid::Uuid::new_v4().simple().to_string());
    // Kept for the company before the holder is told it is.
    store
        .put_doc(
            &in_pk(&p.user, &p.book),
            &format!("E#{id}"),
            &event.to_string(),
            1,
            Expect::Absent,
        )
        .await?;
    let h = change(store, &p.user, &p.book, &p.holder, |h| {
        if h.day != req.today {
            h.day = req.today.clone();
            h.acts = 0;
        }
        h.acts += 1;
        match &a {
            Act::View => h.opened = req.today.clone(),
            Act::Ack { message } => {
                if !h.acks.contains(message) {
                    h.acks.push(message.clone());
                }
            }
            Act::Vote { meeting, choices } => {
                h.votes.insert(meeting.clone(), json!(choices));
            }
            Act::Write { .. } | Act::Details { .. } => {
                h.wrote
                    .push(json!({ "at": req.now_s, "text": event["text"] }));
                let cut = h.wrote.len().saturating_sub(20);
                h.wrote.drain(..cut);
            }
            Act::Consent { yes } => h.packet["emailOk"] = json!(yes),
            Act::Submit { service, .. } => {
                h.asked
                    .push(json!({ "id": event["request"], "at": req.now_s, "service": service }));
                let cut = h.asked.len().saturating_sub(40);
                h.asked.drain(..cut);
            }
            Act::Doc { .. } | Act::Upload { .. } | Act::Reply { .. } => {}
        }
    })
    .await?;
    let mut out = seen(&h);
    if let Some(u) = url_out {
        out["url"] = json!(u);
    }
    Ok(resp(200, out))
}
/// The files, when every one was sent by this holder; their names come from what is stored.
async fn papers<S: Store>(
    store: &S,
    p: &Page,
    files: &[Paper],
) -> Result<Option<Vec<Value>>, String> {
    if files.len() > PAPERS_MAX {
        return Ok(None);
    }
    let mut out = Vec::new();
    for f in files {
        let Some(k) = crate::keystone::sent_by(store, &p.user, &p.book, &f.id, &p.holder).await?
        else {
            return Ok(None);
        };
        let mut k = k;
        k["paper"] = json!(line(&f.paper, 100));
        out.push(k);
    }
    Ok(Some(out))
}
pub(crate) fn seen(h: &Hold) -> Value {
    json!({ "page": h.packet, "votes": h.votes, "acks": h.acks, "wrote": h.wrote, "asked": h.asked })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_records_send_path_is_one() {
        assert_eq!(send_path("/v1/corestake/lr-1/send"), Some("lr-1"));
        assert_eq!(send_path("/v1/corestake/lr-1/send/"), Some("lr-1"));
        for p in [
            "/v1/corestake/send",
            "/v1/corestake/a/b/send",
            "/v1/corestake/lr-1",
            "/v1/corestakes/a/send",
        ] {
            assert_eq!(send_path(p), None, "{p}");
        }
    }
}
