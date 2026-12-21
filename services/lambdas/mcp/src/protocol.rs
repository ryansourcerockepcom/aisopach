//! The Model Context Protocol on the wire, both generations of it.
//!
//! MCP "2.0" is revision 2026-07-28: no handshake and no session. Each request says its protocol version and client in
//! `_meta`, repeats the version, method and tool name in HTTP headers, and stands alone. MCP "1.0" is every revision
//! before it: `initialize` first, then plain requests. A request that carries the version in `_meta` is the new kind;
//! anything else is the old kind, so a bot of either age can connect to the same address.
//! Spec: https://modelcontextprotocol.io/specification/2026-07-28.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

use crate::{Request, Response};

pub const MODERN: &str = "2026-07-28";
pub const LEGACY: [&str; 2] = ["2025-11-25", "2025-06-18"];

pub const PARSE: i64 = -32700;
pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;
pub const INTERNAL: i64 = -32603;
pub const HEADER_MISMATCH: i64 = -32020;
pub const UNSUPPORTED_VERSION: i64 = -32022;

const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_CLIENT: &str = "io.modelcontextprotocol/clientInfo";
const META_SERVER: &str = "io.modelcontextprotocol/serverInfo";

pub fn supported() -> Vec<&'static str> {
    let mut v = vec![MODERN];
    v.extend(LEGACY);
    v
}
pub fn server_info() -> Value {
    json!({ "name": "aisopach", "title": "AIsopach", "version": env!("CARGO_PKG_VERSION") })
}

#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    /// `None` for a notification, which gets no answer.
    pub id: Option<Value>,
    pub method: String,
    pub params: Value,
    pub modern: bool,
}

pub fn failure(status: u16, id: &Value, code: i64, message: &str, data: Option<Value>) -> Response {
    let mut error = json!({ "code": code, "message": message });
    if let Some(d) = data {
        error["data"] = d;
    }
    Response {
        status,
        headers: vec![],
        body: Some(json!({ "jsonrpc": "2.0", "id": id, "error": error })),
    }
}

impl Call {
    fn id(&self) -> &Value {
        self.id.as_ref().unwrap_or(&Value::Null)
    }
    /// A result. The new protocol adds what kind of result it is and who answered.
    pub fn success(&self, mut result: Value) -> Response {
        if self.modern {
            result["resultType"] = json!("complete");
            result["_meta"][META_SERVER] = server_info();
        }
        Response {
            status: 200,
            headers: vec![],
            body: Some(json!({ "jsonrpc": "2.0", "id": self.id(), "result": result })),
        }
    }
    /// The same, for a list a client may keep: the new protocol says how long, and whether for everyone.
    pub fn cacheable(&self, mut result: Value) -> Response {
        if self.modern {
            result["ttlMs"] = json!(3_600_000);
            result["cacheScope"] = json!("public");
        }
        self.success(result)
    }
    pub fn error(&self, code: i64, message: &str) -> Response {
        // The new protocol answers an unknown method with 404; the old one with 200 and the error in the body.
        let status = match (self.modern, code) {
            (true, METHOD_NOT_FOUND) => 404,
            (true, INVALID_PARAMS | INVALID_REQUEST) => 400,
            (_, INTERNAL) => 500,
            _ => 200,
        };
        failure(status, self.id(), code, message, None)
    }
}

/// A header value, decoded when it came as `=?base64?...?=`.
fn header_text(v: &str) -> Option<String> {
    match v
        .strip_prefix("=?base64?")
        .and_then(|r| r.strip_suffix("?="))
    {
        Some(b) => String::from_utf8(STANDARD.decode(b).ok()?).ok(),
        None => Some(v.trim().to_string()),
    }
}

/// Reads one message, or the answer that refuses it.
pub fn read(req: &Request) -> Result<Call, Box<Response>> {
    let refuse = |status, id: &Value, code, message: &str| {
        Err(Box::new(failure(status, id, code, message, None)))
    };
    let null = Value::Null;
    let Ok(body) = serde_json::from_slice::<Value>(&req.body) else {
        return refuse(400, &null, PARSE, "The body is not JSON.");
    };
    let Some(o) = body.as_object() else {
        return refuse(
            400,
            &null,
            INVALID_REQUEST,
            "Send one JSON-RPC message per request; batches are not part of the protocol.",
        );
    };
    let id = o.get("id").cloned();
    let at = id.clone().unwrap_or(Value::Null);
    if o.get("jsonrpc") != Some(&json!("2.0"))
        || !id.as_ref().is_none_or(|i| i.is_string() || i.is_number())
    {
        return refuse(400, &null, INVALID_REQUEST, "Not a JSON-RPC 2.0 request.");
    }
    let Some(method) = o.get("method").and_then(Value::as_str) else {
        // A client's answer to a question this server never asks.
        return refuse(400, &at, INVALID_REQUEST, "The message has no method.");
    };
    let params = o.get("params").cloned().unwrap_or_else(|| json!({}));
    if !params.is_object() {
        return refuse(400, &at, INVALID_PARAMS, "params must be an object.");
    }
    let header = req.header("mcp-protocol-version").map(str::trim);
    let meta = params["_meta"][META_VERSION].as_str();
    let call = |modern| Call {
        id: id.clone(),
        method: method.to_string(),
        params: params.clone(),
        modern,
    };
    let unsupported = |v: &str| {
        Err(Box::new(failure(
            400,
            &at,
            UNSUPPORTED_VERSION,
            "Unsupported protocol version",
            Some(json!({ "supported": supported(), "requested": v })),
        )))
    };

    let Some(version) = meta else {
        // The old kind. `initialize` settles its version in the body; later requests name it in the header.
        return match header {
            Some(MODERN) => refuse(
                400,
                &at,
                HEADER_MISMATCH,
                "The MCP-Protocol-Version header has no matching io.modelcontextprotocol/protocolVersion in _meta.",
            ),
            Some(h) if method != "initialize" && !LEGACY.contains(&h) => unsupported(h),
            _ => Ok(call(false)),
        };
    };
    if version != MODERN {
        return unsupported(version);
    }
    let mismatch = |what: &str| {
        refuse(
            400,
            &at,
            HEADER_MISMATCH,
            &format!("Header mismatch: {what} must be sent and match the request body."),
        )
    };
    if header != Some(version) {
        return mismatch("MCP-Protocol-Version");
    }
    if req.header("mcp-method").map(str::trim) != Some(method) {
        return mismatch("Mcp-Method");
    }
    if method == "tools/call"
        && req.header("mcp-name").and_then(header_text).as_deref() != params["name"].as_str()
    {
        return mismatch("Mcp-Name");
    }
    if id.is_some() && !params["_meta"][META_CAPABILITIES].is_object() {
        return refuse(
            400,
            &at,
            INVALID_PARAMS,
            "_meta must carry io.modelcontextprotocol/clientCapabilities.",
        );
    }
    Ok(call(true))
}

/// The client's own name for itself: for the log only.
pub fn client_name(c: &Call) -> &str {
    c.params["_meta"][META_CLIENT]["name"]
        .as_str()
        .or_else(|| c.params["clientInfo"]["name"].as_str())
        .unwrap_or("")
}
