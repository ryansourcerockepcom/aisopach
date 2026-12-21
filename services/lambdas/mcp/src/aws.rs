//! The AWS side: the sign-in module's consumer, Cedar in Verified Permissions, and the person's saved projects.

use std::sync::Arc;
use std::time::{Duration, Instant};

use api::aws::{Dynamo, S3};
use api::myprojects::{PROJECT_MAX_BYTES, Saved};
use api::{Caller, Objects};
use authentication_core::flows::Application;
use authentication_core::oauth::consumer::{McpConsumer, McpConsumerConfig};
use authentication_core::oauth::{OAuthConfig, OAuthError};
use aws_sdk_verifiedpermissions::types::{
    ActionIdentifier, AttributeValue, ContextDefinition, EntitiesDefinition, EntityIdentifier,
};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{Action, AuthFail, Books, Bot, Config, Gate, permission_entities};

/// What this function reads of the sign-in module's own configuration (07-auth-stack.sh writes it).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignIn {
    region: String,
    pool_id: String,
    user_table: String,
    exchange_table: String,
    audit_table: String,
    applications: Vec<Application>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OAuth {
    protocol: OAuthConfig,
}

/// How long the issuer's public keys are used before they are read again, so a retired key stops working.
const KEYS_LAST: Duration = Duration::from_secs(240);

pub struct SignInGate {
    consumer: McpConsumerConfig,
    dynamo: aws_sdk_dynamodb::Client,
    cognito: aws_sdk_cognitoidentityprovider::Client,
    permissions: aws_sdk_verifiedpermissions::Client,
    http: reqwest::Client,
    ready: Mutex<Option<(Instant, Arc<McpConsumer>)>>,
}

async fn parameter(ssm: &aws_sdk_ssm::Client, name: &str) -> Result<String, String> {
    ssm.get_parameter()
        .name(name)
        .send()
        .await
        .map_err(|e| format!("ssm {name}: {e}"))?
        .parameter
        .and_then(|p| p.value)
        .ok_or(format!("ssm {name} is empty"))
}

/// This server's settings and its gate, from the parameters the deploy scripts wrote.
pub async fn load(sdk: &aws_config::SdkConfig) -> Result<(Config, SignInGate), String> {
    let env = |k: &str| std::env::var(k).map_err(|_| format!("{k} is not set"));
    let ssm = aws_sdk_ssm::Client::new(sdk);
    let sign_in: SignIn =
        serde_json::from_str(&parameter(&ssm, &env("AIS_AUTH_RUNTIME_PARAM")?).await?)
            .map_err(|e| format!("sign-in configuration: {e}"))?;
    let oauth: OAuth = serde_json::from_str(&parameter(&ssm, &env("AIS_AUTH_OAUTH_PARAM")?).await?)
        .map_err(|e| format!("bot sign-in configuration: {e}"))?;
    let resource = env("AIS_MCP_RESOURCE")?;
    let of = oauth
        .protocol
        .resources
        .iter()
        .find(|r| r.id == resource)
        .ok_or("the bot sign-in configuration does not name this server")?;
    let native = sign_in
        .applications
        .iter()
        .find(|a| a.id == of.application_id)
        .ok_or("the bot sign-in configuration names no application")?;
    let cfg = Config {
        resource: resource.clone(),
        issuer: oauth.protocol.issuer.clone(),
        allowed_origins: native.origins.clone(),
    };
    let gate = SignInGate {
        consumer: McpConsumerConfig {
            resource,
            native_application: native.clone(),
            protocol: oauth.protocol,
            pool_id: sign_in.pool_id,
            region: sign_in.region,
            user_table: sign_in.user_table,
            exchange_table: sign_in.exchange_table,
            audit_table: sign_in.audit_table,
        },
        dynamo: aws_sdk_dynamodb::Client::new(sdk),
        cognito: aws_sdk_cognitoidentityprovider::Client::new(sdk),
        permissions: aws_sdk_verifiedpermissions::Client::new(sdk),
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .map_err(|e| e.to_string())?,
        ready: Mutex::new(None),
    };
    Ok((cfg, gate))
}

