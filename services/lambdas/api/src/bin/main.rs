//! ais-api: API Gateway (HTTP API, payload v2) in, the routes in `api::routes`, JSON out.

use std::sync::Arc;

use api::aws::{Dynamo, LambdaJobs, S3, Ses, Stripe, load};
use api::{Caller, Config, Req, Resp, access, corestake, desk, keystone, routes, signing};
use lambda_http::{Body, Error, Request, RequestExt, Response, service_fn};

struct App {
    cfg: Config,
    store: Dynamo,
    objects: S3,
    pay: Stripe,
    jobs: LambdaJobs,
    mail: Ses,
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
        jobs: LambdaJobs::new(&sdk)?,
        mail: Ses::new(&sdk),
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

/// The caller from the JWT authorizer's claims (the shared sign-in module's access token): `api::caller_from`.
fn caller(cfg: &Config, req: &Request) -> Option<Caller> {
    let ctx = req.request_context();
    let lambda_http::request::RequestContext::ApiGatewayV2(v2) = ctx else {
        return None;
    };
    let claims = &v2.authorizer.as_ref()?.jwt.as_ref()?.claims;
    let get = |k: &str| claims.get(k).map(String::as_str);
    api::caller_from(
        cfg,
        get("sub")?,
        get("custom:applicationId"),
        get("custom:clientId"),
        get("email"),
    )
}

async fn handle(app: &App, req: Request) -> Result<Response<Body>, Error> {
    let now = time::OffsetDateTime::now_utc();
    let r = Req {
        method: req.method().as_str().to_string(),
        path: req.uri().path().to_string(),
        body: req.body().to_vec(),
        caller: caller(&app.cfg, &req),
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
    // An agent's request for a company on someone else's desk is handled as the owner's own.
    let r = match desk::stand_in(&app.store, r).await {
        Ok(r) => r,
        Err(out) => return answer(out),
    };
    let out = if r.method == "POST" && r.path == access::PATH {
        access::route(&app.store, &app.mail, &r).await
    } else if r.method == "POST" && r.path == corestake::HOLDER_PATH {
        corestake::holder(&app.cfg, &app.store, &app.objects, &app.mail, &r).await
    } else if r.method == "POST"
        && let Some(book) = corestake::send_path(&r.path)
    {
        corestake::send(&app.cfg, &app.store, &app.mail, &r, book).await
    } else if r.method == "POST"
        && let Some(book) = corestake::invite_path(&r.path)
    {
        keystone::invite(&app.cfg, &app.store, &app.mail, &r, book).await
    } else if r.method == "POST"
        && let Some(book) = signing::sign_path(&r.path)
    {
        signing::send(&app.cfg, &app.store, &app.mail, &r, book).await
    } else {
        routes::route(&app.cfg, &app.store, &app.objects, &app.pay, &app.jobs, &r).await
    };
    answer(out)
}
fn answer(out: Resp) -> Result<Response<Body>, Error> {
    Ok(Response::builder()
        .status(out.status)
        .header("content-type", "application/json")
        .header("cache-control", "no-store")
        .body(Body::Text(out.body.to_string()))?)
}
