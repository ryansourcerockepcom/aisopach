//! SDK seams seeded from Accounting auth/passwordless and origin-authorizer.
use crate::flows::*;
use async_trait::async_trait;
use aws_sdk_cognitoidentityprovider::{
    Client,
    types::{AuthFlowType, AuthenticationResultType, ChallengeNameType},
};
use aws_sdk_verifiedpermissions::types::{ActionIdentifier, EntitiesDefinition, EntityIdentifier};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

pub struct AwsProviders {
    pub pool: String,
    pub issuer: String,
    pub cognito: Client,
    pub permissions: aws_sdk_verifiedpermissions::Client,
    pub email: std::sync::Arc<dyn crate::email::Sender>,
    pub secrets: aws_sdk_secretsmanager::Client,
    pub keys: HashMap<String, DecodingKey>,
    pub directory: crate::dynamodb::DynamoDb,
    pub client_directory: crate::client_directory::ClientDirectory,
    pub audit_table: String,
    pub audit_metric_namespace: String,
}
fn directory_user(
    username: String,
    attributes: Vec<aws_sdk_cognitoidentityprovider::types::AttributeType>,
    enabled: bool,
    status: Option<aws_sdk_cognitoidentityprovider::types::UserStatusType>,
) -> crate::provisioning::DirectoryUser {
    use crate::provisioning::{DirectoryUser, UserStatus};
    DirectoryUser {
        username,
        attributes: attributes
            .into_iter()
            .filter_map(|a| a.value.map(|v| (a.name, v)))
            .collect(),
        enabled,
        status: match status.as_ref().map(|s| s.as_str()) {
            Some("FORCE_CHANGE_PASSWORD") => UserStatus::ForceChangePassword,
            Some("CONFIRMED") => UserStatus::Confirmed,
            _ => UserStatus::Other,
        },
    }
}
#[async_trait]
impl crate::provisioning::CognitoProvisioning for AwsProviders {
    async fn create(
        &self,
        i: &crate::provisioning::CreateOpaqueUser,
    ) -> Result<crate::provisioning::DirectoryUser, crate::provisioning::ProvisioningError> {
        use crate::provisioning::ProvisioningError as E;
        if i.user_pool_id != self.pool {
            return Err(E::Invalid);
        }
        let r = self
            .cognito
            .admin_create_user()
            .user_pool_id(&i.user_pool_id)
            .username(&i.username)
            .temporary_password(i.temporary_password())
            .message_action(aws_sdk_cognitoidentityprovider::types::MessageActionType::Suppress)
            .user_attributes(
                aws_sdk_cognitoidentityprovider::types::AttributeType::builder()
                    .name("email")
                    .value(&i.email)
                    .build()
                    .map_err(|_| E::Invalid)?,
            )
            .user_attributes(
                aws_sdk_cognitoidentityprovider::types::AttributeType::builder()
                    .name("email_verified")
                    .value("true")
                    .build()
                    .map_err(|_| E::Invalid)?,
            )
            .force_alias_creation(false)
            .send()
            .await
            .map_err(|e| {
                if e.as_service_error().is_some_and(|e| {
                    matches!(
                        e.meta().code(),
                        Some("UsernameExistsException" | "AliasExistsException")
                    )
                }) {
                    E::AlreadyExists
                } else {
                    E::Uncertain
                }
            })?;
        let u = r.user.ok_or(E::Uncertain)?;
        Ok(directory_user(
            u.username.ok_or(E::Uncertain)?,
            u.attributes.unwrap_or_default(),
            u.enabled,
            u.user_status,
        ))
    }
    async fn confirm(
        &self,
        i: &crate::provisioning::ConfirmOpaqueUser,
    ) -> Result<(), crate::provisioning::ProvisioningError> {
        use crate::provisioning::ProvisioningError as E;
        if i.user_pool_id != self.pool {
            return Err(E::Invalid);
        }
        self.cognito
            .admin_set_user_password()
            .user_pool_id(&i.user_pool_id)
            .username(&i.username)
            .password(i.password())
            .permanent(true)
            .send()
            .await
            .map_err(|_| E::Uncertain)?;
        Ok(())
    }
    async fn read(
        &self,
        pool: &str,
        username: &str,
    ) -> Result<crate::provisioning::DirectoryUser, crate::provisioning::ProvisioningError> {
        use crate::provisioning::ProvisioningError as E;
        if pool != self.pool {
            return Err(E::Invalid);
        }
        let r = self
            .cognito
            .admin_get_user()
            .user_pool_id(pool)
            .username(username)
            .send()
            .await
            .map_err(|_| E::Uncertain)?;
        Ok(directory_user(
            r.username,
            r.user_attributes.unwrap_or_default(),
            r.enabled,
            r.user_status,
        ))
    }
}
#[derive(Clone, Deserialize, Serialize)]
pub struct TokenClaims {
    #[serde(rename = "custom:switchId")]
    pub switch_id: Option<String>,
    #[serde(rename = "custom:applicationId")]
    pub selected_application: Option<String>,
    #[serde(rename = "custom:vendor")]
    pub vendor: String,
    pub iss: String,
    pub sub: String,
    pub exp: u64,
    pub iat: u64,
    pub token_use: String,
    pub client_id: Option<String>,
    pub aud: Option<String>,
    pub origin_jti: String,
    pub auth_time: Option<u64>,
    pub scope: Option<String>,
    pub username: Option<String>,
    #[serde(rename = "cognito:username")]
    pub cognito_username: Option<String>,
    #[serde(rename = "custom:clientId")]
    pub selected_client: Option<String>,
    #[serde(rename = "custom:authSessionId")]
    pub auth_session_id: Option<String>,
}
pub fn jwks(bytes: &[u8]) -> Result<HashMap<String, DecodingKey>, Error> {
    if bytes.len() > 65536 {
        return Err(Error::Invalid);
    }
    let jwks: Value = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
    let mut keys = HashMap::new();
    for k in jwks["keys"].as_array().ok_or(Error::Invalid)? {
        let get = |field: &str| k[field].as_str().ok_or(Error::Invalid);
        if k["kty"] != "RSA" || k["alg"] != "RS256" || k["use"] != "sig" {
            return Err(Error::Invalid);
        }
        let key =
            DecodingKey::from_rsa_components(get("n")?, get("e")?).map_err(|_| Error::Invalid)?;
        if keys.insert(get("kid")?.into(), key).is_some() {
            return Err(Error::Invalid);
        }
    }
    if keys.is_empty() {
        return Err(Error::Invalid);
    }
    Ok(keys)
}
impl AwsProviders {
    /// Accounting's verified RS256, issuer, client, time and login-lineage checks.
    pub fn token(
        &self,
        app: &Application,
        token: &str,
        purpose: &str,
        expired_allowed: bool,
    ) -> Result<TokenClaims, Error> {
        if token.len() > 16384 {
            return Err(Error::Unauthorized);
        }
        let header = decode_header(token).map_err(|_| Error::Unauthorized)?;
        if header.alg != Algorithm::RS256 {
            return Err(Error::Unauthorized);
        }
        let key = self
            .keys
            .get(&header.kid.ok_or(Error::Unauthorized)?)
            .ok_or(Error::Unauthorized)?;
        let mut v = Validation::new(Algorithm::RS256);
        v.leeway = 0;
        v.validate_exp = false;
        v.validate_nbf = true;
        v.set_issuer(&[self.issuer.as_str()]);
        v.set_required_spec_claims(&["iss", "sub", "exp", "iat"]);
        if purpose == "id" {
            v.set_audience(&[app.client_id.as_str()]);
        } else {
            v.validate_aud = false;
        }
        let c = decode::<TokenClaims>(token, key, &v)
            .map_err(|_| Error::Unauthorized)?
            .claims;
        let now = instant().epoch_seconds;
        if c.vendor != app.vendor
            || c.iss != self.issuer
            || c.token_use != purpose
            || (!expired_allowed && c.exp <= now)
            || c.exp <= c.iat
            || c.iat > now
            || c.auth_time.is_some_and(|t| t > c.iat)
            || c.origin_jti.is_empty()
            || uuid::Uuid::parse_str(&c.sub).is_err()
            || c.scope.as_ref().is_some_and(|s| {
                s.split_whitespace()
                    .any(|s| s == crate::cognito_tokens::SELF_ATTRIBUTE_SCOPE)
            })
            || (purpose == "id" && c.aud.as_deref() != Some(&app.client_id))
            || (purpose == "access"
                && (c.client_id.as_deref() != Some(&app.client_id) || c.aud.is_some()))
        {
            return Err(Error::Unauthorized);
        }
        Ok(c)
    }
    pub fn authenticated(&self, app: &Application, token: &str) -> Result<Claims, Error> {
        let c = self.token(app, token, "access", false)?;
        Ok(Claims {
            switch_id: c.switch_id,
            selected_application: c.selected_application,
            vendor: c.vendor,
            sub: c.sub,
            username: c.username.ok_or(Error::Unauthorized)?,
            client_id: app.client_id.clone(),
            origin_jti: c.origin_jti,
            selected_client: c.selected_client,
            auth_session_id: c.auth_session_id,
        })
    }
    fn result(
        &self,
        app: &Application,
        session: Option<String>,
        parameters: Option<HashMap<String, String>>,
        authentication: Option<AuthenticationResultType>,
        refresh: Option<&str>,
    ) -> Result<Value, Error> {
        if let Some(tokens) = authentication {
            if tokens.expires_in <= 0 {
                return Err(Error::Unavailable);
            }
            let access = tokens.access_token.ok_or(Error::Unavailable)?;
            let id = tokens.id_token.ok_or(Error::Unavailable)?;
            let a = self.token(app, &access, "access", false)?;
            let i = self.token(app, &id, "id", false)?;
            if a.sub != i.sub || a.origin_jti != i.origin_jti {
                return Err(Error::Unauthorized);
            }
            return Ok(
                json!({"tokens":{"accessToken":access,"idToken":id,"refreshToken":tokens.refresh_token.or_else(||refresh.map(str::to_owned)).ok_or(Error::Unavailable)?,"expiresIn":tokens.expires_in}}),
            );
        }
        let parameters = parameters.ok_or(Error::Unavailable)?;
        let kind = match parameters.get("challengeType").map(String::as_str) {
            Some("EMAIL_OTP") => "emailCode",
            Some("PASSKEY") => "passkey",
            // Ours (crate::signup): only our sign-up answers it.
            Some("TICKET") => "ticket",
            _ => return Err(Error::Unavailable),
        };
        let mut step =
            json!({"challenge":{"kind":kind,"session":session.ok_or(Error::Unavailable)?}});
        if kind == "emailCode" {
            step["challenge"]["email"] = parameters
                .get("email")
                .ok_or(Error::Unavailable)?
                .clone()
                .into();
        } else if kind == "passkey" {
            step["challenge"]["challengeId"] = parameters
                .get("challengeId")
                .ok_or(Error::Unavailable)?
                .clone()
                .into();
            step["challenge"]["options"] =
                serde_json::from_str(parameters.get("passkeyOptions").ok_or(Error::Unavailable)?)
                    .map_err(|_| Error::Unavailable)?;
        }
        Ok(step)
    }
}
#[async_trait]
impl Providers for AwsProviders {
    async fn create_user(&self, email: &str) -> Result<(String, String), Error> {
        let user = crate::provisioning::create_owned_user(
            self,
            &self.pool,
            &uuid::Uuid::new_v4().to_string(),
            email,
        )
        .await
        .map_err(|e| {
            if e == crate::provisioning::ProvisioningError::AlreadyExists {
                Error::Conflict
            } else {
                Error::Unavailable
            }
        })?;
        Ok((user.subject, user.username))
    }
    async fn update_email(&self, username: &str, email: &str) -> Result<(), Error> {
        use aws_sdk_cognitoidentityprovider::types::AttributeType;
        self.cognito
            .admin_update_user_attributes()
            .user_pool_id(&self.pool)
            .username(username)
            .user_attributes(
                AttributeType::builder()
                    .name("email")
                    .value(email)
                    .build()
                    .map_err(|_| Error::Invalid)?,
            )
            .user_attributes(
                AttributeType::builder()
                    .name("email_verified")
                    .value("true")
                    .build()
                    .map_err(|_| Error::Invalid)?,
            )
            .send()
            .await
            .map_err(|e| {
                if e.as_service_error().is_some_and(|e| {
                    matches!(
                        e.meta().code(),
                        Some("UsernameExistsException" | "AliasExistsException")
                    )
                }) {
                    Error::Conflict
                } else {
                    Error::Unavailable
                }
            })?;
        Ok(())
    }
    async fn email_owner(&self, email: &str) -> Result<Option<EmailOwner>, Error> {
        if !email_valid(email) || email.contains(['"', '\\']) {
            return Err(Error::Invalid);
        }
        let mut owners = Vec::new();
        let mut token = None;
        loop {
            let page = self
                .cognito
                .list_users()
                .user_pool_id(&self.pool)
                .filter(format!(
                    "email = {}",
                    serde_json::to_string(email).map_err(|_| Error::Invalid)?
                ))
                .limit(2)
                .set_pagination_token(token)
                .send()
                .await
                .map_err(|_| Error::Unavailable)?;
            for user in page.users() {
                let subject = user
                    .attributes()
                    .iter()
                    .find(|a| a.name() == "sub")
                    .and_then(|a| a.value())
                    .ok_or(Error::Unavailable)?;
                let username = user.username().ok_or(Error::Unavailable)?;
                if uuid::Uuid::parse_str(subject).is_err()
                    || uuid::Uuid::parse_str(username).is_err()
                {
                    return Err(Error::Conflict);
                }
                owners.push(EmailOwner {
                    subject: subject.into(),
                    username: username.into(),
                });
                if owners.len() > 1 {
                    return Err(Error::Conflict);
                }
            }
            token = page.pagination_token;
            if token.is_none() {
                break;
            }
        }
        let alias = match self
            .cognito
            .admin_get_user()
            .user_pool_id(&self.pool)
            .username(email)
            .send()
            .await
        {
            Ok(user) => Some(user),
            Err(error)
                if error
                    .as_service_error()
                    .is_some_and(|e| e.is_user_not_found_exception()) =>
            {
                None
            }
            Err(_) => return Err(Error::Unavailable),
        };
        match (owners.pop(), alias) {
            (None, None) => Ok(None),
            (Some(owner), Some(alias))
                if alias.username == owner.username
                    && alias.user_attributes().iter().any(|a| {
                        a.name() == "sub" && a.value() == Some(owner.subject.as_str())
                    })
                    && alias
                        .user_attributes()
                        .iter()
                        .any(|a| a.name() == "email" && a.value() == Some(email))
                    && alias
                        .user_attributes()
                        .iter()
                        .any(|a| a.name() == "email_verified" && a.value() == Some("true")) =>
            {
                Ok(Some(owner))
            }
            // An unverified owner, multiple native rows, stale lookup or disagreement
            // must never resolve an email to somebody else's login.
            _ => Err(Error::Conflict),
        }
    }
    async fn username_for_sub(&self, sub: &str) -> Result<String, Error> {
        let id = uuid::Uuid::parse_str(sub).map_err(|_| Error::Invalid)?;
        if id.to_string() != sub {
            return Err(Error::Invalid);
        }
        let response = self
            .cognito
            .list_users()
            .user_pool_id(&self.pool)
            .filter(format!("sub = \"{sub}\""))
            .limit(2)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        if response.users().len() != 1 {
            return Err(Error::Unavailable);
        }
        let u = &response.users()[0];
        let username = u.username().ok_or(Error::Unavailable)?;
        if !u.enabled()
            || u.user_status().is_none_or(|s| s.as_str() != "CONFIRMED")
            || uuid::Uuid::parse_str(username).is_err()
            || u.attributes()
                .iter()
                .any(|a| !["sub", "email", "email_verified"].contains(&a.name()))
        {
            return Err(Error::Forbidden);
        }
        Ok(username.into())
    }
    async fn send_code(
        &self,
        app: &Application,
        email: &str,
        code: &str,
        purpose: &str,
        expiry: u64,
    ) -> Result<(), Error> {
        self.email
            .send(&crate::email::verification(
                app, email, code, purpose, expiry,
            )?)
            .await
    }
    async fn authorize(&self, p: Permission) -> Result<bool, Error> {
        authorize_permission(&self.permissions, p).await
    }
    async fn initiate(&self, app: &Application, username: &str) -> Result<Value, Error> {
        let r = self
            .cognito
            .initiate_auth()
            .client_id(&app.client_id)
            .auth_flow(AuthFlowType::CustomAuth)
            .auth_parameters("USERNAME", username)
            .send()
            .await
            .map_err(|e| match e.as_service_error() {
                Some(e) if e.is_not_authorized_exception() => Error::Unauthorized,
                Some(e) if e.is_user_lambda_validation_exception() => Error::Forbidden,
                Some(e) if e.is_too_many_requests_exception() => Error::RateLimited,
                _ => Error::Unavailable,
            })?;
        self.result(
            app,
            r.session,
            r.challenge_parameters,
            r.authentication_result,
            None,
        )
    }
    async fn answer(
        &self,
        app: &Application,
        username: &str,
        session: &str,
        answer: &str,
        metadata: Value,
    ) -> Result<Value, Error> {
        let metadata: Option<HashMap<String, String>> = if metadata.is_null() {
            None
        } else {
            Some(serde_json::from_value(metadata).map_err(|_| Error::Invalid)?)
        };
        let r = self
            .cognito
            .respond_to_auth_challenge()
            .client_id(&app.client_id)
            .challenge_name(ChallengeNameType::CustomChallenge)
            .session(session)
            .challenge_responses("USERNAME", username)
            .challenge_responses("ANSWER", answer)
            .set_client_metadata(metadata)
            .send()
            .await
            .map_err(|e| {
                e.as_service_error()
                    .map(challenge_error)
                    .unwrap_or(Error::Unavailable)
            })?;
        self.result(
            app,
            r.session,
            r.challenge_parameters,
            r.authentication_result,
            None,
        )
    }
    async fn refresh(
        &self,
        app: &Application,
        refresh: &str,
        session: &str,
        required: bool,
    ) -> Result<Value, Error> {
        let r = self
            .cognito
            .get_tokens_from_refresh_token()
            .client_id(&app.client_id)
            .refresh_token(refresh)
            .client_metadata("authSessionId", session)
            .client_metadata(
                "authSelectionRequired",
                if required { "true" } else { "false" },
            )
            .send()
            .await
            .map_err(|e| match e.as_service_error() {
                Some(e) if e.is_not_authorized_exception() => Error::Unauthorized,
                Some(e) if e.is_user_lambda_validation_exception() => Error::Forbidden,
                Some(e) if e.is_too_many_requests_exception() => Error::RateLimited,
                _ => Error::Unavailable,
            })?;
        self.result(app, None, None, r.authentication_result, Some(refresh))
    }
    async fn sign_out(&self, username: &str) -> Result<(), Error> {
        self.cognito
            .admin_user_global_sign_out()
            .user_pool_id(&self.pool)
            .username(username)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        Ok(())
    }
    async fn client_eligible(&self, app: &Application, client: &str) -> Result<bool, Error> {
        self.client_directory
            .eligible(&self.directory, client, &app.client_directory_conditions)
            .await
    }
    async fn client_name(&self, id: &str) -> Result<String, Error> {
        self.client_directory.read_name(&self.directory, id).await
    }

