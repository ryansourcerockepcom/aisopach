use crate::passkey_store::PasskeyError;
use std::collections::HashSet;
use url::{Host, Url};

/// Server configuration. None of these values are selected by a browser request.
#[derive(Clone, Debug)]
pub struct Binding {
    pub client_id: String,
    pub rp_name: String,
    pub rp_id: String,
    pub origins: Vec<String>,
}

impl Binding {
    /// The API and every WebAuthn ceremony use this same brand-apex rule.
    pub fn allows_origin(&self, origin: &str) -> bool {
        let Ok(url) = Url::parse(origin) else {
            return false;
        };
        let Some(host) = url.host_str() else {
            return false;
        };
        url.scheme() == "https"
            && url.origin().ascii_serialization() == origin
            && url.username().is_empty()
            && url.password().is_none()
            && (self.origins.iter().any(|configured| configured == origin)
                || host == self.rp_id
                || host.ends_with(&format!(".{}", self.rp_id)))
    }

    pub fn validate(&self) -> Result<(), PasskeyError> {
        if self.client_id.is_empty()
            || self.client_id.len() > 128
            || !self.client_id.bytes().all(|b| b.is_ascii_alphanumeric())
            || self.rp_name.trim().is_empty()
            || self.rp_name.len() > 100
            || self.rp_name.chars().any(char::is_control)
            || self.rp_id != self.rp_id.to_ascii_lowercase()
            || !self.rp_id.contains('.')
            || !matches!(Host::parse(&self.rp_id), Ok(Host::Domain(ref domain)) if domain == &self.rp_id)
            || self.origins.is_empty()
            || self.origins.len() > 20
        {
            return Err(PasskeyError::Invalid);
        }
        let mut unique = HashSet::new();
        for origin in &self.origins {
            let url = Url::parse(origin).map_err(|_| PasskeyError::Invalid)?;
            let host = url.host_str().ok_or(PasskeyError::Invalid)?;
            if url.scheme() != "https"
                || url.origin().ascii_serialization() != *origin
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || (host != self.rp_id && !host.ends_with(&format!(".{}", self.rp_id)))
                || !unique.insert(origin)
            {
                return Err(PasskeyError::Invalid);
            }
        }
        Ok(())
    }
}
