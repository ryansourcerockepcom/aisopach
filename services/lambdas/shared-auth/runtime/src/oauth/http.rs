//! OAuth wire adapter. The runtime validates actual provider context and current
//! private origin proof before entry. Native consent still verifies Cognito JWT.
use super::*;
use crate::{
    http::{HttpEvent, authorized_claims},
    runtime::Runtime,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
const MAX_BODY: usize = 16 * 1024;

pub(crate) fn matches(c: &OAuthConfig, e: &HttpEvent) -> bool {
    e.raw_path.starts_with("/auth/oauth/") || metadata_path(c).is_ok_and(|p| p == e.raw_path)
}
fn one<'a>(e: &'a HttpEvent, name: &str) -> Option<&'a str> {
    crate::origin::single_header(&e.headers, name)
}
fn payload(e: &HttpEvent) -> Result<Vec<u8>, OAuthError> {
    let body = e.body.as_deref().unwrap_or("");
    if body.len() > MAX_BODY * 2 {
        return Err(OAuthError::InvalidRequest);
    }
    let bytes = if e.is_base64_encoded {
        STANDARD
            .decode(body)
            .map_err(|_| OAuthError::InvalidRequest)?
    } else {
        body.as_bytes().to_vec()
    };
    if bytes.len() > MAX_BODY {
        return Err(OAuthError::InvalidRequest);
    }
    Ok(bytes)
}
fn json_body<T: DeserializeOwned>(e: &HttpEvent) -> Result<T, OAuthError> {
    if one(e, "content-type")
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        != Some("application/json")
    {
        return Err(OAuthError::InvalidRequest);
    }
    serde_json::from_slice(&payload(e)?).map_err(|_| OAuthError::InvalidRequest)
}
fn form(e: &HttpEvent, allowed: &[&str]) -> Result<Value, OAuthError> {
    if one(e, "authorization").is_some() {
        return Err(OAuthError::InvalidClient);
    }
    if one(e, "content-type")
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        != Some("application/x-www-form-urlencoded")
    {
        return Err(OAuthError::InvalidRequest);
    }
    let bytes = payload(e)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| OAuthError::InvalidRequest)?;
    let mut values = serde_json::Map::new();
    for (key, value) in url::form_urlencoded::parse(text.as_bytes()) {
        if matches!(
            key.as_ref(),
            "client_secret" | "client_assertion" | "client_assertion_type"
        ) {
            return Err(OAuthError::InvalidClient);
        }
        // OAuth requires ignoring unrecognized parameters. Recognized duplicates
        // fail; ignored actor/role parameters never establish authority.
        if allowed.contains(&key.as_ref())
            && values
                .insert(key.into_owned(), Value::String(value.into_owned()))
                .is_some()
        {
            return Err(OAuthError::InvalidRequest);
        }
    }
    Ok(Value::Object(values))
}
fn reply(status: u16, value: Value, origin: Option<&str>) -> Value {
    let mut headers = json!({"content-type":"application/json","cache-control":"no-store","pragma":"no-cache","x-content-type-options":"nosniff"});
    if let Some(origin) = origin {
        headers["access-control-allow-origin"] = origin.into();
        headers["vary"] = "Origin".into();
    }
    json!({"statusCode":status,"headers":headers,"body":value.to_string()})
}
pub(crate) fn failure(e: OAuthError, origin: Option<&str>) -> Value {
    let status = match e {
        OAuthError::Unavailable => 503,
        OAuthError::RateLimited => 429,
        OAuthError::AccessDenied | OAuthError::BusinessNotAllowed { .. } => 403,
        OAuthError::Unauthorized => 401,
        _ => 400,
    };
    let body = match &e {
        OAuthError::BusinessNotAllowed { redirect_uri } => {
            json!({"error":e.code(),"reason":"business_not_allowed","redirectUri":redirect_uri})
        }
        _ => json!({"error":e.code()}),
    };
    let mut v = reply(status, body, origin);
    if e == OAuthError::RateLimited {
        v["headers"]["retry-after"] = "60".into();
    }
    if e == OAuthError::Unauthorized {
        v["headers"]["www-authenticate"] = "Bearer".into();
    }
    v
}
fn client_origin(c: &OAuthConfig, client: &str, origin: &str) -> bool {
    c.clients.iter().filter(|cl| cl.id == client).any(|cl| {
        cl.redirect_uris.iter().any(|s| {
            url::Url::parse(s).is_ok_and(|u| {
                u.origin().ascii_serialization() == origin
                    || cl.allow_loopback_ports
                        && url::Url::parse(origin).is_ok_and(|o| {
                            u.scheme() == "http"
                                && o.scheme() == "http"
                                && matches!(u.host_str(), Some("127.0.0.1" | "[::1]"))
                                && u.host_str() == o.host_str()
                                && o.origin().ascii_serialization() == origin
                        })
            })
        })
    })
}
impl Runtime {
    pub(crate) async fn oauth_http(&self, e: &HttpEvent) -> Value {
        let Some(cfg) = &self.config.oauth else {
            return failure(OAuthError::Unavailable, None);
        };
        let Some(signer) = &self.oauth_signer else {
            return failure(OAuthError::Unavailable, None);
        };
        let error_origin = one(e, "origin").filter(|o| {
            cfg.protocol
                .clients
                .iter()
                .any(|c| client_origin(&cfg.protocol, &c.id, o))
                || self
                    .config
                    .applications
                    .iter()
                    .any(|a| a.binding().allows_origin(o))
        });
        match self.oauth_dispatch(e, cfg, signer).await {
            Ok(v) => v,
            Err(OAuthError::AccessDenied) if e.raw_path == "/auth/oauth/token" => {
                failure(OAuthError::InvalidGrant, error_origin)
            }
            Err(err) => failure(err, error_origin),
        }
    }
    async fn oauth_dispatch(
        &self,
        e: &HttpEvent,
        cfg: &super::aws::OAuthRuntimeConfig,
        signer: &super::aws::KmsSigner,
    ) -> Result<Value, OAuthError> {
        let c = &cfg.protocol;
        let method = e.request_context.http.method.as_str();
        let service = OAuthService {
            flows: &self.service,
            config: c,
            applications: &self.config.applications,
            signer,
        };
        if method == "OPTIONS"
            && (e.raw_path == metadata_path(c)?
                || matches!(
                    e.raw_path.as_str(),
                    "/auth/oauth/token"
                        | "/auth/oauth/revoke"
                        | "/auth/oauth/authorize"
                        | "/auth/oauth/jwks"
                        | "/auth/oauth/.well-known/openid-configuration"
                ))
        {
            let origin = one(e, "origin").ok_or(OAuthError::AccessDenied)?;
            if !c.clients.iter().any(|cl| client_origin(c, &cl.id, origin))
                && !self
                    .config
                    .applications
                    .iter()
                    .any(|a| a.binding().allows_origin(origin))
            {
                return Err(OAuthError::AccessDenied);
            }
            return Ok(
                json!({"statusCode":204,"headers":{"access-control-allow-origin":origin,"access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"content-type","vary":"Origin","cache-control":"no-store"},"body":""}),
            );
        }
        if method == "GET"
            && (e.raw_path == metadata_path(c)?
                || e.raw_path == "/auth/oauth/.well-known/openid-configuration")
        {
            let mut v = reply(200, metadata(c), Some("*"));
            v["headers"]["cache-control"] = "public, max-age=300".into();
            return Ok(v);
        }
        if method == "GET" && e.raw_path == "/auth/oauth/jwks" {
            return Ok(match signer.jwks().await {
                Ok(keys) => {
                    let mut response = reply(200, keys, Some("*"));
                    response["headers"]["cache-control"] = format!(
                        "public, max-age={}, must-revalidate, stale-if-error=0",
                        super::aws::JWKS_MAX_AGE_SECONDS
                    )
                    .into();
                    response
                }
                Err(error) => failure(error, Some("*")),
            });
        }
        if method == "GET" && e.raw_path == "/auth/oauth/authorize" {
            let allowed = [
                "response_type",
                "client_id",
                "redirect_uri",
                "resource",
                "scope",
                "state",
                "code_challenge",
                "code_challenge_method",
            ];
            let q = e
                .query_string_parameters
                .as_ref()
                .ok_or(OAuthError::InvalidRequest)?;
            let fields: serde_json::Map<_, _> = q
                .iter()
                .filter(|(k, _)| allowed.contains(&k.as_str()))
                .map(|(k, v)| (k.clone(), json!(v)))
                .collect();
            let r = serde_json::from_value(Value::Object(fields))
                .map_err(|_| OAuthError::InvalidRequest)?;
            let result = service
                .begin_authorization(
                    r,
                    e.request_context
                        .http
                        .source_ip
                        .as_deref()
                        .ok_or(OAuthError::InvalidRequest)?,
                    crate::flows::instant().epoch_seconds,
                )
                .await?;
            return Ok(
                json!({"statusCode":302,"headers":{"location":result.consent_uri,"cache-control":"no-store","referrer-policy":"no-referrer"},"body":""}),
            );
        }
        if method == "POST"
            && matches!(
                e.raw_path.as_str(),
                "/auth/oauth/token" | "/auth/oauth/revoke"
            )
        {
            let allowed = if e.raw_path == "/auth/oauth/revoke" {
                vec!["client_id", "token", "token_type_hint"]
            } else {
                vec![
                    "grant_type",
                    "client_id",
                    "code",
                    "code_verifier",
                    "redirect_uri",
                    "resource",
                    "refresh_token",
                    "scope",
                ]
            };
            let mut value = form(e, &allowed)?;
            let client = value
                .get("client_id")
                .and_then(Value::as_str)
                .ok_or(OAuthError::InvalidClient)?;
            let origin = one(e, "origin");
            if origin.is_some_and(|o| !client_origin(c, client, o)) {
                return Err(OAuthError::InvalidClient);
            }
            if e.raw_path == "/auth/oauth/revoke" {
                let token = value
                    .get("token")
                    .and_then(Value::as_str)
                    .ok_or(OAuthError::InvalidRequest)?;
                service
                    .revoke_refresh(client, token, crate::flows::instant().epoch_seconds)
                    .await?;
                return Ok(reply(200, json!({}), origin));
            }
            let fields = match value.get("grant_type").and_then(Value::as_str) {
                Some("authorization_code") => vec![
                    "grant_type",
                    "client_id",
                    "code",
                    "code_verifier",
                    "redirect_uri",
                    "resource",
                ],
                Some("refresh_token") => vec![
                    "grant_type",
                    "client_id",
                    "refresh_token",
                    "resource",
                    "scope",
                ],
                _ => return Err(OAuthError::UnsupportedGrantType),
            };
            value
                .as_object_mut()
                .unwrap()
                .retain(|k, _| fields.contains(&k.as_str()));
            if value.get("scope") == Some(&json!("")) {
                value.as_object_mut().unwrap().remove("scope");
            }
            let token: TokenRequest =
                serde_json::from_value(value).map_err(|_| OAuthError::InvalidRequest)?;
            return Ok(reply(
                200,
                serde_json::to_value(
                    service
                        .token(token, crate::flows::instant().epoch_seconds)
                        .await?,
                )
                .map_err(|_| OAuthError::Unavailable)?,
                origin,
            ));
        }
        // Consent and connection management are native operations. MCP/resource
        // credentials are never accepted as a native user or approval proof.
        let origin = one(e, "origin").ok_or(OAuthError::AccessDenied)?;
        let app = self
            .config
            .resolve_application(one(e, "x-auth-application"), origin)
            .map_err(|_| OAuthError::AccessDenied)?;
        if method == "OPTIONS" {
            return Ok(
                json!({"statusCode":204,"headers":{"access-control-allow-origin":origin,"access-control-allow-methods":"GET, POST, DELETE, OPTIONS","access-control-allow-headers":"authorization, content-type, x-auth-application","vary":"Origin","cache-control":"no-store"},"body":""}),
            );
        }
        let claims = authorized_claims(&self.service, &app, e).map_err(|error| match error {
            crate::flows::Error::Unauthorized => OAuthError::Unauthorized,
            crate::flows::Error::Unavailable => OAuthError::Unavailable,
            _ => OAuthError::AccessDenied,
        })?;
        let app = self
            .config
            .resolve_consumer_application(
                one(e, "x-auth-application"),
                origin,
                claims.selected_application.as_deref(),
            )
            .map_err(|_| OAuthError::AccessDenied)?;
        let parts: Vec<_> = e.raw_path.split('/').collect();
        match (method, parts.as_slice()) {
            ("GET", ["", "auth", "oauth", "connections"]) => {
                let cursor = e
                    .query_string_parameters
                    .as_ref()
                    .and_then(|q| q.get("cursor"))
                    .map(String::as_str);
                Ok(reply(
                    200,
                    serde_json::to_value(service.connections(&app, &claims, cursor).await?)
                        .map_err(|_| OAuthError::Unavailable)?,
                    Some(origin),
                ))
            }
            ("GET", ["", "auth", "oauth", "requests", request]) => Ok(reply(
                200,
                serde_json::to_value(
                    service
                        .consent_view(
                            &app,
                            &claims,
                            request,
                            crate::flows::instant().epoch_seconds,
                        )
                        .await?,
                )
                .map_err(|_| OAuthError::Unavailable)?,
                Some(origin),
            )),
            ("POST", ["", "auth", "oauth", "consent"]) => Ok(reply(
                200,
                serde_json::to_value(
                    service
                        .decide_consent(
                            &app,
                            &claims,
                            json_body(e)?,
                            crate::flows::instant().epoch_seconds,
                        )
                        .await?,
                )
                .map_err(|_| OAuthError::Unavailable)?,
                Some(origin),
            )),
            ("DELETE", ["", "auth", "oauth", "connections", id]) => {
                service
                    .revoke_native(&app, &claims, id, crate::flows::instant().epoch_seconds)
                    .await?;
                Ok(reply(200, json!({"revoked":true}), Some(origin)))
            }
            _ => Err(OAuthError::InvalidRequest),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(body: &str) -> HttpEvent {
        serde_json::from_value(json!({"version":"2.0","rawPath":"/auth/oauth/token","headers":{"content-type":"application/x-www-form-urlencoded"},"requestContext":{"http":{"method":"POST","sourceIp":"127.0.0.1"}},"body":body})).unwrap()
    }
    #[test]
    fn token_form_rejects_duplicate_binding_fields_and_client_secrets_but_ignores_unrecognized_parameters()
     {
        let e = event("client_id=one&code=opaque&actor=human");
        let v = form(&e, &["client_id", "code"]).unwrap();
        assert_eq!(v, json!({"client_id":"one","code":"opaque"}));
        assert!(form(&event("client_id=one&client_id=two"), &["client_id"]).is_err());
        assert_eq!(
            form(
                &event("client_id=one&client_secret=not-supported"),
                &["client_id"]
            )
            .err(),
            Some(OAuthError::InvalidClient)
        );
        let mut e = event("client_id=one");
        e.headers.insert(
            "authorization".into(),
            "Bearer not-a-token-exchange-credential".into(),
        );
        assert_eq!(
            form(&e, &["client_id"]).err(),
            Some(OAuthError::InvalidClient)
        );
    }
    #[test]
    fn consent_json_and_token_form_never_select_an_untyped_actor_or_skip_body_limits() {
        let mut e = event("x");
        e.headers
            .insert("content-type".into(), "application/json".into());
        e.body=Some(json!({"requestId":"opaque","contextDigest":"digest","businessId":"business","approve":true,"actor":"human"}).to_string());
        assert!(json_body::<ConsentDecision>(&e).is_err());
        e.body = Some("x".repeat(MAX_BODY + 1));
        assert!(payload(&e).is_err());
    }
}
