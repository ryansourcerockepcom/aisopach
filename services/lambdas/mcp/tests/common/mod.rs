//! The server with everything real but AWS: Cedar itself on the policies the store holds, and the projects the app's
//! parity fixture is made of.
#![allow(dead_code)]

use std::str::FromStr;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicUsize, Ordering};

use api::myprojects::Saved;
use cedar_policy::{
    Authorizer, Context, Decision, Entities, EntityUid, PolicySet, Request as Ask, Schema,
};
use mcp::{Action, AuthFail, Books, Bot, Config, Gate, Request, Response, server};
use serde_json::{Value, json};

pub static BOOKS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../book/fixtures/parity.json")).unwrap()
});
const STORE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../deploy/shared-auth");

pub fn schema() -> Schema {
    let text = std::fs::read_to_string(format!("{STORE}/schema.json")).unwrap();
    Schema::from_json_str(&text).unwrap()
}
/// Every policy 07-auth-stack.sh puts in the store.
pub fn policies() -> PolicySet {
    let mut all = String::new();
    for f in std::fs::read_dir(STORE).unwrap() {
        let p = f.unwrap().path();
        if p.extension().is_some_and(|e| e == "cedar") {
            all.push_str(&std::fs::read_to_string(p).unwrap());
        }
    }
    PolicySet::from_str(&all).unwrap()
}
static RULES: LazyLock<(Schema, PolicySet)> = LazyLock::new(|| (schema(), policies()));

pub fn cedar(app: &str, bot: &Bot, action: &str, licensed: bool) -> bool {
    let (schema, rules) = &*RULES;
    let (resource, entities) = mcp::permission_entities(app, bot);
    let uid = |kind: &str, id: &str| {
        EntityUid::from_json(json!({ "type": format!("Authentication::{kind}"), "id": id }))
            .unwrap()
    };
    let action = uid("Action", action);
    let context = Context::from_json_value(
        json!({ "bot": bot.client, "scopes": bot.scopes, "licensed": licensed }),
        Some((schema, &action)),
    )
    .unwrap();
    let ask = Ask::new(
        uid("User", &bot.user_id),
        action,
        uid("Resource", &resource),
        context,
        Some(schema),
    )
    .unwrap();
    let entities = Entities::from_json_value(entities, Some(schema)).unwrap();
    let out = Authorizer::new().is_authorized(&ask, rules, &entities);
    assert_eq!(out.diagnostics().errors().count(), 0);
    out.decision() == Decision::Allow
}

pub fn bot(user: &str, scopes: &[&str]) -> Bot {
    Bot {
        user_id: user.into(),
        company: "AIsopachUsers".into(),
        roles: vec!["Basic".into()],
        client: "grok".into(),
        scopes: scopes.iter().map(|s| (*s).to_string()).collect(),
    }
}

pub struct Rules;
impl Gate for Rules {
    async fn check(&self, token: &str) -> Result<Bot, AuthFail> {
        match token {
            "ann" => Ok(bot("ann", &["aisopach.read", "aisopach.run"])),
            "ann-read-only" => Ok(bot("ann", &["aisopach.read"])),
            "bob" => Ok(bot("bob", &["aisopach.read", "aisopach.run"])),
            "lapsed" => Ok(bot("lapsed", &["aisopach.read", "aisopach.run"])),
            "down" => Err(AuthFail::Unavailable("no answer".into())),
            _ => Err(AuthFail::Token),
        }
    }
    async fn permit(&self, bot: &Bot, action: Action, licensed: bool) -> Result<bool, String> {
        Ok(cedar("aisopach", bot, action.id(), licensed))
    }
}

#[derive(Default)]
pub struct Shelf {
    pub opened: AtomicUsize,
}
impl Books for Shelf {
    async fn licence(&self, bot: &Bot) -> Result<Result<(), String>, String> {
        Ok(match bot.user_id.as_str() {
            "lapsed" => Err("The licence ended on 2026-11-30.".into()),
            _ => Ok(()),
        })
    }
    async fn projects(&self, user: &str) -> Result<Vec<Saved>, String> {
        let saved = |id: &str, name: &str, fixture: &str| {
            serde_json::from_value::<Saved>(json!({
                "id": id, "name": name, "version": 3, "key": fixture, "bytes": 1, "wells": 8, "savedAt": 1_766_300_000,
            }))
            .unwrap()
        };
        Ok(match user {
            "ann" => vec![
                saved("p-demo", "Demo Field", "demo"),
                saved("p-rich", "Rich | Unit <b>", "rich"),
                saved("p-edge", "Edges", "edges"),
                saved("p-sec", "Demo SEC", "demo_sec"),
                saved("p-twin-1", "Twin", "demo"),
                saved("p-twin-2", "twin", "demo"),
            ],
            _ => vec![],
        })
    }
    async fn book(&self, saved: &Saved) -> Result<Value, String> {
        self.opened.fetch_add(1, Ordering::SeqCst);
        Ok(BOOKS[&saved.key]["book"].clone())
    }
}

pub fn config() -> Config {
    Config {
        resource: "https://api.aisopach.com/mcp".into(),
        issuer: "https://app.aisopach.com/auth/oauth".into(),
        allowed_origins: vec!["https://app.aisopach.com".into()],
    }
}

pub async fn send(method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Response {
    let req = Request {
        method: method.into(),
        path: path.into(),
        headers: headers
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
        body: body.to_vec(),
    };
    server::handle(&config(), &Rules, &Shelf::default(), &req).await
}

/// A request as an MCP 2026-07-28 client sends it.
pub fn modern(method: &str, mut params: Value) -> Value {
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "test", "version": "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params })
}
pub async fn new_call(token: &str, method: &str, params: Value) -> Response {
    let body = modern(method, params);
    let auth = format!("Bearer {token}");
    let mut h = vec![
        ("authorization", auth.as_str()),
        ("mcp-protocol-version", "2026-07-28"),
        ("mcp-method", method),
    ];
    if let Some(n) = body["params"]["name"].as_str() {
        h.push(("mcp-name", n));
    }
    send("POST", "/mcp", &h, body.to_string().as_bytes()).await
}
/// A request as a client of the protocol before that sends it.
pub async fn old_call(token: &str, method: &str, params: Value) -> Response {
    let body = json!({ "jsonrpc": "2.0", "id": "a", "method": method, "params": params });
    let auth = format!("Bearer {token}");
    let h = [
        ("authorization", auth.as_str()),
        ("mcp-protocol-version", "2025-11-25"),
    ];
    send("POST", "/mcp", &h, body.to_string().as_bytes()).await
}

/// A tool's result, for Ann's bot.
pub async fn tool(name: &str, args: Value) -> Value {
    let r = new_call(
        "ann",
        "tools/call",
        json!({ "name": name, "arguments": args }),
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    r.body.unwrap()["result"].clone()
}
/// An operation's figures; fails when it was refused.
pub async fn figures(op: &str, project: &str, args: Value) -> Value {
    let r = tool(
        "execute",
        json!({ "operation": op, "project": project, "arguments": args }),
    )
    .await;
    assert_eq!(r["isError"], false, "{op}: {}", r["content"][0]["text"]);
    r["structuredContent"].clone()
}
/// What a refused operation said.
pub async fn refusal(op: &str, project: &str, args: Value) -> String {
    let r = tool(
        "execute",
        json!({ "operation": op, "project": project, "arguments": args }),
    )
    .await;
    assert_eq!(r["isError"], true, "{r}");
    r["content"][0]["text"].as_str().unwrap().to_string()
}