    async fn audit(&self, row: Value) -> Result<(), Error> {
        use crate::workspace_store::{DocumentStore, Operation};
        let identity = matches!(row["action"].as_str(), Some("LOGIN" | "LOGIN_FAILED"));
        let result = self
            .directory
            .execute(
                Operation::Put,
                json!({"TableName":self.audit_table,"Item":row}),
            )
            .await;
        if identity {
            println!(
                "{}",
                crate::audit::metrics(
                    &self.audit_metric_namespace,
                    if result.is_ok() { 1 } else { 0 },
                    if result.is_err() { 1 } else { 0 },
                    chrono::Utc::now().timestamp_millis()
                )
            );
        }
        result?;
        Ok(())
    }
}

fn challenge_error(
    error:&aws_sdk_cognitoidentityprovider::operation::respond_to_auth_challenge::RespondToAuthChallengeError,
) -> Error {
    if error.is_not_authorized_exception()
        || error.is_expired_code_exception()
        || error.is_code_mismatch_exception()
    {
        Error::Reply(
            400,
            "The sign-in challenge is invalid or expired. Request a new code or start sign-in again.",
        )
    } else if error.is_invalid_parameter_exception() {
        Error::Invalid
    } else if error.is_user_lambda_validation_exception() {
        Error::Forbidden
    } else if error.is_too_many_requests_exception() {
        Error::RateLimited
    } else {
        Error::Unavailable
    }
}
pub(crate) async fn enabled_username(
    cognito: &Client,
    pool: &str,
    sub: &str,
) -> Result<String, Error> {
    let id = uuid::Uuid::parse_str(sub).map_err(|_| Error::Invalid)?;
    if id.to_string() != sub {
        return Err(Error::Invalid);
    }
    // AdminGetUser accepts the sub of a local user. ListUsers is eventually consistent.
    let user = cognito
        .admin_get_user()
        .user_pool_id(pool)
        .username(sub)
        .send()
        .await
        .map_err(|e| {
            if e.as_service_error()
                .is_some_and(|e| e.is_user_not_found_exception())
            {
                Error::NotFound
            } else {
                Error::Unavailable
            }
        })?;
    let username = user.username();
    let attributes = user.user_attributes();
    let mut subjects = attributes.iter().filter(|a| a.name() == "sub");
    if !user.enabled()
        || user.user_status().is_none_or(|s| s.as_str() != "CONFIRMED")
        || uuid::Uuid::parse_str(username).is_err()
        || subjects.next().and_then(|a| a.value()) != Some(sub)
        || subjects.next().is_some()
        || attributes
            .iter()
            .any(|a| !["sub", "email", "email_verified"].contains(&a.name()))
    {
        return Err(Error::Forbidden);
    }
    Ok(username.into())
}

