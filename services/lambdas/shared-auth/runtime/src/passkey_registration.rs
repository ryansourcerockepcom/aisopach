//! Registration crypto seam. Only a verified caller/directory may construct the
//! canonical identity; the browser supplies the attestation and display name.
//! The service must atomically consume the returned challenge and unique credential.
//! Ours (NOTICE.md, plan R1 item 4): user verification (PIN or fingerprint) is required, and EdDSA (Ed25519)
//! keys are accepted beside ES256 and RS256, as our own sign-in allows.
use crate::contracts::{PasskeyChallenge, PasskeyChallengeKind, PasskeyCredential};
use crate::{binding::Binding, passkey_crypto::core, passkey_store::PasskeyError};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_cbor_2::Value;
use std::collections::BTreeMap;
use webauthn_rs_core::proto::{
    AttestationConveyancePreference, COSEAlgorithm, COSEKey, COSEKeyType, ECDSACurve, EDDSACurve,
    RegistrationState, ResidentKeyRequirement, UserVerificationPolicy,
};
pub use webauthn_rs_core::proto::{CreationChallengeResponse, RegisterPublicKeyCredential};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationIdentity {
    pub user_id: String,
    pub cognito_username: String,
    pub email: String,
}
impl RegistrationIdentity {
    fn validate(&self) -> Result<(), PasskeyError> {
        if self.user_id.is_empty()
            || self.user_id.len() > 64
            || self.cognito_username.trim().is_empty()
            || self.cognito_username.len() > 128
            || self.email.len() > 320
            || self
                .email
                .split_once('@')
                .is_none_or(|(l, r)| l.is_empty() || r.is_empty() || r.contains('@'))
            || [&self.user_id, &self.cognito_username, &self.email]
                .iter()
                .any(|s| s.chars().any(char::is_control))
        {
            return Err(PasskeyError::Invalid);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CeremonyState {
    version: u8,
    identity: RegistrationIdentity,
    registration: RegistrationState,
}

fn origin_binding(binding: &Binding, origin: &str) -> Result<Binding, PasskeyError> {
    binding.validate().map_err(|_| PasskeyError::Invalid)?;
    if !binding.allows_origin(origin) {
        return Err(PasskeyError::Rejected);
    }
    let mut exact = binding.clone();
    exact.origins = vec![origin.into()];
    Ok(exact)
}

pub fn begin_registration(
    binding: &Binding,
    identity: &RegistrationIdentity,
    origin: &str,
    existing: &[PasskeyCredential],
    now: u64,
) -> Result<(PasskeyChallenge, CreationChallengeResponse), PasskeyError> {
    identity.validate()?;
    if existing.len() > 100 || existing.iter().any(|c| c.user_id != identity.user_id) {
        return Err(PasskeyError::Invalid);
    }
    let exact = origin_binding(binding, origin)?;
    let core = core(&exact)?;
    let exclude = existing
        .iter()
        .map(|c| {
            URL_SAFE_NO_PAD
                .decode(&c.credential_id)
                .map(Into::into)
                .map_err(|_| PasskeyError::Unavailable)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let builder = core
        .new_challenge_register_builder(
            identity.user_id.as_bytes(),
            &identity.email,
            &identity.email,
        )
        .map_err(|_| PasskeyError::Invalid)?
        .credential_algorithms(vec![
            COSEAlgorithm::ES256,
            COSEAlgorithm::EDDSA,
            COSEAlgorithm::RS256,
        ])
        .attestation(AttestationConveyancePreference::None)
        .user_verification_policy(UserVerificationPolicy::Required)
        .require_resident_key(false)
        .exclude_credentials(Some(exclude));
    let (mut options, registration) = core
        .generate_challenge_register(builder)
        .map_err(|_| PasskeyError::Unavailable)?;
    // The core builder exposes only the enforceable resident-key boolean. Preferred
    // is the source UI hint, while the state correctly does not require residence.
    options
        .public_key
        .authenticator_selection
        .as_mut()
        .ok_or(PasskeyError::Unavailable)?
        .resident_key = Some(ResidentKeyRequirement::Preferred);
    let challenge = PasskeyChallenge {
        challenge_id: URL_SAFE_NO_PAD.encode(rand::rng().random::<[u8; 32]>()),
        user_id: Some(identity.user_id.clone()),
        client_id: binding.client_id.as_str().into(),
        rp_id: binding.rp_id.clone(),
        origins: vec![origin.into()],
        kind: PasskeyChallengeKind::RegistrationV1,
        state_json: serde_json::to_string(&CeremonyState {
            version: 1,
            identity: identity.clone(),
            registration,
        })
        .map_err(|_| PasskeyError::Unavailable)?,
        expires_at_epoch_seconds: now.checked_add(300).ok_or(PasskeyError::Unavailable)?,
    };
    Ok((challenge, options))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientContext {
    origin: String,
    cross_origin: Option<bool>,
    top_origin: Option<String>,
}

pub fn verify_registration(
    binding: &Binding,
    challenge: &PasskeyChallenge,
    response: &RegisterPublicKeyCredential,
    identity: &RegistrationIdentity,
    origin: &str,
    friendly_name: &str,
    now: u64,
) -> Result<PasskeyCredential, PasskeyError> {
    identity.validate()?;
    let exact = origin_binding(binding, origin)?;
    if challenge.kind != PasskeyChallengeKind::RegistrationV1
        || challenge.user_id.as_deref() != Some(&identity.user_id)
        || challenge.client_id != binding.client_id.as_str()
        || challenge.rp_id != binding.rp_id
        || challenge.origins != exact.origins
        || challenge.expires_at_epoch_seconds <= now
    {
        return Err(PasskeyError::Rejected);
    }
    let name = friendly_name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(PasskeyError::Invalid);
    }
    let state: CeremonyState =
        serde_json::from_str(&challenge.state_json).map_err(|_| PasskeyError::Unavailable)?;
    if state.version != 1 {
        return Err(PasskeyError::Unavailable);
    }
    if state.identity != *identity {
        return Err(PasskeyError::Rejected);
    }
    if response.type_ != "public-key"
        || response.id != URL_SAFE_NO_PAD.encode(response.raw_id.as_slice())
        || response.raw_id.is_empty()
        || response.raw_id.len() > 1023
        || response.response.client_data_json.len() > 12_288
        || response.response.attestation_object.len() > 65_536
    {
        return Err(PasskeyError::Rejected);
    }
    let context: ClientContext =
        serde_json::from_slice(response.response.client_data_json.as_slice())
            .map_err(|_| PasskeyError::Rejected)?;
    if context.origin != origin
        || context.cross_origin == Some(true)
        || context.top_origin.is_some()
    {
        return Err(PasskeyError::Rejected);
    }
    let credential = core(&exact)?
        .register_credential(response, &state.registration, None)
        .map_err(|_| PasskeyError::Rejected)?;
    if credential.cred_id.as_slice() != response.raw_id.as_slice() {
        return Err(PasskeyError::Rejected);
    }
    // Core discards transport hints for fmt=none because they are not attested.
    // The source stores getTransports() as browser UX hints, never authority.
    // Preserve that explicit input rather than claiming it was signed by the key.
    let transports = response
        .response
        .transports
        .as_ref()
        .ok_or(PasskeyError::Rejected)?;
    if transports.len() > 8 {
        return Err(PasskeyError::Rejected);
    }
    let transports: Vec<String> = serde_json::from_value(
        serde_json::to_value(transports).map_err(|_| PasskeyError::Unavailable)?,
    )
    .map_err(|_| PasskeyError::Unavailable)?;
    Ok(PasskeyCredential {
        user_id: identity.user_id.clone(),
        cognito_username: identity.cognito_username.clone(),
        email: identity.email.clone(),
        credential_id: URL_SAFE_NO_PAD.encode(credential.cred_id.as_slice()),
        user_handle: URL_SAFE_NO_PAD.encode(identity.user_id.as_bytes()),
        public_key: encode_cose(&credential.cred)?,
        counter: credential.counter,
        transports,
        backup_eligible: credential.backup_eligible,
        backed_up: credential.backup_state,
        friendly_name: name.into(),
        rp_id: binding.rp_id.clone(),
        created_at_epoch_seconds: now,
        last_used_at_epoch_seconds: None,
        version: 1,
    })
}

/// Explicit standard COSE encoding keeps the durable key compatible with the
/// existing system rather than storing a library-specific JSON representation.
fn encode_cose(key: &COSEKey) -> Result<String, PasskeyError> {
    let values = match (&key.type_, &key.key) {
        (COSEAlgorithm::ES256, COSEKeyType::EC_EC2(ec)) if ec.curve == ECDSACurve::SECP256R1 => {
            vec![
                (1, Value::Integer(2)),
                (3, Value::Integer(-7)),
                (-1, Value::Integer(1)),
                (-2, Value::Bytes(ec.x.as_slice().to_vec())),
                (-3, Value::Bytes(ec.y.as_slice().to_vec())),
            ]
        }
        // Ours: Ed25519 as an OKP key (kty 1, alg -8, crv 6), the RFC 9053 encoding.
        (COSEAlgorithm::EDDSA, COSEKeyType::EC_OKP(okp)) if okp.curve == EDDSACurve::ED25519 => {
            vec![
                (1, Value::Integer(1)),
                (3, Value::Integer(-8)),
                (-1, Value::Integer(6)),
                (-2, Value::Bytes(okp.x.as_slice().to_vec())),
            ]
        }
        (COSEAlgorithm::RS256, COSEKeyType::RSA(rsa)) => vec![
            (1, Value::Integer(3)),
            (3, Value::Integer(-257)),
            (-1, Value::Bytes(rsa.n.as_slice().to_vec())),
            (-2, Value::Bytes(rsa.e.to_vec())),
        ],
        _ => return Err(PasskeyError::Rejected),
    };
    let map = Value::Map(
        values
            .into_iter()
            .map(|(k, v)| (Value::Integer(k), v))
            .collect::<BTreeMap<_, _>>(),
    );
    Ok(URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&map).map_err(|_| PasskeyError::Unavailable)?))
}

/// Canonical source-backed profile read, separate from the browser ceremony payload.
#[async_trait::async_trait]
pub trait RegistrationProfiles: Send + Sync {
    async fn registration_identity(
        &self,
        identity: &crate::identity::VerifiedIdentity,
        user_id: &str,
    ) -> Result<RegistrationIdentity, PasskeyError>;
}
