//! Optional OAuth signer. Native triggers instantiate no signing authority and
//! never call KMS; only explicitly enabled OAuth HTTP operations use this port.
use super::*;
use aws_sdk_kms::{
    Client,
    primitives::Blob,
    types::{MessageType, SigningAlgorithmSpec},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuthRuntimeConfig {
    pub protocol: OAuthConfig,
    pub signing_key_arn: String,
    pub verification_key_arns: Vec<String>,
}
impl OAuthRuntimeConfig {
    pub fn validate(
        &self,
        region: &str,
        account: &str,
        apps: &[crate::flows::Application],
    ) -> Result<(), OAuthError> {
        validate_config(&self.protocol)?;
        let prefix = format!("arn:aws:kms:{region}:{account}:key/");
        let valid = |arn: &str| arn.strip_prefix(&prefix).is_some_and(super::protocol::uuid);
        if !valid(&self.signing_key_arn)
            || self.verification_key_arns.is_empty()
            || self.verification_key_arns.len() > 3
            || !self.verification_key_arns.contains(&self.signing_key_arn)
            || self.verification_key_arns.iter().any(|a| !valid(a))
            || self
                .verification_key_arns
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.verification_key_arns.len()
        {
            return Err(OAuthError::InvalidRequest);
        }
        let issuer =
            url::Url::parse(&self.protocol.issuer).map_err(|_| OAuthError::InvalidRequest)?;
        if issuer.path() != "/auth/oauth" {
            return Err(OAuthError::InvalidRequest);
        }
        for resource in &self.protocol.resources {
            let app = super::guard::app_for(apps, resource)?;
            if !app
                .binding()
                .allows_origin(&issuer.origin().ascii_serialization())
                || resource.id == self.protocol.issuer
            {
                return Err(OAuthError::InvalidRequest);
            }
        }
        Ok(())
    }
}
// Keep total retention across runtime and edge within the original five minutes.
pub(crate) const JWKS_MAX_AGE_SECONDS: u64 = 240;
const JWKS_RUNTIME_TTL: Duration = Duration::from_secs(60);
const JWKS_RETRY_DELAY: Duration = Duration::from_secs(5);

struct CachedJwks {
    result: Result<Value, OAuthError>,
    expires_at: Instant,
}

pub struct KmsSigner {
    client: Client,
    config: OAuthRuntimeConfig,
    public_keys: Mutex<Option<CachedJwks>>,
}
impl KmsSigner {
    pub fn new(client: Client, config: OAuthRuntimeConfig) -> Self {
        Self {
            client,
            config,
            public_keys: Mutex::new(None),
        }
    }

    fn kid(arn: &str) -> String {
        format!("oauth-{:x}", Sha256::digest(arn.as_bytes()))
    }
    pub async fn jwks(&self) -> Result<Value, OAuthError> {
        // Share one refresh per runtime, including when KMS is unavailable.
        let mut cache = self.public_keys.lock().await;
        if let Some(entry) = cache.as_ref()
            && Instant::now() < entry.expires_at
        {
            return entry.result.clone();
        }
        let result = self.read_public_keys().await;
        let lifetime = if result.is_ok() {
            JWKS_RUNTIME_TTL
        } else {
            JWKS_RETRY_DELAY
        };
        *cache = Some(CachedJwks {
            result: result.clone(),
            expires_at: Instant::now() + lifetime,
        });
        result
    }

    async fn read_public_keys(&self) -> Result<Value, OAuthError> {
        let mut keys = Vec::new();
        for arn in &self.config.verification_key_arns {
            let r = self
                .client
                .get_public_key()
                .key_id(arn)
                .send()
                .await
                .map_err(|_| OAuthError::Unavailable)?;
            if r.key_id() != Some(arn.as_str())
                || r.key_spec().is_none_or(|s| s.as_str() != "RSA_2048")
                || r.key_usage().is_none_or(|s| s.as_str() != "SIGN_VERIFY")
                || !r
                    .signing_algorithms()
                    .iter()
                    .any(|s| s.as_str() == "RSASSA_PKCS1_V1_5_SHA_256")
            {
                return Err(OAuthError::Unavailable);
            }
            let der = r.public_key().ok_or(OAuthError::Unavailable)?;
            let key = openssl::pkey::PKey::public_key_from_der(der.as_ref())
                .map_err(|_| OAuthError::Unavailable)?;
            let rsa = key.rsa().map_err(|_| OAuthError::Unavailable)?;
            if rsa.n().num_bits() != 2048 {
                return Err(OAuthError::Unavailable);
            }
            keys.push(json!({"kid":Self::kid(arn),"kty":"RSA","alg":"RS256","use":"sig","n":URL_SAFE_NO_PAD.encode(rsa.n().to_vec()),"e":URL_SAFE_NO_PAD.encode(rsa.e().to_vec())}));
        }
        Ok(json!({"keys":keys}))
    }
}
#[async_trait::async_trait]
impl TokenSigner for KmsSigner {
    async fn sign_access(&self, claims: &AccessClaims) -> Result<String, OAuthError> {
        if claims.iss != self.config.protocol.issuer
            || claims.token_use != "mcp_access"
            || claims.format_version != 1
        {
            return Err(OAuthError::InvalidRequest);
        }
        let header =
            json!({"alg":"RS256","typ":"at+jwt","kid":Self::kid(&self.config.signing_key_arn)});
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&header).map_err(|_| OAuthError::Unavailable)?),
            URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(claims).map_err(|_| OAuthError::Unavailable)?)
        );
        let digest = Sha256::digest(input.as_bytes());
        let r = self
            .client
            .sign()
            .key_id(&self.config.signing_key_arn)
            .message(Blob::new(digest.to_vec()))
            .message_type(MessageType::Digest)
            .signing_algorithm(SigningAlgorithmSpec::RsassaPkcs1V15Sha256)
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable)?;
        if r.key_id() != Some(self.config.signing_key_arn.as_str())
            || r.signing_algorithm()
                .is_none_or(|s| s.as_str() != "RSASSA_PKCS1_V1_5_SHA_256")
        {
            return Err(OAuthError::Unavailable);
        }
        let signature = r.signature().ok_or(OAuthError::Unavailable)?;
        if signature.as_ref().len() != 256 {
            return Err(OAuthError::Unavailable);
        }
        Ok(format!(
            "{input}.{}",
            URL_SAFE_NO_PAD.encode(signature.as_ref())
        ))
    }
}
