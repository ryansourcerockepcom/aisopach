//! Wrong domains, API/accounts and CloudFront secrets must not reach auth handlers.
use authentication_core::origin::*;
use serde_json::json;
#[test]
fn only_configured_api_custom_domain_and_exact_origin_secret_are_authorized() {
    let config = Config {
        region: "us-east-2".into(),
        account_id: "000000000000".into(),
        api_id: "syntheticapi".into(),
        origin_domain: "api.example.test".into(),
        origin_secret_arn: "arn:aws:secretsmanager:us-east-2:000000000000:secret:origin".into(),
    };
    let secret = "a".repeat(43);
    let wire = json!({"version":"2.0","routeArn":"arn:aws:execute-api:us-east-2:000000000000:syntheticapi/$default/POST/auth/start","headers":{"host":"api.example.test","x-auth-origin":secret},"requestContext":{"apiId":"syntheticapi","accountId":"000000000000","stage":"$default","domainName":"api.example.test"}});
    assert!(
        decide(
            &config,
            &serde_json::from_value(wire.clone()).unwrap(),
            &secret
        )
        .is_authorized
    );
    for (path, bad) in [
        ("/headers/x-auth-origin", "b".repeat(43)),
        ("/headers/host", "foreign.example.test".into()),
        ("/requestContext/accountId", "111111111111".into()),
        ("/requestContext/apiId", "foreign".into()),
    ] {
        let mut v = wire.clone();
        *v.pointer_mut(path).unwrap() = bad.into();
        assert!(!decide(&config, &serde_json::from_value(v).unwrap(), &secret).is_authorized);
    }
}
