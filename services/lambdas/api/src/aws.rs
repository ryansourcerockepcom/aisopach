//! The AWS and Stripe sides of ais-api's three traits, and the cold-start load of configuration and secrets
//! from SSM. Names come from the Lambda's environment, which deploy/ sets; nothing here names a resource.

use std::time::Duration;

use account::{Entry, Ledger, Licence, Plan};
use aws_sdk_dynamodb::types::AttributeValue;
use aws_sdk_s3::presigning::PresigningConfig;

use crate::assist::Job;
use crate::{
    CheckoutItem, Claude, Config, Jobs, Objects, Payments, Promo, PromoSpec, Store, Subscriber,
};

fn env(name: &str) -> Result<String, String> {
    std::env::var(name).map_err(|_| format!("{name} is not set"))
}

/// Reads `/<prefix>/config` (JSON, a `Config`) alone: what ais-assist needs.
pub async fn load_config(sdk: &aws_config::SdkConfig) -> Result<Config, String> {
    let prefix = env("AIS_SSM_PREFIX")?;
    serde_json::from_str(&secret(sdk, &format!("{prefix}/config")).await?)
        .map_err(|e| format!("config: {e}"))
}

/// Reads `/<prefix>/config` (JSON, a `Config`) and the two Stripe secrets (SecureString). A Stripe secret
/// that is not set comes back empty rather than stopping the API from starting.
pub async fn load(sdk: &aws_config::SdkConfig) -> Result<(Config, String, String), String> {
    let ssm = aws_sdk_ssm::Client::new(sdk);
    let get = |name: String| {
        let ssm = ssm.clone();
        async move {
            ssm.get_parameter()
                .name(&name)
                .with_decryption(true)
                .send()
                .await
                .map_err(|e| format!("ssm {name}: {e}"))?
                .parameter
                .and_then(|p| p.value)
                .ok_or(format!("ssm {name} is empty"))
        }
    };
    let prefix = env("AIS_SSM_PREFIX")?;
    let cfg: Config = serde_json::from_str(&get(format!("{prefix}/config")).await?)
        .map_err(|e| format!("config: {e}"))?;
    // Stripe is optional until Ryan puts the keys: without them the API still serves licences, credits and teams,
    // and only the Stripe calls (checkout, promo codes, the webhook) refuse. Any other SSM error still stops it.
    let optional = |name: String| {
        let ssm = ssm.clone();
        async move {
            match ssm
                .get_parameter()
                .name(&name)
                .with_decryption(true)
                .send()
                .await
            {
                Ok(out) => Ok(out.parameter.and_then(|p| p.value).unwrap_or_default()),
                Err(e)
                    if e.as_service_error()
                        .is_some_and(|se| se.is_parameter_not_found()) =>
                {
                    eprintln!("ssm {name} is not set: Stripe calls will refuse until it is");
                    Ok(String::new())
                }
                Err(e) => Err(format!("ssm {name}: {e}")),
            }
        }
    };
    let key = optional(format!("{prefix}/stripe/secret-key")).await?;
    let hook = optional(format!("{prefix}/stripe/webhook-secret")).await?;
    Ok((cfg, key, hook))
}

// ---------- SES ----------

/// Email to the site's owner (`access`): from and to come from the environment, never from a request.
pub struct Ses {
    client: aws_sdk_ses::Client,
    from: Result<String, String>,
    to: Result<String, String>,
}

impl Ses {
    /// A missing address fails the access request that needs it, not the whole API's start.
    pub fn new(sdk: &aws_config::SdkConfig) -> Self {
        Ses {
            client: aws_sdk_ses::Client::new(sdk),
            from: env("AIS_MAIL_FROM"),
            to: env("AIS_ACCESS_TO"),
        }
    }
}

impl Ses {
    async fn email(
        &self,
        from: String,
        to: &str,
        reply_to: &str,
        subject: &str,
        text: &str,
    ) -> Result<(), String> {
        use aws_sdk_ses::types::{Body, Content, Destination, Message};
        let content = |s: &str| {
            Content::builder()
                .data(s)
                .charset("UTF-8")
                .build()
                .map_err(|e| e.to_string())
        };
        self.client
            .send_email()
            .source(from)
            .destination(Destination::builder().to_addresses(to).build())
            .reply_to_addresses(reply_to)
            .message(
                Message::builder()
                    .subject(content(subject)?)
                    .body(Body::builder().text(content(text)?).build())
                    .build(),
            )
            .send()
            .await
            .map_err(|e| format!("ses: {}", aws_sdk_ses::error::DisplayErrorContext(&e)))?;
        Ok(())
    }
}

impl crate::access::Mail for Ses {
    async fn send(&self, reply_to: &str, subject: &str, text: &str) -> Result<(), String> {
        let (from, to) = (self.from.clone()?, self.to.clone()?);
        self.email(
            format!("AIsopach website <{from}>"),
            &to,
            reply_to,
            subject,
            text,
        )
        .await
    }
}

