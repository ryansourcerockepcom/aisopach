use super::*;
use serde_json::{Value, json};
pub fn metadata(config: &OAuthConfig) -> Value {
    let mut scopes: std::collections::BTreeSet<_> = config
        .resources
        .iter()
        .flat_map(|r| r.scopes.iter().map(|s| s.value.clone()))
        .collect();
    if config.clients.iter().any(|c| c.refresh_tokens) {
        scopes.insert("offline_access".into());
    }
    json!({"issuer":config.issuer,"authorization_endpoint":format!("{}/authorize",config.issuer),"token_endpoint":format!("{}/token",config.issuer),
        "revocation_endpoint":format!("{}/revoke",config.issuer),"jwks_uri":format!("{}/jwks",config.issuer),
        "response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],"token_endpoint_auth_methods_supported":["none"],
        "revocation_endpoint_auth_methods_supported":["none"],"code_challenge_methods_supported":["S256"],"authorization_response_iss_parameter_supported":true,"scopes_supported":scopes})
}
pub fn metadata_path(config: &OAuthConfig) -> Result<String, OAuthError> {
    let issuer = url::Url::parse(&config.issuer).map_err(|_| OAuthError::InvalidRequest)?;
    Ok(format!(
        "/.well-known/oauth-authorization-server{}",
        issuer.path()
    ))
}
