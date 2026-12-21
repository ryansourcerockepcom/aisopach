//! Current authority is independent of a token's signature. No successful cache.
use super::storage::{Storage, encode, grant_key, observed};
use super::*;
use crate::{
    flows::{Application, Flows, Permission, Providers},
    workspace_records::{AppGrant, ClientMembership, Key, Profile},
    workspace_store::DocumentStore,
};
use serde_json::Value;

pub(super) struct GrantState {
    pub grant: Delegation,
    pub roles: Vec<String>,
    pub fences: Vec<Value>,
}
pub(super) fn app_for<'a>(
    apps: &'a [Application],
    resource: &OAuthResource,
) -> Result<&'a Application, OAuthError> {
    apps.iter()
        .find(|a| a.id == resource.application_id)
        .ok_or(OAuthError::Unavailable)
}
pub(super) fn validate_grant(
    c: &OAuthConfig,
    app: &Application,
    g: &Delegation,
    now: u64,
) -> Result<(), OAuthError> {
    let resource = c
        .resources
        .iter()
        .find(|r| r.id == g.resource)
        .ok_or(OAuthError::InvalidGrant)?;
    let cl = c
        .clients
        .iter()
        .find(|cl| cl.id == g.oauth_client_id)
        .ok_or(OAuthError::InvalidGrant)?;
    if g.format_version != 1
        || !super::protocol::uuid(&g.subject)
        || !super::protocol::uuid(&g.id)
        || g.key != grant_key(&g.subject, &g.id)
        || g.application_id != app.id
        || resource.application_id != app.id
        || g.cognito_client_id != app.client_id
        || g.vendor != app.vendor
        || !super::protocol::identifier(&g.business_id)
        || !cl.allows_business(&g.business_id)
        || g.business_restriction
            .as_ref()
            .is_some_and(|ids| !ids.contains(&g.business_id))
        || !g.active
        || g.authorization_revision == 0
        || g.created_at > now
        || g.expires_at <= now
        || g.expires_at <= g.created_at
        || g.expires_at - g.created_at > c.refresh_token_lifetime_seconds
        || !cl.resource_ids.contains(&resource.id)
        || g.scopes.is_empty()
        || g.scopes.windows(2).any(|v| v[0] >= v[1])
        || g.scopes
            .iter()
            .any(|s| !cl.scopes.contains(s) || !resource.scopes.iter().any(|x| &x.value == s))
    {
        return Err(OAuthError::InvalidGrant);
    }
    Ok(())
}
impl<S: DocumentStore, P: Providers> Flows<S, P> {
    pub(super) async fn oauth_grant(
        &self,
        c: &OAuthConfig,
        app: &Application,
        sub: &str,
        id: &str,
        now: u64,
    ) -> Result<GrantState, OAuthError> {
        if !super::protocol::uuid(sub) || !super::protocol::uuid(id) {
            return Err(OAuthError::InvalidGrant);
        }
        let grant: Delegation = self
            .repository
            .get(grant_key(sub, id), true)
            .await?
            .ok_or(OAuthError::InvalidGrant)?;
        validate_grant(c, app, &grant, now)?;
        if grant.subject != sub || grant.id != id {
            return Err(OAuthError::Unavailable);
        }
        let (roles, fences) = self.oauth_user(app, sub, &grant.business_id).await?;
        Ok(GrantState {
            grant,
            roles,
            fences,
        })
    }
    pub(super) async fn oauth_user(
        &self,
        app: &Application,
        sub: &str,
        business: &str,
    ) -> Result<(Vec<String>, Vec<Value>), OAuthError> {
        if !super::protocol::uuid(sub) || !super::protocol::identifier(business) {
            return Err(OAuthError::AccessDenied);
        }
        let mut rows = Vec::new();
        for sk in [
            "PROFILE".to_owned(),
            format!("APP#{}", app.id),
            format!("CLIENT#{business}"),
        ] {
            let key = Key::user(sub, sk);
            let row: Value = self
                .repository
                .get(key.clone(), true)
                .await?
                .ok_or(OAuthError::AccessDenied)?;
            if row.get("pk").and_then(Value::as_str) != Some(key.pk.as_str())
                || row.get("sk").and_then(Value::as_str) != Some(key.sk.as_str())
            {
                return Err(OAuthError::Unavailable);
            }
            rows.push((key, row));
        }
        let profile: Profile =
            serde_json::from_value(rows[0].1.clone()).map_err(|_| OAuthError::Unavailable)?;
        let _: AppGrant =
            serde_json::from_value(rows[1].1.clone()).map_err(|_| OAuthError::Unavailable)?;
        let member: ClientMembership =
            serde_json::from_value(rows[2].1.clone()).map_err(|_| OAuthError::Unavailable)?;
        if profile.key != Key::user(sub, "PROFILE")
            || member.client_id != business
            || member.vendor != app.vendor
            || member.roles.is_empty()
            || member.roles.iter().any(|r| !app.client_roles.contains(r))
        {
            return Err(OAuthError::AccessDenied);
        }
        self.providers.username_for_sub(sub).await.map_err(|e| {
            if matches!(
                e,
                crate::flows::Error::NotFound | crate::flows::Error::Forbidden
            ) {
                OAuthError::AccessDenied
            } else {
                OAuthError::Unavailable
            }
        })?;
        if !self
            .providers
            .authorize(Permission {
                user_id: sub.into(),
                application_id: app.id.clone(),
                client_id: business.into(),
                roles: member.roles.clone(),
                subject_id: sub.into(),
                action: "ReadProfile".into(),
                policy_store_id: app.policy_store_id.clone(),
            })
            .await
            .map_err(|_| OAuthError::Unavailable)?
        {
            return Err(OAuthError::AccessDenied);
        }
        let fences = rows
            .iter()
            .map(|(key, row)| observed(&self.repository.users, key, row))
            .collect::<Result<Vec<_>, _>>()?;
        Ok((member.roles, fences))
    }
    /// The signature verifier is the only producer of VerifiedAccess. The app
    /// and resource are independently bound by trusted ingress configuration.
    pub async fn validate_mcp_delegation(
        &self,
        c: &OAuthConfig,
        app: &Application,
        token: &VerifiedAccess,
        now: u64,
    ) -> Result<ValidatedDelegation, OAuthError> {
        let claims = token.claims();
        let state = self
            .oauth_grant(c, app, &claims.sub, &claims.connection_id, now)
            .await?;
        let g = state.grant;
        let checked_at = crate::flows::instant().epoch_seconds.max(now);
        if claims.exp <= checked_at
            || g.expires_at <= checked_at
            || claims.iat > now
            || claims.iss != c.issuer
            || claims.aud != g.resource
            || claims.application_id != app.id
            || claims.business_id != g.business_id
            || claims.client_id != g.oauth_client_id
            || claims.grant_revision != g.authorization_revision
            || claims.exp > g.expires_at
        {
            return Err(OAuthError::InvalidGrant);
        }
        let scopes =
            super::protocol::scope_words(&claims.scope).map_err(|_| OAuthError::InvalidGrant)?;
        if scopes.iter().any(|s| !g.scopes.contains(s)) {
            return Err(OAuthError::AccessDenied);
        }
        Ok(ValidatedDelegation {
            subject: g.subject,
            oauth_client_id: g.oauth_client_id,
            connection_id: g.id,
            application_id: g.application_id,
            business_id: g.business_id,
            vendor: g.vendor,
            scopes,
            roles: state.roles,
            authorization_revision: g.authorization_revision,
            expires_at: claims.exp,
        })
    }
    pub(super) async fn oauth_revoke(&self, state: GrantState, now: u64) -> Result<(), OAuthError> {
        let before = state.grant;
        if !before.active {
            return Ok(());
        }
        let mut after = before.clone();
        after.active = false;
        after.authorization_revision = after
            .authorization_revision
            .checked_add(1)
            .ok_or(OAuthError::Unavailable)?;
        let store = Storage {
            repo: &self.repository,
        };
        let mut writes = state.fences;
        writes.push(super::storage::replace(
            &self.repository.users,
            encode(&before.key)?,
            &before,
            &after,
        )?);
        writes.push(store.event("OAuthConnectionRevoked", &after, now)?);
        store.transact(writes).await
    }
}
