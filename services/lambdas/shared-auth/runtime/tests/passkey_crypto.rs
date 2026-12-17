mod common;
#[path = "passkey_crypto/fixtures.rs"]
mod fixtures;
use authentication_core::contracts::PasskeyChallengeKind;
use authentication_core::{passkey_crypto::*, passkey_store::PasskeyError};
use common::*;
use fixtures::*;

#[test]
fn signed_assertion_requires_user_verification_and_rejects_signature_origin_challenge_presence_and_counter_failures()
 {
    let (row, key) = credential();
    let binding = binding();
    let (challenge, options) =
        begin_authentication(&binding, Some(USER), std::slice::from_ref(&row), NOW).unwrap();
    // Ours: flags 0x05, present and verified (the source accepted 0x01).
    let good = assertion(&row, &key, &options.challenge, ORIGIN, 1, 5, false);
    let updated = verify_authentication(&binding, &challenge, &row, &good, NOW).unwrap();
    assert_eq!(updated.counter, 1);
    assert_eq!(updated.version, 2);
    assert_eq!(updated.last_used_at_epoch_seconds, Some(NOW));
    assert_eq!(
        verify_authentication(&binding, &challenge, &updated, &good, NOW),
        Err(PasskeyError::Rejected)
    );
    for bad in [
        assertion(
            &row,
            &credential().1,
            &options.challenge,
            ORIGIN,
            1,
            5,
            false,
        ),
        assertion(
            &row,
            &key,
            &options.challenge,
            "https://connectedmind.invalid.evil.test",
            1,
            5,
            false,
        ),
        assertion(&row, &key, "wrongchallenge", ORIGIN, 1, 5, false),
        assertion(&row, &key, &options.challenge, ORIGIN, 1, 0, false),
        assertion(&row, &key, &options.challenge, ORIGIN, 1, 5, true),
        // Ours: present but not verified (no PIN or fingerprint) is refused.
        assertion(&row, &key, &options.challenge, ORIGIN, 1, 1, false),
    ] {
        assert_eq!(
            verify_authentication(&binding, &challenge, &row, &bad, NOW),
            Err(PasskeyError::Rejected)
        );
    }
}

#[test]
fn assertion_cannot_cross_user_client_rp_ceremony_or_expiry_boundaries() {
    let (row, key) = credential();
    let binding = binding();
    let (challenge, options) =
        begin_authentication(&binding, Some(USER), std::slice::from_ref(&row), NOW).unwrap();
    let good = assertion(&row, &key, &options.challenge, ORIGIN, 0, 5, false);
    for change in 0..6 {
        let mut modified = challenge.clone();
        match change {
            0 => modified.user_id = Some("another-user".into()),
            1 => modified.client_id = "another-client".into(),
            2 => modified.rp_id = "other.invalid".into(),
            3 => modified.kind = PasskeyChallengeKind::RegistrationV1,
            4 => modified.expires_at_epoch_seconds = NOW,
            _ => modified.origins.push("https://evil.invalid".into()),
        }
        assert_eq!(
            verify_authentication(&binding, &modified, &row, &good, NOW),
            Err(PasskeyError::Rejected)
        );
    }
    let mut bad_handle = good.clone();
    bad_handle.response.user_handle = Some("YW5vdGhlcg".into());
    assert_eq!(
        verify_authentication(&binding, &challenge, &row, &bad_handle, NOW),
        Err(PasskeyError::Rejected)
    );
    let mut bad_id = good;
    bad_id.raw_id = "YW5vdGhlcg".into();
    assert_eq!(
        verify_authentication(&binding, &challenge, &row, &bad_id, NOW),
        Err(PasskeyError::Rejected)
    );
}

#[test]
fn discoverable_ceremony_requires_matching_user_handle_and_random_server_state() {
    let now = NOW;
    let (row, key) = credential();
    let binding = binding();
    let (challenge, options) = begin_authentication(&binding, None, &[], now).unwrap();
    let (second, other) = begin_authentication(&binding, None, &[], NOW).unwrap();
    assert_ne!(challenge.challenge_id, second.challenge_id);
    assert_ne!(options.challenge, other.challenge);
    let mut good = assertion(&row, &key, &options.challenge, ORIGIN, 0, 5, false);
    assert!(verify_authentication(&binding, &challenge, &row, &good, NOW).is_ok());
    good.response.user_handle = None;
    assert_eq!(
        verify_authentication(&binding, &challenge, &row, &good, NOW),
        Err(PasskeyError::Rejected)
    );
}