impl crate::corestake::HolderMail for Ses {
    async fn send_to(
        &self,
        from_name: &str,
        to: &str,
        reply_to: &str,
        subject: &str,
        text: &str,
    ) -> Result<(), String> {
        let from = self.from.clone()?;
        // The name is quoted, so only characters that are safe inside quotes stay. It always says who delivers it.
        let name: String = from_name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || " .,&'()-".contains(*c))
            .take(80)
            .collect();
        self.email(
            format!("\"{} via AIsopach\" <{from}>", name.trim()),
            to,
            reply_to,
            subject,
            text,
        )
        .await
    }
}

// ---------- DynamoDB ----------

/// One table, partition `TenantId`, sort `Key`: `LICENCE`, `LEDGER#<reference>`, `USER#<user id>`. The JSON of
/// each record is in `Data`. The admin's prices are tenant `SITE`, key `PLANS` (no tenant id is `SITE`: they are
/// Cognito subs or `CO#<client>`).
pub struct Dynamo {
    pub client: aws_sdk_dynamodb::Client,
    pub table: String,
    /// Corestake's own table (`AIS_CORESTAKE_TABLE`), with the same keys: companies, holders' pages, data rooms, sign-in
    /// codes and desks. Only ais-api is given it.
    pub corestake: Option<String>,
    /// The sign-in module's users table (`AIS_AUTH_USERS_TABLE`): read only, one `GetItem` of a `PROFILE` for its email.
    pub users_table: Option<String>,
}

impl Dynamo {
    pub fn new(sdk: &aws_config::SdkConfig) -> Result<Self, String> {
        Ok(Dynamo {
            client: aws_sdk_dynamodb::Client::new(sdk),
            table: env("AIS_TABLE")?,
            corestake: std::env::var("AIS_CORESTAKE_TABLE")
                .ok()
                .filter(|t| !t.is_empty()),
            users_table: std::env::var("AIS_AUTH_USERS_TABLE")
                .ok()
                .filter(|t| !t.is_empty()),
        })
    }
}

/// Is this partition one of Corestake's (`corestake`, `keystone`, `desk`)? They all start `USERLR#` or `LR`; no tenant id,
/// a Cognito sub, `CO#…` or `SITE`, does.
fn is_corestake(pk: &str) -> bool {
    pk.starts_with("USERLR#") || pk.starts_with("LR")
}
impl Dynamo {
    /// Refuses, rather than write a company's records to the accounts table, when Corestake's table is not set.
    fn table_for(&self, pk: &str) -> Result<&str, String> {
        if !is_corestake(pk) {
            return Ok(&self.table);
        }
        self.corestake
            .as_deref()
            .ok_or_else(|| "AIS_CORESTAKE_TABLE is not set".to_string())
    }
}

fn s(v: &str) -> AttributeValue {
    AttributeValue::S(v.to_string())
}

