//! The protocol, both generations of it, and who gets in.

mod common;

use common::*;
use serde_json::{Value, json};

fn header<'a>(r: &'a mcp::Response, k: &str) -> &'a str {
    r.headers
        .iter()
        .find(|(n, _)| *n == k)
        .map_or("", |(_, v)| v)
}

#[tokio::test]
async fn it_says_where_to_sign_in() {
    for path in [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-protected-resource",
    ] {
        let r = send("GET", path, &[], b"").await;
        let b = r.body.unwrap();
        assert_eq!(r.status, 200);
        assert_eq!(b["resource"], "https://api.aisopach.com/mcp");
        assert_eq!(
            b["authorization_servers"],
            json!(["https://app.aisopach.com/auth/oauth"])
        );
    }
    for (auth, error) in [
        (None, ""),
        (Some("Basic x"), ""),
        (Some("Bearer "), ""),
        (Some("Bearer stolen"), "error=\"invalid_token\", "),
    ] {
        let h: Vec<_> = auth.iter().map(|a| ("authorization", *a)).collect();
        for method in ["POST", "GET"] {
            let r = send(method, "/mcp", &h, b"{}").await;
            assert_eq!(r.status, 401);
            assert_eq!(
                header(&r, "www-authenticate"),
                format!(
                    "Bearer {error}resource_metadata=\"https://api.aisopach.com/.well-known/oauth-protected-resource/mcp\", \
                     scope=\"aisopach.read aisopach.run\""
                )
            );
        }
    }
    let r = send("POST", "/mcp", &[("authorization", "Bearer down")], b"{}").await;
    assert_eq!(r.status, 503);
}

#[tokio::test]
async fn other_places_and_pages_are_turned_away() {
    let ann = ("authorization", "Bearer ann");
    assert_eq!(send("POST", "/mcp/x", &[ann], b"{}").await.status, 404);
    for method in ["GET", "DELETE"] {
        let r = send(method, "/mcp", &[ann], b"").await;
        assert_eq!((r.status, header(&r, "allow")), (405, "POST"));
    }
    let evil = send(
        "POST",
        "/mcp",
        &[ann, ("origin", "https://evil.example")],
        b"{}",
    )
    .await;
    assert_eq!(evil.status, 403);
    let ping = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let ours = send(
        "POST",
        "/mcp",
        &[ann, ("origin", "https://app.aisopach.com")],
        ping,
    )
    .await;
    assert_eq!(ours.status, 200);
}