pub(crate) async fn authorize_permission(
    permissions: &aws_sdk_verifiedpermissions::Client,
    p: Permission,
) -> Result<bool, Error> {
    let user = json!({"type":"Authentication::User","id":p.user_id});
    let resource = json!({"type":"Authentication::Resource","id":format!("{}:{}:{}",p.application_id,p.client_id,p.subject_id)});
    let entities = json!([
        {"uid":user,"attrs":{"enabled":true,"userId":p.user_id,"appId":p.application_id,"clientId":p.client_id,"roles":p.roles},"parents":[]},
        {"uid":resource,"attrs":{"appId":p.application_id,"clientId":p.client_id,"subjectId":p.subject_id},"parents":[]}
    ]);
    let principal = EntityIdentifier::builder()
        .entity_type("Authentication::User")
        .entity_id(&p.user_id)
        .build()
        .map_err(|_| Error::Invalid)?;
    let resource = EntityIdentifier::builder()
        .entity_type("Authentication::Resource")
        .entity_id(resource["id"].as_str().ok_or(Error::Invalid)?)
        .build()
        .map_err(|_| Error::Invalid)?;
    let action = ActionIdentifier::builder()
        .action_type("Authentication::Action")
        .action_id(&p.action)
        .build()
        .map_err(|_| Error::Invalid)?;
    let result = permissions
        .is_authorized()
        .policy_store_id(&p.policy_store_id)
        .principal(principal)
        .resource(resource)
        .action(action)
        .entities(EntitiesDefinition::CedarJson(entities.to_string()))
        .send()
        .await
        .map_err(|_| Error::Unavailable)?;
    if !result.errors().is_empty() {
        return Err(Error::Unavailable);
    }
    Ok(result.decision().as_str() == "ALLOW")
}

