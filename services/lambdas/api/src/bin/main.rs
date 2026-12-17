//! ais-api: API Gateway (HTTP API, payload v2) in, the routes in `api::routes`, JSON out.

use std::sync::Arc;

use api::aws::{Dynamo, S3, Stripe, load};
use api::{Caller, Config, Req, routes};
use lambda_http::{Body, Error, Request, RequestExt, Response, service_fn};

struct App {
    cfg: Config,
    store: Dynamo,
    objects: S3,
    pay: Stripe,
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_http::tracing::init_default_subscriber();
    let sdk = aws_config::load_from_env().await;
    let (cfg, secret_key, webhook_secret) = load(&sdk).await?;
    let app = Arc::new(App {
        cfg,
        store: Dynamo::new(&sdk)?,
        objects: S3::new(&sdk)?,
        pay: Stripe {
            http: reqwest::Client::new(),
            secret_key,
            webhook_secret,
        },
    });
    lambda_http::run(service_fn(move |req: Request| {
        let app = app.clone();
        async move { handle(&app, req).await }
    }))
    .await
}

/// The caller from the JWT authorizer: `sub` is the user, `custom:tenant` the tenant the sign-up assigned.
fn caller(req: &Request) -> Option<Caller> {
    let ctx = req.request_context();
    let lambda_http::request::RequestContext::ApiGatewayV2(v2) = ctx else {
        return None;
    };
    let claims = &v2.authorizer.as_ref()?.jwt.as_ref()?.claims;
    Some(Caller {
        user_id: claims.get("sub")?.clone(),
        tenant_id: claims.get("custom:tenant")?.clone(),
        email: claims.get("email").cloned(),
    })
}

async fn handle(app: &App, req: Request) -> Result<Response<Body>, Error> {
    let now = time::OffsetDateTime::now_utc();
    let r = Req {
        method: req.method().as_str().to_string(),
        path: req.uri().path().to_string(),
        body: req.body().to_vec(),
        caller: caller(&req),
        stripe_signature: req
            .headers()
            .get("stripe-signature")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
        today: format!(
            "{:04}-{:02}-{:02}",
            now.year(),
            u8::from(now.month()),
            now.day()
        ),
        now_s: now.unix_timestamp(),
    };
    let out = routes::route(&app.cfg, &app.store, &app.objects, &app.pay, &r).await;
    Ok(Response::builder()
        .status(out.status)
        .header("content-type", "application/json")
        .header("cache-control", "no-store")
        .body(Body::Text(out.body.to_string()))?)
}
