//! Keystone: a company's documents, its data rooms, and the sign-in that shareholders and data room guests share.
//!
//! Files sit in the uploads bucket under `projects/users/<user>/corestake-<book>/files/<file>`, sent and fetched with
//! short-lived signed links. A shareholder is given a file only when the page the company made for them lists it; a
//! guest, only when their room does and their folders allow it.
//!
//! Signing in takes an email address and a six-digit code sent to it. There is no password and no AIsopach account. One
//! sign-in opens everything companies have shared with that address.
//!
//! Accounts-table layout, beside `corestake`'s. No new AWS resource is needed.
//!   `USERLR#<user>`        `FILE#<book>#<file>`  a stored file (`Kept`)
//!   `LRMAIL#<email hash>`  `P#<key>`             a shareholder's page this address opens (`Page`)
//!   `LRMAIL#<email hash>`  `R#<key>`             a data room this address opens (`Seat`)
//!   `LRMAIL#<email hash>`  `CODE`                the code last sent (`Code`)
//!   `LRSES#<token hash>`   `S`                   a sign-in (`Session`)
//!   `LRROOM#<user>#<book>` `R#<room>`            a room as guests see it (`Room`)
//!   `LRROOM#<user>#<book>` `G#<room>#<guest>`    what a guest has done there (`Visit`)

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use account::Product;

use crate::access::is_email;
use crate::corestake::{
    BATCH, Hold, HolderMail, Page, act, bad, change, closed, count, daily, hash, hold_pk, in_pk,
    line, missing, pk, saved, seen, words,
};
use crate::feedback::new_id;
use crate::routes::{entitlement, internal, refused, resp};
use crate::teams::safe_id;
use crate::{Config, Expect, Objects, Req, Resp, Store};

