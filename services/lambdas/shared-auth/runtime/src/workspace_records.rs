//! Workspace persistence DTOs. No domain envelopes or extra identity namespace.
//! Source-derived expectations live in ../../fixtures/workspace, captured before this port.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Key {
    pub pk: String,
    pub sk: String,
}
impl Key {
    pub fn user(sub: &str, sk: impl Into<String>) -> Self {
        Self {
            pk: format!("USER#{sub}"),
            sk: sk.into(),
        }
    }
    pub fn passkey(sub: &str, credential_id: &str) -> Self {
        // Authorized change 2. Hash the encoded credential ID exactly as received.
        let digest = Sha256::digest(credential_id.as_bytes());
        Self::user(sub, format!("PASSKEY#{digest:x}"))
    }
    pub fn challenge(id: &str) -> Self {
        Self {
            pk: format!("CHALLENGE#{id}"),
            sk: "CHALLENGE".into(),
        }
    }
    pub fn selection(sub: &str, client: &str, session: &str) -> Self {
        Self::user(sub, format!("SELECTION#{client}#{session}"))
    }
}

/// The caller supplies one captured clock instant for ISO and epoch attributes.
#[derive(Clone, Debug)]
pub struct Instant {
    pub iso: String,
    pub epoch_seconds: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(flatten)]
    pub key: Key,
    pub first_name: String,
    pub last_name: String,
    pub email: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_by: Option<String>,
}
pub fn normalize_email(value: &str) -> String {
    value.trim().to_lowercase()
}
fn sentence_case(value: &str) -> String {
    let value = value.trim();
    let mut chars = value.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase(),
    }
}
impl Profile {
    /// Workspace updateProfile uses PutItem: it intentionally drops creation metadata,
    /// and preserves the stored email rather than accepting the submitted email.
    pub fn update(sub: &str, first: &str, last: &str, stored_email: &str, now: &Instant) -> Self {
        Self {
            key: Key::user(sub, "PROFILE"),
            first_name: sentence_case(first),
            last_name: sentence_case(last),
            email: normalize_email(stored_email),
            updated_at: now.iso.clone(),
            created_at: None,
            updated_by: None,
        }
    }
    /// services.ts grantSignupClientAdminAccess preserves supplied names on creation.
    pub fn create(
        sub: &str,
        first: &str,
        last: &str,
        email: &str,
        actor: &str,
        now: &Instant,
    ) -> Self {
        Self {
            key: Key::user(sub, "PROFILE"),
            first_name: first.into(),
            last_name: last.into(),
            email: email.to_lowercase(),
            updated_at: now.iso.clone(),
            created_at: Some(now.iso.clone()),
            updated_by: Some(actor.into()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppGrant {
    #[serde(flatten)]
    pub key: Key,
    pub granted_at: String,
    pub granted_by: String,
}
impl AppGrant {
    pub fn new(sub: &str, app: &str, actor: &str, now: &Instant) -> Self {
        Self {
            key: Key::user(sub, format!("APP#{app}")),
            granted_at: now.iso.clone(),
            granted_by: actor.into(),
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientMembership {
    #[serde(flatten)]
    pub key: Key,
    pub client_id: String,
    pub email: String,
    pub vendor: String,
    pub roles: Vec<String>,
    pub granted_at: String,
    pub granted_by: String,
    pub roles_updated_at: String,
    pub roles_updated_by: String,
}
impl ClientMembership {
    pub fn new(
        sub: &str,
        client: &str,
        email: &str,
        vendor: &str,
        roles: Vec<String>,
        actor: &str,
        now: &Instant,
    ) -> Self {
        Self {
            key: Key::user(sub, format!("CLIENT#{client}")),
            client_id: client.into(),
            email: email.to_lowercase(),
            vendor: vendor.into(),
            roles,
            granted_at: now.iso.clone(),
            granted_by: actor.into(),
            roles_updated_at: now.iso.clone(),
            roles_updated_by: actor.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeviceType {
    SingleDevice,
    MultiDevice,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInput {
    pub user_id: String,
    pub cognito_username: String,
    pub email: String,
    pub credential_id: String,
    pub public_key: String,
    pub counter: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transports: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_type: Option<DeviceType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backed_up: Option<bool>,
    pub friendly_name: String,
    pub rp_id: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    #[serde(flatten)]
    pub key: Key,
    #[serde(flatten)]
    pub material: CredentialInput,
    pub brand: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
}
impl Credential {
    pub fn new(material: CredentialInput, now: &Instant) -> Self {
        Self {
            key: Key::passkey(&material.user_id, &material.credential_id),
            brand: material.rp_id.clone(),
            material,
            created_at: now.iso.clone(),
            updated_at: now.iso.clone(),
            last_used_at: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ceremony {
    Registration,
    Authentication,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Challenge {
    #[serde(flatten)]
    pub key: Key,
    pub challenge_id: String,
    pub challenge: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    pub rp_id: String,
    pub origin: String,
    #[serde(rename = "type")]
    pub ceremony: Ceremony,
    pub ttl: u64,
    pub created_at: String,
}
impl Challenge {
    pub fn new(
        id: &str,
        challenge: &str,
        user: Option<&str>,
        rp: &str,
        origin: &str,
        ceremony: Ceremony,
        now: &Instant,
    ) -> Self {
        Self {
            key: Key::challenge(id),
            challenge_id: id.into(),
            challenge: challenge.into(),
            user_id: user.map(str::to_owned),
            rp_id: rp.into(),
            origin: origin.into(),
            ceremony,
            ttl: now.epoch_seconds + 300,
            created_at: now.iso.clone(),
        }
    }
    /// Workspace getChallenge considers ttl == now valid (strictly less is expired).
    pub fn expired(&self, now: u64) -> bool {
        self.ttl < now
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    #[serde(flatten)]
    pub key: Key,
    pub user_sub: String,
    pub app_client_id: String,
    pub application_id: String,
    pub switch_id: String,
    pub session_id: String,
    pub kind: String,
    pub company_id: String,
    pub created_at: String,
    pub ttl: u64,
}
impl Selection {
    pub fn client(
        sub: &str,
        app_client: &str,
        session: &str,
        application: &str,
        client: &str,
        now: &Instant,
    ) -> Self {
        Self {
            key: Key::selection(sub, app_client, session),
            user_sub: sub.into(),
            app_client_id: app_client.into(),
            application_id: application.into(),
            switch_id: uuid::Uuid::new_v4().to_string(),
            session_id: session.into(),
            kind: "client".into(),
            company_id: client.into(),
            created_at: now.iso.clone(),
            ttl: now.epoch_seconds + 30 * 86400,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EmailStep {
    VerifyCurrent,
    VerifyNew,
    VerifyingNew,
}
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingEmailChange {
    #[serde(flatten)]
    pub key: Key,
    pub change_id: String,
    pub current_email: String,
    pub new_email: String,
    pub current_otp: String,
    pub step: EmailStep,
    pub created_at: String,
    pub ttl: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_otp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempts: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_resend_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resend_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cognito_updated: Option<bool>,
}
pub fn hash_otp(code: &str) -> String {
    format!("{:x}", Sha256::digest(code.as_bytes()))
}
impl PendingEmailChange {
    pub fn start(sub: &str, id: &str, current: &str, new: &str, code: &str, now: &Instant) -> Self {
        Self {
            key: Key::user(sub, "PENDING_EMAIL_CHANGE"),
            change_id: id.into(),
            current_email: normalize_email(current),
            new_email: normalize_email(new),
            current_otp: hash_otp(code),
            step: EmailStep::VerifyCurrent,
            created_at: now.iso.clone(),
            ttl: now.epoch_seconds + 900,
            new_otp: None,
            attempts: None,
            current_resend_count: None,
            resend_count: None,
            cognito_updated: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub id_token: String,
    pub access_token: String,
    pub refresh_token: String,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeCode {
    pub code: String,
    pub tokens: Tokens,
    pub email: String,
    pub protocol_version: u8,
    pub redirect_uri: String,
    pub portal_origin: String,
    pub state: String,
    pub verifier: String,
    pub created_at: String,
    pub ttl: u64,
}
