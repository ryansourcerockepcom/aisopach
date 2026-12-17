use authentication_core::{workspace_records::*, workspace_store::*};
use serde_json::json;
#[path = "support/workspace_memory.rs"]
mod memory;
use memory::*;
#[tokio::test]
async fn actual_document_writes_match_all_email_transition_and_propagation_fixtures() {
    let r = repository();
    let clock = now();
    let start = pending("email-start");
    r.start_email(&start, &clock, "2026-10-27T11:59:00.000Z")
        .await
        .unwrap();
    r.store.assert_row("email-start");
    r.wrong_email_code(&start, clock.epoch_seconds)
        .await
        .unwrap();
    r.store.assert_row("email-wrong-current");
    r.verified_current_email(&start, "654321", clock.epoch_seconds)
        .await
        .unwrap();
    r.store.assert_row("email-verify-current");
    let next = pending("email-verify-current");
    r.resend_email(&next, "222222", clock.epoch_seconds)
        .await
        .unwrap();
    r.store.assert_row("email-resend-new");
    r.store.insert(fixture("email-start"));
    r.resend_email(&start, "654321", clock.epoch_seconds)
        .await
        .unwrap();
    r.store.assert_row("email-resend-current");
    r.store.insert(fixture("email-verify-current"));
    r.claim_new_email(&next, clock.epoch_seconds).await.unwrap();
    r.store.assert_row("email-claim-new");
    r.email_recovery_marker(&next, clock.epoch_seconds)
        .await
        .unwrap();
    r.store.assert_row("email-recovery-marker");
    r.store.insert(fixture("profile-update"));
    r.store.insert(fixture("client-membership"));
    r.finalize_email(SUB, &pending("email-recovery-marker"), &clock)
        .await
        .unwrap();
    r.store.assert_row("profile-email-finalize");
    r.store.assert_row("membership-email-propagate");
    assert!(
        !r.store
            .rows
            .lock()
            .unwrap()
            .contains_key(&id(&json!(start.key)))
    );
    // Source expressions are executable contracts interpreted by DynamoDB.
    let sources: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/workspace/sources.json")).unwrap();
    let source = sources["sources"]["email_verify"]["documentExpressions"]
        .as_array()
        .unwrap();
    for (op, input) in r.store.requests.lock().unwrap().iter() {
        if *op == Operation::Update && input["Key"]["sk"] == "PENDING_EMAIL_CHANGE" {
            if input["UpdateExpression"]
                .as_str()
                .unwrap()
                .contains("ResendCount")
                || input["UpdateExpression"]
                    .as_str()
                    .unwrap()
                    .contains("resendCount")
            {
                continue;
            }
            assert!(source.contains(&input["UpdateExpression"]));
            assert!(source.contains(&input["ConditionExpression"]));
        }
    }
}
#[tokio::test]
async fn credential_and_ceremony_writes_use_only_the_hashed_key_exception() {
    let r = repository();
    let c: Credential = serde_json::from_value(fixture("passkey-register")).unwrap();
    r.put_credential(&c).await.unwrap();
    r.store.assert_row("passkey-register");
    assert_eq!(
        r.credential(&c.material.credential_id).await.unwrap(),
        Some(c.clone())
    );
    r.record_use(SUB, &c.material.credential_id, 1, &now())
        .await
        .unwrap();
    r.store.assert_row("passkey-use");
    r.delete_credential(SUB, &c.material.credential_id)
        .await
        .unwrap();
    assert!(
        r.credential(&c.material.credential_id)
            .await
            .unwrap()
            .is_none()
    );
    for case in ["registration-challenge", "authentication-challenge"] {
        let c: Challenge = serde_json::from_value(fixture(case)).unwrap();
        r.put_challenge(&c).await.unwrap();
        r.store.assert_row(case);
        assert!(r.challenge(&c.challenge_id, c.ttl).await.unwrap().is_some());
        assert!(
            r.challenge(&c.challenge_id, c.ttl + 1)
                .await
                .unwrap()
                .is_none()
        );
        r.delete_challenge(&c.challenge_id).await.unwrap();
        assert!(r.challenge(&c.challenge_id, 0).await.unwrap().is_none());
    }
}
#[tokio::test]
async fn profile_grant_selection_rate_and_exchange_operations_keep_reference_records() {
    let r = repository();
    r.put_profile(&Profile::update(
        SUB,
        "JANE",
        "DE LA VEGA",
        "JANE@EXAMPLE.TEST",
        &now(),
    ))
    .await
    .unwrap();
    r.store.assert_row("profile-update");
    r.put_profile(&Profile::create(
        SUB,
        "Jane",
        "De la vega",
        "jane@example.test",
        "operator",
        &now(),
    ))
    .await
    .unwrap();
    r.store.assert_row("profile-create");
    r.put_app_grant(&AppGrant::new(SUB, "customer-portal", "operator", &now()))
        .await
        .unwrap();
    r.store.assert_row("application-grant");
    let member: ClientMembership = serde_json::from_value(fixture("client-membership")).unwrap();
    r.put_membership(&member).await.unwrap();
    r.store.assert_row("client-membership");
    r.put_selection(
        &Selection::client(
            SUB,
            "app-client",
            "login-a",
            "customer-portal",
            "client-a",
            &now(),
        ),
        now().epoch_seconds,
    )
    .await
    .unwrap();
    r.store.assert_row("selection-client");
    assert_eq!(
        r.resolve_attempt("Y3JlZGVudGlhbA", now().epoch_seconds)
            .await
            .unwrap(),
        1
    );
    r.store.assert_row("resolve-window-1");
    for count in 2..=6 {
        assert_eq!(
            r.resolve_attempt("Y3JlZGVudGlhbA", now().epoch_seconds + 1)
                .await
                .unwrap(),
            count
        );
    }
    r.store.assert_row("resolve-window-6");
    let exchange: ExchangeCode = serde_json::from_value(fixture("exchange-store-v2")).unwrap();
    r.store_exchange(&exchange).await.unwrap();
    r.store.assert_row("exchange-store-v2");
    let result = r
        .redeem_exchange(
            &exchange.code,
            &exchange.state,
            &exchange.verifier,
            &exchange.redirect_uri,
            &exchange.portal_origin,
            now().epoch_seconds,
        )
        .await
        .unwrap();
    assert!(result == exchange.tokens);
    assert!(!r.store.rows.lock().unwrap().contains_key(&exchange.code));
}
#[tokio::test]
async fn conditional_failures_and_missing_update_attributes_do_not_become_success() {
    let r = repository();
    *r.store.failure.lock().unwrap() = Some(StoreError::Conflict);
    assert_eq!(
        r.put_selection(
            &Selection::client(SUB, "app", "session", "customer-portal", "client", &now()),
            now().epoch_seconds
        )
        .await,
        Err(StoreError::Conflict)
    );
    *r.store.failure.lock().unwrap() = Some(StoreError::Unavailable);
    assert_eq!(
        r.resolve_attempt("id", now().epoch_seconds).await,
        Err(StoreError::Unavailable)
    );
    let e: ExchangeCode = serde_json::from_value(fixture("exchange-store-v2")).unwrap();
    r.store_exchange(&e).await.unwrap();
    assert!(
        r.redeem_exchange(
            &e.code,
            &e.state,
            &e.verifier,
            &e.redirect_uri,
            "https://foreign.test",
            now().epoch_seconds
        )
        .await
        .is_err()
    );
    assert!(r.store.rows.lock().unwrap().contains_key(&e.code));
    *r.store.failure.lock().unwrap() = Some(StoreError::Conflict);
    assert!(matches!(
        r.redeem_exchange(
            &e.code,
            &e.state,
            &e.verifier,
            &e.redirect_uri,
            &e.portal_origin,
            now().epoch_seconds
        )
        .await,
        Err(StoreError::NotFound)
    ));
    let unverified = pending("email-start");
    assert_eq!(
        r.finalize_email(SUB, &unverified, &now()).await,
        Err(StoreError::Invalid)
    );
}
