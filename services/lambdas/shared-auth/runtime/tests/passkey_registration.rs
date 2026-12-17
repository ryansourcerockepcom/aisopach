mod common;
#[path = "passkey_crypto/fixtures.rs"]
mod fixtures;
use authentication_core::contracts::PasskeyCredential;
use authentication_core::{
    passkey_crypto::{begin_authentication, verify_authentication},
    passkey_registration::*,
    passkey_store::PasskeyError,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use fixtures::*;
use serde_cbor_2::Value;
use serde_json::json;
use std::collections::BTreeMap;

fn identity() -> RegistrationIdentity {
    RegistrationIdentity {
        user_id: USER.into(),
        cognito_username: SUBJECT.into(),
        email: "synthetic@example.invalid".into(),
    }
}

// Attestation fmt=none has no attestation signature by definition. Build a real
// attested public key and prove possession in the subsequent signed assertion.
fn attestation(
    row: &PasskeyCredential,
    challenge: &str,
    origin: &str,
    flags: u8,
) -> RegisterPublicKeyCredential {
    let id = URL_SAFE_NO_PAD.decode(&row.credential_id).unwrap();
    let mut auth = openssl::sha::sha256(row.rp_id.as_bytes()).to_vec();
    auth.push(flags);
    auth.extend(0u32.to_be_bytes());
    auth.extend([0u8; 16]);
    auth.extend(u16::try_from(id.len()).unwrap().to_be_bytes());
    auth.extend(id);
    auth.extend(URL_SAFE_NO_PAD.decode(&row.public_key).unwrap());
    let object = Value::Map(BTreeMap::from([
        (Value::Text("fmt".into()), Value::Text("none".into())),
        (Value::Text("attStmt".into()), Value::Map(BTreeMap::new())),
        (Value::Text("authData".into()), Value::Bytes(auth)),
    ]));
    let client = serde_json::to_vec(&json!({"type":"webauthn.create","challenge":challenge,"origin":origin,"crossOrigin":false})).unwrap();
    serde_json::from_value(json!({"id":row.credential_id,"rawId":row.credential_id,"type":"public-key","clientExtensionResults":{},"response":{"attestationObject":URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&object).unwrap()),"clientDataJSON":URL_SAFE_NO_PAD.encode(client),"transports":["internal"]}})).unwrap()
}

#[test]
fn registration_preserves_es256_and_rs256_cose_keys_that_verify_real_signed_assertions() {
    let now = NOW;
    for rsa in [false, true] {
        let (mut row, mut key) = credential();
        if rsa {
            let rsa = openssl::rsa::Rsa::generate(2048).unwrap();
            let public = Value::Map(BTreeMap::from([
                (Value::Integer(1), Value::Integer(3)),
                (Value::Integer(3), Value::Integer(-257)),
                (Value::Integer(-1), Value::Bytes(rsa.n().to_vec())),
                (Value::Integer(-2), Value::Bytes(rsa.e().to_vec())),
            ]));
            row.public_key = URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&public).unwrap());
            key = openssl::pkey::PKey::from_rsa(rsa).unwrap();
        }
        let binding = binding();
        let (challenge, options) =
            begin_registration(&binding, &identity(), ORIGIN, &[], now).unwrap();
        let options_json = serde_json::to_value(&options).unwrap();
        assert_eq!(
            options_json["publicKey"]["authenticatorSelection"]["residentKey"],
            "preferred"
        );
        assert_eq!(
            options_json["publicKey"]["authenticatorSelection"]["userVerification"],
            "required"
        );
        let response = attestation(
            &row,
            &URL_SAFE_NO_PAD.encode(options.public_key.challenge.as_slice()),
            ORIGIN,
            0x45,
        );
        let registered = verify_registration(
            &binding,
            &challenge,
            &response,
            &identity(),
            ORIGIN,
            "Laptop",
            now,
        )
        .unwrap();
        assert_eq!(registered.public_key, row.public_key);
        assert_eq!(registered.user_id, USER);
        assert_eq!(registered.cognito_username, SUBJECT);
        assert_eq!(registered.user_handle, URL_SAFE_NO_PAD.encode(USER));
        assert_eq!(registered.version, 1);
        let (challenge, options) =
            begin_authentication(&binding, Some(USER), std::slice::from_ref(&registered), now)
                .unwrap();
        let signed = assertion(&registered, &key, &options.challenge, ORIGIN, 1, 5, false);
        assert!(verify_authentication(&binding, &challenge, &registered, &signed, now).is_ok());
    }
}