impl Store for Dynamo {
    async fn email_of(&self, user: &str) -> Result<Option<String>, String> {
        let Some(table) = &self.users_table else {
            return Ok(None);
        };
        let out = self
            .client
            .get_item()
            .table_name(table)
            .key("pk", s(&format!("USER#{user}")))
            .key("sk", s("PROFILE"))
            .projection_expression("email")
            .send()
            .await
            .map_err(|e| format!("get profile: {e}"))?;
        Ok(out
            .item
            .as_ref()
            .and_then(|i| i.get("email"))
            .and_then(|e| e.as_s().ok())
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty()))
    }
    async fn licences_of(&self, tenant: &str) -> Result<Vec<Licence>, String> {
        // One small item for each module: never more than a page.
        let out = self
            .client
            .query()
            .table_name(&self.table)
            .key_condition_expression("TenantId = :t AND begins_with(#k, :p)")
            .expression_attribute_names("#k", "Key")
            .expression_attribute_values(":t", s(tenant))
            .expression_attribute_values(":p", s("LICENCE"))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("query licences: {e}"))?;
        out.items()
            .iter()
            .filter_map(|i| i.get("Data").and_then(|d| d.as_s().ok()))
            .map(|json| serde_json::from_str(json).map_err(|e| format!("licence json: {e}")))
            .collect()
    }

    async fn put_job(&self, job: &Job) -> Result<(), String> {
        let json = serde_json::to_string(job).map_err(|e| e.to_string())?;
        // DynamoDB items stop at 400 KB; a proposal that large is refused rather than cut.
        if json.len() > 350_000 {
            return Err("job too large to keep".into());
        }
        self.client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s(&job.tenant_id))
            .item("Key", s(&format!("JOB#{}", job.id)))
            .item("Data", s(&json))
            .send()
            .await
            .map_err(|e| format!("put job: {e}"))?;
        Ok(())
    }

    async fn job(&self, tenant: &str, id: &str) -> Result<Option<Job>, String> {
        let out = self
            .client
            .get_item()
            .table_name(&self.table)
            .key("TenantId", s(tenant))
            .key("Key", s(&format!("JOB#{id}")))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("get job: {e}"))?;
        match out
            .item
            .as_ref()
            .and_then(|i| i.get("Data"))
            .and_then(|d| d.as_s().ok())
        {
            Some(json) => serde_json::from_str(json)
                .map(Some)
                .map_err(|e| format!("job json: {e}")),
            None => Ok(None),
        }
    }

    async fn put_licence(&self, lic: &Licence) -> Result<(), String> {
        let json = serde_json::to_string(lic).map_err(|e| e.to_string())?;
        self.client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s(&lic.tenant_id))
            .item("Key", s(lic.slot()))
            .item("Data", s(&json))
            .send()
            .await
            .map_err(|e| format!("put licence: {e}"))?;
        Ok(())
    }

    async fn licences(&self) -> Result<Vec<Licence>, String> {
        let mut out = Vec::new();
        let mut start = None;
        loop {
            let page = self
                .client
                .scan()
                .table_name(&self.table)
                .filter_expression("begins_with(#k, :l)")
                .projection_expression("#d")
                .expression_attribute_names("#k", "Key")
                .expression_attribute_names("#d", "Data")
                .expression_attribute_values(":l", s("LICENCE"))
                .set_exclusive_start_key(start)
                .send()
                .await
                .map_err(|e| format!("scan licences: {e}"))?;
            for item in page.items() {
                if let Some(json) = item.get("Data").and_then(|d| d.as_s().ok()) {
                    match serde_json::from_str(json) {
                        Ok(l) => out.push(l),
                        Err(e) => eprintln!("licence skipped: {e}"),
                    }
                }
            }
            start = page.last_evaluated_key;
            if start.is_none() {
                return Ok(out);
            }
        }
    }

    async fn put_first_licence(&self, lic: &Licence) -> Result<bool, String> {
        let json = serde_json::to_string(lic).map_err(|e| e.to_string())?;
        match self
            .client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s(&lic.tenant_id))
            .item("Key", s(lic.slot()))
            .item("Data", s(&json))
            .condition_expression("attribute_not_exists(TenantId)")
            .send()
            .await
        {
            Ok(_) => Ok(true),
            Err(e)
                if e.as_service_error()
                    .is_some_and(|x| x.is_conditional_check_failed_exception()) =>
            {
                Ok(false)
            }
            Err(e) => Err(format!("put first licence: {e}")),
        }
    }

    async fn ledger(&self, tenant: &str) -> Result<Ledger, String> {
        let mut entries = Vec::new();
        let mut start = None;
        loop {
            let out = self
                .client
                .query()
                .table_name(&self.table)
                .key_condition_expression("TenantId = :t AND begins_with(#k, :p)")
                .expression_attribute_names("#k", "Key")
                .expression_attribute_values(":t", s(tenant))
                .expression_attribute_values(":p", s("LEDGER#"))
                .consistent_read(true)
                .set_exclusive_start_key(start)
                .send()
                .await
                .map_err(|e| format!("query ledger: {e}"))?;
            for item in out.items() {
                if let Some(json) = item.get("Data").and_then(|d| d.as_s().ok()) {
                    entries.push(
                        serde_json::from_str::<Entry>(json)
                            .map_err(|e| format!("entry json: {e}"))?,
                    );
                }
            }
            start = out.last_evaluated_key;
            if start.is_none() {
                break;
            }
        }
        Ok(Ledger { entries })
    }

    async fn book(&self, tenant: &str, e: &Entry) -> Result<bool, String> {
        // Check the entry's own rules against an empty ledger, then let the condition make it idempotent.
        Ledger::default().book(e.clone()).map_err(|r| r.message)?;
        let json = serde_json::to_string(e).map_err(|x| x.to_string())?;
        let res = self
            .client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s(tenant))
            .item("Key", s(&format!("LEDGER#{}", e.reference)))
            .item("Data", s(&json))
            .condition_expression("attribute_not_exists(#k)")
            .expression_attribute_names("#k", "Key")
            .send()
            .await;
        match res {
            Ok(_) => Ok(true),
            Err(err)
                if err
                    .as_service_error()
                    .is_some_and(|x| x.is_conditional_check_failed_exception()) =>
            {
                Ok(false)
            }
            Err(err) => Err(format!("book: {err}")),
        }
    }

    async fn users(&self, tenant: &str) -> Result<u32, String> {
        let out = self
            .client
            .query()
            .table_name(&self.table)
            .key_condition_expression("TenantId = :t AND begins_with(#k, :p)")
            .expression_attribute_names("#k", "Key")
            .expression_attribute_values(":t", s(tenant))
            .expression_attribute_values(":p", s("USER#"))
            .select(aws_sdk_dynamodb::types::Select::Count)
            .send()
            .await
            .map_err(|e| format!("count users: {e}"))?;
        // The caller is a user even before sign-up has written their row.
        Ok(u32::try_from(out.count).unwrap_or(0).max(1))
    }

    async fn site_plans(&self) -> Result<Option<Vec<Plan>>, String> {
        let out = self
            .client
            .get_item()
            .table_name(&self.table)
            .key("TenantId", s("SITE"))
            .key("Key", s("PLANS"))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("get plans: {e}"))?;
        match out
            .item
            .as_ref()
            .and_then(|i| i.get("Data"))
            .and_then(|d| d.as_s().ok())
        {
            Some(json) => serde_json::from_str(json)
                .map(Some)
                .map_err(|e| format!("plans json: {e}")),
            None => Ok(None),
        }
    }

    async fn put_site_plans(&self, plans: &[Plan]) -> Result<(), String> {
        let json = serde_json::to_string(plans).map_err(|e| e.to_string())?;
        self.client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s("SITE"))
            .item("Key", s("PLANS"))
            .item("Data", s(&json))
            .send()
            .await
            .map_err(|e| format!("put plans: {e}"))?;
        Ok(())
    }

    async fn put_request(&self, r: &crate::feedback::Request) -> Result<(), String> {
        let json = serde_json::to_string(r).map_err(|e| e.to_string())?;
        self.client
            .put_item()
            .table_name(&self.table)
            .item("TenantId", s(crate::feedback::PARTITION))
            .item("Key", s(&format!("REQ#{}", r.id)))
            .item("Data", s(&json))
            .send()
            .await
            .map_err(|e| format!("put request: {e}"))?;
        Ok(())
    }

    async fn request(&self, id: &str) -> Result<Option<crate::feedback::Request>, String> {
        let out = self
            .client
            .get_item()
            .table_name(&self.table)
            .key("TenantId", s(crate::feedback::PARTITION))
            .key("Key", s(&format!("REQ#{id}")))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("get request: {e}"))?;
        match out
            .item
            .as_ref()
            .and_then(|i| i.get("Data"))
            .and_then(|d| d.as_s().ok())
        {
            Some(json) => serde_json::from_str(json)
                .map(Some)
                .map_err(|e| format!("request json: {e}")),
            None => Ok(None),
        }
    }

    async fn requests(&self) -> Result<Vec<crate::feedback::Request>, String> {
        let mut all = Vec::new();
        let mut start = None;
        loop {
            let out = self
                .client
                .query()
                .table_name(&self.table)
                .key_condition_expression("TenantId = :t AND begins_with(#k, :p)")
                .expression_attribute_names("#k", "Key")
                .expression_attribute_values(":t", s(crate::feedback::PARTITION))
                .expression_attribute_values(":p", s("REQ#"))
                .set_exclusive_start_key(start)
                .send()
                .await
                .map_err(|e| format!("query requests: {e}"))?;
            for item in out.items() {
                if let Some(json) = item.get("Data").and_then(|d| d.as_s().ok()) {
                    // One unreadable record is skipped rather than hiding all the others.
                    match serde_json::from_str(json) {
                        Ok(r) => all.push(r),
                        Err(e) => eprintln!("request json skipped: {e}"),
                    }
                }
            }
            start = out.last_evaluated_key;
            if start.is_none() {
                break;
            }
        }
        Ok(all)
    }

    async fn doc(&self, pk: &str, sk: &str) -> Result<Option<(String, u64)>, String> {
        let out = self
            .client
            .get_item()
            .table_name(self.table_for(pk)?)
            .key("TenantId", s(pk))
            .key("Key", s(sk))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("get doc: {e}"))?;
        Ok(out.item.as_ref().and_then(Dynamo::doc_of))
    }

    async fn docs(&self, pk: &str, prefix: &str) -> Result<Vec<(String, String, u64)>, String> {
        let mut all = Vec::new();
        let mut start = None;
        loop {
            let out = self
                .client
                .query()
                .table_name(self.table_for(pk)?)
                .key_condition_expression("TenantId = :t AND begins_with(#k, :p)")
                .expression_attribute_names("#k", "Key")
                .expression_attribute_values(":t", s(pk))
                .expression_attribute_values(":p", s(prefix))
                .consistent_read(true)
                .set_exclusive_start_key(start)
                .send()
                .await
                .map_err(|e| format!("query docs: {e}"))?;
            for item in out.items() {
                let key = item
                    .get("Key")
                    .and_then(|k| k.as_s().ok())
                    .cloned()
                    .unwrap_or_default();
                if let Some((json, ver)) = Dynamo::doc_of(item) {
                    all.push((key, json, ver));
                }
            }
            start = out.last_evaluated_key;
            if start.is_none() {
                break;
            }
        }
        Ok(all)
    }

    async fn put_doc(
        &self,
        pk: &str,
        sk: &str,
        json: &str,
        ver: u64,
        expect: crate::Expect,
    ) -> Result<bool, String> {
        let mut put = self
            .client
            .put_item()
            .table_name(self.table_for(pk)?)
            .item("TenantId", s(pk))
            .item("Key", s(sk))
            .item("Data", s(json))
            .item("Ver", AttributeValue::N(ver.to_string()));
        match expect {
            crate::Expect::Any => {}
            crate::Expect::Absent => {
                put = put.condition_expression("attribute_not_exists(TenantId)")
            }
            crate::Expect::Version(v) => {
                put = put
                    .condition_expression("Ver = :v")
                    .expression_attribute_values(":v", AttributeValue::N(v.to_string()));
            }
        }
        match put.send().await {
            Ok(_) => Ok(true),
            Err(e)
                if e.as_service_error()
                    .is_some_and(|x| x.is_conditional_check_failed_exception()) =>
            {
                Ok(false)
            }
            Err(e) => Err(format!("put doc: {e}")),
        }
    }

    async fn delete_doc(&self, pk: &str, sk: &str) -> Result<bool, String> {
        let out = self
            .client
            .delete_item()
            .table_name(self.table_for(pk)?)
            .key("TenantId", s(pk))
            .key("Key", s(sk))
            .return_values(aws_sdk_dynamodb::types::ReturnValue::AllOld)
            .send()
            .await
            .map_err(|e| format!("delete doc: {e}"))?;
        Ok(out.attributes.is_some())
    }
}

