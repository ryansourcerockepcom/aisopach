//! Read-only consumer directory binding. No Auth records or directory writes.
use crate::{
    flows::Error,
    workspace_store::{DocumentStore, Operation},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn pk_attribute() -> String {
    "clientId".into()
}
fn pk_template() -> String {
    "{id}".into()
}
fn name_path() -> String {
    "businessName".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientDirectory {
    pub table_name: String,
    #[serde(default = "pk_attribute")]
    pub partition_key_attribute: String,
    #[serde(default = "pk_template")]
    pub partition_key_value_template: String,
    #[serde(default)]
    pub sort_key_attribute: Option<String>,
    #[serde(default)]
    pub sort_key_value: Option<String>,
    #[serde(default = "name_path")]
    pub display_name_path: String,
}
fn attribute(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
fn text(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.trim() == value
        && !value.chars().any(char::is_control)
}
impl ClientDirectory {
    pub fn validate(&self) -> Result<(), Error> {
        let template = &self.partition_key_value_template;
        let literal = template.replace("{id}", "");
        if !(3..=255).contains(&self.table_name.len())
            || !self
                .table_name
                .bytes()
                .next()
                .is_some_and(|b| b.is_ascii_alphanumeric())
            || !self
                .table_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            || !attribute(&self.partition_key_attribute)
            || !text(template, 1024)
            || template.matches("{id}").count() != 1
            || literal.contains(['{', '}'])
            || self.display_name_path.len() > 1024
            || self.display_name_path.split('.').count() > 32
            || !self.display_name_path.split('.').all(attribute)
        {
            return Err(Error::Invalid);
        }
        match (&self.sort_key_attribute, &self.sort_key_value) {
            (None, None) => {}
            (Some(attr), Some(value))
                if attribute(attr)
                    && attr != &self.partition_key_attribute
                    && text(value, 1024) => {}
            _ => return Err(Error::Invalid),
        }
        Ok(())
    }
    pub fn key(&self, id: &str) -> Result<Value, Error> {
        self.validate()?;
        let value = self.partition_key_value_template.replace("{id}", id);
        if id.is_empty() || value.len() > 2048 {
            return Err(Error::Invalid);
        }
        let mut key = serde_json::Map::new();
        key.insert(self.partition_key_attribute.clone(), value.into());
        if let (Some(attr), Some(value)) = (&self.sort_key_attribute, &self.sort_key_value) {
            key.insert(attr.clone(), value.clone().into());
        }
        Ok(Value::Object(key))
    }
    pub async fn read_name<S: DocumentStore>(&self, store: &S, id: &str) -> Result<String, Error> {
        let response = store
            .execute(
                Operation::Get,
                json!({"TableName":self.table_name,"Key":self.key(id)?,"ConsistentRead":true}),
            )
            .await?;
        let mut value = response.get("Item").ok_or(Error::Unavailable)?;
        for segment in self.display_name_path.split('.') {
            value = value
                .as_object()
                .and_then(|map| map.get(segment))
                .ok_or(Error::Unavailable)?;
        }
        value
            .as_str()
            .filter(|name| !name.trim().is_empty())
            .map(str::to_owned)
            .ok_or(Error::Unavailable)
    }
}

/// Exact scalar predicates over the consumer's authoritative directory row.
/// They do not infer organization category from a user's Auth grants or roles.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectoryCondition {
    pub path: String,
    pub equals: DirectoryScalar,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum DirectoryScalar {
    Text(String),
    Boolean(bool),
}
impl DirectoryCondition {
    pub fn validate(&self) -> bool {
        self.path.len() <= 1024
            && self.path.split('.').count() <= 32
            && self.path.split('.').all(attribute)
            && match &self.equals {
                DirectoryScalar::Text(s) => text(s, 256),
                DirectoryScalar::Boolean(_) => true,
            }
    }
    pub fn matches(&self, row: &Value) -> bool {
        let mut value = row;
        for part in self.path.split('.') {
            let Some(next) = value.as_object().and_then(|object| object.get(part)) else {
                return false;
            };
            value = next;
        }
        match &self.equals {
            DirectoryScalar::Text(s) => value.as_str() == Some(s),
            DirectoryScalar::Boolean(b) => value.as_bool() == Some(*b),
        }
    }
}
impl ClientDirectory {
    pub async fn eligible<S: DocumentStore>(
        &self,
        store: &S,
        id: &str,
        conditions: &[DirectoryCondition],
    ) -> Result<bool, Error> {
        if conditions.is_empty()
            || conditions.len() > 32
            || conditions.iter().any(|c| !c.validate())
        {
            return Err(Error::Invalid);
        }
        let response = store
            .execute(
                Operation::Get,
                json!({"TableName":self.table_name,"Key":self.key(id)?,"ConsistentRead":true}),
            )
            .await?;
        Ok(response
            .get("Item")
            .is_some_and(|row| conditions.iter().all(|condition| condition.matches(row))))
    }
}
