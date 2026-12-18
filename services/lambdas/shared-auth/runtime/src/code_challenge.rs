//! The e-mail code challenge under our settings (NOTICE.md): the code lasts `codeMinutes` from its e-mail, an answer
//! within `wrongCodeWaitSeconds` of a wrong one is wrong too, and a retry keeps the code already e-mailed instead of
//! sending another, so the per-person cap counts sign-ins, not typing mistakes. The same rules as our own sign-in
//! (`auth/src/challenge.rs`).
//!
//! A retry knows the code from the previous challenge's `challengeMetadata`, which Cognito passes only to the
//! triggers, never to the browser: `EMAIL_OTP#<expiresAt>#<code>`. A challenge with no code to check (an unknown
//! address, or a person over the cap) keeps the source's plain `EMAIL_OTP`, so from outside the two look the same.
//!
//! This module is ours, not the source's. It depends only on serde_json.
use serde_json::{Value, json};

/// The source's metadata for a code challenge with nothing to check.
pub const OTP_METADATA: &str = "EMAIL_OTP";

/// The metadata of a code challenge that carries its code for a retry.
pub fn otp_metadata(code: &str, expires_at: u64) -> String {
    format!("{OTP_METADATA}#{expires_at}#{code}")
}

/// Whether a session entry's metadata is a code challenge, with or without a carried code.
pub fn is_otp(metadata: &str) -> bool {
    metadata == OTP_METADATA
        || metadata
            .strip_prefix(OTP_METADATA)
            .is_some_and(|rest| rest.starts_with('#'))
}

/// The code and its expiry carried by a code challenge's metadata, if any.
pub fn carried(metadata: &str) -> Option<(u64, String)> {
    let rest = metadata.strip_prefix(OTP_METADATA)?.strip_prefix('#')?;
    let (expires_at, code) = rest.split_once('#')?;
    let expires_at = expires_at.parse().ok()?;
    (code.len() == 6 && code.bytes().all(|c| c.is_ascii_digit()))
        .then(|| (expires_at, code.to_string()))
}

/// What a code challenge checks: the expected code (none when there is nothing to check), its expiry, and the wait
/// after a wrong answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CodeWindow {
    pub code: Option<String>,
    pub expires_at: u64,
    pub not_before: Option<u64>,
}

impl CodeWindow {
    /// The Create response: private parameters for Verify, public ones for the browser, and the metadata for a retry.
    /// Challenge parameters must be strings.
    pub fn response(&self, masked_email: &str, now: u64) -> Value {
        let mut private = match &self.code {
            Some(code) => json!({"answerType": "OTP", "answer": code}),
            None => json!({"answerType": "OTP_UNAVAILABLE"}),
        };
        private["expiresAt"] = self.expires_at.to_string().into();
        let mut public = json!({"challengeType": "EMAIL_OTP", "email": masked_email});
        if let Some(not_before) = self.not_before {
            private["notBefore"] = not_before.to_string().into();
            public["retryAfterSeconds"] = not_before.saturating_sub(now).to_string().into();
        }
        let metadata = match &self.code {
            Some(code) => otp_metadata(code, self.expires_at),
            None => OTP_METADATA.to_string(),
        };
        json!({"privateChallengeParameters": private, "publicChallengeParameters": public, "challengeMetadata": metadata})
    }
}

/// Whether an answer at `now` falls inside the challenge's window: before `expiresAt` and not before `notBefore`.
/// A challenge without `expiresAt`, or with a value that won't parse, has no window (every one we make has it).
pub fn in_window(private: &Value, now: u64) -> bool {
    let number = |name: &str| private[name].as_str().map(str::parse::<u64>);
    let open = match number("notBefore") {
        None => true,
        Some(Ok(not_before)) => now >= not_before,
        Some(Err(_)) => false,
    };
    open && matches!(number("expiresAt"), Some(Ok(expires_at)) if now < expires_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_round_trip() {
        let m = otp_metadata("012345", 1300);
        assert_eq!(m, "EMAIL_OTP#1300#012345");
        assert!(is_otp(&m) && is_otp("EMAIL_OTP"));
        assert!(!is_otp("EMAIL_OTPX") && !is_otp("PASSKEY"));
        assert_eq!(carried(&m), Some((1300, "012345".to_string())));
        assert_eq!(carried("EMAIL_OTP"), None);
        assert_eq!(carried("EMAIL_OTP#x#012345"), None);
        assert_eq!(carried("EMAIL_OTP#1300#12345"), None);
        assert_eq!(carried("PASSKEY#1300#012345"), None);
    }

    #[test]
    fn first_challenge_and_retry() {
        let first = CodeWindow {
            code: Some("123456".into()),
            expires_at: 1300,
            not_before: None,
        }
        .response("r***@example.com", 1000);
        assert_eq!(first["privateChallengeParameters"]["answer"], "123456");
        assert_eq!(first["privateChallengeParameters"]["expiresAt"], "1300");
        assert!(
            first["privateChallengeParameters"]
                .get("notBefore")
                .is_none()
        );
        assert!(
            first["publicChallengeParameters"]
                .get("retryAfterSeconds")
                .is_none()
        );
        assert!(first["publicChallengeParameters"].get("answer").is_none());
        assert_eq!(first["challengeMetadata"], "EMAIL_OTP#1300#123456");

        let retry = CodeWindow {
            code: Some("123456".into()),
            expires_at: 1300,
            not_before: Some(1040),
        }
        .response("r***@example.com", 1010);
        assert_eq!(retry["privateChallengeParameters"]["notBefore"], "1040");
        assert_eq!(
            retry["publicChallengeParameters"]["retryAfterSeconds"],
            "30"
        );
        assert_eq!(
            retry["publicChallengeParameters"]["challengeType"],
            "EMAIL_OTP"
        );

        let nothing = CodeWindow {
            code: None,
            expires_at: 1300,
            not_before: None,
        }
        .response("***@***", 1000);
        assert_eq!(
            nothing["privateChallengeParameters"]["answerType"],
            "OTP_UNAVAILABLE"
        );
        assert_eq!(nothing["challengeMetadata"], "EMAIL_OTP");
        let keys = |v: &Value| {
            v["publicChallengeParameters"]
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<Vec<_>>()
        };
        assert_eq!(keys(&first), keys(&nothing));
    }

    #[test]
    fn the_window() {
        let p = json!({"expiresAt": "1300", "notBefore": "1040"});
        assert!(!in_window(&p, 1039));
        assert!(in_window(&p, 1040));
        assert!(in_window(&p, 1299));
        assert!(!in_window(&p, 1300));
        assert!(in_window(&json!({"expiresAt": "1300"}), 1000));
        assert!(!in_window(&json!({}), 1000));
        assert!(!in_window(&json!({"expiresAt": "soon"}), 1000));
        assert!(!in_window(
            &json!({"expiresAt": "1300", "notBefore": "x"}),
            1100
        ));
    }
}
