//! Cognito's internal create/confirm sequence for passwordless users.
//! The caller controls the exact UUID username. Existing users take a separate
//! canonical PROFILE lookup path; this service never resets them.
use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{TryRngCore, rngs::OsRng};
use std::collections::BTreeMap;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProvisioningError {
    Invalid,
    EntropyUnavailable,
    AlreadyExists,
    Rejected,
    /// A write may have succeeded. Inspect the exact requested username
    /// instead of retrying or deleting the user.
    Uncertain,
    /// Creation may already have succeeded. Retain the requested username for
    /// inspection; do not treat model drift as permission to reset or delete it.
    IdentityModelDrift,
}

struct InternalPassword(Zeroizing<String>);

fn password() -> Result<InternalPassword, ProvisioningError> {
    let mut entropy = Zeroizing::new([0u8; 32]);
    OsRng
        .try_fill_bytes(&mut *entropy)
        .map_err(|_| ProvisioningError::EntropyUnavailable)?;
    let encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(&*entropy));
    Ok(InternalPassword(Zeroizing::new(format!(
        "Aa1!{}",
        encoded.as_str()
    ))))
}

/// Deliberately has no Debug/Serialize; contact attributes match Workspace.
pub struct CreateOpaqueUser {
    pub user_pool_id: String,
    pub username: String,
    pub email: String,
    temporary_password: InternalPassword,
}
impl CreateOpaqueUser {
    pub fn temporary_password(&self) -> &str {
        self.temporary_password.0.as_str()
    }
    pub fn message_action(&self) -> &'static str {
        "SUPPRESS"
    }
}

/// Deliberately has no Debug/Serialize. The value is never returned to the caller.
pub struct ConfirmOpaqueUser {
    pub user_pool_id: String,
    pub username: String,
    password: InternalPassword,
}
impl ConfirmOpaqueUser {
    pub fn password(&self) -> &str {
        self.password.0.as_str()
    }
    pub fn permanent(&self) -> bool {
        true
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum UserStatus {
    ForceChangePassword,
    Confirmed,
    Other,
}

pub struct DirectoryUser {
    pub username: String,
    pub attributes: BTreeMap<String, String>,
    pub enabled: bool,
    pub status: UserStatus,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CreatedIdentity {
    pub user_pool_id: String,
    pub username: String,
    pub subject: String,
}

#[async_trait]
pub trait CognitoProvisioning: Send + Sync {
    /// Map to AdminCreateUser with MessageAction=SUPPRESS and verified email attributes.
    async fn create(&self, input: &CreateOpaqueUser) -> Result<DirectoryUser, ProvisioningError>;
    /// Map to AdminSetUserPassword with Permanent=true, using the exact created username.
    async fn confirm(&self, input: &ConfirmOpaqueUser) -> Result<(), ProvisioningError>;
    async fn read(
        &self,
        user_pool_id: &str,
        username: &str,
    ) -> Result<DirectoryUser, ProvisioningError>;
}

fn opaque(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && id.to_string() == value)
}

fn evidence(
    pool: &str,
    username: &str,
    user: &DirectoryUser,
    status: UserStatus,
    email: &str,
) -> Result<CreatedIdentity, ProvisioningError> {
    let sub = user
        .attributes
        .get("sub")
        .ok_or(ProvisioningError::IdentityModelDrift)?;
    if user.username != username
        || !opaque(sub)
        || !user.enabled
        || user.status != status
        || user
            .attributes
            .keys()
            .any(|key| !["sub", "email", "email_verified"].contains(&key.as_str()))
        || user.attributes.get("email").map(String::as_str) != Some(email)
        || user.attributes.get("email_verified").map(String::as_str) != Some("true")
    {
        return Err(ProvisioningError::IdentityModelDrift);
    }
    Ok(CreatedIdentity {
        user_pool_id: pool.into(),
        username: username.into(),
        subject: sub.clone(),
    })
}

pub async fn create_owned_user(
    port: &dyn CognitoProvisioning,
    pool: &str,
    username: &str,
    email: &str,
) -> Result<CreatedIdentity, ProvisioningError> {
    let email = crate::workspace_records::normalize_email(email);
    if !crate::flows::email_valid(&email)
        || !opaque(username)
        || pool.len() > 55
        || !pool.split_once('_').is_some_and(|(region, id)| {
            !region.is_empty()
                && region
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && !id.is_empty()
                && id.bytes().all(|b| b.is_ascii_alphanumeric())
        })
    {
        return Err(ProvisioningError::Invalid);
    }
    // Generate both independent values before the first side effect so an entropy
    // failure cannot strand a newly created user at the password-change challenge.
    let temporary = password()?;
    let permanent = password()?;
    if temporary.0.as_str() == permanent.0.as_str() {
        return Err(ProvisioningError::EntropyUnavailable);
    }
    let create = CreateOpaqueUser {
        user_pool_id: pool.into(),
        username: username.into(),
        email: email.clone(),
        temporary_password: temporary,
    };
    let user = port.create(&create).await?;
    let created = evidence(
        pool,
        username,
        &user,
        UserStatus::ForceChangePassword,
        &email,
    )?;
    let confirm = ConfirmOpaqueUser {
        user_pool_id: pool.into(),
        username: created.username.clone(),
        password: permanent,
    };
    port.confirm(&confirm).await?;
    let current = port.read(pool, &created.username).await?;
    let confirmed = evidence(
        pool,
        &created.username,
        &current,
        UserStatus::Confirmed,
        &email,
    )?;
    if confirmed.subject != created.subject {
        return Err(ProvisioningError::IdentityModelDrift);
    }
    Ok(confirmed)
}