#[test]
fn registration_rejects_changed_identity_origin_challenge_presence_and_expired_state() {
    let (row, _) = credential();
    let binding = binding();
    let (challenge, options) = begin_registration(&binding, &identity(), ORIGIN, &[], NOW).unwrap();
    let encoded = URL_SAFE_NO_PAD.encode(options.public_key.challenge.as_slice());
    for bad in [
        attestation(&row, "wrongchallenge", ORIGIN, 0x45),
        attestation(&row, &encoded, "https://evil.connectedmind.invalid", 0x45),
        attestation(&row, &encoded, ORIGIN, 0x40),
        // Ours: a key made without user verification is refused.
        attestation(&row, &encoded, ORIGIN, 0x41),
    ] {
        assert_eq!(
            verify_registration(
                &binding,
                &challenge,
                &bad,
                &identity(),
                ORIGIN,
                "Laptop",
                NOW
            ),
            Err(PasskeyError::Rejected)
        );
    }
    let good = attestation(&row, &encoded, ORIGIN, 0x45);
    let mut changed = identity();
    changed.cognito_username = "other-subject".into();
    assert_eq!(
        verify_registration(&binding, &challenge, &good, &changed, ORIGIN, "Laptop", NOW),
        Err(PasskeyError::Rejected)
    );
    assert_eq!(
        verify_registration(
            &binding,
            &challenge,
            &good,
            &identity(),
            ORIGIN,
            "Laptop",
            NOW + 300
        ),
        Err(PasskeyError::Rejected)
    );
    let mut wrong_id = good;
    wrong_id.id = "YW5vdGhlcg".into();
    assert_eq!(
        verify_registration(
            &binding,
            &challenge,
            &wrong_id,
            &identity(),
            ORIGIN,
            "Laptop",
            NOW
        ),
        Err(PasskeyError::Rejected)
    );
}

#[test]
fn workspace_flat_registration_challenge_restores_verified_crypto_without_adding_persistent_state()
{
    use authentication_core::{workspace_passkeys as port, workspace_records as records};
    let binding = binding();
    let origin = "https://unlisted.connectedmind.invalid";
    let (row, key) = credential();
    let now = records::Instant {
        iso: "2026-10-27T12:00:00.000Z".into(),
        epoch_seconds: NOW,
    };
    let (challenge, options) = port::registration_begin(
        &binding,
        USER,
        SUBJECT,
        "synthetic@example.invalid",
        origin,
        &[],
        &now,
    )
    .unwrap();
    let persisted = serde_json::to_value(&challenge).unwrap();
    assert!(persisted.get("stateJson").is_none());
    assert!(persisted.get("clientId").is_none());
    let restored = serde_json::from_value(persisted).unwrap();
    let response = attestation(&row, options["challenge"].as_str().unwrap(), origin, 0x45);
    let registered = port::registration_complete(
        &binding,
        &restored,
        SUBJECT,
        "synthetic@example.invalid",
        origin,
        &response,
        "Laptop",
        &now,
    )
    .unwrap();
    assert_eq!(registered.material.public_key, row.public_key);
    let mut domain = port::credential_domain(&registered);
    domain.user_handle = URL_SAFE_NO_PAD.encode(USER.as_bytes());
    let mut api_binding = binding.clone();
    api_binding.origins.push(origin.into());
    let (challenge, options) = port::authentication_begin(
        &api_binding,
        Some(USER),
        std::slice::from_ref(&registered),
        &now,
    )
    .unwrap();
    let response = assertion(
        &domain,
        &key,
        options["challenge"].as_str().unwrap(),
        origin,
        1,
        0x05,
        false,
    );
    assert_eq!(
        port::authentication_complete(&binding, &challenge, &registered, &response, &now).unwrap(),
        1
    );
}

