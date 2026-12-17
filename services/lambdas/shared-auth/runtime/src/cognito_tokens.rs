//! Cognito remains the authenticator and token issuer. This V2 trigger only
//! returns Cognito customization instructions; it never creates a session or JWT.
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use uuid::Uuid;

pub const SELF_ATTRIBUTE_SCOPE: &str = "aws.cognito.signin.user.admin";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TokenError {
    InvalidConfiguration,
    UnsupportedEvent,
    WrongIdentityBoundary,
    IdentityModelDrift,
    InvalidResponse,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TriggerConfig {
    pub pre_token: PreTokenConfig,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreTokenConfig {
    pub region: String,
    pub user_pool_id: String,
    pub allowed_client_ids: Vec<String>,
}

impl PreTokenConfig {
    pub fn validate(&self) -> Result<(), TokenError> {
        let pool_matches = self
            .user_pool_id
            .split_once('_')
            .is_some_and(|(region, id)| {
                region == self.region
                    && !id.is_empty()
                    && id.bytes().all(|b| b.is_ascii_alphanumeric())
            });
        let mut clients = HashSet::new();
        if self.region.is_empty()
            || self.region.len() > 32
            || !self
                .region
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || !pool_matches
            || self.user_pool_id.len() > 128
            || self.allowed_client_ids.is_empty()
            || self.allowed_client_ids.len() > 20
            || self.allowed_client_ids.iter().any(|id| {
                id.is_empty()
                    || id.len() > 128
                    || !id.bytes().all(|b| b.is_ascii_alphanumeric())
                    || !clients.insert(id)
            })
        {
            return Err(TokenError::InvalidConfiguration);
        }
        Ok(())
    }
}

fn canonical_uuid(value: Option<&str>) -> bool {
    value.is_some_and(|value| {
        Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && id.to_string() == value)
    })
}

fn empty_or_absent(value: Option<&Value>) -> bool {
    value.is_none_or(|value| value.is_null() || value.as_array().is_some_and(Vec::is_empty))
}

fn response_object(
    value: &mut Value,
    documented_empty_array: bool,
) -> Result<&mut Map<String, Value>, TokenError> {
    if value.is_null() || (documented_empty_array && value.as_array().is_some_and(Vec::is_empty)) {
        *value = json!({});
    }
    value.as_object_mut().ok_or(TokenError::InvalidResponse)
}

/// Fail closed on a V1 event: that event version cannot remove access-token scopes.
/// Preserve Cognito's request, subject, username and unrelated customization fields.
pub fn enforce(config: &PreTokenConfig, mut event: Value) -> Result<Value, TokenError> {
    config.validate()?;
    if event.get("version").and_then(Value::as_str) != Some("2")
        || !matches!(
            event.get("triggerSource").and_then(Value::as_str),
            Some(
                "TokenGeneration_Authentication"
                    | "TokenGeneration_RefreshTokens"
                    | "TokenGeneration_HostedAuth"
                    | "TokenGeneration_NewPasswordChallenge"
                    | "TokenGeneration_AuthenticateDevice"
            )
        )
    {
        return Err(TokenError::UnsupportedEvent);
    }
    let client = event
        .pointer("/callerContext/clientId")
        .and_then(Value::as_str);
    if event.get("region").and_then(Value::as_str) != Some(&config.region)
        || event.get("userPoolId").and_then(Value::as_str) != Some(&config.user_pool_id)
        || !client.is_some_and(|client| config.allowed_client_ids.iter().any(|id| id == client))
    {
        return Err(TokenError::WrongIdentityBoundary);
    }
    let attributes = event
        .pointer("/request/userAttributes")
        .and_then(Value::as_object)
        .ok_or(TokenError::IdentityModelDrift)?;
    if !canonical_uuid(event.get("userName").and_then(Value::as_str))
        || !canonical_uuid(attributes.get("sub").and_then(Value::as_str))
        || attributes.keys().any(|key| {
            !["sub", "cognito:user_status", "email", "email_verified"].contains(&key.as_str())
        })
        || attributes
            .get("cognito:user_status")
            .is_some_and(|value| value.as_str() != Some("CONFIRMED"))
    {
        return Err(TokenError::IdentityModelDrift);
    }
    if let Some(groups) = event
        .pointer("/request/groupConfiguration")
        .filter(|value| !value.is_null())
    {
        let groups = groups.as_object().ok_or(TokenError::IdentityModelDrift)?;
        if !empty_or_absent(groups.get("groupsToOverride"))
            || !empty_or_absent(groups.get("iamRolesToOverride"))
            || groups
                .get("preferredRole")
                .is_some_and(|value| !value.is_null() && value.as_str() != Some(""))
        {
            return Err(TokenError::IdentityModelDrift);
        }
    }

    let object = event.as_object_mut().ok_or(TokenError::UnsupportedEvent)?;
    let response = response_object(object.entry("response").or_insert_with(|| json!({})), false)?;
    let overrides = response_object(
        response
            .entry("claimsAndScopeOverrideDetails")
            .or_insert(Value::Null),
        true,
    )?;
    let access = response_object(
        overrides
            .entry("accessTokenGeneration")
            .or_insert(Value::Null),
        false,
    )?;
    if let Some(added) = access
        .get_mut("scopesToAdd")
        .filter(|value| !value.is_null())
    {
        let added = added.as_array_mut().ok_or(TokenError::InvalidResponse)?;
        if added.iter().any(|value| !value.is_string()) {
            return Err(TokenError::InvalidResponse);
        }
        added.retain(|value| value.as_str() != Some(SELF_ATTRIBUTE_SCOPE));
    }
    let suppressed = access
        .entry("scopesToSuppress")
        .or_insert_with(|| json!([]));
    if suppressed.is_null() {
        *suppressed = json!([]);
    }
    let suppressed = suppressed
        .as_array_mut()
        .ok_or(TokenError::InvalidResponse)?;
    if suppressed.iter().any(|value| !value.is_string()) {
        return Err(TokenError::InvalidResponse);
    }
    if !suppressed
        .iter()
        .any(|value| value.as_str() == Some(SELF_ATTRIBUTE_SCOPE))
    {
        suppressed.push(Value::String(SELF_ATTRIBUTE_SCOPE.into()));
    }
    Ok(event)
}
