use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use subtle::ConstantTimeEq;
use url::Url;

pub(super) fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
pub(super) fn uuid(s: &str) -> bool {
    uuid::Uuid::parse_str(s).is_ok_and(|v| !v.is_nil() && v.to_string() == s)
}
fn https(s: &str) -> bool {
    Url::parse(s).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host_str().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.to_string() == s
    })
}
fn redirect(s: &str) -> bool {
    Url::parse(s).is_ok_and(|u| {
        u.username().is_empty()
            && u.password().is_none()
            && u.fragment().is_none()
            && u.to_string() == s
            && !u.query_pairs().any(|(k, _)| {
                matches!(
                    k.as_ref(),
                    "code" | "state" | "iss" | "error" | "error_description"
                )
            })
            && (u.scheme() == "https" || loopback(&u))
    })
}
fn loopback(u: &Url) -> bool {
    u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "[::1]"))
}
fn unique<'a>(v: impl IntoIterator<Item = &'a str>) -> bool {
    let mut seen = BTreeSet::new();
    v.into_iter().all(|s| seen.insert(s))
}
pub(super) fn scope_words(s: &str) -> Result<Vec<String>, OAuthError> {
    if s.is_empty() || s.len() > 2000 || s.trim() != s {
        return Err(OAuthError::InvalidScope);
    }
    let parts: Vec<_> = s.split(' ').collect();
    if !unique(parts.iter().copied())
        || parts
            .iter()
            .any(|s| s.is_empty() || !s.bytes().all(|b| matches!(b,0x21|0x23..=0x5b|0x5d..=0x7e)))
    {
        return Err(OAuthError::InvalidScope);
    }
    let mut parts: Vec<String> = parts.into_iter().map(str::to_owned).collect();
    parts.sort();
    Ok(parts)
}
/// Interpret the advertised refresh marker separately from business permissions.
pub(super) fn refresh_scopes(
    requested: Option<&str>,
    granted: &[String],
) -> Result<Vec<String>, OAuthError> {
    let Some(requested) = requested else {
        return Ok(granted.to_vec());
    };
    let mut scopes = scope_words(requested)?;
    scopes.retain(|scope| scope != "offline_access");
    if scopes.is_empty() || scopes.iter().any(|scope| !granted.contains(scope)) {
        return Err(OAuthError::InvalidScope);
    }
    Ok(scopes)
}

#[cfg(test)]
mod refresh_scope_tests {
    use super::*;

    #[test]
    fn advertised_marker_never_becomes_a_business_scope() {
        let granted = vec!["auxilar.prepare-review".into(), "auxilar.read".into()];
        assert_eq!(refresh_scopes(None, &granted).unwrap(), granted);
        assert_eq!(
            refresh_scopes(Some("auxilar.read offline_access"), &granted).unwrap(),
            ["auxilar.read"]
        );
        assert_eq!(
            refresh_scopes(
                Some("offline_access auxilar.read auxilar.prepare-review"),
                &granted,
            )
            .unwrap(),
            granted
        );
    }

    #[test]
    fn refresh_marker_cannot_widen_or_replace_requested_business_scopes() {
        let granted = vec!["auxilar.read".into()];
        for requested in [
            "offline_access",
            "auxilar.read auxilar.prepare-review offline_access",
            "auxilar.read offline_access offline_access",
            " auxilar.read offline_access",
        ] {
            assert!(matches!(
                refresh_scopes(Some(requested), &granted),
                Err(OAuthError::InvalidScope)
            ));
        }
    }
}

