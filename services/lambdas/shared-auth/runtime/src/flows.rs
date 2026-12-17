//! Workspace auth flows over the flat repository and explicit provider boundaries.
use crate::{
    binding::Binding, workspace_passkeys as passkeys, workspace_records::*, workspace_store::*,
};
use async_trait::async_trait;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use subtle::ConstantTimeEq;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Reply(u16, &'static str),
    Invalid,
    Unauthorized,
    Forbidden,
    NotFound,
    Conflict,
    RateLimited,
    Unavailable,
}
impl From<StoreError> for Error {
    fn from(e: StoreError) -> Self {
        match e {
            StoreError::Invalid => Self::Invalid,
            StoreError::NotFound => Self::NotFound,
            StoreError::Conflict => Self::Conflict,
            StoreError::RateLimited => Self::RateLimited,
            _ => Self::Unavailable,
        }
    }
}
impl From<crate::passkey_store::PasskeyError> for Error {
    fn from(e: crate::passkey_store::PasskeyError) -> Self {
        match e {
            crate::passkey_store::PasskeyError::Invalid => Self::Invalid,
            crate::passkey_store::PasskeyError::Rejected => Self::Invalid,
            crate::passkey_store::PasskeyError::Conflict => Self::Conflict,
            _ => Self::Unavailable,
        }
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Reply(_, message) => message,
            Self::Invalid => "Invalid request",
            Self::Unauthorized => "Invalid or expired access token",
            Self::Forbidden => "Forbidden",
            Self::NotFound => "Not found",
            Self::Conflict => "Conflict",
            Self::RateLimited => "rate_limited",
            Self::Unavailable => "Failed to process authentication",
        })
    }
}
impl std::error::Error for Error {}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginBranding {
    pub display_name: String,
    pub logo_url: Option<String>,
    pub badge_light: Option<String>,
    pub badge_dark: Option<String>,
    pub primary_color: String,
    pub terms_url: Option<String>,
}
impl LoginBranding {
    pub fn validate(&self) -> bool {
        !self.display_name.trim().is_empty()
            && self.display_name.len() <= 100
            && !self.display_name.chars().any(char::is_control)
            && self.primary_color.len() == 7
            && self.primary_color.starts_with('#')
            && self.primary_color[1..]
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
            && [
                &self.logo_url,
                &self.badge_light,
                &self.badge_dark,
                &self.terms_url,
            ]
            .into_iter()
            .all(|value| {
                value.as_ref().is_none_or(|s| {
                    (s.starts_with('/') && !s.starts_with("//") && !s.contains('\\'))
                        || url::Url::parse(s).is_ok_and(|u| {
                            u.scheme() == "https"
                                && u.username().is_empty()
                                && u.password().is_none()
                        })
                })
            })
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Application {
    pub name: String,
    pub id: String,
    pub client_id: String,
    pub vendor: String,
    pub rp_name: String,
    pub sender_identity: String,
    pub login_branding: LoginBranding,
    pub rp_id: String,
    pub origins: Vec<String>,
    pub callback_urls: Vec<String>,
    pub policy_store_id: String,
    pub app_roles: Vec<String>,
    pub client_roles: Vec<String>,
    #[serde(default)]
    pub client_manager_roles: Vec<String>,
    #[serde(default)]
    pub managed_client_applications: Vec<String>,
    #[serde(default)]
    pub client_directory_conditions: Vec<crate::client_directory::DirectoryCondition>,
    /// Ours (crate::signup, NOTICE.md item 4): investor self sign-up into this company, if set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_signup: Option<crate::signup::SelfSignup>,
}
impl Application {
    pub fn binding(&self) -> Binding {
        Binding {
            client_id: self.client_id.clone(),
            rp_name: self.rp_name.clone(),
            rp_id: self.rp_id.clone(),
            origins: self.origins.clone(),
        }
    }
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Claims {
    #[serde(rename = "custom:switchId")]
    pub switch_id: Option<String>,
    #[serde(rename = "custom:applicationId")]
    pub selected_application: Option<String>,
    #[serde(rename = "custom:vendor")]
    pub vendor: String,
    pub sub: String,
    pub username: String,
    pub client_id: String,
    pub origin_jti: String,
    #[serde(rename = "custom:clientId", default)]
    pub selected_client: Option<String>,
    #[serde(rename = "custom:authSessionId", default)]
    pub auth_session_id: Option<String>,
}
#[derive(Clone)]
pub struct Permission {
    pub user_id: String,
    pub application_id: String,
    pub client_id: String,
    pub roles: Vec<String>,
    pub subject_id: String,
    pub action: String,
    pub policy_store_id: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmailOwner {
    pub subject: String,
    pub username: String,
}
#[async_trait]
pub trait Providers: Send + Sync {
    async fn create_user(&self, _email: &str) -> Result<(String, String), Error> {
        Err(Error::Unavailable)
    }
    async fn update_email(&self, _username: &str, _email: &str) -> Result<(), Error> {
        Err(Error::Unavailable)
    }
    async fn email_owner(&self, _email: &str) -> Result<Option<EmailOwner>, Error> {
        Err(Error::Unavailable)
    }
    async fn username_for_sub(&self, sub: &str) -> Result<String, Error>;
    async fn send_code(
        &self,
        app: &Application,
        email: &str,
        code: &str,
        purpose: &str,
        expiry: u64,
    ) -> Result<(), Error>;
    async fn authorize(&self, input: Permission) -> Result<bool, Error>;
    async fn initiate(&self, app: &Application, username: &str) -> Result<Value, Error>;
    async fn answer(
        &self,
        app: &Application,
        username: &str,
        session: &str,
        answer: &str,
        metadata: Value,
    ) -> Result<Value, Error>;
    async fn refresh(
        &self,
        app: &Application,
        refresh: &str,
        session: &str,
        selection_required: bool,
    ) -> Result<Value, Error>;
    async fn sign_out(&self, access_token: &str) -> Result<(), Error>;
    async fn audit(&self, _row: Value) -> Result<(), Error> {
        Err(Error::Unavailable)
    }
    async fn client_eligible(&self, _app: &Application, _client: &str) -> Result<bool, Error> {
        Err(Error::Unavailable)
    }
    async fn client_name(&self, _client_id: &str) -> Result<String, Error> {
        Err(Error::Unavailable)
    }
}
pub struct Flows<S, P> {
    pub repository: Repository<S>,
    pub providers: P,
    /// Our lifetimes, tries, wait and cap (crate::settings, NOTICE.md).
    pub settings: crate::settings::Settings,
}
pub fn instant() -> Instant {
    let now = chrono::Utc::now();
    Instant {
        iso: now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        epoch_seconds: now.timestamp() as u64,
    }
}
pub fn email_valid(v: &str) -> bool {
    let v = normalize_email(v);
    v.len() <= 254
        && v.split_once('@')
            .is_some_and(|(l, d)| !l.is_empty() && d.contains('.') && !d.contains('@'))
        && !v
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "\"\\".contains(c))
}
pub(crate) fn code() -> String {
    rand::rng().random_range(100000..999999).to_string()
}
fn otp_equal(actual: &str, expected: &str) -> bool {
    actual.len() == 6
        && actual.bytes().all(|c| c.is_ascii_digit())
        && expected.len() == 6
        && bool::from(actual.as_bytes().ct_eq(expected.as_bytes()))
}
fn mask_email(email: &str) -> String {
    let Some((local, domain)) = email.split_once('@') else {
        return "***@***".into();
    };
    format!(
        "{}{}@{domain}",
        local.chars().next().unwrap_or('*'),
        "*".repeat(local.chars().count().saturating_sub(1).min(5))
    )
}
fn value_str<'a>(v: &'a Value, k: &str) -> Result<&'a str, Error> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Error::Invalid)
}
impl<S: DocumentStore, P: Providers> Flows<S, P> {
    pub async fn profile(&self, sub: &str, now: &Instant) -> Result<Profile, Error> {
        if let Some(p) = self
            .repository
            .get::<PendingEmailChange>(Key::user(sub, "PENDING_EMAIL_CHANGE"), false)
            .await?
        {
            if p.cognito_updated == Some(true) {
                self.repository.finalize_email(sub, &p, now).await?;
            }
        }
        self.repository
            .get(Key::user(sub, "PROFILE"), true)
            .await?
            .ok_or(Error::NotFound)
    }
    pub async fn validate_selection(
        &self,
        app: &Application,
        claims: &Claims,
    ) -> Result<(), Error> {
        let session = claims
            .auth_session_id
            .as_deref()
            .unwrap_or(&claims.origin_jti);
        let row = self
            .repository
            .get::<Selection>(Key::selection(&claims.sub, &app.client_id, session), true)
            .await?;
        match row {
            Some(row)
                if row.user_sub == claims.sub
                    && row.app_client_id == app.client_id
                    && row.session_id == session
                    && !row.switch_id.is_empty()
                    && claims.switch_id.as_deref() == Some(row.switch_id.as_str())
                    && claims.selected_application.as_deref()
                        == Some(row.application_id.as_str())
                    && ((row.kind == "client"
                        && claims.selected_client.as_deref() == Some(row.company_id.as_str()))
                        || (row.kind == "application"
                            && row.company_id.is_empty()
                            && claims.selected_client.is_none()))
                    && row.ttl > instant().epoch_seconds =>
            {
                Ok(())
            }
            None if claims.selected_client.is_none()
                && claims.selected_application.is_none()
                && claims.switch_id.is_none() =>
            {
                Ok(())
            }
            _ => Err(Error::Forbidden),
        }
    }
    /// Supported consumer guard. The HTTP adapter verifies the JWT before calling
    /// this function; callers of this Rust interface must verify it themselves.
    pub async fn validate_consumer_selection(
        &self,
        app: &Application,
        claims: &Claims,
    ) -> Result<crate::contracts::ValidatedSelection, Error> {
        if claims.selected_application.as_deref() != Some(app.id.as_str())
            || claims.switch_id.is_none()
        {
            return Err(Error::Forbidden);
        }
        self.check_access(app, claims, "ReadProfile", None).await?;
        Ok(crate::contracts::ValidatedSelection {
            valid: true,
            sub: claims.sub.clone(),
            application_id: app.id.clone(),
            client_id: claims.selected_client.clone(),
            vendor: claims.vendor.clone(),
            switch_id: claims.switch_id.clone().ok_or(Error::Forbidden)?,
        })
    }
    pub async fn check_access(
        &self,
        app: &Application,
        claims: &Claims,
        action: &str,
        subject: Option<&str>,
    ) -> Result<(), Error> {
        self.validate_selection(app, claims).await?;
        if claims.client_id != app.client_id || claims.vendor != app.vendor {
            return Err(Error::Forbidden);
        }
        if matches!(
            action,
            "ReadAppUsers" | "ManageAppUsers" | "ReadClientUsers" | "ManageClientUsers"
        ) && claims.selected_application.as_deref() != Some(app.id.as_str())
        {
            return Err(Error::Forbidden);
        }
        let app_row: Value = self
            .repository
            .get(Key::user(&claims.sub, format!("APP#{}", app.id)), true)
            .await?
            .ok_or(Error::Forbidden)?;
        let mut roles = app_row
            .get("roles")
            .map(|v| {
                serde_json::from_value::<Vec<String>>(v.clone()).map_err(|_| Error::Unavailable)
            })
            .transpose()?
            .unwrap_or_default();
        // Portal views share the login/selection, while each operation retains
        // its own application or client permission boundary.
        let app_scope = matches!(action, "ReadAppUsers" | "ManageAppUsers" | "SelectClient");
        let client = if app_scope {
            ""
        } else {
            claims.selected_client.as_deref().unwrap_or("")
        };
        if !client.is_empty() {
            let membership: ClientMembership = self
                .repository
                .get(Key::user(&claims.sub, format!("CLIENT#{client}")), true)
                .await?
                .ok_or(Error::Forbidden)?;
            if membership.vendor != app.vendor || membership.client_id != client {
                return Err(Error::Forbidden);
            }
            roles = membership.roles;
            // Tokens never replace the login-bound canonical selection.
            let session = claims.auth_session_id.as_deref().ok_or(Error::Forbidden)?;
            let row: Selection = self
                .repository
                .get(Key::selection(&claims.sub, &app.client_id, session), true)
                .await?
                .ok_or(Error::Forbidden)?;
            if row.user_sub != claims.sub
                || row.app_client_id != app.client_id
                || row.session_id != session
                || row.company_id != client
                || row.application_id != app.id
                || uuid::Uuid::parse_str(&row.switch_id).is_err()
                || !matches!(row.kind.as_str(), "client" | "application")
                || row.ttl <= instant().epoch_seconds
            {
                return Err(Error::Forbidden);
            }
        }
        if !self
            .providers
            .authorize(Permission {
                user_id: claims.sub.clone(),
                application_id: app.id.clone(),
                client_id: client.into(),
                roles,
                subject_id: subject.unwrap_or(&claims.sub).into(),
                action: action.into(),
                policy_store_id: app.policy_store_id.clone(),
            })
            .await?
        {
            return Err(Error::Forbidden);
        }
        Ok(())
    }
    pub async fn start_login(&self, app: &Application, email: &str) -> Result<Value, Error> {
        if !email_valid(email) {
            return Err(Error::Invalid);
        }
        let email = normalize_email(email);
        let native = self.providers.email_owner(&email).await?;
        let profile = self.repository.profile_by_email(&email).await?;
        let username = match (native, profile) {
            (None, None) => uuid::Uuid::new_v4().to_string(),
            (Some(owner), Some(profile)) if profile.key == Key::user(&owner.subject, "PROFILE") => {
                let username = self.providers.username_for_sub(&owner.subject).await?;
                if username != owner.username {
                    return Err(Error::Conflict);
                }
                username
            }
            _ => return Err(Error::Conflict),
        };
        let step = self.providers.initiate(app, &username).await?;
        Ok(json!({"username":username,"step":step}))
    }
    pub async fn update_profile(
        &self,
        sub: &str,
        first: &str,
        last: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        let current = self.profile(sub, now).await?;
        self.repository
            .put_profile(&Profile::update(sub, first, last, &current.email, now))
            .await?;
        Ok(json!({"message":"Profile updated"}))
    }
    pub async fn begin_registration(
        &self,
        app: &Application,
        claims: &Claims,
        origin: &str,
        name: Option<&str>,
        now: &Instant,
    ) -> Result<Value, Error> {
        let profile = self.profile(&claims.sub, now).await?;
        let existing = self
            .repository
            .user_rows::<Credential>(&claims.sub, "PASSKEY#", false)
            .await?;
        let (row, options) = passkeys::registration_begin(
            &app.binding(),
            &claims.sub,
            &claims.username,
            &profile.email,
            origin,
            &existing,
            now,
        )?;
        self.repository.put_challenge(&row).await?;
        let mut result = json!({"challengeId":row.challenge_id,"options":options});
        if let Some(name) = name {
            result["friendlyNameHint"] = name.into();
        }
        Ok(result)
    }
    pub async fn complete_registration(
        &self,
        app: &Application,
        claims: &Claims,
        origin: &str,
        id: &str,
        credential: Value,
        name: Option<&str>,
        now: &Instant,
    ) -> Result<Value, Error> {
        let row = self
            .repository
            .challenge(id, now.epoch_seconds)
            .await?
            .ok_or(Error::Invalid)?;
        if row.user_id.as_deref() != Some(&claims.sub)
            || row.ceremony != Ceremony::Registration
            || row.origin != origin
            || row.rp_id != app.rp_id
        {
            return Err(Error::Invalid);
        }
        let name = name
            .map(str::trim)
            .map(|s| s.chars().take(64).collect::<String>())
            .unwrap_or_else(|| format!("Passkey {}", &now.iso[..10]));
        if name.is_empty() {
            return Err(Error::Invalid);
        }
        let response = serde_json::from_value(credential).map_err(|_| Error::Invalid)?;
        let profile = self.profile(&claims.sub, now).await?;
        let verified = passkeys::registration_complete(
            &app.binding(),
            &row,
            &claims.username,
            &profile.email,
            origin,
            &response,
            &name,
            now,
        );
        let stored = match verified {
            Ok(v) => v,
            Err(e) => {
                self.repository.delete_challenge(id).await?;
                return Err(e.into());
            }
        };
        if self
            .repository
            .credential(&stored.material.credential_id)
            .await?
            .is_some()
        {
            self.repository.delete_challenge(id).await?;
            return Err(Error::Conflict);
        }
        // Ours (crate::step_up): how the passkey was added, and whether it is young (P2).
        let (via, young) = self
            .new_passkey_marks(&claims.sub, &claims.origin_jti, now.epoch_seconds)
            .await?;
        self.repository
            .put_credential_marked(&stored, via, young)
            .await?;
        self.repository.delete_challenge(id).await?;
        Ok(
            json!({"credentialId":stored.material.credential_id,"friendlyName":stored.material.friendly_name,"createdAt":stored.created_at}),
        )
    }
    pub async fn discover_begin(&self, app: &Application, now: &Instant) -> Result<Value, Error> {
        let (row, options) = passkeys::authentication_begin(&app.binding(), None, &[], now)?;
        self.repository.put_challenge(&row).await?;
        Ok(json!({"challengeId":row.challenge_id,"options":options}))
    }
    pub async fn discover_resolve(
        &self,
        app: &Application,
        challenge: &str,
        credential: &str,
        canonical: bool,
        now: &Instant,
    ) -> Result<Value, Error> {
        if self
            .repository
            .resolve_attempt(credential, now.epoch_seconds)
            .await?
            > 5
        {
            return Err(Error::RateLimited);
        }
        let row = self
            .repository
            .challenge(challenge, now.epoch_seconds)
            .await?
            .ok_or(Error::Invalid)?;
        let credential = self
            .repository
            .credential(credential)
            .await?
            .ok_or(Error::Invalid)?;
        if row.ceremony != Ceremony::Authentication
            || row.rp_id != app.rp_id
            || credential.material.rp_id != app.rp_id
        {
            return Err(Error::Invalid);
        }
        if canonical {
            let profile = self.profile(&credential.material.user_id, now).await?;
            Ok(
                json!({"cognitoUsername":credential.material.cognito_username,"email":profile.email}),
            )
        } else {
            Ok(json!({"email":credential.material.email}))
        }
    }
    pub async fn select_client(
        &self,
        app: &Application,
        claims: &Claims,
        id: &str,
        now: &Instant,
    ) -> Result<(), Error> {
        self.select_application(app, claims, Some(id), now).await
    }
    pub async fn select_application(
        &self,
        app: &Application,
        claims: &Claims,
        company: Option<&str>,
        now: &Instant,
    ) -> Result<(), Error> {
        if claims.client_id != app.client_id || claims.vendor != app.vendor {
            return Err(Error::Forbidden);
        }
        self.repository
            .get::<Value>(Key::user(&claims.sub, format!("APP#{}", app.id)), true)
            .await?
            .ok_or(Error::Forbidden)?;
        if let Some(id) = company {
            let member: ClientMembership = self
                .repository
                .get(Key::user(&claims.sub, format!("CLIENT#{id}")), true)
                .await?
                .ok_or(Error::Forbidden)?;
            if member.vendor != app.vendor || member.client_id != id {
                return Err(Error::Forbidden);
            }
        }
        let mut row = Selection::client(
            &claims.sub,
            &app.client_id,
            claims
                .auth_session_id
                .as_deref()
                .unwrap_or(&claims.origin_jti),
            &app.id,
            company.unwrap_or(""),
            now,
        );
        if company.is_none() {
            row.kind = "application".into();
        }
        self.repository
            .put_selection(&row, now.epoch_seconds)
            .await?;
        Ok(())
    }
    pub async fn portal_destinations(
        &self,
        apps: &[Application],
        brand: &Application,
        claims: &Claims,
    ) -> Result<Value, Error> {
        self.validate_selection(brand, claims).await?;
        let mut applications = Vec::new();
        for app in apps
            .iter()
            .filter(|app| app.client_id == brand.client_id && app.vendor == brand.vendor)
        {
            if let Some(grant) = self
                .repository
                .get::<Value>(Key::user(&claims.sub, format!("APP#{}", app.id)), true)
                .await?
            {
                let roles = serde_json::from_value::<Vec<String>>(
                    grant.get("roles").cloned().unwrap_or(json!([])),
                )
                .map_err(|_| Error::Unavailable)?;
                let admin = self
                    .providers
                    .authorize(Permission {
                        user_id: claims.sub.clone(),
                        application_id: app.id.clone(),
                        client_id: String::new(),
                        roles,
                        subject_id: claims.sub.clone(),
                        action: "ManageAppUsers".into(),
                        policy_store_id: app.policy_store_id.clone(),
                    })
                    .await?;
                applications.push(json!({"applicationId":app.id,"applicationName":app.name,"hasAdminAccess":admin}));
            }
        }
        if applications.is_empty() {
            return Err(Error::Forbidden);
        }
        let members = self
            .repository
            .user_rows::<ClientMembership>(&claims.sub, "CLIENT#", true)
            .await?;
        let mut clients = Vec::new();
        for member in members
            .into_iter()
            .filter(|member| member.vendor == brand.vendor)
        {
            clients.push(json!({"clientId":member.client_id,"clientName":self.providers.client_name(&member.client_id).await?}));
        }
        Ok(
            json!({"hasAdminAccess":applications.iter().any(|app|app["hasAdminAccess"]==true),"applications":applications,"clients":clients,"salesCompanies":[],"trustOrganizations":[]}),
        )
    }
    pub async fn selection_claims(
        &self,
        app: &Application,
        sub: &str,
        metadata: &Value,
        now: &Instant,
    ) -> Result<Value, Error> {
        let Some(session) = metadata.get("authSessionId").and_then(Value::as_str) else {
            return Ok(json!({"custom:vendor":app.vendor}));
        };
        let row = self
            .repository
            .get::<Selection>(Key::selection(sub, &app.client_id, session), true)
            .await?;
        let Some(row) = row else {
            return if metadata["authSelectionRequired"] == "true" {
                Err(Error::Forbidden)
            } else {
                Ok(json!({"custom:vendor":app.vendor}))
            };
        };
        if row.user_sub != sub
            || row.app_client_id != app.client_id
            || row.session_id != session
            || row.ttl <= now.epoch_seconds
            || row.application_id != app.id
            || uuid::Uuid::parse_str(&row.switch_id).is_err()
            || !matches!(row.kind.as_str(), "client" | "application")
        {
            return Err(Error::Forbidden);
        }
        self.repository
            .get::<Value>(Key::user(sub, format!("APP#{}", app.id)), true)
            .await?
            .ok_or(Error::Forbidden)?;
        let mut claims = json!({"custom:switchId":row.switch_id,"custom:vendor":app.vendor,"custom:applicationId":app.id,"custom:authSessionId":session});
        if row.kind == "client" {
            let member: ClientMembership = self
                .repository
                .get(Key::user(sub, format!("CLIENT#{}", row.company_id)), true)
                .await?
                .ok_or(Error::Forbidden)?;
            if member.vendor != app.vendor || member.client_id != row.company_id {
                return Err(Error::Forbidden);
            }
            claims["custom:clientId"] = json!(row.company_id);
        } else if !row.company_id.is_empty() {
            return Err(Error::Forbidden);
        }
        Ok(claims)
    }
    pub async fn start_email(
        &self,
        app: &Application,
        sub: &str,
        new_email: &str,
        now: &Instant,
    ) -> Result<Value, Error> {
        if !email_valid(new_email) {
            return Err(Error::Invalid);
        }
        let current = self.profile(sub, now).await?;
        if normalize_email(new_email) == normalize_email(&current.email) {
            return Err(Error::Invalid);
        }
        let otp = zeroize::Zeroizing::new(code());
        let row = PendingEmailChange::start(
            sub,
            &uuid::Uuid::new_v4().to_string(),
            &current.email,
            new_email,
            &otp,
            now,
        );
        let cutoff =
            chrono::DateTime::from_timestamp(now.epoch_seconds.saturating_sub(60) as i64, 0)
                .ok_or(Error::Invalid)?
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        self.repository
            .start_email(&row, now, &cutoff)
            .await
            .map_err(|e| {
                if e == StoreError::Conflict {
                    Error::RateLimited
                } else {
                    e.into()
                }
            })?;
        self.providers
            .send_code(app, &current.email, &otp, "current-email", 900)
            .await?;
        Ok(json!({"success":true}))
    }
    pub async fn verify_email(
        &self,
        app: &Application,
        sub: &str,
        step: &str,
        submitted: Option<&str>,
        now: &Instant,
    ) -> Result<Value, Error> {
        let pending: PendingEmailChange = self
            .repository
            .get(Key::user(sub, "PENDING_EMAIL_CHANGE"), true)
            .await?
            .ok_or(Error::Reply(404, "No pending email change"))?;
        let current = matches!(step, "verify-current" | "resend-current");
        if pending.step
            != if current {
                EmailStep::VerifyCurrent
            } else {
                EmailStep::VerifyNew
            }
        {
            return Err(Error::Reply(400, "Invalid step"));
        }
        let hash = if current {
            &pending.current_otp
        } else {
            pending
                .new_otp
                .as_ref()
                .ok_or(Error::Reply(409, "Please start a new email change"))?
        };
        if pending.change_id.is_empty()
            || hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Error::Reply(409, "Please start a new email change"));
        }
        if pending.ttl <= now.epoch_seconds {
            return Err(Error::Reply(
                400,
                "Code expired. Please start a new email change.",
            ));
        }
        if pending.attempts.unwrap_or(0) >= 5 {
            return Err(Error::Reply(
                429,
                "Too many attempts. Please start a new email change.",
            ));
        }
        if matches!(step, "resend-current" | "resend-new") {
            let count = if current {
                pending.current_resend_count
            } else {
                pending.resend_count
            }
            .unwrap_or(0);
            if count >= 3 {
                return Err(Error::Reply(
                    429,
                    "Too many new codes. Please start a new email change.",
                ));
            }
            if count > 0 && pending.ttl > now.epoch_seconds + 870 {
                return Err(Error::Reply(429, "Please wait 30 seconds between resends."));
            }
            let otp = zeroize::Zeroizing::new(code());
            self.repository
                .resend_email(&pending, &otp, now.epoch_seconds)
                .await?;
            self.providers
                .send_code(
                    app,
                    if current {
                        &pending.current_email
                    } else {
                        &pending.new_email
                    },
                    &otp,
                    if current {
                        "current-email"
                    } else {
                        "new-email"
                    },
                    900,
                )
                .await?;
            return Ok(json!({"success":true}));
        }
        if !matches!(step, "verify-current" | "verify-new") {
            return Err(Error::Reply(400, "Invalid step"));
        }
        let submitted = submitted.ok_or(Error::Invalid)?;
        if !bool::from(hash_otp(submitted).as_bytes().ct_eq(hash.as_bytes())) {
            self.repository
                .wrong_email_code(&pending, now.epoch_seconds)
                .await?;
            return Err(Error::Reply(400, "Invalid code"));
        }
        if current {
            let otp = zeroize::Zeroizing::new(code());
            self.repository
                .verified_current_email(&pending, &otp, now.epoch_seconds)
                .await?;
            self.providers
                .send_code(app, &pending.new_email, &otp, "new-email", 900)
                .await?;
            Ok(json!({"success":true}))
        } else {
            let username = self.providers.username_for_sub(sub).await?;
            self.repository
                .claim_new_email(&pending, now.epoch_seconds)
                .await?;
            // Native AdminUpdateUserAttributes can transfer a verified alias. The
            // explicit owner checks are required before sending that operation.
            // The accepted simultaneous-change race is detected by login lookup.
            let update = async {
                let native = self.providers.email_owner(&pending.new_email).await?;
                let profile = self.repository.profile_by_email(&pending.new_email).await?;
                if native.is_some_and(|owner| owner.subject != sub)
                    || profile.is_some_and(|profile| profile.key != Key::user(sub, "PROFILE"))
                {
                    return Err(Error::Conflict);
                }
                self.providers
                    .update_email(&username, &pending.new_email)
                    .await
            }
            .await;
            if let Err(error) = update {
                self.repository.revert_email_claim(&pending).await?;
                return Err(error);
            }
            self.repository
                .email_recovery_marker(&pending, now.epoch_seconds)
                .await?;
            let mut recovery = pending;
            recovery.cognito_updated = Some(true);
            let email = self.repository.finalize_email(sub, &recovery, now).await?;
            Ok(json!({"success":true,"newEmail":email}))
        }
    }
    async fn audit_login(
        &self,
        app: &Application,
        event: &Value,
        method: crate::audit::LoginMethod,
        now: &Instant,
    ) -> Result<(), Error> {
        let sub = event["request"]["userAttributes"]["sub"]
            .as_str()
            .unwrap_or("unknown");
        let email = self
            .repository
            .get::<Profile>(Key::user(sub, "PROFILE"), true)
            .await
            .ok()
            .flatten()
            .map(|p| p.email);
        let reason = match self
            .repository
            .user_rows::<ClientMembership>(sub, "CLIENT#", false)
            .await
        {
            Ok(rows) => {
                if rows.is_empty() {
                    "admin-only"
                } else if rows.iter().any(|r| r.vendor == app.vendor) {
                    "selection-pending"
                } else {
                    "no-vendor-match"
                }
            }
            Err(_) => "lookup-failed",
        };
        let row = crate::audit::identity(
            "LOGIN",
            sub,
            email.as_deref(),
            if reason == "admin-only" {
                "ADMIN"
            } else {
                "UNRESOLVED"
            },
            json!({"authMethod":method,"appClientId":app.client_id,"clientResolution":reason,"triggerSource":event["triggerSource"],"userPoolId":event["userPoolId"]}),
            &uuid::Uuid::new_v4().to_string(),
            now,
        );
        self.providers.audit(row).await
    }
    async fn audit_failed(
        &self,
        app: &Application,
        event: &Value,
        reason: &str,
        now: &Instant,
    ) -> Result<(), Error> {
        let sub = event["request"]["userAttributes"]["sub"]
            .as_str()
            .unwrap_or("unknown");
        let email = self
            .repository
            .get::<Profile>(Key::user(sub, "PROFILE"), true)
            .await
            .ok()
            .flatten()
            .map(|p| p.email);
        let (memberships, lookup) = match self
            .repository
            .user_rows::<ClientMembership>(sub, "CLIENT#", false)
            .await
        {
            Ok(rows) => {
                let mut ids = rows.into_iter().map(|r| r.client_id).collect::<Vec<_>>();
                ids.sort();
                (json!(ids), "ok")
            }
            Err(_) => (Value::Null, "failed"),
        };
        self.providers.audit(crate::audit::identity("LOGIN_FAILED",sub,email.as_deref(),"ADMIN",
            json!({"reason":reason,"answerType":event["request"]["privateChallengeParameters"]["answerType"],"appClientId":app.client_id,
                "triggerSource":event["triggerSource"],"userNotFound":event["request"]["userNotFound"]==true,"memberships":memberships,"membershipLookup":lookup}),&uuid::Uuid::new_v4().to_string(),now)).await
    }
    pub async fn trigger(
        &self,
        app: &Application,
        mut event: Value,
        now: &Instant,
    ) -> Result<Value, Error> {
        let source = value_str(&event, "triggerSource")?.to_owned();
        let request = event["request"].clone();
        let sub = request["userAttributes"]["sub"].as_str();
        let response = match source.as_str() {
            "DefineAuthChallenge_Authentication" => {
                let sessions = request["session"].as_array().cloned().unwrap_or_default();
                let last = sessions.last();
                // ClientMetadata is browser-supplied. Only Cognito's successful
                // server-created CUSTOM_CHALLENGE session determines the method.
                let reported_success = last.is_some_and(|v| v["challengeResult"] == true);
                let method = last
                    .filter(|v| {
                        v["challengeResult"] == true && v["challengeName"] == "CUSTOM_CHALLENGE"
                    })
                    .and_then(|v| match v["challengeMetadata"].as_str() {
                        Some("PASSKEY") => Some(crate::audit::LoginMethod::PasskeyDiy),
                        // Ours (crate::signup): the ticket follows a right e-mailed code.
                        Some(crate::signup::TICKET_METADATA) => {
                            Some(crate::audit::LoginMethod::EmailOtp)
                        }
                        // Ours: a code challenge may carry its code for a retry (crate::code_challenge).
                        Some(m) if crate::code_challenge::is_otp(m) => {
                            Some(crate::audit::LoginMethod::EmailOtp)
                        }
                        _ => None,
                    });
                let success = method.is_some();
                // Ours: the tries come from the settings (the source fixed 3, and 4 after a passkey).
                let fail = if reported_success && !success {
                    true
                } else if success {
                    false
                } else if last
                    .is_some_and(|v| v["challengeMetadata"] == crate::signup::TICKET_METADATA)
                {
                    // Ours: a wrong ticket ends the sign-in; it never falls back to a code e-mail.
                    true
                } else if last.is_some_and(|v| v["challengeMetadata"] == "PASSKEY") {
                    request["clientMetadata"]["forceOtp"] != "true"
                        || self.settings.tries_used(sessions.len().saturating_sub(1))
                } else {
                    self.settings.tries_used(sessions.len())
                };
                if let Some(method) = method {
                    if self.audit_login(app, &event, method, now).await.is_err() {
                        eprintln!("Authentication success audit write failed");
                    }
                }
                let mut r = json!({"issueTokens":success,"failAuthentication":fail});
                if !success && !fail {
                    r["challengeName"] = "CUSTOM_CHALLENGE".into();
                }
                r
            }
            // Success is already recorded at the verified challenge boundary.
            // PostAuthentication has no trusted challenge-method context.
            "PostAuthentication_Authentication" => return Ok(event),
            "CreateAuthChallenge_Authentication" => {
                let unknown = request["userNotFound"] == true;
                let first = request["session"].as_array().is_none_or(Vec::is_empty);
                // Ours (crate::signup): right after a sign-up code, the one-time ticket signs the person in.
                let ticket = match sub {
                    Some(sub) if first && !unknown => {
                        self.ticket_waiting(sub, now.epoch_seconds).await?
                    }
                    _ => false,
                };
                if ticket {
                    event["response"] = crate::signup::ticket_challenge();
                    return Ok(event);
                }
                if first && !unknown && request["clientMetadata"]["forceOtp"] != "true" {
                    if let Some(sub) = sub {
                        let credentials = self
                            .repository
                            .user_rows::<Credential>(sub, "PASSKEY#", false)
                            .await?
                            .into_iter()
                            .filter(|c| c.material.rp_id == app.rp_id)
                            .collect::<Vec<_>>();
                        if !credentials.is_empty() {
                            let (row, options) = passkeys::authentication_begin(
                                &app.binding(),
                                Some(sub),
                                &credentials,
                                now,
                            )?;
                            self.repository.put_challenge(&row).await?;
                            event["response"] = json!({"privateChallengeParameters":{"answerType":"PASSKEY","challengeId":row.challenge_id,"rpId":row.rp_id,"userId":sub},
                                "publicChallengeParameters":{"challengeType":"PASSKEY","challengeId":row.challenge_id,"passkeyOptions":serde_json::to_string(&options).map_err(|_|Error::Unavailable)?},"challengeMetadata":"PASSKEY"});
                            return Ok(event);
                        }
                    }
                }
                // Ours (crate::code_challenge): the code lasts the settings' codeMinutes, a retry after a wrong
                // code keeps the code already e-mailed and waits wrongCodeWaitSeconds, and a new e-mail goes only
                // if the per-person cap allows it. With nothing to check, the challenge looks the same from outside.
                let t = now.epoch_seconds;
                let settings = self.settings;
                let email: String = if unknown {
                    "***@***".into()
                } else {
                    self.profile(sub.ok_or(Error::Invalid)?, now).await?.email
                };
                let previous = request["session"]
                    .as_array()
                    .and_then(|s| s.last())
                    .and_then(|v| v["challengeMetadata"].as_str())
                    .filter(|m| crate::code_challenge::is_otp(m));
                let window = if let Some(previous) = previous {
                    let not_before = Some(t + u64::from(settings.wrong_code_wait_seconds));
                    match crate::code_challenge::carried(previous) {
                        Some((expires_at, code)) if !unknown => crate::code_challenge::CodeWindow {
                            code: Some(code),
                            expires_at,
                            not_before,
                        },
                        _ => crate::code_challenge::CodeWindow {
                            code: None,
                            expires_at: t + settings.code_seconds(),
                            not_before,
                        },
                    }
                } else if unknown {
                    crate::code_challenge::CodeWindow {
                        code: None,
                        expires_at: t + settings.code_seconds(),
                        not_before: None,
                    }
                } else if self
                    .repository
                    .reserve_code_send(sub.ok_or(Error::Invalid)?, &settings, t)
                    .await?
                {
                    let otp = zeroize::Zeroizing::new(code());
                    self.providers
                        .send_code(app, &email, &otp, "login", settings.code_seconds())
                        .await?;
                    crate::code_challenge::CodeWindow {
                        code: Some(otp.as_str().to_owned()),
                        expires_at: t + settings.code_seconds(),
                        not_before: None,
                    }
                } else {
                    eprintln!("Code not sent: per-person cap");
                    crate::code_challenge::CodeWindow {
                        code: None,
                        expires_at: t + settings.code_seconds(),
                        not_before: None,
                    }
                };
                window.response(&mask_email(&email), t)
            }
            "VerifyAuthChallengeResponse_Authentication" => {
                let private = &request["privateChallengeParameters"];
                let answer = request["challengeAnswer"].as_str().unwrap_or("");
                let mut verify_error = false;
                let result = if private["answerType"] == "OTP" {
                    otp_equal(answer, private["answer"].as_str().unwrap_or(""))
                        && request["userNotFound"] != true
                        // Ours: before expiresAt and not during the wait after a wrong code.
                        && crate::code_challenge::in_window(private, now.epoch_seconds)
                } else if private["answerType"] == "TICKET" {
                    // Ours (crate::signup): the ticket, taken off once.
                    match sub.filter(|_| request["userNotFound"] != true) {
                        Some(sub) => self
                            .repository
                            .consume_signup_ticket(
                                sub,
                                &crate::signup::ticket_hash(answer),
                                now.epoch_seconds,
                            )
                            .await
                            .unwrap_or_else(|_| {
                                verify_error = true;
                                false
                            }),
                        None => false,
                    }
                } else if private["answerType"] == "PASSKEY" {
                    match self.verify_passkey_answer(app, &request, now).await {
                        Ok(v) => v,
                        Err(Error::Unavailable) => {
                            verify_error = true;
                            false
                        }
                        Err(_) => false,
                    }
                } else {
                    false
                };
                if !result {
                    let reason = if verify_error {
                        "VERIFY_ERROR"
                    } else if private["answerType"] == "OTP" {
                        "OTP_INCORRECT"
                    } else if private["answerType"] == "PASSKEY" {
                        "PASSKEY_REJECTED"
                    } else if private["answerType"] == "TICKET" {
                        "TICKET_REJECTED"
                    } else {
                        "UNSUPPORTED_ANSWER_TYPE"
                    };
                    if self.audit_failed(app, &event, reason, now).await.is_err() {
                        eprintln!("Authentication failure audit write failed");
                    }
                }
                json!({"answerCorrect":result})
            }
            _ => return Err(Error::Invalid),
        };
        // Accounting's verified transport preserves the original request verbatim.
        event["response"] = response;
        Ok(event)
    }
    async fn verify_passkey_answer(
        &self,
        app: &Application,
        request: &Value,
        now: &Instant,
    ) -> Result<bool, Error> {
        let private = &request["privateChallengeParameters"];
        let raw = value_str(request, "challengeAnswer")?;
        let assertion: crate::contracts::WebAuthnAssertion =
            serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
        let bridge = if let Some(raw) = request.get("clientMetadata").filter(|v| !v.is_null()) {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Metadata {
                discoverable_challenge_id: String,
            }
            let parsed: Metadata =
                serde_json::from_value(raw.clone()).map_err(|_| Error::Invalid)?;
            if parsed.discoverable_challenge_id.is_empty() {
                return Err(Error::Invalid);
            }
            Some(parsed.discoverable_challenge_id)
        } else {
            None
        };
        let id = bridge
            .as_deref()
            .unwrap_or(value_str(private, "challengeId")?);
        let challenge = self
            .repository
            .challenge(id, now.epoch_seconds)
            .await?
            .ok_or(Error::Invalid)?;
        let credential = self
            .repository
            .credential(&assertion.id)
            .await?
            .ok_or(Error::Invalid)?;
        if credential.material.user_id != value_str(private, "userId")?
            || challenge.rp_id != value_str(private, "rpId")?
        {
            return Ok(false);
        }
        let counter = passkeys::authentication_complete(
            &app.binding(),
            &challenge,
            &credential,
            &assertion,
            now,
        )?;
        // Workspace deliberately treats these post-verification writes as best effort.
        // Keep the same behavior; emitting only static error categories avoids secrets.
        if self
            .repository
            .record_use(&credential.material.user_id, &assertion.id, counter, now)
            .await
            .is_err()
        {
            eprintln!("Passkey counter update failed");
        }
        if self.repository.delete_challenge(id).await.is_err() {
            eprintln!("Passkey challenge deletion failed");
        }
        Ok(true)
    }
}