#[cfg(test)]
mod challenge_tests {
    use super::*;
    #[test]
    fn expired_cognito_sign_in_sessions_return_challenge_rejection_instead_of_access_token_unauthorized()
     {
        use aws_sdk_cognitoidentityprovider::operation::respond_to_auth_challenge::RespondToAuthChallengeError as E;
        use aws_sdk_cognitoidentityprovider::types::error::{
            CodeMismatchException, ExpiredCodeException, NotAuthorizedException,
        };
        for error in [
            E::NotAuthorizedException(NotAuthorizedException::builder().build()),
            E::ExpiredCodeException(ExpiredCodeException::builder().build()),
            E::CodeMismatchException(CodeMismatchException::builder().build()),
        ] {
            assert!(matches!(challenge_error(&error), Error::Reply(400, _)));
        }
    }
}

#[cfg(test)]
mod liveness_tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn cognito_liveness_checks_the_requested_subject_and_current_enabled_status() {
        const POOL: &str = "us-east-2_Synthetic";
        const SUB: &str = "00000000-0000-4000-8000-000000000012";
        const USERNAME: &str = "00000000-0000-4000-8000-000000000034";

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for (enabled, subject) in [(true, SUB), (false, SUB), (true, USERNAME)] {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(stream);
                let mut headers = String::new();
                loop {
                    let start = headers.len();
                    assert!(stream.read_line(&mut headers).await.unwrap() > 0);
                    if &headers[start..] == "\r\n" {
                        break;
                    }
                }
                let headers = headers.to_ascii_lowercase();
                assert!(
                    headers.contains(
                        "x-amz-target: awscognitoidentityproviderservice.admingetuser\r\n"
                    )
                );
                let length = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                let mut request = vec![0; length];
                stream.read_exact(&mut request).await.unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(&request).unwrap(),
                    json!({"UserPoolId": POOL, "Username": SUB})
                );
                let body = json!({
                    "Username": USERNAME, "Enabled": enabled, "UserStatus": "CONFIRMED",
                    "UserAttributes": [{"Name": "sub", "Value": subject}]
                })
                .to_string();
                stream.get_mut().write_all(format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/x-amz-json-1.1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                ).as_bytes()).await.unwrap();
            }
        });
        let client = Client::from_conf(
            aws_sdk_cognitoidentityprovider::config::Builder::new()
                .behavior_version(
                    aws_sdk_cognitoidentityprovider::config::BehaviorVersion::latest(),
                )
                .region(aws_sdk_cognitoidentityprovider::config::Region::new(
                    "us-east-2",
                ))
                .credentials_provider(aws_sdk_cognitoidentityprovider::config::Credentials::new(
                    "synthetic",
                    "synthetic",
                    None,
                    None,
                    "local-cognito-check",
                ))
                .endpoint_url(endpoint)
                .build(),
        );
        assert_eq!(
            enabled_username(&client, POOL, SUB).await.unwrap(),
            USERNAME
        );
        for _ in 0..2 {
            assert!(matches!(
                enabled_username(&client, POOL, SUB).await,
                Err(Error::Forbidden)
            ));
        }
        server.await.unwrap();
    }
}
