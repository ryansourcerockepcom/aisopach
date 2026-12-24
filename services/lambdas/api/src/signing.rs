//! Signing: a company's resolution or paper, signed by each person from a private link in their email.
//!
//! The wording is sealed when it goes out. The server makes the seal itself, keeps the wording it was made from, and
//! takes a signature only with that seal, so a signature is always for the words the person was shown. The link is
//! random, sent only to the signer's own address, and never shown to the company. What a signer does waits in the
//! company's inbox (`corestake`), with the server's time on it, until the company's app takes it into the record.
//!
//! Table layout, beside `corestake`'s.
//!   `LRSIGN#<user>#<book>`  `S#<paper>#<signer>`  what one person was asked to sign (`Ask`)
//!   `LRPAGE#<token hash>`   `SIGN`                which of those a link opens (`Way`)

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use account::Product;

use crate::access::is_email;
use crate::corestake::{
    BATCH, HolderMail, ROOT, bad, count, daily, hash, in_pk, line, missing, page_pk, saved, words,
};
use crate::feedback::new_id;
use crate::routes::{entitlement, internal, refused, resp};
use crate::teams::safe_id;
use crate::{Config, Expect, Req, Resp, Store};

/// The longest document that can go out for signing.
const TEXT_MAX_BYTES: usize = 200 * 1024;
/// A signing link works for this long, and opens the signed page for as long.
pub const SIGN_DAYS: i64 = 60;
const LINKS_MAX: usize = 10;
/// A drawn signature: strokes, and points in all of them.
const STROKES_MAX: usize = 60;
const POINTS_MAX: usize = 3_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ask {
    company: String,
    reply_to: String,
    title: String,
    text: String,
    seal: String,
    name: String,
    email: String,
    /// The capacity they sign in: "Director", "Stockholder".
    role: String,
    links: Vec<String>,
    #[serde(default)]
    opened: i64,
    #[serde(default)]
    signed: i64,
    #[serde(default)]
    signed_as: String,
    #[serde(default)]
    declined: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Way {
    user: String,
    book: String,
    paper: String,
    signer: String,
    expires: i64,
}

fn sign_pk(user: &str, book: &str) -> String {
    format!("LRSIGN#{user}#{book}")
}
fn read<T: for<'a> Deserialize<'a>>(j: &str) -> Result<T, String> {
    serde_json::from_str(j).map_err(|e| e.to_string())
}
fn write<T: Serialize>(x: &T) -> Result<String, String> {
    serde_json::to_string(x).map_err(|e| e.to_string())
}

/// `/v1/corestake/<book>/sign`, the id when the path is one.
pub fn sign_path(path: &str) -> Option<&str> {
    path.trim_end_matches('/')
        .strip_prefix(ROOT)?
        .strip_prefix('/')?
        .strip_suffix("/sign")
        .filter(|id| safe_id(id))
}

#[derive(Deserialize)]
struct Person {
    id: String,
    name: String,
    email: String,
    role: String,
}
#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
enum Do {
    /// Emails each person their link. Asking again sends a new link to the same document.
    Send {
        paper: String,
        title: String,
        text: String,
        seal: String,
        #[serde(rename = "replyTo")]
        reply_to: String,
        #[serde(default)]
        note: String,
        signers: Vec<Person>,
    },
    /// Ends every link to a document.
    Cancel { paper: String },
}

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
    let go = async {
        if let Err(r) = entitlement(cfg, store, caller, &req.today, Product::Corestake).await? {
            return Ok(refused(402, r.code, &r.message));
        }
        let me = caller.user_id.as_str();
        if !safe_id(me) {
            return Ok(bad("This account cannot send documents."));
        }
        let Some(s) = saved(store, me, book).await?.filter(|s| !s.deleted) else {
            return Ok(missing());
        };
        match serde_json::from_slice::<Do>(&req.body) {
            Err(_) => Ok(bad("Send the document and who signs it.")),
            Ok(Do::Cancel { paper }) => {
                if !safe_id(&paper) {
                    return Ok(bad("Say which document."));
                }
                close(store, me, book, &format!("S#{paper}#")).await?;
                Ok(resp(200, json!({ "ok": true })))
            }
            Ok(Do::Send {
                paper,
                title,
                text,
                seal,
                reply_to,
                note,
                signers,
            }) => {
                let title = line(&title, 200);
                if !safe_id(&paper) || title.is_empty() || text.trim().is_empty() {
                    return Ok(bad("Send the document and who signs it."));
                }
                if text.len() > TEXT_MAX_BYTES {
                    return Ok(bad("This document is too long to sign here."));
                }
                if hash(&text) != seal {
                    return Ok(bad(
                        "The document changed on its way here. Open it again, then send it.",
                    ));
                }
                if signers.is_empty() || signers.len() > BATCH {
                    return Ok(bad("Send to between 1 and 20 people at a time."));
                }
                if !is_email(&reply_to) {
                    return Ok(bad("Give the company a reply address, under Setup."));
                }
                // Checked before anything is counted or sent, so a mistake stops the whole batch.
                for p in &signers {
                    if !safe_id(&p.id) || line(&p.name, 200).is_empty() || !is_email(&p.email) {
                        return Ok(bad(
                            "One of the people signing has no name or no working email address.",
                        ));
                    }
                    let had = store
                        .doc(&sign_pk(me, book), &format!("S#{paper}#{}", p.id))
                        .await?;
                    if let Some((j, _)) = had
                        && read::<Ask>(&j)?.seal != seal
                    {
                        return Ok(refused(
                            409,
                            "changed",
                            "This document went out with other words. Call it back first, then send the new version.",
                        ));
                    }
                }
                let cap = daily(cfg, store, caller, &req.today).await?;
                if !count(store, me, &req.today, signers.len() as u32, cap).await? {
                    return Ok(refused(
                        429,
                        "too_many",
                        &format!(
                            "This account can send {cap} emails a day. The rest can go tomorrow."
                        ),
                    ));
                }
                let mut out = Vec::new();
                for p in &signers {
                    let ask = Ask {
                        company: s.name.clone(),
                        reply_to: reply_to.clone(),
                        title: title.clone(),
                        text: text.clone(),
                        seal: seal.clone(),
                        name: line(&p.name, 200),
                        email: p.email.trim().to_string(),
                        role: line(&p.role, 200),
                        links: Vec::new(),
                        opened: 0,
                        signed: 0,
                        signed_as: String::new(),
                        declined: 0,
                    };
                    let ok = send_one(
                        cfg, store, mail, me, book, &paper, &p.id, ask, &note, req.now_s,
                    )
                    .await?;
                    out.push(json!({ "id": p.id, "sent": ok }));
                }
                Ok(resp(200, json!({ "signers": out })))
            }
        }
    };
    go.await.unwrap_or_else(internal)
}

