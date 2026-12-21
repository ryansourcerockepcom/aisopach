#![allow(dead_code)]
use async_trait::async_trait;
use authentication_core::{flows::*, oauth::*, workspace_records::*};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use openssl::{
    hash::MessageDigest,
    pkey::{PKey, Private},
    rsa::Rsa,
    sign::Signer,
};
use serde_json::{Value, json};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

pub const SUB: &str = "00000000-0000-4000-8000-000000000001";
pub const BUSINESS: &str = "00000000-0000-4000-8000-000000000002";
pub const CONN: &str = "00000000-0000-4000-8000-000000000003";
pub const SESSION: &str = "00000000-0000-4000-8000-000000000004";
pub const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
pub const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
pub fn config() -> OAuthConfig {
    OAuthConfig {
        format_version: 1,
        issuer: "https://auxilar.example/auth/oauth".into(),
        consent_uri: "https://auxilar.example/".into(),
        access_token_lifetime_seconds: 300,
        refresh_token_lifetime_seconds: 432000,
        clients: vec![OAuthClient {
            id: "synthetic-client".into(),
            display_name: "Synthetic MCP client".into(),
            redirect_uris: vec!["http://127.0.0.1:1234/callback".into()],
            allow_loopback_ports: true,
            resource_ids: vec!["https://auxilar.example/mcp".into()],
            scopes: vec!["auxilar.read".into(), "auxilar.prepare-review".into()],
            refresh_tokens: true,
            narrow_requested_scopes: false,
            allowed_business_ids: None,
        }],
        resources: vec![OAuthResource {
            id: "https://auxilar.example/mcp".into(),
            application_id: "accounting".into(),
            scopes: vec![
                OAuthScope {
                    value: "auxilar.read".into(),
                    description: "Read this company's permitted accounting information".into(),
                },
                OAuthScope {
                    value: "auxilar.prepare-review".into(),
                    description: "Prepare requests for human review".into(),
                },
            ],
        }],
    }
}
pub fn request() -> AuthorizationRequest {
    AuthorizationRequest {
        response_type: "code".into(),
        client_id: "synthetic-client".into(),
        redirect_uri: "http://127.0.0.1:52233/callback".into(),
        resource: "https://auxilar.example/mcp".into(),
        scope: "auxilar.read auxilar.prepare-review offline_access".into(),
        state: "synthetic-client-state".into(),
        code_challenge: CHALLENGE.into(),
        code_challenge_method: "S256".into(),
    }
}
pub fn app() -> Application {
    let v: Value = serde_json::from_str(include_str!(
        "../../../fixtures/runtime-config.example.json"
    ))
    .unwrap();
    let mut a: Application = serde_json::from_value(v["applications"][0].clone()).unwrap();
    a.id = "accounting".into();
    a.vendor = "auxilar".into();
    a.client_id = "native-auxilar".into();
    a.client_roles = vec!["Admin".into(), "Accountant".into(), "Basic".into()];
    a
}
pub fn claims() -> Claims {
    Claims {
        switch_id: Some("00000000-0000-4000-8000-000000000005".into()),
        selected_application: Some("accounting".into()),
        vendor: "auxilar".into(),
        sub: SUB.into(),
        username: "native-synthetic-user".into(),
        client_id: "native-auxilar".into(),
        origin_jti: SESSION.into(),
        selected_client: Some(BUSINESS.into()),
        auth_session_id: Some(SESSION.into()),
    }
}
pub fn rows(now: u64) -> Vec<Value> {
    let instant = Instant {
        iso: chrono::DateTime::from_timestamp(now as i64, 0)
            .unwrap()
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        epoch_seconds: now,
    };
    vec![
        serde_json::to_value(Profile::create(
            SUB,
            "Synthetic",
            "Person",
            "synthetic@example.invalid",
            "fixture",
            &instant,
        ))
        .unwrap(),
        serde_json::to_value(AppGrant::new(SUB, "accounting", "fixture", &instant)).unwrap(),
        serde_json::to_value(ClientMembership::new(
            SUB,
            BUSINESS,
            "synthetic@example.invalid",
            "auxilar",
            vec!["Basic".into()],
            "fixture",
            &instant,
        ))
        .unwrap(),
        json!({"pk":format!("USER#{SUB}"),"sk":format!("SELECTION#native-auxilar#{SESSION}"),"userSub":SUB,"appClientId":"native-auxilar","applicationId":"accounting","switchId":claims().switch_id,"sessionId":SESSION,"kind":"client","companyId":BUSINESS,"createdAt":instant.iso,"ttl":now+3600}),
    ]
}
pub fn delegation(now: u64) -> Delegation {
    Delegation {
        business_restriction: None,
        key: Key::user(SUB, format!("OAUTH_DELEGATION#{CONN}")),
        format_version: 1,
        id: CONN.into(),
        subject: SUB.into(),
        oauth_client_id: "synthetic-client".into(),
        cognito_client_id: "native-auxilar".into(),
        application_id: "accounting".into(),
        business_id: BUSINESS.into(),
        vendor: "auxilar".into(),
        resource: config().resources[0].id.clone(),
        scopes: vec!["auxilar.read".into()],
        active: true,
        authorization_revision: 1,
        refresh_generation: 1,
        created_at: now,
        expires_at: now + 432000,
    }
}
pub fn access(now: u64) -> AccessClaims {
    AccessClaims {
        format_version: 1,
        token_use: "mcp_access".into(),
        iss: config().issuer,
        aud: config().resources[0].id.clone(),
        sub: SUB.into(),
        client_id: "synthetic-client".into(),
        application_id: "accounting".into(),
        business_id: BUSINESS.into(),
        connection_id: CONN.into(),
        grant_revision: 1,
        scope: "auxilar.read".into(),
        jti: uuid::Uuid::new_v4().to_string(),
        iat: now,
        exp: now + 300,
    }
}

