//! Fifth Meridian's addition (NOTICE.md item 3): the facts our step-up rules read (OPERATOR-BACK-OFFICE P2, P3, P4, P6;
//! the rules themselves are `common::recovery` in the platform). They sit in this module's own table, in the person's
//! partition beside their passkeys:
//!
//! - `USER#<sub>` / `SESSION#<origin_jti>`: this sign-in passed a passkey assertion, with the passkey's sort key and a TTL
//!   past the refresh token. No row means the session signed in by code. Cognito keeps `origin_jti` across a refresh, so a
//!   session keeps what it proved, and a code session can't gain it from a passkey sign-in elsewhere.
//! - `registeredVia` and, when young, `youngUntil` on `USER#<sub>` / `PASSKEY#<sha256>` (P2).
//! - `USER#<sub>` / `RECOVERY`: `holdUntil` (no payout, transfer or repurchase) and `signingSuspendedUntil` (P4, P6).
//!
//! A passkey added, or one removed, by a session that proves little (a code session, or a young passkey's) on an account
//! with something to lose is young, or leaves a hold. "Something to lose" is read from our own tables through
//! [`StakeProbe`]s, which the configuration names.
use crate::flows::{Error, Flows, Providers};
use crate::workspace_records::{Instant, Key};
use crate::workspace_store::DocumentStore;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PASSKEY_PREFIX: &str = "PASSKEY#";
pub const SESSION_PREFIX: &str = "SESSION#";
pub const RECOVERY_SK: &str = "RECOVERY";
pub const VIA_PASSKEY: &str = "PASSKEY";
pub const VIA_CODE: &str = "OTP";
/// How long a session's row lasts: past the 12-hour refresh token, so it never lapses first.
pub const SESSION_ROW_SECONDS: u64 = 13 * 3600;

pub fn session_key(sub: &str, origin_jti: &str) -> Key {
    Key::user(sub, format!("{SESSION_PREFIX}{origin_jti}"))
}

pub fn recovery_key(sub: &str) -> Key {
    Key::user(sub, RECOVERY_SK)
}

/// The row a passkey sign-in leaves.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFact {
    #[serde(flatten)]
    pub key: Key,
    /// The passkey's sort key, `PASSKEY#<sha256>`.
    pub credential_key: String,
    pub signed_in_at: String,
    pub ttl: u64,
}

impl SessionFact {
    pub fn new(sub: &str, origin_jti: &str, credential_key: &str, now: &Instant) -> Self {
        Self {
            key: session_key(sub, origin_jti),
            credential_key: credential_key.into(),
            signed_in_at: now.iso.clone(),
            ttl: now.epoch_seconds + SESSION_ROW_SECONDS,
        }
    }
}

/// One of our tables whose row under the person means they have something to lose: a holding on the register, or a
/// payout row as a holder or an introducer. The partition value is the person's `sub` (ruling Q4 re-keys `UserId`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StakeProbe {
    pub table: String,
    pub partition_key: String,
    pub sort_key: String,
    pub sort_value: String,
}

impl StakeProbe {
    pub fn valid(&self) -> bool {
        [
            &self.table,
            &self.partition_key,
            &self.sort_key,
            &self.sort_value,
        ]
        .iter()
        .all(|s| !s.trim().is_empty() && s.len() <= 255)
    }
}

fn number(row: &Value, name: &str) -> u64 {
    row.get(name).and_then(Value::as_u64).unwrap_or(0)
}

/// What a person's rows say, for one session. Pure; the same reading as `common::recovery::State`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Proved {
    /// The passkey this session signed in with, if it did and it is still registered.
    pub session_passkey: Option<String>,
    /// That passkey's `youngUntil`, 0 if not young.
    pub session_young_until: u64,
    pub hold_until: u64,
    pub signing_suspended_until: u64,
}

impl Proved {
    pub fn of(passkeys: &[Value], session: Option<&SessionFact>, recovery: Option<&Value>) -> Self {
        let used = session.and_then(|s| {
            passkeys
                .iter()
                .find(|p| p["sk"].as_str() == Some(s.credential_key.as_str()))
        });
        Self {
            session_passkey: used.and_then(|p| p["sk"].as_str()).map(str::to_owned),
            session_young_until: used.map(|p| number(p, "youngUntil")).unwrap_or(0),
            hold_until: recovery.map(|r| number(r, "holdUntil")).unwrap_or(0),
            signing_suspended_until: recovery
                .map(|r| number(r, "signingSuspendedUntil"))
                .unwrap_or(0),
        }
    }

    pub fn signed_in_with_passkey(&self) -> bool {
        self.session_passkey.is_some()
    }

    /// A code session, or a young passkey's: what it adds or removes waits out the cool-off (P2).
    pub fn proves_little(&self, now: u64) -> bool {
        !self.signed_in_with_passkey() || self.session_young_until > now
    }

    pub fn via(&self) -> &'static str {
        if self.signed_in_with_passkey() {
            VIA_PASSKEY
        } else {
            VIA_CODE
        }
    }
}

/// P2: a passkey added by a session that proves little, on an account with something to lose, is young. Pure.
pub fn young_until(proves_little: bool, has_stake: bool, hours: u32, now: u64) -> Option<u64> {
    (proves_little && has_stake).then_some(now + u64::from(hours) * 3600)
}

