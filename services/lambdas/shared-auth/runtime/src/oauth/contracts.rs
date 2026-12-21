use crate::workspace_records::Key;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthClient {
    pub id: String,
    pub display_name: String,
    pub redirect_uris: Vec<String>,
    pub allow_loopback_ports: bool,
    pub resource_ids: Vec<String>,
    pub scopes: Vec<String>,
    pub refresh_tokens: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub narrow_requested_scopes: bool,
    #[serde(
        default,
        deserialize_with = "optional_business_ids",
        skip_serializing_if = "Option::is_none"
    )]
    pub allowed_business_ids: Option<Vec<String>>,
}

fn optional_business_ids<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Vec::<String>::deserialize(d).map(Some)
}

impl OAuthClient {
    pub(super) fn allows_business(&self, business: &str) -> bool {
        self.allowed_business_ids
            .as_ref()
            .is_none_or(|ids| ids.iter().any(|id| id == business))
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthScope {
    pub value: String,
    pub description: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthResource {
    pub id: String,
    pub application_id: String,
    pub scopes: Vec<OAuthScope>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthConfig {
    pub format_version: u32,
    pub issuer: String,
    pub consent_uri: String,
    pub access_token_lifetime_seconds: u64,
    pub refresh_token_lifetime_seconds: u64,
    pub clients: Vec<OAuthClient>,
    pub resources: Vec<OAuthResource>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OAuthError {
    InvalidRequest,
    InvalidClient,
    InvalidGrant,
    InvalidScope,
    UnsupportedGrantType,
    Unauthorized,
    AccessDenied,
    BusinessNotAllowed { redirect_uri: String },
    Conflict,
    RateLimited,
    Unavailable,
}
impl OAuthError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::InvalidClient => "invalid_client",
            Self::InvalidGrant => "invalid_grant",
            Self::InvalidScope => "invalid_scope",
            Self::UnsupportedGrantType => "unsupported_grant_type",
            Self::Unauthorized => "invalid_token",
            Self::AccessDenied | Self::BusinessNotAllowed { .. } => "access_denied",
            Self::Conflict => "invalid_request",
            Self::RateLimited | Self::Unavailable => "temporarily_unavailable",
        }
    }
}
impl From<crate::workspace_store::StoreError> for OAuthError {
    fn from(e: crate::workspace_store::StoreError) -> Self {
        match e {
            crate::workspace_store::StoreError::Conflict
            | crate::workspace_store::StoreError::TransactionConflict => Self::Conflict,
            _ => Self::Unavailable,
        }
    }
}

/// OAuth wire names follow the standard, independently of native camelCase DTOs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationRequest {
    pub response_type: String,
    pub client_id: String,
    pub redirect_uri: String,
    pub resource: String,
    pub scope: String,
    pub state: String,
    pub code_challenge: String,
    pub code_challenge_method: String,
}
#[derive(Deserialize)]
#[serde(tag = "grant_type", deny_unknown_fields)]
pub enum TokenRequest {
    #[serde(rename = "authorization_code")]
    AuthorizationCode {
        client_id: String,
        code: String,
        code_verifier: String,
        redirect_uri: String,
        resource: String,
    },
    #[serde(rename = "refresh_token")]
    RefreshToken {
        client_id: String,
        refresh_token: String,
        resource: String,
        scope: Option<String>,
    },
}
/// Do not derive Debug: these values are credentials, never diagnostic metadata.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TokenResponse {
    pub access_token: String,
    pub token_type: String,
    pub expires_in: u64,
    pub scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccessClaims {
    pub format_version: u32,
    pub token_use: String,
    pub iss: String,
    pub aud: String,
    pub sub: String,
    pub client_id: String,
    pub application_id: String,
    pub business_id: String,
    pub connection_id: String,
    pub grant_revision: u64,
    pub scope: String,
    pub jti: String,
    pub iat: u64,
    pub exp: u64,
}
/// Only the signature verifier constructs this process-local proof. A parsed
/// JSON body or gateway claim map cannot become a verified OAuth access token.
pub struct VerifiedAccess(pub(super) AccessClaims);
impl VerifiedAccess {
    pub fn claims(&self) -> &AccessClaims {
        &self.0
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuthorizationRecord {
    pub code: String,
    pub format_version: u32,
    pub record_kind: String,
    pub request: AuthorizationRequest,
    pub consumed: bool,
    pub created_at: u64,
    pub ttl: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Delegation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub business_restriction: Option<Vec<String>>,
    #[serde(flatten)]
    pub key: Key,
    pub format_version: u32,
    pub id: String,
    pub subject: String,
    pub oauth_client_id: String,
    pub cognito_client_id: String,
    pub application_id: String,
    pub business_id: String,
    pub vendor: String,
    pub resource: String,
    pub scopes: Vec<String>,
    pub active: bool,
    pub authorization_revision: u64,
    pub refresh_generation: u64,
    pub created_at: u64,
    pub expires_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodeRecord {
    pub code: String,
    pub format_version: u32,
    pub record_kind: String,
    pub subject: String,
    pub connection_id: String,
    pub oauth_client_id: String,
    pub resource: String,
    pub redirect_uri: String,
    pub challenge: String,
    pub used: bool,
    pub ttl: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshRecord {
    pub code: String,
    pub format_version: u32,
    pub record_kind: String,
    pub subject: String,
    pub connection_id: String,
    pub oauth_client_id: String,
    pub resource: String,
    pub generation: u64,
    pub used: bool,
    pub ttl: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsentView {
    pub format_version: u32,
    pub request_id: String,
    pub context_digest: String,
    pub client_name: String,
    pub resource: String,
    pub application_id: String,
    pub business_id: String,
    pub business_name: String,
    pub scopes: Vec<OAuthScope>,
    pub connection_expires_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsentDecision {
    pub request_id: String,
    pub context_digest: String,
    pub business_id: String,
    pub approve: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuthorizationStart {
    pub request_id: String,
    pub consent_uri: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsentOutcome {
    pub redirect_uri: String,
    pub connection_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValidatedDelegation {
    pub subject: String,
    pub oauth_client_id: String,
    pub connection_id: String,
    pub application_id: String,
    pub business_id: String,
    pub vendor: String,
    pub scopes: Vec<String>,
    pub roles: Vec<String>,
    pub authorization_revision: u64,
    pub expires_at: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthConnectionView {
    pub id: String,
    pub oauth_client_id: String,
    pub client_name: Option<String>,
    pub business_id: String,
    pub resource: String,
    pub scopes: Vec<String>,
    pub active: bool,
    pub created_at: u64,
    pub expires_at: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthConnectionsPage {
    pub connections: Vec<OAuthConnectionView>,
    pub next_cursor: Option<String>,
}
