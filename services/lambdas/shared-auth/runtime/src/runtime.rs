//! Application configuration and Lambda composition.
use crate::{
    accounting_mailgun, cognito_tokens, dynamodb::DynamoDb, flows::*, http::*, origin,
    providers::*, workspace_store::Repository,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    /// Bot sign-in (crate::oauth); absent, its routes don't exist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth: Option<crate::oauth::aws::OAuthRuntimeConfig>,
    pub region: String,
    pub pool_id: String,
    pub user_table: String,
    pub exchange_table: String,
    pub client_directory: crate::client_directory::ClientDirectory,
    pub audit_table: String,
    pub audit_metric_namespace: String,
    pub jwks_path: String,
    pub origin: origin::Config,
    pub email: crate::email::Config,
    pub applications: Vec<Application>,
    /// Ours (crate::settings, NOTICE.md): written by our deploy scripts from shared-auth/settings.json; a
    /// configuration without it gets the ruled values.
    #[serde(default = "crate::settings::Settings::ruled")]
    pub settings: crate::settings::Settings,
    /// Ours (crate::step_up, NOTICE.md item 3): the tables that say a person has something to lose. At least one, so a
    /// configuration can't drop the young-passkey cool-off by leaving them out.
    #[serde(default)]
    pub stake_probes: Vec<crate::step_up::StakeProbe>,
}
impl Config {
    pub fn validate(&self) -> Result<(), Error> {
        if let Some(oauth) = &self.oauth {
            oauth
                .validate(&self.region, &self.origin.account_id, &self.applications)
                .map_err(|_| Error::Invalid)?;
        }
        self.settings.validate().map_err(|_| Error::Invalid)?;
        if self.stake_probes.is_empty()
            || self.stake_probes.len() > 8
            || !self
                .stake_probes
                .iter()
                .all(crate::step_up::StakeProbe::valid)
        {
            return Err(Error::Invalid);
        }
        if !self.pool_id.starts_with(&format!("{}_", self.region))
            || self.user_table.is_empty()
            || self.exchange_table == self.user_table
            || self.exchange_table.is_empty()
            || self.applications.is_empty()
            || self.applications.len() > 20
            || !self.origin.validate()
            || self.origin.region != self.region
        {
            return Err(Error::Invalid);
        }
        self.client_directory.validate()?;
        crate::delegated_members::validate_management(&self.applications)?;
        if self.client_directory.table_name.is_empty()
            || self.audit_table.is_empty()
            || self.audit_metric_namespace.is_empty()
            || self.audit_metric_namespace.len() > 255
            || self.audit_metric_namespace.chars().any(char::is_control)
            || [&self.user_table, &self.exchange_table].contains(&&self.client_directory.table_name)
            || [&self.user_table, &self.exchange_table].contains(&&self.audit_table)
        {
            return Err(Error::Invalid);
        }
        let mut apps = std::collections::HashSet::new();
        for app in &self.applications {
            app.binding().validate().map_err(|_| Error::Invalid)?;
            // Ours (crate::signup): a sign-up company with roles this app has, never Admin.
            if app.self_signup.as_ref().is_some_and(|s| !s.valid(app)) {
                return Err(Error::Invalid);
            }
            if !apps.insert(&app.id)
                || !app.login_branding.validate()
                || app.rp_name != app.login_branding.display_name
                || !email_valid(&app.sender_identity)
                || app.sender_identity.contains(['<', '>', '"', '\\'])
                || app.vendor.is_empty()
                || app.policy_store_id.is_empty()
                || app.callback_urls.is_empty()
            {
                return Err(Error::Invalid);
            }
            for previous in self
                .applications
                .iter()
                .filter(|other| other.id != app.id && other.client_id == app.client_id)
            {
                if previous.vendor != app.vendor
                    || previous.rp_id != app.rp_id
                    || previous.origins != app.origins
                    || previous.callback_urls != app.callback_urls
                    || previous.sender_identity != app.sender_identity
                    || previous.login_branding != app.login_branding
                {
                    return Err(Error::Invalid);
                }
            }
            for other in self
                .applications
                .iter()
                .filter(|other| other.client_id != app.client_id)
            {
                if other.vendor == app.vendor
                    || other.rp_id == app.rp_id
                    || other.rp_id.ends_with(&format!(".{}", app.rp_id))
                    || app.rp_id.ends_with(&format!(".{}", other.rp_id))
                    || other
                        .sender_identity
                        .eq_ignore_ascii_case(&app.sender_identity)
                {
                    return Err(Error::Invalid);
                }
            }
            for callback in &app.callback_urls {
                let u = url::Url::parse(callback).map_err(|_| Error::Invalid)?;
                if !app.origins.contains(&u.origin().ascii_serialization())
                    || !u.username().is_empty()
                    || u.password().is_some()
                {
                    return Err(Error::Invalid);
                }
            }
        }
        self.email.validate(&self.region, &self.origin.account_id)?;
        Ok(())
    }
    pub fn resolve_application(
        &self,
        id: Option<&str>,
        origin: &str,
    ) -> Result<Application, Error> {
        let candidates = self
            .applications
            .iter()
            .filter(|app| app.binding().allows_origin(origin))
            .collect::<Vec<_>>();
        let exact = candidates
            .iter()
            .filter(|app| app.origins.iter().any(|value| value == origin))
            .collect::<Vec<_>>();
        let group = if exact.is_empty() {
            candidates.clone()
        } else {
            exact.into_iter().map(|app| *app).collect::<Vec<_>>()
        };
        let clients = group
            .iter()
            .map(|app| app.client_id.as_str())
            .collect::<std::collections::HashSet<_>>();
        if clients.len() != 1 {
            return Err(Error::Forbidden);
        }
        let candidate = if let Some(id) = id {
            group
                .iter()
                .find(|app| app.id == id)
                .copied()
                .ok_or(Error::Forbidden)?
        } else {
            *group.first().ok_or(Error::Forbidden)?
        };
        let mut app = candidate.clone();
        if !app.origins.iter().any(|allowed| allowed == origin) {
            app.origins.push(origin.to_owned());
        }
        Ok(app)
    }
    /// Resolve the consumer's intended scope independently of the token, then
    /// require the verified token to carry that same application.
    pub fn resolve_consumer_application(
        &self,
        id: Option<&str>,
        origin: &str,
        selected_application: Option<&str>,
    ) -> Result<Application, Error> {
        let app = self.resolve_application(id, origin)?;
        if (id.is_none()
            && self
                .applications
                .iter()
                .filter(|other| other.client_id == app.client_id)
                .count()
                > 1)
            || selected_application != Some(app.id.as_str())
        {
            return Err(Error::Forbidden);
        }
        Ok(app)
    }
    pub fn load() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        // Ours (NOTICE.md item 7): our functions carry no environment, so the file sits where our deploy script puts it.
        let path =
            std::env::var("AUTH_CONFIG_FILE").unwrap_or_else(|_| DEFAULT_CONFIG_FILE.to_string());
        let bytes = std::fs::read(path)?;
        if bytes.len() > 65536 {
            return Err("Authentication configuration too large".into());
        }
        let c: Self = serde_json::from_slice(&bytes)?;
        c.validate()?;
        Ok(c)
    }
}
/// Where `deploy/05d-shared-auth-lambdas.sh` packs the configuration (beside `jwksPath`'s `config/jwks.json`).
pub const DEFAULT_CONFIG_FILE: &str = "/var/task/config/auth.json";
pub struct Runtime {
    pub config: Config,
    pub service: Service,
    pub(crate) oauth_signer: Option<crate::oauth::aws::KmsSigner>,
}
impl Runtime {
    pub async fn new(
        config: Config,
    ) -> Result<Arc<Self>, Box<dyn std::error::Error + Send + Sync>> {
        config.validate()?;
        let sdk = aws_config::defaults(aws_config::BehaviorVersion::latest())
            .region(aws_config::Region::new(config.region.clone()))
            .load()
            .await;
        let dynamo = aws_sdk_dynamodb::Client::new(&sdk);
        let secrets = aws_sdk_secretsmanager::Client::new(&sdk);
        let issuer = format!(
            "https://cognito-idp.{}.amazonaws.com/{}",
            config.region, config.pool_id
        );
        let keys = jwks(&std::fs::read(&config.jwks_path)?)?;
        let email: Arc<dyn crate::email::Sender> = match &config.email {
            crate::email::Config::Ses { region } => Arc::new(crate::ses::Sender {
                client: match region {
                    Some(region) => aws_sdk_ses::Client::from_conf(
                        aws_sdk_ses::config::Builder::from(&sdk)
                            .region(aws_config::Region::new(region.clone()))
                            .build(),
                    ),
                    None => aws_sdk_ses::Client::new(&sdk),
                },
            }),
            crate::email::Config::Mailgun {
                api_key_secret_arn,
                api_region,
            } => Arc::new(accounting_mailgun::Sender {
                secrets: secrets.clone(),
                http: accounting_mailgun::client()?,
                key_secret: api_key_secret_arn.clone(),
                endpoint: api_region.endpoint().into(),
            }),
        };
        let providers = AwsProviders {
            pool: config.pool_id.clone(),
            issuer,
            cognito: aws_sdk_cognitoidentityprovider::Client::new(&sdk),
            permissions: aws_sdk_verifiedpermissions::Client::new(&sdk),
            keys,
            directory: DynamoDb(dynamo.clone()),
            client_directory: config.client_directory.clone(),
            audit_table: config.audit_table.clone(),
            audit_metric_namespace: config.audit_metric_namespace.clone(),
            email,
            secrets,
        };
        let repository = Repository {
            store: DynamoDb(dynamo),
            users: config.user_table.clone(),
            exchanges: config.exchange_table.clone(),
            audit: config.audit_table.clone(),
            stake: config.stake_probes.clone(),
        };
        let settings = config.settings;
        let oauth_signer = config
            .oauth
            .as_ref()
            .map(|c| crate::oauth::aws::KmsSigner::new(aws_sdk_kms::Client::new(&sdk), c.clone()));
        Ok(Arc::new(Self {
            oauth_signer,
            config,
            service: Flows {
                repository,
                providers,
                settings,
            },
        }))
    }
    async fn origin_secret(&self) -> Result<zeroize::Zeroizing<String>, Error> {
        let r = self
            .service
            .providers
            .secrets
            .get_secret_value()
            .secret_id(&self.config.origin.origin_secret_arn)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        Ok(zeroize::Zeroizing::new(
            r.secret_string.ok_or(Error::Unavailable)?,
        ))
    }
    pub async fn authorizer(&self, event: Value) -> Result<Value, Error> {
        let r = serde_json::from_value(event).map_err(|_| Error::Invalid)?;
        let secret = self.origin_secret().await?;
        serde_json::to_value(origin::decide(&self.config.origin, &r, &secret))
            .map_err(|_| Error::Unavailable)
    }
    pub async fn http(&self, event: Value) -> Value {
        let parsed = serde_json::from_value::<HttpEvent>(event);
        let Ok(mut e) = parsed else {
            return response(Err(Error::Invalid), None);
        };
        if e.version != "2.0" {
            return response(Err(Error::Invalid), None);
        }
        // Browsers send no Origin on a same-origin GET. An app that serves /auth/* from its own domain (CloudFront)
        // therefore sends its GETs (/auth/destinations, /auth/profile, ...) without one. A GET changes nothing, still
        // needs its bearer token and still passes the policy check, so it takes the origin of the application it
        // names; every other method still needs the browser's Origin.
        if !e.headers.contains_key("origin")
            && matches!(e.request_context.http.method.as_str(), "GET" | "HEAD")
        {
            let named = e
                .headers
                .get("x-auth-application")
                .and_then(|id| self.config.applications.iter().find(|app| &app.id == id));
            if let Some(first) = named.and_then(|app| app.origins.first()) {
                e.headers.insert("origin".to_owned(), first.clone());
            }
        }
        // His bot sign-in (crate::oauth). It answers before the browser's Origin is asked for: a bot's token request has
        // none. The private CloudFront header is still required.
        if self
            .config
            .oauth
            .as_ref()
            .is_some_and(|c| crate::oauth::http::matches(&c.protocol, &e))
        {
            let secret = match self.origin_secret().await {
                Ok(v) => v,
                Err(_) => {
                    return crate::oauth::http::failure(
                        crate::oauth::OAuthError::Unavailable,
                        None,
                    );
                }
            };
            if !origin::header_matches(origin::single_header(&e.headers, "x-auth-origin"), &secret)
            {
                return crate::oauth::http::failure(crate::oauth::OAuthError::AccessDenied, None);
            }
            return self.oauth_http(&e).await;
        }
        let app_id = e.headers.get("x-auth-application");
        let origin = e.headers.get("origin");
        let Some(origin_value) = origin else {
            return response(Err(Error::Forbidden), None);
        };
        let resolved = match self
            .config
            .resolve_application(app_id.map(String::as_str), origin_value)
        {
            Ok(app) => app,
            Err(error) => return response(Err(error), None),
        };
        let app = &resolved;
        let origin = origin.map(String::as_str);
        if e.request_context.http.method == "OPTIONS" {
            return json!({"statusCode":204,"headers":{"access-control-allow-origin":origin,"access-control-allow-methods":"GET, POST, PUT, DELETE, OPTIONS","access-control-allow-headers":"authorization, content-type, x-auth-application","vary":"Origin","cache-control":"no-store"},"body":""});
        }
        let secret = match self.origin_secret().await {
            Ok(s) => s,
            Err(e) => return response(Err(e), origin),
        };
        if !origin::header_matches(e.headers.get("x-auth-origin").map(String::as_str), &secret) {
            return response(Err(Error::Forbidden), origin);
        }
        if e.raw_path == "/auth/brand" && e.request_context.http.method == "POST" {
            return response(
                Ok(
                    json!({"applicationId":app.id,"vendor":app.vendor,"apexDomain":app.rp_id,"loginBranding":app.login_branding}),
                ),
                origin,
            );
        }
        response(self.dispatch_portal(app, &e).await, origin)
    }
    async fn dispatch_portal(
        &self,
        brand: &Application,
        event: &HttpEvent,
    ) -> Result<Value, Error> {
        if matches!(
            event.raw_path.as_str(),
            "/auth/start"
                | "/auth/answer"
                | "/auth/refresh"
                | "/auth/store-exchange-code"
                | "/auth/token-exchange"
        ) || event.raw_path.starts_with("/auth/passkey/discover/")
            || !event.headers.contains_key("authorization")
        {
            return self
                .service
                .dispatch(brand, &self.config.applications, event, &instant())
                .await;
        }
        let claims = crate::http::authorized_claims(&self.service, brand, event)?;
        if event.raw_path == "/auth/sign-out" {
            return self
                .service
                .dispatch(brand, &self.config.applications, event, &instant())
                .await;
        }
        if event.raw_path == "/auth/validate-selection"
            && event.request_context.http.method == "POST"
        {
            let app = self.config.resolve_consumer_application(
                event.headers.get("x-auth-application").map(String::as_str),
                event.headers.get("origin").ok_or(Error::Forbidden)?,
                claims.selected_application.as_deref(),
            )?;
            return self
                .service
                .dispatch(&app, &self.config.applications, event, &instant())
                .await;
        }
        if event.raw_path.starts_with("/auth/applications/clients/") {
            let actor = self.config.resolve_consumer_application(
                event.headers.get("x-auth-application").map(String::as_str),
                event.headers.get("origin").ok_or(Error::Forbidden)?,
                claims.selected_application.as_deref(),
            )?;
            return self
                .service
                .dispatch(&actor, &self.config.applications, event, &instant())
                .await;
        }
        self.service.validate_selection(brand, &claims).await?;
        if matches!(
            event.raw_path.as_str(),
            "/auth/destinations" | "/auth/my-clients"
        ) && event.request_context.http.method == "GET"
        {
            return self
                .service
                .portal_destinations(&self.config.applications, brand, &claims)
                .await;
        }
        let target = if event.raw_path == "/auth/select-client"
            && event.request_context.http.method == "POST"
        {
            crate::http::body::<crate::http::Select>(event)?
                .application_id
                .or_else(|| claims.selected_application.clone())
        } else {
            claims.selected_application.clone()
        };
        let app = if let Some(id) = target {
            self.config
                .applications
                .iter()
                .find(|app| {
                    app.id == id && app.client_id == brand.client_id && app.vendor == brand.vendor
                })
                .ok_or(Error::Forbidden)?
        } else {
            let mut found = None;
            for app in self
                .config
                .applications
                .iter()
                .filter(|app| app.client_id == brand.client_id && app.vendor == brand.vendor)
            {
                if self
                    .service
                    .repository
                    .get::<Value>(
                        crate::workspace_records::Key::user(&claims.sub, format!("APP#{}", app.id)),
                        true,
                    )
                    .await?
                    .is_some()
                {
                    found = Some(app);
                    break;
                }
            }
            found.ok_or(Error::Forbidden)?
        };
        let mut resolved = app.clone();
        if let Some(origin) = event.headers.get("origin") {
            if !resolved.origins.contains(origin) {
                resolved.origins.push(origin.clone());
            }
        }
        self.service
            .dispatch(&resolved, &self.config.applications, event, &instant())
            .await
    }
    pub async fn trigger(&self, mut event: Value) -> Result<Value, Error> {
        if event["region"] != self.config.region || event["userPoolId"] != self.config.pool_id {
            return Err(Error::Forbidden);
        }
        let client = event["callerContext"]["clientId"]
            .as_str()
            .ok_or(Error::Invalid)?;
        let app = self
            .config
            .applications
            .iter()
            .find(|a| a.client_id == client)
            .ok_or(Error::Forbidden)?;
        if event["triggerSource"]
            .as_str()
            .is_some_and(|s| s.starts_with("TokenGeneration_"))
        {
            if event["triggerSource"] == "TokenGeneration_RefreshTokens"
                && event["request"]["clientMetadata"]["authSessionId"]
                    .as_str()
                    .is_none()
            {
                return Err(Error::Forbidden);
            }
            let sub = event["request"]["userAttributes"]["sub"]
                .as_str()
                .ok_or(Error::Invalid)?;
            self.service.profile(sub, &instant()).await?;
            let mut granted = Vec::new();
            for candidate in self.config.applications.iter().filter(|candidate| {
                candidate.client_id == app.client_id && candidate.vendor == app.vendor
            }) {
                if self
                    .service
                    .repository
                    .get::<Value>(
                        crate::workspace_records::Key::user(sub, format!("APP#{}", candidate.id)),
                        true,
                    )
                    .await?
                    .is_some()
                {
                    granted.push(candidate);
                }
            }
            if granted.is_empty() {
                return Err(Error::Forbidden);
            }
            let session = event["request"]["clientMetadata"]["authSessionId"].as_str();
            let selection = if let Some(session) = session {
                self.service
                    .repository
                    .get::<crate::workspace_records::Selection>(
                        crate::workspace_records::Key::selection(sub, &app.client_id, session),
                        true,
                    )
                    .await?
            } else {
                None
            };
            let selected = if let Some(selection) = selection {
                granted
                    .iter()
                    .copied()
                    .find(|candidate| candidate.id == selection.application_id)
                    .ok_or(Error::Forbidden)?
            } else {
                granted[0]
            };
            let claims = self
                .service
                .selection_claims(
                    selected,
                    sub,
                    &event["request"]["clientMetadata"],
                    &instant(),
                )
                .await?;
            let suppress = [
                "custom:switchId",
                "custom:applicationId",
                "custom:clientId",
                "custom:salesCompanyId",
                "custom:trustOrganizationId",
                "custom:authSessionId",
            ]
            .into_iter()
            .filter(|k| claims.get(*k).is_none())
            .collect::<Vec<_>>();
            event["response"] = json!({"claimsAndScopeOverrideDetails":{"accessTokenGeneration":{"claimsToAddOrOverride":claims,"claimsToSuppress":suppress,"scopesToAdd":[],"scopesToSuppress":[]},"idTokenGeneration":{"claimsToAddOrOverride":claims,"claimsToSuppress":suppress}}});
            return cognito_tokens::enforce(
                &cognito_tokens::PreTokenConfig {
                    region: self.config.region.clone(),
                    user_pool_id: self.config.pool_id.clone(),
                    allowed_client_ids: self
                        .config
                        .applications
                        .iter()
                        .map(|a| a.client_id.clone())
                        .collect::<std::collections::HashSet<_>>()
                        .into_iter()
                        .collect(),
                },
                event,
            )
            .map_err(|_| Error::Forbidden);
        }
        if event["version"] != "1" {
            return Err(Error::Invalid);
        }
        self.service.trigger(app, event, &instant()).await
    }
}
