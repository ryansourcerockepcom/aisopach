//! Fifth Meridian's settings for its copy (plan R1 item 5, ruling Q3), in place of the source's fixed values:
//! token and code lifetimes, the tries and the wait after a wrong code, the per-person cap on code e-mails
//! (HARDENING M7) and log retention.
//!
//! The values live in `shared-auth/settings.json`. Our deploy scripts read that file for the Cognito client (token
//! lifetimes, `AuthSessionValidity`) and the log groups, and write it into the runtime configuration as `settings`.
//! A configuration without `settings` gets [`Settings::RULED`], which a test holds equal to the file.
//!
//! This module is ours, not the source's (NOTICE.md). It has no AWS or WebAuthn dependency, so its rules are tested
//! on their own.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    /// Cognito access token lifetime (minutes).
    pub access_token_minutes: u32,
    /// Cognito ID token lifetime (minutes).
    pub id_token_minutes: u32,
    /// Cognito refresh token lifetime (hours).
    pub refresh_token_hours: u32,
    /// How long an e-mailed code lasts (minutes), counted from the e-mail. Also the client's `AuthSessionValidity`.
    pub code_minutes: u32,
    /// Code answers allowed in one sign-in.
    pub code_tries: u32,
    /// The wait after a wrong code before the next answer counts (seconds).
    pub wrong_code_wait_seconds: u32,
    /// The least time between two code e-mails to one person (seconds).
    pub code_send_cooldown_seconds: u32,
    /// The most code e-mails to one person in an hour window.
    pub code_sends_per_hour: u32,
    /// CloudWatch log retention (days); `None` keeps logs forever.
    pub log_retention_days: Option<u32>,
    /// How long a passkey added by a session that proves little stays young, and how long a removal from one holds
    /// payouts (hours; OPERATOR-BACK-OFFICE P2, `crate::step_up`). Our `fm-auth-YoungPasskeyHours`.
    pub young_passkey_hours: u32,
}

/// The days CloudWatch Logs accepts as a retention period.
pub const LOG_RETENTION_DAYS: [u32; 22] = [
    1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922,
    3288, 3653,
];

/// How long an hour window lasts (seconds), as in our own sign-in (`common::otp`).
pub const SEND_WINDOW_SECONDS: u64 = 3600;

impl Settings {
    /// Ryan's rulings: 15-minute access and ID tokens, 12-hour refresh, 5-minute codes, 3 tries, a 30-second wait
    /// after a wrong code (2026-10-23, Q3), at most one code e-mail a minute and five an hour (HARDENING M7), and
    /// logs kept forever (lib.sh `ensure_log_group`).
    pub const RULED: Settings = Settings {
        access_token_minutes: 15,
        id_token_minutes: 15,
        refresh_token_hours: 12,
        code_minutes: 5,
        code_tries: 3,
        wrong_code_wait_seconds: 30,
        code_send_cooldown_seconds: 60,
        code_sends_per_hour: 5,
        log_retention_days: None,
        young_passkey_hours: 72,
    };

    /// For `#[serde(default = ...)]`.
    pub fn ruled() -> Settings {
        Settings::RULED
    }

    /// Cognito's limits, and the rules that keep the code flow sound. The error names the first setting out of range.
    pub fn validate(&self) -> Result<(), &'static str> {
        let checks: [(bool, &'static str); 10] = [
            (
                (5..=1440).contains(&self.access_token_minutes),
                "accessTokenMinutes",
            ),
            (
                (5..=1440).contains(&self.id_token_minutes),
                "idTokenMinutes",
            ),
            (
                (1..=87_600).contains(&self.refresh_token_hours),
                "refreshTokenHours",
            ),
            // AuthSessionValidity is 3 to 15 minutes.
            ((3..=15).contains(&self.code_minutes), "codeMinutes"),
            // The source's Define step allows one more session after a passkey; five keeps it well inside Cognito's.
            ((1..=5).contains(&self.code_tries), "codeTries"),
            // A wait as long as the code would leave nothing to answer.
            (
                self.wrong_code_wait_seconds < self.code_minutes * 60,
                "wrongCodeWaitSeconds",
            ),
            (
                self.code_send_cooldown_seconds <= 3600,
                "codeSendCooldownSeconds",
            ),
            (
                (1..=60).contains(&self.code_sends_per_hour),
                "codeSendsPerHour",
            ),
            (
                self.log_retention_days
                    .is_none_or(|d| LOG_RETENTION_DAYS.contains(&d)),
                "logRetentionDays",
            ),
            (
                (1..=720).contains(&self.young_passkey_hours),
                "youngPasskeyHours",
            ),
        ];
        checks
            .into_iter()
            .find(|(ok, _)| !ok)
            .map_or(Ok(()), |(_, name)| Err(name))
    }