impl Dynamo {
    fn doc_of(item: &std::collections::HashMap<String, AttributeValue>) -> Option<(String, u64)> {
        let json = item.get("Data")?.as_s().ok()?.clone();
        let ver = item
            .get("Ver")
            .and_then(|v| v.as_n().ok())
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        Some((json, ver))
    }
}

// ---------- S3 ----------

pub struct S3 {
    pub client: aws_sdk_s3::Client,
    pub bucket: String,
}

impl S3 {
    pub fn new(sdk: &aws_config::SdkConfig) -> Result<Self, String> {
        Ok(S3 {
            client: aws_sdk_s3::Client::new(sdk),
            bucket: env("AIS_UPLOADS_BUCKET")?,
        })
    }
}

impl Objects for S3 {
    async fn presign_put(&self, key: &str, bytes: u64) -> Result<String, String> {
        let cfg =
            PresigningConfig::expires_in(Duration::from_secs(900)).map_err(|e| e.to_string())?;
        // The length is signed into the URL, so the upload must be exactly the size the app declared.
        let req = self
            .client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .content_length(i64::try_from(bytes).map_err(|e| e.to_string())?)
            .presigned(cfg)
            .await
            .map_err(|e| format!("presign: {e}"))?;
        Ok(req.uri().to_string())
    }

