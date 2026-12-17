//! One verification-message template and sender interface for SES and Mailgun.
//! Provider selection changes delivery only: OTP generation, limits and auditing
//! remain in the Workspace flow layer.
use crate::flows::{Application, Error, email_valid};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "provider", rename_all = "lowercase", deny_unknown_fields)]
pub enum Config {
    Ses {
        /// Ours (NOTICE.md item 8): the SES region when it isn't the stack's; our sender identity is in us-east-1.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        region: Option<String>,
    },
    Mailgun {
        #[serde(rename = "apiKeySecretArn")]
        api_key_secret_arn: String,
        #[serde(rename = "apiRegion")]
        api_region: MailgunRegion,
    },
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MailgunRegion {
    Us,
    Eu,
}
impl MailgunRegion {
    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Us => "https://api.mailgun.net",
            Self::Eu => "https://api.eu.mailgun.net",
        }
    }
}
impl Config {
    pub fn validate(&self, region: &str, account: &str) -> Result<(), Error> {
        if let Self::Mailgun {
            api_key_secret_arn, ..
        } = self
        {
            if !api_key_secret_arn
                .strip_prefix(&format!(
                    "arn:aws:secretsmanager:{region}:{account}:secret:"
                ))
                .is_some_and(|s| !s.is_empty())
            {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }
}
/// Contains a verification code; never Debug or Serialize.
pub struct Message {
    pub from: String,
    pub to: String,
    pub subject: String,
    pub text: zeroize::Zeroizing<String>,
    pub html: zeroize::Zeroizing<String>,
}
fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn render(source: &str, values: &[(&str, &str)], html: bool) -> Result<String, Error> {
    let mut remaining = source;
    let mut output = String::new();
    while let Some(start) = remaining.find("{{") {
        output.push_str(&remaining[..start]);
        let placeholder = &remaining[start + 2..];
        let end = placeholder.find("}}").ok_or(Error::Invalid)?;
        let value = values
            .iter()
            .find(|(key, _)| *key == &placeholder[..end])
            .map(|(_, value)| *value)
            .ok_or(Error::Invalid)?;
        output.push_str(&if html {
            escape(value)
        } else {
            value.to_owned()
        });
        remaining = &placeholder[end + 2..];
    }
    output.push_str(remaining);
    Ok(output)
}
pub fn verification(
    app: &Application,
    email: &str,
    code: &str,
    purpose: &str,
    expiry: u64,
) -> Result<Message, Error> {
    if !email_valid(&app.sender_identity)
        || app.sender_identity.contains(['<', '>', '"', '\\'])
        || !email_valid(email)
        || code.len() != 6
        || !code.bytes().all(|b| b.is_ascii_digit())
        || !(1..=1800).contains(&expiry)
    {
        return Err(Error::Invalid);
    }
    if !matches!(purpose, "login" | "current-email" | "new-email") {
        return Err(Error::Invalid);
    }
    let origin =
        url::Url::parse(app.origins.first().ok_or(Error::Invalid)?).map_err(|_| Error::Invalid)?;
    let host = origin.host_str().ok_or(Error::Invalid)?;
    // Exact Workspace SES template, rendered once for either configured provider.
    // Per-project branding replaces vendorName; domain binding follows the app origin.
    let template: serde_json::Value =
        serde_json::from_str(include_str!("../templates/otp-code.json"))
            .map_err(|_| Error::Invalid)?;
    let minutes = (expiry / 60).to_string();
    let values = [
        ("vendorName", app.rp_name.as_str()),
        ("email", email),
        ("domain", host),
        ("code", code),
        ("expiryMinutes", minutes.as_str()),
    ];
    let part = |name: &str, html: bool| {
        render(
            template["Template"][name].as_str().ok_or(Error::Invalid)?,
            &values,
            html,
        )
    };
    let text = zeroize::Zeroizing::new(part("TextPart", false)?);
    let html = zeroize::Zeroizing::new(part("HtmlPart", true)?);
    Ok(Message {
        from: app.sender_identity.clone(),
        to: email.into(),
        subject: part("SubjectPart", false)?,
        text,
        html,
    })
}
#[async_trait]
pub trait Sender: Send + Sync {
    async fn send(&self, message: &Message) -> Result<(), Error>;
}
