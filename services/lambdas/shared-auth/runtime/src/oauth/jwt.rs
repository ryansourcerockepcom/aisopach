use super::*;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Jwks {
    keys: Vec<Jwk>,
}
#[derive(Deserialize)]
struct Jwk {
    kid: String,
    kty: String,
    alg: String,
    #[serde(rename = "use")]
    usage: String,
    n: String,
    e: String,
}
pub struct TokenVerifier {
    config: OAuthConfig,
    keys: BTreeMap<String, DecodingKey>,
}
impl TokenVerifier {
    pub fn new(config: OAuthConfig, jwks: &str) -> Result<Self, OAuthError> {
        validate_config(&config)?;
        if jwks.len() > 65536 {
            return Err(OAuthError::InvalidRequest);
        }
        let jwks: Jwks = serde_json::from_str(jwks).map_err(|_| OAuthError::InvalidRequest)?;
        let mut keys = BTreeMap::new();
        for key in jwks.keys {
            if key.kty != "RSA"
                || key.alg != "RS256"
                || key.usage != "sig"
                || key.kid.is_empty()
                || key.kid.len() > 200
            {
                return Err(OAuthError::InvalidRequest);
            }
            use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
            let modulus = URL_SAFE_NO_PAD
                .decode(&key.n)
                .map_err(|_| OAuthError::InvalidRequest)?;
            if modulus.len() < 256 || modulus.first().is_none_or(|b| *b < 128) {
                return Err(OAuthError::InvalidRequest);
            }
            let k = DecodingKey::from_rsa_components(&key.n, &key.e)
                .map_err(|_| OAuthError::InvalidRequest)?;
            if keys.insert(key.kid, k).is_some() {
                return Err(OAuthError::InvalidRequest);
            }
        }
        if keys.is_empty() {
            return Err(OAuthError::InvalidRequest);
        }
        Ok(Self { config, keys })
    }
    pub fn verify(
        &self,
        token: &str,
        resource: &str,
        now: u64,
    ) -> Result<VerifiedAccess, OAuthError> {
        if token.len() > 16384 {
            return Err(OAuthError::InvalidGrant);
        }
        let resource = self
            .config
            .resources
            .iter()
            .find(|r| r.id == resource)
            .ok_or(OAuthError::InvalidGrant)?;
        let h = decode_header(token).map_err(|_| OAuthError::InvalidGrant)?;
        if h.alg != Algorithm::RS256 || h.typ.as_deref() != Some("at+jwt") {
            return Err(OAuthError::InvalidGrant);
        }
        let key = self
            .keys
            .get(h.kid.as_deref().ok_or(OAuthError::InvalidGrant)?)
            .ok_or(OAuthError::InvalidGrant)?;
        let mut rules = Validation::new(Algorithm::RS256);
        rules.set_issuer(&[&self.config.issuer]);
        rules.set_audience(&[&resource.id]);
        rules.leeway = 0;
        rules.validate_nbf = true;
        rules.set_required_spec_claims(&["exp", "iat", "iss", "sub", "aud"]);
        let c = decode::<AccessClaims>(token, key, &rules)
            .map_err(|_| OAuthError::InvalidGrant)?
            .claims;
        let client = self
            .config
            .clients
            .iter()
            .find(|cl| cl.id == c.client_id)
            .ok_or(OAuthError::InvalidGrant)?;
        let scopes =
            super::protocol::scope_words(&c.scope).map_err(|_| OAuthError::InvalidGrant)?;
        if c.format_version != 1
            || c.token_use != "mcp_access"
            || c.iss != self.config.issuer
            || c.aud != resource.id
            || c.application_id != resource.application_id
            || !super::protocol::uuid(&c.sub)
            || !super::protocol::uuid(&c.connection_id)
            || !super::protocol::uuid(&c.jti)
            || !super::protocol::identifier(&c.business_id)
            || !client.allows_business(&c.business_id)
            || c.grant_revision == 0
            || c.iat > now
            || c.exp <= now
            || c.exp <= c.iat
            || c.exp - c.iat > self.config.access_token_lifetime_seconds
            || !client.resource_ids.contains(&resource.id)
            || scopes.iter().any(|s| {
                !client.scopes.contains(s) || !resource.scopes.iter().any(|x| &x.value == s)
            })
        {
            return Err(OAuthError::InvalidGrant);
        }
        Ok(VerifiedAccess(c))
    }
}