pub const FILE_MAX_BYTES: u64 = 100 * 1024 * 1024;
/// All of one account's documents together.
pub const FILES_MAX_BYTES: u64 = 5 * 1024 * 1024 * 1024;
/// One file from a shareholder, and all of theirs together.
pub const SENT_MAX_BYTES: u64 = 25 * 1024 * 1024;
pub const SENT_ALL_MAX_BYTES: u64 = 250 * 1024 * 1024;
const FILES_MAX: usize = 3_000;
const ROOM_MAX_BYTES: usize = 300 * 1024;
const ROOMS_MAX: usize = 50;
const GUESTS_MAX: usize = 200;
pub const CODE_MINUTES: i64 = 15;
pub const CODE_TRIES: u32 = 5;
pub const CODES_PER_DAY: u32 = 10;
/// A sign-in lasts this long.
pub const SESSION_DAYS: i64 = 30;
/// What one guest can do in a room in a day: enough to read a large room through.
pub const GUEST_ACTS_PER_DAY: u32 = 1_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Kept {
    name: String,
    kind: String,
    bytes: u64,
    at: i64,
    /// The holder who sent it in; empty: the company stored it.
    #[serde(default)]
    from: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Seat {
    user: String,
    book: String,
    room: String,
    guest: String,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Code {
    hash: String,
    until: i64,
    tries: u32,
    day: String,
    sent: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Session {
    email: String,
    expires: i64,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Guest {
    id: String,
    email: String,
    /// Last day it opens for them; empty: no end.
    until: String,
    download: bool,
    /// Folders they may see; empty: every one.
    folders: Vec<String>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Room {
    id: String,
    name: String,
    company: String,
    welcome: String,
    open: bool,
    /// To accept before anything shows; empty: nothing to accept.
    terms: String,
    documents: Vec<RoomDoc>,
    questions: Vec<Question>,
    guests: Vec<Guest>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct RoomDoc {
    id: String,
    name: String,
    folder: String,
    date: String,
    file: String,
    size: u64,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Question {
    guest: String,
    date: String,
    text: String,
    answer: String,
    everyone: bool,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Visit {
    agreed: String,
    /// The terms they accepted: changed terms are asked for again.
    terms: String,
    day: String,
    acts: u32,
}

pub(crate) fn mail_pk(email: &str) -> String {
    format!("LRMAIL#{}", hash(&address(email)))
}
fn address(email: &str) -> String {
    email.trim().to_ascii_lowercase()
}
pub(crate) fn room_pk(user: &str, book: &str) -> String {
    format!("LRROOM#{user}#{book}")
}
/// What a signed-in person's browser calls a page or room: it says nothing about whose it is.
fn key(parts: &[&str]) -> String {
    hash(&parts.join("#"))[..32].to_string()
}
fn read<T: for<'a> Deserialize<'a>>(j: &str) -> Result<T, String> {
    serde_json::from_str(j).map_err(|e| e.to_string())
}
fn write<T: Serialize>(x: &T) -> Result<String, String> {
    serde_json::to_string(x).map_err(|e| e.to_string())
}
/// Writes a document whatever is there now.
async fn put<S: Store>(store: &S, pk: &str, sk: &str, j: &str) -> Result<(), String> {
    for _ in 0..8 {
        let (ver, expect) = match store.doc(pk, sk).await? {
            Some((had, _)) if had == j => return Ok(()),
            Some((_, v)) => (v + 1, Expect::Version(v)),
            None => (1, Expect::Absent),
        };
        if store.put_doc(pk, sk, j, ver, expect).await? {
            return Ok(());
        }
    }
    Err(format!("{sk} kept changing"))
}

// ---------- shareholders' logins ----------

/// Sets the address a holder signs in with; empty ends their login.
pub(crate) async fn set_login<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    holder: &str,
    email: &str,
) -> Result<(), String> {
    let email = address(email);
    let had = match store
        .doc(&hold_pk(user, book), &format!("H#{holder}"))
        .await?
    {
        Some((j, _)) => read::<Hold>(&j)?.login,
        None => String::new(),
    };
    if had == email {
        return Ok(());
    }
    let sk = format!("P#{}", key(&[user, book, holder]));
    if !had.is_empty() {
        store.delete_doc(&mail_pk(&had), &sk).await?;
    }
    if !email.is_empty() {
        let p = Page {
            user: user.into(),
            book: book.into(),
            holder: holder.into(),
            expires: 0,
        };
        put(store, &mail_pk(&email), &sk, &write(&p)?).await?;
    }
    change(store, user, book, holder, |h| h.login = email.clone()).await?;
    Ok(())
}

// ---------- the company's side: files and rooms ----------

fn file_sk(book: &str, file: &str) -> String {
    format!("FILE#{book}#{file}")
}
fn file_key(user: &str, book: &str, file: &str) -> String {
    format!("projects/users/{user}/corestake-{book}/files/{file}")
}
/// A page made of code is never opened in the browser, only saved.
fn may_show(kind: &str) -> bool {
    matches!(
        kind,
        "application/pdf" | "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "text/plain"
    )
}
/// A short-lived link to one stored file, or None when there is no such file.
pub(crate) async fn file_url<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    user: &str,
    book: &str,
    file: &str,
    save: bool,
) -> Result<Option<String>, String> {
    if !safe_id(file) {
        return Ok(None);
    }
    let Some((j, _)) = store.doc(&pk(user), &file_sk(book, file)).await? else {
        return Ok(None);
    };
    let f: Kept = read(&j)?;
    objects
        .presign_file(
            &file_key(user, book, file),
            &f.name,
            &f.kind,
            !save && may_show(&f.kind),
        )
        .await
        .map(Some)
}

#[derive(Deserialize)]
pub(crate) struct NewFile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: String,
    pub bytes: u64,
    #[serde(skip)]
    pub from: String,
}
/// Books a new file and answers with where to send it.
pub(crate) async fn take_file<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    user: &str,
    book: &str,
    n: NewFile,
    now_s: i64,
) -> Result<Resp, String> {
    let name = line(&n.name, 200);
    if !safe_id(&n.id) || name.is_empty() || n.bytes == 0 {
        return Ok(bad("That file is empty or has no name."));
    }
    let (max, says) = if n.from.is_empty() {
        (FILE_MAX_BYTES, "A file can be up to 100 MB.")
    } else {
        (SENT_MAX_BYTES, "A file can be up to 25 MB.")
    };
    if n.bytes > max {
        return Ok(refused(413, "too_large", says));
    }
    let (mut all, mut files, mut theirs) = (0, 0, 0);
    for (_, j, _) in store.docs(&pk(user), "FILE#").await? {
        let f = read::<Kept>(&j)?;
        all += f.bytes;
        files += 1;
        if !n.from.is_empty() && f.from == n.from {
            theirs += f.bytes;
        }
    }
    if theirs + n.bytes > SENT_ALL_MAX_BYTES && !n.from.is_empty() {
        return Ok(refused(
            413,
            "full",
            "You have sent as much as fits here. Email the rest to the company.",
        ));
    }
    if all + n.bytes > FILES_MAX_BYTES || files >= FILES_MAX {
        return Ok(refused(
            413,
            "full",
            if n.from.is_empty() {
                "Your document storage is full (5 GB or 3,000 files). Delete some to add more."
            } else {
                "The company has no room for more files. Email this one to them."
            },
        ));
    }
    let kind = line(&n.kind, 100);
    let f = Kept {
        name,
        kind: if kind.is_empty() || !kind.is_ascii() {
            "application/octet-stream".into()
        } else {
            kind
        },
        bytes: n.bytes,
        at: now_s,
        from: n.from,
    };
    // A file is never written over: a new version is a new file.
    if !store
        .put_doc(
            &pk(user),
            &file_sk(book, &n.id),
            &write(&f)?,
            1,
            Expect::Absent,
        )
        .await?
    {
        return Ok(refused(409, "exists", "That file is already stored."));
    }
    let url = objects
        .presign_put(&file_key(user, book, &n.id), n.bytes)
        .await?;
    Ok(resp(200, json!({ "url": url })))
}
/// A file this holder sent in, as the company's app is told of it.
pub(crate) async fn sent_by<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    file: &str,
    holder: &str,
) -> Result<Option<Value>, String> {
    if !safe_id(file) {
        return Ok(None);
    }
    let Some((j, _)) = store.doc(&pk(user), &file_sk(book, file)).await? else {
        return Ok(None);
    };
    let f: Kept = read(&j)?;
    Ok((f.from == holder)
        .then(|| json!({ "id": file, "file": f.name, "type": f.kind, "size": f.bytes })))
}

/// `/v1/corestake/<book>/files…` and `/rooms`: the record is there and is the caller's.
pub(crate) async fn owner<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    me: &str,
    book: &str,
    req: &Req,
    rest: &[&str],
) -> Result<Resp, String> {
    match (req.method.as_str(), rest) {
        ("POST", ["files"]) => {
            let Ok(n) = serde_json::from_slice::<NewFile>(&req.body) else {
                return Ok(bad("Say which file."));
            };
            let own = NewFile {
                from: String::new(),
                ..n
            };
            take_file(store, objects, me, book, own, req.now_s).await
        }
        (_, ["files", file]) if !safe_id(file) => Ok(missing()),
        ("GET", ["files", file]) => Ok(
            match file_url(store, objects, me, book, file, false).await? {
                Some(url) => resp(200, json!({ "url": url })),
                None => refused(404, "not_found", "That file is not stored here."),
            },
        ),
        ("DELETE", ["files", file]) => {
            objects.delete(&file_key(me, book, file)).await?;
            store.delete_doc(&pk(me), &file_sk(book, file)).await?;
            Ok(resp(200, json!({ "deleted": file })))
        }
        ("POST", ["rooms"]) => {
            #[derive(Deserialize)]
            struct Rooms {
                rooms: Vec<Room>,
            }
            let Ok(r) = serde_json::from_slice::<Rooms>(&req.body) else {
                return Ok(bad("Send the rooms."));
            };
            if r.rooms.len() > ROOMS_MAX {
                return Ok(bad("A company can have up to 50 data rooms."));
            }
            for x in &r.rooms {
                if !safe_id(&x.id) || x.guests.len() > GUESTS_MAX {
                    return Ok(bad("A data room can have up to 200 guests."));
                }
                if x.guests
                    .iter()
                    .any(|g| !safe_id(&g.id) || !is_email(&g.email))
                {
                    return Ok(bad("One of the guests has no working email address."));
                }
                if write(x)?.len() > ROOM_MAX_BYTES {
                    return Ok(bad("One of these rooms is too large. Split it in two."));
                }
            }
            set_rooms(store, me, book, r.rooms).await?;
            Ok(resp(200, json!({ "ok": true })))
        }
        _ => Ok(refused(404, "not_found", "No such route.")),
    }
}

/// Makes the stored rooms exactly these, and each guest's way in with them.
async fn set_rooms<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    rooms: Vec<Room>,
) -> Result<(), String> {
    let p = room_pk(user, book);
    let seat = |room: &str, g: &Guest| {
        (
            mail_pk(&g.email),
            format!("R#{}", key(&[user, book, room, &g.id])),
        )
    };
    let mut keep = std::collections::BTreeSet::new();
    for r in &rooms {
        for g in &r.guests {
            keep.insert(seat(&r.id, g));
        }
    }
    for (k, j, _) in store.docs(&p, "R#").await? {
        let old: Room = read(&j)?;
        // A guest who is gone loses the way in before anything else changes.
        for g in &old.guests {
            let (m, s) = seat(&old.id, g);
            if !keep.contains(&(m.clone(), s.clone())) {
                store.delete_doc(&m, &s).await?;
            }
        }
        if !rooms.iter().any(|r| r.id == old.id) {
            store.delete_doc(&p, &k).await?;
        }
    }
    for r in &rooms {
        put(store, &p, &format!("R#{}", r.id), &write(r)?).await?;
        for g in &r.guests {
            let (m, s) = seat(&r.id, g);
            let to = Seat {
                user: user.into(),
                book: book.into(),
                room: r.id.clone(),
                guest: g.id.clone(),
            };
            put(store, &m, &s, &write(&to)?).await?;
        }
    }
    Ok(())
}
pub(crate) async fn close_rooms<S: Store>(store: &S, user: &str, book: &str) -> Result<(), String> {
    set_rooms(store, user, book, Vec::new()).await?;
    for (k, _, _) in store.docs(&room_pk(user, book), "G#").await? {
        store.delete_doc(&room_pk(user, book), &k).await?;
    }
    Ok(())
}
pub(crate) async fn erase_files<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    user: &str,
    book: &str,
) -> Result<(), String> {
    let start = format!("FILE#{book}#");
    for (k, _, _) in store.docs(&pk(user), &start).await? {
        objects
            .delete(&file_key(user, book, k.trim_start_matches(&start)))
            .await?;
        store.delete_doc(&pk(user), &k).await?;
    }
    Ok(())
}

