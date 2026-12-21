//! deploy/shared-auth/oauth.json, the bots the sign-in knows, is one Christian's module accepts and this server serves.

use authentication_core::oauth::{
    AuthorizationRequest, OAuthConfig, validate_authorization, validate_config,
};
use mcp::{SCOPE_READ, SCOPE_RUN};

fn registered() -> OAuthConfig {
    serde_json::from_str(include_str!("../../../../deploy/shared-auth/oauth.json")).unwrap()
}

#[test]
fn every_bot_can_ask_and_none_gets_more_than_it_may() {
    let c = registered();
    assert_eq!(validate_config(&c), Ok(()));
    let values: Vec<_> = c.resources[0]
        .scopes
        .iter()
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(values, [SCOPE_READ, SCOPE_RUN]);
    for client in &c.clients {
        let mut ask = AuthorizationRequest {
            response_type: "code".into(),
            client_id: client.id.clone(),
            redirect_uri: client.redirect_uris[0].clone(),
            resource: c.resources[0].id.clone(),
            // As a bot asks: with the refresh marker, and once in a while with something we never offered.
            scope: "aisopach.read aisopach.run offline_access openid".into(),
            state: "s".into(),
            code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM".into(),
            code_challenge_method: "S256".into(),
        };
        let (_, _, scopes) = validate_authorization(&c, &ask).unwrap();
        assert_eq!(scopes, [SCOPE_READ, SCOPE_RUN]);
        ask.redirect_uri = "https://evil.example/callback".into();
        assert!(validate_authorization(&c, &ask).is_err());
    }
}
