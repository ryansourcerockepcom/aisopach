//! ais-mcp: API Gateway (HTTP API, payload v2) in, `mcp::server` out.

use std::sync::Arc;

use api::aws::{Dynamo, S3, load_config};
use lambda_http::{Body, Error, Request, RequestExt, Response, service_fn};
use mcp::aws::{Saves, SignInGate, load};
use mcp::{Config, server};

struct App {
    cfg: Config,
    gate: SignInGate,
    books: Saves,
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_http::tracing::init_default_subscriber();
    let sdk = aws_config::load_from_env().await;
    let (cfg, gate) = load(&sdk).await?;
    let app = Arc::new(App {
        cfg,
        gate,
        books: Saves {
            cfg: load_config(&sdk).await?,
            store: Dynamo::new(&sdk)?,
            objects: S3::new(&sdk)?,
        },
    });
    lambda_http::run(service_fn(move |req: Request| {
        let app = app.clone();
        async move { handle(&app, req).await }
    }))
    .await
}

async fn handle(app: &App, req: Request) -> Result<Response<Body>, Error> {
    let r = mcp::Request {
        method: req.method().as_str().to_string(),
        path: req.raw_http_path().to_string(),
        headers: req
            .headers()
            .iter()
            .filter_map(|(k, v)| Some((k.as_str().to_string(), v.to_str().ok()?.to_string())))
            .collect(),
        body: req.body().to_vec(),
    };
    let out = server::handle(&app.cfg, &app.gate, &app.books, &r).await;
    let mut b = Response::builder()
        .status(out.status)
        .header("cache-control", "no-store");
    for (k, v) in out.headers {
        b = b.header(k, v);
    }
    Ok(match out.body {
        Some(v) => b
            .header("content-type", "application/json")
            .body(Body::Text(v.to_string()))?,
        None => b.body(Body::Empty)?,
    })
}