#[test]
fn passkey_registered_on_an_unlisted_apex_subdomain_signs_in_there_and_refuses_outside_origins() {
    let binding = binding();
    let origin = "https://unlisted.connectedmind.invalid";
    assert!(!binding.origins.contains(&origin.to_owned()));
    let (row, key) = credential();
    let (challenge, options) = begin_registration(&binding, &identity(), origin, &[], NOW).unwrap();
    let response = attestation(
        &row,
        &URL_SAFE_NO_PAD.encode(options.public_key.challenge.as_slice()),
        origin,
        0x45,
    );
    let registered = verify_registration(
        &binding,
        &challenge,
        &response,
        &identity(),
        origin,
        "Laptop",
        NOW,
    )
    .unwrap();
    let (challenge, options) =
        begin_authentication(&binding, Some(USER), std::slice::from_ref(&registered), NOW).unwrap();
    let signed = assertion(&registered, &key, &options.challenge, origin, 1, 5, false);
    assert!(verify_authentication(&binding, &challenge, &registered, &signed, NOW).is_ok());
    for outside in [
        "https://connectedmind.invalid.evil.test",
        "http://unlisted.connectedmind.invalid",
    ] {
        assert!(begin_registration(&binding, &identity(), outside, &[], NOW).is_err());
        let signed = assertion(&registered, &key, &options.challenge, outside, 1, 5, false);
        assert!(verify_authentication(&binding, &challenge, &registered, &signed, NOW).is_err());
    }
}

/// Ours (NOTICE.md, plan R1 item 4): the algorithms offered are ES256, EdDSA and RS256, and an Ed25519 key registers
/// as a COSE OKP key whose signed, user-verified assertion verifies.
#[test]
fn registration_accepts_an_ed25519_key_that_verifies_a_signed_assertion() {
    let key = openssl::pkey::PKey::generate_ed25519().unwrap();
    let (mut row, _) = credential();
    let public = Value::Map(BTreeMap::from([
        (Value::Integer(1), Value::Integer(1)),
        (Value::Integer(3), Value::Integer(-8)),
        (Value::Integer(-1), Value::Integer(6)),
        (
            Value::Integer(-2),
            Value::Bytes(key.raw_public_key().unwrap()),
        ),
    ]));
    row.public_key = URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&public).unwrap());
    let binding = binding();
    let (challenge, options) = begin_registration(&binding, &identity(), ORIGIN, &[], NOW).unwrap();
    let options_json = serde_json::to_value(&options).unwrap();
    let algorithms = options_json["publicKey"]["pubKeyCredParams"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["alg"].as_i64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(algorithms, [-7, -8, -257]);
    let response = attestation(
        &row,
        &URL_SAFE_NO_PAD.encode(options.public_key.challenge.as_slice()),
        ORIGIN,
        0x45,
    );
    let registered = verify_registration(
        &binding,
        &challenge,
        &response,
        &identity(),
        ORIGIN,
        "Security key",
        NOW,
    )
    .unwrap();
    assert_eq!(registered.public_key, row.public_key);
    let (challenge, options) =
        begin_authentication(&binding, Some(USER), std::slice::from_ref(&registered), NOW).unwrap();
    // The fixture's assertion signs a SHA-256 digest; Ed25519 signs the message itself.
    let data = serde_json::to_vec(&json!({"type":"webauthn.get","challenge":options.challenge,"origin":ORIGIN,"crossOrigin":false})).unwrap();
    let mut auth = openssl::sha::sha256(registered.rp_id.as_bytes()).to_vec();
    auth.push(0x05);
    auth.extend(1u32.to_be_bytes());
    let mut signed = auth.clone();
    signed.extend(openssl::sha::sha256(&data));
    let signature = openssl::sign::Signer::new_without_digest(&key)
        .unwrap()
        .sign_oneshot_to_vec(&signed)
        .unwrap();
    let assertion: authentication_core::contracts::WebAuthnAssertion = serde_json::from_value(json!({"id":registered.credential_id,"rawId":registered.credential_id,"type":"public-key","clientExtensionResults":{},"response":{"authenticatorData":URL_SAFE_NO_PAD.encode(auth),"clientDataJSON":URL_SAFE_NO_PAD.encode(data),"signature":URL_SAFE_NO_PAD.encode(signature),"userHandle":registered.user_handle}})).unwrap();
    let updated =
        verify_authentication(&binding, &challenge, &registered, &assertion, NOW).unwrap();
    assert_eq!(updated.counter, 1);
}
