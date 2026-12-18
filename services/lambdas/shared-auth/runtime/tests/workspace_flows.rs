//! Main-path and rejection checks for PROFILE-owned email and source-shaped ceremonies.
use async_trait::async_trait;
use authentication_core::{flows::*, workspace_passkeys::*, workspace_records::*};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use std::sync::Mutex;
mod common;
#[path = "passkey_crypto/fixtures.rs"]
mod fixtures;
#[path = "support/workspace_memory.rs"]
mod memory;
use memory::*;
#[derive(Default)]
struct Provider {
    sent: Mutex<Vec<(String, String)>>,
    audits: Mutex<Vec<Value>>,
    lookups: Mutex<Vec<String>>,
    permissions: Mutex<Vec<Permission>>,
    deny: bool,
    directory: Value,
    email_conflict: bool,
    owned_email: Option<String>,
    email_changes: Mutex<Vec<String>>,
}
#[async_trait]
impl Providers for Provider {
    async fn audit(&self, row: Value) -> Result<(), Error> {
        self.audits.lock().unwrap().push(row);
        Ok(())
    }

    async fn client_eligible(&self, app: &Application, client: &str) -> Result<bool, Error> {
        Ok(self.directory.get(client).is_some_and(|row| {
            app.client_directory_conditions
                .iter()
                .all(|c| c.matches(row))
        }))
    }
    async fn create_user(&self, _email: &str) -> Result<(String, String), Error> {
        Ok((
            "00000000-0000-4000-8000-000000000007".into(),
            "00000000-0000-4000-8000-000000000008".into(),
        ))
    }
    async fn update_email(&self, _: &str, email: &str) -> Result<(), Error> {
        self.email_changes.lock().unwrap().push(email.into());
        if self.email_conflict {
            Err(Error::Conflict)
        } else {
            Ok(())
        }
    }
    async fn email_owner(&self, email: &str) -> Result<Option<EmailOwner>, Error> {
        self.lookups.lock().unwrap().push(email.into());
        if self.owned_email.as_deref() == Some(email) {
            return Ok(Some(EmailOwner {
                subject: "00000000-0000-4000-8000-000000000007".into(),
                username: "00000000-0000-4000-8000-000000000008".into(),
            }));
        }
        Ok(if email == "jane@example.test" {
            Some(EmailOwner {
                subject: SUB.into(),
                username: "00000000-0000-4000-8000-000000000002".into(),
            })
        } else {
            None
        })
    }
    async fn username_for_sub(&self, s: &str) -> Result<String, Error> {
        self.lookups.lock().unwrap().push(s.into());
        Ok("00000000-0000-4000-8000-000000000002".into())
    }
    async fn send_code(
        &self,
        _: &Application,
        email: &str,
        code: &str,
        _: &str,
        _: u64,
    ) -> Result<(), Error> {
        self.sent.lock().unwrap().push((email.into(), code.into()));
        Ok(())
    }
    async fn authorize(&self, p: Permission) -> Result<bool, Error> {
        self.permissions.lock().unwrap().push(p);
        Ok(!self.deny)
    }
    async fn initiate(&self, _: &Application, u: &str) -> Result<Value, Error> {
        Ok(json!({"username":u}))
    }
    async fn answer(
        &self,
        _: &Application,
        _: &str,
        _: &str,
        _: &str,
        _: Value,
    ) -> Result<Value, Error> {
        Err(Error::Unavailable)
    }
    async fn refresh(&self, _: &Application, _: &str, _: &str, _: bool) -> Result<Value, Error> {
        Err(Error::Unavailable)
    }
    async fn sign_out(&self, _: &str) -> Result<(), Error> {
        Ok(())
    }
}
fn app() -> Application {
    Application {
        name: "Portal".into(),
        id: "customer-portal".into(),
        client_id: "appclient".into(),
        vendor: "connectedmind".into(),
        rp_name: "Example".into(),
        sender_identity: "verify@example.test".into(),
        login_branding: authentication_core::flows::LoginBranding {
            display_name: "Example".into(),
            logo_url: None,
            badge_light: None,
            badge_dark: None,
            primary_color: "#1a1a2e".into(),
            terms_url: None,
        },
        rp_id: "connectedmind.invalid".into(),
        origins: vec![fixtures::ORIGIN.into()],
        callback_urls: vec![format!("{}/callback", fixtures::ORIGIN)],
        policy_store_id: "synthetic-store".into(),
        app_roles: vec!["Admin".into()],
        client_manager_roles: vec![],
        managed_client_applications: vec![],
        client_directory_conditions: vec![],
        self_signup: None,
        client_roles: vec!["Admin".into()],
    }
}
fn flows() -> Flows<Memory, Provider> {
    let r = repository();
    r.store.insert(fixture("profile-update"));
    r.store.insert(fixture("application-grant"));
    r.store.insert(fixture("client-membership"));
    Flows {
        repository: r,
        providers: Provider::default(),
        settings: authentication_core::settings::Settings::RULED,
    }
}
fn event(source: &str, request: Value) -> Value {
    json!({"version":"1","region":"us-east-2","userPoolId":"us-east-2_test","userName":"00000000-0000-4000-8000-000000000002","callerContext":{"clientId":"appclient"},"triggerSource":source,"request":request,"response":{}})
}
#[tokio::test]
async fn otp_uses_current_profile_contact_copy_without_email_owner_records() {
    let f = flows();
    let a = app();
    let started = f.start_login(&a, " JANE@EXAMPLE.TEST ").await.unwrap();
    assert_eq!(started["username"], "00000000-0000-4000-8000-000000000002");
    assert_eq!(
        f.providers.lookups.lock().unwrap().as_slice(),
        ["jane@example.test", SUB]
    );
    let request = json!({"userAttributes":{"sub":SUB},"session":[]});
    let input = event("CreateAuthChallenge_Authentication", request.clone());
    let output = f.trigger(&a, input, &now()).await.unwrap();
    assert_eq!(output["request"], request);
    let private = &output["response"]["privateChallengeParameters"];
    assert_eq!(private["answerType"], "OTP");
    let sent = f.providers.sent.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, "jane@example.test");
    let verified=f.trigger(&a,event("VerifyAuthChallengeResponse_Authentication",json!({"userAttributes":{"sub":SUB},"privateChallengeParameters":private,"challengeAnswer":sent[0].1})),&now()).await.unwrap();
    assert_eq!(verified["response"]["answerCorrect"], true);
    let unknown = f
        .trigger(
            &a,
            event(
                "CreateAuthChallenge_Authentication",
                json!({"userNotFound":true,"session":[]}),
            ),
            &now(),
        )
        .await
        .unwrap();
    assert_eq!(
        unknown["response"]["privateChallengeParameters"]["answerType"],
        "OTP_UNAVAILABLE"
    );
    assert_eq!(f.providers.sent.lock().unwrap().len(), 1);
    assert!(
        f.repository
            .store
            .rows
            .lock()
            .unwrap()
            .keys()
            .all(|k| k.starts_with("USER#"))
    );
}
#[tokio::test]
async fn email_change_updates_cognito_after_both_codes_before_publishing_contact_copies() {
    let f = flows();
    let a = app();
    f.start_email(&a, SUB, " NEW@EXAMPLE.TEST ", &now())
        .await
        .unwrap();
    let current = f.providers.sent.lock().unwrap()[0].clone();
    assert_eq!(current.0, "jane@example.test");
    f.verify_email(&a, SUB, "verify-current", Some(&current.1), &now())
        .await
        .unwrap();
    let new = f.providers.sent.lock().unwrap()[1].clone();
    assert_eq!(new.0, "new@example.test");
    let result = f
        .verify_email(&a, SUB, "verify-new", Some(&new.1), &now())
        .await
        .unwrap();
    assert_eq!(
        result,
        json!({"success":true,"newEmail":"new@example.test"})
    );
    f.repository.store.assert_row("profile-email-finalize");
    f.repository.store.assert_row("membership-email-propagate");
    assert_eq!(
        f.providers.lookups.lock().unwrap().as_slice(),
        [SUB, "new@example.test"]
    );
    assert_eq!(
        f.providers.email_changes.lock().unwrap().as_slice(),
        ["new@example.test"]
    );
    assert!(
        f.repository
            .profile_by_email("jane@example.test")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        f.repository
            .profile_by_email("new@example.test")
            .await
            .unwrap()
            .is_some()
    );
}
#[test]
fn flat_challenge_round_trip_verifies_a_real_signed_assertion_without_library_state_attributes() {
    let a = app();
    let (mut domain, key) = fixtures::credential();
    domain.user_id = SUB.into();
    domain.user_handle = URL_SAFE_NO_PAD.encode(SUB.as_bytes());
    let material = CredentialInput {
        user_id: SUB.into(),
        cognito_username: domain.cognito_username.clone(),
        email: domain.email.clone(),
        credential_id: domain.credential_id.clone(),
        public_key: domain.public_key.clone(),
        counter: 0,
        transports: Some(domain.transports.clone()),
        device_type: Some(DeviceType::SingleDevice),
        backed_up: Some(false),
        friendly_name: "Laptop".into(),
        rp_id: domain.rp_id.clone(),
    };
    let credential = Credential::new(material, &now());
    for discoverable in [false, true] {
        let (row, options) = authentication_begin(
            &a.binding(),
            if discoverable { None } else { Some(SUB) },
            if discoverable {
                &[]
            } else {
                std::slice::from_ref(&credential)
            },
            &now(),
        )
        .unwrap();
        let persisted = serde_json::to_value(&row).unwrap();
        assert!(persisted.get("stateJson").is_none());
        assert!(persisted.get("clientId").is_none());
        let restored: Challenge = serde_json::from_value(persisted).unwrap();
        let assertion = fixtures::assertion(
            &domain,
            &key,
            options["challenge"].as_str().unwrap(),
            fixtures::ORIGIN,
            1,
            0x05,
            false,
        );
        assert_eq!(
            authentication_complete(&a.binding(), &restored, &credential, &assertion, &now())
                .unwrap(),
            1
        );
        let mut other = a.binding();
        other.client_id = "otherclient".into();
        other.rp_id = "other.invalid".into();
        other.origins = vec!["https://auth.other.invalid".into()];
        assert!(
            authentication_complete(&other, &restored, &credential, &assertion, &now()).is_err()
        );
        let mut bad = restored.clone();
        bad.challenge = URL_SAFE_NO_PAD.encode(b"different-server-challenge");
        assert!(
            authentication_complete(&a.binding(), &bad, &credential, &assertion, &now()).is_err()
        );
    }
}
#[tokio::test]
async fn refresh_selection_reloads_membership_and_never_infers_organization_families() {
    let f = flows();
    let a = app();
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    f.select_client(&a, &claims, "client-a", &now())
        .await
        .unwrap();
    let metadata = json!({"authSessionId":"login-a","authSelectionRequired":"true"});
    let switch = f
        .repository
        .get::<Selection>(Key::selection(SUB, &a.client_id, "login-a"), true)
        .await
        .unwrap()
        .unwrap()
        .switch_id;
    assert_eq!(
        f.selection_claims(&a, SUB, &metadata, &now())
            .await
            .unwrap(),
        json!({"custom:switchId":switch,"custom:applicationId":"customer-portal","custom:vendor":"connectedmind","custom:clientId":"client-a","custom:authSessionId":"login-a"})
    );
    f.repository
        .store
        .rows
        .lock()
        .unwrap()
        .remove(&id(&json!(Key::user(SUB, "CLIENT#client-a"))));
    assert_eq!(
        f.selection_claims(&a, SUB, &metadata, &now()).await,
        Err(Error::Forbidden)
    );
}