impl<S: DocumentStore, P: Providers> Flows<S, P> {
    /// What this session proved, read consistently.
    pub async fn proved(&self, sub: &str, origin_jti: &str) -> Result<Proved, Error> {
        let passkeys = self
            .repository
            .user_rows::<Value>(sub, crate::step_up::PASSKEY_PREFIX, true)
            .await?;
        let session = self
            .repository
            .get::<SessionFact>(session_key(sub, origin_jti), true)
            .await?;
        let recovery = self
            .repository
            .get::<Value>(recovery_key(sub), true)
            .await?;
        Ok(Proved::of(&passkeys, session.as_ref(), recovery.as_ref()))
    }

    /// Cognito issued tokens for an assertion: a code round's Verify only accepts the code, so a passkey round passed.
    /// The row names the passkey only if it is the person's. A failure leaves a code session, the stricter reading, so
    /// sign-in goes on.
    pub async fn note_passkey_session(
        &self,
        sub: &str,
        origin_jti: &str,
        credential_id: &str,
        now: &Instant,
    ) {
        let noted = async {
            let credential = self
                .repository
                .credential(credential_id)
                .await?
                .ok_or(Error::Invalid)?;
            if credential.material.user_id != sub
                || credential.key.pk.strip_prefix("USER#") != Some(sub)
            {
                return Err(Error::Forbidden);
            }
            self.repository
                .put_session_fact(&SessionFact::new(sub, origin_jti, &credential.key.sk, now))
                .await?;
            Ok::<(), Error>(())
        };
        if noted.await.is_err() {
            eprintln!("Passkey session not noted");
        }
    }

    /// P2: how a new passkey is marked: how it was added, and until when it is young.
    pub async fn new_passkey_marks(
        &self,
        sub: &str,
        origin_jti: &str,
        now: u64,
    ) -> Result<(&'static str, Option<u64>), Error> {
        let proved = self.proved(sub, origin_jti).await?;
        let young = if proved.proves_little(now) {
            let stake = self.repository.has_stake(sub).await?;
            young_until(true, stake, self.settings.young_passkey_hours, now)
        } else {
            None
        };
        Ok((proved.via(), young))
    }

    /// P2: removing a passkey from a session that proves little, on an account with a stake, holds payouts, transfers
    /// and repurchases. Written before the removal, so a failure leaves the passkey rather than skipping the hold.
    pub async fn hold_for_removal(
        &self,
        sub: &str,
        origin_jti: &str,
        now: u64,
    ) -> Result<(), Error> {
        let proved = self.proved(sub, origin_jti).await?;
        if proved.proves_little(now) && self.repository.has_stake(sub).await? {
            let until = now + u64::from(self.settings.young_passkey_hours) * 3600;
            self.repository.extend_hold(sub, "holdUntil", until).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: u64 = 2_000_000_000;

    fn at() -> Instant {
        Instant {
            iso: "2033-05-18T03:33:20.000Z".into(),
            epoch_seconds: NOW,
        }
    }

    #[test]
    fn a_passkey_session_proves_its_passkey_while_it_is_registered() {
        let fact = SessionFact::new("s", "j", "PASSKEY#a", &at());
        assert_eq!(fact.key.sk, "SESSION#j");
        assert_eq!(fact.ttl, NOW + 13 * 3600);
        let keys = [json!({"pk":"USER#s","sk":"PASSKEY#a"})];
        let proved = Proved::of(&keys, Some(&fact), None);
        assert!(proved.signed_in_with_passkey());
        assert!(!proved.proves_little(NOW));
        assert_eq!(proved.via(), VIA_PASSKEY);
        // Removed since: the session no longer proves it.
        let proved = Proved::of(
            &[json!({"pk":"USER#s","sk":"PASSKEY#b"})],
            Some(&fact),
            None,
        );
        assert!(proved.proves_little(NOW));
        assert_eq!(proved.via(), VIA_CODE);
    }

    #[test]
    fn a_code_session_or_a_young_passkey_proves_little() {
        assert!(Proved::of(&[], None, None).proves_little(NOW));
        let fact = SessionFact::new("s", "j", "PASSKEY#a", &at());
        let young = [json!({"sk":"PASSKEY#a","youngUntil":NOW + 1})];
        assert!(Proved::of(&young, Some(&fact), None).proves_little(NOW));
        assert!(!Proved::of(&young, Some(&fact), None).proves_little(NOW + 1));
    }

    #[test]
    fn holds_are_read_from_the_recovery_row() {
        let row = json!({"sk":"RECOVERY","holdUntil":NOW + 5,"signingSuspendedUntil":NOW + 7});
        let proved = Proved::of(&[], None, Some(&row));
        assert_eq!(
            (proved.hold_until, proved.signing_suspended_until),
            (NOW + 5, NOW + 7)
        );
    }

    #[test]
    fn young_only_with_a_stake_and_a_session_that_proves_little() {
        assert_eq!(young_until(true, true, 72, NOW), Some(NOW + 72 * 3600));
        assert_eq!(young_until(true, false, 72, NOW), None);
        assert_eq!(young_until(false, true, 72, NOW), None);
    }

    #[test]
    fn a_stake_probe_names_every_part() {
        let probe = StakeProbe {
            table: "Holdings-Register".into(),
            partition_key: "UserId".into(),
            sort_key: "Key".into(),
            sort_value: "TOTAL".into(),
        };
        assert!(probe.valid());
        assert!(
            !StakeProbe {
                sort_value: " ".into(),
                ..probe
            }
            .valid()
        );
    }
}
