//! Each case guards the actual public protocol, token, or current-identity boundary.
use async_trait::async_trait;
use authentication_core::{flows::Flows, oauth::*, workspace_store::*};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Mutex, atomic::Ordering},
};
#[path = "support/oauth_fixture.rs"]
mod f;

#[test]
fn authorization_requires_s256_registered_redirect_resource_and_scopes() {
    let c = f::config();
    validate_config(&c).unwrap();
    let request = f::request();
    assert_eq!(
        validate_authorization(&c, &request).unwrap().2,
        vec!["auxilar.prepare-review", "auxilar.read"]
    );
    assert!(pkce_matches(f::VERIFIER, f::CHALLENGE));
    assert!(!pkce_matches(&"z".repeat(43), f::CHALLENGE));
    for (key, value) in [
        ("response_type", "token"),
        ("code_challenge_method", "plain"),
        ("redirect_uri", "http://attacker.example/callback"),
        ("redirect_uri", "http://127.0.0.1:52233/foreign"),
        ("redirect_uri", "http://127.0.0.1:52233/callback#fragment"),
        ("resource", "https://foreign.example/mcp"),
        ("scope", "auxilar.read auxilar.read"),
        ("scope", "ManageAccounting"),
        ("state", ""),
    ] {
        let mut r = serde_json::to_value(&request).unwrap();
        r[key] = value.into();
        let r = serde_json::from_value(r).unwrap();
        assert!(validate_authorization(&c, &r).is_err(), "{key}={value}");
    }
    let mut exact = c.clone();
    exact.clients[0].allow_loopback_ports = false;
    assert!(validate_authorization(&exact, &request).is_err());
    let mut bad = c;
    bad.resources[0].scopes.push(OAuthScope {
        value: "offline_access".into(),
        description: "Not a resource scope".into(),
    });
    assert!(validate_config(&bad).is_err());
}
#[test]
fn mcp_access_token_verifies_own_rsa_issuer_audience_purpose_and_bounds() {
    let p = f::Provider::default();
    let signer = f::Signing::new(p.enabled.clone());
    let c = f::config();
    let verify = TokenVerifier::new(c.clone(), &signer.jwks()).unwrap();
    let now = authentication_core::flows::instant().epoch_seconds;
    let claims = f::access(now);
    assert!(
        verify
            .verify(&signer.jwt(&claims), &c.resources[0].id, now)
            .is_ok()
    );
    for (field, value) in [
        ("iss", json!("https://cognito-idp.example/native")),
        ("aud", json!("native-browser-client")),
        ("token_use", json!("access")),
        ("application_id", json!("foreign")),
        ("business_id", json!("")),
        ("sub", json!("")),
        ("connection_id", json!("")),
        ("scope", json!("ManageAccounting")),
        ("exp", json!(now - 1)),
        ("exp", json!(now + 301)),
        ("iat", json!(now + 10)),
        ("grant_revision", json!(0)),
    ] {
        let mut v = serde_json::to_value(&claims).unwrap();
        v[field] = value;
        let token = signer.raw(
            &v,
            json!({"alg":"RS256","typ":"at+jwt","kid":"synthetic-oauth"}),
        );
        assert!(
            verify.verify(&token, &c.resources[0].id, now).is_err(),
            "{field}"
        );
    }
    let unknown = f::Signing::new(p.enabled.clone());
    assert!(
        verify
            .verify(&unknown.jwt(&claims), &c.resources[0].id, now)
            .is_err()
    );
    let bad = signer.raw(
        &serde_json::to_value(&claims).unwrap(),
        json!({"alg":"RS256","typ":"JWT","kid":"synthetic-oauth"}),
    );
    assert!(verify.verify(&bad, &c.resources[0].id, now).is_err());
    let mut invented = serde_json::to_value(&claims).unwrap();
    invented["actor"] = json!({"kind":"human"});
    assert!(
        verify
            .verify(
                &signer.raw(
                    &invented,
                    json!({"alg":"RS256","typ":"at+jwt","kid":"synthetic-oauth"})
                ),
                &c.resources[0].id,
                now
            )
            .is_err()
    );
}
struct Reads {
    rows: Mutex<BTreeMap<String, Value>>,
    requests: Mutex<Vec<Value>>,
}
fn key(v: &Value) -> String {
    format!(
        "{}|{}",
        v["pk"].as_str().unwrap(),
        v["sk"].as_str().unwrap()
    )
}
#[async_trait]
impl DocumentStore for Reads {
    async fn execute(&self, op: Operation, input: Value) -> Result<Value, StoreError> {
        assert_eq!(op, Operation::Get);
        assert_eq!(input["ConsistentRead"], true);
        self.requests.lock().unwrap().push(input.clone());
        Ok(match self.rows.lock().unwrap().get(&key(&input["Key"])) {
            Some(row) => json!({"Item":row}),
            None => json!({}),
        })
    }
}
#[tokio::test]
async fn signed_token_cannot_cache_profile_membership_delegation_or_native_liveness() {
    let now = authentication_core::flows::instant().epoch_seconds;
    let mut rows = f::rows(now);
    rows.push(serde_json::to_value(f::delegation(now)).unwrap());
    let store = Reads {
        rows: Mutex::new(rows.into_iter().map(|r| (key(&r), r)).collect()),
        requests: Mutex::new(Vec::new()),
    };
    let flows = Flows {
        repository: Repository {
            store,
            users: "synthetic-users".into(),
            exchanges: "synthetic-exchanges".into(),
            audit: "synthetic-audit".into(),
            stake: vec![],
        },
        providers: f::Provider::default(),
        settings: authentication_core::settings::Settings::ruled(),
    };
    let c = f::config();
    let app = f::app();
    let signer = f::Signing::new(flows.providers.enabled.clone());
    let verifier = TokenVerifier::new(c.clone(), &signer.jwks()).unwrap();
    let token = verifier
        .verify(&signer.jwt(&f::access(now)), &c.resources[0].id, now)
        .unwrap();
    let grant = flows
        .validate_mcp_delegation(&c, &app, &token, now)
        .await
        .unwrap();
    assert_eq!(grant.roles, vec!["Basic"]);
    assert_eq!(flows.repository.store.requests.lock().unwrap().len(), 4);
    flows.providers.enabled.store(false, Ordering::SeqCst);
    assert!(
        flows
            .validate_mcp_delegation(&c, &app, &token, now)
            .await
            .is_err()
    );
    flows.providers.enabled.store(true, Ordering::SeqCst);
    flows.providers.permitted.store(false, Ordering::SeqCst);
    assert!(
        flows
            .validate_mcp_delegation(&c, &app, &token, now)
            .await
            .is_err()
    );
    flows.providers.permitted.store(true, Ordering::SeqCst);
    for suffix in [
        "PROFILE".to_owned(),
        "APP#accounting".into(),
        format!("CLIENT#{}", f::BUSINESS),
        format!("OAUTH_DELEGATION#{}", f::CONN),
    ] {
        let k = format!("USER#{}|{suffix}", f::SUB);
        let row = flows
            .repository
            .store
            .rows
            .lock()
            .unwrap()
            .remove(&k)
            .unwrap();
        assert!(
            flows
                .validate_mcp_delegation(&c, &app, &token, now)
                .await
                .is_err(),
            "missing {suffix}"
        );
        flows.repository.store.rows.lock().unwrap().insert(k, row);
    }
    let k = format!("USER#{}|OAUTH_DELEGATION#{}", f::SUB, f::CONN);
    flows
        .repository
        .store
        .rows
        .lock()
        .unwrap()
        .get_mut(&k)
        .unwrap()["active"] = false.into();
    assert!(
        flows
            .validate_mcp_delegation(&c, &app, &token, now)
            .await
            .is_err()
    );
}