    async fn get(&self, key: &str, max: u64) -> Result<Option<Vec<u8>>, String> {
        let head = self
            .client
            .head_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await;
        let size = match head {
            Ok(h) => h.content_length.unwrap_or(0),
            Err(e) if e.as_service_error().is_some_and(|x| x.is_not_found()) => return Ok(None),
            Err(e) => return Err(format!("head: {e}")),
        };
        if u64::try_from(size).unwrap_or(u64::MAX) > max {
            return Err(format!("object {key} is {size} bytes, over {max}"));
        }
        let out = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| format!("get: {e}"))?;
        let bytes = out
            .body
            .collect()
            .await
            .map_err(|e| format!("read: {e}"))?
            .into_bytes();
        Ok(Some(bytes.to_vec()))
    }

    async fn put(&self, key: &str, body: Vec<u8>) -> Result<(), String> {
        self.client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .content_type("application/json")
            .body(body.into())
            .send()
            .await
            .map_err(|e| format!("put: {e}"))?;
        Ok(())
    }

    async fn scan_status(&self, key: &str) -> Result<Option<String>, String> {
        let out = self
            .client
            .get_object_tagging()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| format!("tags: {e}"))?;
        Ok(out
            .tag_set()
            .iter()
            .find(|t| t.key() == "GuardDutyMalwareScanStatus")
            .map(|t| t.value().to_string()))
    }

    async fn presign_file(
        &self,
        key: &str,
        name: &str,
        kind: &str,
        show: bool,
    ) -> Result<String, String> {
        let cfg =
            PresigningConfig::expires_in(Duration::from_secs(300)).map_err(|e| e.to_string())?;
        // Only characters that are safe inside the quotes of the header.
        let name: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || " ._()-".contains(c) {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let how = if show { "inline" } else { "attachment" };
        let req = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .response_content_disposition(format!("{how}; filename=\"{name}\""))
            .response_content_type(kind)
            .presigned(cfg)
            .await
            .map_err(|e| format!("presign file: {e}"))?;
        Ok(req.uri().to_string())
    }
    async fn presign_get(&self, key: &str) -> Result<String, String> {
        let cfg =
            PresigningConfig::expires_in(Duration::from_secs(900)).map_err(|e| e.to_string())?;
        let req = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .presigned(cfg)
            .await
            .map_err(|e| format!("presign get: {e}"))?;
        Ok(req.uri().to_string())
    }

    async fn delete(&self, key: &str) -> Result<(), String> {
        self.client
            .delete_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| format!("delete: {e}"))?;
        Ok(())
    }
}

// ---------- Stripe ----------

pub struct Stripe {
    pub http: reqwest::Client,
    pub secret_key: String,
    pub webhook_secret: String,
}

