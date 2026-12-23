//! "Request access" on aisopach.com: anyone may send it, signed in or not. Each request is kept in the accounts table
//! (partition `ACCESS`, key `REQ#<id>`), then emailed to the address the Lambda is given, with the sender as Reply-To.
//! The recipient is never in the page or in an answer.

use std::future::Future;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::feedback::new_id;
use crate::routes::{internal, refused, resp};
use crate::{Expect, Req, Resp, Store};

pub const PATH: &str = "/v1/access";
pub const PARTITION: &str = "ACCESS";
const LINE_MAX: usize = 200;
const INTEREST_MAX: usize = 4_000;
/// The route is open to the internet, so one address, and everyone together, can only send so many a day (UTC).
pub const PER_EMAIL_DAY: usize = 5;
pub const PER_DAY: usize = 100;

/// Sends one plain-text email to the owner of the site.
pub trait Mail {
    fn send(
        &self,
        reply_to: &str,
        subject: &str,
        text: &str,
    ) -> impl Future<Output = Result<(), String>> + Send;
}

/// What the form sends.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Access {
    pub name: String,
    pub firm: String,
    pub email: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub interest: String,
    /// "yes" when the box saying we may contact them is ticked.
    #[serde(default)]
    pub contact_ok: String,
}

/// One line: control characters (line breaks too) become spaces, so nothing can add a header or a fake field.
fn line(s: &str) -> String {
    let s: String = s
        .chars()
        .take(LINE_MAX)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    s.trim().to_string()
}

pub(crate) fn is_email(s: &str) -> bool {
    let ok = |c: char| c.is_ascii_graphic() && !"<>(),;:\\\"[]".contains(c);
    s.len() <= LINE_MAX
        && s.chars().all(ok)
        && s.split_once('@').is_some_and(|(user, host)| {
            !user.is_empty()
                && !host.contains('@')
                && host.contains('.')
                && !host.starts_with('.')
                && !host.ends_with('.')
        })
}

pub fn check(a: Access) -> Result<Access, &'static str> {
    let a = Access {
        name: line(&a.name),
        firm: line(&a.firm),
        email: a.email.trim().to_string(),
        role: line(&a.role),
        interest: a
            .interest
            .chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(INTEREST_MAX)
            .collect::<String>()
            .trim()
            .to_string(),
        contact_ok: if a.contact_ok == "yes" { "yes" } else { "no" }.into(),
    };
    if a.name.is_empty() || a.firm.is_empty() {
        return Err("Give your name and your firm.");
    }
    if !is_email(&a.email) {
        return Err("Check the email address.");
    }
    Ok(a)
}

pub fn message(a: &Access) -> (String, String) {
    let or_none = |s: &str| if s.is_empty() { "(not given)" } else { s }.to_string();
    (
        format!("Access request: {}, {}", a.name, a.firm),
        format!(
            "Someone asked for access on aisopach.com. Reply to this email to answer them.\n\n\
             Name: {}\nFirm: {}\nEmail: {}\nRole: {}\nOK to contact them: {}\n\n\
             What they want to see:\n{}\n",
            a.name,
            a.firm,
            a.email,
            or_none(&a.role),
            a.contact_ok,
            or_none(&a.interest),
        ),
    )
}

pub async fn route<S: Store + Sync, M: Mail + Sync>(store: &S, mail: &M, req: &Req) -> Resp {
    let Ok(a) = serde_json::from_slice::<Access>(&req.body) else {
        return refused(400, "bad_request", "Give your name, firm and email.");
    };
    let a = match check(a) {
        Ok(a) => a,
        Err(m) => return refused(400, "bad_request", m),
    };
    let id = new_id(req.now_s, &uuid::Uuid::new_v4().simple().to_string());
    // The id starts with its date, so today's requests share a key prefix.
    let today = match store.docs(PARTITION, &format!("REQ#{}", &id[..8])).await {
        Ok(t) => t,
        Err(e) => return internal(e),
    };
    let same = today
        .iter()
        .filter_map(|(_, j, _)| serde_json::from_str::<Access>(j).ok())
        .filter(|x| x.email.eq_ignore_ascii_case(&a.email))
        .count();
    if today.len() >= PER_DAY || same >= PER_EMAIL_DAY {
        return refused(429, "too_many", "Too many requests today.");
    }
    // Kept before it is sent, so a request is not lost when the email fails.
    let saved = store
        .put_doc(
            PARTITION,
            &format!("REQ#{id}"),
            &json!(a).to_string(),
            1,
            Expect::Absent,
        )
        .await;
    if let Err(e) = saved {
        return internal(e);
    }
    let (subject, text) = message(&a);
    if let Err(e) = mail.send(&a.email, &subject, &text).await {
        eprintln!("access request {id} is saved but its email was not sent: {e}");
        return refused(502, "not_sent", "The request could not be sent.");
    }
    resp(201, json!({ "ok": true }))
}
