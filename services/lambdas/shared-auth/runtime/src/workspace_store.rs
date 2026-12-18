//! Workspace operation port. Inputs are DynamoDB document values; AWS conversion is
//! confined to the transport. Expressions preserve the reference concurrency rules.
use crate::workspace_records::*;
use async_trait::async_trait;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoreError {
    Invalid,
    NotFound,
    Conflict,
    TransactionConflict,
    RateLimited,
    Unavailable,
}
impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Authentication store {self:?}")
    }
}
impl std::error::Error for StoreError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    Get,
    Put,
    Update,
    Delete,
    Query,
    Scan,
    Transact,
}
#[async_trait]
pub trait DocumentStore: Send + Sync {
    /// Conditional rejection must remain Conflict; transport failures Unavailable.
    async fn execute(&self, operation: Operation, input: Value) -> Result<Value, StoreError>;
}
pub struct Repository<S> {
    pub store: S,
    pub users: String,
    pub exchanges: String,
    pub audit: String,
    /// Ours (NOTICE.md item 3): the tables that say a person has something to lose.
    pub stake: Vec<crate::step_up::StakeProbe>,
}
fn encode(value: impl Serialize) -> Result<Value, StoreError> {
    serde_json::to_value(value).map_err(|_| StoreError::Invalid)
}
fn decode<T: DeserializeOwned>(value: Value) -> Result<T, StoreError> {
    serde_json::from_value(value).map_err(|_| StoreError::Unavailable)
}
impl<S: DocumentStore> Repository<S> {
    async fn call(&self, op: Operation, mut input: Value) -> Result<Value, StoreError> {
        input["TableName"] = self.users.clone().into();
        self.store.execute(op, input).await
    }
    pub async fn get<T: DeserializeOwned>(
        &self,
        key: Key,
        consistent: bool,
    ) -> Result<Option<T>, StoreError> {
        let output = self
            .call(
                Operation::Get,
                json!({"Key":key,"ConsistentRead":consistent}),
            )
            .await?;
        match output.get("Item") {
            None => Ok(None),
            Some(v) => decode(v.clone()).map(Some),
        }
    }
    pub async fn query<T: DeserializeOwned>(&self, input: Value) -> Result<Vec<T>, StoreError> {
        let mut input = input;
        let mut items = Vec::new();
        loop {
            let output = self.call(Operation::Query, input.clone()).await?;
            let page = output
                .get("Items")
                .ok_or(StoreError::Unavailable)?
                .as_array()
                .ok_or(StoreError::Unavailable)?;
            for item in page {
                items.push(decode(item.clone())?);
            }
            match output.get("LastEvaluatedKey") {
                Some(key) if key.as_object().is_some_and(|k| !k.is_empty()) => {
                    input["ExclusiveStartKey"] = key.clone()
                }
                _ => return Ok(items),
            }
        }
    }
    pub async fn user_rows<T: DeserializeOwned>(
        &self,
        sub: &str,
        prefix: &str,
        consistent: bool,
    ) -> Result<Vec<T>, StoreError> {
        self.query(json!({"KeyConditionExpression":"pk = :pk AND begins_with(sk, :skPrefix)",
            "ExpressionAttributeValues":{":pk":format!("USER#{sub}"),":skPrefix":prefix},"ConsistentRead":consistent})).await
    }
    pub async fn members<T: DeserializeOwned>(&self, sk: &str) -> Result<Vec<T>, StoreError> {
        let mut input = json!({"FilterExpression":"#sk = :sk","ExpressionAttributeNames":{"#sk":"sk"},"ExpressionAttributeValues":{":sk":sk}});
        let mut rows = Vec::new();
        loop {
            let result = self.call(Operation::Scan, input.clone()).await?;
            for row in result["Items"].as_array().ok_or(StoreError::Unavailable)? {
                rows.push(decode(row.clone())?);
            }
            match result.get("LastEvaluatedKey") {
                Some(key) if key.as_object().is_some_and(|k| !k.is_empty()) => {
                    input["ExclusiveStartKey"] = key.clone()
                }
                _ => return Ok(rows),
            }
        }
    }
    /// Contact copies on other rows cannot resolve a login: constrain to PROFILE.
    pub async fn profile_by_email(&self, email: &str) -> Result<Option<Profile>, StoreError> {
        let email = normalize_email(email);
        let matches: Vec<Profile> = self
            .query(json!({"IndexName":"email-index",
            "KeyConditionExpression":"email = :email AND sk = :profile",
            "ExpressionAttributeValues":{":email":email,":profile":"PROFILE"}}))
            .await?;
        if matches.len() > 1 {
            return Err(StoreError::Conflict);
        }
        let Some(row) = matches.into_iter().next() else {
            return Ok(None);
        };
        // GSI propagation can lag an email change. Re-read the authoritative row.
        let current: Option<Profile> = self.get(row.key, true).await?;
        Ok(current.filter(|r| r.email == email && r.key.sk == "PROFILE"))
    }
    pub async fn put_profile(&self, row: &Profile) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    pub async fn put_app_grant(&self, row: &AppGrant) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    pub async fn put_membership(&self, row: &ClientMembership) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    pub async fn put_credential(&self, row: &Credential) -> Result<(), StoreError> {
        self.call(
            Operation::Put,
            json!({"Item":encode(row)?,
            "ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}),
        )
        .await
        .map(|_| ())
    }
    pub async fn credential(&self, id: &str) -> Result<Option<Credential>, StoreError> {
        let result = self
            .call(
                Operation::Query,
                json!({"KeyConditionExpression":"credentialId = :cid",
            "ExpressionAttributeValues":{":cid":id},"IndexName":"credentialId-index","Limit":1}),
            )
            .await?;
        let items = result["Items"].as_array().ok_or(StoreError::Unavailable)?;
        items.first().cloned().map(decode).transpose()
    }
    pub async fn record_use(
        &self,
        sub: &str,
        id: &str,
        counter: u32,
        now: &Instant,
    ) -> Result<(), StoreError> {
        self.call(Operation::Update, json!({"Key":Key::passkey(sub,id),
            "UpdateExpression":"SET #c = :c, updatedAt = :now, lastUsedAt = :now",
            "ExpressionAttributeNames":{"#c":"counter"},"ExpressionAttributeValues":{":c":counter,":now":now.iso}})).await.map(|_| ())
    }
    pub async fn delete_credential(&self, sub: &str, id: &str) -> Result<(), StoreError> {
        // Ownership is established by the authenticated caller's sub in the key.
        self.call(Operation::Delete, json!({"Key":Key::passkey(sub,id)}))
            .await
            .map(|_| ())
    }
    pub async fn put_challenge(&self, row: &Challenge) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    pub async fn challenge(&self, id: &str, now: u64) -> Result<Option<Challenge>, StoreError> {
        Ok(self
            .get::<Challenge>(Key::challenge(id), false)
            .await?
            .filter(|v| !v.expired(now)))
    }
    pub async fn delete_challenge(&self, id: &str) -> Result<(), StoreError> {
        self.call(Operation::Delete, json!({"Key":Key::challenge(id)}))
            .await
            .map(|_| ())
    }
    /// Increment even over the limit, preserving the first TTL in the bucket.
    /// The discovery caller rejects a returned count greater than five.
    pub async fn resolve_attempt(&self, credential: &str, now: u64) -> Result<u64, StoreError> {
        let result = self
            .call(
                Operation::Update,
                json!({
            "Key":{"pk":format!("RESOLVE_ATTEMPT#{credential}"),"sk":format!("WINDOW#{}",now/60)},
            "UpdateExpression":"ADD #c :one SET #ttl = if_not_exists(#ttl, :ttl)",
            "ExpressionAttributeNames":{"#c":"count","#ttl":"ttl"},
            "ExpressionAttributeValues":{":one":1,":ttl":now+300},"ReturnValues":"UPDATED_NEW"}),
            )
            .await?;
        result["Attributes"]["count"]
            .as_u64()
            .ok_or(StoreError::Unavailable)
    }
    /// Ours (crate::settings, HARDENING M7): records one code e-mail on the person's cap row if the cap allows it.
    /// `Ok(false)` means don't send: the cap says no, or a concurrent e-mail changed the row first (the write's
    /// condition repeats the decision, so that one fails as Conflict).
    pub async fn reserve_code_send(
        &self,
        sub: &str,
        settings: &crate::settings::Settings,
        now: u64,
    ) -> Result<bool, StoreError> {
        let (pk, sk) = crate::settings::send_key(sub);
        self.reserve_send(&pk, sk, settings, now).await
    }
    /// The cap on any cap row: a person's, or an address's for sign-up (crate::signup).
    pub async fn reserve_send(
        &self,
        pk: &str,
        sk: &str,
        settings: &crate::settings::Settings,
        now: u64,
    ) -> Result<bool, StoreError> {
        let key = json!({"pk":pk,"sk":sk});
        let read = self
            .call(Operation::Get, json!({"Key":key,"ConsistentRead":true}))
            .await?;
        let history: crate::settings::SendHistory = match read.get("Item") {
            None => Default::default(),
            Some(v) => decode(v.clone())?,
        };
        let Some(write) = settings.send_write(settings.send_decision(&history, now), now) else {
            return Ok(false);
        };
        let names: serde_json::Map<String, Value> = write
            .names
            .iter()
            .map(|(k, v)| ((*k).to_owned(), Value::from(*v)))
            .collect();
        let values: serde_json::Map<String, Value> = write
            .values
            .iter()
            .map(|(k, v)| ((*k).to_owned(), Value::from(*v)))
            .collect();
        match self
            .call(
                Operation::Update,
                json!({"Key":key,"UpdateExpression":write.update,"ConditionExpression":write.condition,
                "ExpressionAttributeNames":names,"ExpressionAttributeValues":values}),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(StoreError::Conflict) => Ok(false),
            Err(e) => Err(e),
        }
    }
    // Ours: sign-up (crate::signup, NOTICE.md item 4).
    pub async fn put_signup_attempt(
        &self,
        row: &crate::signup::SignupAttempt,
    ) -> Result<(), StoreError> {
        self.call(
            Operation::Put,
            json!({"Item":encode(row)?,"ConditionExpression":"attribute_not_exists(pk)"}),
        )
        .await
        .map(|_| ())
    }
    /// One try, taken only within the tries, after the wait and before the expiry. `Ok(false)` means no try left.
    pub async fn take_signup_try(
        &self,
        id: &str,
        settings: &crate::settings::Settings,
        now: u64,
    ) -> Result<bool, StoreError> {
        match self
            .call(
                Operation::Update,
                json!({"Key":crate::signup::attempt_key(id),
                "UpdateExpression":"SET #t = #t + :one, #nb = :nb",
                "ConditionExpression":"attribute_exists(pk) AND #t < :max AND #nb <= :now AND #exp > :now",
                "ExpressionAttributeNames":{"#t":"tries","#nb":"notBefore","#exp":"expiresAt"},
                "ExpressionAttributeValues":{":one":1,":max":settings.code_tries,":now":now,
                    ":nb":now + u64::from(settings.wrong_code_wait_seconds)}}),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(StoreError::Conflict) => Ok(false),
            Err(e) => Err(e),
        }
    }
    /// The right code's attempt, taken off once.
    pub async fn consume_signup_attempt(&self, id: &str) -> Result<bool, StoreError> {
        match self
            .call(
                Operation::Delete,
                json!({"Key":crate::signup::attempt_key(id),"ConditionExpression":"attribute_exists(pk)"}),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(StoreError::Conflict) => Ok(false),
            Err(e) => Err(e),
        }
    }
    /// The new account's rows, together or not at all, none overwriting a row already there.
    pub async fn put_signup_account(
        &self,
        profile: &Profile,
        grant: &AppGrant,
        member: &ClientMembership,
    ) -> Result<(), StoreError> {
        let put = |item: Value| {
            json!({"Put":{"TableName":self.users,"Item":item,
            "ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}})
        };
        self.call(
            Operation::Transact,
            json!({"TransactItems":[put(encode(profile)?),put(encode(grant)?),put(encode(member)?)]}),
        )
        .await
        .map(|_| ())
    }
    pub async fn put_signup_ticket(
        &self,
        row: &crate::signup::SignupTicket,
    ) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    /// The ticket, taken off once, only if it matches and is unexpired.
    pub async fn consume_signup_ticket(
        &self,
        sub: &str,
        hash: &str,
        now: u64,
    ) -> Result<bool, StoreError> {
        match self
            .call(
                Operation::Delete,
                json!({"Key":crate::signup::ticket_key(sub),
                "ConditionExpression":"#h = :h AND #ttl > :now",
                "ExpressionAttributeNames":{"#h":"ticketHash","#ttl":"ttl"},
                "ExpressionAttributeValues":{":h":hash,":now":now}}),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(StoreError::Conflict) => Ok(false),
            Err(e) => Err(e),
        }
    }
    // Ours: the step-up facts (crate::step_up, NOTICE.md item 3).
    pub async fn put_session_fact(
        &self,
        row: &crate::step_up::SessionFact,
    ) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(row)?}))
            .await
            .map(|_| ())
    }
    /// The new passkey's row with how it was added and, when young, until when, in the one conditional put
    /// `put_credential` makes, so a passkey is never stored without its cool-off.
    pub async fn put_credential_marked(
        &self,
        row: &Credential,
        via: &str,
        young_until: Option<u64>,
    ) -> Result<(), StoreError> {
        let mut item = encode(row)?;
        item["registeredVia"] = via.into();
        if let Some(until) = young_until {
            item["youngUntil"] = until.into();
        }
        self.call(
            Operation::Put,
            json!({"Item":item,
            "ConditionExpression":"attribute_not_exists(pk) AND attribute_not_exists(sk)"}),
        )
        .await
        .map(|_| ())
    }
    /// `holdUntil` or `signingSuspendedUntil` on the person's `RECOVERY` row, never shortening one already running: a
    /// longer one fails the condition and stands.
    pub async fn extend_hold(
        &self,
        sub: &str,
        attribute: &str,
        until: u64,
    ) -> Result<(), StoreError> {
        match self
            .call(
                Operation::Update,
                json!({"Key":crate::step_up::recovery_key(sub),
                "UpdateExpression":"SET #a = :u","ConditionExpression":"attribute_not_exists(#a) OR #a < :u",
                "ExpressionAttributeNames":{"#a":attribute},"ExpressionAttributeValues":{":u":until}}),
            )
            .await
        {
            Ok(_) | Err(StoreError::Conflict) => Ok(()),
            Err(e) => Err(e),
        }
    }
    /// Whether any stake table holds a row for the person. Reads only the key.
    pub async fn has_stake(&self, sub: &str) -> Result<bool, StoreError> {
        for probe in &self.stake {
            let mut key = serde_json::Map::new();
            key.insert(probe.partition_key.clone(), sub.into());
            key.insert(probe.sort_key.clone(), probe.sort_value.clone().into());
            let read = self
                .store
                .execute(
                    Operation::Get,
                    json!({"TableName":probe.table,"Key":key,"ConsistentRead":true,
                    "ProjectionExpression":"#p","ExpressionAttributeNames":{"#p":probe.partition_key}}),
                )
                .await?;
            if read.get("Item").is_some_and(|v| !v.is_null()) {
                return Ok(true);
            }
        }
        Ok(false)
    }
    pub async fn put_selection(&self, row: &Selection, now: u64) -> Result<(), StoreError> {
        self.call(
            Operation::Put,
            json!({"Item":encode(row)?,
            "ConditionExpression":"attribute_not_exists(pk) OR ((#kind = :clientKind OR #kind = :appKind) AND #ttl > :now)",
            "ExpressionAttributeNames":{"#kind":"kind","#ttl":"ttl"},
            "ExpressionAttributeValues":{":clientKind":"client",":appKind":"application",":now":now}}),
        )
        .await
        .map(|_| ())
    }
    pub async fn start_email(
        &self,
        pending: &PendingEmailChange,
        now: &Instant,
        cutoff_iso: &str,
    ) -> Result<(), StoreError> {
        self.call(Operation::Put, json!({"Item":encode(pending)?,
            "ConditionExpression":"attribute_not_exists(pk) OR (createdAt <= :cutoff AND (#step <> :claim OR #ttl <= :now) AND (attribute_not_exists(cognitoUpdated) OR cognitoUpdated = :notUpdated))",
            "ExpressionAttributeNames":{"#step":"step","#ttl":"ttl"},
            "ExpressionAttributeValues":{":cutoff":cutoff_iso,":claim":"verifying-new",":now":now.epoch_seconds,":notUpdated":false}})).await.map(|_| ())
    }
    /// Each verification write fences the exact request, code, step and lifetime.
    pub async fn email_write(
        &self,
        pending: &PendingEmailChange,
        now: u64,
        mut values: Value,
        expression: &str,
    ) -> Result<(), StoreError> {
        let field = match pending.step {
            EmailStep::VerifyCurrent => "currentOtp",
            EmailStep::VerifyNew => "newOtp",
            _ => return Err(StoreError::Invalid),
        };
        let hash = match pending.step {
            EmailStep::VerifyCurrent => &pending.current_otp,
            _ => pending.new_otp.as_ref().ok_or(StoreError::Invalid)?,
        };
        let base = json!({":changeId":pending.change_id,":newEmail":pending.new_email,":expected":pending.step,
            ":otp":hash,":now":now,":limit":5,":notUpdated":false});
        values
            .as_object_mut()
            .ok_or(StoreError::Invalid)?
            .extend(base.as_object().unwrap().clone());
        self.call(Operation::Update, json!({"Key":pending.key,"UpdateExpression":expression,
            "ConditionExpression":"changeId = :changeId AND newEmail = :newEmail AND #step = :expected AND #otp = :otp AND #ttl > :now AND (attribute_not_exists(attempts) OR attempts < :limit) AND (attribute_not_exists(cognitoUpdated) OR cognitoUpdated = :notUpdated)",
            "ExpressionAttributeNames":{"#step":"step","#otp":field,"#ttl":"ttl"},"ExpressionAttributeValues":values})).await.map(|_| ())
    }
    pub async fn wrong_email_code(
        &self,
        pending: &PendingEmailChange,
        now: u64,
    ) -> Result<(), StoreError> {
        self.email_write(
            pending,
            now,
            json!({":zero":0,":one":1}),
            "SET attempts = if_not_exists(attempts, :zero) + :one",
        )
        .await
    }
    pub async fn verified_current_email(
        &self,
        pending: &PendingEmailChange,
        new_code: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        if pending.step != EmailStep::VerifyCurrent {
            return Err(StoreError::Invalid);
        }
        self.email_write(
            pending,
            now,
            json!({":n":hash_otp(new_code),":s":"verify-new",":nextTtl":now+900,":zero":0}),
            "SET newOtp = :n, #step = :s, #ttl = :nextTtl, attempts = :zero",
        )
        .await
    }
    pub async fn claim_new_email(
        &self,
        pending: &PendingEmailChange,
        now: u64,
    ) -> Result<(), StoreError> {
        if pending.step != EmailStep::VerifyNew {
            return Err(StoreError::Invalid);
        }
        self.email_write(pending, now, json!({":claim":"verifying-new",":claimTtl":now+900,":zero":0,":one":1}),
            "SET #step = :claim, #ttl = :claimTtl, attempts = if_not_exists(attempts, :zero) + :one").await
    }
    pub async fn resend_email(
        &self,
        pending: &PendingEmailChange,
        code: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let (field, count, recipient, value) = match pending.step {
            EmailStep::VerifyCurrent => (
                "currentOtp",
                "currentResendCount",
                "currentEmail",
                &pending.current_email,
            ),
            EmailStep::VerifyNew => ("newOtp", "resendCount", "newEmail", &pending.new_email),
            _ => return Err(StoreError::Invalid),
        };
        let old = if field == "currentOtp" {
            &pending.current_otp
        } else {
            pending.new_otp.as_ref().ok_or(StoreError::Invalid)?
        };
        self.call(Operation::Update, json!({"Key":pending.key,
            "UpdateExpression":format!("SET {field} = :newOtp, #ttl = :newTtl, {count} = if_not_exists({count}, :zero) + :one"),
            "ConditionExpression":format!("changeId = :changeId AND newEmail = :newEmail AND {recipient} = :recipient AND #step = :step AND {field} = :oldOtp AND #ttl > :now AND (attribute_not_exists({count}) OR {count} = :zero OR #ttl <= :cooldown) AND (attribute_not_exists(attempts) OR attempts < :attemptLimit) AND (attribute_not_exists({count}) OR {count} < :limit) AND (attribute_not_exists(cognitoUpdated) OR cognitoUpdated = :notUpdated)"),
            "ExpressionAttributeNames":{"#step":"step","#ttl":"ttl"},
            "ExpressionAttributeValues":{":changeId":pending.change_id,":newEmail":pending.new_email,":recipient":value,":step":pending.step,":oldOtp":old,
                ":now":now,":cooldown":now+900-30,":limit":3,":attemptLimit":5,":notUpdated":false,":newOtp":hash_otp(code),":newTtl":now+900,":zero":0,":one":1}})).await.map(|_| ())
    }
    pub async fn revert_email_claim(&self, pending: &PendingEmailChange) -> Result<(), StoreError> {
        self.call(Operation::Update, json!({"Key":pending.key,
            "UpdateExpression":"SET #step = :previous, #ttl = :originalTtl",
            "ConditionExpression":"changeId = :changeId AND newEmail = :newEmail AND #step = :claim",
            "ExpressionAttributeNames":{"#step":"step","#ttl":"ttl"},
            "ExpressionAttributeValues":{":changeId":pending.change_id,":newEmail":pending.new_email,
                ":claim":"verifying-new",":previous":"verify-new",":originalTtl":pending.ttl}})).await.map(|_| ())
    }
    pub async fn email_recovery_marker(
        &self,
        pending: &PendingEmailChange,
        now: u64,
    ) -> Result<(), StoreError> {
        self.call(Operation::Update, json!({"Key":pending.key,
            "UpdateExpression":"SET cognitoUpdated = :t, #ttl = :recoveryTtl",
            "ConditionExpression":"changeId = :changeId AND newEmail = :newEmail AND #step = :claim AND #ttl > :now",
            "ExpressionAttributeNames":{"#step":"step","#ttl":"ttl"},
            "ExpressionAttributeValues":{":t":true,":now":now,":recoveryTtl":now+86400,":changeId":pending.change_id,":newEmail":pending.new_email,":claim":"verifying-new"}})).await.map(|_| ())
    }
    fn email_fence(&self, pending: &PendingEmailChange) -> Result<Value, StoreError> {
        if pending.cognito_updated != Some(true) || normalize_email(&pending.new_email).is_empty() {
            return Err(StoreError::Invalid);
        }
        Ok(json!({"TableName":self.users,"Key":pending.key,
            "ConditionExpression":"cognitoUpdated = :updated AND newEmail = :newEmail AND changeId = :changeId",
            "ExpressionAttributeValues":{":updated":true,":newEmail":pending.new_email,":changeId":pending.change_id}}))
    }
    async fn email_transaction(&self, actions: Value) -> Result<(), StoreError> {
        for attempt in 0..=4 {
            match self
                .store
                .execute(Operation::Transact, json!({"TransactItems":actions}))
                .await
            {
                Err(StoreError::TransactionConflict) if attempt < 4 => {
                    tokio::time::sleep(std::time::Duration::from_millis(25 * (1 << attempt))).await;
                }
                result => return result.map(|_| ()),
            }
        }
        Err(StoreError::Unavailable)
    }
    /// Preserve Workspace's fence at every stage, including recovery after a crash.
    /// Change 3 collapses the old Rep membership prefix into CLIENT#.
    pub async fn finalize_email(
        &self,
        sub: &str,
        pending: &PendingEmailChange,
        now: &Instant,
    ) -> Result<String, StoreError> {
        if pending.key != Key::user(sub, "PENDING_EMAIL_CHANGE") {
            return Err(StoreError::Invalid);
        }
        let fence = self.email_fence(pending)?;
        let email = normalize_email(&pending.new_email);
        self.email_transaction(json!([
            {"ConditionCheck":fence},
            {"Update":{"TableName":self.users,"Key":Key::user(sub,"PROFILE"),
                "UpdateExpression":"SET email = :email, updatedAt = :updatedAt",
                "ExpressionAttributeValues":{":email":email,":updatedAt":now.iso}}}
        ]))
        .await?;
        let keys: Vec<Key> = self
            .query(
                json!({"KeyConditionExpression":"pk = :pk AND begins_with(sk, :skPrefix)",
            "ExpressionAttributeValues":{":pk":format!("USER#{sub}"),":skPrefix":"CLIENT#"},
            "ConsistentRead":true,"ProjectionExpression":"pk, sk"}),
            )
            .await?;
        for key in keys {
            let result = self.email_transaction(json!([
                {"ConditionCheck":fence},
                {"Update":{"TableName":self.users,"Key":key,"UpdateExpression":"SET email = :email",
                    "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)","ExpressionAttributeValues":{":email":email}}}
            ])).await;
            if result == Err(StoreError::Conflict) {
                let current: Option<PendingEmailChange> =
                    self.get(pending.key.clone(), true).await?;
                if current.as_ref().is_some_and(|v| {
                    v.cognito_updated == Some(true)
                        && v.new_email == pending.new_email
                        && v.change_id == pending.change_id
                }) && self.get::<Value>(key, true).await?.is_none()
                {
                    continue;
                }
            }
            result?;
        }
        match self.call(Operation::Delete, fence).await {
            Ok(_) | Err(StoreError::Conflict) => Ok(email),
            Err(e) => Err(e),
        }
    }
    pub async fn store_exchange(&self, row: &ExchangeCode) -> Result<(), StoreError> {
        self.store
            .execute(
                Operation::Put,
                json!({"TableName":self.exchanges,"Item":encode(row)?}),
            )
            .await
            .map(|_| ())
    }
    pub async fn redeem_exchange(
        &self,
        code: &str,
        state: &str,
        verifier: &str,
        redirect: &str,
        origin: &str,
        now: u64,
    ) -> Result<Tokens, StoreError> {
        let redirect_origin = url::Url::parse(redirect)
            .map_err(|_| StoreError::NotFound)?
            .origin()
            .ascii_serialization();
        if redirect_origin != origin {
            return Err(StoreError::NotFound);
        }
        let output = self.store.execute(Operation::Delete, json!({"TableName":self.exchanges,"Key":{"code":code},
            "ConditionExpression":"attribute_exists(#code) AND #ttl > :now AND #version = :version AND #state = :state AND verifier = :verifier AND redirectUri = :redirectUri AND portalOrigin = :portalOrigin",
            "ExpressionAttributeNames":{"#code":"code","#ttl":"ttl","#version":"protocolVersion","#state":"state"},
            "ExpressionAttributeValues":{":now":now,":version":2,":state":state,":verifier":verifier,":redirectUri":redirect,":portalOrigin":origin},
            "ReturnValues":"ALL_OLD"})).await.map_err(|e| if e==StoreError::Conflict { StoreError::NotFound } else { e })?;
        let row: ExchangeCode = decode(output["Attributes"].clone())?;
        if row.code != code {
            return Err(StoreError::Unavailable);
        }
        Ok(row.tokens)
    }
}