/// Every Stripe call names its API version, so request and response shapes do not move when the account's default
/// does (2025-09-30.clover: a promotion code's coupon is `promotion[coupon]`).
const STRIPE_VERSION: &str = "2025-09-30.clover";
/// Metadata on the coupons and codes made here, so the panel lists only its own.
const APP_TAG: &str = "aisopach";

impl Stripe {
    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        form: &[(String, String)],
    ) -> Result<serde_json::Value, String> {
        if self.secret_key.is_empty() {
            return Err("Stripe is not set up yet (no /ais/stripe/secret-key)".into());
        }
        let base = format!("https://api.stripe.com/v1/{path}");
        let url = if method == reqwest::Method::GET {
            reqwest::Url::parse_with_params(&base, form).map_err(|e| format!("stripe url: {e}"))?
        } else {
            reqwest::Url::parse(&base).map_err(|e| format!("stripe url: {e}"))?
        };
        let rb = self
            .http
            .request(method.clone(), url)
            .bearer_auth(&self.secret_key)
            .header("Stripe-Version", STRIPE_VERSION);
        let rb = if method == reqwest::Method::POST {
            rb.form(form)
        } else {
            rb
        };
        let res: serde_json::Value = rb
            .send()
            .await
            .map_err(|e| format!("stripe: {e}"))?
            .json()
            .await
            .map_err(|e| format!("stripe json: {e}"))?;
        if let Some(err) = res.get("error") {
            return Err(format!(
                "stripe said: {}",
                err["message"]
                    .as_str()
                    .unwrap_or("an error with no message")
            ));
        }
        Ok(res)
    }

    async fn post(
        &self,
        path: &str,
        form: &[(String, String)],
    ) -> Result<serde_json::Value, String> {
        self.call(reqwest::Method::POST, path, form).await
    }

    async fn get(
        &self,
        path: &str,
        query: &[(String, String)],
    ) -> Result<serde_json::Value, String> {
        self.call(reqwest::Method::GET, path, query).await
    }

    /// Makes the fixed product a plan sells under, once; a second call finds it there.
    async fn ensure_product(&self, id: &str, name: &str) -> Result<(), String> {
        match self.get(&format!("products/{id}"), &[]).await {
            Ok(_) => Ok(()),
            Err(_) => {
                let made = self
                    .post(
                        "products",
                        &[
                            ("id".into(), id.into()),
                            ("name".into(), name.into()),
                            ("metadata[app]".into(), APP_TAG.into()),
                        ],
                    )
                    .await;
                match made {
                    Ok(_) => Ok(()),
                    // Made by a call running at the same moment.
                    Err(e) if e.contains("already exists") => Ok(()),
                    Err(e) => Err(e),
                }
            }
        }
    }
}

fn kv(k: &str, v: impl ToString) -> (String, String) {
    (k.to_string(), v.to_string())
}

fn promo_of(p: &serde_json::Value) -> Promo {
    let coupon = &p["promotion"]["coupon"];
    Promo {
        id: p["id"].as_str().unwrap_or_default().into(),
        code: p["code"].as_str().unwrap_or_default().into(),
        active: p["active"].as_bool().unwrap_or(false),
        months: coupon["duration_in_months"]
            .as_u64()
            .and_then(|m| u32::try_from(m).ok()),
        times_redeemed: p["times_redeemed"]
            .as_u64()
            .and_then(|m| u32::try_from(m).ok())
            .unwrap_or(0),
        max_redemptions: p["max_redemptions"]
            .as_u64()
            .and_then(|m| u32::try_from(m).ok()),
        expires_at: p["expires_at"].as_i64(),
        note: p["metadata"]["note"].as_str().unwrap_or_default().into(),
        created: p["created"].as_i64().unwrap_or(0),
    }
}

impl Payments for Stripe {
    async fn checkout(&self, item: &CheckoutItem) -> Result<String, String> {
        let seats = item.quantity.to_string();
        let price = item.price_cents.to_string();
        let mut form: Vec<(String, String)> = vec![
            kv(
                "mode",
                if item.recurring.is_some() {
                    "subscription"
                } else {
                    "payment"
                },
            ),
            kv("success_url", &item.success_url),
            kv("cancel_url", &item.cancel_url),
            kv("client_reference_id", &item.tenant_id),
            kv("line_items[0][quantity]", &seats),
            kv("line_items[0][price_data][currency]", "usd"),
            kv("line_items[0][price_data][unit_amount]", price),
        ];
        match &item.stripe_product {
            Some(product) => {
                self.ensure_product(product, &item.name).await?;
                form.push(kv("line_items[0][price_data][product]", product));
            }
            None => form.push(kv(
                "line_items[0][price_data][product_data][name]",
                &item.name,
            )),
        }
        if let Some(interval) = item.recurring {
            form.push(kv(
                "line_items[0][price_data][recurring][interval]",
                interval,
            ));
        }
        if item.product == "licence" {
            // Stripe's "Add promotion code" box; with a free month and nothing due, no card is asked for.
            form.push(kv("allow_promotion_codes", "true"));
            if item.recurring.is_some() {
                form.push(kv("payment_method_collection", "if_required"));
            }
        }
        if let Some(email) = &item.email {
            form.push(kv("customer_email", email));
        }
        // The webhook finds the tenant on whichever object its event carries.
        let carriers: &[&str] = if item.recurring.is_some() {
            &["metadata", "subscription_data[metadata]"]
        } else {
            &["metadata", "payment_intent_data[metadata]"]
        };
        for c in carriers {
            form.push(kv(&format!("{c}[tenant_id]"), &item.tenant_id));
            form.push(kv(&format!("{c}[user_id]"), &item.user_id));
            form.push(kv(&format!("{c}[product]"), &item.product));
            form.push(kv(&format!("{c}[seats]"), &seats));
            if !item.plan_id.is_empty() {
                form.push(kv(&format!("{c}[plan]"), &item.plan_id));
            }
        }
        let res = self.post("checkout/sessions", &form).await?;
        res["url"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| "stripe gave no url".to_string())
    }

