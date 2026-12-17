//! Actor authority and target eligibility are separate, explicit boundaries.
use crate::{flows::*, workspace_records::*, workspace_store::*};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetQuery {
    pub target_application_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetNames {
    pub first_name: String,
    pub last_name: String,
    pub target_application_id: String,
    pub support_authorization: crate::audit::SupportAuthorization,
}

pub fn validate_management(apps: &[Application]) -> Result<(), Error> {
    for app in apps {
        let targets = &app.managed_client_applications;
        let conditions = &app.client_directory_conditions;
        if app
            .client_manager_roles
            .iter()
            .any(|role| !app.client_roles.contains(role))
            || app
                .client_manager_roles
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != app.client_manager_roles.len()
        {
            return Err(Error::Invalid);
        }
        if targets.len() > 20
            || targets
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != targets.len()
            || conditions.len() > 32
            || conditions.iter().any(|c| !c.validate())
            || conditions
                .iter()
                .map(|c| &c.path)
                .collect::<std::collections::HashSet<_>>()
                .len()
                != conditions.len()
        {
            return Err(Error::Invalid);
        }
        for id in targets {
            let target = apps.iter().find(|a| &a.id == id).ok_or(Error::Invalid)?;
            if target.client_id != app.client_id
                || target.vendor != app.vendor
                || target.rp_id != app.rp_id
                || target.origins != app.origins
                || target.client_directory_conditions.is_empty()
            {
                return Err(Error::Invalid);
            }
        }
    }
    let targets: Vec<_> = apps
        .iter()
        .filter(|a| !a.client_directory_conditions.is_empty())
        .collect();
    for (i, left) in targets.iter().enumerate() {
        for right in &targets[i + 1..] {
            if left.vendor == right.vendor
                && !left.client_directory_conditions.iter().any(|a| {
                    right
                        .client_directory_conditions
                        .iter()
                        .any(|b| a.path == b.path && a.equals != b.equals)
                })
            {
                return Err(Error::Invalid);
            }
        }
    }
    Ok(())
}
impl<S: DocumentStore, P: Providers> Flows<S, P> {
    pub async fn grant_managed_client_user(
        &self,
        apps: &[Application],
        actor: &Application,
        claims: &Claims,
        client: &str,
        input: crate::members::GrantUser,
        now: &Instant,
    ) -> Result<Value, Error> {
        input
            .support_authorization
            .as_ref()
            .ok_or(Error::Invalid)?
            .validate()?;
        let target = self
            .support_target(
                apps,
                actor,
                claims,
                input
                    .target_application_id
                    .as_deref()
                    .ok_or(Error::Invalid)?,
                client,
                true,
                None,
            )
            .await?;
        self.grant_client_user_scoped(actor, target, claims, client, input, now)
            .await
    }
    pub async fn set_managed_client_roles(
        &self,
        apps: &[Application],
        actor: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        input: crate::members::SetRoles,
        now: &Instant,
    ) -> Result<Value, Error> {
        let support = input.support_authorization.as_ref().ok_or(Error::Invalid)?;
        support.validate()?;
        let target = self
            .support_target(
                apps,
                actor,
                claims,
                input
                    .target_application_id
                    .as_deref()
                    .ok_or(Error::Invalid)?,
                client,
                true,
                Some(sub),
            )
            .await?;
        self.require_target_member(target, client, sub).await?;
        self.set_client_roles_scoped(
            actor,
            target,
            claims,
            client,
            sub,
            input.roles,
            Some(support),
            now,
        )
        .await
    }
    pub async fn remove_managed_client_user(
        &self,
        apps: &[Application],
        actor: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        input: crate::members::RemoveMembership,
        now: &Instant,
    ) -> Result<Value, Error> {
        input.support_authorization.validate()?;
        let target = self
            .support_target(
                apps,
                actor,
                claims,
                &input.target_application_id,
                client,
                true,
                Some(sub),
            )
            .await?;
        self.require_target_member(target, client, sub).await?;
        self.remove_client_user_scoped(
            actor,
            target,
            claims,
            client,
            sub,
            Some(&input.support_authorization),
            now,
        )
        .await
    }
    pub async fn update_managed_client_names(
        &self,
        apps: &[Application],
        actor: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        input: TargetNames,
        now: &Instant,
    ) -> Result<Value, Error> {
        input.support_authorization.validate()?;
        let target = self
            .support_target(
                apps,
                actor,
                claims,
                &input.target_application_id,
                client,
                true,
                Some(sub),
            )
            .await?;
        self.support_member_names(actor, target, claims, client, sub, input, now)
            .await
    }

    /// Never authenticates as the destination or requires the operator's APP#target.
    pub async fn support_target<'a>(
        &self,
        apps: &'a [Application],
        actor: &Application,
        claims: &Claims,
        requested: &str,
        client: &str,
        write: bool,
        subject: Option<&str>,
    ) -> Result<&'a Application, Error> {
        validate_management(apps)?;
        self.check_access(
            actor,
            claims,
            if write {
                "ManageAppUsers"
            } else {
                "ReadAppUsers"
            },
            subject,
        )
        .await?;
        if requested.is_empty()
            || !actor
                .managed_client_applications
                .iter()
                .any(|id| id == requested)
        {
            return Err(Error::Forbidden);
        }
        let target = apps
            .iter()
            .find(|a| a.id == requested)
            .ok_or(Error::Forbidden)?;
        if target.client_id != actor.client_id
            || target.vendor != actor.vendor
            || target.rp_id != actor.rp_id
            || target.client_directory_conditions.is_empty()
            || !self.providers.client_eligible(target, client).await?
        {
            return Err(Error::Forbidden);
        }
        Ok(target)
    }
    pub(crate) async fn client_mutation_safety(
        &self,
        app: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        previous: &ClientMembership,
        next: &[String],
    ) -> Result<Vec<Value>, Error> {
        if claims.sub == sub {
            return Err(Error::Forbidden);
        }
        let manages = |roles: &[String]| roles.iter().any(|r| app.client_manager_roles.contains(r));
        if !manages(&previous.roles) || manages(next) {
            return Ok(vec![]);
        }
        let members: Vec<ClientMembership> =
            self.repository.members(&format!("CLIENT#{client}")).await?;
        for member in members {
            let other = member
                .key
                .pk
                .strip_prefix("USER#")
                .ok_or(Error::Unavailable)?;
            if other == sub
                || member.vendor != app.vendor
                || member.client_id != client
                || !manages(&member.roles)
            {
                continue;
            }
            if self
                .repository
                .get::<Value>(Key::user(other, format!("APP#{}", app.id)), true)
                .await?
                .is_none()
            {
                continue;
            }
            return Ok(vec![
                self.target_grant_check(app, other),
                json!({"ConditionCheck":{"TableName":self.repository.users,"Key":member.key,"ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND clientId = :client AND vendor = :vendor AND #roles = :roles","ExpressionAttributeNames":{"#roles":"roles"},"ExpressionAttributeValues":{":client":client,":vendor":app.vendor,":roles":member.roles}}}),
            ]);
        }
        Err(Error::Forbidden)
    }
    pub(crate) fn target_grant_check(&self, target: &Application, sub: &str) -> Value {
        json!({"ConditionCheck":{"TableName":self.repository.users,"Key":Key::user(sub,format!("APP#{}",target.id)),"ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)"}})
    }
    pub(crate) async fn support_member_names(
        &self,
        actor: &Application,
        target: &Application,
        claims: &Claims,
        client: &str,
        sub: &str,
        input: TargetNames,
        now: &Instant,
    ) -> Result<Value, Error> {
        input.support_authorization.validate()?;
        let member = self.require_target_member(target, client, sub).await?;
        let previous = self.profile(sub, now).await?;
        let names = Profile::update(
            sub,
            &input.first_name,
            &input.last_name,
            &previous.email,
            now,
        );
        let mut audit = crate::audit::membership(
            crate::audit::MembershipAction::PermissionChange,
            sub,
            &previous.email,
            client,
            &format!("admin-portal:{}", claims.sub),
            Some(&input.support_authorization),
            &[],
            &[],
            &uuid::Uuid::new_v4().to_string(),
            now,
        );
        audit["action"] = json!("PROFILE_UPDATE");
        audit["oldImage"] = json!({"firstName":previous.first_name,"lastName":previous.last_name});
        audit["newImage"]
            .as_object_mut()
            .ok_or(Error::Unavailable)?
            .remove("roles");
        audit["newImage"]["firstName"] = json!(names.first_name);
        audit["newImage"]["lastName"] = json!(names.last_name);
        self.membership_transaction(vec![self.target_grant_check(target,sub),
            json!({"ConditionCheck":{"TableName":self.repository.users,"Key":member.key,"ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk) AND vendor = :vendor AND clientId = :client","ExpressionAttributeValues":{":vendor":target.vendor,":client":client}}}),
            json!({"Update":{"TableName":self.repository.users,"Key":names.key,"UpdateExpression":"SET #first = :first, #last = :last, updatedAt = :updated","ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)","ExpressionAttributeNames":{"#first":"firstName","#last":"lastName"},"ExpressionAttributeValues":{":first":names.first_name,":last":names.last_name,":updated":now.iso}}})],scoped_audit(audit,actor,target,false)).await?;
        Ok(json!({"success":true}))
    }
    pub(crate) async fn require_target_member(
        &self,
        target: &Application,
        client: &str,
        sub: &str,
    ) -> Result<ClientMembership, Error> {
        self.repository
            .get::<Value>(Key::user(sub, format!("APP#{}", target.id)), true)
            .await?
            .ok_or(Error::NotFound)?;
        let member: ClientMembership = self
            .repository
            .get(Key::user(sub, format!("CLIENT#{client}")), true)
            .await?
            .ok_or(Error::NotFound)?;
        if member.client_id != client || member.vendor != target.vendor {
            return Err(Error::Forbidden);
        }
        Ok(member)
    }
}
/// Adds context without changing the existing Workspace audit event contract.
pub(crate) fn scoped_audit(
    mut audit: Value,
    actor: &Application,
    target: &Application,
    repair: bool,
) -> Value {
    if actor.id == target.id && !repair {
        return audit;
    }
    audit["newImage"]["actorApplicationId"] = json!(actor.id);
    audit["newImage"]["targetApplicationId"] = json!(target.id);
    if repair {
        audit["newImage"]["admissionRepair"] = json!(true)
    }
    audit
}
