//! Narrow WebAuthn adapter for the source system's COSE keys. Ours (NOTICE.md, plan R1 item 4): user
//! verification is required at every sign-in, where the source preferred it.
//! Ceremony state is server-only. Ownership, exact origin, current credential version,
//! and atomic one-use persistence are enforced by the caller and this adapter.
use crate::contracts::{
    PasskeyChallenge, PasskeyChallengeKind, PasskeyCredential, WebAuthnAssertion,
    WebAuthnRequestOptions,
};
use crate::{binding::Binding, passkey_store::PasskeyError};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use webauthn_rs_core::{WebauthnCore, proto::*};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CeremonyState {
    version: u8,
    authentication: AuthenticationState,
    allowed_credential_ids: Vec<String>,
}

pub(crate) fn core(binding: &Binding) -> Result<WebauthnCore, PasskeyError> {
    binding.validate().map_err(|_| PasskeyError::Invalid)?;
    let origins = binding
        .origins
        .iter()
        .map(|s| s.parse().map_err(|_| PasskeyError::Invalid))
        .collect::<Result<Vec<_>, _>>()?;
    // The high-level Passkey wrapper requires UV, which changes the source contract.
    // Core is deliberately contained here: no subdomain/port wildcard, no AppID,
    // ownership checked below, persisted server state, and strict counters retained.
    Ok(WebauthnCore::new_unsafe_experts_only(
        &binding.rp_name,
        &binding.rp_id,
        origins,
        Duration::from_secs(60),
        Some(false),
        Some(false),
    ))
}

fn credential(row: &PasskeyCredential) -> Result<Credential, PasskeyError> {
    let encoded = URL_SAFE_NO_PAD
        .decode(&row.public_key)
        .map_err(|_| PasskeyError::Unavailable)?;
    let value: serde_cbor_2::Value =
        serde_cbor_2::from_slice(&encoded).map_err(|_| PasskeyError::Unavailable)?;
    let key = COSEKey::try_from(&value).map_err(|_| PasskeyError::Unavailable)?;
    let id = URL_SAFE_NO_PAD
        .decode(&row.credential_id)
        .map_err(|_| PasskeyError::Unavailable)?;
    if id.is_empty() {
        return Err(PasskeyError::Unavailable);
    }
    let transports = serde_json::from_value(
        serde_json::to_value(&row.transports).map_err(|_| PasskeyError::Unavailable)?,
    )
    .map_err(|_| PasskeyError::Unavailable)?;
    Ok(Credential {
        cred_id: id.into(),
        cred: key,
        counter: row.counter,
        transports: Some(transports),
        // Ours: every key is registered with user verification required, so each one is
        // user-verified and its policy is Required (the source kept false and Preferred).
        user_verified: true,
        backup_eligible: row.backup_eligible,
        backup_state: row.backed_up,
        registration_policy: UserVerificationPolicy::Required,
        extensions: RegisteredExtensions::none(),
        attestation: ParsedAttestation {
            data: ParsedAttestationData::None,
            metadata: AttestationMetadata::None,
        },
        attestation_format: AttestationFormat::None,
    })
}