    /// How long a code lasts (seconds): the e-mail's wording and the challenge's `expiresAt`.
    pub fn code_seconds(&self) -> u64 {
        u64::from(self.code_minutes) * 60
    }

    /// Whether a sign-in that has had `sessions` challenges may have no further code try.
    pub fn tries_used(&self, sessions: usize) -> bool {
        sessions >= self.code_tries as usize
    }

    /// The per-person cap's decision for a code e-mail at `now`. The hour window starts at the first e-mail after the
    /// last window ended. The same rules as our own sign-in's `common::otp::send_decision`, with these settings.
    pub fn send_decision(&self, history: &SendHistory, now: u64) -> SendDecision {
        if history.last_sent_at.is_some_and(|last| {
            now < last.saturating_add(u64::from(self.code_send_cooldown_seconds))
        }) {
            return SendDecision::Cooldown;
        }
        match history.hour_start {
            Some(start) if now < start.saturating_add(SEND_WINDOW_SECONDS) => {
                if history.hour_count >= u64::from(self.code_sends_per_hour) {
                    SendDecision::HourlyCap
                } else {
                    SendDecision::SameWindow
                }
            }
            _ => SendDecision::NewWindow,
        }
    }

    /// The conditional write that records an allowed e-mail on the person's cap row (`USER#<sub>` / `CODE_SENDS`).
    /// Its condition repeats the decision's edges, so a concurrent e-mail that got in first makes it fail, and the
    /// failure means "don't send". `None` when the cap says no.
    pub fn send_write(&self, decision: SendDecision, now: u64) -> Option<SendWrite> {
        let cool = now.saturating_sub(u64::from(self.code_send_cooldown_seconds));
        let window = now.saturating_sub(SEND_WINDOW_SECONDS);
        // The row goes when the window it records is over; the rules never depend on the deletion.
        let ttl = now + SEND_WINDOW_SECONDS + u64::from(self.code_send_cooldown_seconds);
        let names = [
            ("#last", "lastSentAt"),
            ("#start", "hourStart"),
            ("#count", "hourCount"),
            ("#ttl", "ttl"),
        ];
        match decision {
            SendDecision::Cooldown | SendDecision::HourlyCap => None,
            SendDecision::SameWindow => Some(SendWrite {
                update: "SET #last = :now, #count = #count + :one, #ttl = :ttl",
                condition: "(attribute_not_exists(#last) OR #last <= :cool) AND #start > :window AND #count < :max",
                names,
                values: vec![
                    (":now", now),
                    (":one", 1),
                    (":ttl", ttl),
                    (":cool", cool),
                    (":window", window),
                    (":max", u64::from(self.code_sends_per_hour)),
                ],
            }),
            SendDecision::NewWindow => Some(SendWrite {
                update: "SET #last = :now, #start = :now, #count = :one, #ttl = :ttl",
                condition: "(attribute_not_exists(#last) OR #last <= :cool) \
                    AND (attribute_not_exists(#start) OR #start <= :window)",
                names,
                values: vec![
                    (":now", now),
                    (":one", 1),
                    (":ttl", ttl),
                    (":cool", cool),
                    (":window", window),
                ],
            }),
        }
    }
}

/// A person's code e-mails, from their cap row. A missing row or attribute means none yet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendHistory {
    pub last_sent_at: Option<u64>,
    pub hour_start: Option<u64>,
    #[serde(default)]
    pub hour_count: u64,
}

/// Whether a code e-mail may go now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendDecision {
    /// Too soon after the last e-mail.
    Cooldown,
    /// The hour window's e-mails are used up.
    HourlyCap,
    /// Send, counting it in the current window.
    SameWindow,
    /// Send, starting a new window now.
    NewWindow,
}

impl SendDecision {
    pub fn allowed(self) -> bool {
        matches!(self, SendDecision::SameWindow | SendDecision::NewWindow)
    }
}

/// A DynamoDB `UpdateItem` in parts: expression, condition, names and numeric values.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SendWrite {
    pub update: &'static str,
    pub condition: &'static str,
    pub names: [(&'static str, &'static str); 4],
    pub values: Vec<(&'static str, u64)>,
}

