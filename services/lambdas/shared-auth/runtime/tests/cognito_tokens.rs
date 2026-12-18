use authentication_core::cognito_tokens::{
    PreTokenConfig, SELF_ATTRIBUTE_SCOPE, TokenError, enforce,
};
use serde_json::{Value, json};

fn config() -> PreTokenConfig {
    PreTokenConfig {
        region: "us-east-2".into(),
        user_pool_id: "us-east-2_Fixture123".into(),
        allowed_client_ids: vec!["fixtureclient123".into()],
    }
}

fn event(source: &str) -> Value {
    json!({
        "version":"2", "triggerSource":source, "region":"us-east-2",
        "userPoolId":"us-east-2_Fixture123",
        "userName":"324e611c-50c1-4581-92f5-bb4fa71c858b",
        "callerContext":{"clientId":"fixtureclient123","awsSdkVersion":"synthetic"},
        "request":{
            "userAttributes":{"sub":"456fe9da-4c89-4809-b8b1-1b4bb17a6e45","cognito:user_status":"CONFIRMED","email":"synthetic@example.invalid","email_verified":"true"},
            "groupConfiguration":{"groupsToOverride":[],"iamRolesToOverride":[],"preferredRole":null},
            "scopes":["aws.cognito.signin.user.admin","example/read"]
        },
        "response":{"claimsAndScopeOverrideDetails":[]}
    })
}

#[test]
fn initial_login_and_refresh_return_cognito_scope_instructions_without_replacing_identity() {
    for source in [
        "TokenGeneration_Authentication",
        "TokenGeneration_RefreshTokens",
    ] {
        let input = event(source);
        let output = enforce(&config(), input.clone()).unwrap();
        assert_eq!(output["request"], input["request"]);
        assert_eq!(output["userName"], input["userName"]);
        assert_eq!(output["userPoolId"], input["userPoolId"]);
        assert_eq!(output["callerContext"], input["callerContext"]);
        assert_eq!(
            output.pointer(
                "/response/claimsAndScopeOverrideDetails/accessTokenGeneration/scopesToSuppress"
            ),
            Some(&json!([SELF_ATTRIBUTE_SCOPE]))
        );
        assert_eq!(
            output["response"]
                .as_object()
                .unwrap()
                .keys()
                .collect::<Vec<_>>(),
            vec!["claimsAndScopeOverrideDetails"]
        );
    }
}

#[test]
fn composed_customization_preserves_app_claims_but_cannot_readd_self_attribute_scope() {
    let mut input = event("TokenGeneration_Authentication");
    input["response"] = json!({"claimsAndScopeOverrideDetails":{
        "idTokenGeneration":{"claimsToAddOrOverride":{"application":"portal"}},
        "accessTokenGeneration":{"scopesToAdd":[SELF_ATTRIBUTE_SCOPE,"example/read"],
            "scopesToSuppress":["example/retired"]}
    }});
    let output = enforce(&config(), input.clone()).unwrap();
    assert_eq!(
        output.pointer("/response/claimsAndScopeOverrideDetails/idTokenGeneration"),
        input.pointer("/response/claimsAndScopeOverrideDetails/idTokenGeneration")
    );
    assert_eq!(
        output.pointer("/response/claimsAndScopeOverrideDetails/accessTokenGeneration/scopesToAdd"),
        Some(&json!(["example/read"]))
    );
    assert_eq!(enforce(&config(), output.clone()).unwrap(), output);
}

#[test]
fn version_one_wrong_pool_and_wrong_client_cannot_silently_issue_unprotected_tokens() {
    for (pointer, value, error) in [
        ("/version", "1", TokenError::UnsupportedEvent),
        (
            "/triggerSource",
            "TokenGeneration_ClientCredentials",
            TokenError::UnsupportedEvent,
        ),
        ("/region", "us-west-2", TokenError::WrongIdentityBoundary),
        (
            "/userPoolId",
            "us-east-2_Other",
            TokenError::WrongIdentityBoundary,
        ),
        (
            "/callerContext/clientId",
            "otherclient",
            TokenError::WrongIdentityBoundary,
        ),
    ] {
        let mut input = event("TokenGeneration_Authentication");
        *input.pointer_mut(pointer).unwrap() = json!(value);
        assert_eq!(enforce(&config(), input), Err(error));
    }
}

#[test]
fn extra_profile_attributes_email_username_and_cognito_roles_fail_the_identity_boundary() {
    for attribute in ["given_name", "custom:role"] {
        let mut input = event("TokenGeneration_Authentication");
        input["request"]["userAttributes"][attribute] = json!("synthetic");
        assert_eq!(
            enforce(&config(), input),
            Err(TokenError::IdentityModelDrift)
        );
    }
    let mut input = event("TokenGeneration_Authentication");
    input["userName"] = json!("synthetic@example.invalid");
    assert_eq!(
        enforce(&config(), input),
        Err(TokenError::IdentityModelDrift)
    );
    let mut input = event("TokenGeneration_Authentication");
    input["request"]["groupConfiguration"]["groupsToOverride"] = json!(["Admin"]);
    assert_eq!(
        enforce(&config(), input),
        Err(TokenError::IdentityModelDrift)
    );
}