#[tokio::test]
async fn cognito_passkey_verification_uses_strict_workspace_metadata_and_consumes_the_flat_challenge()
 {
    let f = flows();
    let a = app();
    let (mut domain, key) = fixtures::credential();
    domain.user_id = SUB.into();
    domain.user_handle = URL_SAFE_NO_PAD.encode(SUB.as_bytes());
    let c = Credential::new(
        CredentialInput {
            user_id: SUB.into(),
            cognito_username: domain.cognito_username.clone(),
            email: domain.email.clone(),
            credential_id: domain.credential_id.clone(),
            public_key: domain.public_key.clone(),
            counter: 0,
            transports: Some(domain.transports.clone()),
            device_type: Some(DeviceType::SingleDevice),
            backed_up: Some(false),
            friendly_name: "Laptop".into(),
            rp_id: domain.rp_id.clone(),
        },
        &now(),
    );
    f.repository.put_credential(&c).await.unwrap();
    let (row, options) =
        authentication_begin(&a.binding(), Some(SUB), std::slice::from_ref(&c), &now()).unwrap();
    f.repository.put_challenge(&row).await.unwrap();
    let assertion = fixtures::assertion(
        &domain,
        &key,
        options["challenge"].as_str().unwrap(),
        "https://unlisted.connectedmind.invalid",
        1,
        0x05,
        false,
    );
    let request = json!({"userAttributes":{"sub":SUB},"privateChallengeParameters":{"answerType":"PASSKEY","challengeId":row.challenge_id,"rpId":a.rp_id,"userId":SUB},"challengeAnswer":serde_json::to_string(&assertion).unwrap()});
    let mut malformed = request.clone();
    malformed["clientMetadata"] =
        json!({"discoverableChallengeId":row.challenge_id,"extra":"not-allowed"});
    assert_eq!(
        f.trigger(
            &a,
            event("VerifyAuthChallengeResponse_Authentication", malformed),
            &now()
        )
        .await
        .unwrap()["response"]["answerCorrect"],
        false
    );
    assert_eq!(
        f.trigger(
            &a,
            event(
                "VerifyAuthChallengeResponse_Authentication",
                request.clone()
            ),
            &now()
        )
        .await
        .unwrap()["response"]["answerCorrect"],
        true
    );
    assert_eq!(
        f.repository
            .credential(&c.material.credential_id)
            .await
            .unwrap()
            .unwrap()
            .material
            .counter,
        1
    );
    assert_eq!(
        f.trigger(
            &a,
            event("VerifyAuthChallengeResponse_Authentication", request),
            &now()
        )
        .await
        .unwrap()["response"]["answerCorrect"],
        false
    );
}

#[tokio::test]
async fn current_app_grant_and_avp_decision_are_required_before_protected_profile_operations() {
    let mut f = flows();
    let a = app();
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    f.check_access(&a, &claims, "ReadProfile", None)
        .await
        .unwrap();
    f.providers.deny = true;
    assert_eq!(
        f.check_access(&a, &claims, "ReadProfile", None).await,
        Err(Error::Forbidden)
    );
    f.providers.deny = false;
    f.repository
        .store
        .rows
        .lock()
        .unwrap()
        .remove(&id(&json!(Key::user(SUB, "APP#customer-portal"))));
    assert_eq!(
        f.check_access(&a, &claims, "ReadProfile", None).await,
        Err(Error::Forbidden)
    );
}

#[tokio::test]
async fn application_provisioning_and_independent_client_grants_write_source_profiles_and_preserve_configured_app_roles()
 {
    use authentication_core::members::GrantUser;
    let f = flows();
    let a = app();
    let target = "00000000-0000-4000-8000-000000000007";
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "00000000-0000-4000-8000-000000000002".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    use_application(&f, &a, &mut claims).await;
    let input = || GrantUser {
        email: "newuser@example.test".into(),
        first_name: " NEW ".into(),
        last_name: " USER ".into(),
        roles: vec!["Admin".into()],
        target_application_id: None,
        repair_missing_admission: false,
        support_authorization: None,
    };
    f.grant_app_user(&a, &claims, input(), &now())
        .await
        .unwrap();
    f.repository.store.assert_row("new-profile-create");
    f.repository.store.assert_row("configured-app-role-grant");
    let keys = f
        .repository
        .store
        .rows
        .lock()
        .unwrap()
        .keys()
        .filter(|k| k.starts_with(&format!("USER#{target}|")))
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(keys.len(), 2);
    let clock = authentication_core::flows::instant();
    f.repository
        .put_selection(
            &Selection::client(
                SUB,
                &a.client_id,
                "login-a",
                "customer-portal",
                "client-a",
                &clock,
            ),
            clock.epoch_seconds,
        )
        .await
        .unwrap();
    claims.selected_application = Some(a.id.clone());
    claims.selected_client = Some("client-a".into());
    bind_switch(&f, &a, &mut claims).await;
    claims.auth_session_id = Some("login-a".into());
    f.grant_client_user(&a, &claims, "client-a", input(), &now())
        .await
        .unwrap();
    f.repository
        .store
        .assert_row("admin-created-client-membership");
    f.repository.store.assert_row("configured-app-role-grant");
    assert!(
        f.repository
            .store
            .rows
            .lock()
            .unwrap()
            .keys()
            .all(|k| !k.contains("REP_COMPANY#")
                && !k.contains("TRUST_ORG#")
                && !k.contains("IDENTITY#"))
    );
}

#[tokio::test]
async fn operator_bootstrap_cannot_add_another_root_grant_to_an_initialized_application() {
    use authentication_core::members::GrantUser;
    let f = flows();
    let a = app();
    let before = f.repository.store.rows.lock().unwrap().clone();
    let result = f
        .bootstrap_first_user(
            &a,
            GrantUser {
                email: "another@example.test".into(),
                first_name: "Another".into(),
                last_name: "User".into(),
                roles: vec!["Admin".into()],
                target_application_id: None,
                repair_missing_admission: false,
                support_authorization: None,
            },
            &now(),
        )
        .await;
    assert_eq!(result, Err(Error::Forbidden));
    assert_eq!(*f.repository.store.rows.lock().unwrap(), before);
}

