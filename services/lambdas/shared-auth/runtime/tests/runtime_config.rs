#![cfg(feature = "aws")]
//! Catches Python deployment/Rust configuration drift before Lambda startup.
use authentication_core::runtime::Config;
#[test]
fn deployment_fixture_deserializes_and_accepts_each_explicit_email_provider() {
    let bytes = include_str!("../../fixtures/runtime-config.example.json");
    let config: Config = serde_json::from_str(bytes).unwrap();
    config.validate().unwrap();
    let mut value: serde_json::Value = serde_json::from_str(bytes).unwrap();
    value["email"] = serde_json::json!({"provider":"ses"});
    serde_json::from_value::<Config>(value.clone())
        .unwrap()
        .validate()
        .unwrap();
    value["email"]["provider"] = "not-a-provider".into();
    assert!(serde_json::from_value::<Config>(value).is_err());
}

#[test]
fn browser_error_response_uses_workspaces_error_field() {
    use authentication_core::{flows::Error, http::response};
    let actual = response(
        Err(Error::Reply(400, "Invalid code")),
        Some("https://app.example.test"),
    );
    assert_eq!(actual["statusCode"], 400);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(actual["body"].as_str().unwrap()).unwrap(),
        serde_json::json!({"error":"Invalid code"})
    );
}

#[test]
fn brands_are_resolved_from_apex_origin_and_cannot_be_selected_by_a_forged_application_header() {
    use authentication_core::email::verification;
    let mut config: Config =
        serde_json::from_str(include_str!("../../fixtures/runtime-config.example.json")).unwrap();
    let mut other = config.applications[0].clone();
    other.id = "other".into();
    other.client_id = "otherclient".into();
    other.vendor = "other-vendor".into();
    other.rp_id = "other.test".into();
    other.origins = vec!["https://portal.other.test".into()];
    other.callback_urls = vec!["https://portal.other.test/callback".into()];
    other.rp_name = "Other Brand".into();
    other.login_branding.display_name = other.rp_name.clone();
    other.sender_identity = "other@example.test".into();
    config.applications.push(other);
    let mut shared = config.applications[0].clone();
    shared.id = "client-app".into();
    shared.name = "Client Portal".into();
    config.applications.push(shared);
    config.validate().unwrap();
    let brand = config
        .resolve_application(None, "https://portal.other.test")
        .unwrap();
    assert_eq!(brand.vendor, "other-vendor");
    assert_eq!(brand.rp_id, "other.test");
    assert!(
        config
            .resolve_application(Some("portal"), "https://portal.other.test")
            .is_err()
    );
    for origin in [
        "https://other.testevil.com",
        "https://evilother.test",
        "https://unknown.test",
        "http://portal.other.test",
    ] {
        assert!(config.resolve_application(None, origin).is_err());
    }
    for app in &config.applications {
        let message = verification(app, "person@example.test", "123456", "login", 600).unwrap();
        assert_eq!(message.from, app.sender_identity);
        assert!(message.subject.contains(&app.login_branding.display_name));
        assert_eq!(
            authentication_core::ses::input(&message.from, &message)
                .unwrap()
                .source(),
            Some(app.sender_identity.as_str())
        );
    }
}

#[test]
fn different_cognito_clients_cannot_share_a_vendor_apex_or_sender_at_cold_start() {
    let mut config: Config =
        serde_json::from_str(include_str!("../../fixtures/runtime-config.example.json")).unwrap();
    let first = config.applications[0].clone();
    let mut other = first.clone();
    other.id = "brand-two".into();
    other.client_id = "brandtwoclient".into();
    other.vendor = "brand-two".into();
    other.rp_id = "brand-two.test".into();
    other.origins = vec!["https://portal.brand-two.test".into()];
    other.callback_urls = vec!["https://portal.brand-two.test/callback".into()];
    other.sender_identity = "brand-two@example.test".into();
    config.applications.push(other);
    config.validate().unwrap();
    for field in ["vendor", "apex", "sender"] {
        let mut bad = config.clone();
        let other = &mut bad.applications[1];
        match field {
            "vendor" => other.vendor = first.vendor.clone(),
            "apex" => {
                other.rp_id = first.rp_id.clone();
                other.origins = first.origins.clone();
                other.callback_urls = first.callback_urls.clone();
            }
            _ => other.sender_identity = first.sender_identity.clone(),
        }
        assert!(bad.validate().is_err(), "shared {field} accepted");
    }
}