#[allow(clippy::too_many_arguments)]
async fn send_one<S: Store, M: HolderMail>(
    cfg: &Config,
    store: &S,
    mail: &M,
    me: &str,
    book: &str,
    paper: &str,
    signer: &str,
    ask: Ask,
    note: &str,
    now_s: i64,
) -> Result<bool, String> {
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let h = hash(&token);
    let way = Way {
        user: me.into(),
        book: book.into(),
        paper: paper.into(),
        signer: signer.into(),
        expires: now_s + SIGN_DAYS * 86_400,
    };
    let (pk, sk) = (sign_pk(me, book), format!("S#{paper}#{signer}"));
    let mut dead = Vec::new();
    for tries in 0.. {
        let (mut a, ver) = match store.doc(&pk, &sk).await? {
            Some((j, v)) => (read::<Ask>(&j)?, v),
            None => (ask.clone(), 0),
        };
        if a.signed > 0 {
            // Signed already, so there is nothing to ask for.
            return Ok(true);
        }
        dead.clear();
        if a.email != ask.email {
            // The address was put right: the links sent to the old one stop working.
            dead.append(&mut a.links);
        }
        a.email = ask.email.clone();
        a.name = ask.name.clone();
        a.role = ask.role.clone();
        a.declined = 0;
        a.links.push(h.clone());
        while a.links.len() > LINKS_MAX {
            dead.push(a.links.remove(0));
        }
        let expect = if ver == 0 {
            Expect::Absent
        } else {
            Expect::Version(ver)
        };
        if store
            .put_doc(&pk, &sk, &write(&a)?, ver + 1, expect)
            .await?
        {
            break;
        }
        if tries > 7 {
            return Err(format!("{sk} kept changing"));
        }
    }
    for l in dead {
        store.delete_doc(&page_pk(&l), "SIGN").await?;
    }
    store
        .put_doc(&page_pk(&h), "SIGN", &write(&way)?, 1, Expect::Absent)
        .await?;
    let note = words(note, 4_000);
    let text = format!(
        "{}{}{} asks you to sign: {}\n\nRead it and sign here:\n{}/sign#{token}\n\nThe link works for {SIGN_DAYS} days. It is yours alone: \
         anyone who has it can sign as you, so do not forward it.\n\n--\n{} sent this. The document is its own; AIsopach delivers it. \
         Questions about it go to the company: reply to this email.\n",
        note,
        if note.is_empty() { "" } else { "\n\n" },
        ask.company,
        ask.title,
        cfg.app_url.trim_end_matches('/'),
        ask.company,
    );
    let sent = mail
        .send_to(
            &ask.company,
            &ask.email,
            &ask.reply_to,
            &line(&format!("Please sign: {}", ask.title), 200),
            &text,
        )
        .await;
    if let Err(why) = &sent {
        eprintln!("signing link not sent: {why}");
        store.delete_doc(&page_pk(&h), "SIGN").await?;
    }
    Ok(sent.is_ok())
}