/// The partition and sort key of a person's cap row: in their own `USER#` partition, as his table keeps every row about
/// a person (his OTP test holds that only `USER#` partitions exist after a sign-in). Every query of that partition
/// names a sort-key prefix, and our step-up reading (`common::recovery::state_of`) ignores sort keys it doesn't know.
pub fn send_key(sub: &str) -> (String, &'static str) {
    (format!("USER#{sub}"), "CODE_SENDS")
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = include_str!("../../settings.json");

    #[test]
    fn the_file_is_the_ruling() {
        let file: Settings = serde_json::from_str(FILE).expect("settings.json");
        assert_eq!(file, Settings::RULED);
        assert_eq!(file.validate(), Ok(()));
        assert_eq!(file.code_seconds(), 300);
    }

    #[test]
    fn each_setting_is_checked() {
        let bad = |f: fn(&mut Settings)| {
            let mut s = Settings::RULED;
            f(&mut s);
            s.validate()
        };
        assert_eq!(
            bad(|s| s.access_token_minutes = 4),
            Err("accessTokenMinutes")
        );
        assert_eq!(bad(|s| s.id_token_minutes = 1441), Err("idTokenMinutes"));
        assert_eq!(bad(|s| s.refresh_token_hours = 0), Err("refreshTokenHours"));
        assert_eq!(bad(|s| s.code_minutes = 16), Err("codeMinutes"));
        assert_eq!(bad(|s| s.code_minutes = 2), Err("codeMinutes"));
        assert_eq!(bad(|s| s.code_tries = 0), Err("codeTries"));
        assert_eq!(
            bad(|s| s.wrong_code_wait_seconds = 300),
            Err("wrongCodeWaitSeconds")
        );
        assert_eq!(
            bad(|s| s.code_send_cooldown_seconds = 3601),
            Err("codeSendCooldownSeconds")
        );
        assert_eq!(bad(|s| s.code_sends_per_hour = 0), Err("codeSendsPerHour"));
        assert_eq!(
            bad(|s| s.log_retention_days = Some(10)),
            Err("logRetentionDays")
        );
        assert_eq!(bad(|s| s.log_retention_days = Some(30)), Ok(()));
        assert_eq!(bad(|s| s.young_passkey_hours = 0), Err("youngPasskeyHours"));
        assert_eq!(
            bad(|s| s.young_passkey_hours = 721),
            Err("youngPasskeyHours")
        );
        let unknown = FILE.replacen('{', "{\"extra\": 1,", 1);
        assert!(serde_json::from_str::<Settings>(&unknown).is_err());
    }

    #[test]
    fn three_tries() {
        let s = Settings::RULED;
        assert!(!s.tries_used(2));
        assert!(s.tries_used(3));
    }

    #[test]
    fn the_cap_matches_our_sign_in() {
        let s = Settings::RULED;
        let none = SendHistory::default();
        assert_eq!(s.send_decision(&none, 1000), SendDecision::NewWindow);
        let one = SendHistory {
            last_sent_at: Some(1000),
            hour_start: Some(1000),
            hour_count: 1,
        };
        assert_eq!(s.send_decision(&one, 1059), SendDecision::Cooldown);
        assert_eq!(s.send_decision(&one, 1060), SendDecision::SameWindow);
        let five = SendHistory {
            hour_count: 5,
            ..one
        };
        assert_eq!(s.send_decision(&five, 4599), SendDecision::HourlyCap);
        assert_eq!(s.send_decision(&five, 4600), SendDecision::NewWindow);
        assert!(!SendDecision::Cooldown.allowed() && SendDecision::SameWindow.allowed());
    }

    #[test]
    fn the_write_repeats_the_edges() {
        let s = Settings::RULED;
        assert_eq!(s.send_write(SendDecision::Cooldown, 5000), None);
        assert_eq!(s.send_write(SendDecision::HourlyCap, 5000), None);
        let same = s.send_write(SendDecision::SameWindow, 5000).unwrap();
        assert!(same.values.contains(&(":cool", 4940)));
        assert!(same.values.contains(&(":window", 1400)));
        assert!(same.values.contains(&(":max", 5)));
        assert!(same.values.contains(&(":ttl", 5000 + 3600 + 60)));
        let new = s.send_write(SendDecision::NewWindow, 5000).unwrap();
        assert!(new.update.contains("#start = :now"));
        assert!(new.condition.contains("#start <= :window"));
        for w in [&same, &new] {
            for (placeholder, _) in w.names {
                assert!(w.update.contains(placeholder) || w.condition.contains(placeholder));
            }
            for (placeholder, _) in &w.values {
                assert!(w.update.contains(placeholder) || w.condition.contains(placeholder));
            }
        }
        assert_eq!(send_key("abc"), ("USER#abc".to_string(), "CODE_SENDS"));
    }

    #[test]
    fn history_reads_a_missing_row_as_none() {
        let h: SendHistory = serde_json::from_str("{}").unwrap();
        assert_eq!(h, SendHistory::default());
        let h: SendHistory =
            serde_json::from_str(r#"{"lastSentAt":9,"hourStart":8,"hourCount":2,"pk":"x"}"#)
                .unwrap();
        assert_eq!(h.hour_count, 2);
    }
}
