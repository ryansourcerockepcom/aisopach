//! Each person's PayZone evaluations, kept on the server so they follow the person to any computer. An evaluation
//! is small (its inputs: the settled interest, history, checks and narrative), so it is stored whole as one document
//! in the accounts table, the way team and project records are. The last save wins: an evaluation is one person's,
//! edited in one place at a time. No new AWS resource is needed.
//!
//! Accounts-table layout: partition `USEREVAL#<user>`, sort `EVAL#<id>`, the app's saved evaluation as JSON.

use serde_json::{Value, json};

use crate::routes::{internal, refused, resp};
use crate::teams::safe_id;
use crate::{Caller, Expect, Req, Resp, Store};

/// Under DynamoDB's 400 KB item limit with room for the keys.
pub const EVAL_MAX_BYTES: usize = 350 * 1024;
pub const EVALS_PER_USER: usize = 2000;

fn pk(user: &str) -> String {
    format!("USEREVAL#{user}")
}
fn sk(id: &str) -> String {
    format!("EVAL#{id}")
}

/// The list entry: everything but the inputs, plus the title from them.
fn summary(v: &Value) -> Value {
    json!({
        "id": v["id"],
        "saved": v["saved"],
        "source": v["source"],
        "title": v["inputs"]["title"],
    })
}

/// Erases every evaluation a person has saved; returns how many.
pub async fn erase_all<S: Store>(store: &S, user: &str) -> Result<usize, String> {
    let all = store.docs(&pk(user), "EVAL#").await?;
    for (k, _, _) in &all {
        store.delete_doc(&pk(user), k).await?;
    }
    Ok(all.len())
}

pub async fn route<S: Store + Sync>(store: &S, caller: &Caller, req: &Req, path: &str) -> Resp {
    match run(store, caller, req, path).await {
        Ok(r) => r,
        Err(e) => internal(e),
    }
}

async fn run<S: Store + Sync>(
    store: &S,
    caller: &Caller,
    req: &Req,
    path: &str,
) -> Result<Resp, String> {
    let me = caller.user_id.as_str();
    if !safe_id(me) {
        return Ok(refused(
            400,
            "bad_request",
            "This account cannot save evaluations.",
        ));
    }
    let rest = path
        .trim_start_matches("/v1/evaluations")
        .trim_start_matches('/');
    let missing = || refused(404, "not_found", "No such evaluation.");
    match (req.method.as_str(), rest) {
        ("GET", "") => {
            let mut out = Vec::new();
            for (_, j, _) in store.docs(&pk(me), "EVAL#").await? {
                match serde_json::from_str::<Value>(&j) {
                    Ok(v) => out.push(summary(&v)),
                    Err(e) => eprintln!("evaluation skipped: {e}"),
                }
            }
            Ok(resp(200, json!({ "evaluations": out })))
        }
        ("GET", id) => {
            if !safe_id(id) {
                return Ok(missing());
            }
            match store.doc(&pk(me), &sk(id)).await? {
                Some((j, _)) => {
                    let v: Value = serde_json::from_str(&j).map_err(|e| e.to_string())?;
                    Ok(resp(200, json!({ "evaluation": v })))
                }
                None => Ok(missing()),
            }
        }
        ("POST", id) => {
            if !safe_id(id) {
                return Ok(refused(400, "bad_request", "That is not an evaluation id."));
            }
            if req.body.len() > EVAL_MAX_BYTES {
                return Ok(refused(
                    413,
                    "too_large",
                    "This evaluation is too large to save on the server (350 KB). Download its file to keep it.",
                ));
            }
            let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
                return Ok(refused(400, "bad_request", "Send the evaluation."));
            };
            if v["id"].as_str() != Some(id) || !v["inputs"].is_object() {
                return Ok(refused(
                    400,
                    "bad_request",
                    "Send the evaluation with its id and inputs.",
                ));
            }
            let fresh = store.doc(&pk(me), &sk(id)).await?.is_none();
            if fresh && store.docs(&pk(me), "EVAL#").await?.len() >= EVALS_PER_USER {
                return Ok(refused(
                    429,
                    "too_many",
                    "Delete some evaluations to save more.",
                ));
            }
            store
                .put_doc(&pk(me), &sk(id), &v.to_string(), 1, Expect::Any)
                .await?;
            Ok(resp(200, json!({ "evaluation": summary(&v) })))
        }
        ("DELETE", id) => {
            if !safe_id(id) {
                return Ok(missing());
            }
            if store.delete_doc(&pk(me), &sk(id)).await? {
                Ok(resp(200, json!({ "deleted": id })))
            } else {
                Ok(missing())
            }
        }
        _ => Ok(refused(404, "not_found", "No such route.")),
    }
}
