//! Requests and ideas sent from inside the app: what someone wants changed, added or fixed, or a question. Each is
//! kept in the accounts table under one partition (`FEEDBACK`, key `REQ#<id>`), so no new AWS resource is needed.
//! Anyone signed in may send one and see their own; only an admin (`crate::is_admin`) sees them all and sets where
//! each stands: new, planned, being built, live, or not doing, with a reply the sender sees.

use serde::{Deserialize, Serialize};

pub const PARTITION: &str = "FEEDBACK";
pub const TITLE_MAX: usize = 140;
pub const DETAIL_MAX: usize = 4_000;
pub const SCREEN_MAX: usize = 60;
pub const NOTE_MAX: usize = 2_000;
/// One person's sends in a day, before the rest wait until tomorrow.
pub const PER_DAY: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Something new to add.
    Idea,
    /// Something that is there, done differently.
    Change,
    /// Something that is wrong.
    Problem,
    /// A question for us.
    Question,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    New,
    Planned,
    InProgress,
    Live,
    Declined,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// `<yyyymmddThhmmssZ>-<8 hex>`: sorts by when it was sent.
    pub id: String,
    /// When it was sent, Unix seconds.
    pub at: i64,
    pub user_id: String,
    pub tenant_id: String,
    /// An email the sender gave to be contacted on (the access token carries none).
    #[serde(default)]
    pub contact: Option<String>,
    pub kind: Kind,
    pub title: String,
    pub detail: String,
    /// The screen it was sent from, so we know where to look.
    #[serde(default)]
    pub screen: Option<String>,
    pub status: Status,
    /// Our reply, shown to the person who sent it.
    #[serde(default)]
    pub reply: Option<String>,
    pub updated_at: i64,
}

/// What the app sends.
#[derive(Deserialize)]
pub struct New {
    pub kind: Kind,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub screen: Option<String>,
    #[serde(default)]
    pub contact: Option<String>,
}

/// What an admin sends to move a request along.
#[derive(Deserialize)]
pub struct Update {
    pub status: Status,
    #[serde(default)]
    pub reply: Option<String>,
}

fn clean(s: &str, max: usize) -> String {
    // Control characters other than line breaks and tabs are dropped; the length is counted in characters.
    let s: String = s
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(max)
        .collect();
    s.trim().to_string()
}

/// Checks and tidies a new request; the message says what to fix.
pub fn check(n: New) -> Result<New, &'static str> {
    let title = clean(&n.title, TITLE_MAX);
    if title.chars().count() < 3 {
        return Err("Say in a few words what you would like.");
    }
    if n.title.trim().chars().count() > TITLE_MAX {
        return Err("Keep the summary under 140 characters; put the rest in the detail.");
    }
    if n.detail.chars().count() > DETAIL_MAX {
        return Err("Keep the detail under 4,000 characters.");
    }
    Ok(New {
        kind: n.kind,
        title,
        detail: clean(&n.detail, DETAIL_MAX),
        screen: n
            .screen
            .map(|s| clean(&s, SCREEN_MAX))
            .filter(|s| !s.is_empty()),
        contact: n
            .contact
            .map(|s| clean(&s, 254))
            .filter(|s| s.contains('@') && !s.contains(char::is_whitespace)),
    })
}

pub fn new_id(now_s: i64, rand: &str) -> String {
    let t = time::OffsetDateTime::from_unix_timestamp(now_s)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    let hex: String = rand
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(8)
        .collect();
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z-{hex}",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// An id the app may send back: what `new_id` makes, nothing else.
pub fn valid_id(id: &str) -> bool {
    id.len() <= 32 && !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}