#[test]
fn restricted_clients_validate_company_lists_and_only_narrow_requested_scopes() {
    let mut config = f::config();
    let mut request = f::request();
    let reads = ["auxilar.read-rules", "auxilar.read-work"];
    config.resources[0]
        .scopes
        .extend(reads.map(|value| OAuthScope {
            value: value.into(),
            description: value.into(),
        }));
    let client = &mut config.clients[0];
    client.scopes = reads.map(String::from).to_vec();
    client.refresh_tokens = false;
    request.scope =
        "auxilar.read auxilar.prepare-review auxilar.read-rules auxilar.read-work offline_access"
            .into();
    assert!(matches!(
        validate_authorization(&config, &request),
        Err(OAuthError::InvalidScope)
    ));
    config.clients[0].narrow_requested_scopes = true;
    config.clients[0].allowed_business_ids = Some(vec![f::BUSINESS.into()]);
    validate_config(&config).unwrap();
    assert_eq!(validate_authorization(&config, &request).unwrap().2, reads);
    for bad in [
        "offline_access",
        "auxilar.read",
        "auxilar.read-rules auxilar.read-rules",
        "auxilar.read-work  offline_access",
    ] {
        request.scope = bad.into();
        assert!(matches!(
            validate_authorization(&config, &request),
            Err(OAuthError::InvalidScope)
        ));
    }
    request.scope = "auxilar.read-work".into();
    assert_eq!(
        validate_authorization(&config, &request).unwrap().2,
        ["auxilar.read-work"]
    );
    for ids in [
        vec![],
        vec!["a".into(), "a".into()],
        vec!["bad id".into()],
        (0..21).map(|n| n.to_string()).collect(),
    ] {
        config.clients[0].allowed_business_ids = Some(ids);
        assert!(validate_config(&config).is_err());
    }
    let mut wire = serde_json::to_value(&config.clients[0]).unwrap();
    wire["allowedBusinessIds"] = Value::Null;
    assert!(serde_json::from_value::<OAuthClient>(wire).is_err());
}
