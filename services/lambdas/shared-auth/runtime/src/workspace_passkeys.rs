//! Reuses Accounting's verified cryptographic modules without persisting their
//! internal domain structs. Only the Workspace challenge string is durable.
use crate::{
    binding::Binding,
    contracts::{PasskeyChallenge, PasskeyCredential, WebAuthnAssertion},
    passkey_crypto,
    passkey_registration::{self, RegisterPublicKeyCredential, RegistrationIdentity},
    passkey_store::PasskeyError,
    workspace_records::{self as row, *},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};

pub fn credential_domain(c: &Credential) -> PasskeyCredential {
    PasskeyCredential {
        user_id: c.material.user_id.clone(),
        credential_id: c.material.credential_id.clone(),
        user_handle: URL_SAFE_NO_PAD.encode(c.material.user_id.as_bytes()),
        cognito_username: c.material.cognito_username.clone(),
        email: c.material.email.clone(),
        public_key: c.material.public_key.clone(),
        counter: c.material.counter,
        transports: c.material.transports.clone().unwrap_or_default(),
        backup_eligible: c.material.device_type == Some(DeviceType::MultiDevice),
        backed_up: c.material.backed_up.unwrap_or(false),
        friendly_name: c.material.friendly_name.clone(),
        rp_id: c.material.rp_id.clone(),
        created_at_epoch_seconds: 0,
        last_used_at_epoch_seconds: None,
        version: 1,
    }
}
fn identity(sub: &str, username: &str, email: &str) -> RegistrationIdentity {
    RegistrationIdentity {
        user_id: sub.into(),
        cognito_username: username.into(),
        email: email.into(),
    }
}
fn restore(
    mut seed: PasskeyChallenge,
    challenge: &Challenge,
    section: &str,
) -> Result<PasskeyChallenge, PasskeyError> {
    let mut state: Value =
        serde_json::from_str(&seed.state_json).map_err(|_| PasskeyError::Unavailable)?;
    state[section]["challenge"] = challenge.challenge.clone().into();
    seed.state_json = serde_json::to_string(&state).map_err(|_| PasskeyError::Unavailable)?;
    seed.challenge_id = challenge.challenge_id.clone();
    seed.expires_at_epoch_seconds = challenge.ttl;
    Ok(seed)
}
pub fn registration_begin(
    binding: &Binding,
    sub: &str,
    username: &str,
    email: &str,
    origin: &str,
    existing: &[Credential],
    now: &Instant,
) -> Result<(Challenge, Value), PasskeyError> {
    let credentials = existing.iter().map(credential_domain).collect::<Vec<_>>();
    let (_, options) = passkey_registration::begin_registration(
        binding,
        &identity(sub, username, email),
        origin,
        &credentials,
        now.epoch_seconds,
    )?;
    let options = serde_json::to_value(options).map_err(|_| PasskeyError::Unavailable)?;
    let public = options["publicKey"].clone();
    let challenge = public["challenge"]
        .as_str()
        .ok_or(PasskeyError::Unavailable)?;
    let row = Challenge::new(
        &uuid::Uuid::new_v4().to_string(),
        challenge,
        Some(sub),
        &binding.rp_id,
        origin,
        Ceremony::Registration,
        now,
    );
    Ok((row, public))
}
pub fn registration_complete(
    binding: &Binding,
    challenge: &Challenge,
    username: &str,
    email: &str,
    origin: &str,
    response: &RegisterPublicKeyCredential,
    name: &str,
    now: &Instant,
) -> Result<Credential, PasskeyError> {
    if challenge.ceremony != Ceremony::Registration
        || challenge.expired(now.epoch_seconds)
        || challenge.origin != origin
        || challenge.rp_id != binding.rp_id
    {
        return Err(PasskeyError::Rejected);
    }
    let sub = challenge.user_id.as_deref().ok_or(PasskeyError::Rejected)?;
    let identity = identity(sub, username, email);
    let (seed, _) = passkey_registration::begin_registration(
        binding,
        &identity,
        origin,
        &[],
        now.epoch_seconds,
    )?;
    let seed = restore(seed, challenge, "registration")?;
    let c = passkey_registration::verify_registration(
        binding,
        &seed,
        response,
        &identity,
        origin,
        name,
        now.epoch_seconds.min(challenge.ttl.saturating_sub(1)),
    )?;
    Ok(row::Credential::new(
        CredentialInput {
            user_id: sub.into(),
            cognito_username: username.into(),
            email: email.into(),
            credential_id: c.credential_id,
            public_key: c.public_key,
            counter: c.counter,
            transports: Some(c.transports),
            device_type: Some(if c.backup_eligible {
                DeviceType::MultiDevice
            } else {
                DeviceType::SingleDevice
            }),
            backed_up: Some(c.backed_up),
            friendly_name: c.friendly_name,
            rp_id: c.rp_id,
        },
        now,
    ))
}
pub fn authentication_begin(
    binding: &Binding,
    sub: Option<&str>,
    credentials: &[Credential],
    now: &Instant,
) -> Result<(Challenge, Value), PasskeyError> {
    let credentials = credentials
        .iter()
        .map(credential_domain)
        .collect::<Vec<_>>();
    let (_, options) =
        passkey_crypto::begin_authentication(binding, sub, &credentials, now.epoch_seconds)?;
    let options = serde_json::to_value(options).map_err(|_| PasskeyError::Unavailable)?;
    let origin = serde_json::to_string(&binding.origins).map_err(|_| PasskeyError::Unavailable)?;
    let row = Challenge::new(
        &uuid::Uuid::new_v4().to_string(),
        options["challenge"]
            .as_str()
            .ok_or(PasskeyError::Unavailable)?,
        sub,
        &binding.rp_id,
        &origin,
        Ceremony::Authentication,
        now,
    );
    Ok((row, options))
}
pub fn authentication_complete(
    binding: &Binding,
    challenge: &Challenge,
    credential: &Credential,
    assertion: &WebAuthnAssertion,
    now: &Instant,
) -> Result<u32, PasskeyError> {
    if challenge.ceremony != Ceremony::Authentication
        || challenge.expired(now.epoch_seconds)
        || challenge.rp_id != binding.rp_id
    {
        return Err(PasskeyError::Rejected);
    }
    let origins: Vec<String> =
        serde_json::from_str(&challenge.origin).map_err(|_| PasskeyError::Rejected)?;
    if origins.is_empty() || origins.iter().any(|o| !binding.allows_origin(o)) {
        return Err(PasskeyError::Rejected);
    }
    let mut exact = binding.clone();
    exact.origins = origins;
    let c = credential_domain(credential);
    let known = challenge.user_id.as_deref();
    // Reconstruct the pinned library state from the durable challenge plus current
    // key. Workspace likewise passes expectedChallenge and the current key to verify.
    let credentials = if known.is_some() {
        vec![c.clone()]
    } else {
        vec![]
    };
    let (seed, _) =
        passkey_crypto::begin_authentication(&exact, known, &credentials, now.epoch_seconds)?;
    let seed = restore(seed, challenge, "authentication")?;
    Ok(passkey_crypto::verify_authentication(
        &exact,
        &seed,
        &c,
        assertion,
        now.epoch_seconds.min(challenge.ttl.saturating_sub(1)),
    )?
    .counter)
}

pub fn public_credential(c: &Credential) -> Value {
    // LambdaAuthPasskeyList projection; no key material exposed to the browser.
    let mut v = json!({"credentialId":c.material.credential_id,"friendlyName":c.material.friendly_name,
        "createdAt":c.created_at});
    if let Some(last) = &c.last_used_at {
        v["lastUsedAt"] = last.clone().into();
    }
    if let Some(device) = &c.material.device_type {
        v["deviceType"] = json!(device);
    }
    if let Some(backed) = c.material.backed_up {
        v["backedUp"] = backed.into();
    }
    v
}
