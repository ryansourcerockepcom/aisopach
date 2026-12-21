//! ais-mcp: AIsopach for other people's bots, over the Model Context Protocol.
//!
//! | Route                                          | What                                                     |
//! |------------------------------------------------|----------------------------------------------------------|
//! | `POST /mcp`                                    | the protocol (`server`), for MCP 2026-07-28 and 2025-*    |
//! | `GET /.well-known/oauth-protected-resource/mcp`| where a bot signs in (RFC 9728)                           |
//!
//! Who decides what:
//! - the person approves the bot on the app's own consent screen (the shared sign-in module's OAuth);
//! - the module's `McpConsumer` checks the bot's token and the person's standing on every request;
//! - Cedar, in the sign-in policy store, says whether that bot may do that action (`deploy/shared-auth/*.cedar`);
//! - the engine does the figures.
//!
//! A bot reads and runs; nothing it does here changes or saves anything.

pub mod aws;
pub mod notice;
pub mod ops;
pub mod protocol;
pub mod search;
pub mod server;

use std::future::Future;

use api::myprojects::Saved;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// See the person's projects, wells and settings.
pub const SCOPE_READ: &str = "aisopach.read";
/// Run reserves, economics and reports on them.
pub const SCOPE_RUN: &str = "aisopach.run";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    /// This server's address and its audience in a token: `https://api.aisopach.com/mcp`.
    pub resource: String,
    /// The sign-in module's OAuth issuer.
    pub issuer: String,
    /// Browser pages that may call this server. A bot's own server sends no `Origin`.
    pub allowed_origins: Vec<String>,
}
impl Config {
    fn split(&self) -> (&str, &str) {
        let after = self.resource.find("://").map_or(0, |i| i + 3);
        let cut = self.resource[after..]
            .find('/')
            .map_or(self.resource.len(), |i| after + i);
        self.resource.split_at(cut)
    }
    /// The path the server answers on: `/mcp`.
    pub fn path(&self) -> &str {
        self.split().1
    }
    pub fn metadata_path(&self) -> String {
        format!("/.well-known/oauth-protected-resource{}", self.path())
    }
    pub fn metadata_url(&self) -> String {
        format!("{}{}", self.split().0, self.metadata_path())
    }
}

/// A connected bot, once its token has been checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bot {
    /// The person who connected it; it sees their own projects only.
    pub user_id: String,
    /// The company they work in (the module's business).
    pub company: String,
    pub roles: Vec<String>,
    /// The registered client: `grok`, `claude`.
    pub client: String,
    pub scopes: Vec<String>,
}

/// What a bot can ask to do: the Cedar actions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    ReadProjects,
    RunReserves,
}
impl Action {
    pub fn id(self) -> &'static str {
        match self {
            Action::ReadProjects => "ReadProjects",
            Action::RunReserves => "RunReserves",
        }
    }
    /// The permission the consent screen shows for it.
    pub fn scope(self) -> &'static str {
        match self {
            Action::ReadProjects => SCOPE_READ,
            Action::RunReserves => SCOPE_RUN,
        }
    }
}

/// The question put to Cedar: the resource's id, and the two entities as Cedar JSON. The person is asking, through
/// their bot, for their own data, in the shapes `deploy/shared-auth/schema.json` gives.
pub fn permission_entities(app: &str, bot: &Bot) -> (String, Value) {
    let resource = format!("{app}:{}:{}", bot.company, bot.user_id);
    let entities = json!([
        {
            "uid": { "type": "Authentication::User", "id": bot.user_id },
            "attrs": { "enabled": true, "userId": bot.user_id, "appId": app, "clientId": bot.company, "roles": bot.roles },
            "parents": [],
        },
        {
            "uid": { "type": "Authentication::Resource", "id": resource },
            "attrs": { "appId": app, "clientId": bot.company, "subjectId": bot.user_id },
            "parents": [],
        },
    ]);
    (resource, entities)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthFail {
    /// No good: the bot must sign in again.
    Token,
    /// A service behind the check did not answer.
    Unavailable(String),
}

pub trait Gate {
    fn check(&self, token: &str) -> impl Future<Output = Result<Bot, AuthFail>> + Send;
    /// Cedar's answer for this bot, action and licence standing.
    fn permit(
        &self,
        bot: &Bot,
        action: Action,
        licensed: bool,
    ) -> impl Future<Output = Result<bool, String>> + Send;
}

/// The person's saved projects and licence.
pub trait Books {
    /// `Err(why)` inside: the licence says no, in words for the person.
    fn licence(&self, bot: &Bot)
    -> impl Future<Output = Result<Result<(), String>, String>> + Send;
    fn projects(&self, user: &str) -> impl Future<Output = Result<Vec<Saved>, String>> + Send;
    fn book(&self, saved: &Saved) -> impl Future<Output = Result<Value, String>> + Send;
}

pub struct Request {
    pub method: String,
    pub path: String,
    /// Lower-case names.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}
impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<Value>,
}
