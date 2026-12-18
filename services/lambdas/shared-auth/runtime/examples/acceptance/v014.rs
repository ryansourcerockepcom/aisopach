use super::*;
use authentication_core::workspace_records::ClientMembership;
impl Probe {
    pub(super) async fn refresh_selected(&mut self) -> Result<()> {
        let old = self.state.tokens.as_ref().ok_or("Login required")?;
        let result = self
            .api(
                "/auth/refresh",
                "POST",
                json!({"refreshToken":old["refreshToken"],"idToken":old["idToken"]}),
            )
            .await?;
        self.accept_tokens(result)
    }
    pub(super) async fn portal_switches(&mut self) -> Result<()> {
        for email in ["a\"b@example.test", "a\\b@example.test"] {
            if self
                .request("/auth/start", "POST", json!({"email":email}))
                .await?
                .0
                != 400
            {
                return Err("Unsafe email filter input was not refused".into());
            }
        }
        let first = self.app().clone();
        let second = self
            .rt
            .config
            .applications
            .iter()
            .find(|app| app.id == "client-app")
            .ok_or("Client application missing")?
            .clone();
        if first.client_id != second.client_id
            || self
                .rt
                .config
                .applications
                .iter()
                .filter(|app| app.client_id == first.client_id)
                .count()
                != 2
        {
            return Err("Combined portal did not share one Cognito client".into());
        }
        self.api("/auth/applications/members", "GET", Value::Null)
            .await?;
        let old = self.state.tokens.clone().ok_or("Login required")?;
        self.api(
            "/auth/select-client",
            "POST",
            json!({"applicationId":second.id,"clientId":"acceptance-client"}),
        )
        .await?;
        if self.request("/auth/profile", "GET", Value::Null).await?.0 != 403 {
            return Err("Earlier application token remained usable".into());
        }
        self.refresh_selected().await?;
        let new = self.rt.service.providers.token(
            &first,
            string(self.state.tokens.as_ref().unwrap(), "accessToken")?,
            "access",
            false,
        )?;
        if new.selected_application.as_deref() != Some(second.id.as_str()) {
            return Err("Refresh did not select the requested application".into());
        }
        if self
            .request("/auth/applications/members", "GET", Value::Null)
            .await?
            .0
            != 403
        {
            return Err("Client application borrowed admin application roles".into());
        }
        self.api(
            "/auth/clients/acceptance-client/members",
            "GET",
            Value::Null,
        )
        .await?;
        let now = instant();
        let company = "acceptance-other";
        self.rt
            .service
            .repository
            .put_membership(&ClientMembership::new(
                &self.state.sub,
                company,
                &self.state.email,
                &first.vendor,
                vec!["Admin".into()],
                "system:Acceptance",
                &now,
            ))
            .await?;
        self.rt.service.repository.store.execute(Operation::Put,json!({"TableName":self.rt.config.client_directory.table_name,"Item":self.directory_item(company,"Second temporary company")?})).await?;
        self.api(
            "/auth/select-client",
            "POST",
            json!({"applicationId":second.id,"clientId":company}),
        )
        .await?;
        if self.request("/auth/profile", "GET", Value::Null).await?.0 != 403 {
            return Err("Earlier company token remained usable".into());
        }
        self.refresh_selected().await?;
        let current = self.rt.service.providers.token(
            &first,
            string(self.state.tokens.as_ref().unwrap(), "accessToken")?,
            "access",
            false,
        )?;
        if current.selected_client.as_deref() != Some(company)
            || current.selected_application.as_deref() != Some(second.id.as_str())
        {
            return Err("Company refresh changed application or missed selection".into());
        }
        self.api(
            &format!("/auth/clients/{company}/members"),
            "GET",
            Value::Null,
        )
        .await?;
        let foreign = "acceptance-foreign";
        self.rt
            .service
            .repository
            .put_membership(&ClientMembership::new(
                &self.state.sub,
                foreign,
                &self.state.email,
                "foreign-vendor",
                vec!["Admin".into()],
                "system:Acceptance",
                &now,
            ))
            .await?;
        if self
            .request(
                "/auth/select-client",
                "POST",
                json!({"applicationId":second.id,"clientId":foreign}),
            )
            .await?
            .0
            != 403
        {
            return Err("Cross-vendor company selection was accepted".into());
        }
        self.api(
            "/auth/select-client",
            "POST",
            json!({"applicationId":first.id,"clientId":"acceptance-client"}),
        )
        .await?;
        self.refresh_selected().await?;
        self.api("/auth/applications/members", "GET", Value::Null)
            .await?;
        for id in [company, foreign] {
            self.rt.service.repository.store.execute(Operation::Delete,json!({"TableName":self.rt.config.user_table,"Key":Key::user(&self.state.sub,format!("CLIENT#{id}"))})).await?;
        }
        self.rt
            .service
            .repository
            .store
            .execute(
                Operation::Delete,
                json!({"TableName":self.rt.config.client_directory.table_name,"Key":self.rt.config.client_directory.key(company)?}),
            )
            .await?;
        let restored = self.state.tokens.as_ref().unwrap();
        if restored["accessToken"] == old["accessToken"] {
            return Err("Switching did not issue a new token".into());
        }
        let current = self.rt.service.providers.token(
            &first,
            string(restored, "accessToken")?,
            "access",
            false,
        )?;
        let first_token = self.rt.service.providers.token(
            &first,
            string(&old, "accessToken")?,
            "access",
            false,
        )?;
        if current.switch_id.is_none() || current.switch_id == first_token.switch_id {
            return Err("Return to A reused the original switch id".into());
        }
        for path in ["/auth/profile", "/auth/validate-selection"] {
            let method = if path.ends_with("validate-selection") {
                "POST"
            } else {
                "GET"
            };
            if self
                .request_as(
                    &first.origins[0],
                    &first.id,
                    Some(string(&old, "accessToken")?),
                    path,
                    method,
                    json!({}),
                )
                .await?
                .0
                != 403
            {
                return Err("Return to A revived its original token".into());
            }
        }
        let validated = self
            .api("/auth/validate-selection", "POST", json!({}))
            .await?;
        if validated["valid"] != true
            || validated["applicationId"] != first.id
            || validated["clientId"] != "acceptance-client"
            || validated["switchId"].as_str() != current.switch_id.as_deref()
        {
            return Err("Consumer validation did not return current selected scope".into());
        }
        for hint in ["", second.id.as_str()] {
            if self
                .request_as(
                    &first.origins[0],
                    hint,
                    Some(string(restored, "accessToken")?),
                    "/auth/validate-selection",
                    "POST",
                    json!({}),
                )
                .await?
                .0
                != 403
            {
                return Err(
                    "Consumer check accepted a missing or mismatched application header".into(),
                );
            }
        }
        private(
            &self.directory.join("selection-v015.json"),
            &serde_json::to_vec_pretty(
                &json!({"passed":true,"poolId":self.rt.config.pool_id,"roundTrip":"A→B→A","freshSwitchIds":true,"originalATokenRefusedAfterReturn":true,"consumerEarlierTokenRefused":true,"consumerCurrentTokenAccepted":true,"consumerMissingHeaderRefused":true,"consumerWrongApplicationRefused":true,"method":"Authenticated POST /auth/validate-selection through public HTTPS"}),
            )?,
        )?;
        let result = json!({"passed":true,"poolId":self.rt.config.pool_id,"sharedCognitoClient":true,"applicationSwitch":true,"companySwitch":true,"earlierApplicationTokenRefused":true,"earlierCompanyTokenRefused":true,"independentApplicationRoles":true,"differentApplicationPolicyStores":first.policy_store_id!=second.policy_store_id,"crossVendorSelectionRefused":true,"selectionRestored":true,"method":"Public CloudFront/API Gateway with real Cognito and AVP"});
        private(
            &self.directory.join("portal-switches.json"),
            &serde_json::to_vec_pretty(&result)?,
        )?;
        Ok(())
    }
    pub(super) async fn brand_two_start(&self) -> Result<()> {
        let other = self
            .rt
            .config
            .applications
            .iter()
            .find(|app| app.id == "portal-two")
            .ok_or("Second brand missing")?;
        let (status, brand) = self
            .request_as(
                &other.origins[0],
                &other.id,
                None,
                "/auth/brand",
                "POST",
                json!({}),
            )
            .await?;
        if status != 200
            || brand["vendor"] != other.vendor
            || brand["loginBranding"]["displayName"] != other.login_branding.display_name
        {
            return Err("Second brand resolved incorrectly".into());
        }
        if self
            .request_as(
                "https://unknown.invalid",
                &self.app().id,
                None,
                "/auth/brand",
                "POST",
                json!({}),
            )
            .await?
            .0
            != 403
        {
            return Err("Unknown origin was accepted".into());
        }
        if self
            .request_as(
                &other.origins[0],
                &other.id,
                self.state
                    .tokens
                    .as_ref()
                    .and_then(|tokens| tokens["accessToken"].as_str()),
                "/auth/profile",
                "GET",
                Value::Null,
            )
            .await?
            .0
            != 401
        {
            return Err("A token crossed brand boundaries".into());
        }
        let (status, begin) = self
            .request_as(
                &other.origins[0],
                &other.id,
                None,
                "/auth/passkey/discover/begin",
                "POST",
                json!({}),
            )
            .await?;
        if status != 200 {
            return Err("Second brand discovery failed".into());
        }
        let credential = self
            .state
            .credential
            .as_ref()
            .ok_or("First brand passkey missing")?;
        let (status, _) = self
            .request_as(
                &other.origins[0],
                &other.id,
                None,
                "/auth/passkey/discover/resolve-identity",
                "POST",
                json!({"challengeId":begin["challengeId"],"credentialId":credential.credential_id}),
            )
            .await?;
        if status == 200 {
            return Err("First brand passkey was accepted on the second brand".into());
        }
        let (status, start) = self
            .request_as(
                &other.origins[0],
                &other.id,
                None,
                "/auth/start",
                "POST",
                json!({"email":self.state.email}),
            )
            .await?;
        if status != 200 || start["step"]["challenge"]["kind"] != "emailCode" {
            return Err("Second brand reused the first brand passkey/login".into());
        }
        private(
            &self.directory.join("brand-two-session.secret.json"),
            &serde_json::to_vec(&start)?,
        )?;
        Ok(())
    }
    pub(super) async fn brand_two_answer(&self, code: &str) -> Result<()> {
        let other = self
            .rt
            .config
            .applications
            .iter()
            .find(|app| app.id == "portal-two")
            .ok_or("Second brand missing")?;
        let start: Value = serde_json::from_slice(&fs::read(
            self.directory.join("brand-two-session.secret.json"),
        )?)?;
        let (status,result)=self.request_as(&other.origins[0],&other.id,None,"/auth/answer","POST",json!({"username":start["username"],"session":start["step"]["challenge"]["session"],"answer":{"kind":"emailCode","code":code}})).await?;
        if status != 200 {
            return Err(format!("Second brand sign-in returned {status}").into());
        }
        let token = self.rt.service.providers.token(
            other,
            string(&result["tokens"], "accessToken")?,
            "access",
            false,
        )?;
        if token.vendor != other.vendor || token.sub != self.state.sub {
            return Err("Second brand token vendor/identity differs".into());
        }
        if self
            .request_as(
                &other.origins[0],
                &other.id,
                Some(string(&result["tokens"], "accessToken")?),
                "/auth/select-client",
                "POST",
                json!({"applicationId":other.id,"clientId":"acceptance-client"}),
            )
            .await?
            .0
            != 403
        {
            return Err("Second brand selected the first brand company".into());
        }
        let proof = json!({"passed":true,"poolId":self.rt.config.pool_id,"brands":2,"vendorClaimsVerified":true,"unknownOriginRefused":true,"crossBrandTokenRefused":true,"crossBrandPasskeyRefused":true,"freshBrandSignIn":true,"crossBrandCompanyRefused":true,"firstSender":self.app().sender_identity,"secondSender":other.sender_identity});
        private(
            &self.directory.join("brand-proof.json"),
            &serde_json::to_vec_pretty(&proof)?,
        )?;
        Ok(())
    }
}
