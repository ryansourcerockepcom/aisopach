#![allow(dead_code)]
//! Catches persisted-record drift by replaying the port's actual document writes.
//! This document evaluator applies update expressions; it does not emulate DynamoDB
//! condition evaluation. Exact source expressions and explicit transport errors are
//! checked separately; real conditional execution remains live-pool acceptance.
use async_trait::async_trait;
use authentication_core::{workspace_records::*, workspace_store::*};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Mutex};
pub const SUB: &str = "00000000-0000-4000-8000-000000000001";
pub fn now() -> Instant {
    Instant {
        iso: "2026-10-27T12:00:00.000Z".into(),
        epoch_seconds: 1793102400,
    }
}
fn fixtures() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/workspace/records.json")).unwrap()
}
pub fn fixture(name: &str) -> Value {
    let f = fixtures();
    let c = f["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["name"] == name)
        .unwrap();
    let mut item = c["item"].clone();
    if c["allowedChanges"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap().starts_with("2:"))
    {
        item["sk"] =
            "PASSKEY#d19b3af0d9d29e3b97d4491d7b9c89141d0666e633f598a70613b3dda1305b82".into();
    }
    if let Some(approved) = c.get("approvedAttributes") {
        item.as_object_mut()
            .unwrap()
            .extend(approved.as_object().unwrap().clone());
    }
    item
}
pub fn id(key: &Value) -> String {
    if let Some(code) = key.get("code") {
        return code.as_str().unwrap().into();
    }
    format!(
        "{}|{}",
        key["pk"].as_str().unwrap(),
        key["sk"].as_str().unwrap()
    )
}
fn split_assignments(input: &str) -> Vec<&str> {
    let (mut depth, mut start, mut result) = (0, 0, Vec::new());
    for (i, c) in input.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                result.push(input[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    result.push(input[start..].trim());
    result
}
fn name<'a>(raw: &'a str, names: &'a Value) -> &'a str {
    names[raw].as_str().unwrap_or(raw)
}
fn evaluate(raw: &str, row: &Value, names: &Value, values: &Value) -> Value {
    let raw = raw.trim();
    if let Some((left, right)) = raw.rsplit_once(" + ") {
        return json!(
            evaluate(left, row, names, values).as_u64().unwrap()
                + evaluate(right, row, names, values).as_u64().unwrap()
        );
    }
    if raw.starts_with("if_not_exists(") {
        let args = split_assignments(&raw[14..raw.len() - 1]);
        return row
            .get(name(args[0], names))
            .cloned()
            .unwrap_or_else(|| evaluate(args[1], row, names, values));
    }
    if raw.starts_with(':') {
        values[raw].clone()
    } else {
        row[name(raw, names)].clone()
    }
}
fn update(row: &mut Value, input: &Value) {
    let expression = input["UpdateExpression"].as_str().unwrap();
    let names = &input["ExpressionAttributeNames"];
    let values = &input["ExpressionAttributeValues"];
    let (set, add) = if let Some(s) = expression.strip_prefix("ADD ") {
        let (a, s) = s.split_once(" SET ").unwrap();
        (Some(s), Some(a))
    } else {
        (expression.strip_prefix("SET "), None)
    };
    if let Some(set) = set {
        for entry in split_assignments(set) {
            let (attr, rhs) = entry.split_once(" = ").unwrap();
            let value = evaluate(rhs, row, names, values);
            row[name(attr, names)] = value;
        }
    }
    if let Some(add) = add {
        let (attr, rhs) = add.split_once(' ').unwrap();
        let attr = name(attr, names);
        row[attr] = json!(
            row[attr].as_u64().unwrap_or(0) + evaluate(rhs, row, names, values).as_u64().unwrap()
        );
    }
}
#[derive(Default)]
pub struct Memory {
    pub rows: Mutex<BTreeMap<String, Value>>,
    pub requests: Mutex<Vec<(Operation, Value)>>,
    pub failure: Mutex<Option<StoreError>>,
}
impl Memory {
    pub fn insert(&self, item: Value) {
        self.rows.lock().unwrap().insert(id(&item), item);
    }
    pub fn item(&self, key: Key) -> Value {
        self.rows.lock().unwrap()[&id(&json!(key))].clone()
    }
    pub fn assert_row(&self, name: &str) {
        let expected = fixture(name);
        let mut actual = self
            .rows
            .lock()
            .unwrap()
            .get(&id(&expected))
            .cloned()
            .unwrap();
        if name == "selection-client" {
            let id = uuid::Uuid::parse_str(actual["switchId"].as_str().unwrap()).unwrap();
            assert_eq!(id.get_version_num(), 4);
            actual["switchId"] = expected["switchId"].clone();
        }
        assert_eq!(actual, expected, "fixture {name}");
    }
}
#[async_trait]
impl DocumentStore for Memory {
    async fn execute(&self, op: Operation, input: Value) -> Result<Value, StoreError> {
        self.requests.lock().unwrap().push((op, input.clone()));
        if let Some(e) = self.failure.lock().unwrap().take() {
            return Err(e);
        }
        let mut rows = self.rows.lock().unwrap();
        Ok(match op {
            Operation::Put => {
                rows.insert(id(&input["Item"]), input["Item"].clone());
                json!({})
            }
            Operation::Get => rows
                .get(&id(&input["Key"]))
                .map(|v| json!({"Item":v}))
                .unwrap_or(json!({})),
            Operation::Delete => rows
                .remove(&id(&input["Key"]))
                .map(|v| json!({"Attributes":v}))
                .unwrap_or(json!({})),
            Operation::Update => {
                let r = rows
                    .entry(id(&input["Key"]))
                    .or_insert(input["Key"].clone());
                update(r, &input);
                json!({"Attributes":r})
            }
            Operation::Query => {
                let values = &input["ExpressionAttributeValues"];
                let items: Vec<_> = rows
                    .values()
                    .filter(|v| {
                        if input["IndexName"] == "credentialId-index" {
                            v["credentialId"] == values[":cid"]
                        } else if input["IndexName"] == "email-index" {
                            v["email"] == values[":email"] && v["sk"] == "PROFILE"
                        } else {
                            v["pk"] == values[":pk"]
                                && v["sk"]
                                    .as_str()
                                    .unwrap()
                                    .starts_with(values[":skPrefix"].as_str().unwrap())
                        }
                    })
                    .cloned()
                    .collect();
                json!({"Items":items})
            }
            Operation::Scan => {
                json!({"Items":rows.values().filter(|v|v["sk"]==input["ExpressionAttributeValues"][":sk"]).cloned().collect::<Vec<_>>()})
            }
            Operation::Transact => {
                for action in input["TransactItems"].as_array().unwrap() {
                    if let Some(u) = action.get("Put") {
                        rows.insert(id(&u["Item"]), u["Item"].clone());
                    }
                    if let Some(u) = action.get("Delete") {
                        rows.remove(&id(&u["Key"]));
                    }
                    if let Some(u) = action.get("Update") {
                        let row = rows.entry(id(&u["Key"])).or_insert(u["Key"].clone());
                        update(row, u);
                    }
                }
                json!({})
            }
        })
    }
}
pub fn repository() -> Repository<Memory> {
    Repository {
        store: Memory::default(),
        users: "Auth-UserProfiles".into(),
        exchanges: "Auth-ExchangeCodes".into(),
        audit: "Audit-Log".into(),
        stake: Vec::new(),
    }
}
pub fn pending(name: &str) -> PendingEmailChange {
    serde_json::from_value(fixture(name)).unwrap()
}
