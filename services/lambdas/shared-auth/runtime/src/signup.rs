//! Fifth Meridian's addition (NOTICE.md item 4): investor self sign-up (ONBOARDING ruling 14) with our per-address caps
//! (ruling 27), on an application whose configuration names `selfSignup`.
//!
//! 1. `POST /auth/signup/start {email, acceptTerms}` always answers `{signupId, expiresIn}`, whether or not the address
//!    has an account, so the answer says nothing about it. A cap row per address (`SIGNUP_CAP#<stand-in>` / `CAP`, the
//!    stand-in being the address's SHA-256, counters only) allows one code e-mail a minute and five an hour, as the
//!    sign-in cap does. Within the cap the address gets a code; the attempt row `SIGNUP#<id>` / `ATTEMPT` holds the
//!    code's hash, the stand-in, the expiry and the tries, never the address. Over the cap nothing is sent and the
//!    attempt has no code.
//! 2. `POST /auth/signup/verify {signupId, email, code, firstName, lastName}`. Each answer first takes a try with one
//!    conditional write (the settings' tries, wait and code lifetime, as sign-in), then compares.
//!    - A right code removes the attempt (once). An address with no account gets its Cognito user and its `PROFILE`,
//!      `APP#<app>` and `CLIENT#<selfSignup.clientId>` rows (roles from `selfSignup`, never staff), and an
//!      `auth.signup` audit entry. An address with an account gets nothing new: the code signs it in.
//!    - Either way the person is signed in without a second e-mail: a one-time ticket, its hash on `USER#<sub>` /
//!      `TICKET` for two minutes, answers the `TICKET` challenge the Cognito trigger issues while that row exists.
//!      Verify takes the row off with one conditional delete, so a ticket works once.
//!
//! No row names an address until its code was right.
use crate::flows::{Application, Error, Flows, Providers};
use crate::workspace_records::{Instant, Key, Profile, normalize_email};
use crate::workspace_store::DocumentStore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

pub const ATTEMPT_SK: &str = "ATTEMPT";
pub const TICKET_SK: &str = "TICKET";
pub const TICKET_METADATA: &str = "TICKET";
/// How long the sign-in ticket after a right code is valid.
pub const TICKET_SECONDS: u64 = 120;
/// The longest first or last name accepted.
pub const MAX_NAME_CHARS: usize = 100;
/// The audit action of a new account.
pub const SIGNUP_ACTION: &str = "auth.signup";

/// Which company a self-signed-up investor joins, with which roles (never an admin role).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelfSignup {
    pub client_id: String,
    pub roles: Vec<String>,
}

impl SelfSignup {
    pub fn valid(&self, app: &Application) -> bool {
        !self.client_id.trim().is_empty()
            && self.client_id.len() <= 200
            && !self.roles.is_empty()
            && self.roles.iter().all(|r| app.client_roles.contains(r))
            && !self.roles.iter().any(|r| r == "Admin")
    }
}