pub fn begin_authentication(
    binding: &Binding,
    user_id: Option<&str>,
    credentials: &[PasskeyCredential],
    now: u64,
) -> Result<(PasskeyChallenge, WebAuthnRequestOptions), PasskeyError> {
    if credentials.len() > 100
        || user_id.is_some_and(str::is_empty)
        || (user_id.is_some() && credentials.is_empty())
        || (user_id.is_none() && !credentials.is_empty())
        || credentials
            .iter()
            .any(|c| c.rp_id != binding.rp_id || Some(c.user_id.as_str()) != user_id)
    {
        return Err(PasskeyError::Invalid);
    }
    let core = core(binding)?;
    let creds = credentials
        .iter()
        .map(credential)
        .collect::<Result<Vec<_>, _>>()?;
    let builder = core
        .new_challenge_authenticate_builder(creds, Some(UserVerificationPolicy::Required))
        .map_err(|_| PasskeyError::Unavailable)?;
    let (public, authentication) = core
        .generate_challenge_authenticate(builder)
        .map_err(|_| PasskeyError::Unavailable)?;
    // Explicit typed projection prevents library-only extension/hint fields escaping
    // the canonical HTTP contract.
    let options = WebAuthnRequestOptions {
        challenge: URL_SAFE_NO_PAD.encode(public.public_key.challenge.as_slice()),
        rp_id: binding.rp_id.clone(),
        timeout: 60_000,
        user_verification: crate::contracts::WebAuthnVerification::Required,
        allow_credentials: if credentials.is_empty() {
            None
        } else {
            Some(
                credentials
                    .iter()
                    .map(|row| {
                        Ok(crate::contracts::WebAuthnCredentialDescriptor {
                            id: row.credential_id.clone(),
                            r#type: crate::contracts::WebAuthnCredentialType::PublicKey,
                            transports: Some(
                                serde_json::from_value(
                                    serde_json::to_value(&row.transports)
                                        .map_err(|_| PasskeyError::Unavailable)?,
                                )
                                .map_err(|_| PasskeyError::Unavailable)?,
                            ),
                        })
                    })
                    .collect::<Result<_, PasskeyError>>()?,
            )
        },
    };
    let challenge = PasskeyChallenge {
        challenge_id: URL_SAFE_NO_PAD.encode(rand::rng().random::<[u8; 32]>()),
        user_id: user_id.map(str::to_owned),
        client_id: binding.client_id.as_str().into(),
        rp_id: binding.rp_id.clone(),
        origins: binding.origins.clone(),
        kind: PasskeyChallengeKind::AuthenticationV1,
        state_json: serde_json::to_string(&CeremonyState {
            version: 1,
            authentication,
            allowed_credential_ids: credentials
                .iter()
                .map(|c| c.credential_id.clone())
                .collect(),
        })
        .map_err(|_| PasskeyError::Unavailable)?,
        expires_at_epoch_seconds: now.checked_add(300).ok_or(PasskeyError::Unavailable)?,
    };
    Ok((challenge, options))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientDataContext {
    origin: String,
    cross_origin: Option<bool>,
    top_origin: Option<String>,
}

pub fn verify_authentication(
    binding: &Binding,
    challenge: &PasskeyChallenge,
    previous: &PasskeyCredential,
    assertion: &WebAuthnAssertion,
    now: u64,
) -> Result<PasskeyCredential, PasskeyError> {
    if challenge.kind != PasskeyChallengeKind::AuthenticationV1
        || challenge.expires_at_epoch_seconds <= now
        || challenge.client_id != binding.client_id.as_str()
        || challenge.rp_id != binding.rp_id
        || challenge.origins != binding.origins
        || previous.rp_id != binding.rp_id
        || challenge
            .user_id
            .as_ref()
            .is_some_and(|u| u != &previous.user_id)
        || assertion.id != previous.credential_id
        || assertion.raw_id != assertion.id
    {
        return Err(PasskeyError::Rejected);
    }
    crate::contracts::validate(
        "WebAuthnAssertion",
        &serde_json::to_value(assertion).map_err(|_| PasskeyError::Invalid)?,
    )
    .map_err(|_| PasskeyError::Rejected)?;
    let expected_handle = URL_SAFE_NO_PAD
        .decode(&previous.user_handle)
        .map_err(|_| PasskeyError::Unavailable)?;
    if expected_handle.is_empty() || expected_handle.len() > 64 {
        return Err(PasskeyError::Unavailable);
    }
    match &assertion.response.user_handle {
        Some(handle)
            if URL_SAFE_NO_PAD
                .decode(handle)
                .map_err(|_| PasskeyError::Rejected)?
                != expected_handle =>
        {
            return Err(PasskeyError::Rejected);
        }
        None if challenge.user_id.is_none() => return Err(PasskeyError::Rejected),
        _ => {}
    }
    // Core 0.5.5 verifies type/challenge/origin/RP hash/presence/signature/counter,
    // but its authentication path does not reject crossOrigin itself.
    let client_data = URL_SAFE_NO_PAD
        .decode(&assertion.response.client_data_j_s_o_n)
        .map_err(|_| PasskeyError::Rejected)?;
    let context: ClientDataContext =
        serde_json::from_slice(&client_data).map_err(|_| PasskeyError::Rejected)?;
    if context.cross_origin == Some(true)
        || context.top_origin.is_some()
        || !binding.allows_origin(&context.origin)
    {
        return Err(PasskeyError::Rejected);
    }
    let mut state: CeremonyState =
        serde_json::from_str(&challenge.state_json).map_err(|_| PasskeyError::Unavailable)?;
    if state.version != 1 {
        return Err(PasskeyError::Unavailable);
    }
    if challenge.user_id.is_some()
        && !state
            .allowed_credential_ids
            .contains(&previous.credential_id)
    {
        return Err(PasskeyError::Rejected);
    }
    // Refresh only after checking the original allow-list, to enforce current counter
    // and backup metadata even when two ceremonies were issued concurrently.
    state
        .authentication
        .set_allowed_credentials(vec![credential(previous)?]);
    let response: PublicKeyCredential =
        serde_json::from_value(serde_json::to_value(assertion).map_err(|_| PasskeyError::Invalid)?)
            .map_err(|_| PasskeyError::Rejected)?;
    // The origin remains exact at the cryptographic boundary, after the common
    // apex check. This admits an allowed unlisted subdomain without a wildcard.
    let mut exact = binding.clone();
    exact.origins = vec![context.origin.clone()];
    let result = core(&exact)?
        .authenticate_credential(&response, &state.authentication)
        .map_err(|_| PasskeyError::Rejected)?;
    let mut updated = previous.clone();
    updated.counter = result.counter();
    updated.backed_up = result.backup_state();
    updated.backup_eligible = result.backup_eligible();
    updated.last_used_at_epoch_seconds = Some(now);
    updated.version = previous
        .version
        .checked_add(1)
        .ok_or(PasskeyError::Unavailable)?;
    Ok(updated)
}
