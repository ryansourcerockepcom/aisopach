//! Fifth Meridian's addition (NOTICE.md item 5): the completion of a mailbox-loss recovery that keeps the account
//! (OPERATOR-BACK-OFFICE P4, P6, P8), on this module's table and pool.
//!
//! The dual control stays ours: `fm-auth-Recover` opens the case, a second person signs through our governance gate, the
//! new address proves itself with a code, and every step is audited there. Only the last step lands here, as one call:
//! the new address on the Cognito user and on `PROFILE` and every `CLIENT#` row, every passkey gone, seven days of no
//! payout, transfer or repurchase (`holdUntil`), for a signer 72 hours of no signing (`signingSuspendedUntil`), and a
//! global sign-out. The caller's own writes (its audit entry, the gate's consume) go in the same transaction.
//!
//! Session rows are left to their TTL: with every passkey gone they prove nothing (`crate::step_up::Proved`).
//! A global sign-out ends refresh tokens at once; an access token already out runs to its 15 minutes.
use crate::flows::{Error, Flows, Providers};
use crate::workspace_records::{Instant, Key, normalize_email};
use crate::workspace_store::{DocumentStore, Operation};
use serde_json::{Value, json};

/// P4: seven days of no payout, transfer or repurchase after a recovery.
pub const RECOVERY_HOLD_SECONDS: u64 = 7 * 24 * 3600;
/// P6: a recovered signer's signing is suspended for 72 hours.
pub const SIGNING_SUSPENSION_SECONDS: u64 = 72 * 3600;
/// DynamoDB's limit on one transaction.
const MAX_ACTIONS: usize = 100;

/// What the caller needs afterwards: whom to tell, and whether the sign-out went through.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recovered {
    pub sub: String,
    pub username: String,
    pub old_email: String,
    pub new_email: String,
    pub passkeys_removed: usize,
    pub hold_until: u64,
    pub signing_suspended_until: u64,
    /// False if Cognito refused the global sign-out three times: the caller alerts and retries it.
    pub signed_out: bool,
}

/// The holds after a recovery, never shorter than ones already running. Pure.
pub fn holds_after(
    signer: bool,
    current_hold: u64,
    current_suspension: u64,
    now: u64,
) -> (u64, u64) {
    let hold = current_hold.max(now + RECOVERY_HOLD_SECONDS);
    let suspension = if signer {
        current_suspension.max(now + SIGNING_SUSPENSION_SECONDS)
    } else {
        current_suspension
    };
    (hold, suspension)
}

/// The transaction on this module's table. Pure.
#[allow(clippy::too_many_arguments)]
pub fn completion_actions(
    table: &str,
    sub: &str,
    old_email: &str,
    new_email: &str,
    clients: &[Key],
    passkeys: &[Key],
    pending_email_change: bool,
    holds: (u64, u64),
    now: &Instant,
) -> Vec<Value> {
    let mut actions = vec![
        json!({"Update":{"TableName":table,"Key":Key::user(sub,"PROFILE"),
        "UpdateExpression":"SET email = :new, updatedAt = :at, updatedBy = :by",
        "ConditionExpression":"email = :old",
        "ExpressionAttributeValues":{":new":new_email,":old":old_email,":at":now.iso,":by":"system:recovery"}}}),
    ];
    for key in clients {
        actions.push(
            json!({"Update":{"TableName":table,"Key":key,"UpdateExpression":"SET email = :new",
            "ConditionExpression":"attribute_exists(pk) AND attribute_exists(sk)",
            "ExpressionAttributeValues":{":new":new_email}}}),
        );
    }
    for key in passkeys {
        actions.push(json!({"Delete":{"TableName":table,"Key":key}}));
    }
    if pending_email_change {
        // A change in flight for the lost mailbox goes with it.
        actions.push(
            json!({"Delete":{"TableName":table,"Key":Key::user(sub,"PENDING_EMAIL_CHANGE")}}),
        );
    }
    actions.push(
        json!({"Update":{"TableName":table,"Key":crate::step_up::recovery_key(sub),
        "UpdateExpression":"SET holdUntil = :h, signingSuspendedUntil = :s, recoveredAt = :at",
        "ExpressionAttributeValues":{":h":holds.0,":s":holds.1,":at":now.iso}}}),
    );
    actions
}

