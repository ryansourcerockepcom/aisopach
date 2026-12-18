//! Catches key/attribute drift at the Auth-UserProfiles / Auth-ExchangeCodes boundary.
use authentication_core::workspace_records::*;
use serde::Serialize;
use serde_json::{Value, json};
const SUB: &str = "00000000-0000-4000-8000-000000000001";
const USERNAME: &str = "00000000-0000-4000-8000-000000000002";
fn now() -> Instant {
    Instant {
        iso: "2026-10-27T12:00:00.000Z".into(),
        epoch_seconds: 1793102400,
    }
}
fn expected(name: &str) -> Value {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../fixtures/workspace/records.json")).unwrap();
    let case = fixtures["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == name)
        .unwrap();
    let mut item = case["item"].clone();
    if case["allowedChanges"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap().starts_with("2:"))
    {
        // Independent frozen digest, not the producer's key builder.
        item["sk"] = concat!(
            "PASSKEY#",
            "d19b3af0d9d29e3b97d4491d7b9c89141d0666e633f598a70613b3dda1305b82"
        )
        .into();
    }
    if let Some(approved) = case.get("approvedAttributes") {
        item.as_object_mut()
            .unwrap()
            .extend(approved.as_object().unwrap().clone());
    }
    item
}
fn same(name: &str, actual: impl Serialize) {
    let mut actual = serde_json::to_value(actual).unwrap();
    if name == "selection-client" {
        let id = uuid::Uuid::parse_str(actual["switchId"].as_str().unwrap()).unwrap();
        assert_eq!(id.get_version_num(), 4);
        actual["switchId"] = expected(name)["switchId"].clone();
    }
    assert_eq!(actual, expected(name), "Workspace fixture {name}");
}
fn material() -> CredentialInput {
    CredentialInput {
        user_id: SUB.into(),
        cognito_username: USERNAME.into(),
        email: "jane@example.test".into(),
        credential_id: "Y3JlZGVudGlhbA".into(),
        public_key: "cHVibGljLWtleQ".into(),
        counter: 0,
        transports: Some(vec!["internal".into(), "hybrid".into()]),
        device_type: Some(DeviceType::MultiDevice),
        backed_up: Some(true),
        friendly_name: "Laptop".into(),
        rp_id: "example.test".into(),
    }
}
#[test]
fn profile_and_access_writes_keep_workspace_flat_keys_attributes_and_normalization() {
    same(
        "profile-update",
        Profile::update(SUB, " JANE ", " DE LA VEGA ", " JANE@EXAMPLE.TEST ", &now()),
    );
    same(
        "profile-create",
        Profile::create(
            SUB,
            "Jane",
            "De la vega",
            "JANE@EXAMPLE.TEST",
            "operator",
            &now(),
        ),
    );
    same(
        "application-grant",
        AppGrant::new(SUB, "customer-portal", "operator", &now()),
    );
    same(
        "client-membership",
        ClientMembership::new(
            SUB,
            "client-a",
            "JANE@EXAMPLE.TEST",
            "connectedmind",
            vec!["Admin".into()],
            "operator",
            &now(),
        ),
    );
}
#[test]
fn passkey_records_change_only_sort_key_hash_and_preserve_missing_optional_attributes() {
    let credential = Credential::new(material(), &now());
    same("passkey-register", &credential);
    let mut used = credential.clone();
    used.material.counter = 1;
    used.last_used_at = Some(now().iso);
    same("passkey-use", used);
    let mut minimal = material();
    minimal.transports = None;
    minimal.device_type = None;
    minimal.backed_up = None;
    same(
        "passkey-register-optional-absent",
        Credential::new(minimal, &now()),
    );
    let key = Key::passkey(SUB, &"A".repeat(2048));
    assert_eq!(key.sk.len(), 72);
    assert_eq!(key.pk, format!("USER#{SUB}"));
}
#[test]
fn ceremonies_and_selection_preserve_workspace_expiry_and_login_bound_keys() {
    let registration = Challenge::new(
        "challenge-a",
        "Y2hhbGxlbmdl",
        Some(SUB),
        "example.test",
        "https://app.example.test",
        Ceremony::Registration,
        &now(),
    );
    same("registration-challenge", &registration);
    same(
        "authentication-challenge",
        Challenge::new(
            "challenge-a",
            "Y2hhbGxlbmdl",
            None,
            "example.test",
            "https://app.example.test",
            Ceremony::Authentication,
            &now(),
        ),
    );
    assert!(!registration.expired(registration.ttl));
    assert!(registration.expired(registration.ttl + 1));
    same(
        "selection-client",
        Selection::client(
            SUB,
            "app-client",
            "login-a",
            "customer-portal",
            "client-a",
            &now(),
        ),
    );
}
#[test]
fn pending_email_start_uses_workspace_otp_hash_and_absent_optional_state() {
    same(
        "email-start",
        PendingEmailChange::start(
            SUB,
            "00000000-0000-4000-8000-000000000003",
            " JANE@EXAMPLE.TEST ",
            " NEW@EXAMPLE.TEST ",
            "123456",
            &now(),
        ),
    );
}
#[test]
fn bound_exchange_wire_does_not_gain_user_table_keys_or_token_envelope() {
    let item = ExchangeCode {
        code: "00000000-0000-4000-8000-000000000004".into(),
        tokens: Tokens {
            id_token: "synthetic-id".into(),
            access_token: "synthetic-access".into(),
            refresh_token: "synthetic-refresh".into(),
        },
        email: "jane@example.test".into(),
        protocol_version: 2,
        redirect_uri: "https://app.example.test/callback".into(),
        portal_origin: "https://app.example.test".into(),
        state: "00000000-0000-4000-8000-000000000005".into(),
        verifier: "00000000-0000-4000-8000-000000000006".into(),
        created_at: now().iso,
        ttl: now().epoch_seconds + 60,
    };
    same("exchange-store-v2", item);
    assert_eq!(json!(Key::user(SUB, "PROFILE"))["sk"], "PROFILE");
}

#[test]
fn audit_rows_preserve_workspace_keys_scoping_and_retention_attributes() {
    use authentication_core::audit;
    let id = "00000000-0000-4000-8000-000000000010";
    same(
        "login-audit-admin",
        audit::identity(
            "LOGIN",
            SUB,
            Some("jane@example.test"),
            "ADMIN",
            json!({"authMethod":"EMAIL_OTP","appClientId":"appclient","clientResolution":"admin-only","triggerSource":"PostAuthentication_Authentication","userPoolId":"us-east-2_test"}),
            id,
            &now(),
        ),
    );
    same(
        "failed-login-audit",
        audit::identity(
            "LOGIN_FAILED",
            SUB,
            Some("jane@example.test"),
            "ADMIN",
            json!({"reason":"OTP_INCORRECT","answerType":"OTP","appClientId":"appclient","triggerSource":"VerifyAuthChallengeResponse_Authentication","userNotFound":false,"memberships":["client-a"],"membershipLookup":"ok"}),
            id,
            &now(),
        ),
    );
    same(
        "discover-resolve-audit",
        audit::discover(
            SUB,
            "jane@example.test",
            "example.test",
            "Y3JlZGVudGlhbA",
            Some("192.0.2.10"),
            id,
            &now(),
        ),
    );
}

#[test]
fn cloudwatch_receives_workspace_cognito_audit_dimensions_and_failure_counts() {
    let document =
        authentication_core::audit::metrics("example/AuthenticationAudit", 0, 1, 1793102400000);
    assert_eq!(document["Source"], "cognito");
    assert_eq!(document["WriteFailed"], 1);
    assert_eq!(document["RowsWritten"], 0);
    assert_eq!(
        document["_aws"]["CloudWatchMetrics"][0]["Dimensions"],
        json!([["Source"]])
    );
    assert_eq!(
        document["_aws"]["CloudWatchMetrics"][0]["Namespace"],
        "example/AuthenticationAudit"
    );
}

#[test]
fn membership_audit_builders_preserve_workspace_images_actor_and_source() {
    use authentication_core::audit::*;
    let sub = "00000000-0000-4000-8000-000000000007";
    let id = "00000000-0000-4000-8000-000000000009";
    let support = SupportAuthorization {
        authorization_reason: SupportReason::ClientAdminRequest,
        authorized_by: Some("Jane, Client Administrator".into()),
    };
    for (action, name) in [
        (MembershipAction::Create, "support-audit-user-create"),
        (
            MembershipAction::PermissionChange,
            "support-audit-permission-change",
        ),
        (MembershipAction::Delete, "support-audit-user-delete"),
    ] {
        same(
            name,
            membership(
                action,
                sub,
                "newuser@example.test",
                "client-a",
                "admin-portal:00000000-0000-4000-8000-000000000001",
                Some(&support),
                &["Admin".into()],
                &["Basic".into()],
                id,
                &now(),
            ),
        );
    }
    same(
        "client-audit-user-delete",
        membership(
            MembershipAction::Delete,
            sub,
            "newuser@example.test",
            "client-a",
            "jane@example.test",
            None,
            &[],
            &[],
            id,
            &now(),
        ),
    );
}

#[test]
fn support_authorization_rejects_missing_client_authorizer_unknown_reasons_and_invalid_names() {
    use authentication_core::audit::SupportAuthorization;
    for reason in [
        "CLIENT_ADMIN_REQUEST",
        "INITIAL_ACCOUNT_SETUP",
        "ACCOUNT_RECOVERY",
        "SECURITY_RESPONSE",
    ] {
        let parsed: SupportAuthorization =
            serde_json::from_value(json!({"authorizationReason":reason})).unwrap();
        assert_eq!(parsed.validate().is_ok(), reason != "CLIENT_ADMIN_REQUEST");
    }
    assert!(
        serde_json::from_value::<SupportAuthorization>(json!({"authorizationReason":"OTHER"}))
            .is_err()
    );
    for name in ["", "=Formula", "Jane123"] {
        let parsed: SupportAuthorization = serde_json::from_value(
            json!({"authorizationReason":"CLIENT_ADMIN_REQUEST","authorizedBy":name}),
        )
        .unwrap();
        assert!(parsed.validate().is_err());
    }
    let parsed:SupportAuthorization=serde_json::from_value(json!({"authorizationReason":"CLIENT_ADMIN_REQUEST","authorizedBy":" Jane, Administrator "})).unwrap();
    assert!(parsed.validate().is_ok());
    assert_eq!(
        serde_json::to_value(parsed).unwrap()["authorizedBy"],
        "Jane, Administrator"
    );
}
