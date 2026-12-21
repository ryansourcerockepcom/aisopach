//! One HTTP request in, one answer out. Nothing is kept between requests.

use serde_json::{Value, json};

use crate::protocol::{self, Call, INTERNAL, INVALID_PARAMS, LEGACY, METHOD_NOT_FOUND};
use crate::{Action, AuthFail, Books, Bot, Config, Gate, Request, Response, SCOPE_READ, SCOPE_RUN};
use crate::{ops, search};

/// What the bot's model is told when it connects.
const INSTRUCTIONS: &str = "AIsopach is an oil and gas reserves and economics app. This server runs the connected \
person's own saved projects on its engine. Call `search` first: it lists the person's projects, the wells in a project, \
and every operation `execute` can run, with the arguments each takes. Then call `execute` with an operation, a project \
and arguments. Every figure comes from the engine: report it as given, with its units, and never estimate or adjust one \
yourself. To see a change in price, cost, volume or timing, run an operation with that change. Nothing here changes or \
saves a project. Pass the `notice` in each result on to the person with any figure you give them.";

fn plain(status: u16, headers: Vec<(&'static str, String)>, body: Option<Value>) -> Response {
    Response {
        status,
        headers,
        body,
    }
}

/// Where to sign in, on every refusal a sign-in could fix (RFC 6750, RFC 9728).
fn challenge(cfg: &Config, error: Option<&str>, scope: &str) -> (&'static str, String) {
    let error = error.map_or(String::new(), |e| format!("error=\"{e}\", "));
    (
        "www-authenticate",
        format!(
            "Bearer {error}resource_metadata=\"{}\", scope=\"{scope}\"",
            cfg.metadata_url()
        ),
    )
}

fn metadata(cfg: &Config) -> Value {
    json!({
        "resource": cfg.resource,
        "resource_name": "AIsopach",
        "authorization_servers": [cfg.issuer],
        "scopes_supported": [SCOPE_READ, SCOPE_RUN],
        "bearer_methods_supported": ["header"],
    })
}

pub async fn handle<G: Gate + Sync, B: Books + Sync>(
    cfg: &Config,
    gate: &G,
    books: &B,
    req: &Request,
) -> Response {
    let path = req.path.trim_end_matches('/');
    if path == cfg.metadata_path() || path == "/.well-known/oauth-protected-resource" {
        return match req.method.as_str() {
            "GET" => plain(
                200,
                vec![("access-control-allow-origin", "*".into())],
                Some(metadata(cfg)),
            ),
            _ => plain(405, vec![("allow", "GET".into())], None),
        };
    }
    if path != cfg.path() {
        return plain(404, vec![], Some(json!({ "error": "not_found" })));
    }
    // A web page in someone's browser must not reach this server through them (DNS rebinding).
    if let Some(origin) = req.header("origin")
        && !cfg.allowed_origins.iter().any(|o| o == origin)
    {
        return plain(403, vec![], Some(json!({ "error": "origin_not_allowed" })));
    }
    let both = format!("{SCOPE_READ} {SCOPE_RUN}");
    let sign_in = |error| {
        plain(
            401,
            vec![challenge(cfg, error, &both)],
            Some(json!({ "error": error.unwrap_or("unauthorized") })),
        )
    };
    let Some(token) = req
        .header("authorization")
        .and_then(|h| h.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, t)| t.trim())
        .filter(|t| !t.is_empty())
    else {
        return sign_in(None);
    };
    let bot = match gate.check(token).await {
        Ok(b) => b,
        Err(AuthFail::Token) => return sign_in(Some("invalid_token")),
        Err(AuthFail::Unavailable(e)) => {
            eprintln!("ais-mcp sign-in check: {e}");
            return plain(
                503,
                vec![("retry-after", "5".into())],
                Some(json!({ "error": "temporarily_unavailable" })),
            );
        }
    };
    if req.method != "POST" {
        // The old protocol may open a GET stream or end a session with DELETE; there is neither here.
        return plain(405, vec![("allow", "POST".into())], None);
    }
    let call = match protocol::read(req) {
        Ok(c) => c,
        Err(r) => return *r,
    };
    let Some(_) = call.id else {
        return plain(202, vec![], None);
    };
    match call.method.as_str() {
        "initialize" if !call.modern => {
            let asked = call.params["protocolVersion"].as_str().unwrap_or("");
            let version = LEGACY.iter().find(|v| **v == asked).unwrap_or(&LEGACY[0]);
            println!("connect bot={} name={:?}", bot.client, short(&call));
            call.success(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": protocol::server_info(),
                "instructions": INSTRUCTIONS,
            }))
        }
        "ping" if !call.modern => call.success(json!({})),
        "server/discover" if call.modern => call.cacheable(json!({
            "supportedVersions": protocol::supported(),
            "capabilities": { "tools": {} },
            "instructions": INSTRUCTIONS,
        })),
        "tools/list" => call.cacheable(json!({ "tools": tools() })),
        "tools/call" => tool(cfg, gate, books, &bot, &call).await,
        _ => call.error(METHOD_NOT_FOUND, "Method not found"),
    }
}

