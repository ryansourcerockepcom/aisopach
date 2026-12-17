//! Explicit operator bootstrap, never deployed or exposed as an HTTP route.
//! Run only after account/pool authority is established; input is a private JSON
//! file containing applicationId, email, firstName, lastName and configured roles.
use authentication_core::{
    flows::instant,
    members::GrantUser,
    runtime::{Config, Runtime},
};
use serde::Deserialize;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    approved_pool_id: String,
    application_id: String,
    email: String,
    first_name: String,
    last_name: String,
    roles: Vec<String>,
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let input: Input = serde_json::from_slice(&std::fs::read(
        std::env::args()
            .nth(1)
            .ok_or("Bootstrap input file is required")?,
    )?)?;
    let config = Config::load()?;
    if input.approved_pool_id != config.pool_id {
        return Err("Bootstrap input must name the approved pool ID".into());
    }
    let sdk = aws_config::defaults(aws_config::BehaviorVersion::latest())
        .region(aws_config::Region::new(config.region.clone()))
        .load()
        .await;
    let identity = aws_sdk_sts::Client::new(&sdk)
        .get_caller_identity()
        .send()
        .await?;
    if identity.account() != Some(config.origin.account_id.as_str()) {
        return Err("Bootstrap AWS account differs from the configured account".into());
    }
    let runtime = Runtime::new(config).await?;
    let app = runtime
        .config
        .applications
        .iter()
        .find(|a| a.id == input.application_id)
        .ok_or("Unknown application")?;
    let result = runtime
        .service
        .bootstrap_first_user(
            app,
            GrantUser {
                email: input.email,
                first_name: input.first_name,
                last_name: input.last_name,
                roles: input.roles,
                target_application_id: None,
                repair_missing_admission: false,
                support_authorization: None,
            },
            &instant(),
        )
        .await?;
    println!("{result}");
    Ok(())
}