#[tokio::test]
async fn the_new_protocol_needs_no_handshake() {
    let r = new_call("ann", "server/discover", json!({})).await;
    assert_eq!(r.status, 200);
    let d = &r.body.unwrap()["result"];
    assert_eq!(d["resultType"], "complete");
    assert_eq!(
        d["supportedVersions"],
        json!(["2026-07-28", "2025-11-25", "2025-06-18"])
    );
    assert_eq!(d["capabilities"], json!({ "tools": {} }));
    assert_eq!(
        d["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],
        "aisopach"
    );
    assert!(d["ttlMs"].is_u64() && d["cacheScope"] == "public");

    let r = new_call("ann", "tools/list", json!({})).await;
    let t = r.body.unwrap()["result"].clone();
    let names: Vec<_> = t["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, ["search", "execute"]);
    assert_eq!(t["resultType"], "complete");
    assert!(t["ttlMs"].is_u64());

    // What the new protocol dropped is an unknown method there: 404, with the JSON-RPC error.
    for gone in ["initialize", "ping", "logging/setLevel", "resources/list"] {
        let r = new_call("ann", gone, json!({})).await;
        assert_eq!(
            (r.status, &r.body.unwrap()["error"]["code"]),
            (404, &json!(-32601))
        );
    }
}

#[tokio::test]
async fn the_new_protocols_headers_must_match_the_body() {
    let body = modern("tools/call", json!({ "name": "search", "arguments": {} }));
    let all = [
        ("authorization", "Bearer ann"),
        ("mcp-protocol-version", "2026-07-28"),
        ("mcp-method", "tools/call"),
        ("mcp-name", "search"),
    ];
    let post = async |h: &[(&str, &str)], b: &Value| {
        let r = send("POST", "/mcp", h, b.to_string().as_bytes()).await;
        (r.status, r.body.unwrap()["error"]["code"].clone())
    };
    assert_eq!(post(&all, &body).await, (200, Value::Null));
    // Its Base64 form is the same name.
    let mut h = all;
    h[3].1 = "=?base64?c2VhcmNo?=";
    assert_eq!(post(&h, &body).await, (200, Value::Null));
    for i in 1..4 {
        let mut missing = all.to_vec();
        missing.remove(i);
        assert_eq!(
            post(&missing, &body).await,
            (400, json!(-32020)),
            "{i} missing"
        );
        let mut wrong = all;
        wrong[i].1 = if i == 1 { "2025-11-25" } else { "execute" };
        assert_eq!(post(&wrong, &body).await, (400, json!(-32020)), "{i} wrong");
    }
    // The header alone is not enough.
    let mut bare = body.clone();
    bare["params"].as_object_mut().unwrap().remove("_meta");
    assert_eq!(post(&all, &bare).await, (400, json!(-32020)));
    // Nor is a request that doesn't say what the client can do.
    let mut mute = body.clone();
    mute["params"]["_meta"]
        .as_object_mut()
        .unwrap()
        .remove("io.modelcontextprotocol/clientCapabilities");
    assert_eq!(post(&all, &mute).await, (400, json!(-32602)));

    let mut future = body;
    future["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("2030-01-01");
    let r = send("POST", "/mcp", &all, future.to_string().as_bytes()).await;
    let e = &r.body.unwrap()["error"];
    assert_eq!((r.status, &e["code"]), (400, &json!(-32022)));
    assert_eq!(e["data"]["requested"], "2030-01-01");
    assert_eq!(e["data"]["supported"][0], "2026-07-28");
}

#[tokio::test]
async fn an_older_bot_connects_the_old_way() {
    let hello = async |v: &str| {
        // The first message has no version header: that is what it settles.
        let b = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": v, "capabilities": {}, "clientInfo": { "name": "grok", "version": "1" } } });
        let r = send(
            "POST",
            "/mcp",
            &[("authorization", "bearer ann")],
            b.to_string().as_bytes(),
        )
        .await;
        assert_eq!(r.status, 200);
        assert!(r.headers.iter().all(|(k, _)| *k != "mcp-session-id"));
        r.body.unwrap()["result"].clone()
    };
    assert_eq!(hello("2025-06-18").await["protocolVersion"], "2025-06-18");
    // One it doesn't have, older or newer, gets the newest of the old kind.
    for v in ["2025-03-26", "2024-11-05", "2026-07-28"] {
        let r = hello(v).await;
        assert_eq!(r["protocolVersion"], "2025-11-25");
        assert_eq!(r["serverInfo"]["name"], "aisopach");
        assert!(r.get("resultType").is_none());
    }
    let ann = ("authorization", "Bearer ann");
    let note = br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    let r = send("POST", "/mcp", &[ann, ("mcp-session-id", "x")], note).await;
    assert_eq!((r.status, r.body), (202, None));

    let r = old_call("ann", "tools/list", json!({})).await;
    let t = r.body.unwrap()["result"].clone();
    assert_eq!(t["tools"].as_array().unwrap().len(), 2);
    assert!(t.get("ttlMs").is_none());
    let r = old_call("ann", "tools/call", json!({ "name": "search" })).await;
    assert_eq!(r.body.unwrap()["result"]["isError"], false);
    let r = old_call("ann", "resources/list", json!({})).await;
    assert_eq!(
        (r.status, &r.body.unwrap()["error"]["code"]),
        (200, &json!(-32601))
    );
    let r = send(
        "POST",
        "/mcp",
        &[ann, ("mcp-protocol-version", "1999-01-01")],
        br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#,
    )
    .await;
    assert_eq!(
        (r.status, &r.body.unwrap()["error"]["code"]),
        (400, &json!(-32022))
    );
}

#[tokio::test]
async fn nonsense_is_refused_not_guessed_at() {
    let ann = ("authorization", "Bearer ann");
    for (body, code) in [
        ("", -32700),
        ("{", -32700),
        ("[]", -32600),
        (r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#, -32600),
        ("{}", -32600),
        (r#"{"jsonrpc":"1.0","id":1,"method":"ping"}"#, -32600),
        (r#"{"jsonrpc":"2.0","id":{},"method":"ping"}"#, -32600),
        (r#"{"jsonrpc":"2.0","id":1,"result":{}}"#, -32600),
        (
            r#"{"jsonrpc":"2.0","id":1,"method":"ping","params":[]}"#,
            -32602,
        ),
    ] {
        let r = send("POST", "/mcp", &[ann], body.as_bytes()).await;
        assert_eq!(
            (r.status, &r.body.unwrap()["error"]["code"]),
            (400, &json!(code)),
            "{body}"
        );
    }
    let r = new_call("ann", "tools/call", json!({ "name": "delete" })).await;
    assert_eq!(
        (r.status, &r.body.unwrap()["error"]["code"]),
        (400, &json!(-32602))
    );
    let r = new_call(
        "ann",
        "tools/call",
        json!({ "name": "search", "arguments": 4 }),
    )
    .await;
    assert_eq!(r.body.unwrap()["error"]["code"], -32602);
}

#[tokio::test]
async fn cedars_no_is_the_answer() {
    let run = json!({ "name": "execute", "arguments": { "operation": "reserves.summary", "project": "p-demo" } });
    let look = json!({ "name": "execute", "arguments": { "operation": "project.overview", "project": "p-demo" } });
    // A permission the person didn't give: the bot is told to ask for it.
    let r = new_call("ann-read-only", "tools/call", run.clone()).await;
    assert_eq!(r.status, 403);
    assert!(header(&r, "www-authenticate").starts_with("Bearer error=\"insufficient_scope\", "));
    let r = new_call("ann-read-only", "tools/call", look.clone()).await;
    assert_eq!(r.body.unwrap()["result"]["isError"], false);
    // No licence: the person's own reason, and nothing about their projects.
    for call in [run.clone(), look, json!({ "name": "search" })] {
        let r = new_call("lapsed", "tools/call", call).await;
        let b = r.body.unwrap()["result"].clone();
        assert_eq!(b["isError"], true);
        assert_eq!(b["content"][0]["text"], "The licence ended on 2026-11-30.");
        assert!(b.get("structuredContent").is_none());
    }
    // Someone else's bot does not see Ann's project, by id or name.
    for p in ["p-demo", "Demo Field"] {
        let mut c = run.clone();
        c["arguments"]["project"] = json!(p);
        let b = new_call("bob", "tools/call", c).await.body.unwrap()["result"].clone();
        assert_eq!(b["isError"], true);
        assert!(
            b["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("no project")
        );
    }
}
