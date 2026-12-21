use super::*;
use super::{
    guard::{GrantState, app_for},
    protocol::*,
    storage::*,
};
use crate::{
    flows::{Application, Claims, Flows, Providers},
    workspace_records::Key,
    workspace_store::DocumentStore,
};
use async_trait::async_trait;
use serde_json::{Value, json};

#[async_trait]
pub trait TokenSigner: Send + Sync {
    /// A separate OAuth signing key; never the consumer's financial signer.
    async fn sign_access(&self, claims: &AccessClaims) -> Result<String, OAuthError>;
}
pub struct OAuthService<'a, S, P, T> {
    pub flows: &'a Flows<S, P>,
    pub config: &'a OAuthConfig,
    pub applications: &'a [Application],
    pub signer: &'a T,
}
struct ConsentState {
    request: AuthorizationRecord,
    digest: String,
    business: String,
    scopes: Vec<String>,
    fences: Vec<Value>,
    expiry: u64,
}
fn native_error(e: crate::flows::Error) -> OAuthError {
    match e {
        crate::flows::Error::Unavailable => OAuthError::Unavailable,
        _ => OAuthError::AccessDenied,
    }
}
impl<S: DocumentStore, P: Providers, T: TokenSigner> OAuthService<'_, S, P, T> {
    fn storage(&self) -> Storage<'_, S> {
        Storage {
            repo: &self.flows.repository,
        }
    }
    pub async fn begin_authorization(
        &self,
        r: AuthorizationRequest,
        source_ip: &str,
        now: u64,
    ) -> Result<AuthorizationStart, OAuthError> {
        validate_authorization(self.config, &r)?;
        let ip: std::net::IpAddr = source_ip.parse().map_err(|_| OAuthError::InvalidRequest)?;
        let rate_key = digest(&("oauth-authorization-rate-v1", &r.client_id, ip.to_string()))?;
        self.flows.repository.store.execute(crate::workspace_store::Operation::Update,json!({"TableName":self.flows.repository.users,
            "Key":{"pk":format!("OAUTH_RATE#{rate_key}"),"sk":format!("MINUTE#{}",now/60)},
            "UpdateExpression":"SET #n = if_not_exists(#n, :zero) + :one, #ttl = :ttl",
            "ConditionExpression":"attribute_not_exists(#n) OR #n < :maximum",
            "ExpressionAttributeNames":{"#n":"count","#ttl":"ttl"},"ExpressionAttributeValues":{":zero":0,":one":1,":maximum":30,":ttl":now/60*60+120}})).await
            .map_err(|e|if e==crate::workspace_store::StoreError::Conflict{OAuthError::RateLimited}else{OAuthError::Unavailable})?;
        let request_id = secret();
        let record = AuthorizationRecord {
            code: secret_key("REQUEST", &request_id)?,
            format_version: 1,
            record_kind: "oauthAuthorizationRequestV1".into(),
            request: r,
            consumed: false,
            created_at: now,
            ttl: now.checked_add(600).ok_or(OAuthError::Unavailable)?,
        };
        self.storage()
            .transact(vec![append(
                &self.flows.repository.exchanges,
                encode(&record)?,
                "code",
            )])
            .await?;
        let mut url =
            url::Url::parse(&self.config.consent_uri).map_err(|_| OAuthError::Unavailable)?;
        url.query_pairs_mut()
            .append_pair("oauthRequest", &request_id);
        Ok(AuthorizationStart {
            request_id,
            consent_uri: url.into(),
        })
    }
    async fn consent_state(
        &self,
        app: &Application,
        claims: &Claims,
        request_id: &str,
        now: u64,
    ) -> Result<ConsentState, OAuthError> {
        let request = self.storage().authorization(request_id, now).await?;
        if request.created_at > now || request.ttl.checked_sub(request.created_at) != Some(600) {
            return Err(OAuthError::Unavailable);
        }
        let (client, resource, scopes) = validate_authorization(self.config, &request.request)?;
        if resource.application_id != app.id {
            return Err(OAuthError::AccessDenied);
        }
        self.flows
            .validate_consumer_selection(app, claims)
            .await
            .map_err(native_error)?;
        let business = claims
            .selected_client
            .clone()
            .ok_or(OAuthError::AccessDenied)?;
        let (_, mut fences) = self.flows.oauth_user(app, &claims.sub, &business).await?;
        let session = claims
            .auth_session_id
            .as_deref()
            .ok_or(OAuthError::AccessDenied)?;
        let key = Key::selection(&claims.sub, &app.client_id, session);
        let selection: Value = self
            .flows
            .repository
            .get(key.clone(), true)
            .await?
            .ok_or(OAuthError::AccessDenied)?;
        // The ordinary native guard checked this selection. Fence the exact same
        // generation across the consent transaction, without inventing a session.
        if selection["switchId"].as_str() != claims.switch_id.as_deref()
            || selection["companyId"] != business
            || selection["applicationId"] != app.id
        {
            return Err(OAuthError::AccessDenied);
        }
        fences.push(observed(&self.flows.repository.users, &key, &selection)?);
        let client_config_hash = digest(client)?;
        if !client.allows_business(&business) {
            let mut consumed = request.clone();
            consumed.consumed = true;
            fences.push(replace(
                &self.flows.repository.exchanges,
                json!({"code":request.code}),
                &request,
                &consumed,
            )?);
            let image = json!({"oauthClientId":client.id,"applicationId":app.id,"businessId":business,
                "requestedScopes":scope_words(&request.request.scope)?,"grantedScopes":[],
                "clientConfigHash":client_config_hash,"outcome":"refused_business_not_allowed","reason":"business_not_allowed"});
            fences.push(self.storage().audit(
                "OAuthConsentRefused",
                &request.code,
                &claims.sub,
                &business,
                now,
                image,
            )?);
            self.storage().transact(fences).await?;
            let mut redirect = url::Url::parse(&request.request.redirect_uri)
                .map_err(|_| OAuthError::Unavailable)?;
            redirect
                .query_pairs_mut()
                .append_pair("error", "access_denied")
                .append_pair("state", &request.request.state)
                .append_pair("iss", &self.config.issuer);
            return Err(OAuthError::BusinessNotAllowed {
                redirect_uri: redirect.into(),
            });
        }
        let digest = digest(&(
            "auth-oauth-consent-v1",
            &request,
            &claims.sub,
            &business,
            &claims.switch_id,
            &client_config_hash,
            &scopes,
            &fences,
        ))?;
        let expiry = request
            .created_at
            .checked_add(self.config.refresh_token_lifetime_seconds)
            .ok_or(OAuthError::Unavailable)?;
        if expiry <= now {
            return Err(OAuthError::InvalidRequest);
        }
        Ok(ConsentState {
            request,
            digest,
            business,
            scopes,
            fences,
            expiry,
        })
    }
    pub async fn consent_view(
        &self,
        app: &Application,
        claims: &Claims,
        request_id: &str,
        now: u64,
    ) -> Result<ConsentView, OAuthError> {
        let state = self.consent_state(app, claims, request_id, now).await?;
        let (client, resource, _) = validate_authorization(self.config, &state.request.request)?;
        let name = self
            .flows
            .providers
            .client_name(&state.business)
            .await
            .map_err(native_error)?;
        if name.trim().is_empty() {
            return Err(OAuthError::Unavailable);
        }
        Ok(ConsentView {
            format_version: 1,
            request_id: request_id.into(),
            context_digest: state.digest,
            client_name: client.display_name.clone(),
            resource: resource.id.clone(),
            application_id: app.id.clone(),
            business_id: state.business,
            business_name: name,
            scopes: resource
                .scopes
                .iter()
                .filter(|s| state.scopes.contains(&s.value))
                .cloned()
                .collect(),
            connection_expires_at: state.expiry,
        })
    }
    pub async fn decide_consent(
        &self,
        app: &Application,
        claims: &Claims,
        v: ConsentDecision,
        now: u64,
    ) -> Result<ConsentOutcome, OAuthError> {
        let state = self.consent_state(app, claims, &v.request_id, now).await?;
        if state.digest != v.context_digest || state.business != v.business_id {
            return Err(OAuthError::Conflict);
        }
        let mut consumed = state.request.clone();
        consumed.consumed = true;
        let mut writes = state.fences;
        writes.push(replace(
            &self.flows.repository.exchanges,
            json!({"code":state.request.code}),
            &state.request,
            &consumed,
        )?);
        let r = &state.request.request;
        let (client, _, _) = validate_authorization(self.config, r)?;
        let mut redirect = url::Url::parse(&r.redirect_uri).map_err(|_| OAuthError::Unavailable)?;
        let connection_id = if v.approve {
            let connection_id = uuid::Uuid::new_v4().to_string();
            let code = secret();
            let grant = Delegation {
                business_restriction: client.allowed_business_ids.clone(),
                key: grant_key(&claims.sub, &connection_id),
                format_version: 1,
                id: connection_id.clone(),
                subject: claims.sub.clone(),
                oauth_client_id: r.client_id.clone(),
                cognito_client_id: app.client_id.clone(),
                application_id: app.id.clone(),
                business_id: state.business,
                vendor: app.vendor.clone(),
                resource: r.resource.clone(),
                scopes: state.scopes,
                active: true,
                authorization_revision: 1,
                refresh_generation: 0,
                created_at: now,
                expires_at: state.expiry,
            };
            let code_row = CodeRecord {
                code: secret_key("CODE", &code)?,
                format_version: 1,
                record_kind: "oauthAuthorizationCodeV1".into(),
                subject: claims.sub.clone(),
                connection_id: connection_id.clone(),
                oauth_client_id: r.client_id.clone(),
                resource: r.resource.clone(),
                redirect_uri: r.redirect_uri.clone(),
                challenge: r.code_challenge.clone(),
                used: false,
                ttl: now.checked_add(60).ok_or(OAuthError::Unavailable)?,
            };
            writes.push(append(&self.flows.repository.users, encode(&grant)?, "pk"));
            writes.push(append(
                &self.flows.repository.exchanges,
                encode(&code_row)?,
                "code",
            ));
            let mut audit = self
                .storage()
                .event("OAuthConnectionApproved", &grant, now)?;
            if client.narrow_requested_scopes || client.allowed_business_ids.is_some() {
                let image = &mut audit["Put"]["Item"]["newImage"];
                image["requestedScopes"] = json!(scope_words(&r.scope)?);
                image["grantedScopes"] = json!(grant.scopes);
                image["clientConfigHash"] = json!(digest(client)?);
                image["outcome"] = json!("approved");
                image["businessRestriction"] = json!(grant.business_restriction);
            }
            writes.push(audit);
            redirect.query_pairs_mut().append_pair("code", &code);
            Some(connection_id)
        } else {
            if client.narrow_requested_scopes || client.allowed_business_ids.is_some() {
                writes.push(self.storage().audit("OAuthConsentRefused", &state.request.code, &claims.sub,
                    &state.business, now, json!({"oauthClientId":client.id,"businessId":state.business,
                    "requestedScopes":scope_words(&r.scope)?,"grantedScopes":[],"clientConfigHash":digest(client)?,
                    "outcome":"denied_by_user"}))?);
            }
            redirect
                .query_pairs_mut()
                .append_pair("error", "access_denied");
            None
        };
        redirect
            .query_pairs_mut()
            .append_pair("state", &r.state)
            .append_pair("iss", &self.config.issuer);
        self.storage().transact(writes).await?;
        Ok(ConsentOutcome {
            redirect_uri: redirect.into(),
            connection_id,
        })
    }
    pub async fn token(&self, r: TokenRequest, now: u64) -> Result<TokenResponse, OAuthError> {
        match r {
            TokenRequest::AuthorizationCode {
                client_id,
                code,
                code_verifier,
                redirect_uri,
                resource,
            } => {
                let old: CodeRecord = self.storage().exchange("CODE", &code).await?;
                if old.format_version != 1
                    || old.record_kind != "oauthAuthorizationCodeV1"
                    || old.ttl <= now
                    || old.oauth_client_id != client_id
                    || old.redirect_uri != redirect_uri
                    || old.resource != resource
                    || !pkce_matches(&code_verifier, &old.challenge)
                {
                    return Err(OAuthError::InvalidGrant);
                }
                let resource = self
                    .config
                    .resources
                    .iter()
                    .find(|r| r.id == resource)
                    .ok_or(OAuthError::InvalidGrant)?;
                let app = app_for(self.applications, resource)?;
                if old.used {
                    self.revoke_owned(
                        &old.subject,
                        &old.connection_id,
                        &client_id,
                        &resource.id,
                        now,
                    )
                    .await?;
                    return Err(OAuthError::InvalidGrant);
                }
                let state = self
                    .flows
                    .oauth_grant(self.config, app, &old.subject, &old.connection_id, now)
                    .await?;
                if state.grant.oauth_client_id != client_id || state.grant.resource != resource.id {
                    return Err(OAuthError::InvalidGrant);
                }
                if state.grant.refresh_generation != 0 {
                    // The earlier unused flag can predate a winning rotation.
                    // This validated credential still identifies the SAME family;
                    // reject and revoke its descendants on this early path too.
                    self.revoke_owned(
                        &old.subject,
                        &old.connection_id,
                        &client_id,
                        &resource.id,
                        now,
                    )
                    .await?;
                    return Err(OAuthError::InvalidGrant);
                }
                let scopes = state.grant.scopes.clone();
                let mut consumed = old.clone();
                consumed.used = true;
                self.issue(
                    app,
                    state,
                    scopes,
                    replace(
                        &self.flows.repository.exchanges,
                        json!({"code":old.code}),
                        &old,
                        &consumed,
                    )?,
                    now,
                )
                .await
            }
            TokenRequest::RefreshToken {
                client_id,
                refresh_token,
                resource,
                scope,
            } => {
                if !self
                    .config
                    .clients
                    .iter()
                    .any(|c| c.id == client_id && c.refresh_tokens)
                {
                    return Err(OAuthError::InvalidGrant);
                }
                let old: RefreshRecord = self.storage().exchange("REFRESH", &refresh_token).await?;
                if old.format_version != 1
                    || old.record_kind != "oauthRefreshV1"
                    || old.ttl <= now
                    || old.oauth_client_id != client_id
                    || old.resource != resource
                {
                    return Err(OAuthError::InvalidGrant);
                }
                let resource = self
                    .config
                    .resources
                    .iter()
                    .find(|r| r.id == resource)
                    .ok_or(OAuthError::InvalidGrant)?;
                let app = app_for(self.applications, resource)?;
                if old.used {
                    self.revoke_owned(
                        &old.subject,
                        &old.connection_id,
                        &client_id,
                        &resource.id,
                        now,
                    )
                    .await?;
                    return Err(OAuthError::InvalidGrant);
                }
                let state = self
                    .flows
                    .oauth_grant(self.config, app, &old.subject, &old.connection_id, now)
                    .await?;
                if state.grant.oauth_client_id != client_id || state.grant.resource != resource.id {
                    return Err(OAuthError::InvalidGrant);
                }
                if state.grant.refresh_generation != old.generation {
                    // The earlier unused flag can predate a winning rotation.
                    // This validated credential still identifies the SAME family;
                    // reject and revoke its descendants on this early path too.
                    self.revoke_owned(
                        &old.subject,
                        &old.connection_id,
                        &client_id,
                        &resource.id,
                        now,
                    )
                    .await?;
                    return Err(OAuthError::InvalidGrant);
                }
                let scopes = refresh_scopes(scope.as_deref(), &state.grant.scopes)?;
                let mut consumed = old.clone();
                consumed.used = true;
                self.issue(
                    app,
                    state,
                    scopes,
                    replace(
                        &self.flows.repository.exchanges,
                        json!({"code":old.code}),
                        &old,
                        &consumed,
                    )?,
                    now,
                )
                .await
            }
        }
    }
    async fn issue(
        &self,
        app: &Application,
        state: GrantState,
        scopes: Vec<String>,
        consume: Value,
        now: u64,
    ) -> Result<TokenResponse, OAuthError> {
        let before = &state.grant;
        let exp = now
            .checked_add(self.config.access_token_lifetime_seconds)
            .ok_or(OAuthError::Unavailable)?
            .min(before.expires_at);
        let claims = AccessClaims {
            format_version: 1,
            token_use: "mcp_access".into(),
            iss: self.config.issuer.clone(),
            aud: before.resource.clone(),
            sub: before.subject.clone(),
            client_id: before.oauth_client_id.clone(),
            application_id: before.application_id.clone(),
            business_id: before.business_id.clone(),
            connection_id: before.id.clone(),
            grant_revision: before.authorization_revision,
            scope: scopes.join(" "),
            jti: uuid::Uuid::new_v4().to_string(),
            iat: now,
            exp,
        };
        let access_token = self.signer.sign_access(&claims).await?;
        // Protected signing I/O cannot retain permission. Recheck native liveness,
        // current role/ReadProfile, delegation and exact generation before commit.
        let after_sign = crate::flows::instant().epoch_seconds.max(now);
        if exp <= after_sign {
            return Err(OAuthError::InvalidGrant);
        }
        let current = self
            .flows
            .oauth_grant(self.config, app, &before.subject, &before.id, after_sign)
            .await?;
        if encode(&current.grant)? != encode(before)? {
            if self.consumed(&consume).await? {
                self.revoke_owned(
                    &before.subject,
                    &before.id,
                    &before.oauth_client_id,
                    &before.resource,
                    now,
                )
                .await?;
                return Err(OAuthError::InvalidGrant);
            }
            return Err(OAuthError::Conflict);
        }
        let mut after = current.grant.clone();
        after.refresh_generation = after
            .refresh_generation
            .checked_add(1)
            .ok_or(OAuthError::Unavailable)?;
        let client = self
            .config
            .clients
            .iter()
            .find(|c| c.id == before.oauth_client_id)
            .ok_or(OAuthError::InvalidGrant)?;
        let refresh_token = client.refresh_tokens.then(secret);
        let consumed_marker = consume.clone();
        let mut writes = current.fences;
        writes.push(consume);
        writes.push(replace(
            &self.flows.repository.users,
            encode(&before.key)?,
            before,
            &after,
        )?);
        if let Some(ref token) = refresh_token {
            let row = RefreshRecord {
                code: secret_key("REFRESH", token)?,
                format_version: 1,
                record_kind: "oauthRefreshV1".into(),
                subject: before.subject.clone(),
                connection_id: before.id.clone(),
                oauth_client_id: before.oauth_client_id.clone(),
                resource: before.resource.clone(),
                generation: after.refresh_generation,
                used: false,
                ttl: before.expires_at,
            };
            writes.push(append(
                &self.flows.repository.exchanges,
                encode(&row)?,
                "code",
            ));
        }
        let mut audit = self.storage().event("OAuthTokensIssued", &after, now)?;
        if client.narrow_requested_scopes || client.allowed_business_ids.is_some() {
            let image = &mut audit["Put"]["Item"]["newImage"];
            image["jti"] = json!(claims.jti);
            image["scopes"] = json!(scopes);
            image["clientConfigHash"] = json!(digest(client)?);
        }
        writes.push(audit);
        if let Err(e) = self.storage().transact(writes).await {
            if e == OAuthError::Conflict && self.consumed(&consumed_marker).await? {
                self.revoke_owned(
                    &before.subject,
                    &before.id,
                    &before.oauth_client_id,
                    &before.resource,
                    now,
                )
                .await?;
                return Err(OAuthError::InvalidGrant);
            }
            return Err(e);
        }
        Ok(TokenResponse {
            access_token,
            token_type: "Bearer".into(),
            expires_in: exp - after_sign,
            scope: claims.scope,
            refresh_token,
        })
    }
    /// RFC7009 revocation proves possession of the presented refresh secret. It
    /// never requires a removed business grant and only reduces authority.
    pub async fn revoke_refresh(
        &self,
        client_id: &str,
        token: &str,
        now: u64,
    ) -> Result<(), OAuthError> {
        if !self.config.clients.iter().any(|c| c.id == client_id) {
            return Err(OAuthError::InvalidClient);
        }
        let row: RefreshRecord = match self.storage().exchange("REFRESH", token).await {
            Ok(v) => v,
            Err(OAuthError::InvalidGrant) => return Ok(()),
            Err(e) => return Err(e),
        };
        if row.format_version != 1
            || row.record_kind != "oauthRefreshV1"
            || row.oauth_client_id != client_id
        {
            return Ok(());
        }
        self.revoke_owned(
            &row.subject,
            &row.connection_id,
            client_id,
            &row.resource,
            now,
        )
        .await
    }
    async fn consumed(&self, transition: &Value) -> Result<bool, OAuthError> {
        let expected = transition
            .pointer("/Put/Item")
            .ok_or(OAuthError::Unavailable)?;
        let key = expected
            .get("code")
            .and_then(Value::as_str)
            .ok_or(OAuthError::Unavailable)?;
        let v=self.flows.repository.store.execute(crate::workspace_store::Operation::Get,json!({"TableName":self.flows.repository.exchanges,"Key":{"code":key},"ConsistentRead":true})).await?;
        Ok(v.get("Item") == Some(expected))
    }
    async fn revoke_owned(
        &self,
        sub: &str,
        id: &str,
        client: &str,
        resource: &str,
        now: u64,
    ) -> Result<(), OAuthError> {
        for _ in 0..4 {
            let grant: Option<Delegation> =
                self.flows.repository.get(grant_key(sub, id), true).await?;
            let Some(grant) = grant else {
                return Ok(());
            };
            if grant.format_version != 1
                || grant.key != grant_key(sub, id)
                || grant.subject != sub
                || grant.id != id
                || grant.oauth_client_id != client
                || grant.resource != resource
            {
                return Err(OAuthError::Unavailable);
            }
            if !grant.active {
                return Ok(());
            }
            match self
                .flows
                .oauth_revoke(
                    GrantState {
                        grant,
                        roles: vec![],
                        fences: vec![],
                    },
                    now,
                )
                .await
            {
                Ok(()) => return Ok(()),
                Err(OAuthError::Conflict) => continue,
                Err(e) => return Err(e),
            }
        }
        Err(OAuthError::Unavailable)
    }
    pub async fn revoke_native(
        &self,
        app: &Application,
        claims: &Claims,
        connection: &str,
        now: u64,
    ) -> Result<(), OAuthError> {
        self.flows
            .validate_consumer_selection(app, claims)
            .await
            .map_err(native_error)?;
        if !super::protocol::uuid(connection) {
            return Err(OAuthError::InvalidRequest);
        }
        let grant: Delegation = self
            .flows
            .repository
            .get(grant_key(&claims.sub, connection), true)
            .await?
            .ok_or(OAuthError::AccessDenied)?;
        if grant.subject != claims.sub
            || grant.id != connection
            || grant.application_id != app.id
            || grant.cognito_client_id != app.client_id
            || grant.vendor != app.vendor
        {
            return Err(OAuthError::AccessDenied);
        }
        self.flows
            .oauth_revoke(
                GrantState {
                    grant,
                    roles: vec![],
                    fences: vec![],
                },
                now,
            )
            .await
    }
    pub async fn connections(
        &self,
        app: &Application,
        claims: &Claims,
        cursor: Option<&str>,
    ) -> Result<OAuthConnectionsPage, OAuthError> {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        self.flows
            .validate_consumer_selection(app, claims)
            .await
            .map_err(native_error)?;
        let pk = format!("USER#{}", claims.sub);
        let mut input = json!({"TableName":self.flows.repository.users,"KeyConditionExpression":"pk = :pk AND begins_with(sk, :prefix)",
            "FilterExpression":"applicationId = :app AND cognitoClientId = :native AND vendor = :vendor",
            "ExpressionAttributeValues":{":pk":pk,":prefix":"OAUTH_DELEGATION#",":app":app.id,":native":app.client_id,":vendor":app.vendor},"ConsistentRead":true,"Limit":50});
        if let Some(cursor) = cursor {
            if cursor.len() > 1000 {
                return Err(OAuthError::InvalidRequest);
            }
            let key: Key = serde_json::from_slice(
                &URL_SAFE_NO_PAD
                    .decode(cursor)
                    .map_err(|_| OAuthError::InvalidRequest)?,
            )
            .map_err(|_| OAuthError::InvalidRequest)?;
            if key.pk != pk
                || !key
                    .sk
                    .strip_prefix("OAUTH_DELEGATION#")
                    .is_some_and(super::protocol::uuid)
            {
                return Err(OAuthError::InvalidRequest);
            }
            input["ExclusiveStartKey"] = encode(&key)?;
        }
        let result = self
            .flows
            .repository
            .store
            .execute(crate::workspace_store::Operation::Query, input)
            .await?;
        let rows: Vec<Delegation> = serde_json::from_value(
            result
                .get("Items")
                .cloned()
                .ok_or(OAuthError::Unavailable)?,
        )
        .map_err(|_| OAuthError::Unavailable)?;
        if rows.len() > 50 {
            return Err(OAuthError::Unavailable);
        }
        let mut connections = Vec::new();
        for g in rows {
            if g.key != grant_key(&claims.sub, &g.id)
                || g.subject != claims.sub
                || g.application_id != app.id
                || g.cognito_client_id != app.client_id
                || g.vendor != app.vendor
                || g.format_version != 1
            {
                return Err(OAuthError::Unavailable);
            }
            let name = self
                .config
                .clients
                .iter()
                .find(|c| c.id == g.oauth_client_id)
                .map(|c| c.display_name.clone());
            connections.push(OAuthConnectionView {
                id: g.id,
                oauth_client_id: g.oauth_client_id,
                client_name: name,
                business_id: g.business_id,
                resource: g.resource,
                scopes: g.scopes,
                active: g.active,
                created_at: g.created_at,
                expires_at: g.expires_at,
            });
        }
        let next_cursor = result
            .get("LastEvaluatedKey")
            .filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
            .map(|v| {
                serde_json::to_vec(v)
                    .map(|v| URL_SAFE_NO_PAD.encode(v))
                    .map_err(|_| OAuthError::Unavailable)
            })
            .transpose()?;
        Ok(OAuthConnectionsPage {
            connections,
            next_cursor,
        })
    }
}