impl SignInGate {
    async fn consumer(&self) -> Result<Arc<McpConsumer>, String> {
        let mut ready = self.ready.lock().await;
        if let Some((at, c)) = ready.as_ref()
            && at.elapsed() < KEYS_LAST
        {
            return Ok(c.clone());
        }
        let url = format!("{}/jwks", self.consumer.protocol.issuer);
        let keys = self
            .http
            .get(&url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| format!("{url}: {e}"))?
            .text()
            .await
            .map_err(|e| format!("{url}: {e}"))?;
        let c = Arc::new(
            McpConsumer::new(
                self.consumer.clone(),
                &keys,
                self.dynamo.clone(),
                self.cognito.clone(),
                self.permissions.clone(),
            )
            .map_err(|e| format!("bot sign-in: {}", e.code()))?,
        );
        *ready = Some((Instant::now(), c.clone()));
        Ok(c)
    }
}

impl Gate for SignInGate {
    async fn check(&self, token: &str) -> Result<Bot, AuthFail> {
        let consumer = self.consumer().await.map_err(AuthFail::Unavailable)?;
        match consumer.verify(token).await {
            Ok(d) => Ok(Bot {
                user_id: d.subject,
                company: d.business_id,
                roles: d.roles,
                client: d.oauth_client_id,
                scopes: d.scopes,
            }),
            Err(e @ (OAuthError::Unavailable | OAuthError::RateLimited | OAuthError::Conflict)) => {
                Err(AuthFail::Unavailable(e.code().into()))
            }
            Err(_) => Err(AuthFail::Token),
        }
    }

    async fn permit(&self, bot: &Bot, action: Action, licensed: bool) -> Result<bool, String> {
        let app = &self.consumer.native_application;
        let entity = |kind: &str, id: &str| {
            EntityIdentifier::builder()
                .entity_type(format!("Authentication::{kind}"))
                .entity_id(id)
                .build()
                .map_err(|e| e.to_string())
        };
        let (resource, entities) = permission_entities(&app.id, bot);
        let context = [
            (
                "bot".to_string(),
                AttributeValue::String(bot.client.clone()),
            ),
            (
                "scopes".to_string(),
                AttributeValue::Set(
                    bot.scopes
                        .iter()
                        .map(|s| AttributeValue::String(s.clone()))
                        .collect(),
                ),
            ),
            ("licensed".to_string(), AttributeValue::Boolean(licensed)),
        ];
        let out = self
            .permissions
            .is_authorized()
            .policy_store_id(&app.policy_store_id)
            .principal(entity("User", &bot.user_id)?)
            .action(
                ActionIdentifier::builder()
                    .action_type("Authentication::Action")
                    .action_id(action.id())
                    .build()
                    .map_err(|e| e.to_string())?,
            )
            .resource(entity("Resource", &resource)?)
            .context(ContextDefinition::ContextMap(context.into()))
            .entities(EntitiesDefinition::CedarJson(entities.to_string()))
            .send()
            .await
            .map_err(|e| format!("permission check: {e}"))?;
        if !out.errors().is_empty() {
            return Err("permission check: a policy could not be evaluated".into());
        }
        Ok(out.decision().as_str() == "ALLOW")
    }
}

pub struct Saves {
    pub cfg: api::Config,
    pub store: Dynamo,
    pub objects: S3,
}
impl Books for Saves {
    async fn licence(&self, bot: &Bot) -> Result<Result<(), String>, String> {
        let caller: Caller = api::caller_from(
            &self.cfg,
            &bot.user_id,
            Some(&self.cfg.application_id),
            Some(&bot.company),
            None,
        )
        .ok_or("no caller for this bot")?;
        let today = time::OffsetDateTime::now_utc().date().to_string();
        Ok(api::routes::entitlement(
            &self.cfg,
            &self.store,
            &caller,
            &today,
            account::Product::Reserves,
        )
        .await?
        .map_err(|r| r.message))
    }
    async fn projects(&self, user: &str) -> Result<Vec<Saved>, String> {
        api::myprojects::list(&self.store, user).await
    }
    async fn book(&self, saved: &Saved) -> Result<Value, String> {
        let bytes = self
            .objects
            .get(&saved.key, PROJECT_MAX_BYTES)
            .await?
            .ok_or(format!("{} is missing", saved.key))?;
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", saved.key))
    }
}
