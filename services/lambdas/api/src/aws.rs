//! The AWS and Stripe sides of ais-api's three traits, and the cold-start load of configuration and secrets
//! from SSM. Names come from the Lambda's environment, which deploy/ sets; nothing here names a resource.

use std::time::Duration;

use account::{Entry, Ledger, Licence};
use aws_sdk_dynamodb::types::AttributeValue;
use aws_sdk_s3::presigning::PresigningConfig;

use crate::assist::Job;
use crate::{CheckoutItem, Claude, Config, Jobs, Objects, Payments, Store};

fn env(name: &str) -> Result<String, String> {
    std::env::var(name).map_err(|_| format!("{name} is not set"))
}

/// Reads `/<prefix>/config` (JSON, a `Config`) alone: what ais-assist needs.
pub async fn load_config(sdk: &aws_config::SdkConfig) -> Result<Config, String> {
    let prefix = env("AIS_SSM_PREFIX")?;
    serde_json::from_str(&secret(sdk, &format!("{prefix}/config")).await?)
        .map_err(|e| format!("config: {e}"))
}

/// Reads `/<prefix>/config` (JSON, a `Config`) and the two Stripe secrets (SecureString).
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
    let key = get(format!("{prefix}/stripe/secret-key")).await?;
    let hook = get(format!("{prefix}/stripe/webhook-secret")).await?;
    Ok((cfg, key, hook))
}

// ---------- DynamoDB ----------

/// One table, partition `TenantId`, sort `Key`: `LICENCE`, `LEDGER#<reference>`, `USER#<user id>`. The JSON of
/// each record is in `Data`.
pub struct Dynamo {
    pub client: aws_sdk_dynamodb::Client,
    pub table: String,
}

impl Dynamo {
    pub fn new(sdk: &aws_config::SdkConfig) -> Result<Self, String> {
        Ok(Dynamo {
            client: aws_sdk_dynamodb::Client::new(sdk),
            table: env("AIS_TABLE")?,
        })
    }
}

fn s(v: &str) -> AttributeValue {
    AttributeValue::S(v.to_string())
}

impl Store for Dynamo {
    async fn licence(&self, tenant: &str) -> Result<Option<Licence>, String> {
        let out = self
            .client
            .get_item()
            .table_name(&self.table)
            .key("TenantId", s(tenant))
            .key("Key", s("LICENCE"))
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| format!("get licence: {e}"))?;
        match out
            .item
            .as_ref()
            .and_then(|i| i.get("Data"))
            .and_then(|d| d.as_s().ok())
        {
            Some(json) => serde_json::from_str(json)
                .map(Some)
                .map_err(|e| format!("licence json: {e}")),
            None => Ok(None),
        }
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
            .item("Key", s("LICENCE"))
            .item("Data", s(&json))
            .send()
            .await
            .map_err(|e| format!("put licence: {e}"))?;
        Ok(())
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
}

// ---------- Stripe ----------

pub struct Stripe {
    pub http: reqwest::Client,
    pub secret_key: String,
    pub webhook_secret: String,
}

impl Payments for Stripe {
    async fn checkout(&self, item: &CheckoutItem) -> Result<String, String> {
        let seats = item.quantity.to_string();
        let price = item.price_cents.to_string();
        let mut form: Vec<(String, String)> = vec![
            (
                "mode".into(),
                if item.recurring.is_some() {
                    "subscription"
                } else {
                    "payment"
                }
                .into(),
            ),
            ("success_url".into(), item.success_url.clone()),
            ("cancel_url".into(), item.cancel_url.clone()),
            ("client_reference_id".into(), item.tenant_id.clone()),
            ("line_items[0][quantity]".into(), seats.clone()),
            ("line_items[0][price_data][currency]".into(), "usd".into()),
            ("line_items[0][price_data][unit_amount]".into(), price),
            (
                "line_items[0][price_data][product_data][name]".into(),
                item.name.clone(),
            ),
        ];
        if let Some(interval) = item.recurring {
            form.push((
                "line_items[0][price_data][recurring][interval]".into(),
                interval.into(),
            ));
        }
        if let Some(email) = &item.email {
            form.push(("customer_email".into(), email.clone()));
        }
        // The webhook finds the tenant on whichever object its event carries.
        let carriers: &[&str] = if item.recurring.is_some() {
            &["metadata", "subscription_data[metadata]"]
        } else {
            &["metadata", "payment_intent_data[metadata]"]
        };
        for c in carriers {
            form.push((format!("{c}[tenant_id]"), item.tenant_id.clone()));
            form.push((format!("{c}[user_id]"), item.user_id.clone()));
            form.push((format!("{c}[product]"), item.product.clone()));
            form.push((format!("{c}[seats]"), seats.clone()));
        }
        let res: serde_json::Value = self
            .http
            .post("https://api.stripe.com/v1/checkout/sessions")
            .bearer_auth(&self.secret_key)
            .form(&form)
            .send()
            .await
            .map_err(|e| format!("stripe: {e}"))?
            .json()
            .await
            .map_err(|e| format!("stripe json: {e}"))?;
        res["url"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| format!("stripe gave no url: {}", res["error"]["message"]))
    }

    fn webhook_secret(&self) -> &str {
        &self.webhook_secret
    }
}

// ---------- assist: starting jobs, and the Messages API ----------

/// Starts `ais-assist` asynchronously (InvocationType Event) with `{"tenantId", "jobId"}`.
pub struct LambdaJobs {
    pub client: aws_sdk_lambda::Client,
    pub function: String,
}

impl LambdaJobs {
    pub fn new(sdk: &aws_config::SdkConfig) -> Result<Self, String> {
        Ok(LambdaJobs {
            client: aws_sdk_lambda::Client::new(sdk),
            function: env("AIS_ASSIST_FUNCTION")?,
        })
    }
}

impl Jobs for LambdaJobs {
    async fn start(&self, tenant: &str, id: &str) -> Result<(), String> {
        let payload = serde_json::json!({ "tenantId": tenant, "jobId": id }).to_string();
        self.client
            .invoke()
            .function_name(&self.function)
            .invocation_type(aws_sdk_lambda::types::InvocationType::Event)
            .payload(aws_sdk_lambda::primitives::Blob::new(payload))
            .send()
            .await
            .map_err(|e| format!("start assist job: {e}"))?;
        Ok(())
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
