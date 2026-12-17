//! Seeded from Accounting crates/otp-sender at 4383c2b532ab97efcf98ad449ad9676fad10382e.
//! Retains its verified secret parsing and Mailgun request. Branding and resource
//! references are configured; Cognito encrypted-email-sender mode is unused.
use crate::email::{Message, Sender as EmailSender};
use crate::flows::Error;
use async_trait::async_trait;
use serde::Deserialize;
use zeroize::Zeroizing;
#[derive(Debug)]
pub struct DeliveryError;
type Result<T> = std::result::Result<T, DeliveryError>;
fn check(v: bool) -> Result<()> {
    if v { Ok(()) } else { Err(DeliveryError) }
}
struct SecretEntry(Zeroizing<String>);
impl<'de> Deserialize<'de> for SecretEntry {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        struct SingleEntry;
        impl<'de> serde::de::Visitor<'de> for SingleEntry {
            type Value = SecretEntry;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("one string-valued secret entry")
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(
                self,
                mut map: M,
            ) -> std::result::Result<Self::Value, M::Error> {
                let name = map
                    .next_key::<String>()?
                    .ok_or_else(|| serde::de::Error::custom("missing secret entry"))?;
                if name.is_empty() {
                    return Err(serde::de::Error::custom("empty secret field"));
                }
                let value = Zeroizing::new(map.next_value::<String>()?);
                if value.is_empty() || map.next_key::<serde::de::IgnoredAny>()?.is_some() {
                    return Err(serde::de::Error::custom("ambiguous or empty secret entry"));
                }
                Ok(SecretEntry(value))
            }
        }
        deserializer.deserialize_map(SingleEntry)
    }
}
fn secret_value(value: String) -> Result<Zeroizing<String>> {
    let raw = Zeroizing::new(value);
    check(!raw.is_empty() && raw.len() <= 1024)?;
    if raw.trim_start().starts_with('{') {
        let parsed = serde_json::from_str::<SecretEntry>(&raw).map_err(|_| DeliveryError)?;
        Ok(parsed.0)
    } else {
        Ok(raw)
    }
}

fn email(value: &str) -> bool {
    let parts: Vec<_> = value.split('@').collect();
    value.len() <= 254
        && parts.len() == 2
        && !parts[0].is_empty()
        && parts[1].contains('.')
        && !value
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "<>\"\\".contains(c))
}
pub fn validate_mailgun_values(domain: &str, key: &str, from: &str) -> Result<()> {
    // Static categories only: never log either secret, lengths or parsed fields.
    if !(16..=256).contains(&key.len())
        || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        eprintln!("Authentication Mailgun key format rejected");
        return Err(DeliveryError);
    }
    if !email(from) {
        eprintln!("Authentication Mailgun From bare mailbox rejected");
        return Err(DeliveryError);
    }
    if from.split('@').nth(1) != Some(domain) {
        eprintln!("Authentication Mailgun From domain mismatch");
        return Err(DeliveryError);
    }
    Ok(())
}

pub struct Sender {
    pub secrets: aws_sdk_secretsmanager::Client,
    pub http: reqwest::Client,
    pub key_secret: String,
    pub endpoint: String,
}
pub fn client() -> std::result::Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(5))
        .build()
}
impl Sender {
    async fn secret(&self, arn: &str) -> Result<Zeroizing<String>> {
        let output = self
            .secrets
            .get_secret_value()
            .secret_id(arn)
            .send()
            .await
            .map_err(|_| DeliveryError)?;
        secret_value(output.secret_string.ok_or(DeliveryError)?)
    }
    async fn send_inner(&self, message: &Message) -> Result<()> {
        check(email(&message.to))?;
        check(
            ["https://api.mailgun.net", "https://api.eu.mailgun.net"]
                .contains(&self.endpoint.as_str()),
        )?;
        let key = self.secret(&self.key_secret).await?;
        let domain = message.from.split_once('@').ok_or(DeliveryError)?.1;
        validate_mailgun_values(domain, &key, &message.from)?;
        let response = self
            .http
            .post(format!("{}/v3/{domain}/messages", self.endpoint))
            .basic_auth("api", Some(key.as_str()))
            .form(&[
                ("from", message.from.as_str()),
                ("to", message.to.as_str()),
                ("subject", message.subject.as_str()),
                ("text", message.text.as_str()),
                ("html", message.html.as_str()),
                ("o:tracking", "no"),
                ("o:tracking-clicks", "no"),
                ("o:tracking-opens", "no"),
            ])
            .send()
            .await
            .map_err(|_| DeliveryError)?;
        check(response.status().as_u16() == 200)
    }
}
#[async_trait]
impl EmailSender for Sender {
    async fn send(&self, message: &Message) -> std::result::Result<(), Error> {
        self.send_inner(message)
            .await
            .map_err(|_| Error::Unavailable)
    }
}
