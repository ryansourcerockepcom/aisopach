//! HTTP API transport; all business logic lives in the module.
use authentication_core::runtime::{Config, Runtime};
use lambda_runtime::{Error, LambdaEvent, service_fn};
#[tokio::main]
async fn main() -> Result<(), Error> {
    let runtime = Runtime::new(Config::load()?).await?;
    lambda_runtime::run(service_fn(move |event: LambdaEvent<serde_json::Value>| {
        let runtime = runtime.clone();
        async move { Ok::<_, Error>(runtime.http(event.payload).await) }
    }))
    .await
}
