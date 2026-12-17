//! Persistence seam for one-use ceremonies and optimistic credential updates.
use crate::contracts::{PasskeyChallenge, PasskeyCredential};
use async_trait::async_trait;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PasskeyError {
    Invalid,
    Rejected,
    Conflict,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DiscoveryError {
    Invalid,
    RateLimited,
    Unavailable,
}

#[async_trait]
pub trait PasskeyStore: Send + Sync {
    async fn list_credentials(&self, user_id: &str)
    -> Result<Vec<PasskeyCredential>, PasskeyError>;
    async fn credential(
        &self,
        credential_id: &str,
    ) -> Result<Option<PasskeyCredential>, PasskeyError>;
    async fn put_challenge(&self, challenge: &PasskeyChallenge) -> Result<(), PasskeyError>;
    async fn challenge(&self, challenge_id: &str)
    -> Result<Option<PasskeyChallenge>, PasskeyError>;
    /// Delete exactly this ceremony and CAS the exact credential version in ONE transaction.
    /// Expiry is checked in the transaction, including zero-counter authenticators.
    async fn consume_authentication(
        &self,
        challenge: &PasskeyChallenge,
        previous: &PasskeyCredential,
        updated: &PasskeyCredential,
        now: u64,
    ) -> Result<(), PasskeyError>;
    /// Conditionally discard exactly this failed ceremony, without accepting expired state.
    async fn discard_registration(
        &self,
        challenge: &PasskeyChallenge,
        now: u64,
    ) -> Result<(), PasskeyError>;
    /// Atomically delete both copies of this exact owned credential version.
    async fn delete_credential(&self, credential: &PasskeyCredential) -> Result<(), PasskeyError>;
    /// Atomically consume registration state and create a globally unique credential.
    async fn consume_registration(
        &self,
        challenge: &PasskeyChallenge,
        credential: &PasskeyCredential,
        now: u64,
    ) -> Result<(), PasskeyError>;
}

/// Discovery has no authenticated user yet. Rate limiting precedes all credential lookup.
#[async_trait]
pub trait DiscoveryStore: Send + Sync {
    async fn claim_resolution(&self, credential_id: &str, now: u64) -> Result<(), DiscoveryError>;
    async fn audit_resolution(
        &self,
        audit: &crate::contracts::PasskeyDiscoveryAudit,
    ) -> Result<(), DiscoveryError>;
}
