//! Operator acceptance client: real AWS pool/table/handlers and public HTTPS
//! and software WebAuthn authenticator. Never deployed. Never prints tokens/codes.
use authentication_core::{
    contracts::PasskeyCredential,
    flows::{Providers, instant},
    members::GrantUser,
    runtime::{Config, Runtime},
    workspace_records::{ClientMembership, Key},
    workspace_store::{DocumentStore, Operation},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use openssl::pkey::{PKey, Private};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
#[path = "../tests/passkey_crypto/fixtures.rs"]
mod crypto;
#[path = "acceptance/v013.rs"]
mod v013;
#[path = "acceptance/v014.rs"]
mod v014;
mod common {
    pub const NOW: u64 = 1_800_000_000;
}
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    sub: String,
    username: String,
    email: String,
    session: Option<String>,
    tokens: Option<Value>,
    credential: Option<PasskeyCredential>,
    snapshots: Vec<Value>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    email: String,
    new_email: String,
}
struct Probe {
    directory: PathBuf,
    rt: std::sync::Arc<Runtime>,
    public_api_origin: String,
    requests: std::sync::atomic::AtomicU64,
    state: State,
    input: Input,
}
fn private(path: &Path, value: &[u8]) -> Result<()> {
    let temp = path.with_extension("tmp");
    let mut f = fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .mode(0o600)
        .open(&temp)?;
    f.write_all(value)?;
    fs::rename(temp, path)?;
    Ok(())
}
fn string<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(|| format!("Missing {k}").into())
}
impl Probe {
    async fn load() -> Result<Self> {
        let directory =
            PathBuf::from(std::env::var("AUTH_ACCEPTANCE_DIRECTORY")?).canonicalize()?;
        let resources: Value =
            serde_json::from_slice(&fs::read(directory.join("resources.json"))?)?;
        let mut config: Config =
            serde_json::from_slice(&fs::read(directory.join("runtime.json"))?)?;
        if config.origin.account_id != "486553676298"
            || config.region != "us-east-2"
            || resources["pool"]["poolId"] != config.pool_id
            || !config.user_table.starts_with("shared-tools-temp-")
        {
            return Err("Acceptance target mismatch".into());
        }
        config.jwks_path = directory.join("jwks.json").display().to_string();
        let sdk = aws_config::defaults(aws_config::BehaviorVersion::latest())
            .region(aws_config::Region::new(config.region.clone()))
            .load()
            .await;
        if aws_sdk_sts::Client::new(&sdk)
            .get_caller_identity()
            .send()
            .await?
            .account()
            != Some("486553676298")
        {
            return Err("Acceptance caller account mismatch".into());
        }
        let pool = aws_sdk_cognitoidentityprovider::Client::new(&sdk)
            .describe_user_pool()
            .user_pool_id(&config.pool_id)
            .send()
            .await?
            .user_pool
            .ok_or("Pool missing")?;
        if pool.name() != Some("shared-tools-temp")
            || pool
                .user_pool_tags()
                .and_then(|t| t.get("shared-tools:owner"))
                .map(String::as_str)
                != resources["ownerId"].as_str()
        {
            return Err("Acceptance pool name/ownership differs".into());
        }
        let rt = Runtime::new(config).await?;
        let project: Value = serde_json::from_slice(&fs::read(directory.join("config.json"))?)?;
        let public_api_origin = string(&project["hosting"], "publicApiOrigin")?.to_owned();
        if public_api_origin != "https://auth.test.auxilar.com" {
            return Err("Public acceptance API differs".into());
        }
        let state = if directory.join("client-state.json").exists() {
            serde_json::from_slice(&fs::read(directory.join("client-state.json"))?)?
        } else {
            State::default()
        };
        let input = serde_json::from_slice(&fs::read(directory.join("probe-input.json"))?)?;
        Ok(Self {
            public_api_origin,
            requests: std::sync::atomic::AtomicU64::new(0),
            directory,
            rt,
            state,
            input,
        })
    }
    fn app(&self) -> &authentication_core::flows::Application {
        &self.rt.config.applications[0]
    }
    fn passkey_origin(&self) -> String {
        format!("https://unlisted.{}", self.app().rp_id)
    }
    async fn passkey_api(&self, path: &str, body: Value) -> Result<Value> {
        let (status, value) = self
            .request_as(
                &self.passkey_origin(),
                &self.app().id,
                self.state
                    .tokens
                    .as_ref()
                    .and_then(|t| t["accessToken"].as_str()),
                path,
                "POST",
                body,
            )
            .await?;
        if status != 200 {
            return Err(format!("Unlisted subdomain request {path} returned {status}").into());
        }
        Ok(value)
    }
    fn directory_item(&self, id: &str, name: &str) -> Result<Value> {
        let mut item = self.rt.config.client_directory.key(id)?;
        let parts = self
            .rt
            .config
            .client_directory
            .display_name_path
            .split('.')
            .collect::<Vec<_>>();
        let mut value = &mut item;
        for part in &parts[..parts.len() - 1] {
            value = value
                .as_object_mut()
                .ok_or("Directory fixture is not a map")?
                .entry(*part)
                .or_insert(json!({}));
        }
        value[parts[parts.len() - 1]] = name.into();
        Ok(item)
    }
    fn save(&self) -> Result<()> {
        private(
            &self.directory.join("client-state.json"),
            &serde_json::to_vec_pretty(&self.state)?,
        )
    }
    async fn request_as(
        &self,
        origin: &str,
        application: &str,
        access: Option<&str>,
        path: &str,
        method: &str,
        body: Value,
    ) -> Result<(u64, Value)> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(40))
            .build()?;
        let mut request = client
            .request(
                reqwest::Method::from_bytes(method.as_bytes())?,
                format!("{}{path}", self.public_api_origin),
            )
            .header("origin", origin);
        if !application.is_empty() {
            request = request.header("x-auth-application", application);
        }
        if let Some(access) = access {
            request = request.bearer_auth(access);
        }
        if method != "GET" && !body.is_null() {
            request = request.json(&body);
        }
        let response = request.send().await?;
        self.requests
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let status = response.status().as_u16() as u64;
        let body = response.json::<Value>().await?;
        Ok((status, body))
    }
    async fn request(&self, path: &str, method: &str, body: Value) -> Result<(u64, Value)> {
        self.request_as(
            &self.app().origins[0],
            &self.app().id,
            self.state
                .tokens
                .as_ref()
                .and_then(|tokens| tokens["accessToken"].as_str()),
            path,
            method,
            body,
        )
        .await
    }
    async fn api(&self, path: &str, method: &str, body: Value) -> Result<Value> {
        let (status, body) = self.request(path, method, body).await?;
        if status != 200 {
            return Err(format!(
                "{method} {path}: {status}: {}",
                body.get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("request failed")
            )
            .into());
        }
        Ok(body)
    }
    fn accept_tokens(&mut self, response: Value) -> Result<()> {
        let t = response
            .get("tokens")
            .ok_or("Authentication did not issue tokens")?
            .clone();
        let c = self.rt.service.providers.token(
            self.app(),
            string(&t, "accessToken")?,
            "access",
            false,
        )?;
        let id =
            self.rt
                .service
                .providers
                .token(self.app(), string(&t, "idToken")?, "id", false)?;
        if c.sub != self.state.sub || id.sub != self.state.sub {
            return Err("Token subject differs".into());
        }
        self.state.tokens = Some(t);
        Ok(())
    }
    async fn snapshot(&mut self, phase: &str) -> Result<()> {
        let rows:Vec<Value>=self.rt.service.repository.query(json!({"KeyConditionExpression":"pk = :pk","ExpressionAttributeValues":{":pk":format!("USER#{}",self.state.sub)},"ConsistentRead":true})).await?;
        for row in &rows {
            if row.get("recordType").is_some() || row.get("data").is_some() {
                return Err("Unexpected record envelope".into());
            }
        }
        self.state
            .snapshots
            .push(json!({"phase":phase,"rows":rows}));
        Ok(())
    }
    fn key(&self) -> Result<PKey<Private>> {
        Ok(PKey::private_key_from_pem(&fs::read(
            self.directory.join("TEST_ONLY-authenticator.pem"),
        )?)?)
    }
    async fn run(&mut self, phase: &str, code: Option<String>) -> Result<Value> {
        match phase {
            "bootstrap" => {
                let result = self
                    .rt
                    .service
                    .bootstrap_first_user(
                        self.app(),
                        GrantUser {
                            email: self.input.email.clone(),
                            first_name: "Temporary".into(),
                            last_name: "Acceptance".into(),
                            roles: vec!["Admin".into()],
                            target_application_id: None,
                            repair_missing_admission: false,
                            support_authorization: None,
                        },
                        &instant(),
                    )
                    .await?;
                self.state.sub = string(&result, "sub")?.into();
                self.state.email = self.input.email.clone();
                self.state.username = self
                    .rt
                    .service
                    .providers
                    .username_for_sub(&self.state.sub)
                    .await?;
                let member = ClientMembership::new(
                    &self.state.sub,
                    "acceptance-client",
                    &self.state.email,
                    &self.app().vendor,
                    vec!["Admin".into()],
                    "system:Acceptance",
                    &instant(),
                );
                self.rt.service.repository.put_membership(&member).await?;
                self.rt.service.repository.store.execute(Operation::Put,json!({"TableName":self.rt.config.client_directory.table_name,"Item":self.directory_item("acceptance-client","Shared Tools acceptance fixture")?})).await?;
                let mut visible = false;
                for _ in 0..40 {
                    if self
                        .rt
                        .service
                        .repository
                        .profile_by_email(&self.state.email)
                        .await?
                        .is_some()
                    {
                        visible = true;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                if !visible {
                    return Err("Bootstrap profile did not reach its email index".into());
                }
                for app in self.rt.config.applications.iter().skip(1) {
                    let roles = if app.id == "client-app" {
                        vec!["Basic".to_owned()]
                    } else {
                        vec!["Admin".to_owned()]
                    };
                    self.rt
                        .service
                        .bootstrap_first_user(
                            app,
                            GrantUser {
                                email: self.state.email.clone(),
                                first_name: "Temporary".into(),
                                last_name: "Acceptance".into(),
                                roles,
                                target_application_id: None,
                                repair_missing_admission: false,
                                support_authorization: None,
                            },
                            &instant(),
                        )
                        .await?;
                }
                self.snapshot(phase).await?;
            }
            "login-start" => {
                let r = self
                    .api("/auth/start", "POST", json!({"email":self.state.email}))
                    .await?;
                if r["step"]["challenge"]["kind"] != "emailCode" {
                    return Err("Expected initial OTP challenge".into());
                }
                self.state.username = string(&r, "username")?.into();
                self.state.session = Some(string(&r["step"]["challenge"], "session")?.into());
            }
            "login-answer" => {
                let code = code.ok_or("OTP input file required")?;
                let r=self.api("/auth/answer","POST",json!({"username":self.state.username,"session":self.state.session,"answer":{"kind":"emailCode","code":code}})).await?;
                self.accept_tokens(r)?;
                self.api("/auth/profile", "GET", Value::Null).await?;
                self.snapshot(phase).await?;
                let tokens = self.state.tokens.as_ref().ok_or("Tokens missing")?;
                let denied = self
                    .rt
                    .service
                    .providers
                    .cognito
                    .update_user_attributes()
                    .access_token(string(tokens, "accessToken")?)
                    .user_attributes(
                        aws_sdk_cognitoidentityprovider::types::AttributeType::builder()
                            .name("email")
                            .value("forbidden@example.test")
                            .build()?,
                    )
                    .send()
                    .await;
                if !denied
                    .as_ref()
                    .err()
                    .and_then(|e| e.as_service_error())
                    .is_some_and(|e| e.is_not_authorized_exception())
                {
                    return Err(
                        "Cognito browser attribute mutation boundary did not reject the write"
                            .into(),
                    );
                }
            }
            "register" => {
                let begin = self
                    .passkey_api(
                        "/auth/passkey/register/begin",
                        json!({"friendlyName":"Temporary acceptance authenticator"}),
                    )
                    .await?;
                let (mut row, key) = crypto::credential();
                row.user_id = self.state.sub.clone();
                row.cognito_username = self.state.username.clone();
                row.email = self.state.email.clone();
                row.rp_id = self.app().rp_id.clone();
                row.user_handle = URL_SAFE_NO_PAD.encode(self.state.sub.as_bytes());
                private(
                    &self.directory.join("TEST_ONLY-authenticator.pem"),
                    &key.private_key_to_pem_pkcs8()?,
                )?;
                let credential = attestation(
                    &row,
                    string(&begin["options"], "challenge")?,
                    &self.passkey_origin(),
                )?;
                self.passkey_api("/auth/passkey/register/complete",json!({"challengeId":begin["challengeId"],"credential":credential,"friendlyName":"Temporary acceptance authenticator"})).await?;
                self.state.credential = Some(row);
                self.snapshot(phase).await?;
            }
            "passkey-login" => {
                let start = self
                    .passkey_api("/auth/start", json!({"email":self.state.email}))
                    .await?;
                if start["step"]["challenge"]["kind"] != "passkey" {
                    return Err("Expected passkey challenge".into());
                }
                let row = self
                    .state
                    .credential
                    .as_ref()
                    .ok_or("Authenticator missing")?;
                let assertion = crypto::assertion(
                    row,
                    &self.key()?,
                    string(&start["step"]["challenge"]["options"], "challenge")?,
                    &self.passkey_origin(),
                    1,
                    0x01,
                    false,
                );
                let r=self.passkey_api("/auth/answer",json!({"username":start["username"],"session":start["step"]["challenge"]["session"],"answer":{"kind":"passkey","credential":assertion}})).await?;
                self.accept_tokens(r)?;
                let origin = self.passkey_origin();
                if self.app().origins.contains(&origin) {
                    return Err("Subdomain is configured explicitly".into());
                }
                if self
                    .request_as(
                        "https://one.test.auxilar.com.evil.invalid",
                        &self.app().id,
                        None,
                        "/auth/brand",
                        "POST",
                        json!({}),
                    )
                    .await?
                    .0
                    != 403
                {
                    return Err("Outside-apex origin was accepted".into());
                }
                private(
                    &self.directory.join("subdomain-passkey.json"),
                    &serde_json::to_vec_pretty(
                        &json!({"passed":true,"poolId":self.rt.config.pool_id,"origin":origin,"rpId":self.app().rp_id,"originNotConfigured":true,"registration":true,"cognitoSignIn":true,"outsideApexRefused":true,"method":"Signed software WebAuthn through public HTTPS with the unlisted Origin"}),
                    )?,
                )?;
                self.snapshot(phase).await?;
            }
            "select" => {
                self.api(
                    "/auth/select-client",
                    "POST",
                    json!({"clientId":"acceptance-client"}),
                )
                .await?;
                let old = self.state.tokens.as_ref().ok_or("Tokens missing")?;
                let r = self
                    .api(
                        "/auth/refresh",
                        "POST",
                        json!({"refreshToken":old["refreshToken"],"idToken":old["idToken"]}),
                    )
                    .await?;
                self.accept_tokens(r)?;
                let claims = self.rt.service.providers.authenticated(
                    self.app(),
                    string(self.state.tokens.as_ref().unwrap(), "accessToken")?,
                )?;
                if claims.selected_client.as_deref() != Some("acceptance-client") {
                    return Err("Refreshed token lacks selected client".into());
                }
                self.api(
                    "/auth/clients/acceptance-client/members",
                    "GET",
                    Value::Null,
                )
                .await?;
                let destinations = self.api("/auth/destinations", "GET", Value::Null).await?;
                if destinations["clients"]
                    != json!([{"clientId":"acceptance-client","clientName":"Shared Tools acceptance fixture"}])
                {
                    return Err(
                        "Configured Platform directory did not supply the destination name".into(),
                    );
                }
                private(
                    &self.directory.join("client-directory-endpoint.json"),
                    &serde_json::to_vec_pretty(
                        &json!({"passed":true,"poolId":self.rt.config.pool_id,"endpoint":"/auth/destinations","mapping":self.rt.config.client_directory,"clients":destinations["clients"],"method":"Public HTTPS with Cognito token and the configured directory GetItem"}),
                    )?,
                )?;
                self.snapshot(phase).await?;
            }
            "email-start" => {
                self.api(
                    "/auth/start-email-change",
                    "POST",
                    json!({"newEmail":self.input.new_email}),
                )
                .await?;
                self.snapshot(phase).await?;
            }
            "email-current" => {
                self.api("/auth/verify-email-change","POST",json!({"step":"verify-current","code":code.ok_or("Current-inbox code required")?})).await?;
                self.snapshot(phase).await?;
            }
            "email-new" => {
                self.api(
                    "/auth/verify-email-change",
                    "POST",
                    json!({"step":"verify-new","code":code.ok_or("New-inbox code required")?}),
                )
                .await?;
                let profile = self.api("/auth/profile", "GET", Value::Null).await?;
                if profile["email"] != self.input.new_email {
                    return Err("PROFILE did not change email".into());
                }
                if self
                    .rt
                    .service
                    .repository
                    .get::<Value>(Key::user(&self.state.sub, "PENDING_EMAIL_CHANGE"), true)
                    .await?
                    .is_some()
                {
                    return Err("Pending email change was not consumed".into());
                }
                let member: Value = self
                    .rt
                    .service
                    .repository
                    .get(Key::user(&self.state.sub, "CLIENT#acceptance-client"), true)
                    .await?
                    .ok_or("Membership missing")?;
                if member["email"] != self.input.new_email {
                    return Err("Membership email was not propagated".into());
                }
                let user = self
                    .rt
                    .service
                    .providers
                    .cognito
                    .admin_get_user()
                    .user_pool_id(&self.rt.config.pool_id)
                    .username(&self.state.username)
                    .send()
                    .await?;
                if user.user_attributes().len() != 3
                    || !user.user_attributes().iter().any(|a| {
                        a.name() == "email" && a.value() == Some(self.input.new_email.as_str())
                    })
                    || !user
                        .user_attributes()
                        .iter()
                        .any(|a| a.name() == "email_verified" && a.value() == Some("true"))
                {
                    return Err("Cognito verified email does not match accepted change".into());
                }
                self.state.email = self.input.new_email.clone();
                self.snapshot(phase).await?;
            }
            "portal-switches" => {
                self.portal_switches().await?;
            }
            "brand-two-start" => {
                self.brand_two_start().await?;
            }
            "brand-two-answer" => {
                self.brand_two_answer(code.as_deref().ok_or("Brand two code required")?)
                    .await?;
            }
            "membership-audit" => {
                self.v013().await?;
            }
            "status" => {}
            _ => return Err("Unknown acceptance phase".into()),
        }
        self.save()?;
        Ok(
            json!({"phase":phase,"passed":true,"poolId":self.rt.config.pool_id,"subject":self.state.sub,"snapshotCount":self.state.snapshots.len(),"tokensOrCodesPrinted":false,"httpRequests":self.requests.load(std::sync::atomic::Ordering::Relaxed)}),
        )
    }
}
fn attestation(row: &PasskeyCredential, challenge: &str, origin: &str) -> Result<Value> {
    use serde_cbor_2::Value as Cbor;
    let id = URL_SAFE_NO_PAD.decode(&row.credential_id)?;
    let mut auth = openssl::sha::sha256(row.rp_id.as_bytes()).to_vec();
    auth.push(0x41);
    auth.extend(0u32.to_be_bytes());
    auth.extend([0u8; 16]);
    auth.extend(u16::try_from(id.len())?.to_be_bytes());
    auth.extend(id);
    auth.extend(URL_SAFE_NO_PAD.decode(&row.public_key)?);
    let object = Cbor::Map(BTreeMap::from([
        (Cbor::Text("fmt".into()), Cbor::Text("none".into())),
        (Cbor::Text("attStmt".into()), Cbor::Map(BTreeMap::new())),
        (Cbor::Text("authData".into()), Cbor::Bytes(auth)),
    ]));
    Ok(
        json!({"id":row.credential_id,"rawId":row.credential_id,"type":"public-key","clientExtensionResults":{},"response":{"attestationObject":URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&object)?),"clientDataJSON":URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({"type":"webauthn.create","challenge":challenge,"origin":origin,"crossOrigin":false}))?),"transports":["internal"]}}),
    )
}
#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let phase = args.next().ok_or("Acceptance phase required")?;
    let code = if let Some(path) = args.next() {
        let code = zeroize::Zeroizing::new(fs::read_to_string(path)?);
        let code = code.trim();
        if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
            return Err("Code must contain six digits".into());
        }
        Some(code.to_owned())
    } else {
        None
    };
    let mut p = Probe::load().await?;
    println!("{}", p.run(&phase, code).await?);
    Ok(())
}