    fn ready(&self) -> bool {
        !self.secret_key.trim().is_empty() && !self.webhook_secret.trim().is_empty()
    }
    fn webhook_secret(&self) -> &str {
        &self.webhook_secret
    }

    async fn create_promo(&self, spec: &PromoSpec) -> Result<Promo, String> {
        for (id, name) in &spec.products {
            self.ensure_product(id, name).await?;
        }
        let months = spec.months;
        let mut coupon = vec![
            kv("percent_off", "100"),
            kv("duration", "repeating"),
            kv("duration_in_months", months),
            kv(
                "name",
                format!("{months} free month{}", if months == 1 { "" } else { "s" }),
            ),
            kv("metadata[app]", APP_TAG),
        ];
        for (i, (id, _)) in spec.products.iter().enumerate() {
            coupon.push(kv(&format!("applies_to[products][{i}]"), id));
        }
        let c = self.post("coupons", &coupon).await?;
        let coupon_id = c["id"].as_str().ok_or("stripe gave no coupon id")?;
        let mut code = vec![
            kv("promotion[type]", "coupon"),
            kv("promotion[coupon]", coupon_id),
            kv("code", &spec.code),
            kv("metadata[app]", APP_TAG),
            kv("metadata[note]", &spec.note),
            kv("expand[0]", "promotion.coupon"),
        ];
        if let Some(m) = spec.max_redemptions {
            code.push(kv("max_redemptions", m));
        }
        if let Some(at) = spec.expires_at {
            code.push(kv("expires_at", at));
        }
        match self.post("promotion_codes", &code).await {
            Ok(p) => Ok(promo_of(&p)),
            Err(e) => {
                // Don't leave a coupon no code points at (a taken code, say).
                let _ = self
                    .call(
                        reqwest::Method::DELETE,
                        &format!("coupons/{coupon_id}"),
                        &[],
                    )
                    .await;
                Err(e)
            }
        }
    }

    async fn promos(&self) -> Result<Vec<Promo>, String> {
        let mut out = Vec::new();
        let mut after: Option<String> = None;
        // Ten pages of 100 is far more codes than a hand-run panel makes; stop there rather than loop forever.
        for _ in 0..10 {
            let mut q = vec![kv("limit", 100), kv("expand[0]", "data.promotion.coupon")];
            if let Some(a) = &after {
                q.push(kv("starting_after", a));
            }
            let page = self.get("promotion_codes", &q).await?;
            let data = page["data"].as_array().cloned().unwrap_or_default();
            for p in &data {
                if p["metadata"]["app"] == APP_TAG {
                    out.push(promo_of(p));
                }
            }
            after = data
                .last()
                .and_then(|p| p["id"].as_str())
                .map(str::to_string);
            if page["has_more"] != true || after.is_none() {
                break;
            }
        }
        Ok(out)
    }

    async fn set_promo_active(&self, id: &str, active: bool) -> Result<Promo, String> {
        let p = self
            .post(
                &format!("promotion_codes/{id}"),
                &[kv("active", active), kv("expand[0]", "promotion.coupon")],
            )
            .await?;
        if p["metadata"]["app"] != APP_TAG {
            return Err("not one of this app's promo codes".into());
        }
        Ok(promo_of(&p))
    }

    async fn subscribers(&self) -> Result<Vec<Subscriber>, String> {
        let mut out = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..10 {
            let mut q = vec![
                kv("limit", 100),
                kv("status", "all"),
                kv("expand[0]", "data.customer"),
            ];
            if let Some(a) = &after {
                q.push(kv("starting_after", a));
            }
            let page = self.get("subscriptions", &q).await?;
            let data = page["data"].as_array().cloned().unwrap_or_default();
            for s in &data {
                let meta = &s["metadata"];
                if meta["product"] != "licence" {
                    continue;
                }
                out.push(Subscriber {
                    id: s["id"].as_str().unwrap_or_default().into(),
                    email: s["customer"]["email"].as_str().map(str::to_string),
                    tenant_id: meta["tenant_id"].as_str().unwrap_or_default().into(),
                    plan: meta["plan"].as_str().unwrap_or_default().into(),
                    status: s["status"].as_str().unwrap_or_default().into(),
                    created: s["created"].as_i64().unwrap_or(0),
                    current_period_end: s["items"]["data"][0]["current_period_end"].as_i64(),
                    discounted: s["discounts"].as_array().is_some_and(|d| !d.is_empty()),
                    cancel_at_period_end: s["cancel_at_period_end"].as_bool().unwrap_or(false),
                });
            }
            after = data
                .last()
                .and_then(|p| p["id"].as_str())
                .map(str::to_string);
            if page["has_more"] != true || after.is_none() {
                break;
            }
        }
        Ok(out)
    }
}

