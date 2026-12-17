//! ais-assist: runs one Claude assist job, started asynchronously by ais-api with `{"tenantId", "jobId"}`.
//! Its own function so a call can take minutes (API Gateway stops waiting at 30 seconds); `api::routes::run_job`
//! does the work.

use api::aws::{Anthropic, Dynamo, S3, load_config, secret};
use api::routes::run_job;
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    tenant_id: String,
    job_id: String,
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::tracing::init_default_subscriber();
    let sdk = aws_config::load_from_env().await;
    let cfg = load_config(&sdk).await?;
    let prefix = std::env::var("AIS_SSM_PREFIX")?;
    let claude = Anthropic {
        http: reqwest::Client::new(),
        api_key: secret(&sdk, &format!("{prefix}/anthropic/api-key")).await?,
    };
    let store = Dynamo::new(&sdk)?;
    let objects = S3::new(&sdk)?;
    let (cfg, store, objects, claude) = (&cfg, &store, &objects, &claude);
    lambda_runtime::run(service_fn(move |e: LambdaEvent<Start>| async move {
        let now = time::OffsetDateTime::now_utc();
        let today = format!(
            "{:04}-{:02}-{:02}",
            now.year(),
            u8::from(now.month()),
            now.day()
        );
        run_job(
            cfg,
            store,
            objects,
            claude,
            &e.payload.tenant_id,
            &e.payload.job_id,
            &today,
        )
        .await?;
        Ok::<(), Error>(())
    }))
    .await
}