fn short(call: &Call) -> String {
    protocol::client_name(call).chars().take(60).collect()
}

pub fn tools() -> Value {
    let notes = json!({
        "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false,
    });
    json!([
        {
            "name": "search",
            "title": "Search AIsopach",
            "description": "Find what you need before running anything: the person's saved projects, the wells in a \
    project (give `project`), and the operations `execute` can run with the arguments each takes. Leave `query` out to list \
    everything.",
            "inputSchema": search::schema(),
            "annotations": notes,
        },
        {
            "name": "execute",
            "title": "Run on AIsopach",
            "description": "Run one operation on a saved project: reserves by class, cash flow, a well's economics and \
    forecast, scenarios, sensitivities, a what-if on prices, costs, volumes or timing, or a full report. `search` lists the \
    operations and their arguments. Nothing is changed or saved.",
            "inputSchema": ops::schema(),
            "annotations": notes,
        },
    ])
}

/// What a tool came back with.
pub struct Outcome {
    pub text: Option<String>,
    pub data: Value,
}

async fn tool<G: Gate + Sync, B: Books + Sync>(
    cfg: &Config,
    gate: &G,
    books: &B,
    bot: &Bot,
    call: &Call,
) -> Response {
    let name = call.params["name"].as_str().unwrap_or("");
    let args = match &call.params["arguments"] {
        Value::Null => json!({}),
        a if a.is_object() => a.clone(),
        _ => return call.error(INVALID_PARAMS, "arguments must be an object."),
    };
    let action = match name {
        "search" => Action::ReadProjects,
        "execute" => match ops::find(args["operation"].as_str().unwrap_or("")) {
            Ok(op) => op.action,
            Err(p) => return said(call, &p.0),
        },
        _ => return call.error(INVALID_PARAMS, &format!("Unknown tool: {name}")),
    };
    let failed = |e: String| {
        // The detail goes to the log, never the bot.
        eprintln!("ais-mcp {name}: {e}");
        call.error(
            INTERNAL,
            "Something went wrong on our side. Nothing was changed.",
        )
    };

    let licence = match books.licence(bot).await {
        Ok(l) => l,
        Err(e) => return failed(e),
    };
    match gate.permit(bot, action, licence.is_ok()).await {
        Ok(true) => {}
        // Cedar said no. What follows only words the refusal.
        Ok(false) if !bot.scopes.iter().any(|s| s == action.scope()) => {
            let mut r = call.error(
                protocol::INVALID_REQUEST,
                "This bot was not given that permission.",
            );
            r.status = 403;
            r.headers.push(challenge(
                cfg,
                Some("insufficient_scope"),
                &format!("{SCOPE_READ} {SCOPE_RUN}"),
            ));
            return r;
        }
        Ok(false) => {
            return said(
                call,
                licence.err().as_deref().unwrap_or(
                    "AIsopach does not allow this bot to do that for the person who connected it.",
                ),
            );
        }
        Err(e) => return failed(e),
    }

    let label = match name {
        "search" => "search",
        _ => args["operation"].as_str().unwrap_or(""),
    };
    println!("run bot={} op={label}", bot.client);
    let done = match name {
        "search" => search::run(books, bot, &args).await,
        _ => ops::run(books, bot, &args).await,
    };
    match done {
        Ok(Ok(out)) => {
            let text = out.text.unwrap_or_else(|| out.data.to_string());
            call.success(json!({
                "content": [{ "type": "text", "text": text }],
                "structuredContent": out.data,
                "isError": false,
            }))
        }
        Ok(Err(p)) => said(call, &p.0),
        Err(e) => failed(e),
    }
}

/// A problem the bot can fix or pass on, as the tool's own answer.
fn said(call: &Call, message: &str) -> Response {
    call.success(json!({ "content": [{ "type": "text", "text": message }], "isError": true }))
}
