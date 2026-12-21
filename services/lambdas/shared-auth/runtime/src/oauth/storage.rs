//! Module-owned rows, conditional transitions and audits. No raw bearer secret is stored.
use super::*;
use crate::{
    workspace_records::Key,
    workspace_store::{DocumentStore, Operation, Repository},
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
pub(super) fn grant_key(sub: &str, id: &str) -> Key {
    Key::user(sub, format!("OAUTH_DELEGATION#{id}"))
}
pub(super) fn encode(v: &impl Serialize) -> Result<Value, OAuthError> {
    serde_json::to_value(v).map_err(|_| OAuthError::Unavailable)
}
fn condition(table: &str, key: Value, row: &Value) -> Result<Value, OAuthError> {
    let mut names = serde_json::Map::new();
    let mut values = serde_json::Map::new();
    let mut clauses = Vec::new();
    for (i, (field, value)) in row
        .as_object()
        .ok_or(OAuthError::Unavailable)?
        .iter()
        .enumerate()
    {
        let name = format!("#f{i}");
        let parameter = format!(":v{i}");
        names.insert(name.clone(), field.clone().into());
        values.insert(parameter.clone(), value.clone());
        clauses.push(format!("{name} = {parameter}"));
    }
    if clauses.is_empty() {
        return Err(OAuthError::Unavailable);
    }
    Ok(
        json!({"TableName":table,"Key":key,"ConditionExpression":clauses.join(" AND "),"ExpressionAttributeNames":names,"ExpressionAttributeValues":values}),
    )
}
pub(super) fn observed(table: &str, key: &Key, row: &Value) -> Result<Value, OAuthError> {
    Ok(json!({"ConditionCheck":condition(table,encode(key)?,row)?}))
}
pub(super) fn replace(
    table: &str,
    key: Value,
    before: &impl Serialize,
    after: &impl Serialize,
) -> Result<Value, OAuthError> {
    let mut p = condition(table, key, &encode(before)?)?;
    p.as_object_mut().unwrap().remove("Key");
    p["Item"] = encode(after)?;
    Ok(json!({"Put":p}))
}
pub(super) fn append(table: &str, item: Value, partition: &str) -> Value {
    json!({"Put":{"TableName":table,"Item":item,"ConditionExpression":"attribute_not_exists(#pk)","ExpressionAttributeNames":{"#pk":partition}}})
}
pub(super) struct Storage<'a, S> {
    pub repo: &'a Repository<S>,
}
impl<S: DocumentStore> Storage<'_, S> {
    pub async fn exchange<T: DeserializeOwned>(
        &self,
        kind: &str,
        secret: &str,
    ) -> Result<T, OAuthError> {
        let key = super::protocol::secret_key(kind, secret)?;
        let v = self
            .repo
            .store
            .execute(
                Operation::Get,
                json!({"TableName":self.repo.exchanges,"Key":{"code":key},"ConsistentRead":true}),
            )
            .await?;
        let row = v.get("Item").ok_or(OAuthError::InvalidGrant)?;
        if row.get("code").and_then(Value::as_str) != Some(key.as_str()) {
            return Err(OAuthError::Unavailable);
        }
        serde_json::from_value(row.clone()).map_err(|_| OAuthError::Unavailable)
    }
    pub async fn authorization(
        &self,
        secret: &str,
        now: u64,
    ) -> Result<AuthorizationRecord, OAuthError> {
        let r: AuthorizationRecord = self.exchange("REQUEST", secret).await?;
        if r.format_version != 1
            || r.record_kind != "oauthAuthorizationRequestV1"
            || r.ttl <= now
            || r.consumed
        {
            return Err(OAuthError::InvalidRequest);
        }
        Ok(r)
    }
    pub async fn transact(&self, items: Vec<Value>) -> Result<(), OAuthError> {
        self.repo
            .store
            .execute(Operation::Transact, json!({"TransactItems":items}))
            .await?;
        Ok(())
    }
    pub fn event(&self, action: &str, grant: &Delegation, now: u64) -> Result<Value, OAuthError> {
        self.audit(action, &grant.id, &grant.subject, &grant.business_id, now,
            json!({"connectionId":grant.id,"oauthClientId":grant.oauth_client_id,"applicationId":grant.application_id,"businessId":grant.business_id,"resource":grant.resource,"scopes":grant.scopes,"active":grant.active,"authorizationRevision":grant.authorization_revision}))
    }
    pub fn audit(
        &self,
        action: &str,
        entity: &str,
        actor: &str,
        business: &str,
        now: u64,
        image: Value,
    ) -> Result<Value, OAuthError> {
        let t = chrono::DateTime::from_timestamp(
            i64::try_from(now).map_err(|_| OAuthError::Unavailable)?,
            0,
        )
        .ok_or(OAuthError::Unavailable)?;
        let iso = t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let row = json!({"pk":format!("MONTH#{}",&iso[..7]),"sk":format!("{}#{}",iso,uuid::Uuid::new_v4()),"tableName":"Auth-OAuth","source":"oauth","action":action,
            "entityId":entity,"actor":actor,"clientId":business,"timestamp":iso,"oldImage":null,"newImage":image});
        Ok(append(&self.repo.audit, row, "pk"))
    }
}
