//! Read-only consumer composition. No token issuer, Auth writer, mail secret or
//! native-token exchange is installed in a consuming MCP server.
use super::*;
use crate::{
    dynamodb::DynamoDb,
    flows::{Application, Error, Flows, Permission, Providers},
    workspace_store::Repository,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConsumerConfig {
    pub protocol: OAuthConfig,
    pub resource: String,
    pub native_application: Application,
    pub pool_id: String,
    pub region: String,
    pub user_table: String,
    pub exchange_table: String,
    pub audit_table: String,
}
pub struct ReadProviders {
    cognito: aws_sdk_cognitoidentityprovider::Client,
    permissions: aws_sdk_verifiedpermissions::Client,
    pool: String,
}
#[async_trait::async_trait]
impl Providers for ReadProviders {
    async fn username_for_sub(&self, sub: &str) -> Result<String, Error> {
        crate::providers::enabled_username(&self.cognito, &self.pool, sub).await
    }
    async fn authorize(&self, p: Permission) -> Result<bool, Error> {
        crate::providers::authorize_permission(&self.permissions, p).await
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
pub struct McpConsumer {
    config: McpConsumerConfig,
    verifier: TokenVerifier,
    flows: Flows<DynamoDb, ReadProviders>,
}
impl McpConsumer {
    pub fn new(
        config: McpConsumerConfig,
        jwks: &str,
        dynamo: aws_sdk_dynamodb::Client,
        cognito: aws_sdk_cognitoidentityprovider::Client,
        permissions: aws_sdk_verifiedpermissions::Client,
    ) -> Result<Self, OAuthError> {
        validate_config(&config.protocol)?;
        let resource = config
            .protocol
            .resources
            .iter()
            .find(|r| r.id == config.resource)
            .ok_or(OAuthError::InvalidRequest)?;
        if resource.application_id != config.native_application.id
            || config.native_application.binding().validate().is_err()
            || config.native_application.policy_store_id.is_empty()
            || !config.pool_id.starts_with(&format!("{}_", config.region))
            || config.user_table.is_empty()
            || config.exchange_table.is_empty()
            || config.audit_table.is_empty()
            || config.user_table == config.exchange_table
            || config.user_table == config.audit_table
            || config.exchange_table == config.audit_table
        {
            return Err(OAuthError::InvalidRequest);
        }
        let verifier = TokenVerifier::new(config.protocol.clone(), jwks)?;
        let flows = Flows {
            repository: Repository {
                store: DynamoDb(dynamo),
                users: config.user_table.clone(),
                exchanges: config.exchange_table.clone(),
                audit: config.audit_table.clone(),
                stake: vec![],
            },
            providers: ReadProviders {
                cognito,
                permissions,
                pool: config.pool_id.clone(),
            },
            settings: crate::settings::Settings::ruled(),
        };
        Ok(Self {
            config,
            verifier,
            flows,
        })
    }
    /// The caller must independently validate its actual provider/private-origin
    /// context before use. Identity success is never retained across requests.
    pub async fn verify(&self, token: &str) -> Result<ValidatedDelegation, OAuthError> {
        let now = crate::flows::instant().epoch_seconds;
        let token = self.verifier.verify(token, &self.config.resource, now)?;
        self.flows
            .validate_mcp_delegation(
                &self.config.protocol,
                &self.config.native_application,
                &token,
                now,
            )
            .await
    }
}