// ---------- assist: starting jobs, and the Messages API ----------

/// Starts `ais-assist` asynchronously (InvocationType Event) with `{"tenantId", "jobId"}`.
pub struct LambdaJobs {
    pub client: aws_sdk_lambda::Client,
    pub function: String,
    /// `ais-eval`, for PayZone jobs; empty: they run in the assist function.
    pub eval_function: String,
}

impl LambdaJobs {
    pub fn new(sdk: &aws_config::SdkConfig) -> Result<Self, String> {
        Ok(LambdaJobs {
            client: aws_sdk_lambda::Client::new(sdk),
            function: env("AIS_ASSIST_FUNCTION")?,
            eval_function: std::env::var("AIS_EVAL_FUNCTION").unwrap_or_default(),
        })
    }
}

impl LambdaJobs {
    async fn invoke(&self, function: &str, tenant: &str, id: &str) -> Result<(), String> {
        let payload = serde_json::json!({ "tenantId": tenant, "jobId": id }).to_string();
        self.client
            .invoke()
            .function_name(function)
            .invocation_type(aws_sdk_lambda::types::InvocationType::Event)
            .payload(aws_sdk_lambda::primitives::Blob::new(payload))
            .send()
            .await
            .map_err(|e| format!("start job: {e}"))?;
        Ok(())
    }
}

impl Jobs for LambdaJobs {
    async fn start(&self, tenant: &str, id: &str) -> Result<(), String> {
        self.invoke(&self.function, tenant, id).await
    }
    async fn start_eval(&self, tenant: &str, id: &str) -> Result<(), String> {
        let f = if self.eval_function.is_empty() {
            &self.function
        } else {
            &self.eval_function
        };
        self.invoke(f, tenant, id).await
    }
}

/// The Claude API over HTTPS. The key is read from SSM at cold start and never logged.
pub struct Anthropic {
    pub http: reqwest::Client,
    pub api_key: String,
}

impl Claude for Anthropic {
    async fn messages(
        &self,
        body: &serde_json::Value,
        beta: Option<&'static str>,
    ) -> Result<serde_json::Value, String> {
        let mut r = self
            .http
            .post("https://api.anthropic.com/v1/messages")
            .header("x-api-key", &self.api_key)
            .header("anthropic-version", "2026-10-21")
            .header("content-type", "application/json")
            .timeout(Duration::from_secs(600));
        if let Some(b) = beta {
            r = r.header("anthropic-beta", b);
        }
        let res = r
            .json(body)
            .send()
            .await
            .map_err(|e| format!("messages: {e}"))?;
        let status = res.status();
        let v: serde_json::Value = res
            .json()
            .await
            .map_err(|e| format!("messages body: {e}"))?;
        if !status.is_success() {
            return Err(format!(
                "messages {status}: {}",
                v["error"]["type"].as_str().unwrap_or("?")
            ));
        }
        Ok(v)
    }
}

/// Reads one SecureString parameter (the Anthropic key for ais-assist).
pub async fn secret(sdk: &aws_config::SdkConfig, name: &str) -> Result<String, String> {
    aws_sdk_ssm::Client::new(sdk)
        .get_parameter()
        .name(name)
        .with_decryption(true)
        .send()
        .await
        .map_err(|e| format!("ssm {name}: {e}"))?
        .parameter
        .and_then(|p| p.value)
        .ok_or(format!("ssm {name} is empty"))
}

#[cfg(test)]
mod tests {
    use super::is_corestake;

    #[test]
    fn corestakes_records_and_nothing_else_go_to_its_table() {
        for pk in [
            crate::corestake::pk("u"),
            crate::corestake::hold_pk("u", "b"),
            crate::corestake::in_pk("u", "b"),
            crate::corestake::page_pk("h"),
            crate::keystone::mail_pk("a@b.example"),
            crate::keystone::room_pk("u", "b"),
            crate::desk::desk_pk("u"),
            crate::desk::join_pk("c"),
            "LRSES#h".to_string(),
        ] {
            assert!(is_corestake(&pk), "{pk}");
        }
        for pk in [
            "SITE",
            "CO#c1",
            "USERPROJ#u",
            "USEREVAL#u",
            "8f14e45f-ceea-467a",
        ] {
            assert!(!is_corestake(pk), "{pk}");
        }
    }
}
