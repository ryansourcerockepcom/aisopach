#![forbid(unsafe_code)]
//! Reusable Authentication domain core. AWS/HTTP handlers remain separate.
#[cfg(feature = "aws")]
pub mod accounting_mailgun;
pub mod audit;
pub mod binding;
pub mod client_directory;
pub mod cognito_tokens;
pub mod contracts;
#[cfg(feature = "aws")]
pub mod dynamodb;
pub mod email;
pub mod flows;
#[cfg(feature = "aws")]
pub mod http;
pub mod identity;
pub mod members;
pub mod origin;
pub mod passkey_crypto;
pub mod passkey_registration;
pub mod passkey_store;
#[cfg(feature = "aws")]
pub mod providers;
pub mod provisioning;
#[cfg(feature = "aws")]
pub mod runtime;
#[cfg(feature = "aws")]
pub mod ses;
pub mod workspace_passkeys;
pub mod workspace_records;
pub mod workspace_store;

pub mod delegated_members;

/// Bot sign-in for MCP, from his authentication-v0.1.14 (NOTICE.md, In AIsopach Forecast item 1).
pub mod oauth;

// Fifth Meridian's additions (NOTICE.md).
pub mod code_challenge;
pub mod recovery;
pub mod settings;
pub mod signup;
pub mod step_up;
