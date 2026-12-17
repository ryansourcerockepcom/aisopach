use super::*;
use authentication_core::{
    flows::Error,
    workspace_records::{EmailStep, PendingEmailChange, hash_otp},
};
impl Probe {
    pub(super) async fn v013(&self) -> Result<()> {
        let client = "acceptance-client";
        let base = format!("/auth/applications/clients/{client}/members");
        let email = format!("shared-tools-temp-{}@example.invalid", uuid::Uuid::new_v4());
        let reason = json!({"authorizationReason":"CLIENT_ADMIN_REQUEST","authorizedBy":"Jane, Client Administrator"});
        let input = json!({"email":email,"firstName":"Temporary","lastName":"Member","roles":["Admin"],"targetApplicationId":self.app().id,"supportAuthorization":reason});
        let (missing,_) = self.request(&base,"POST",json!({"email":email,"firstName":"Temporary","lastName":"Member","roles":["Admin"]})).await?;
        if missing != 400 {
            return Err("Support request without authorization was accepted".into());
        }
        // Exercise support creation against an observed APP grant, not only the
        // not-exists branch of the transaction condition.
        let (prepared_sub, _) = self.rt.service.providers.create_user(&email).await?;
        let now = instant();
        let profile = authentication_core::workspace_records::Profile::create(
            &prepared_sub,
            "Temporary",
            "Member",
            &email,
            "system:Acceptance",
            &now,
        );
        self.rt.service.repository.put_profile(&profile).await?;
        let original_grant = json!({"pk":format!("USER#{prepared_sub}"),"sk":format!("APP#{}",self.app().id),"grantedAt":now.iso,"grantedBy":"system:ObservedGrant","roles":["Basic"]});
        self.rt
            .service
            .repository
            .store
            .execute(
                Operation::Put,
                json!({"TableName":self.rt.config.user_table,"Item":original_grant}),
            )
            .await?;
        let mut visible = false;
        for _ in 0..40 {
            if self
                .rt
                .service
                .repository
                .profile_by_email(&email)
                .await?
                .is_some()
            {
                visible = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if !visible {
            return Err("Prepared profile did not reach its email index".into());
        }
        let created = self.api(&base, "POST", input.clone()).await?;
        let observed = self
            .rt
            .service
            .repository
            .get::<Value>(
                Key::user(&prepared_sub, format!("APP#{}", self.app().id)),
                true,
            )
            .await?
            .ok_or("Observed app grant missing")?;
        if observed != original_grant {
            return Err("Support creation changed existing APP grant roles or provenance".into());
        }
        let sub = string(&created, "sub")?;
        let key = Key::user(sub, format!("CLIENT#{client}"));
        let member = self
            .rt
            .service
            .repository
            .get::<Value>(key.clone(), true)
            .await?
            .ok_or("Created membership missing")?;
        if member["grantedBy"] != format!("admin-portal:{}", self.state.sub) {
            return Err("Support membership did not record the stable support actor".into());
        }
        if member["roleChangeCorrectionManifestEntry"]["previousMembershipRoles"] != json!([]) {
            return Err("Admin creation manifest missing".into());
        }
        if !matches!(
            self.rt.service.providers.create_user(&email).await,
            Err(Error::Conflict)
        ) {
            return Err("Cognito accepted duplicate email creation".into());
        }
        let users = self
            .rt
            .service
            .providers
            .cognito
            .list_users()
            .user_pool_id(&self.rt.config.pool_id)
            .filter(format!("email = \"{email}\""))
            .send()
            .await?;
        if users.users().len() != 1 {
            return Err("Duplicate create changed alias ownership".into());
        }
        // Source-shaped, already verified pending fixture isolates the native duplicate-alias
        // rejection; the ordinary email phases separately prove actual two-inbox delivery.
        let before_profile = self
            .rt
            .service
            .repository
            .get::<Value>(Key::user(&self.state.sub, "PROFILE"), true)
            .await?
            .ok_or("Profile missing")?;
        let before_member = self
            .rt
            .service
            .repository
            .get::<Value>(Key::user(&self.state.sub, format!("CLIENT#{client}")), true)
            .await?
            .ok_or("Member missing")?;
        let now = instant();
        let code = zeroize::Zeroizing::new(format!("{:06}", rand::random::<u32>() % 1_000_000));
        let mut pending = PendingEmailChange::start(
            &self.state.sub,
            &uuid::Uuid::new_v4().to_string(),
            &self.state.email,
            &email,
            "000000",
            &now,
        );
        pending.step = EmailStep::VerifyNew;
        pending.new_otp = Some(hash_otp(&code));
        pending.attempts = Some(0);
        self.rt.service.repository.store.execute(Operation::Put,json!({"TableName":self.rt.config.user_table,"Item":pending,"ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"})).await?;
        let (status, _) = self
            .request(
                "/auth/verify-email-change",
                "POST",
                json!({"step":"verify-new","code":code.as_str()}),
            )
            .await?;
        if status != 409 {
            return Err(format!("Duplicate email change returned {status}").into());
        }
        let reverted = self
            .rt
            .service
            .repository
            .get::<Value>(pending.key.clone(), true)
            .await?
            .ok_or("Reverted pending record missing")?;
        if reverted["step"] != "verify-new"
            || reverted["ttl"] != pending.ttl
            || reverted.get("cognitoUpdated").is_some()
        {
            return Err("Duplicate alias did not revert pending step".into());
        }
        if self
            .rt
            .service
            .repository
            .get::<Value>(Key::user(&self.state.sub, "PROFILE"), true)
            .await?
            != Some(before_profile)
            || self
                .rt
                .service
                .repository
                .get::<Value>(Key::user(&self.state.sub, format!("CLIENT#{client}")), true)
                .await?
                != Some(before_member)
        {
            return Err("Duplicate change modified contact copies".into());
        }
        let user = self
            .rt
            .service
            .providers
            .cognito
            .admin_get_user()
            .user_pool_id(&self.rt.config.pool_id)
            .username(&self.state.username)
            .send()
            .await?;
        if !user
            .user_attributes()
            .iter()
            .any(|a| a.name() == "email" && a.value() == Some(self.state.email.as_str()))
        {
            return Err("Duplicate change modified Cognito email".into());
        }
        let owner = self
            .rt
            .service
            .providers
            .cognito
            .admin_get_user()
            .user_pool_id(&self.rt.config.pool_id)
            .username(&email)
            .send()
            .await?;
        if owner.username != string(&created, "username")?
            || !owner
                .user_attributes()
                .iter()
                .any(|a| a.name() == "email_verified" && a.value() == Some("true"))
        {
            return Err("Original owner lost its verified alias after refused change".into());
        }
        self.rt.service.repository.store.execute(Operation::Delete,json!({"TableName":self.rt.config.user_table,"Key":pending.key,"ConditionExpression":"changeId = :id AND #step = :step","ExpressionAttributeNames":{"#step":"step"},"ExpressionAttributeValues":{":id":pending.change_id,":step":"verify-new"}})).await?;
        self.api(
            &format!("{base}/{sub}"),
            "PUT",
            json!({"roles":["Basic"],"targetApplicationId":self.app().id,"supportAuthorization":reason}),
        )
        .await?;
        self.api(
            &format!("{base}/{sub}"),
            "DELETE",
            json!({"targetApplicationId":self.app().id,"supportAuthorization":reason}),
        )
        .await?;
        self.check_audits(sub, &email, 3).await?;
        // Same identity, client-local add/role changes rely on the table stream.
        self.api(
            &format!("/auth/clients/{client}/members"),
            "POST",
            json!({"email":email,"firstName":"Temporary","lastName":"Member","roles":["Admin"]}),
        )
        .await?;
        self.api(
            &format!("/auth/clients/{client}/members/{sub}"),
            "PUT",
            json!({"roles":["Basic"]}),
        )
        .await?;
        self.check_audits(sub, &email, 3).await?;
        self.api(
            &format!("/auth/clients/{client}/members/{sub}"),
            "DELETE",
            Value::Null,
        )
        .await?;
        self.check_audits(sub, &email, 4).await?;
        // Operator-only native fixture recreates the accepted simultaneous-change
        // outcome. Both native identities are restored before asserting HTTP status.
        self.set_native_email(&self.state.username, &email).await?;
        let ambiguous = self
            .request("/auth/start", "POST", json!({"email":email}))
            .await;
        self.set_native_email(&self.state.username, &self.state.email)
            .await?;
        self.set_native_email(string(&created, "username")?, &email)
            .await?;
        let (status, _) = ambiguous?;
        if status != 409 {
            return Err(format!("Ambiguous native email login returned {status}").into());
        }
        let report = json!({"passed":true,"poolId":self.rt.config.pool_id,"duplicateCreateRejected":true,"duplicateChangeRejected":true,"originalOwnerRetainedAlias":true,"ambiguousNativeLoginRejected":true,"raceFixtureRestored":true,"pendingClaimReverted":true,"contactCopiesUnchangedOnConflict":true,"supportReasonRequired":true,"adminCreationManifest":true,"observedAppGrantConditionExercised":true,"supportAuditActions":["USER_CREATE","PERMISSION_CHANGE","USER_DELETE"],"clientDeleteAudit":true,"clientAddsAndRoleChangesUseStream":true,"auditFixtureComparisons":10});
        private(
            &self.directory.join("v013-checks.json"),
            &serde_json::to_vec_pretty(&report)?,
        )?;
        Ok(())
    }
    async fn set_native_email(&self, username: &str, email: &str) -> Result<()> {
        use aws_sdk_cognitoidentityprovider::types::AttributeType;
        self.rt
            .service
            .providers
            .cognito
            .admin_update_user_attributes()
            .user_pool_id(&self.rt.config.pool_id)
            .username(username)
            .user_attributes(
                AttributeType::builder()
                    .name("email")
                    .value(email)
                    .build()?,
            )
            .user_attributes(
                AttributeType::builder()
                    .name("email_verified")
                    .value("true")
                    .build()?,
            )
            .send()
            .await?;
        Ok(())
    }
    async fn check_audits(&self, sub: &str, email: &str, count: usize) -> Result<()> {
        let rows=self.rt.service.providers.directory.execute(Operation::Scan,json!({"TableName":self.rt.config.audit_table,"FilterExpression":"entityId = :entity","ExpressionAttributeValues":{":entity":format!("USER#{sub}")},"ConsistentRead":true})).await?;
        let rows = rows["Items"].as_array().ok_or("Audit rows missing")?;
        if rows.len() != count {
            return Err(format!("Expected {count} audit rows, got {}", rows.len()).into());
        }
        let fixtures: Value =
            serde_json::from_str(include_str!("../../../fixtures/workspace/records.json"))?;
        for row in rows {
            let name = if row["source"] == "client-event" {
                "client-audit-user-delete".to_owned()
            } else {
                format!(
                    "support-audit-{}",
                    string(row, "action")?.to_lowercase().replace('_', "-")
                )
            };
            let mut expected = fixtures["cases"]
                .as_array()
                .ok_or("Fixtures missing")?
                .iter()
                .find(|f| f["name"] == name)
                .ok_or("Audit fixture missing")?["item"]
                .clone();
            expected["pk"] = row["pk"].clone();
            expected["sk"] = row["sk"].clone();
            expected["timestamp"] = row["timestamp"].clone();
            expected["entityId"] = json!(format!("USER#{sub}"));
            expected["entityName"] = json!(email);
            expected["newImage"]["affectedUserEmail"] = json!(email);
            expected["clientId"] = json!("acceptance-client");
            expected["actor"] = json!(if row["source"] == "client-event" {
                self.state.email.clone()
            } else {
                format!("admin-portal:{}", self.state.sub)
            });
            if *row != expected {
                return Err(format!("Live audit differs from Workspace fixture {name}").into());
            }
        }
        Ok(())
    }
}
