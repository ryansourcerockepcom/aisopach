//! Accounting origin-authorizer port; resource/account/domain names are inputs.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use subtle::ConstantTimeEq;
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub region: String,
    pub account_id: String,
    pub api_id: String,
    pub origin_domain: String,
    pub origin_secret_arn: String,
}
impl Config {
    pub fn validate(&self) -> bool {
        self.account_id.len() == 12
            && self.account_id.bytes().all(|b| b.is_ascii_digit())
            && !self.api_id.is_empty()
            && self.api_id.bytes().all(|b| b.is_ascii_alphanumeric())
            && url::Url::parse(&format!("https://{}", self.origin_domain))
                .is_ok_and(|u| u.host_str() == Some(self.origin_domain.as_str()) && u.path() == "/")
            && self
                .origin_secret_arn
                .strip_prefix(&format!(
                    "arn:aws:secretsmanager:{}:{}:secret:",
                    self.region, self.account_id
                ))
                .is_some_and(|s| !s.is_empty())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    version: String,
    route_arn: String,
    headers: BTreeMap<String, String>,
    request_context: Context,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    api_id: String,
    account_id: String,
    stage: String,
    domain_name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub is_authorized: bool,
}
pub fn valid_secret(s: &str) -> bool {
    s.len() == 43
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
pub fn header_matches(actual: Option<&str>, expected: &str) -> bool {
    valid_secret(expected)
        && actual
            .is_some_and(|s| valid_secret(s) && bool::from(s.as_bytes().ct_eq(expected.as_bytes())))
}
pub fn decide(c: &Config, r: &Request, secret: &str) -> Decision {
    let prefix = format!(
        "arn:aws:execute-api:{}:{}:{}/$default/",
        c.region, c.account_id, c.api_id
    );
    Decision {
        is_authorized: c.validate()
            && r.version == "2.0"
            && r.route_arn.starts_with(&prefix)
            && r.request_context.api_id == c.api_id
            && r.request_context.account_id == c.account_id
            && r.request_context.stage == "$default"
            && r.request_context.domain_name == c.origin_domain
            && r.headers.get("host") == Some(&c.origin_domain)
            && header_matches(r.headers.get("x-auth-origin").map(String::as_str), secret),
    }
}
