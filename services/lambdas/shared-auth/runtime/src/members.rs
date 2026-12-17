//! Rep/Trust membership operations collapse into ordinary CLIENT#/APP# access.
//! The consuming application retains organization/referral/business records.
use crate::audit::{MembershipAction, SupportAuthorization};
use crate::{flows::*, workspace_records::*, workspace_store::Operation};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GrantUser {
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub roles: Vec<String>,
    #[serde(default)]
    pub target_application_id: Option<String>,
    #[serde(default)]
    pub repair_missing_admission: bool,
    #[serde(default)]
    pub support_authorization: Option<SupportAuthorization>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetRoles {
    pub roles: Vec<String>,
    #[serde(default)]
    pub target_application_id: Option<String>,
    #[serde(default)]
    pub support_authorization: Option<SupportAuthorization>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveMembership {
    pub target_application_id: String,
    pub support_authorization: SupportAuthorization,
}
fn roles_allowed(roles: &[String], catalog: &[String]) -> Result<(), Error> {
    if roles.len() > 50
        || roles.iter().any(|r| !catalog.contains(r))
        || roles.iter().collect::<std::collections::HashSet<_>>().len() != roles.len()
    {
        Err(Error::Invalid)
    } else {
        Ok(())
    }
}
impl<S: crate::workspace_store::DocumentStore, P: Providers> Flows<S, P> {
    async fn membership_actor(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: Option<&str>,
        support: Option<&SupportAuthorization>,
        now: &Instant,
    ) -> Result<String, Error> {
        if let Some(reason) = support {
            reason.validate()?;
            self.check_access(app, claims, "ManageAppUsers", sub)
                .await?;
            self.profile(&claims.sub, now).await?;
            Ok(format!("admin-portal:{}", claims.sub))
        } else {
            if claims.selected_client.as_deref() != Some(client) {
                return Err(Error::Forbidden);
            }
            self.check_access(app, claims, "ManageClientUsers", sub)
                .await?;
            Ok(self.profile(&claims.sub, now).await?.email)
        }
    }
    pub(crate) async fn membership_transaction(
        &self,
        mut actions: Vec<Value>,
        audit: Value,
    ) -> Result<(), Error> {
        actions.push(json!({"Put":{"TableName":self.repository.audit,"Item":audit,"ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}}));
        self.repository
            .store
            .execute(Operation::Transact, json!({"TransactItems":actions}))
            .await?;
        Ok(())
    }
    /// Operator-only library entrypoint for an empty application's first grant.
    /// No HTTP route calls this; the operator must bind and authorize the pool.
    pub async fn bootstrap_first_user(
        &self,
        app: &Application,
        input: GrantUser,
        now: &Instant,
    ) -> Result<Value, Error> {
        roles_allowed(&input.roles, &app.app_roles)?;
        if input.roles.is_empty()
            || !email_valid(&input.email)
            || input.first_name.trim().is_empty()
            || input.last_name.trim().is_empty()
        {
            return Err(Error::Invalid);
        }
        let profile = self.repository.profile_by_email(&input.email).await?;
        let grants: Vec<Value> = self.repository.members(&format!("APP#{}", app.id)).await?;
        if !grants.is_empty() {
            if let Some(profile) = profile {
                let key = Key::user(
                    profile
                        .key
                        .pk
                        .strip_prefix("USER#")
                        .ok_or(Error::Unavailable)?,
                    format!("APP#{}", app.id),
                );
                if grants.iter().any(|g| {
                    g["pk"] == key.pk && g["sk"] == key.sk && g["roles"] == json!(input.roles)
                }) {
                    return Ok(
                        json!({"sub":profile.key.pk.strip_prefix("USER#").ok_or(Error::Unavailable)?,"alreadyConfigured":true}),
                    );
                }
            }
            return Err(Error::Forbidden);
        }
        let sub = if let Some(profile) = profile {
            profile
                .key
                .pk
                .strip_prefix("USER#")
                .ok_or(Error::Unavailable)?
                .to_owned()
        } else {
            let (sub, _) = self.providers.create_user(&input.email).await?;
            let normalized =
                Profile::update(&sub, &input.first_name, &input.last_name, &input.email, now);
            self.repository
                .put_profile(&Profile::create(
                    &sub,
                    &normalized.first_name,
                    &normalized.last_name,
                    &normalize_email(&input.email),
                    "system:AuthenticationBootstrap",
                    now,
                ))
                .await?;
            sub
        };
        let mut grant = json!(AppGrant::new(
            &sub,
            &app.id,
            "system:AuthenticationBootstrap",
            now
        ));
        grant["roles"] = json!(input.roles);
        self.repository.store.execute(Operation::Put,json!({"TableName":self.repository.users,"Item":grant,"ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"})).await?;
        Ok(json!({"sub":sub,"alreadyConfigured":false}))
    }
    pub async fn app_users(
        &self,
        app: &Application,
        claims: &Claims,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.check_access(app, claims, "ReadAppUsers", None).await?;
        let grants: Vec<Value> = self.repository.members(&format!("APP#{}", app.id)).await?;
        let mut users = Vec::new();
        for grant in grants {
            let sub = grant["pk"]
                .as_str()
                .and_then(|p| p.strip_prefix("USER#"))
                .ok_or(Error::Unavailable)?;
            let profile = self.profile(sub, now).await?;
            let roles = grant.get("roles").cloned().unwrap_or(json!([]));
            users.push(json!({"sub":sub,"email":profile.email,"firstName":profile.first_name,"lastName":profile.last_name,"roles":roles}));
        }
        Ok(json!({"users":users}))
    }
    pub async fn grant_app_user(
        &self,
        app: &Application,
        claims: &Claims,
        input: GrantUser,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.check_access(app, claims, "ManageAppUsers", None)
            .await?;
        roles_allowed(&input.roles, &app.app_roles)?;
        if !email_valid(&input.email)
            || input.first_name.trim().is_empty()
            || input.last_name.trim().is_empty()
        {
            return Err(Error::Invalid);
        }
        let actor = self.profile(&claims.sub, now).await?.email;
        let (sub, username) =
            if let Some(profile) = self.repository.profile_by_email(&input.email).await? {
                let sub = profile
                    .key
                    .pk
                    .strip_prefix("USER#")
                    .ok_or(Error::Unavailable)?
                    .to_owned();
                let username = self.providers.username_for_sub(&sub).await?;
                (sub, username)
            } else {
                let (sub, username) = self.providers.create_user(&input.email).await?;
                let normalized =
                    Profile::update(&sub, &input.first_name, &input.last_name, &input.email, now);
                self.repository
                    .put_profile(&Profile::create(
                        &sub,
                        &normalized.first_name,
                        &normalized.last_name,
                        &normalize_email(&input.email),
                        &actor,
                        now,
                    ))
                    .await?;
                (sub, username)
            };
        let key = Key::user(&sub, format!("APP#{}", app.id));
        if self.repository.get::<Value>(key, true).await?.is_some() {
            return Err(Error::Conflict);
        }
        let mut row = json!(AppGrant::new(&sub, &app.id, &actor, now));
        row["roles"] = json!(input.roles);
        self.repository
            .store
            .execute(
                Operation::Put,
                json!({"TableName":self.repository.users,"Item":row}),
            )
            .await?;
        Ok(json!({"sub":sub,"username":username}))
    }
    pub async fn remove_app_user(
        &self,
        app: &Application,
        claims: &Claims,
        sub: &str,
    ) -> Result<Value, Error> {
        self.check_access(app, claims, "ManageAppUsers", Some(sub))
            .await?;
        let key = Key::user(sub, format!("APP#{}", app.id));
        self.repository
            .get::<Value>(key.clone(), true)
            .await?
            .ok_or(Error::NotFound)?;
        self.repository
            .store
            .execute(
                Operation::Delete,
                json!({"TableName":self.repository.users,"Key":key}),
            )
            .await?;
        Ok(json!({"success":true}))
    }
    pub async fn client_users(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        if claims.selected_client.as_deref() != Some(client) {
            return Err(Error::Forbidden);
        }
        self.check_access(app, claims, "ReadClientUsers", None)
            .await?;
        self.client_users_unchecked(app, client, now).await
    }
    pub(crate) async fn client_users_unchecked(
        &self,
        app: &Application,
        client: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        let members: Vec<ClientMembership> =
            self.repository.members(&format!("CLIENT#{client}")).await?;
        let mut users = Vec::new();
        for member in members {
            if member.vendor != app.vendor || member.client_id != client {
                continue;
            }
            let sub = member
                .key
                .pk
                .strip_prefix("USER#")
                .ok_or(Error::Unavailable)?;
            if self
                .repository
                .get::<Value>(Key::user(sub, format!("APP#{}", app.id)), true)
                .await?
                .is_none()
            {
                continue;
            }
            let profile = self.profile(sub, now).await?;
            users.push(json!({"sub":sub,"email":profile.email,"firstName":profile.first_name,"lastName":profile.last_name,"roles":member.roles}));
        }
        Ok(json!({"users":users}))
    }
    pub async fn update_member_names(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        if claims.selected_client.as_deref() != Some(client) {
            return Err(Error::Forbidden);
        }
        self.check_access(app, claims, "ManageClientUsers", Some(sub))
            .await?;
        let member: ClientMembership = self
            .repository
            .get(Key::user(sub, format!("CLIENT#{client}")), true)
            .await?
            .ok_or(Error::NotFound)?;
        if member.vendor != app.vendor {
            return Err(Error::Forbidden);
        }
        self.write_names(sub, first, last, now).await
    }
    pub async fn update_app_member_names(
        &self,
        app: &Application,
        claims: &Claims,
        sub: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.check_access(app, claims, "ManageAppUsers", Some(sub))
            .await?;
        self.repository
            .get::<Value>(Key::user(sub, format!("APP#{}", app.id)), true)
            .await?
            .ok_or(Error::NotFound)?;
        self.write_names(sub, first, last, now).await
    }
    pub(crate) async fn write_names(
        &self,
        sub: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        let profile = self.profile(sub, now).await?;
        let normalized = Profile::update(sub, first, last, &profile.email, now);
        self.repository.store.execute(Operation::Update,json!({"TableName":self.repository.users,"Key":normalized.key,
            "UpdateExpression":"SET #firstName = :firstName, #lastName = :lastName, #updatedAt = :updatedAt",
            "ExpressionAttributeNames":{"#firstName":"firstName","#lastName":"lastName","#updatedAt":"updatedAt"},
            "ExpressionAttributeValues":{":firstName":normalized.first_name,":lastName":normalized.last_name,":updatedAt":now.iso},
            "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)"})).await?;
        Ok(json!({"success":true}))
    }
    pub async fn grant_client_user(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        input: GrantUser,
        now: &Instant,
    ) -> Result<Value, Error> {
        if input.target_application_id.is_some() || input.repair_missing_admission {
            return Err(Error::Invalid);
        }
        self.grant_client_user_scoped(app, app, claims, client, input, now)
            .await
    }
    pub(crate) async fn grant_client_user_scoped(
        &self,
        actor_app: &Application,
        app: &Application,
        claims: &Claims,
        client: &str,
        input: GrantUser,
        now: &Instant,
    ) -> Result<Value, Error> {
        let support = input.support_authorization.as_ref();
        let actor = self
            .membership_actor(actor_app, claims, client, None, support, now)
            .await?;
        roles_allowed(&input.roles, &app.client_roles)?;
        if !email_valid(&input.email)
            || input.first_name.trim().is_empty()
            || input.last_name.trim().is_empty()
        {
            return Err(Error::Invalid);
        }
        let (sub, username) =
            if let Some(profile) = self.repository.profile_by_email(&input.email).await? {
                let sub = profile
                    .key
                    .pk
                    .strip_prefix("USER#")
                    .ok_or(Error::Unavailable)?
                    .to_owned();
                let username = self.providers.username_for_sub(&sub).await?;
                (sub, username)
            } else {
                if input.repair_missing_admission {
                    return Err(Error::NotFound);
                }
                // Workspace creates/initializes Cognito before publishing the PROFILE.
                // Failures remain visible; no automatic reset, delete or second identity.
                let (sub, username) = self.providers.create_user(&input.email).await?;
                let normalized =
                    Profile::update(&sub, &input.first_name, &input.last_name, &input.email, now);
                let profile = Profile::create(
                    &sub,
                    &normalized.first_name,
                    &normalized.last_name,
                    &normalize_email(&input.email),
                    &actor,
                    now,
                );
                self.repository.put_profile(&profile).await?;
                (sub, username)
            };
        if support.is_some() && sub == claims.sub {
            return Err(Error::Forbidden);
        }
        let key = Key::user(&sub, format!("CLIENT#{client}"));
        let previous = self
            .repository
            .get::<ClientMembership>(key.clone(), true)
            .await?;
        // Repair is a deliberate admission operation, never an implicit role update.
        if let Some(existing) = &previous {
            if !input.repair_missing_admission
                || support.is_none()
                || existing.vendor != app.vendor
                || existing.client_id != client
                || existing.roles != input.roles
                || existing.email != normalize_email(&input.email)
            {
                return Err(Error::Conflict);
            }
        } else if input.repair_missing_admission {
            return Err(Error::NotFound);
        }
        let mut member = json!(ClientMembership::new(
            &sub,
            client,
            &normalize_email(&input.email),
            &app.vendor,
            input.roles.clone(),
            &actor,
            now
        ));
        member["roleChangeCorrectionManifestEntry"] = json!({"schemaVersion":"client-auth-role-change-correction-manifest-entry.v1","userSub":sub,"clientId":client,"previousMembershipRoles":[],"nextMembershipRoles":input.roles,"actor":actor,"timestamp":now.iso});
        let grant = json!(AppGrant::new(&sub, &app.id, &actor, now));
        let observed = self
            .repository
            .get::<Value>(Key::user(&sub, format!("APP#{}", app.id)), true)
            .await?;
        if input.repair_missing_admission && observed.is_some() {
            return Err(Error::Conflict);
        }
        let app_action = if let Some(existing) = &observed {
            json!({"ConditionCheck":{"TableName":self.repository.users,"Key":Key::user(&sub,format!("APP#{}",app.id)),
                "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND #grantedAt = :grantedAt AND #grantedBy = :grantedBy AND (attribute_not_exists(#roles) OR #roles = :roles)",
                "ExpressionAttributeNames":{"#grantedAt":"grantedAt","#grantedBy":"grantedBy","#roles":"roles"},
                "ExpressionAttributeValues":{":grantedAt":existing["grantedAt"],":grantedBy":existing["grantedBy"],":roles":existing.get("roles").cloned().unwrap_or(json!([]))}}})
        } else {
            json!({"Put":{"TableName":self.repository.users,"Item":grant,"ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}})
        };
        let client_action = if let Some(existing) = &previous {
            json!({"ConditionCheck":{"TableName":self.repository.users,"Key":key,
                "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND clientId = :client AND vendor = :vendor AND #roles = :roles AND email = :email",
                "ExpressionAttributeNames":{"#roles":"roles"},"ExpressionAttributeValues":{":client":client,":vendor":app.vendor,":roles":existing.roles,":email":existing.email}}})
        } else {
            json!({"Put":{"TableName":self.repository.users,"Item":member,"ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}})
        };
        if let Some(support) = support {
            let audit = crate::audit::membership(
                MembershipAction::Create,
                &sub,
                &normalize_email(&input.email),
                client,
                &actor,
                Some(support),
                &[],
                &[],
                &uuid::Uuid::new_v4().to_string(),
                now,
            );
            self.membership_transaction(
                vec![client_action, app_action],
                crate::delegated_members::scoped_audit(
                    audit,
                    actor_app,
                    app,
                    input.repair_missing_admission,
                ),
            )
            .await?;
        } else {
            self.repository
                .store
                .execute(
                    Operation::Transact,
                    json!({"TransactItems":[client_action,app_action]}),
                )
                .await?;
        }
        Ok(json!({"sub":sub,"username":username,"clientId":client}))
    }
    pub async fn set_client_roles(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        roles: Vec<String>,
        support: Option<&SupportAuthorization>,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.set_client_roles_scoped(app, app, claims, client, sub, roles, support, now)
            .await
    }
    pub(crate) async fn set_client_roles_scoped(
        &self,
        actor_app: &Application,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        roles: Vec<String>,
        support: Option<&SupportAuthorization>,
        now: &Instant,
    ) -> Result<Value, Error> {
        let actor = self
            .membership_actor(actor_app, claims, client, Some(sub), support, now)
            .await?;
        roles_allowed(&roles, &app.client_roles)?;
        let key = Key::user(sub, format!("CLIENT#{client}"));
        let previous: ClientMembership = self
            .repository
            .get(key.clone(), true)
            .await?
            .ok_or(Error::NotFound)?;
        if previous.vendor != app.vendor || previous.client_id != client {
            return Err(Error::Forbidden);
        }
        let mut safety = self
            .client_mutation_safety(app, claims, client, sub, &previous, &roles)
            .await?;
        let evidence = json!({"schemaVersion":"client-auth-role-change-correction-manifest-entry.v1","userSub":sub,"clientId":client,
            "previousMembershipRoles":previous.roles,"nextMembershipRoles":roles,"actor":actor,"timestamp":now.iso});
        if previous.roles != roles {
            let update = json!({"TableName":self.repository.users,"Key":key,
                "UpdateExpression":"SET #roles = :roles, rolesUpdatedAt = :rolesUpdatedAt, rolesUpdatedBy = :rolesUpdatedBy, roleChangeCorrectionManifestEntry = :evidence",
                "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND clientId = :client AND vendor = :vendor AND #roles = :previous",
                "ExpressionAttributeNames":{"#roles":"roles"},"ExpressionAttributeValues":{":roles":roles,":rolesUpdatedAt":now.iso,":rolesUpdatedBy":actor,":evidence":evidence,":client":client,":vendor":app.vendor,":previous":previous.roles}});
            if let Some(support) = support {
                let audit = crate::audit::membership(
                    MembershipAction::PermissionChange,
                    sub,
                    &previous.email,
                    client,
                    &actor,
                    Some(support),
                    &previous.roles,
                    &roles,
                    &uuid::Uuid::new_v4().to_string(),
                    now,
                );
                safety.extend([json!({"Update":update}), self.target_grant_check(app, sub)]);
                self.membership_transaction(
                    safety,
                    crate::delegated_members::scoped_audit(audit, actor_app, app, false),
                )
                .await?;
            } else {
                safety.push(json!({"Update":update}));
                self.repository
                    .store
                    .execute(Operation::Transact, json!({"TransactItems":safety}))
                    .await?;
            }
        }
        Ok(
            json!({"sub":sub,"clientId":client,"previousRoles":previous.roles,"roles":roles,"rolesUpdatedAt":now.iso,"rolesUpdatedBy":actor,"rollbackEvidence":evidence}),
        )
    }
    pub async fn remove_client_user(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        support: Option<&SupportAuthorization>,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.remove_client_user_scoped(app, app, claims, client, sub, support, now)
            .await
    }
    pub(crate) async fn remove_client_user_scoped(
        &self,
        actor_app: &Application,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        support: Option<&SupportAuthorization>,
        now: &Instant,
    ) -> Result<Value, Error> {
        let actor = self
            .membership_actor(actor_app, claims, client, Some(sub), support, now)
            .await?;
        let key = Key::user(sub, format!("CLIENT#{client}"));
        let previous = self
            .repository
            .get::<ClientMembership>(key.clone(), true)
            .await?
            .ok_or(Error::NotFound)?;
        if previous.vendor != app.vendor || previous.client_id != client {
            return Err(Error::Forbidden);
        }
        let mut safety = self
            .client_mutation_safety(app, claims, client, sub, &previous, &[])
            .await?;
        let audit = crate::audit::membership(
            MembershipAction::Delete,
            sub,
            &previous.email,
            client,
            &actor,
            support,
            &[],
            &[],
            &uuid::Uuid::new_v4().to_string(),
            now,
        );
        safety.extend([json!({"Delete":{"TableName":self.repository.users,"Key":key,
            "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND clientId = :client AND vendor = :vendor AND #roles = :previous",
            "ExpressionAttributeNames":{"#roles":"roles"},"ExpressionAttributeValues":{":client":client,":vendor":app.vendor,":previous":previous.roles}}}),self.target_grant_check(app,sub)]);
        self.membership_transaction(
            safety,
            crate::delegated_members::scoped_audit(audit, actor_app, app, false),
        )
        .await?;
        Ok(json!({"success":true}))
    }
    pub async fn set_app_roles(
        &self,
        app: &Application,
        claims: &Claims,
        sub: &str,
        roles: Vec<String>,
        now: &Instant,
    ) -> Result<Value, Error> {
        self.check_access(app, claims, "ManageAppUsers", Some(sub))
            .await?;
        roles_allowed(&roles, &app.app_roles)?;
        self.profile(sub, now).await?;
        self.profile(&claims.sub, now).await?;
        // Change 4's application roles augment only the ordinary APP# grant.
        self.repository
            .store
            .execute(
                Operation::Update,
                json!({"TableName":self.repository.users,"Key":Key::user(sub,format!("APP#{}",app.id)),
                    "UpdateExpression":"SET #roles = :roles",
                    "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)",
                    "ExpressionAttributeNames":{"#roles":"roles"},
                    "ExpressionAttributeValues":{":roles":roles}}),
            )
            .await?;
        Ok(json!({"success":true}))
    }
}