pub struct Provider {
    pub enabled: Arc<AtomicBool>,
    pub permitted: AtomicBool,
}
impl Default for Provider {
    fn default() -> Self {
        Self {
            enabled: Arc::new(AtomicBool::new(true)),
            permitted: AtomicBool::new(true),
        }
    }
}
#[async_trait]
impl Providers for Provider {
    async fn username_for_sub(&self, _: &str) -> Result<String, Error> {
        if self.enabled.load(Ordering::SeqCst) {
            Ok("native-synthetic-user".into())
        } else {
            Err(Error::Forbidden)
        }
    }
    async fn authorize(&self, p: Permission) -> Result<bool, Error> {
        assert_eq!(p.action, "ReadProfile");
        Ok(self.permitted.load(Ordering::SeqCst))
    }
    async fn client_name(&self, _: &str) -> Result<String, Error> {
        Ok("Synthetic company".into())
    }
    async fn send_code(
        &self,
        _: &Application,
        _: &str,
        _: &str,
        _: &str,
        _: u64,
    ) -> Result<(), Error> {
        Err(Error::Unavailable)
    }
    async fn initiate(&self, _: &Application, _: &str) -> Result<Value, Error> {
        Err(Error::Unavailable)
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
        Err(Error::Unavailable)
    }
}
pub struct Signing {
    key: PKey<Private>,
    pub enabled: Arc<AtomicBool>,
    pub disable_after_sign: AtomicBool,
    pub fail: AtomicBool,
    pub barrier: Mutex<Option<Arc<tokio::sync::Barrier>>>,
}
impl Signing {
    pub fn new(enabled: Arc<AtomicBool>) -> Self {
        Self {
            key: PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap(),
            enabled,
            disable_after_sign: AtomicBool::new(false),
            fail: AtomicBool::new(false),
            barrier: Mutex::new(None),
        }
    }
    pub fn jwks(&self) -> String {
        let rsa = self.key.rsa().unwrap();
        json!({"keys":[{"kid":"synthetic-oauth","kty":"RSA","alg":"RS256","use":"sig","n":URL_SAFE_NO_PAD.encode(rsa.n().to_vec()),"e":URL_SAFE_NO_PAD.encode(rsa.e().to_vec())}]}).to_string()
    }
    pub fn raw(&self, value: &Value, header: Value) -> String {
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap()),
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).unwrap())
        );
        let mut signer = Signer::new(MessageDigest::sha256(), &self.key).unwrap();
        signer.update(input.as_bytes()).unwrap();
        format!(
            "{}.{}",
            input,
            URL_SAFE_NO_PAD.encode(signer.sign_to_vec().unwrap())
        )
    }
    pub fn jwt(&self, claims: &AccessClaims) -> String {
        self.raw(
            &serde_json::to_value(claims).unwrap(),
            json!({"alg":"RS256","typ":"at+jwt","kid":"synthetic-oauth"}),
        )
    }
}
#[async_trait]
impl TokenSigner for Signing {
    async fn sign_access(&self, claims: &AccessClaims) -> Result<String, OAuthError> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(OAuthError::Unavailable);
        }
        let result = self.jwt(claims);
        if self.disable_after_sign.load(Ordering::SeqCst) {
            self.enabled.store(false, Ordering::SeqCst);
        }
        let barrier = self.barrier.lock().unwrap().clone();
        if let Some(barrier) = barrier {
            barrier.wait().await;
        }
        Ok(result)
    }
}