fn sha256_hex(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

/// The address's stand-in: its SHA-256, so the cap row never holds the address.
pub fn stand_in(email: &str) -> String {
    sha256_hex(&normalize_email(email))
}

pub fn cap_key(stand_in: &str) -> (String, String) {
    (format!("SIGNUP_CAP#{stand_in}"), "CAP".into())
}

pub fn attempt_key(id: &str) -> Key {
    Key {
        pk: format!("SIGNUP#{id}"),
        sk: ATTEMPT_SK.into(),
    }
}

pub fn ticket_key(sub: &str) -> Key {
    Key::user(sub, TICKET_SK)
}

/// The code's hash, salted with the attempt's id.
pub fn code_hash(id: &str, code: &str) -> String {
    sha256_hex(&format!("{id}:{code}"))
}

pub fn ticket_hash(ticket: &str) -> String {
    sha256_hex(ticket)
}

/// A first or last name as stored: trimmed, 1 to 100 characters, no control characters, double quotes or backslashes
/// (the rule our `add-user.sh` applies).
pub fn clean_name(raw: &str) -> Result<String, Error> {
    let name = raw.trim();
    let count = name.chars().count();
    if count == 0
        || count > MAX_NAME_CHARS
        || name
            .chars()
            .any(|c| c.is_control() || c == '"' || c == '\\')
    {
        return Err(Error::Reply(400, "Enter your name"));
    }
    Ok(name.to_owned())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignupAttempt {
    #[serde(flatten)]
    pub key: Key,
    pub stand_in: String,
    /// Absent when the cap said no: nothing to check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_hash: Option<String>,
    pub expires_at: u64,
    pub tries: u32,
    pub not_before: u64,
    pub ttl: u64,
}

impl SignupAttempt {
    /// A code answer counts only if it matches, for this address. Pure.
    pub fn accepts(&self, id: &str, email: &str, code: &str) -> bool {
        let same_address = self.stand_in.as_bytes().ct_eq(stand_in(email).as_bytes());
        let same_code = self
            .code_hash
            .as_deref()
            .is_some_and(|h| bool::from(h.as_bytes().ct_eq(code_hash(id, code).as_bytes())));
        bool::from(same_address) && same_code
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignupTicket {
    #[serde(flatten)]
    pub key: Key,
    pub ticket_hash: String,
    pub ttl: u64,
}

fn code_format(code: &str) -> bool {
    code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())
}

fn invalid_code() -> Error {
    Error::Reply(400, "Invalid code")
}

impl<S: DocumentStore, P: Providers> Flows<S, P> {
    pub async fn signup_start(
        &self,
        app: &Application,
        signup: &SelfSignup,
        email: &str,
        accept_terms: bool,
        now: &Instant,
    ) -> Result<Value, Error> {
        if !accept_terms {
            return Err(Error::Reply(400, "Accept the terms to create an account"));
        }
        if !signup.valid(app) || !crate::flows::email_valid(email) {
            return Err(Error::Invalid);
        }
        let email = normalize_email(email);
        let id = uuid::Uuid::new_v4().to_string();
        let who = stand_in(&email);
        let t = now.epoch_seconds;
        let expires_at = t + self.settings.code_seconds();
        let (pk, sk) = cap_key(&who);
        let code_hash = if self
            .repository
            .reserve_send(&pk, &sk, &self.settings, t)
            .await?
        {
            let code = zeroize::Zeroizing::new(crate::flows::code());
            self.providers
                .send_code(app, &email, &code, "login", self.settings.code_seconds())
                .await?;
            Some(code_hash(&id, &code))
        } else {
            eprintln!("Sign-up code not sent: per-address cap");
            None
        };
        self.repository
            .put_signup_attempt(&SignupAttempt {
                key: attempt_key(&id),
                stand_in: who,
                code_hash,
                expires_at,
                tries: 0,
                not_before: 0,
                ttl: expires_at + 3600,
            })
            .await?;
        Ok(json!({"signupId":id,"expiresIn":self.settings.code_seconds()}))
    }

    /// A right code: the account (if new) and the ticket. Returns the person's Cognito username.
    #[allow(clippy::too_many_arguments)]
    pub async fn signup_verify(
        &self,
        app: &Application,
        signup: &SelfSignup,
        id: &str,
        email: &str,
        code: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<(String, String), Error> {
        let (first, last) = (clean_name(first)?, clean_name(last)?);
        if !signup.valid(app)
            || !crate::flows::email_valid(email)
            || uuid::Uuid::parse_str(id).is_err()
        {
            return Err(Error::Invalid);
        }
        if !code_format(code) {
            return Err(invalid_code());
        }
        let email = normalize_email(email);
        let t = now.epoch_seconds;
        // The try is taken before the comparison, so parallel guesses each spend one.
        if !self
            .repository
            .take_signup_try(id, &self.settings, t)
            .await?
        {
            return Err(invalid_code());
        }
        let attempt = self
            .repository
            .get::<SignupAttempt>(attempt_key(id), true)
            .await?
            .ok_or_else(invalid_code)?;
        if !attempt.accepts(id, &email, code) || attempt.expires_at <= t {
            return Err(invalid_code());
        }
        if !self.repository.consume_signup_attempt(id).await? {
            return Err(invalid_code());
        }
        let native = self.providers.email_owner(&email).await?;
        let profile = self.repository.profile_by_email(&email).await?;
        let (sub, username) = match (native, profile) {
            (None, None) => {
                self.create_signup_account(app, signup, &email, &first, &last, now)
                    .await?
            }
            (Some(owner), Some(profile)) if profile.key == Key::user(&owner.subject, "PROFILE") => {
                let username = self.providers.username_for_sub(&owner.subject).await?;
                if username != owner.username {
                    return Err(Error::Conflict);
                }
                (owner.subject, username)
            }
            _ => return Err(Error::Conflict),
        };
        let ticket = zeroize::Zeroizing::new(hex_ticket()?);
        self.repository
            .put_signup_ticket(&SignupTicket {
                key: ticket_key(&sub),
                ticket_hash: ticket_hash(&ticket),
                ttl: t + TICKET_SECONDS,
            })
            .await?;
        Ok((username, ticket.to_string()))
    }

    async fn create_signup_account(
        &self,
        app: &Application,
        signup: &SelfSignup,
        email: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<(String, String), Error> {
        let (sub, username) = self.providers.create_user(email).await?;
        let actor = format!("signup:{sub}");
        let profile = Profile::create(&sub, first, last, email, &actor, now);
        let grant = crate::workspace_records::AppGrant::new(&sub, &app.id, &actor, now);
        let member = crate::workspace_records::ClientMembership::new(
            &sub,
            &signup.client_id,
            email,
            &app.vendor,
            signup.roles.clone(),
            &actor,
            now,
        );
        self.repository
            .put_signup_account(&profile, &grant, &member)
            .await?;
        let row = crate::audit::identity(
            SIGNUP_ACTION,
            &sub,
            Some(email),
            &app.client_id,
            json!({"clientId":signup.client_id,"roles":signup.roles}),
            &uuid::Uuid::new_v4().to_string(),
            now,
        );
        if self.providers.audit(row).await.is_err() {
            eprintln!("Sign-up audit write failed");
        }
        Ok((sub, username))
    }

    /// The trigger's half: a `TICKET` challenge while the person has an unexpired ticket.
    pub async fn ticket_waiting(&self, sub: &str, now: u64) -> Result<bool, Error> {
        Ok(self
            .repository
            .get::<SignupTicket>(ticket_key(sub), true)
            .await?
            .is_some_and(|t| t.ttl > now))
    }
}

fn hex_ticket() -> Result<String, Error> {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The `TICKET` challenge Create issues: nothing in it a caller could answer without the ticket.
pub fn ticket_challenge() -> Value {
    json!({"privateChallengeParameters":{"answerType":"TICKET"},
        "publicChallengeParameters":{"challengeType":"TICKET"},"challengeMetadata":TICKET_METADATA})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stand_in_is_the_address_hash_and_never_the_address() {
        let a = stand_in(" Jane@Example.TEST ");
        assert_eq!(a, stand_in("jane@example.test"));
        assert_eq!(a.len(), 64);
        assert!(!a.contains("jane"));
        assert_eq!(cap_key(&a).0, format!("SIGNUP_CAP#{a}"));
    }

    #[test]
    fn an_attempt_accepts_only_its_code_for_its_address() {
        let attempt = SignupAttempt {
            key: attempt_key("id"),
            stand_in: stand_in("jane@example.test"),
            code_hash: Some(code_hash("id", "123456")),
            expires_at: 10,
            tries: 0,
            not_before: 0,
            ttl: 20,
        };
        assert!(attempt.accepts("id", "JANE@example.test", "123456"));
        assert!(!attempt.accepts("id", "jane@example.test", "123457"));
        assert!(!attempt.accepts("id", "joe@example.test", "123456"));
        assert!(!attempt.accepts("other", "jane@example.test", "123456"));
        let capped = SignupAttempt {
            code_hash: None,
            ..attempt
        };
        assert!(!capped.accepts("id", "jane@example.test", "123456"));
    }

    #[test]
    fn names_are_trimmed_and_checked() {
        assert_eq!(clean_name("  Jane ").unwrap(), "Jane");
        assert!(clean_name(" ").is_err());
        assert!(clean_name("a\"b").is_err());
        assert!(clean_name("a\\b").is_err());
        assert!(clean_name(&"x".repeat(101)).is_err());
    }

    #[test]
    fn the_ticket_challenge_carries_nothing_to_answer_with() {
        let c = ticket_challenge();
        assert_eq!(c["challengeMetadata"], "TICKET");
        assert_eq!(
            c["privateChallengeParameters"],
            json!({"answerType":"TICKET"})
        );
        assert_eq!(ticket_hash("t").len(), 64);
    }
}
