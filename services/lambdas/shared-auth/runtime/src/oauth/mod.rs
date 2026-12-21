//! Optional module-owned OAuth for MCP. Native Cognito authentication is separate.
#[cfg(feature = "aws")]
pub mod aws;
#[cfg(feature = "aws")]
pub mod consumer;
mod contracts;
mod guard;
#[cfg(feature = "aws")]
pub(crate) mod http;
mod jwt;
mod metadata;
mod protocol;
mod service;
mod storage;
pub use contracts::*;
pub use jwt::TokenVerifier;
pub use metadata::{metadata, metadata_path};
pub use protocol::{pkce_matches, validate_authorization, validate_config};
pub use service::{OAuthService, TokenSigner};
