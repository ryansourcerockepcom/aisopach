//! Typed browser boundary. API Gateway's fields are provider data; only a verified
//! access token establishes identity. Thin Lambda entrypoints call this module.
use crate::{
    dynamodb::DynamoDb, flows::*, providers::AwsProviders, workspace_passkeys, workspace_records::*,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
pub type Service = Flows<DynamoDb, AwsProviders>;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpEvent {
    pub version: String,
    pub raw_path: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub request_context: Context,
    #[serde(default)]
    pub query_string_parameters: Option<BTreeMap<String, String>>,
    pub body: Option<String>,
    #[serde(default)]
    pub is_base64_encoded: bool,
}
#[derive(Deserialize)]
pub struct Context {
    pub http: Method,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Method {
    pub method: String,
    pub source_ip: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Start {
    email: String,
}
// Ours (crate::signup, NOTICE.md item 4).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignupStart {
    email: String,
    accept_terms: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignupVerify {
    signup_id: String,
    email: String,
    code: String,
    first_name: String,
    last_name: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Answer {
    username: String,
    session: String,
    answer: AnswerKind,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum AnswerKind {
    EmailCode {
        code: String,
    },
    UseEmailCode,
    Passkey {
        credential: crate::contracts::WebAuthnAssertion,
        #[serde(rename = "discoverableChallengeId")]
        discoverable_challenge_id: Option<String>,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Refresh {
    refresh_token: String,
    id_token: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Names {
    first_name: String,
    last_name: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartEmail {
    new_email: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VerifyEmail {
    step: String,
    code: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegisterBegin {
    friendly_name: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegisterComplete {
    challenge_id: String,
    credential: Value,
    friendly_name: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Discover {
    challenge_id: String,
    credential_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Select {
    pub(crate) client_id: Option<String>,
    pub(crate) application_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Exchange {
    code: String,
    tokens: Tokens,
    email: String,
    protocol_version: u8,
    redirect_uri: String,
    state: String,
    verifier: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Redeem {
    code: String,
    protocol_version: u8,
    redirect_uri: String,
    state: String,
    verifier: String,
}
fn uuid(v: &str) -> Result<(), Error> {
    uuid::Uuid::parse_str(v)
        .map(|_| ())
        .map_err(|_| Error::Invalid)
}
fn text(v: &str, max: usize) -> Result<(), Error> {
    if v.is_empty() || v.len() > max || v.chars().any(char::is_control) {
        Err(Error::Invalid)
    } else {
        Ok(())
    }
}
pub(crate) fn body<T: serde::de::DeserializeOwned>(e: &HttpEvent) -> Result<T, Error> {
    if e.is_base64_encoded {
        return Err(Error::Invalid);
    }
    let b = e.body.as_deref().unwrap_or("{}");
    if b.len() > 131072 {
        return Err(Error::Invalid);
    }
    serde_json::from_str(b).map_err(|_| Error::Invalid)
}
fn token(e: &HttpEvent) -> Result<&str, Error> {
    e.headers
        .get("authorization")
        .and_then(|h| h.strip_prefix("Bearer "))
        .ok_or(Error::Unauthorized)
}
pub(crate) fn authorized_claims(
    service: &Service,
    app: &Application,
    e: &HttpEvent,
) -> Result<Claims, Error> {
    service.providers.authenticated(app, token(e)?)
}
impl Service {
    pub async fn dispatch(
        &self,
        app: &Application,
        applications: &[Application],
        e: &HttpEvent,
        now: &Instant,
    ) -> Result<Value, Error> {
        let method = e.request_context.http.method.as_str();
        let path = e.raw_path.strip_prefix("/prod").unwrap_or(&e.raw_path);
        let origin = e.headers.get("origin").ok_or(Error::Forbidden)?;
        match (method, path) {
            ("POST", "/auth/start") => {
                let r: Start = body(e)?;
                return self.start_login(app, &r.email).await;
            }
            ("POST", "/auth/signup/start") => {
                let r: SignupStart = body(e)?;
                text(&r.email, 254)?;
                let signup = app.self_signup.as_ref().ok_or(Error::NotFound)?;
                return self
                    .signup_start(app, signup, &r.email, r.accept_terms, now)
                    .await;
            }
            ("POST", "/auth/signup/verify") => {
                let r: SignupVerify = body(e)?;
                uuid(&r.signup_id)?;
                text(&r.email, 254)?;
                text(&r.code, 6)?;
                text(&r.first_name, 400)?;
                text(&r.last_name, 400)?;
                let signup = app.self_signup.as_ref().ok_or(Error::NotFound)?;
                let (username, ticket) = self
                    .signup_verify(
                        app,
                        signup,
                        &r.signup_id,
                        &r.email,
                        &r.code,
                        &r.first_name,
                        &r.last_name,
                        now,
                    )
                    .await?;
                // The trigger issues the TICKET challenge while the ticket row exists; only this answer passes it.
                let step = self.providers.initiate(app, &username).await?;
                let session = step["challenge"]["session"]
                    .as_str()
                    .filter(|_| step["challenge"]["kind"] == "ticket")
                    .ok_or(Error::Unavailable)?;
                return self
                    .providers
                    .answer(app, &username, session, &ticket, Value::Null)
                    .await;
            }
            ("POST", "/auth/answer") => {
                let r: Answer = body(e)?;
                uuid(&r.username)?;
                text(&r.session, 4096)?;
                // Ours (crate::step_up): which passkey answered, for the session's row.
                let passkey = match &r.answer {
                    AnswerKind::Passkey { credential, .. } => Some(credential.id.clone()),
                    _ => None,
                };
                let (answer, metadata) = match r.answer {
                    AnswerKind::EmailCode { code } => {
                        if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
                            return Err(Error::Invalid);
                        }
                        (code, Value::Null)
                    }
                    AnswerKind::UseEmailCode => {
                        ("__USE_OTP_INSTEAD__".into(), json!({"forceOtp":"true"}))
                    }
                    AnswerKind::Passkey {
                        credential,
                        discoverable_challenge_id,
                    } => {
                        crate::contracts::validate("WebAuthnAssertion", &json!(credential))
                            .map_err(|_| Error::Invalid)?;
                        let metadata = if let Some(id) = discoverable_challenge_id {
                            text(&id, 200)?;
                            json!({"discoverableChallengeId":id})
                        } else {
                            Value::Null
                        };
                        (
                            serde_json::to_string(&credential).map_err(|_| Error::Invalid)?,
                            metadata,
                        )
                    }
                };
                let result = self
                    .providers
                    .answer(app, &r.username, &r.session, &answer, metadata)
                    .await?;
                // The tokens were verified above; a failure here only leaves a code session.
                if let (Some(id), Some(access)) =
                    (passkey, result["tokens"]["accessToken"].as_str())
                    && let Ok(claims) = self.providers.authenticated(app, access)
                {
                    self.note_passkey_session(&claims.sub, &claims.origin_jti, &id, now)
                        .await;
                }
                return Ok(result);
            }
            ("POST", "/auth/refresh") => {
                let r: Refresh = body(e)?;
                text(&r.refresh_token, 16384)?;
                let c = self.providers.token(app, &r.id_token, "id", true)?;
                let session = c.auth_session_id.as_deref().unwrap_or(&c.origin_jti);
                let result = self
                    .providers
                    .refresh(
                        app,
                        &r.refresh_token,
                        session,
                        c.selected_client.is_some() || c.selected_application.is_some(),
                    )
                    .await?;
                let id = result["tokens"]["idToken"]
                    .as_str()
                    .ok_or(Error::Unavailable)?;
                let next = self.providers.token(app, id, "id", false)?;
                if next.sub != c.sub
                    || next.auth_session_id.as_deref().unwrap_or(&next.origin_jti) != session
                {
                    return Err(Error::Unauthorized);
                }
                return Ok(result);
            }
            ("POST", "/auth/passkey/discover/begin") => return self.discover_begin(app, now).await,
            ("POST", "/auth/passkey/discover/resolve")
            | ("POST", "/auth/passkey/discover/resolve-identity") => {
                let r: Discover = body(e)?;
                text(&r.challenge_id, 200)?;
                text(&r.credential_id, 4096)?;
                let result = self
                    .discover_resolve(
                        app,
                        &r.challenge_id,
                        &r.credential_id,
                        path.ends_with("resolve-identity"),
                        now,
                    )
                    .await?;
                let credential = self
                    .repository
                    .credential(&r.credential_id)
                    .await?
                    .ok_or(Error::Invalid)?;
                let row = crate::audit::discover(
                    &credential.material.user_id,
                    result["email"].as_str().ok_or(Error::Unavailable)?,
                    &app.rp_id,
                    &r.credential_id,
                    e.request_context.http.source_ip.as_deref(),
                    &uuid::Uuid::new_v4().to_string(),
                    now,
                );
                if self.providers.audit(row).await.is_err() {
                    eprintln!("Passkey discovery audit write failed");
                }
                return Ok(result);
            }
            ("POST", "/auth/store-exchange-code") => {
                let r: Exchange = body(e)?;
                if r.protocol_version != 2
                    || !email_valid(&r.email)
                    || !app.callback_urls.contains(&r.redirect_uri)
                {
                    return Err(Error::Invalid);
                }
                uuid(&r.code)?;
                uuid(&r.state)?;
                uuid(&r.verifier)?;
                self.providers
                    .token(app, &r.tokens.access_token, "access", false)?;
                let redirect = url::Url::parse(&r.redirect_uri).map_err(|_| Error::Invalid)?;
                self.repository
                    .store_exchange(&ExchangeCode {
                        code: r.code,
                        tokens: r.tokens,
                        email: r.email,
                        protocol_version: 2,
                        redirect_uri: r.redirect_uri,
                        portal_origin: redirect.origin().ascii_serialization(),
                        state: r.state,
                        verifier: r.verifier,
                        created_at: now.iso.clone(),
                        ttl: now.epoch_seconds + 60,
                    })
                    .await?;
                return Ok(json!({"stored":true}));
            }
            ("POST", "/auth/token-exchange") => {
                let r: Redeem = body(e)?;
                if r.protocol_version != 2 {
                    return Err(Error::Invalid);
                }
                uuid(&r.code)?;
                uuid(&r.state)?;
                uuid(&r.verifier)?;
                let tokens = self
                    .repository
                    .redeem_exchange(
                        &r.code,
                        &r.state,
                        &r.verifier,
                        &r.redirect_uri,
                        origin,
                        now.epoch_seconds,
                    )
                    .await?;
                let access = self
                    .providers
                    .token(app, &tokens.access_token, "access", false)
                    .map_err(|_| Error::NotFound)?;
                return Ok(
                    json!({"accessToken":tokens.access_token,"idToken":tokens.id_token,"refreshToken":tokens.refresh_token,"expiresIn":access.exp.saturating_sub(now.epoch_seconds)}),
                );
            }
            _ => {}
        }
        let claims = authorized_claims(self, app, e)?;
        // A revoked application grant cannot prevent ending one's own session.
        // Identity still comes from a current, verified Cognito access token.
        if method == "POST" && path == "/auth/sign-out" {
            self.providers.sign_out(&claims.username).await?;
            return Ok(json!({"success":true}));
        }

        self.validate_selection(app, &claims).await?;
        if method == "POST" && path == "/auth/validate-selection" {
            return serde_json::to_value(self.validate_consumer_selection(app, &claims).await?)
                .map_err(|_| Error::Unavailable);
        }
        let segments = path
            .split('/')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        match segments.as_slice() {
            [
                "auth",
                "applications",
                "clients",
                client,
                "members",
                sub,
                "profile",
            ] if method == "PUT" => {
                uuid(sub)?;
                let input: crate::delegated_members::TargetNames = body(e)?;
                text(&input.first_name, 100)?;
                text(&input.last_name, 100)?;
                return self
                    .update_managed_client_names(
                        applications,
                        app,
                        &claims,
                        client,
                        sub,
                        input,
                        now,
                    )
                    .await;
            }
            ["auth", "applications", "clients", client, "members"] if method == "GET" => {
                let input: crate::delegated_members::TargetQuery =
                    serde_json::from_value(json!(e.query_string_parameters))
                        .map_err(|_| Error::Invalid)?;
                let target = self
                    .support_target(
                        applications,
                        app,
                        &claims,
                        &input.target_application_id,
                        client,
                        false,
                        None,
                    )
                    .await?;
                return self.client_users_unchecked(target, client, now).await;
            }
            ["auth", "applications", "clients", client, "members"] if method == "POST" => {
                return self
                    .grant_managed_client_user(applications, app, &claims, client, body(e)?, now)
                    .await;
            }
            ["auth", "applications", "clients", client, "members", sub] if method == "PUT" => {
                uuid(sub)?;
                return self
                    .set_managed_client_roles(
                        applications,
                        app,
                        &claims,
                        client,
                        sub,
                        body(e)?,
                        now,
                    )
                    .await;
            }
            ["auth", "applications", "clients", client, "members", sub] if method == "DELETE" => {
                uuid(sub)?;
                return self
                    .remove_managed_client_user(
                        applications,
                        app,
                        &claims,
                        client,
                        sub,
                        body(e)?,
                        now,
                    )
                    .await;
            }
            ["auth", "applications", "members"] if method == "GET" => {
                return self.app_users(app, &claims, now).await;
            }
            ["auth", "applications", "members"] if method == "POST" => {
                let input: crate::members::GrantUser = body(e)?;
                if input.support_authorization.is_some() || input.target_application_id.is_some() {
                    return Err(Error::Invalid);
                }
                if input.repair_missing_admission {
                    return Err(Error::Invalid);
                }
                return self.grant_app_user(app, &claims, input, now).await;
            }
            ["auth", "applications", "members", sub, "profile"] if method == "PUT" => {
                uuid(sub)?;
                let input: Names = body(e)?;
                text(&input.first_name, 100)?;
                text(&input.last_name, 100)?;
                return self
                    .update_app_member_names(
                        app,
                        &claims,
                        sub,
                        &input.first_name,
                        &input.last_name,
                        now,
                    )
                    .await;
            }
            ["auth", "applications", "members", sub] if method == "DELETE" => {
                uuid(sub)?;
                return self.remove_app_user(app, &claims, sub).await;
            }
            ["auth", "clients", client, "members"] if method == "GET" => {
                return self.client_users(app, &claims, client, now).await;
            }
            ["auth", "clients", client, "members"] if method == "POST" => {
                let input: crate::members::GrantUser = body(e)?;
                if input.support_authorization.is_some() || input.target_application_id.is_some() {
                    return Err(Error::Invalid);
                }
                return self
                    .grant_client_user(app, &claims, client, input, now)
                    .await;
            }
            ["auth", "clients", client, "members", sub] if method == "PUT" => {
                uuid(sub)?;
                let input: crate::members::SetRoles = body(e)?;
                if input.support_authorization.is_some() || input.target_application_id.is_some() {
                    return Err(Error::Invalid);
                }
                return self
                    .set_client_roles(app, &claims, client, sub, input.roles, None, now)
                    .await;
            }
            ["auth", "clients", client, "members", sub] if method == "DELETE" => {
                uuid(sub)?;
                return self
                    .remove_client_user(app, &claims, client, sub, None, now)
                    .await;
            }
            ["auth", "clients", client, "members", sub, "profile"] if method == "PUT" => {
                uuid(sub)?;
                let input: Names = body(e)?;
                text(&input.first_name, 100)?;
                text(&input.last_name, 100)?;
                return self
                    .update_member_names(
                        app,
                        &claims,
                        client,
                        sub,
                        &input.first_name,
                        &input.last_name,
                        now,
                    )
                    .await;
            }
            ["auth", "applications", "members", sub] if method == "PUT" => {
                uuid(sub)?;
                let input: crate::members::SetRoles = body(e)?;
                if input.target_application_id.is_some() || input.support_authorization.is_some() {
                    return Err(Error::Invalid);
                }
                return self
                    .set_app_roles(app, &claims, sub, input.roles, now)
                    .await;
            }
            _ => {}
        }
        let action = match (method, path) {
            ("GET", "/auth/profile") => "ReadProfile",
            ("PUT", "/auth/profile") => "UpdateProfile",
            ("POST", "/auth/start-email-change") | ("POST", "/auth/verify-email-change") => {
                "ChangeEmail"
            }
            ("GET", "/auth/passkey/list") => "ListPasskeys",
            ("POST", "/auth/passkey/register/begin")
            | ("POST", "/auth/passkey/register/complete") => "RegisterPasskey",
            ("POST", "/auth/select-client")
            | ("GET", "/auth/my-clients")
            | ("GET", "/auth/destinations") => "SelectClient",
            ("POST", "/auth/sign-out") => "EndSession",
            ("DELETE", p) if p.starts_with("/auth/passkey/") => "RemovePasskey",
            _ => return Err(Error::NotFound),
        };
        self.check_access(app, &claims, action, None).await?;
        match (method, path) {
            ("GET", "/auth/profile") => {
                let p = self.profile(&claims.sub, now).await?;
                Ok(json!({"firstName":p.first_name,"lastName":p.last_name,"email":p.email}))
            }
            ("PUT", "/auth/profile") => {
                let r: Names = body(e)?;
                text(&r.first_name, 100)?;
                text(&r.last_name, 100)?;
                self.update_profile(&claims.sub, &r.first_name, &r.last_name, now)
                    .await
            }
            ("POST", "/auth/start-email-change") => {
                let r: StartEmail = body(e)?;
                self.start_email(app, &claims.sub, &r.new_email, now).await
            }
            ("POST", "/auth/verify-email-change") => {
                let r: VerifyEmail = body(e)?;
                self.verify_email(app, &claims.sub, &r.step, r.code.as_deref(), now)
                    .await
            }
            ("POST", "/auth/passkey/register/begin") => {
                let r: RegisterBegin = body(e)?;
                self.begin_registration(app, &claims, origin, r.friendly_name.as_deref(), now)
                    .await
            }
            ("POST", "/auth/passkey/register/complete") => {
                let r: RegisterComplete = body(e)?;
                self.complete_registration(
                    app,
                    &claims,
                    origin,
                    &r.challenge_id,
                    r.credential,
                    r.friendly_name.as_deref(),
                    now,
                )
                .await
            }
            ("GET", "/auth/passkey/list") => {
                let mut rows = self
                    .repository
                    .user_rows::<Credential>(&claims.sub, "PASSKEY#", false)
                    .await?;
                rows.retain(|credential| credential.material.rp_id == app.rp_id);
                rows.sort_by(|a, b| b.created_at.cmp(&a.created_at));
                Ok(
                    json!({"passkeys":rows.iter().map(workspace_passkeys::public_credential).collect::<Vec<_>>()}),
                )
            }
            ("DELETE", p) if p.starts_with("/auth/passkey/") => {
                let id = &p["/auth/passkey/".len()..];
                text(id, 4096)?;
                if !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                {
                    return Err(Error::Invalid);
                }
                let credential = self
                    .repository
                    .get::<Credential>(Key::passkey(&claims.sub, id), false)
                    .await?
                    .ok_or(Error::NotFound)?;
                if credential.material.rp_id != app.rp_id {
                    return Err(Error::Forbidden);
                }
                // Ours (crate::step_up): the hold a removal from a code session leaves (P2), before the removal.
                self.hold_for_removal(&claims.sub, &claims.origin_jti, now.epoch_seconds)
                    .await?;
                self.repository.delete_credential(&claims.sub, id).await?;
                Ok(json!({"success":true}))
            }
            ("POST", "/auth/select-client") => {
                let r: Select = body(e)?;
                if let Some(company) = &r.client_id {
                    text(company, 200)?;
                }
                if r.application_id.as_ref().is_some_and(|id| id != &app.id) {
                    return Err(Error::Forbidden);
                }
                self.select_application(app, &claims, r.client_id.as_deref(), now)
                    .await?;
                Ok(json!({"success":true}))
            }
            ("GET", "/auth/my-clients") | ("GET", "/auth/destinations") => {
                let members = self
                    .repository
                    .user_rows::<ClientMembership>(&claims.sub, "CLIENT#", true)
                    .await?
                    .into_iter()
                    .filter(|r| r.vendor == app.vendor)
                    .collect::<Vec<_>>();
                // Business display names remain in the consumer's own directory.
                let mut clients = Vec::new();
                for member in members {
                    let name = self.providers.client_name(&member.client_id).await?;
                    clients.push(json!({"clientId":member.client_id,"clientName":name}));
                }
                Ok(
                    json!({"clients":clients,"salesCompanies":[],"trustOrganizations":[],"hasAdminAccess":self.providers.authorize(Permission{user_id:claims.sub.clone(),application_id:app.id.clone(),client_id:String::new(),roles:self.repository.get::<Value>(Key::user(&claims.sub,format!("APP#{}",app.id)),true).await?.and_then(|r|r.get("roles").cloned()).map(serde_json::from_value).transpose().map_err(|_|Error::Unavailable)?.unwrap_or_default(),subject_id:claims.sub,action:"ManageAppUsers".into(),policy_store_id:app.policy_store_id.clone()}).await?}),
                )
            }
            ("POST", "/auth/sign-out") => {
                self.providers.sign_out(&claims.username).await?;
                Ok(json!({"success":true}))
            }
            _ => Err(Error::NotFound),
        }
    }
}

pub fn response(result: Result<Value, Error>, origin: Option<&str>) -> Value {
    let (status, body) = match result {
        Ok(v) => (200, v),
        Err(e) => {
            let status = match e {
                Error::Reply(status, _) => status,
                Error::Invalid => 400,
                Error::Unauthorized => 401,
                Error::Forbidden => 403,
                Error::NotFound => 404,
                Error::Conflict => 409,
                Error::RateLimited => 429,
                Error::Unavailable => 500,
            };
            (status, json!({"error":e.to_string()}))
        }
    };
    let mut headers =
        json!({"content-type":"application/json","cache-control":"no-store","vary":"Origin"});
    if let Some(origin) = origin {
        headers["access-control-allow-origin"] = origin.into();
    }
    json!({"statusCode":status,"headers":headers,"body":body.to_string(),"isBase64Encoded":false})
}