/// Ends the links to some of a company's documents (`S#`: all of them) and forgets what was asked.
pub(crate) async fn close<S: Store>(
    store: &S,
    user: &str,
    book: &str,
    start: &str,
) -> Result<(), String> {
    let pk = sign_pk(user, book);
    for (k, j, _) in store.docs(&pk, start).await? {
        for l in read::<Ask>(&j)?.links {
            store.delete_doc(&page_pk(&l), "SIGN").await?;
        }
        store.delete_doc(&pk, &k).await?;
    }
    Ok(())
}

fn gone() -> Resp {
    refused(
        404,
        "closed",
        "This link no longer works. The company may have changed the document or called it back. Use the newest email, or ask the company.",
    )
}
fn seen(a: &Ask) -> Value {
    json!({ "company": a.company, "replyTo": a.reply_to, "title": a.title, "text": a.text, "seal": a.seal, "name": a.name,
        "role": a.role, "signed": a.signed, "signedAs": a.signed_as, "declined": a.declined })
}

/// What a signer does on the page their link opens. None: the request is something else.
pub(crate) async fn door<S: Store>(
    store: &S,
    req: &Req,
    v: &Value,
) -> Result<Option<Resp>, String> {
    let what = v["do"].as_str().unwrap_or_default();
    if !matches!(what, "paper" | "sign" | "decline") {
        return Ok(None);
    }
    let token = v["token"].as_str().unwrap_or_default();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(Some(gone()));
    }
    let Some((j, _)) = store.doc(&page_pk(&hash(token)), "SIGN").await? else {
        return Ok(Some(gone()));
    };
    let w: Way = read(&j)?;
    let (pk, sk) = (
        sign_pk(&w.user, &w.book),
        format!("S#{}#{}", w.paper, w.signer),
    );
    let Some((j, ver)) = store.doc(&pk, &sk).await? else {
        return Ok(Some(gone()));
    };
    let mut a: Ask = read(&j)?;
    if w.expires < req.now_s {
        return Ok(Some(gone()));
    }
    let mut event = json!({ "paper": w.paper, "signer": w.signer, "at": req.now_s });
    match what {
        "paper" => {
            if a.opened > 0 {
                return Ok(Some(resp(200, seen(&a))));
            }
            a.opened = req.now_s;
            event["do"] = json!("read");
        }
        _ if a.signed > 0 => return Ok(Some(resp(200, seen(&a)))),
        "decline" => {
            if a.declined > 0 {
                return Ok(Some(resp(200, seen(&a))));
            }
            a.declined = req.now_s;
            event["do"] = json!("decline");
            event["why"] = json!(words(v["why"].as_str().unwrap_or_default(), 1_000));
        }
        _ => {
            let name = line(v["name"].as_str().unwrap_or_default(), 200);
            if v["agree"].as_bool() != Some(true) || name.is_empty() {
                return Ok(Some(bad(
                    "Type your full name, and tick that you agree to sign electronically.",
                )));
            }
            if v["seal"].as_str() != Some(a.seal.as_str()) {
                return Ok(Some(refused(
                    409,
                    "changed",
                    "The document is not the one you were shown. Open the link again and read it once more.",
                )));
            }
            let Some(mark) = strokes(&v["mark"]) else {
                return Ok(Some(bad(
                    "That drawing could not be read. Clear it and try again.",
                )));
            };
            a.signed = req.now_s;
            a.signed_as = name.clone();
            a.declined = 0;
            event["do"] = json!("sign");
            event["name"] = json!(name);
            event["mark"] = json!(mark);
            event["hash"] = json!(a.seal);
        }
    }
    // Told to the company first: a signature shown as given is one the company has. A press repeated at the same moment
    // tells it twice, and the company's app counts the first.
    let id = new_id(req.now_s, &uuid::Uuid::new_v4().simple().to_string());
    let inbox = in_pk(&w.user, &w.book);
    let k = format!("E#{id}");
    store
        .put_doc(&inbox, &k, &event.to_string(), 1, Expect::Absent)
        .await?;
    if !store
        .put_doc(&pk, &sk, &write(&a)?, ver + 1, Expect::Version(ver))
        .await?
    {
        // Something else changed it in between (it may have been called back): nothing was done.
        store.delete_doc(&inbox, &k).await?;
        return Ok(Some(refused(409, "busy", "Try that once more.")));
    }
    Ok(Some(resp(200, seen(&a))))
}

/// A drawn signature: strokes of x,y pairs from 0 to 1000. An empty one is fine, because the typed name signs.
fn strokes(v: &Value) -> Option<Vec<Vec<u16>>> {
    if v.is_null() {
        return Some(Vec::new());
    }
    let s: Vec<Vec<u16>> = serde_json::from_value(v.clone()).ok()?;
    let good = s.len() <= STROKES_MAX
        && s.iter().map(Vec::len).sum::<usize>() <= POINTS_MAX * 2
        && s.iter()
            .all(|k| k.len() % 2 == 0 && k.iter().all(|n| *n <= 1000));
    good.then_some(s)
}