#[test]
fn overlapping_brand_apexes_cannot_admit_another_clients_passkey_origin() {
    let mut config: Config =
        serde_json::from_str(include_str!("../../fixtures/runtime-config.example.json")).unwrap();
    let mut other = config.applications[0].clone();
    other.id = "brand-two".into();
    other.client_id = "brandtwoclient".into();
    other.vendor = "brand-two".into();
    other.sender_identity = "brand-two@example.test".into();
    other.rp_id = format!("app.{}", config.applications[0].rp_id);
    other.origins = vec![format!("https://portal.{}", other.rp_id)];
    other.callback_urls = vec![format!("{}/callback", other.origins[0])];
    config.applications.push(other);
    assert!(config.validate().is_err());
    config.applications.reverse();
    assert!(config.validate().is_err());
    for (app, apex) in config
        .applications
        .iter_mut()
        .zip(["a.example.test", "b.example.test"])
    {
        app.rp_id = apex.into();
        app.origins = vec![format!("https://{apex}")];
        app.callback_urls = vec![format!("https://{apex}/callback")];
    }
    config.validate().unwrap();
}

#[test]
fn consumer_check_requires_a_multi_app_header_and_refuses_scope_different_from_the_token() {
    let mut config: Config =
        serde_json::from_str(include_str!("../../fixtures/runtime-config.example.json")).unwrap();
    let first = config.applications[0].clone();
    let mut second = first.clone();
    second.id = "client-app".into();
    config.applications.push(second);
    config.validate().unwrap();
    let origin = &first.origins[0];
    assert!(
        config
            .resolve_consumer_application(None, origin, Some(&first.id))
            .is_err()
    );
    assert!(
        config
            .resolve_consumer_application(Some("client-app"), origin, Some(&first.id))
            .is_err()
    );
    assert!(
        config
            .resolve_consumer_application(Some(&first.id), origin, None)
            .is_err()
    );
    assert!(
        config
            .resolve_consumer_application(
                Some(&first.id),
                "https://outside.invalid",
                Some(&first.id)
            )
            .is_err()
    );
    assert_eq!(
        config
            .resolve_consumer_application(Some(&first.id), origin, Some(&first.id))
            .unwrap()
            .id,
        first.id
    );
    config.applications.pop();
    assert_eq!(
        config
            .resolve_consumer_application(None, origin, Some(&first.id))
            .unwrap()
            .id,
        first.id
    );
}

#[test]
fn api_gateway_nullable_or_absent_query_parameters_do_not_break_ordinary_auth_requests() {
    use authentication_core::http::HttpEvent;
    use serde_json::json;
    for query in [
        None,
        Some(serde_json::Value::Null),
        Some(json!({"targetApplicationId":"customer-portal"})),
    ] {
        let mut event = json!({"version":"2.0","rawPath":"/auth/start","headers":{"origin":"https://app.example.test"},"requestContext":{"http":{"method":"POST"}},"body":"{}"});
        if let Some(query) = query {
            event["queryStringParameters"] = query
        }
        assert!(serde_json::from_value::<HttpEvent>(event).is_ok());
    }
}

/// Ours (crate::settings, NOTICE.md): the configuration carries our settings, defaults to the ruled values and
/// refuses settings out of range.
#[test]
fn the_configuration_carries_our_settings() {
    use authentication_core::settings::Settings;
    let bytes = include_str!("../../fixtures/runtime-config.example.json");
    let config: Config = serde_json::from_str(bytes).unwrap();
    assert_eq!(config.settings, Settings::RULED);
    let mut value: serde_json::Value = serde_json::from_str(bytes).unwrap();
    value["settings"] = serde_json::from_str(include_str!("../../settings.json")).unwrap();
    let config: Config = serde_json::from_value(value.clone()).unwrap();
    config.validate().unwrap();
    value["settings"]["codeMinutes"] = 20.into();
    let config: Config = serde_json::from_value(value).unwrap();
    assert!(config.validate().is_err());
}
