//! Provider selection must not change verification content or introduce fallback.
use authentication_core::{
    email::*,
    flows::{Application, Error},
};
fn app() -> Application {
    Application {
        name: "Portal".into(),
        id: "portal".into(),
        client_id: "syntheticclient".into(),
        vendor: "example".into(),
        rp_name: "Example & Co".into(),
        sender_identity: "verify@example.test".into(),
        login_branding: authentication_core::flows::LoginBranding {
            display_name: "Example & Co".into(),
            logo_url: None,
            badge_light: None,
            badge_dark: None,
            primary_color: "#1a1a2e".into(),
            terms_url: None,
        },
        rp_id: "example.test".into(),
        origins: vec!["https://app.example.test".into()],
        callback_urls: vec!["https://app.example.test/callback".into()],
        policy_store_id: "synthetic".into(),
        app_roles: vec![],
        client_manager_roles: vec![],
        managed_client_applications: vec![],
        client_directory_conditions: vec![],
        self_signup: None,
        client_roles: vec![],
    }
}
#[test]
fn provider_config_accepts_ses_without_mailgun_secrets_and_rejects_unknown_or_ambiguous_providers()
{
    let ses: Config = serde_json::from_str(r#"{"provider":"ses"}"#).unwrap();
    ses.validate("us-east-2", "000000000000").unwrap();
    let mailgun:Config=serde_json::from_str(r#"{"provider":"mailgun","apiKeySecretArn":"arn:aws:secretsmanager:us-east-2:000000000000:secret:sending-key","apiRegion":"us"}"#).unwrap();
    mailgun.validate("us-east-2", "000000000000").unwrap();
    assert!(mailgun.validate("us-east-2", "111111111111").is_err());
    for invalid in [
        r#"{"provider":"unknown","senderIdentity":"verify@example.test"}"#,
        r#"{"provider":"ses","apiKeySecretArn":"unused"}"#,
        r#"{"provider":"mailgun","senderIdentity":"verify@example.test"}"#,
    ] {
        assert!(serde_json::from_str::<Config>(invalid).is_err());
    }
}
#[test]
fn login_and_both_email_steps_match_the_workspace_email_format_with_escaped_branding() {
    let expected: serde_json::Value = serde_json::from_str(include_str!(
        "../../fixtures/workspace/verification-email.json"
    ))
    .unwrap();
    for purpose in ["login", "current-email", "new-email"] {
        let m = verification(&app(), "person@example.test", "123456", purpose, 900).unwrap();
        assert_eq!(m.subject, expected["subject"].as_str().unwrap());
        assert_eq!(m.text.as_str(), expected["text"].as_str().unwrap());
        assert_eq!(m.html.as_str(), expected["html"].as_str().unwrap());
        assert!(m.text.contains("@app.example.test #123456"));
        assert!(m.html.contains("Example &amp; Co"));
        assert!(m.html.contains("123456"));
        assert!(!m.html.contains("Example & Co"));
    }
    assert!(matches!(
        verification(&app(), "person@example.test", "not-a-code", "login", 600),
        Err(Error::Invalid)
    ));
}
#[cfg(feature = "aws")]
#[test]
fn ses_sdk_request_carries_the_shared_message_verbatim_to_exact_sender_and_recipient() {
    let m = verification(&app(), "person@example.test", "123456", "login", 600).unwrap();
    let input = authentication_core::ses::input("verify@example.test", &m).unwrap();
    assert_eq!(input.source(), Some("verify@example.test"));
    assert_eq!(
        input.destination().unwrap().to_addresses(),
        ["person@example.test"]
    );
    let content = input.message().unwrap();
    assert_eq!(content.subject().unwrap().data(), m.subject);
    assert_eq!(
        content.body().unwrap().text().unwrap().data(),
        m.text.as_str()
    );
    assert_eq!(
        content.body().unwrap().html().unwrap().data(),
        m.html.as_str()
    );
}