pub fn validate_config(c: &OAuthConfig) -> Result<(), OAuthError> {
    if c.format_version != 1
        || !https(&c.issuer)
        || c.issuer.ends_with('/')
        || !https(&c.consent_uri)
        || Url::parse(&c.issuer).unwrap().origin() != Url::parse(&c.consent_uri).unwrap().origin()
        || !(60..=300).contains(&c.access_token_lifetime_seconds)
        || !(300..=432000).contains(&c.refresh_token_lifetime_seconds)
        || c.clients.is_empty()
        || c.clients.len() > 20
        || c.resources.is_empty()
        || c.resources.len() > 20
        || !unique(c.clients.iter().map(|x| x.id.as_str()))
        || !unique(c.resources.iter().map(|x| x.id.as_str()))
    {
        return Err(OAuthError::InvalidRequest);
    }
    for r in &c.resources {
        if !https(&r.id)
            || r.id.ends_with('/')
            || !identifier(&r.application_id)
            || r.scopes.is_empty()
            || r.scopes.len() > 20
            || !unique(r.scopes.iter().map(|s| s.value.as_str()))
            || r.scopes.iter().any(|s| {
                s.value == "offline_access"
                    || scope_words(&s.value).is_err()
                    || s.value.contains(' ')
                    || s.description.trim().is_empty()
                    || s.description.len() > 500
                    || s.description.chars().any(char::is_control)
            })
        {
            return Err(OAuthError::InvalidRequest);
        }
    }
    for cl in &c.clients {
        if cl.allowed_business_ids.as_ref().is_some_and(|ids| {
            ids.is_empty()
                || ids.len() > 20
                || !unique(ids.iter().map(String::as_str))
                || ids.iter().any(|id| !identifier(id))
        }) || !identifier(&cl.id)
            || cl.display_name.trim().is_empty()
            || cl.display_name.len() > 100
            || cl.display_name.chars().any(char::is_control)
            || cl.redirect_uris.is_empty()
            || cl.redirect_uris.len() > 10
            || !unique(cl.redirect_uris.iter().map(String::as_str))
            || cl.redirect_uris.iter().any(|s| !redirect(s))
            || cl.resource_ids.is_empty()
            || !unique(cl.resource_ids.iter().map(String::as_str))
            || cl.scopes.is_empty()
            || !unique(cl.scopes.iter().map(String::as_str))
            || cl
                .resource_ids
                .iter()
                .any(|id| !c.resources.iter().any(|r| &r.id == id))
            || cl.scopes.iter().any(|s| {
                !cl.resource_ids.iter().any(|id| {
                    c.resources
                        .iter()
                        .any(|r| &r.id == id && r.scopes.iter().any(|x| &x.value == s))
                })
            })
        {
            return Err(OAuthError::InvalidRequest);
        }
    }
    Ok(())
}
fn redirect_matches(cl: &OAuthClient, requested: &str) -> bool {
    if !redirect(requested) {
        return false;
    }
    cl.redirect_uris.iter().any(|registered| {
        if registered == requested {
            return true;
        }
        let (Ok(mut a), Ok(mut b)) = (Url::parse(registered), Url::parse(requested)) else {
            return false;
        };
        if !cl.allow_loopback_ports || !loopback(&a) || !loopback(&b) {
            return false;
        }
        if a.set_port(None).is_err() || b.set_port(None).is_err() {
            return false;
        }
        a == b
    })
}
pub fn validate_authorization<'a>(
    c: &'a OAuthConfig,
    r: &AuthorizationRequest,
) -> Result<(&'a OAuthClient, &'a OAuthResource, Vec<String>), OAuthError> {
    let cl = c
        .clients
        .iter()
        .find(|cl| cl.id == r.client_id)
        .ok_or(OAuthError::InvalidClient)?;
    let resource = c
        .resources
        .iter()
        .find(|v| v.id == r.resource && cl.resource_ids.contains(&v.id))
        .ok_or(OAuthError::InvalidRequest)?;
    if r.response_type != "code"
        || r.code_challenge_method != "S256"
        || !challenge(&r.code_challenge)
        || !redirect_matches(cl, &r.redirect_uri)
        || r.state.is_empty()
        || r.state.len() > 512
        || r.state.chars().any(char::is_control)
    {
        return Err(OAuthError::InvalidRequest);
    }
    let requested = scope_words(&r.scope)?;
    let mut scopes = Vec::new();
    for scope in requested {
        if scope == "offline_access" {
            if !cl.refresh_tokens && !cl.narrow_requested_scopes {
                return Err(OAuthError::InvalidScope);
            }
        } else if cl.scopes.contains(&scope) && resource.scopes.iter().any(|s| s.value == scope) {
            scopes.push(scope);
        } else if !cl.narrow_requested_scopes {
            return Err(OAuthError::InvalidScope);
        }
    }
    if scopes.is_empty() {
        return Err(OAuthError::InvalidScope);
    }
    Ok((cl, resource, scopes))
}
fn challenge(s: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(s)
        .is_ok_and(|v| v.len() == 32 && URL_SAFE_NO_PAD.encode(v) == s)
}
pub fn pkce_matches(verifier: &str, expected: &str) -> bool {
    if !(43..=128).contains(&verifier.len())
        || !verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        || !challenge(expected)
    {
        return false;
    }
    let actual = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    bool::from(actual.as_bytes().ct_eq(expected.as_bytes()))
}
pub(super) fn secret() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
pub(super) fn secret_key(kind: &str, secret: &str) -> Result<String, OAuthError> {
    if !challenge(secret) {
        return Err(OAuthError::InvalidGrant);
    }
    Ok(format!(
        "OAUTH_{kind}#{:x}",
        Sha256::digest(secret.as_bytes())
    ))
}
pub(super) fn digest(v: &impl serde::Serialize) -> Result<String, OAuthError> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_jcs::to_vec(v).map_err(|_| OAuthError::Unavailable)?)
    ))
}