#[tokio::test]
async fn setting_application_roles_preserves_original_grant_provenance_and_requires_an_existing_row()
 {
    use authentication_core::workspace_store::{DocumentStore, Operation, StoreError};
    struct ExistingGrant(Memory);
    #[async_trait]
    impl DocumentStore for ExistingGrant {
        async fn execute(&self, op: Operation, input: Value) -> Result<Value, StoreError> {
            if op == Operation::Update && input["Key"]["sk"] == "APP#customer-portal" {
                assert_eq!(
                    input["ConditionExpression"],
                    "attribute_exists(pk) AND attribute_exists(sk)"
                );
                if !self.0.rows.lock().unwrap().contains_key(&id(&input["Key"])) {
                    return Err(StoreError::Conflict);
                }
            }
            self.0.execute(op, input).await
        }
    }
    let original = flows();
    let f = Flows {
        repository: authentication_core::workspace_store::Repository {
            store: ExistingGrant(original.repository.store),
            users: original.repository.users,
            exchanges: original.repository.exchanges,
            audit: original.repository.audit,
            stake: original.repository.stake,
        },
        providers: original.providers,
        settings: original.settings,
    };
    let mut a = app();
    a.app_roles.push("Basic".into());
    let later = Instant {
        iso: "2026-10-28T12:00:00.000Z".into(),
        epoch_seconds: 1793188800,
    };
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    let key = Key::user(SUB, "APP#customer-portal");
    let mut expected = f.repository.store.0.item(key.clone());
    expected["roles"] = json!(["Basic"]);
    use_application(&f, &a, &mut claims).await;
    f.set_app_roles(&a, &claims, SUB, vec!["Basic".into()], &later)
        .await
        .unwrap();
    assert_eq!(f.repository.store.0.item(key), expected);
    let requests = f.repository.store.0.requests.lock().unwrap();
    let (op, update) = requests.last().unwrap();
    assert_eq!(*op, Operation::Update);
    assert_eq!(update["UpdateExpression"], "SET #roles = :roles");
    assert_eq!(
        update["ExpressionAttributeValues"],
        json!({":roles":["Basic"]})
    );
    drop(requests);
    let target = "00000000-0000-4000-8000-000000000009";
    let mut profile = fixture("profile-update");
    profile["pk"] = format!("USER#{target}").into();
    f.repository.store.0.insert(profile);
    assert!(
        f.set_app_roles(&a, &claims, target, vec!["Admin".into()], &now())
            .await
            .is_err()
    );
    assert!(
        !f.repository
            .store
            .0
            .rows
            .lock()
            .unwrap()
            .contains_key(&id(&json!(Key::user(target, "APP#customer-portal"))))
    );
}

#[tokio::test]
async fn portal_navigation_keeps_selection_while_application_and_client_permissions_use_independent_roles()
 {
    let f = flows();
    let mut a = app();
    a.client_roles.push("Basic".into());
    let key = Key::user(SUB, "APP#customer-portal");
    let mut grant = f.repository.store.item(key.clone());
    grant["roles"] = json!(["Admin"]);
    f.repository.store.insert(grant);
    let member_key = Key::user(SUB, "CLIENT#client-a");
    let mut member = f.repository.store.item(member_key);
    member["roles"] = json!(["Basic"]);
    f.repository.store.insert(member);
    let now = authentication_core::flows::instant();
    f.repository
        .put_selection(
            &Selection::client(
                SUB,
                &a.client_id,
                "login-a",
                "customer-portal",
                "client-a",
                &now,
            ),
            now.epoch_seconds,
        )
        .await
        .unwrap();
    let mut claims = Claims {
        switch_id: None,
        selected_application: Some("customer-portal".into()),
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: Some("client-a".into()),
        auth_session_id: Some("login-a".into()),
    };
    bind_switch(&f, &a, &mut claims).await;
    let before = f.repository.store.rows.lock().unwrap().clone();
    f.app_users(&a, &claims, &now).await.unwrap();
    {
        let permissions = f.providers.permissions.lock().unwrap();
        let app_permission = permissions.last().unwrap();
        assert_eq!(app_permission.client_id, "");
        assert_eq!(app_permission.roles, vec!["Admin"]);
    }
    f.check_access(&a, &claims, "ReadClientUsers", None)
        .await
        .unwrap();
    {
        let permissions = f.providers.permissions.lock().unwrap();
        let client_permission = permissions.last().unwrap();
        assert_eq!(client_permission.client_id, "client-a");
        assert_eq!(client_permission.roles, vec!["Basic"]);
    }
    assert_eq!(*f.repository.store.rows.lock().unwrap(), before);
}

