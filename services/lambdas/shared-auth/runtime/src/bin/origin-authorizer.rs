//! Accounting's native origin transport with per-project resources.
use authentication_core::runtime::{Config, Runtime};
use lambda_runtime::{Error, LambdaEvent, service_fn};
#[tokio::main]
async fn main() -> Result<(), Error> {
    let runtime = Runtime::new(Config::load()?).await?;
    lambda_runtime::run(service_fn(move |event: LambdaEvent<serde_json::Value>| {
        let runtime = runtime.clone();
        async move {
            runtime
                .authorizer(event.payload)
                .await
                .map_err(|_| Error::from("Origin authorization failed"))
        }
    }))
    .await
}
