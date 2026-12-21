#![cfg(feature = "aws")]
//! Real conditional storage proves one-use credentials and refresh replay handling.
use authentication_core::{
    dynamodb::DynamoDb,
    flows::Flows,
    oauth::*,
    workspace_store::{DocumentStore, Operation, Repository},
};
use aws_sdk_dynamodb::{
    Client,
    config::{BehaviorVersion, Credentials, Region},
    types::{AttributeDefinition, BillingMode, KeySchemaElement, KeyType, ScalarAttributeType},
};
use serde_json::json;
use std::sync::{Arc, atomic::Ordering};
#[path = "support/oauth_fixture.rs"]
mod f;

struct Harness {
    flows: Arc<Flows<DynamoDb, f::Provider>>,
    config: Arc<OAuthConfig>,
    apps: Arc<Vec<authentication_core::flows::Application>>,
    signer: Arc<f::Signing>,
    client: Client,
    tables: [String; 3],
}

struct PausedRead {
    inner: DynamoDb,
    pause: std::sync::atomic::AtomicBool,
    seen: Arc<tokio::sync::Notify>,
    resume: Arc<tokio::sync::Notify>,
}
#[async_trait::async_trait]
impl DocumentStore for PausedRead {
    async fn execute(
        &self,
        op: Operation,
        input: serde_json::Value,
    ) -> Result<serde_json::Value, authentication_core::workspace_store::StoreError> {
        let result = self.inner.execute(op, input).await?;
        if op == Operation::Get
            && result
                .pointer("/Item/recordKind")
                .and_then(serde_json::Value::as_str)
                == Some("oauthRefreshV1")
            && self.pause.swap(false, Ordering::SeqCst)
        {
            self.seen.notify_one();
            self.resume.notified().await;
        }
        Ok(result)
    }
}
impl Harness {
    async fn new() -> Self {
        let endpoint = std::env::var("AUTH_OAUTH_DYNAMODB_ENDPOINT")
            .expect("explicit loopback fixture endpoint required");
        assert!(
            endpoint
                .strip_prefix("http://127.0.0.1:")
                .and_then(|s| s.parse::<u16>().ok())
                .is_some_and(|p| p > 0)
        );
        let client = Client::from_conf(
            aws_sdk_dynamodb::config::Builder::new()
                .behavior_version(BehaviorVersion::latest())
                .region(Region::new("us-east-2"))
                .credentials_provider(Credentials::new(
                    "dummy",
                    "dummy",
                    None,
                    None,
                    "synthetic-oauth-local",
                ))
                .endpoint_url(endpoint)
                .build(),
        );
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tables = [
            format!("OAuthLocalUsers_{suffix}"),
            format!("OAuthLocalExchange_{suffix}"),
            format!("OAuthLocalAudit_{suffix}"),
        ];
        for (i, table) in tables.iter().enumerate() {
            let mut create = client
                .create_table()
                .table_name(table)
                .billing_mode(BillingMode::PayPerRequest);
            for k in if i == 1 {
                vec!["code"]
            } else {
                vec!["pk", "sk"]
            } {
                create = create
                    .attribute_definitions(
                        AttributeDefinition::builder()
                            .attribute_name(k)
                            .attribute_type(ScalarAttributeType::S)
                            .build()
                            .unwrap(),
                    )
                    .key_schema(
                        KeySchemaElement::builder()
                            .attribute_name(k)
                            .key_type(if k == "sk" {
                                KeyType::Range
                            } else {
                                KeyType::Hash
                            })
                            .build()
                            .unwrap(),
                    );
            }
            create.send().await.unwrap();
        }
        let now = authentication_core::flows::instant().epoch_seconds;
        for row in f::rows(now) {
            client
                .put_item()
                .table_name(&tables[0])
                .set_item(Some(serde_dynamo::to_item(row).unwrap()))
                .send()
                .await
                .unwrap();
        }
        let providers = f::Provider::default();
        let signer = Arc::new(f::Signing::new(providers.enabled.clone()));
        let flows = Arc::new(Flows {
            repository: Repository {
                store: DynamoDb(client.clone()),
                users: tables[0].clone(),
                exchanges: tables[1].clone(),
                audit: tables[2].clone(),
                stake: vec![],
            },
            providers,
            settings: authentication_core::settings::Settings::ruled(),
        });
        Self {
            flows,
            config: Arc::new(f::config()),
            apps: Arc::new(vec![f::app()]),
            signer,
            client,
            tables,
        }
    }
    fn service(&self) -> OAuthService<'_, DynamoDb, f::Provider, f::Signing> {
        OAuthService {
            flows: &self.flows,
            config: &self.config,
            applications: &self.apps,
            signer: &self.signer,
        }
    }
    async fn code(&self) -> (String, String) {
        let now = authentication_core::flows::instant().epoch_seconds;
        let service = self.service();
        let started = service
            .begin_authorization(f::request(), "127.0.0.1", now)
            .await
            .unwrap();
        let view = service
            .consent_view(&self.apps[0], &f::claims(), &started.request_id, now)
            .await
            .unwrap();
        assert_eq!(view.business_id, f::BUSINESS);
        assert_eq!(view.client_name, "Synthetic MCP client");
        assert!(
            service
                .decide_consent(
                    &self.apps[0],
                    &f::claims(),
                    ConsentDecision {
                        request_id: started.request_id.clone(),
                        context_digest: "0".repeat(64),
                        business_id: f::BUSINESS.into(),
                        approve: true
                    },
                    now
                )
                .await
                .is_err()
        );
        let outcome = service
            .decide_consent(
                &self.apps[0],
                &f::claims(),
                ConsentDecision {
                    request_id: started.request_id.clone(),
                    context_digest: view.context_digest,
                    business_id: f::BUSINESS.into(),
                    approve: true,
                },
                now,
            )
            .await
            .unwrap();
        let redirect = url::Url::parse(&outcome.redirect_uri).unwrap();
        assert_eq!(redirect.port(), Some(52233));
        assert_eq!(
            redirect
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1,
            f::request().state
        );
        let code = redirect
            .query_pairs()
            .find(|(k, _)| k == "code")
            .unwrap()
            .1
            .into_owned();
        (code, outcome.connection_id.unwrap())
    }
    async fn grant(&self, code: &str, verifier: &str) -> Result<TokenResponse, OAuthError> {
        self.service()
            .token(
                TokenRequest::AuthorizationCode {
                    client_id: "synthetic-client".into(),
                    code: code.into(),
                    code_verifier: verifier.into(),
                    redirect_uri: f::request().redirect_uri,
                    resource: self.config.resources[0].id.clone(),
                },
                authentication_core::flows::instant().epoch_seconds,
            )
            .await
    }
    async fn refresh(&self, token: &str) -> Result<TokenResponse, OAuthError> {
        self.service()
            .token(
                TokenRequest::RefreshToken {
                    client_id: "synthetic-client".into(),
                    refresh_token: token.into(),
                    resource: self.config.resources[0].id.clone(),
                    scope: None,
                },
                authentication_core::flows::instant().epoch_seconds,
            )
            .await
    }
    async fn permits(&self, token: &str) -> bool {
        let now = authentication_core::flows::instant().epoch_seconds;
        let token = TokenVerifier::new((*self.config).clone(), &self.signer.jwks())
            .unwrap()
            .verify(token, &self.config.resources[0].id, now)
            .unwrap();
        self.flows
            .validate_mcp_delegation(&self.config, &self.apps[0], &token, now)
            .await
            .is_ok()
    }
    async fn cleanup(self) {
        for table in self.tables {
            self.client
                .delete_table()
                .table_name(table)
                .send()
                .await
                .unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires explicitly supplied loopback DynamoDB Local, never an AWS table"]
async fn oauth_code_refresh_revocation_and_concurrent_replay_cross_real_conditional_storage() {
    let h = Harness::new().await;
    let (code, _) = h.code().await;
    assert!(
        h.grant(&code, &"z".repeat(43)).await.is_err(),
        "wrong PKCE cannot spend a code"
    );
    let first = h.grant(&code, f::VERIFIER).await.unwrap();
    assert!(h.permits(&first.access_token).await);
    assert!(
        h.grant(&code, f::VERIFIER).await.is_err(),
        "authorization code is single use"
    );
    assert!(
        !h.permits(&first.access_token).await,
        "verified code replay revokes issued connection"
    );
    let (code, _) = h.code().await;
    h.signer.disable_after_sign.store(true, Ordering::SeqCst);
    assert!(
        h.grant(&code, f::VERIFIER).await.is_err(),
        "native disable during signing must prevent token commit"
    );
    h.signer.disable_after_sign.store(false, Ordering::SeqCst);
    h.signer.enabled.store(true, Ordering::SeqCst);
    let first = h.grant(&code, f::VERIFIER).await.unwrap();
    let original = first.refresh_token.unwrap();
    let rotated = h.refresh(&original).await.unwrap();
    assert!(h.permits(&rotated.access_token).await);
    assert!(h.refresh(&original).await.is_err());
    assert!(
        !h.permits(&rotated.access_token).await,
        "refresh reuse revokes descendants immediately"
    );
    let (code, _) = h.code().await;
    let first = h.grant(&code, f::VERIFIER).await.unwrap();
    let refresh = first.refresh_token.unwrap();
    *h.signer.barrier.lock().unwrap() = Some(Arc::new(tokio::sync::Barrier::new(2)));
    let mut tasks = Vec::new();
    for _ in 0..2 {
        let (flows, config, apps, signer, refresh) = (
            h.flows.clone(),
            h.config.clone(),
            h.apps.clone(),
            h.signer.clone(),
            refresh.clone(),
        );
        tasks.push(tokio::spawn(async move {
            let service = OAuthService {
                flows: &*flows,
                config: &config,
                applications: &apps,
                signer: &*signer,
            };
            service
                .token(
                    TokenRequest::RefreshToken {
                        client_id: "synthetic-client".into(),
                        refresh_token: refresh,
                        resource: config.resources[0].id.clone(),
                        scope: None,
                    },
                    authentication_core::flows::instant().epoch_seconds,
                )
                .await
        }));
    }
    let mut results = Vec::new();
    for task in tasks {
        results.push(task.await.unwrap());
    }
    *h.signer.barrier.lock().unwrap() = None;
    assert!(results.iter().filter(|v| v.is_ok()).count() <= 1);
    for v in results.into_iter().flatten() {
        assert!(
            !h.permits(&v.access_token).await,
            "a concurrent reuse attempt must revoke the winning descendant too"
        );
    }
    let (code, conn) = h.code().await;
    let current = h.grant(&code, f::VERIFIER).await.unwrap();
    h.service()
        .revoke_native(
            &h.apps[0],
            &f::claims(),
            &conn,
            authentication_core::flows::instant().epoch_seconds,
        )
        .await
        .unwrap();
    assert!(!h.permits(&current.access_token).await);
    h.flows.providers.enabled.store(false, Ordering::SeqCst);
    h.service()
        .revoke_refresh(
            "synthetic-client",
            current.refresh_token.as_ref().unwrap(),
            authentication_core::flows::instant().epoch_seconds,
        )
        .await
        .unwrap();
    // Neither raw PKCE verifier nor bearer credentials enter any persisted row.
    let mut stored = String::new();
    for table in &h.tables {
        let rows = h
            .flows
            .repository
            .store
            .execute(Operation::Scan, json!({"TableName":table}))
            .await
            .unwrap();
        stored.push_str(&rows.to_string());
    }
    assert!(!stored.contains(f::VERIFIER));
    assert!(!stored.contains(&current.access_token));
    assert!(!stored.contains(current.refresh_token.as_ref().unwrap()));
    h.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires explicitly supplied loopback DynamoDB Local, never an AWS table"]
async fn stale_unused_refresh_snapshot_revokes_a_winner_that_commits_before_grant_read() {
    let h = Harness::new().await;
    let (code, _) = h.code().await;
    let first = h.grant(&code, f::VERIFIER).await.unwrap();
    let refresh = first.refresh_token.unwrap();
    let seen = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    let flows = Flows {
        repository: Repository {
            store: PausedRead {
                inner: DynamoDb(h.client.clone()),
                pause: std::sync::atomic::AtomicBool::new(true),
                seen: seen.clone(),
                resume: resume.clone(),
            },
            users: h.tables[0].clone(),
            exchanges: h.tables[1].clone(),
            audit: h.tables[2].clone(),
            stake: vec![],
        },
        providers: f::Provider {
            enabled: h.flows.providers.enabled.clone(),
            permitted: std::sync::atomic::AtomicBool::new(true),
        },
        settings: authentication_core::settings::Settings::ruled(),
    };
    let (config, apps, signer) = (h.config.clone(), h.apps.clone(), h.signer.clone());
    let old = refresh.clone();
    let losing = tokio::spawn(async move {
        let service = OAuthService {
            flows: &flows,
            config: &config,
            applications: &apps,
            signer: &*signer,
        };
        service
            .token(
                TokenRequest::RefreshToken {
                    client_id: "synthetic-client".into(),
                    refresh_token: old,
                    resource: config.resources[0].id.clone(),
                    scope: None,
                },
                authentication_core::flows::instant().epoch_seconds,
            )
            .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(10), seen.notified())
        .await
        .unwrap();
    let winner = h.refresh(&refresh).await.unwrap();
    assert!(h.permits(&winner.access_token).await);
    resume.notify_one();
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(10), losing)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    assert!(
        !h.permits(&winner.access_token).await,
        "early generation mismatch must revoke the already committed descendant"
    );
    h.cleanup().await;
}

#[tokio::test]
#[ignore = "requires explicitly supplied loopback DynamoDB Local"]
async fn restricted_client_refuses_other_company_without_a_grant_and_stops_after_removal() {
    let mut h = Harness::new().await;
    let now = authentication_core::flows::instant().epoch_seconds;
    let second = "00000000-0000-4000-8000-000000000099";
    let session = "00000000-0000-4000-8000-000000000098";
    let mut other = f::claims();
    other.selected_client = Some(second.into());
    other.auth_session_id = Some(session.into());
    for row in f::rows(now).into_iter().filter(|row| {
        row["sk"].as_str().unwrap().starts_with("CLIENT#")
            || row["sk"].as_str().unwrap().starts_with("SELECTION#")
    }) {
        let text = row
            .to_string()
            .replace(f::BUSINESS, second)
            .replace(f::SESSION, session);
        let item: serde_json::Value = serde_json::from_str(&text).unwrap();
        h.client
            .put_item()
            .table_name(&h.tables[0])
            .set_item(Some(serde_dynamo::to_item(item).unwrap()))
            .send()
            .await
            .unwrap();
    }
    let reads = vec![
        "auxilar.read-rules".to_owned(),
        "auxilar.read-work".to_owned(),
    ];
    let cfg = Arc::make_mut(&mut h.config);
    cfg.resources[0]
        .scopes
        .extend(reads.iter().map(|s| OAuthScope {
            value: s.clone(),
            description: s.clone(),
        }));
    cfg.clients[0].scopes = reads.clone();
    cfg.clients[0].refresh_tokens = false;
    cfg.clients[0].narrow_requested_scopes = true;
    cfg.clients[0].allowed_business_ids = Some(vec![f::BUSINESS.into()]);
    let service = h.service();
    let mut req = f::request();
    req.scope =
        "auxilar.read auxilar.prepare-review auxilar.read-rules auxilar.read-work offline_access"
            .into();
    let start = service
        .begin_authorization(req.clone(), "127.0.0.1", now)
        .await
        .unwrap();
    let refused = service
        .consent_view(&h.apps[0], &other, &start.request_id, now)
        .await
        .unwrap_err();
    let OAuthError::BusinessNotAllowed { redirect_uri } = refused else {
        panic!("Expected business refusal: {refused:?}")
    };
    let uri = url::Url::parse(&redirect_uri).unwrap();
    assert!(
        uri.query_pairs()
            .any(|(k, v)| k == "state" && v == req.state)
    );
    assert!(
        uri.query_pairs()
            .any(|(k, v)| k == "error" && v == "access_denied")
    );
    assert!(!uri.query_pairs().any(|(k, _)| k == "code"));
    let start = service
        .begin_authorization(req.clone(), "127.0.0.1", now)
        .await
        .unwrap();
    let allowed_view = service
        .consent_view(&h.apps[0], &f::claims(), &start.request_id, now)
        .await
        .unwrap();
    let switched_decision = ConsentDecision {
        request_id: start.request_id,
        context_digest: allowed_view.context_digest,
        business_id: f::BUSINESS.into(),
        approve: true,
    };
    assert!(matches!(
        service
            .decide_consent(&h.apps[0], &other, switched_decision, now)
            .await,
        Err(OAuthError::BusinessNotAllowed { .. })
    ));
    let count = h
        .client
        .scan()
        .table_name(&h.tables[0])
        .consistent_read(true)
        .filter_expression("begins_with(sk, :prefix)")
        .expression_attribute_values(
            ":prefix",
            aws_sdk_dynamodb::types::AttributeValue::S("OAUTH_DELEGATION#".into()),
        )
        .send()
        .await
        .unwrap()
        .count();
    assert_eq!(count, 0);
    let start = service
        .begin_authorization(req.clone(), "127.0.0.1", now)
        .await
        .unwrap();
    let selected = f::claims();
    let view = service
        .consent_view(&h.apps[0], &selected, &start.request_id, now)
        .await
        .unwrap();
    assert_eq!(
        view.scopes.iter().map(|s| &s.value).collect::<Vec<_>>(),
        reads.iter().collect::<Vec<_>>()
    );
    let decision = ConsentDecision {
        request_id: start.request_id,
        context_digest: view.context_digest,
        business_id: f::BUSINESS.into(),
        approve: true,
    };
    let outcome = service
        .decide_consent(&h.apps[0], &selected, decision, now)
        .await
        .unwrap();
    let redirect = url::Url::parse(&outcome.redirect_uri).unwrap();
    let code = redirect
        .query_pairs()
        .find(|(k, _)| k == "code")
        .unwrap()
        .1
        .into_owned();
    let issued = h.grant(&code, f::VERIFIER).await.unwrap();
    assert_eq!(issued.scope, reads.join(" "));
    assert!(issued.refresh_token.is_none());
    // Use the time after issuance so a clock tick during the exchange is valid.
    let now = authentication_core::flows::instant().epoch_seconds;
    let verified = TokenVerifier::new((*h.config).clone(), &h.signer.jwks())
        .unwrap()
        .verify(&issued.access_token, &req.resource, now)
        .unwrap();
    assert!(
        h.flows
            .validate_mcp_delegation(&h.config, &h.apps[0], &verified, now)
            .await
            .is_ok()
    );
    let audit = h
        .client
        .scan()
        .table_name(&h.tables[2])
        .consistent_read(true)
        .send()
        .await
        .unwrap();
    let events: Vec<serde_json::Value> = serde_dynamo::from_items(audit.items().to_vec()).unwrap();
    let image = |action: &str| &events.iter().find(|r| r["action"] == action).unwrap()["newImage"];
    assert_eq!(
        image("OAuthConsentRefused")["reason"],
        "business_not_allowed"
    );
    assert_eq!(
        image("OAuthConnectionApproved")["requestedScopes"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    assert_eq!(
        image("OAuthConnectionApproved")["grantedScopes"],
        json!(reads)
    );
    assert_eq!(
        image("OAuthConnectionApproved")["businessRestriction"],
        json!([f::BUSINESS])
    );
    assert_eq!(image("OAuthTokensIssued")["jti"], verified.claims().jti);
    Arc::make_mut(&mut h.config).clients[0].allowed_business_ids = Some(vec![second.into()]);
    assert!(matches!(
        h.flows
            .validate_mcp_delegation(&h.config, &h.apps[0], &verified, now)
            .await,
        Err(OAuthError::InvalidGrant)
    ));
    assert!(matches!(
        TokenVerifier::new((*h.config).clone(), &h.signer.jwks())
            .unwrap()
            .verify(&issued.access_token, &req.resource, now),
        Err(OAuthError::InvalidGrant)
    ));
    h.cleanup().await;
}