#[tokio::test]
async fn cognito_alias_conflict_reverts_pending_claim_without_updating_contact_copies() {
    let mut f = flows();
    f.providers.email_conflict = true;
    f.start_email(&app(), SUB, "new@example.test", &now())
        .await
        .unwrap();
    let code = f.providers.sent.lock().unwrap()[0].1.clone();
    f.verify_email(&app(), SUB, "verify-current", Some(&code), &now())
        .await
        .unwrap();
    let code = f.providers.sent.lock().unwrap()[1].1.clone();
    assert!(matches!(
        f.verify_email(&app(), SUB, "verify-new", Some(&code), &now())
            .await,
        Err(Error::Conflict)
    ));
    assert_eq!(
        f.repository.store.item(Key::user(SUB, "PROFILE"))["email"],
        "jane@example.test"
    );
    assert_eq!(
        f.repository.store.item(Key::user(SUB, "CLIENT#client-a"))["email"],
        "jane@example.test"
    );
    let pending = f
        .repository
        .store
        .item(Key::user(SUB, "PENDING_EMAIL_CHANGE"));
    assert_eq!(pending["step"], "verify-new");
    assert!(pending.get("cognitoUpdated").is_none());
}
#[tokio::test]
async fn support_membership_changes_pair_source_audit_rows_with_membership_in_one_transaction() {
    use authentication_core::{audit::*, members::GrantUser, workspace_store::Operation};
    let f = flows();
    let mut a = app();
    a.client_roles.push("Basic".into());
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    use_application(&f, &a, &mut claims).await;
    let support = SupportAuthorization {
        authorization_reason: SupportReason::ClientAdminRequest,
        authorized_by: Some("Jane, Client Administrator".into()),
    };
    let target = "00000000-0000-4000-8000-000000000007";
    f.grant_client_user(
        &a,
        &claims,
        "client-a",
        GrantUser {
            email: "newuser@example.test".into(),
            first_name: "New".into(),
            last_name: "User".into(),
            roles: vec!["Admin".into()],
            target_application_id: None,
            repair_missing_admission: false,
            support_authorization: Some(support.clone()),
        },
        &now(),
    )
    .await
    .unwrap();
    let member = f
        .repository
        .store
        .item(Key::user(target, "CLIENT#client-a"));
    assert_eq!(
        member["roleChangeCorrectionManifestEntry"]["previousMembershipRoles"],
        json!([])
    );
    assert_eq!(
        member["grantedBy"],
        "admin-portal:00000000-0000-4000-8000-000000000001"
    );
    f.set_client_roles(
        &a,
        &claims,
        "client-a",
        target,
        vec!["Basic".into()],
        Some(&support),
        &now(),
    )
    .await
    .unwrap();
    f.remove_client_user(&a, &claims, "client-a", target, Some(&support), &now())
        .await
        .unwrap();
    let requests = f.repository.store.requests.lock().unwrap();
    let transactions: Vec<_> = requests
        .iter()
        .filter(|(op, _)| *op == Operation::Transact)
        .collect();
    assert_eq!(transactions.len(), 3);
    for ((_, request), name) in transactions.iter().zip([
        "support-audit-user-create",
        "support-audit-permission-change",
        "support-audit-user-delete",
    ]) {
        let actions = request["TransactItems"].as_array().unwrap();
        assert!(actions.len() >= 2);
        let put = &actions.last().unwrap()["Put"];
        assert_eq!(put["TableName"], "Audit-Log");
        let mut actual = put["Item"].clone();
        let expected = fixture(name);
        actual["sk"] = expected["sk"].clone();
        assert_eq!(actual, expected);
    }
    drop(requests);
    assert!(
        f.repository
            .get::<Value>(Key::user(target, "CLIENT#client-a"), true)
            .await
            .unwrap()
            .is_none()
    );
}
#[tokio::test]
async fn client_removal_writes_client_event_without_support_reason_and_invalid_support_never_writes()
 {
    use authentication_core::audit::*;
    let f = flows();
    let a = app();
    let clock = instant();
    f.repository
        .put_selection(
            &Selection::client(
                SUB,
                &a.client_id,
                "login",
                "customer-portal",
                "client-a",
                &clock,
            ),
            clock.epoch_seconds,
        )
        .await
        .unwrap();
    let mut claims = Claims {
        switch_id: None,
        selected_application: Some("customer-portal".into()),
        vendor: "connectedmind".into(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login".into(),
        selected_client: Some("client-a".into()),
        auth_session_id: Some("login".into()),
    };
    bind_switch(&f, &a, &mut claims).await;
    let bad = SupportAuthorization {
        authorization_reason: SupportReason::ClientAdminRequest,
        authorized_by: None,
    };
    assert!(matches!(
        f.set_client_roles(&a, &claims, "client-a", SUB, vec![], Some(&bad), &now())
            .await,
        Err(Error::Invalid)
    ));
    let target = "00000000-0000-4000-8000-000000000007";
    assert_eq!(
        f.remove_client_user(&a, &claims, "client-a", SUB, None, &now())
            .await,
        Err(Error::Forbidden)
    );
    f.repository
        .put_app_grant(&AppGrant::new(target, &a.id, "operator", &now()))
        .await
        .unwrap();
    let mut member = f.repository.store.item(Key::user(SUB, "CLIENT#client-a"));
    member["pk"] = json!(format!("USER#{target}"));
    f.repository.store.insert(member);
    f.remove_client_user(&a, &claims, "client-a", target, None, &now())
        .await
        .unwrap();
    let rows = f.repository.store.rows.lock().unwrap();
    let audit = rows
        .values()
        .find(|r| r["action"] == "USER_DELETE")
        .unwrap();
    let mut expected = fixture("client-audit-user-delete");
    expected["entityId"] = json!(format!("USER#{target}"));
    expected["entityName"] = json!("jane@example.test");
    expected["newImage"]["affectedUserEmail"] = json!("jane@example.test");
    expected["sk"] = audit["sk"].clone();
    assert_eq!(*audit, expected);
}

#[tokio::test]
async fn native_or_profile_email_owner_refuses_change_reverts_pending_and_never_calls_cognito_update()
 {
    for native in [true, false] {
        let mut f = flows();
        if native {
            f.providers.owned_email = Some("new@example.test".into());
        } else {
            f.repository
                .put_profile(&Profile::create(
                    "00000000-0000-4000-8000-000000000007",
                    "New",
                    "Owner",
                    "new@example.test",
                    "operator",
                    &now(),
                ))
                .await
                .unwrap();
        }
        f.start_email(&app(), SUB, "new@example.test", &now())
            .await
            .unwrap();
        let current = f.providers.sent.lock().unwrap()[0].1.clone();
        f.verify_email(&app(), SUB, "verify-current", Some(&current), &now())
            .await
            .unwrap();
        let code = f.providers.sent.lock().unwrap()[1].1.clone();
        let before = f
            .repository
            .store
            .item(Key::user(SUB, "PENDING_EMAIL_CHANGE"));
        assert!(matches!(
            f.verify_email(&app(), SUB, "verify-new", Some(&code), &now())
                .await,
            Err(Error::Conflict)
        ));
        let after = f
            .repository
            .store
            .item(Key::user(SUB, "PENDING_EMAIL_CHANGE"));
        assert_eq!(after["step"], "verify-new");
        assert_eq!(after["ttl"], before["ttl"]);
        assert!(after.get("cognitoUpdated").is_none());
        assert_eq!(
            f.repository.store.item(Key::user(SUB, "PROFILE"))["email"],
            "jane@example.test"
        );
        assert_eq!(
            f.repository.store.item(Key::user(SUB, "CLIENT#client-a"))["email"],
            "jane@example.test"
        );
        assert!(f.providers.email_changes.lock().unwrap().is_empty());
    }
}
#[tokio::test]
async fn ambiguous_profiles_or_native_profile_disagreement_return_conflict_before_starting_login() {
    let a = app();
    let f = flows();
    f.repository
        .put_profile(&Profile::create(
            "00000000-0000-4000-8000-000000000007",
            "Other",
            "Owner",
            "jane@example.test",
            "operator",
            &now(),
        ))
        .await
        .unwrap();
    assert!(matches!(
        f.start_login(&a, "jane@example.test").await,
        Err(Error::Conflict)
    ));
    let mut f = flows();
    f.providers.owned_email = Some("jane@example.test".into());
    assert!(matches!(
        f.start_login(&a, "jane@example.test").await,
        Err(Error::Conflict)
    ));
    let f = flows();
    f.repository
        .store
        .rows
        .lock()
        .unwrap()
        .remove(&id(&json!(Key::user(SUB, "PROFILE"))));
    assert!(matches!(
        f.start_login(&a, "jane@example.test").await,
        Err(Error::Conflict)
    ));
}

#[tokio::test]
async fn switching_replaces_the_same_selection_key_and_rejects_old_tokens_for_app_and_client_operations()
 {
    let f = flows();
    let a = app();
    let clock = instant();
    f.repository
        .put_membership(&ClientMembership::new(
            SUB,
            "client-b",
            "jane@example.test",
            &a.vendor,
            vec!["Admin".into()],
            "actor",
            &clock,
        ))
        .await
        .unwrap();
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: a.vendor.clone(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login-a".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    f.select_client(&a, &claims, "client-a", &clock)
        .await
        .unwrap();
    claims.selected_application = Some(a.id.clone());
    claims.selected_client = Some("client-a".into());
    bind_switch(&f, &a, &mut claims).await;
    claims.auth_session_id = Some("login-a".into());
    f.check_access(&a, &claims, "ReadAppUsers", None)
        .await
        .unwrap();
    f.select_client(&a, &claims, "client-b", &clock)
        .await
        .unwrap();
    for action in [
        "ReadAppUsers",
        "ReadClientUsers",
        "ReadProfile",
        "SelectClient",
    ] {
        assert!(matches!(
            f.check_access(&a, &claims, action, None).await,
            Err(Error::Forbidden)
        ));
    }
    let next = f
        .selection_claims(
            &a,
            SUB,
            &json!({"authSessionId":"login-a","authSelectionRequired":"true"}),
            &clock,
        )
        .await
        .unwrap();
    assert_eq!(next["custom:clientId"], "client-b");
    assert_eq!(next["custom:vendor"], a.vendor);
    claims.selected_client = Some("client-b".into());
    bind_switch(&f, &a, &mut claims).await;
    f.check_access(&a, &claims, "ReadClientUsers", None)
        .await
        .unwrap();
    let rows: Vec<Selection> = f
        .repository
        .user_rows(SUB, "SELECTION#", true)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    let other = ClientMembership::new(
        SUB,
        "foreign",
        "jane@example.test",
        "another-brand",
        vec!["Admin".into()],
        "actor",
        &clock,
    );
    f.repository.put_membership(&other).await.unwrap();
    assert!(matches!(
        f.select_client(&a, &claims, "foreign", &clock).await,
        Err(Error::Forbidden)
    ));
}

#[tokio::test]
async fn quotes_and_backslashes_are_refused_before_unauthenticated_directory_lookup() {
    let f = flows();
    for email in ["a\"b@example.test", "a\\b@example.test"] {
        assert!(matches!(
            f.start_login(&app(), email).await,
            Err(Error::Invalid)
        ));
    }
    assert!(f.providers.lookups.lock().unwrap().is_empty());
}

#[tokio::test]
async fn support_create_cannot_overwrite_a_concurrently_changed_application_grant() {
    use authentication_core::workspace_store::{DocumentStore, Operation, Repository, StoreError};
    use authentication_core::{
        audit::{SupportAuthorization, SupportReason},
        members::GrantUser,
    };
    struct Racing(Memory);
    #[async_trait]
    impl DocumentStore for Racing {
        async fn execute(&self, op: Operation, request: Value) -> Result<Value, StoreError> {
            if op == Operation::Transact {
                let put = request["TransactItems"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find_map(|a| {
                        a.get("ConditionCheck")
                            .filter(|p| p["Key"]["sk"] == "APP#customer-portal")
                    })
                    .unwrap();
                assert_eq!(
                    put["ConditionExpression"],
                    "attribute_exists(pk) AND attribute_exists(sk) AND #grantedAt = :grantedAt AND #grantedBy = :grantedBy AND (attribute_not_exists(#roles) OR #roles = :roles)"
                );
                assert_eq!(put["ExpressionAttributeValues"][":grantedBy"], "original");
                return Err(StoreError::Conflict);
            }
            self.0.execute(op, request).await
        }
    }
    let original = flows();
    let sub = "00000000-0000-4000-8000-000000000007";
    original
        .repository
        .put_profile(&Profile::create(
            sub,
            "New",
            "User",
            "newuser@example.test",
            "original",
            &now(),
        ))
        .await
        .unwrap();
    original
        .repository
        .put_app_grant(&AppGrant::new(sub, "customer-portal", "original", &now()))
        .await
        .unwrap();
    let f = Flows {
        repository: Repository {
            store: Racing(original.repository.store),
            users: original.repository.users,
            exchanges: original.repository.exchanges,
            audit: original.repository.audit,
            stake: original.repository.stake,
        },
        providers: original.providers,
        settings: original.settings,
    };
    let a = app();
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: a.vendor.clone(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "login".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    use_application(&f, &a, &mut claims).await;
    let result = f
        .grant_client_user(
            &a,
            &claims,
            "client-a",
            GrantUser {
                email: "newuser@example.test".into(),
                first_name: "New".into(),
                last_name: "User".into(),
                roles: vec!["Admin".into()],
                target_application_id: None,
                repair_missing_admission: false,
                support_authorization: Some(SupportAuthorization {
                    authorization_reason: SupportReason::InitialAccountSetup,
                    authorized_by: None,
                }),
            },
            &now(),
        )
        .await;
    assert!(matches!(result, Err(Error::Conflict)));
    assert!(
        f.repository
            .get::<Value>(Key::user(sub, "CLIENT#client-a"), true)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !f.repository
            .store
            .0
            .rows
            .lock()
            .unwrap()
            .values()
            .any(|row| row["action"] == "USER_CREATE")
    );
}

async fn use_application<S: authentication_core::workspace_store::DocumentStore, P: Providers>(
    f: &Flows<S, P>,
    app: &Application,
    claims: &mut Claims,
) {
    f.select_application(app, claims, None, &instant())
        .await
        .unwrap();
    claims.selected_application = Some(app.id.clone());
    claims.auth_session_id = Some(claims.origin_jti.clone());
    bind_switch(f, app, claims).await;
}

#[tokio::test]
async fn one_login_switches_application_with_its_own_grant_roles_and_policy_store_and_refuses_earlier_tokens()
 {
    let f = flows();
    let a = app();
    let mut b = a.clone();
    b.id = "client-portal".into();
    b.name = "Client Portal".into();
    b.policy_store_id = "client-policy-store".into();
    let clock = instant();
    f.repository.store.insert(json!({"pk":format!("USER#{SUB}"),"sk":"APP#client-portal","grantedAt":clock.iso,"grantedBy":"operator","roles":["Basic"]}));
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: a.vendor.clone(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: a.client_id.clone(),
        origin_jti: "shared-login".into(),
        selected_client: None,
        auth_session_id: None,
    };
    bind_switch(&f, &a, &mut claims).await;
    use_application(&f, &a, &mut claims).await;
    f.select_client(&a, &claims, "client-a", &clock)
        .await
        .unwrap();
    claims.selected_client = Some("client-a".into());
    bind_switch(&f, &a, &mut claims).await;
    f.check_access(&b, &claims, "SelectClient", None)
        .await
        .unwrap();
    f.check_access(&a, &claims, "ReadAppUsers", None)
        .await
        .unwrap();
    f.select_application(&b, &claims, None, &clock)
        .await
        .unwrap();
    assert!(matches!(
        f.check_access(&a, &claims, "ReadAppUsers", None).await,
        Err(Error::Forbidden)
    ));
    let token = f
        .selection_claims(
            &b,
            SUB,
            &json!({"authSessionId":"shared-login","authSelectionRequired":"true"}),
            &clock,
        )
        .await
        .unwrap();
    assert_eq!(token["custom:applicationId"], b.id);
    assert!(token.get("custom:clientId").is_none());
    claims.selected_application = Some(b.id.clone());
    claims.selected_client = None;
    bind_switch(&f, &a, &mut claims).await;
    f.check_access(&b, &claims, "ReadAppUsers", None)
        .await
        .unwrap();
    let permissions = f.providers.permissions.lock().unwrap();
    let current = permissions.last().unwrap();
    assert_eq!(current.policy_store_id, "client-policy-store");
    assert_eq!(current.application_id, b.id);
    assert_eq!(current.roles, vec!["Basic".to_owned()]);
    drop(permissions);
    assert!(matches!(
        f.check_access(&a, &claims, "ReadAppUsers", None).await,
        Err(Error::Forbidden)
    ));
    let mut ungranted = b.clone();
    ungranted.id = "ungranted".into();
    assert!(matches!(
        f.select_application(&ungranted, &claims, None, &clock)
            .await,
        Err(Error::Forbidden)
    ));
}

async fn bind_switch<S: authentication_core::workspace_store::DocumentStore, P: Providers>(
    f: &Flows<S, P>,
    app: &Application,
    claims: &mut Claims,
) {
    let session = claims
        .auth_session_id
        .as_deref()
        .unwrap_or(&claims.origin_jti);
    claims.switch_id = f
        .repository
        .get::<Selection>(Key::selection(&claims.sub, &app.client_id, session), true)
        .await
        .unwrap()
        .map(|row| row.switch_id);
}

// A real token is reconstructed from the pre-token output, rather than copying
// the row's switch id into an otherwise stale token.
async fn refreshed_claims(
    f: &Flows<Memory, Provider>,
    app: &Application,
    previous: &Claims,
) -> Claims {
    let token = f.selection_claims(app, SUB, &json!({"authSessionId":previous.auth_session_id.as_deref().unwrap_or(&previous.origin_jti),"authSelectionRequired":"true"}), &instant()).await.unwrap();
    let mut value = serde_json::to_value(previous).unwrap();
    for key in [
        "custom:switchId",
        "custom:clientId",
        "custom:applicationId",
        "custom:authSessionId",
    ] {
        value.as_object_mut().unwrap().remove(key);
    }
    for (key, value_next) in token.as_object().unwrap() {
        value[key] = value_next.clone();
    }
    serde_json::from_value(value).unwrap()
}

#[tokio::test]
async fn returning_to_a_never_revives_the_first_a_token() {
    let f = flows();
    let a = app();
    let initial: Claims = serde_json::from_value(json!({"sub":SUB,"username":"opaque","client_id":a.client_id,"custom:vendor":a.vendor,"origin_jti":"round-trip"})).unwrap();
    f.select_client(&a, &initial, "client-a", &instant())
        .await
        .unwrap();
    let first = refreshed_claims(&f, &a, &initial).await;
    f.validate_selection(&a, &first).await.unwrap();
    f.select_application(&a, &first, None, &instant())
        .await
        .unwrap();
    let b = refreshed_claims(&f, &a, &first).await;
    f.select_client(&a, &b, "client-a", &instant())
        .await
        .unwrap();
    let last = refreshed_claims(&f, &a, &b).await;
    assert_ne!(first.switch_id, last.switch_id);
    assert!(matches!(
        f.validate_selection(&a, &first).await,
        Err(Error::Forbidden)
    ));
    f.validate_selection(&a, &last).await.unwrap();
    let mut missing = last;
    missing.switch_id = None;
    assert!(matches!(
        f.validate_selection(&a, &missing).await,
        Err(Error::Forbidden)
    ));
}

#[tokio::test]
async fn consumer_guard_returns_only_current_selected_scope_and_refuses_an_earlier_token() {
    let f = flows();
    let a = app();
    let initial: Claims = serde_json::from_value(json!({"sub":SUB,"username":"opaque","client_id":a.client_id,"custom:vendor":a.vendor,"origin_jti":"consumer"})).unwrap();
    assert!(f.validate_consumer_selection(&a, &initial).await.is_err());
    f.select_client(&a, &initial, "client-a", &instant())
        .await
        .unwrap();
    let first = refreshed_claims(&f, &a, &initial).await;
    let result = f.validate_consumer_selection(&a, &first).await.unwrap();
    assert!(result.valid);
    assert_eq!(result.application_id, a.id);
    assert_eq!(result.client_id.as_deref(), Some("client-a"));
    assert_eq!(Some(result.switch_id), first.switch_id);
    f.select_application(&a, &first, None, &instant())
        .await
        .unwrap();
    let current = refreshed_claims(&f, &a, &first).await;
    assert!(matches!(
        f.validate_consumer_selection(&a, &first).await,
        Err(Error::Forbidden)
    ));
    assert!(
        f.validate_consumer_selection(&a, &current)
            .await
            .unwrap()
            .client_id
            .is_none()
    );
}

async fn delegated_fixture() -> (Flows<Memory, Provider>, Vec<Application>, Claims) {
    let mut f = flows();
    let mut target = app();
    target.client_roles = vec!["Basic".into(), "Manager".into()];
    target.client_directory_conditions=serde_json::from_value(json!([{"path":"recordType","equals":"ClinicProfile"},{"path":"data.vendor","equals":"connectedmind"},{"path":"data.enabled","equals":true}])).unwrap();
    let mut actor = target.clone();
    actor.id = "admin-portal".into();
    actor.policy_store_id = "admin-policy".into();
    actor.client_roles = vec![];
    actor.client_directory_conditions = vec![];
    actor.managed_client_applications = vec![target.id.clone()];
    f.repository
        .put_app_grant(&AppGrant::new(SUB, &actor.id, "operator", &now()))
        .await
        .unwrap();
    // The operator has no admission or client membership in the destination.
    f.repository
        .store
        .rows
        .lock()
        .unwrap()
        .remove(&id(&json!(Key::user(SUB, "APP#customer-portal"))));
    f.repository
        .store
        .rows
        .lock()
        .unwrap()
        .remove(&id(&json!(Key::user(SUB, "CLIENT#client-a"))));
    f.providers.directory = json!({"client-a":{"recordType":"ClinicProfile","data":{"vendor":"connectedmind","enabled":true}}});
    let mut claims = Claims {
        switch_id: None,
        selected_application: None,
        vendor: actor.vendor.clone(),
        sub: SUB.into(),
        username: "opaque".into(),
        client_id: actor.client_id.clone(),
        origin_jti: "delegated-login".into(),
        selected_client: None,
        auth_session_id: None,
    };
    use_application(&f, &actor, &mut claims).await;
    (f, vec![actor, target], claims)
}
fn delegated_input(repair: bool) -> authentication_core::members::GrantUser {
    serde_json::from_value(json!({"email":"newuser@example.test","firstName":"New","lastName":"User","roles":["Basic"],"targetApplicationId":"customer-portal","repairMissingAdmission":repair,"supportAuthorization":{"authorizationReason":"INITIAL_ACCOUNT_SETUP"}})).unwrap()
}
#[tokio::test]
async fn cmp_admin_provisioning_uses_actor_authority_but_writes_only_target_admission_and_keeps_other_grants()
 {
    let (f, apps, claims) = delegated_fixture().await;
    let sub = "00000000-0000-4000-8000-000000000007";
    f.repository
        .put_app_grant(&AppGrant::new(sub, "another-portal", "previous", &now()))
        .await
        .unwrap();
    let other = f
        .repository
        .store
        .item(Key::user(sub, "APP#another-portal"));
    f.grant_managed_client_user(
        &apps,
        &apps[0],
        &claims,
        "client-a",
        delegated_input(false),
        &now(),
    )
    .await
    .unwrap();
    assert!(
        f.repository
            .get::<Value>(Key::user(sub, "APP#admin-portal"), true)
            .await
            .unwrap()
            .is_none()
    );
    let target = f
        .repository
        .store
        .item(Key::user(sub, "APP#customer-portal"));
    assert!(target.get("roles").is_none_or(|v| v == &json!([])));
    assert_eq!(
        f.repository.store.item(Key::user(sub, "CLIENT#client-a"))["roles"],
        json!(["Basic"])
    );
    assert_eq!(
        f.repository
            .store
            .item(Key::user(sub, "APP#another-portal")),
        other
    );
    let permissions = f.providers.permissions.lock().unwrap();
    assert!(
        permissions
            .iter()
            .filter(|p| p.action == "ManageAppUsers")
            .all(|p| p.application_id == "admin-portal" && p.policy_store_id == "admin-policy")
    );
    drop(permissions);
    let requests = f.repository.store.requests.lock().unwrap();
    let transaction = &requests
        .iter()
        .rev()
        .find(|(op, _)| *op == authentication_core::workspace_store::Operation::Transact)
        .unwrap()
        .1;
    assert_eq!(transaction["TransactItems"].as_array().unwrap().len(), 3);
    let audit = &transaction["TransactItems"][2]["Put"]["Item"];
    assert_eq!(audit["newImage"]["targetApplicationId"], "customer-portal");
    assert_eq!(audit["newImage"]["actorApplicationId"], "admin-portal");
}
#[tokio::test]
async fn cmp_dangling_client_membership_requires_explicit_atomic_admission_repair_and_role_changes_never_admit()
 {
    let (f, apps, claims) = delegated_fixture().await;
    let sub = "00000000-0000-4000-8000-000000000007";
    f.repository
        .put_profile(&Profile::create(
            sub,
            "New",
            "User",
            "newuser@example.test",
            "previous",
            &now(),
        ))
        .await
        .unwrap();
    f.repository.store.insert(json!(ClientMembership::new(
        sub,
        "client-a",
        "newuser@example.test",
        "connectedmind",
        vec!["Basic".into()],
        "previous",
        &now()
    )));
    f.repository
        .put_app_grant(&AppGrant::new(sub, "admin-portal", "old-bug", &now()))
        .await
        .unwrap();
    let membership = f.repository.store.item(Key::user(sub, "CLIENT#client-a"));
    let wrong = f.repository.store.item(Key::user(sub, "APP#admin-portal"));
    let roles = || {
        serde_json::from_value(json!({"roles":["Manager"],"targetApplicationId":"customer-portal","supportAuthorization":{"authorizationReason":"INITIAL_ACCOUNT_SETUP"}})).unwrap()
    };
    assert_eq!(
        f.set_managed_client_roles(&apps, &apps[0], &claims, "client-a", sub, roles(), &now())
            .await,
        Err(Error::NotFound)
    );
    assert_eq!(
        f.grant_managed_client_user(
            &apps,
            &apps[0],
            &claims,
            "client-a",
            delegated_input(false),
            &now()
        )
        .await,
        Err(Error::Conflict)
    );
    f.grant_managed_client_user(
        &apps,
        &apps[0],
        &claims,
        "client-a",
        delegated_input(true),
        &now(),
    )
    .await
    .unwrap();
    assert_eq!(
        f.repository.store.item(Key::user(sub, "CLIENT#client-a")),
        membership
    );
    assert_eq!(
        f.repository.store.item(Key::user(sub, "APP#admin-portal")),
        wrong
    );
    let profile = f.repository.store.item(Key::user(sub, "PROFILE"));
    f.set_managed_client_roles(&apps, &apps[0], &claims, "client-a", sub, roles(), &now())
        .await
        .unwrap();
    let remove=serde_json::from_value(json!({"targetApplicationId":"customer-portal","supportAuthorization":{"authorizationReason":"INITIAL_ACCOUNT_SETUP"}})).unwrap();
    f.remove_managed_client_user(&apps, &apps[0], &claims, "client-a", sub, remove, &now())
        .await
        .unwrap();
    assert!(
        f.repository
            .get::<Value>(Key::user(sub, "CLIENT#client-a"), true)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(f.repository.store.item(Key::user(sub, "PROFILE")), profile);
    assert_eq!(
        f.repository.store.item(Key::user(sub, "APP#admin-portal")),
        wrong
    );
    assert!(
        f.repository
            .get::<Value>(Key::user(sub, "APP#customer-portal"), true)
            .await
            .unwrap()
            .is_some()
    );
}
#[tokio::test]
async fn delegated_provisioning_refuses_wrong_category_brand_actor_missing_target_and_target_roles_before_writes()
 {
    let (mut f, apps, claims) = delegated_fixture().await;
    let before = f.repository.store.rows.lock().unwrap().clone();
    let mut missing = delegated_input(false);
    missing.target_application_id = None;
    assert_eq!(
        f.grant_managed_client_user(&apps, &apps[0], &claims, "client-a", missing, &now())
            .await,
        Err(Error::Invalid)
    );
    let mut wrongrole = delegated_input(false);
    wrongrole.roles = vec!["Admin".into()];
    assert_eq!(
        f.grant_managed_client_user(&apps, &apps[0], &claims, "client-a", wrongrole, &now())
            .await,
        Err(Error::Invalid)
    );
    let mut cross = apps.clone();
    cross[1].vendor = "another-brand".into();
    assert_eq!(
        f.grant_managed_client_user(
            &cross,
            &cross[0],
            &claims,
            "client-a",
            delegated_input(false),
            &now()
        )
        .await,
        Err(Error::Invalid)
    );
    f.providers.directory = json!({"client-a":{"recordType":"CompanyDirectoryProfile","data":{"vendor":"connectedmind","enabled":true,"context":"trust"}}});
    assert_eq!(
        f.grant_managed_client_user(
            &apps,
            &apps[0],
            &claims,
            "client-a",
            delegated_input(false),
            &now()
        )
        .await,
        Err(Error::Forbidden)
    );
    f.providers.deny = true;
    assert_eq!(
        f.grant_managed_client_user(
            &apps,
            &apps[0],
            &claims,
            "client-a",
            delegated_input(false),
            &now()
        )
        .await,
        Err(Error::Forbidden)
    );
    assert_eq!(*f.repository.store.rows.lock().unwrap(), before);
}

#[tokio::test]
async fn scoped_role_removal_cannot_remove_the_last_configured_client_manager_and_name_changes_preserve_all_grants()
 {
    let (f, mut apps, claims) = delegated_fixture().await;
    apps[1].client_manager_roles = vec!["Manager".into()];
    let sub = "00000000-0000-4000-8000-000000000007";
    let mut input = delegated_input(false);
    input.roles = vec!["Manager".into()];
    f.grant_managed_client_user(&apps, &apps[0], &claims, "client-a", input, &now())
        .await
        .unwrap();
    let roles = || {
        serde_json::from_value(json!({"targetApplicationId":"customer-portal","roles":["Basic"],"supportAuthorization":{"authorizationReason":"INITIAL_ACCOUNT_SETUP"}})).unwrap()
    };
    assert_eq!(
        f.set_managed_client_roles(&apps, &apps[0], &claims, "client-a", sub, roles(), &now())
            .await,
        Err(Error::Forbidden)
    );
    let before = f.repository.store.item(Key::user(sub, "CLIENT#client-a"));
    let grant = f
        .repository
        .store
        .item(Key::user(sub, "APP#customer-portal"));
    let names=serde_json::from_value(json!({"targetApplicationId":"customer-portal","firstName":"Updated","lastName":"Member","supportAuthorization":{"authorizationReason":"INITIAL_ACCOUNT_SETUP"}})).unwrap();
    f.update_managed_client_names(&apps, &apps[0], &claims, "client-a", sub, names, &now())
        .await
        .unwrap();
    assert_eq!(
        f.repository.store.item(Key::user(sub, "CLIENT#client-a")),
        before
    );
    assert_eq!(
        f.repository
            .store
            .item(Key::user(sub, "APP#customer-portal")),
        grant
    );
    assert_eq!(
        f.repository.store.item(Key::user(sub, "PROFILE"))["firstName"],
        "Updated"
    );
    let other = "00000000-0000-4000-8000-000000000009";
    f.repository.store.insert(json!(ClientMembership::new(
        other,
        "client-a",
        "other@example.test",
        "connectedmind",
        vec!["Manager".into()],
        "previous",
        &now()
    )));
    f.repository
        .put_app_grant(&AppGrant::new(other, "customer-portal", "previous", &now()))
        .await
        .unwrap();
    f.set_managed_client_roles(&apps, &apps[0], &claims, "client-a", sub, roles(), &now())
        .await
        .unwrap();
    let requests = f.repository.store.requests.lock().unwrap();
    let tx = &requests
        .iter()
        .rev()
        .find(|(op, _)| *op == authentication_core::workspace_store::Operation::Transact)
        .unwrap()
        .1;
    assert!(
        tx["TransactItems"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action["ConditionCheck"]["Key"]
                == json!(Key::user(other, "CLIENT#client-a")))
    );
}

#[tokio::test]
async fn successful_passkey_and_otp_audits_use_verified_cognito_challenge_not_forged_browser_method()
 {
    for (kind, forged, expected) in [
        ("PASSKEY", "EMAIL_OTP", "PASSKEY_DIY"),
        ("EMAIL_OTP", "PASSKEY", "EMAIL_OTP"),
    ] {
        let f = flows();
        let a = app();
        let request = json!({"userAttributes":{"sub":SUB},"session":[{"challengeName":"CUSTOM_CHALLENGE","challengeResult":true,"challengeMetadata":kind}],"clientMetadata":{"authMethod":forged}});
        let output = f
            .trigger(
                &a,
                event("DefineAuthChallenge_Authentication", request),
                &now(),
            )
            .await
            .unwrap();
        assert_eq!(output["response"]["issueTokens"], true);
        {
            let audits = f.providers.audits.lock().unwrap();
            assert_eq!(
                audits.len(),
                1,
                "Verified successful custom authentication must record one LOGIN"
            );
            assert_eq!(audits[0]["action"], "LOGIN");
            assert_eq!(audits[0]["newImage"]["authMethod"], expected);
            assert_eq!(
                audits[0]["newImage"]["triggerSource"],
                "DefineAuthChallenge_Authentication"
            );
        }
        f.trigger(
            &a,
            event(
                "PostAuthentication_Authentication",
                json!({"userAttributes":{"sub":SUB},"clientMetadata":{"authMethod":forged}}),
            ),
            &now(),
        )
        .await
        .unwrap();
        assert_eq!(
            f.providers.audits.lock().unwrap().len(),
            1,
            "PostAuthentication must not duplicate or reclassify the verified login"
        );
    }
}
#[tokio::test]
async fn failed_or_unrecognized_challenge_cannot_claim_successful_login_even_with_passkey_metadata()
{
    for (name, kind, result) in [
        ("CUSTOM_CHALLENGE", "PASSKEY", false),
        ("PASSWORD_VERIFIER", "PASSKEY", true),
        ("CUSTOM_CHALLENGE", "UNKNOWN", true),
    ] {
        let f = flows();
        let a = app();
        let request = json!({"userAttributes":{"sub":SUB},"session":[{"challengeName":name,"challengeMetadata":kind,"challengeResult":result}],"clientMetadata":{"authMethod":"PASSKEY"}});
        let output = f
            .trigger(
                &a,
                event("DefineAuthChallenge_Authentication", request),
                &now(),
            )
            .await
            .unwrap();
        assert_eq!(output["response"]["issueTokens"], false);
        assert!(f.providers.audits.lock().unwrap().is_empty());
    }
}

/// Ours (crate::code_challenge, crate::settings, NOTICE.md): a code lasts five minutes from its e-mail, a retry after
/// a wrong code keeps the same code with no new e-mail and waits 30 seconds, and the per-person cap allows one code
/// e-mail a minute, so a second sign-in inside the minute gets a challenge with nothing to check.
#[tokio::test]
async fn codes_expire_retries_wait_and_keep_the_code_and_the_cap_counts_sign_ins() {
    let f = flows();
    let a = app();
    let t = now();
    let at = |offset: u64| Instant {
        iso: t.iso.clone(),
        epoch_seconds: t.epoch_seconds + offset,
    };
    let create = |session: Value| {
        event(
            "CreateAuthChallenge_Authentication",
            json!({"userAttributes":{"sub":SUB},"session":session}),
        )
    };
    let verify = |private: &Value, answer: &str| {
        event(
            "VerifyAuthChallengeResponse_Authentication",
            json!({"userAttributes":{"sub":SUB},"privateChallengeParameters":private,"challengeAnswer":answer}),
        )
    };

    let first = f.trigger(&a, create(json!([])), &t).await.unwrap();
    let private = first["response"]["privateChallengeParameters"].clone();
    let code = f.providers.sent.lock().unwrap()[0].1.clone();
    assert_eq!(private["expiresAt"], (t.epoch_seconds + 300).to_string());
    assert!(private.get("notBefore").is_none());
    let metadata = first["response"]["challengeMetadata"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        metadata,
        format!("EMAIL_OTP#{}#{code}", t.epoch_seconds + 300)
    );
    let public = &first["response"]["publicChallengeParameters"];
    assert!(public.get("answer").is_none() && public.get("retryAfterSeconds").is_none());

    let late = f
        .trigger(&a, verify(&private, &code), &at(300))
        .await
        .unwrap();
    assert_eq!(
        late["response"]["answerCorrect"], false,
        "five minutes and no more"
    );

    let session = json!([{"challengeName":"CUSTOM_CHALLENGE","challengeResult":false,"challengeMetadata":metadata}]);
    let retry = f.trigger(&a, create(session), &at(10)).await.unwrap();
    assert_eq!(
        f.providers.sent.lock().unwrap().len(),
        1,
        "a retry sends no e-mail"
    );
    let again = retry["response"]["privateChallengeParameters"].clone();
    assert_eq!(again["answer"], code.as_str());
    assert_eq!(again["expiresAt"], private["expiresAt"]);
    assert_eq!(again["notBefore"], (t.epoch_seconds + 40).to_string());
    assert_eq!(
        retry["response"]["publicChallengeParameters"]["retryAfterSeconds"],
        "30"
    );
    let early = f.trigger(&a, verify(&again, &code), &at(39)).await.unwrap();
    assert_eq!(
        early["response"]["answerCorrect"], false,
        "an answer during the wait is wrong"
    );
    let ok = f.trigger(&a, verify(&again, &code), &at(40)).await.unwrap();
    assert_eq!(ok["response"]["answerCorrect"], true);

    let capped = f.trigger(&a, create(json!([])), &at(59)).await.unwrap();
    assert_eq!(
        f.providers.sent.lock().unwrap().len(),
        1,
        "one code e-mail a minute"
    );
    assert_eq!(
        capped["response"]["privateChallengeParameters"]["answerType"],
        "OTP_UNAVAILABLE"
    );
    assert_eq!(capped["response"]["challengeMetadata"], "EMAIL_OTP");
    assert_eq!(
        capped["response"]["publicChallengeParameters"],
        first["response"]["publicChallengeParameters"],
        "a capped challenge looks the same from outside"
    );
    f.trigger(&a, create(json!([])), &at(60)).await.unwrap();
    assert_eq!(f.providers.sent.lock().unwrap().len(), 2);
}

/// Ours: the tries come from the settings.
#[tokio::test]
async fn the_settings_set_the_tries() {
    let mut f = flows();
    let a = app();
    let failed = json!({"challengeName":"CUSTOM_CHALLENGE","challengeResult":false,"challengeMetadata":"EMAIL_OTP"});
    let define = |n: usize| {
        event(
            "DefineAuthChallenge_Authentication",
            json!({"userAttributes":{"sub":SUB},"session":vec![failed.clone(); n]}),
        )
    };
    let fails = |out: Value| out["response"]["failAuthentication"] == true;
    assert!(!fails(f.trigger(&a, define(2), &now()).await.unwrap()));
    assert!(fails(f.trigger(&a, define(3), &now()).await.unwrap()));
    f.settings.code_tries = 2;
    assert!(fails(f.trigger(&a, define(2), &now()).await.unwrap()));
}

/// Ours (crate::step_up): a passkey sign-in leaves the session's row, naming the person's own passkey only.
#[tokio::test]
async fn a_passkey_sign_in_notes_the_session_for_step_up() {
    let f = flows();
    let key = fixture("passkey-register");
    f.repository.store.insert(key.clone());
    f.note_passkey_session(SUB, "jti-1", "Y3JlZGVudGlhbA", &now())
        .await;
    let row = f
        .repository
        .store
        .item(authentication_core::step_up::session_key(SUB, "jti-1"));
    assert_eq!(row["credentialKey"], key["sk"]);
    assert_eq!(row["ttl"], now().epoch_seconds + 13 * 3600);
    assert!(
        f.proved(SUB, "jti-1")
            .await
            .unwrap()
            .signed_in_with_passkey()
    );
    assert!(
        !f.proved(SUB, "jti-2")
            .await
            .unwrap()
            .signed_in_with_passkey()
    );

    // Someone else's passkey, or none: no row, so the session counts as a code session.
    let other = "00000000-0000-4000-8000-000000000009";
    f.note_passkey_session(other, "jti-3", "Y3JlZGVudGlhbA", &now())
        .await;
    f.note_passkey_session(SUB, "jti-4", "unknown", &now())
        .await;
    let rows = f.repository.store.rows.lock().unwrap();
    assert!(!rows.keys().any(|k| k.ends_with("SESSION#jti-3")));
    assert!(!rows.keys().any(|k| k.ends_with("SESSION#jti-4")));
}

/// Ours (crate::step_up, P2): a passkey added by a code session on an account with a stake is young; one added by a
/// passkey session is not; removing one from a code session holds payouts.
#[tokio::test]
async fn young_passkeys_and_removal_holds_follow_the_session_and_the_stake() {
    let mut f = flows();
    let t = now().epoch_seconds;
    let marks = f.new_passkey_marks(SUB, "code", t).await.unwrap();
    assert_eq!(marks, ("OTP", None), "no stake, nothing to lose");

    f.repository.stake = vec![authentication_core::step_up::StakeProbe {
        table: "Register".into(),
        partition_key: "pk".into(),
        sort_key: "sk".into(),
        sort_value: "TOTAL".into(),
    }];
    f.repository
        .store
        .insert(json!({"pk":SUB,"sk":"TOTAL","units":5}));
    let marks = f.new_passkey_marks(SUB, "code", t).await.unwrap();
    assert_eq!(marks, ("OTP", Some(t + 72 * 3600)));
    let probe = f
        .repository
        .store
        .requests
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|(_, input)| input["TableName"] == "Register")
        .cloned()
        .unwrap();
    assert_eq!(
        probe.1["ProjectionExpression"], "#p",
        "a probe reads only the key"
    );

    f.repository.store.insert(fixture("passkey-register"));
    f.note_passkey_session(SUB, "strong", "Y3JlZGVudGlhbA", &now())
        .await;
    let marks = f.new_passkey_marks(SUB, "strong", t).await.unwrap();
    assert_eq!(marks, ("PASSKEY", None));

    f.hold_for_removal(SUB, "strong", t).await.unwrap();
    assert_eq!(f.proved(SUB, "strong").await.unwrap().hold_until, 0);
    f.hold_for_removal(SUB, "code", t).await.unwrap();
    assert_eq!(
        f.proved(SUB, "code").await.unwrap().hold_until,
        t + 72 * 3600
    );
    let update = f
        .repository
        .store
        .requests
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|(_, input)| input["UpdateExpression"] == "SET #a = :u")
        .cloned()
        .unwrap();
    assert_eq!(
        update.1["ConditionExpression"], "attribute_not_exists(#a) OR #a < :u",
        "a hold never shortens one already running"
    );
}

/// Ours (crate::signup): a code to any address, no row naming it until the code is right, then the account and a
/// ticket that signs the person in once.
#[tokio::test]
async fn self_sign_up_creates_the_account_on_the_right_code_and_signs_in_by_ticket() {
    use authentication_core::signup::SelfSignup;
    let f = flows();
    let mut a = app();
    a.client_roles = vec!["Admin".into(), "Basic".into()];
    let signup = SelfSignup {
        client_id: "SourceRockEp".into(),
        roles: vec!["Basic".into()],
    };
    assert!(
        !SelfSignup {
            roles: vec!["Admin".into()],
            ..signup.clone()
        }
        .valid(&a),
        "never staff"
    );
    assert!(
        f.signup_start(&a, &signup, "x@example.test", false, &now())
            .await
            .is_err(),
        "the terms first"
    );
    let started = f
        .signup_start(&a, &signup, "New@Example.test", true, &now())
        .await
        .unwrap();
    assert_eq!(started["expiresIn"], 300);
    let id = started["signupId"].as_str().unwrap().to_owned();
    let (to, code) = f.providers.sent.lock().unwrap()[0].clone();
    assert_eq!(to, "new@example.test");
    assert!(
        !f.repository
            .store
            .rows
            .lock()
            .unwrap()
            .values()
            .any(|r| r.to_string().contains("new@example.test")),
        "no row names the address before the code is right"
    );

    let wrong = if code == "123456" { "654321" } else { "123456" };
    let refused = f
        .signup_verify(
            &a,
            &signup,
            &id,
            "new@example.test",
            wrong,
            "Ann",
            "Lee",
            &now(),
        )
        .await;
    assert_eq!(refused.unwrap_err(), Error::Reply(400, "Invalid code"));
    let try_write = f
        .repository
        .store
        .requests
        .lock()
        .unwrap()
        .iter()
        .find(|(_, i)| i["UpdateExpression"] == "SET #t = #t + :one, #nb = :nb")
        .cloned()
        .unwrap();
    assert_eq!(
        try_write.1["ConditionExpression"],
        "attribute_exists(pk) AND #t < :max AND #nb <= :now AND #exp > :now"
    );

    let (username, ticket) = f
        .signup_verify(
            &a,
            &signup,
            &id,
            " NEW@example.test ",
            &code,
            " Ann ",
            "Lee",
            &now(),
        )
        .await
        .unwrap();
    assert_eq!(username, "00000000-0000-4000-8000-000000000008");
    let sub = "00000000-0000-4000-8000-000000000007";
    assert_eq!(
        f.repository.store.item(Key::user(sub, "PROFILE"))["firstName"],
        "Ann"
    );
    assert_eq!(
        f.repository
            .store
            .item(Key::user(sub, "CLIENT#SourceRockEp"))["roles"],
        json!(["Basic"])
    );
    f.repository
        .store
        .item(Key::user(sub, "APP#customer-portal"));
    assert!(
        f.providers
            .audits
            .lock()
            .unwrap()
            .iter()
            .any(|r| r["action"] == "auth.signup")
    );
    // A code works once: the right answer took the attempt off, under a condition that it was there.
    assert!(
        !f.repository
            .store
            .rows
            .lock()
            .unwrap()
            .contains_key(&format!("SIGNUP#{id}|ATTEMPT"))
    );
    let consume = f
        .repository
        .store
        .requests
        .lock()
        .unwrap()
        .iter()
        .find(|(op, i)| {
            *op == authentication_core::workspace_store::Operation::Delete
                && i["Key"]["pk"] == format!("SIGNUP#{id}")
        })
        .cloned()
        .unwrap();
    assert_eq!(consume.1["ConditionExpression"], "attribute_exists(pk)");
    // The memory store doesn't evaluate conditions (its header), so the try's `attribute_exists(pk)` failing on the
    // missing attempt is given as the Conflict DynamoDB returns.
    *f.repository.store.failure.lock().unwrap() =
        Some(authentication_core::workspace_store::StoreError::Conflict);
    assert_eq!(
        f.signup_verify(
            &a,
            &signup,
            &id,
            "new@example.test",
            &code,
            "Ann",
            "Lee",
            &now()
        )
        .await
        .unwrap_err(),
        Error::Reply(400, "Invalid code"),
        "a code works once"
    );

    // The trigger: a TICKET challenge while the ticket waits; the right ticket passes and is taken off.
    let create = || {
        event(
            "CreateAuthChallenge_Authentication",
            json!({"userAttributes":{"sub":sub},"session":[]}),
        )
    };
    let challenge = f.trigger(&a, create(), &now()).await.unwrap();
    assert_eq!(challenge["response"]["challengeMetadata"], "TICKET");
    assert_eq!(
        challenge["response"]["privateChallengeParameters"],
        json!({"answerType":"TICKET"})
    );
    let verify = event(
        "VerifyAuthChallengeResponse_Authentication",
        json!({"userAttributes":{"sub":sub},"privateChallengeParameters":{"answerType":"TICKET"},"challengeAnswer":ticket}),
    );
    let verified = f.trigger(&a, verify, &now()).await.unwrap();
    assert_eq!(verified["response"]["answerCorrect"], true);
    let next = f.trigger(&a, create(), &now()).await.unwrap();
    assert_ne!(next["response"]["challengeMetadata"], "TICKET", "once");

    let define = |result: bool| {
        event(
            "DefineAuthChallenge_Authentication",
            json!({"userAttributes":{"sub":sub},"session":[{"challengeName":"CUSTOM_CHALLENGE","challengeResult":result,"challengeMetadata":"TICKET"}]}),
        )
    };
    let passed = f.trigger(&a, define(true), &now()).await.unwrap();
    assert_eq!(passed["response"]["issueTokens"], true);
    let failed = f.trigger(&a, define(false), &now()).await.unwrap();
    assert_eq!(failed["response"]["failAuthentication"], true);
}

/// Ours (crate::signup): an address that has an account gets the same answer and a code that signs it in; nothing new
/// is created.
#[tokio::test]
async fn sign_up_with_a_known_address_signs_in_and_creates_nothing() {
    use authentication_core::signup::SelfSignup;
    let f = flows();
    let mut a = app();
    a.client_roles = vec!["Basic".into()];
    let signup = SelfSignup {
        client_id: "SourceRockEp".into(),
        roles: vec!["Basic".into()],
    };
    let started = f
        .signup_start(&a, &signup, "jane@example.test", true, &now())
        .await
        .unwrap();
    let mut keys = started.as_object().unwrap().keys().collect::<Vec<_>>();
    keys.sort();
    assert_eq!(
        keys,
        ["expiresIn", "signupId"],
        "the same answer as for a new address"
    );
    let id = started["signupId"].as_str().unwrap().to_owned();
    let code = f.providers.sent.lock().unwrap()[0].1.clone();
    let before = f.repository.store.rows.lock().unwrap().len();
    let (username, _) = f
        .signup_verify(
            &a,
            &signup,
            &id,
            "jane@example.test",
            &code,
            "Jane",
            "Doe",
            &now(),
        )
        .await
        .unwrap();
    assert_eq!(username, "00000000-0000-4000-8000-000000000002");
    // The attempt went, the ticket came: the same count, and no CLIENT#SourceRockEp row.
    assert_eq!(f.repository.store.rows.lock().unwrap().len(), before);
    assert!(
        !f.repository
            .store
            .rows
            .lock()
            .unwrap()
            .contains_key(&format!("USER#{SUB}|CLIENT#SourceRockEp"))
    );
}

/// Ours (crate::recovery): the completion moves the address everywhere, clears the passkeys, holds, and leaves the
/// caller's own action in the same transaction.
#[tokio::test]
async fn a_recovery_moves_the_address_clears_passkeys_and_holds() {
    let f = flows();
    f.repository.store.insert(fixture("passkey-register"));
    let audit =
        json!({"Put":{"TableName":"Audit-Log","Item":{"pk":"AUDIT#r","sk":"auth.recovered"}}});
    let out = f
        .recover_account(SUB, " New@Example.test ", true, vec![audit], &now())
        .await
        .unwrap();
    let t = now().epoch_seconds;
    assert_eq!(out.old_email, "jane@example.test");
    assert_eq!(out.new_email, "new@example.test");
    assert_eq!(out.passkeys_removed, 1);
    assert_eq!(
        (out.hold_until, out.signing_suspended_until),
        (t + 7 * 86400, t + 72 * 3600)
    );
    assert!(out.signed_out);
    assert_eq!(
        f.repository.store.item(Key::user(SUB, "PROFILE"))["email"],
        "new@example.test"
    );
    {
        // Scoped, so the guard ends before the next await.
        let rows = f.repository.store.rows.lock().unwrap();
        assert!(
            !rows
                .keys()
                .any(|k| k.starts_with(&format!("USER#{SUB}|PASSKEY#")))
        );
        assert!(
            rows.iter()
                .filter(|(k, _)| k.starts_with(&format!("USER#{SUB}|CLIENT#")))
                .all(|(_, r)| r["email"] == "new@example.test")
        );
        assert!(rows.contains_key("AUDIT#r|auth.recovered"));
    }
    assert_eq!(
        f.providers.email_changes.lock().unwrap().as_slice(),
        ["new@example.test"]
    );

    // The address already there, or one someone else has, is refused before anything changes.
    assert_eq!(
        f.recover_account(SUB, "new@example.test", false, vec![], &now())
            .await
            .unwrap_err(),
        Error::Invalid
    );
    assert_eq!(
        f.recover_account(SUB, "jane@example.test", false, vec![], &now())
            .await
            .unwrap_err(),
        Error::Conflict
    );
}
