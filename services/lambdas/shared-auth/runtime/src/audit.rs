//! Workspace audit records go to the consuming application's audit table, not Auth.
use crate::workspace_records::Instant;
use serde_json::{Value, json};
/// Existing persisted values; selected only from Cognito's verified custom challenge.
#[derive(Clone, Copy, Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LoginMethod {
    EmailOtp,
    PasskeyDiy,
}

pub fn identity(
    action: &str,
    sub: &str,
    email: Option<&str>,
    client: &str,
    details: Value,
    id: &str,
    now: &Instant,
) -> Value {
    json!({"pk":format!("MONTH#{}",&now.iso[..7]),"sk":format!("{}#{id}",now.iso),"tableName":"Auth-Login","action":action,
        "entityId":sub,"entityName":email,"actor":email.unwrap_or(sub),"oldImage":null,"newImage":details,"timestamp":now.iso,"clientId":client,"source":"cognito"})
}
pub fn discover(
    sub: &str,
    email: &str,
    rp: &str,
    credential: &str,
    ip: Option<&str>,
    id: &str,
    now: &Instant,
) -> Value {
    let mut image = json!({"rpId":rp,"credentialId":credential});
    if let Some(ip) = ip {
        image["ipAddress"] = ip.into();
    }
    json!({"pk":format!("MONTH#{}",&now.iso[..7]),"sk":format!("{}#{id}",now.iso),"tableName":"Auth-Login","action":"PASSKEY_SIGNIN_DISCOVER_RESOLVE",
        "entityId":sub,"entityName":email,"actor":email,"oldImage":null,"newImage":image,"timestamp":now.iso,
        "updatedBy":"system:LambdaAuthPasskeyDiscoverResolve","expiresAt":now.epoch_seconds+365*86400})
}

/// CloudWatch parses this EMF document. Source and count names match Workspace;
/// the namespace is the consuming project's configured resource name.
pub fn metrics(namespace: &str, written: u64, failed: u64, milliseconds: i64) -> Value {
    json!({"_aws":{"Timestamp":milliseconds,"CloudWatchMetrics":[{"Namespace":namespace,"Dimensions":[["Source"]],
        "Metrics":[{"Name":"RowsWritten","Unit":"Count"},{"Name":"WriteFailed","Unit":"Count"}]}]},
        "Source":"cognito","RowsWritten":written,"WriteFailed":failed})
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SupportReason {
    ClientAdminRequest,
    InitialAccountSetup,
    AccountRecovery,
    SecurityResponse,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SupportAuthorization {
    pub authorization_reason: SupportReason,
    #[serde(
        default,
        deserialize_with = "trim_authorized_by",
        skip_serializing_if = "Option::is_none"
    )]
    pub authorized_by: Option<String>,
}
fn trim_authorized_by<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    use serde::Deserialize;
    Ok(Option::<String>::deserialize(deserializer)?.map(|name| name.trim().to_owned()))
}
impl SupportAuthorization {
    pub fn validate(&self) -> Result<(), crate::flows::Error> {
        if self.authorization_reason == SupportReason::ClientAdminRequest
            && self.authorized_by.is_none()
        {
            return Err(crate::flows::Error::Invalid);
        }
        if let Some(name) = &self.authorized_by {
            let name = name.trim();
            if name.is_empty()
                || name.encode_utf16().count() > 120
                || !regex::Regex::new(r"^[\p{L}\p{M}][\p{L}\p{M} .,'’()&/-]*$")
                    .map_err(|_| crate::flows::Error::Unavailable)?
                    .is_match(name)
            {
                return Err(crate::flows::Error::Invalid);
            }
        }
        Ok(())
    }
}
#[derive(Clone, Copy)]
pub enum MembershipAction {
    Create,
    PermissionChange,
    Delete,
}
pub fn membership(
    action: MembershipAction,
    sub: &str,
    email: &str,
    client: &str,
    actor: &str,
    support: Option<&SupportAuthorization>,
    previous: &[String],
    next: &[String],
    id: &str,
    now: &Instant,
) -> Value {
    let role_change = matches!(action, MembershipAction::PermissionChange);
    let mut image = json!({"eventType":if support.is_some(){"support-user-access.v1"}else{"client-user-access.v1"},"affectedUserEmail":email});
    if let Some(reason) = support {
        image["supportAuthorization"] = json!(reason);
        if role_change {
            image["roles"] = json!(next);
        }
    }
    json!({"pk":format!("MONTH#{}",&now.iso[..7]),"sk":format!("{}#{id}",now.iso),"timestamp":now.iso,
        "tableName":"Auth-UserProfiles","action":match action { MembershipAction::Create=>"USER_CREATE",MembershipAction::PermissionChange=>"PERMISSION_CHANGE",MembershipAction::Delete=>"USER_DELETE" },
        "entityId":format!("USER#{sub}"),"entityName":email,"actor":actor,
        "oldImage":if role_change {json!({"roles":previous})}else{Value::Null},"newImage":image,"clientId":client,
        "source":if support.is_some(){"admin-event"}else{"client-event"}})
}
