//! Auth-owned passkey persistence contracts. Public key remains base64url COSE;
//! no private authenticator material is accepted or stored.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyCredential {
    pub user_id: String,
    pub credential_id: String,
    /// Exact registered WebAuthn user handle (base64url). Migration preserves old
    /// subject-based handles while ownership uses the stable application user ID.
    pub user_handle: String,
    pub cognito_username: String,
    pub email: String,
    pub public_key: String,
    pub counter: u32,
    pub transports: Vec<String>,
    pub backup_eligible: bool,
    pub backed_up: bool,
    pub friendly_name: String,
    pub rp_id: String,
    pub created_at_epoch_seconds: u64,
    pub last_used_at_epoch_seconds: Option<u64>,
    /// Optimistic version also protects authenticators with a zero counter.
    pub version: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyChallenge {
    pub challenge_id: String,
    pub user_id: Option<String>,
    pub client_id: String,
    pub rp_id: String,
    pub origins: Vec<String>,
    pub kind: PasskeyChallengeKind,
    /// Versioned, server-only library ceremony state; never accepted from a browser.
    pub state_json: String,
    pub expires_at_epoch_seconds: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PasskeyChallengeKind {
    AuthenticationV1,
    RegistrationV1,
}

/// Server-created discovery audit. The persistence adapter restricts disclosure to Admin.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyDiscoveryAudit {
    pub audit_id: String,
    pub user_id: String,
    pub email: String,
    pub credential_id: String,
    pub rp_id: String,
    pub occurred_at_epoch_seconds: u64,
}
/// Atomic per-credential fixed-minute rate window; five accepted resolutions per minute.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyDiscoveryRateWindow {
    pub credential_id: String,
    pub window_epoch_minutes: u64,
    pub count: u64,
    pub expires_at_epoch_seconds: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum WebAuthnCredentialType {
    #[serde(rename = "public-key")]
    PublicKey,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum WebAuthnAttachment {
    #[serde(rename = "platform")]
    Platform,
    #[serde(rename = "cross-platform")]
    CrossPlatform,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum WebAuthnVerification {
    #[serde(rename = "preferred")]
    Preferred,
    #[serde(rename = "required")]
    Required,
    #[serde(rename = "discouraged")]
    Discouraged,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum WebAuthnTransport {
    #[serde(rename = "ble")]
    Ble,
    #[serde(rename = "cable")]
    Cable,
    #[serde(rename = "hybrid")]
    Hybrid,
    #[serde(rename = "internal")]
    Internal,
    #[serde(rename = "nfc")]
    Nfc,
    #[serde(rename = "smart-card")]
    SmartCard,
    #[serde(rename = "usb")]
    Usb,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnCredentialProperties {
    #[serde(rename = "rk")]
    pub rk: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnExtensions {
    #[serde(rename = "appid")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appid: Option<bool>,
    #[serde(rename = "credProps")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cred_props: Option<WebAuthnCredentialProperties>,
    #[serde(rename = "hmacCreateSecret")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hmac_create_secret: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnAssertionResponse {
    #[serde(rename = "authenticatorData")]
    pub authenticator_data: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_j_s_o_n: String,
    #[serde(rename = "signature")]
    pub signature: String,
    #[serde(rename = "userHandle")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_handle: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnAssertion {
    #[serde(rename = "id")]
    pub id: String,
    #[serde(rename = "rawId")]
    pub raw_id: String,
    #[serde(rename = "type")]
    pub r#type: WebAuthnCredentialType,
    #[serde(rename = "response")]
    pub response: WebAuthnAssertionResponse,
    #[serde(rename = "authenticatorAttachment")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authenticator_attachment: Option<WebAuthnAttachment>,
    #[serde(rename = "clientExtensionResults")]
    pub client_extension_results: WebAuthnExtensions,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnCredentialDescriptor {
    #[serde(rename = "id")]
    pub id: String,
    #[serde(rename = "type")]
    pub r#type: WebAuthnCredentialType,
    #[serde(rename = "transports")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transports: Option<Vec<WebAuthnTransport>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAuthnRequestOptions {
    #[serde(rename = "challenge")]
    pub challenge: String,
    #[serde(rename = "rpId")]
    pub rp_id: String,
    #[serde(rename = "timeout")]
    pub timeout: u64,
    #[serde(rename = "userVerification")]
    pub user_verification: WebAuthnVerification,
    #[serde(rename = "allowCredentials")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_credentials: Option<Vec<WebAuthnCredentialDescriptor>>,
}

pub fn validate(name: &str, value: &serde_json::Value) -> Result<(), String> {
    static SCHEMA: std::sync::LazyLock<jsonschema::Validator> = std::sync::LazyLock::new(|| {
        let schema: serde_json::Value =
            serde_json::from_str(include_str!("../../contracts/passkey.schema.json"))
                .expect("bundled schema parses");
        jsonschema::validator_for(&schema).expect("bundled passkey schema compiles")
    });
    if name != "WebAuthnAssertion" || !SCHEMA.is_valid(value) {
        return Err("Invalid WebAuthn assertion contract".into());
    }
    Ok(())
}

/// Successful /auth/validate-selection response. Selection validity is separate
/// from authorization for the consuming application's business operation.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValidatedSelection {
    pub valid: bool,
    pub sub: String,
    pub application_id: String,
    pub client_id: Option<String>,
    pub vendor: String,
    pub switch_id: String,
}