// ---------- invitations ----------

/// Emails people who already have a login or a seat in a room how to sign in. Nobody else can be written to this way.
pub async fn invite<S: Store + Sync, M: HolderMail + Sync>(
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
    let go = async {
        #[derive(Deserialize)]
        struct One {
            to: String,
            subject: String,
            text: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Batch {
            reply_to: String,
            emails: Vec<One>,
        }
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
            return Ok(bad("Say who to invite."));
        };
        if b.emails.is_empty() || b.emails.len() > BATCH {
            return Ok(bad("Send between 1 and 20 emails at a time."));
        }
        if !is_email(&b.reply_to) {
            return Ok(bad("Give the company a reply address."));
        }
        for e in &b.emails {
            if !is_email(&e.to) || line(&e.subject, 200).is_empty() || e.text.len() > 20_000 {
                return Ok(bad("Check the address, subject and message."));
            }
            let mut known = false;
            for (_, j, _) in store.docs(&mail_pk(&e.to), "").await? {
                let v: Value = read(&j)?;
                known |= v["user"].as_str() == Some(me) && v["book"].as_str() == Some(book);
            }
            if !known {
                return Ok(bad("One of these people has no login yet."));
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
            let text = format!(
                "{}\n\nSign in:\n{}/holder\n\nUse this email address. A six-digit code is sent to it each time you sign in, so there is no \
                 password to remember.\n\n--\n{} sent this. The message is its own; AIsopach delivers it.\n",
                words(&e.text, 20_000),
                cfg.app_url.trim_end_matches('/'),
                s.name,
            );
            let sent = mail
                .send_to(&s.name, &e.to, &b.reply_to, &line(&e.subject, 200), &text)
                .await;
            if let Err(why) = &sent {
                eprintln!("invitation not sent: {why}");
            }
            out.push(json!({ "to": e.to, "sent": sent.is_ok() }));
        }
        Ok(resp(200, json!({ "emails": out })))
    };
    go.await.unwrap_or_else(internal)
}

// ---------- signing in ----------

/// Asking for a code, and signing in with it. None: the request is something else.
pub(crate) async fn door<S: Store, M: HolderMail>(
    cfg: &Config,
    store: &S,
    mail: &M,
    req: &Req,
    v: &Value,
) -> Result<Option<Resp>, String> {
    let what = v["do"].as_str().unwrap_or_default();
    if what != "code" && what != "signin" {
        return Ok(None);
    }
    let email = address(v["email"].as_str().unwrap_or_default());
    if !is_email(&email) {
        return Ok(Some(bad("Type your email address.")));
    }
    let p = mail_pk(&email);
    if what == "code" {
        // The same answer whoever asks, so nobody can find out who holds shares.
        let said = resp(200, json!({ "ok": true, "minutes": CODE_MINUTES }));
        let ways = store.docs(&p, "P#").await?.len() + store.docs(&p, "R#").await?.len();
        if ways == 0 {
            return Ok(Some(said));
        }
        let (had, ver) = match store.doc(&p, "CODE").await? {
            Some((j, n)) => (read::<Code>(&j)?, n),
            None => (Code::default(), 0),
        };
        let sent = if had.day == req.today { had.sent } else { 0 };
        if sent >= CODES_PER_DAY {
            return Ok(Some(said));
        }
        let code = format!("{:06}", uuid::Uuid::new_v4().as_u128() % 1_000_000);
        let next = Code {
            hash: hash(&format!("{email}#{code}")),
            until: req.now_s + CODE_MINUTES * 60,
            tries: 0,
            day: req.today.clone(),
            sent: sent + 1,
        };
        let expect = if ver == 0 {
            Expect::Absent
        } else {
            Expect::Version(ver)
        };
        if store
            .put_doc(&p, "CODE", &write(&next)?, ver + 1, expect)
            .await?
        {
            let text = format!(
                "Your sign-in code is {code}\n\nIt works for {CODE_MINUTES} minutes, at {}/holder. If you did not ask for it, do nothing: nobody \
                 can sign in without it. Never give it to anyone.\n",
                cfg.app_url.trim_end_matches('/')
            );
            if let Err(why) = mail
                .send_to(
                    "Shareholder sign-in",
                    &email,
                    &email,
                    &format!("{code} is your sign-in code"),
                    &text,
                )
                .await
            {
                eprintln!("sign-in code not sent: {why}");
            }
        }
        return Ok(Some(said));
    }
    let wrong = || {
        Some(refused(
            400,
            "wrong_code",
            "That code is not right, or it has run out. Check it, or ask for a new one.",
        ))
    };
    let typed: String = v["code"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(char::is_ascii_digit)
        .take(7)
        .collect();
    let Some((j, ver)) = store.doc(&p, "CODE").await? else {
        return Ok(wrong());
    };
    let mut c: Code = read(&j)?;
    if c.hash.is_empty() || c.until < req.now_s || c.tries >= CODE_TRIES {
        return Ok(wrong());
    }
    let right = c.hash == hash(&format!("{email}#{typed}"));
    // The try is booked before the answer is given, so guesses cannot run side by side. A code works once.
    c.tries += 1;
    if right {
        c.hash.clear();
    }
    if !store
        .put_doc(&p, "CODE", &write(&c)?, ver + 1, Expect::Version(ver))
        .await?
        || !right
    {
        return Ok(wrong());
    }
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let s = Session {
        email,
        expires: req.now_s + SESSION_DAYS * 86_400,
    };
    store
        .put_doc(
            &format!("LRSES#{}", hash(&token)),
            "S",
            &write(&s)?,
            1,
            Expect::Absent,
        )
        .await?;
    Ok(Some(resp(200, json!({ "token": token }))))
}

/// Everything a signed-in person can do. `page` or `room` says where; neither: the whole dashboard.
pub(crate) async fn signed_in<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    req: &Req,
    v: &Value,
    token_hash: &str,
) -> Result<Resp, String> {
    let ses = format!("LRSES#{token_hash}");
    let Some((j, _)) = store.doc(&ses, "S").await? else {
        return Ok(closed());
    };
    let s: Session = read(&j)?;
    let what = v["do"].as_str().unwrap_or_default();
    if s.expires < req.now_s || what == "signout" {
        store.delete_doc(&ses, "S").await?;
        return Ok(if what == "signout" {
            resp(200, json!({ "ok": true }))
        } else {
            closed()
        });
    }
    let m = mail_pk(&s.email);
    if let Some(k) = v["page"].as_str() {
        let Some((j, _)) = store.doc(&m, &format!("P#{k}")).await? else {
            return Ok(closed());
        };
        return act(store, objects, req, &read(&j)?, v).await;
    }
    if let Some(k) = v["room"].as_str() {
        let Some((j, _)) = store.doc(&m, &format!("R#{k}")).await? else {
            return Ok(shut());
        };
        return in_room(store, objects, req, &read(&j)?, v).await;
    }
    let mut pages = Vec::new();
    for (k, j, _) in store.docs(&m, "P#").await? {
        let p: Page = read(&j)?;
        let h = store
            .doc(&hold_pk(&p.user, &p.book), &format!("H#{}", p.holder))
            .await?;
        if let Some((j, _)) = h {
            let mut x = seen(&read::<Hold>(&j)?);
            x["key"] = json!(k.trim_start_matches("P#"));
            pages.push(x);
        }
    }
    let mut rooms = Vec::new();
    for (k, j, _) in store.docs(&m, "R#").await? {
        let seat: Seat = read(&j)?;
        if let Some((r, g)) = room_of(store, req, &seat).await? {
            let mut x = shown(&r, &g, &visit(store, &seat).await?.0);
            x["key"] = json!(k.trim_start_matches("R#"));
            rooms.push(x);
        }
    }
    Ok(resp(
        200,
        json!({ "email": s.email, "pages": pages, "rooms": rooms }),
    ))
}

// ---------- a guest in a room ----------

fn shut() -> Resp {
    refused(
        404,
        "closed",
        "This data room is not open to you now. Ask the company that invited you.",
    )
}
/// The room and the guest's place in it, while it is open to them.
async fn room_of<S: Store>(
    store: &S,
    req: &Req,
    seat: &Seat,
) -> Result<Option<(Room, Guest)>, String> {
    let Some((j, _)) = store
        .doc(
            &room_pk(&seat.user, &seat.book),
            &format!("R#{}", seat.room),
        )
        .await?
    else {
        return Ok(None);
    };
    let r: Room = read(&j)?;
    let g = r.guests.iter().find(|g| g.id == seat.guest).cloned();
    Ok(
        g.filter(|g| r.open && (g.until.is_empty() || g.until >= req.today))
            .map(|g| (r, g)),
    )
}
async fn visit<S: Store>(store: &S, seat: &Seat) -> Result<(Visit, u64), String> {
    let k = format!("G#{}#{}", seat.room, seat.guest);
    Ok(
        match store.doc(&room_pk(&seat.user, &seat.book), &k).await? {
            Some((j, v)) => (read(&j)?, v),
            None => (Visit::default(), 0),
        },
    )
}
fn agreed(r: &Room, v: &Visit) -> bool {
    r.terms.is_empty() || (!v.agreed.is_empty() && v.terms == hash(&r.terms))
}
fn sees(g: &Guest, d: &RoomDoc) -> bool {
    g.folders.is_empty() || g.folders.contains(&d.folder)
}
/// The room as this guest may see it: until they accept its terms, only its name and the terms.
fn shown(r: &Room, g: &Guest, v: &Visit) -> Value {
    let mut out = json!({ "name": r.name, "company": r.company, "terms": r.terms, "agreed": agreed(r, v), "download": g.download, "until": g.until });
    if agreed(r, v) {
        out["welcome"] = json!(r.welcome);
        out["documents"] = json!(
            r.documents
                .iter()
                .filter(|d| sees(g, d))
                .collect::<Vec<_>>()
        );
        // Another guest's question never says who asked it.
        out["questions"] = json!(r.questions.iter().filter(|q| q.guest == g.id || q.everyone).map(|q| json!({ "date": q.date, "text": q.text, "answer": q.answer, "mine": q.guest == g.id })).collect::<Vec<_>>());
    }
    out
}

async fn in_room<S: Store, O: Objects>(
    store: &S,
    objects: &O,
    req: &Req,
    seat: &Seat,
    v: &Value,
) -> Result<Resp, String> {
    let Some((r, g)) = room_of(store, req, seat).await? else {
        return Ok(shut());
    };
    let (mut was, ver) = visit(store, seat).await?;
    if was.day != req.today {
        was.day = req.today.clone();
        was.acts = 0;
    }
    if was.acts >= GUEST_ACTS_PER_DAY {
        return Ok(refused(
            429,
            "too_many",
            "That is a lot for one day. Come back tomorrow.",
        ));
    }
    was.acts += 1;
    let what = v["do"].as_str().unwrap_or_default();
    let mut url = None;
    let mut text = String::new();
    match what {
        "enter" => {}
        "agree" => {
            was.agreed = req.today.clone();
            was.terms = hash(&r.terms);
        }
        _ if !agreed(&r, &was) => return Ok(bad("Accept the terms first.")),
        "doc" => {
            let id = v["document"].as_str().unwrap_or_default();
            if !r.documents.iter().any(|d| d.id == id && sees(&g, d)) {
                return Ok(bad("That document is not in this room."));
            }
            let save = v["save"].as_bool().unwrap_or(false);
            if save && !g.download {
                return Ok(bad("In this room files can be read, not downloaded."));
            }
            let Some(u) = file_url(store, objects, &seat.user, &seat.book, id, save).await? else {
                return Ok(bad("That document is no longer kept here."));
            };
            url = Some(u);
            text = id.to_string();
        }
        "ask" => {
            text = words(v["text"].as_str().unwrap_or_default(), 4_000);
            if text.is_empty() {
                return Ok(bad("Write your question first."));
            }
        }
        _ => return Ok(bad("That could not be read.")),
    }
    let expect = if ver == 0 {
        Expect::Absent
    } else {
        Expect::Version(ver)
    };
    if !store
        .put_doc(
            &room_pk(&seat.user, &seat.book),
            &format!("G#{}#{}", seat.room, seat.guest),
            &write(&was)?,
            ver + 1,
            expect,
        )
        .await?
    {
        return Ok(refused(409, "busy", "Try that once more."));
    }
    let id = new_id(req.now_s, &uuid::Uuid::new_v4().simple().to_string());
    let event = json!({ "do": what, "room": seat.room, "guest": seat.guest, "what": text, "at": req.now_s });
    store
        .put_doc(
            &in_pk(&seat.user, &seat.book),
            &format!("E#{id}"),
            &event.to_string(),
            1,
            Expect::Absent,
        )
        .await?;
    let mut out = shown(&r, &g, &was);
    if let Some(u) = url {
        out["url"] = json!(u);
    }
    Ok(resp(200, out))
}