impl<S: DocumentStore, P: Providers> Flows<S, P> {
    /// The completion. `signer`: the person holds a governance role (P6). `extra`: the caller's own transaction actions.
    pub async fn recover_account(
        &self,
        sub: &str,
        new_email: &str,
        signer: bool,
        extra: Vec<Value>,
        now: &Instant,
    ) -> Result<Recovered, Error> {
        if !crate::flows::email_valid(new_email) {
            return Err(Error::Invalid);
        }
        let new_email = normalize_email(new_email);
        let profile = self.profile(sub, now).await?;
        if profile.email == new_email {
            return Err(Error::Invalid);
        }
        if self.providers.email_owner(&new_email).await?.is_some()
            || self
                .repository
                .profile_by_email(&new_email)
                .await?
                .is_some()
        {
            return Err(Error::Conflict);
        }
        let username = self.providers.username_for_sub(sub).await?;
        let keys = |rows: Vec<Value>| -> Result<Vec<Key>, Error> {
            rows.into_iter()
                .map(|r| serde_json::from_value::<Key>(r).map_err(|_| Error::Unavailable))
                .collect()
        };
        let clients = keys(
            self.repository
                .user_rows::<Value>(sub, "CLIENT#", true)
                .await?,
        )?;
        let passkeys = keys(
            self.repository
                .user_rows::<Value>(sub, crate::step_up::PASSKEY_PREFIX, true)
                .await?,
        )?;
        let pending = self
            .repository
            .get::<Value>(Key::user(sub, "PENDING_EMAIL_CHANGE"), true)
            .await?
            .is_some();
        let recovery = self
            .repository
            .get::<Value>(crate::step_up::recovery_key(sub), true)
            .await?;
        let current = |name: &str| {
            recovery
                .as_ref()
                .and_then(|r| r.get(name))
                .and_then(Value::as_u64)
                .unwrap_or(0)
        };
        let holds = holds_after(
            signer,
            current("holdUntil"),
            current("signingSuspendedUntil"),
            now.epoch_seconds,
        );
        let mut actions = completion_actions(
            &self.repository.users,
            sub,
            &profile.email,
            &new_email,
            &clients,
            &passkeys,
            pending,
            holds,
            now,
        );
        actions.extend(extra);
        if actions.len() > MAX_ACTIONS {
            return Err(Error::Reply(409, "Too many rows for one recovery"));
        }
        // Cognito first, so the address can never be on the rows and not on the user; put back if the rows refuse.
        self.providers.update_email(&username, &new_email).await?;
        if let Err(e) = self
            .repository
            .store
            .execute(Operation::Transact, json!({"TransactItems":actions}))
            .await
        {
            if self
                .providers
                .update_email(&username, &profile.email)
                .await
                .is_err()
            {
                eprintln!("Recovery: Cognito address not put back after the rows refused");
            }
            return Err(e.into());
        }
        let mut signed_out = false;
        for _ in 0..3 {
            if self.providers.sign_out(&username).await.is_ok() {
                signed_out = true;
                break;
            }
        }
        Ok(Recovered {
            sub: sub.into(),
            username,
            old_email: profile.email,
            new_email,
            passkeys_removed: passkeys.len(),
            hold_until: holds.0,
            signing_suspended_until: holds.1,
            signed_out,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 2_000_000_000;

    #[test]
    fn holds_never_shorten_and_only_signers_are_suspended() {
        assert_eq!(holds_after(false, 0, 0, NOW), (NOW + 7 * 86400, 0));
        assert_eq!(
            holds_after(true, 0, 0, NOW),
            (NOW + 7 * 86400, NOW + 72 * 3600)
        );
        let later = NOW + 30 * 86400;
        assert_eq!(holds_after(true, later, later, NOW), (later, later));
    }

    #[test]
    fn the_transaction_moves_the_address_clears_passkeys_and_holds() {
        let now = Instant {
            iso: "2033-05-18T03:33:20.000Z".into(),
            epoch_seconds: NOW,
        };
        let actions = completion_actions(
            "T",
            "s",
            "old@example.test",
            "new@example.test",
            &[Key::user("s", "CLIENT#c")],
            &[Key::user("s", "PASSKEY#a"), Key::user("s", "PASSKEY#b")],
            true,
            (NOW + 1, 0),
            &now,
        );
        assert_eq!(actions.len(), 6);
        assert_eq!(actions[0]["Update"]["ConditionExpression"], "email = :old");
        assert_eq!(actions[1]["Update"]["Key"]["sk"], "CLIENT#c");
        assert_eq!(actions[2]["Delete"]["Key"]["sk"], "PASSKEY#a");
        assert_eq!(actions[4]["Delete"]["Key"]["sk"], "PENDING_EMAIL_CHANGE");
        assert_eq!(actions[5]["Update"]["Key"]["sk"], "RECOVERY");
        assert_eq!(
            actions[5]["Update"]["ExpressionAttributeValues"][":h"],
            NOW + 1
        );
    }
}
