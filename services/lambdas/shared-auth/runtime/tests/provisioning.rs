use async_trait::async_trait;
use authentication_core::provisioning::*;
use std::{collections::BTreeMap, sync::Mutex};
use zeroize::Zeroizing;

const USER: &str = "f6dbfbc7-552c-4ad1-8654-58b766785120";
const SUB: &str = "7e62e21c-1cf6-4d56-bd20-b9d8d0cd053b";
const POOL: &str = "us-east-2_Fixture123";

#[derive(Default)]
struct Port {
    calls: Mutex<Vec<&'static str>>,
    temporary: Mutex<Option<Zeroizing<String>>>,
    exists: bool,
    uncertain_create: bool,
    confirm_fails: bool,
    contact_drift: bool,
}

fn user(status: UserStatus) -> DirectoryUser {
    DirectoryUser {
        username: USER.into(),
        attributes: BTreeMap::from([
            ("sub".into(), SUB.into()),
            ("email".into(), "synthetic@example.invalid".into()),
            ("email_verified".into(), "true".into()),
        ]),
        enabled: true,
        status,
    }
}

fn complex(value: &str) -> bool {
    value.len() >= 47
        && value.len() <= 256
        && value.bytes().any(|b| b.is_ascii_uppercase())
        && value.bytes().any(|b| b.is_ascii_lowercase())
        && value.bytes().any(|b| b.is_ascii_digit())
        && value.bytes().any(|b| b.is_ascii_punctuation())
        && !value.chars().any(char::is_whitespace)
}

#[async_trait]
impl CognitoProvisioning for Port {
    async fn create(&self, input: &CreateOpaqueUser) -> Result<DirectoryUser, ProvisioningError> {
        self.calls.lock().unwrap().push("create");
        assert_eq!(input.user_pool_id, POOL);
        assert_eq!(input.username, USER);
        assert_eq!(input.message_action(), "SUPPRESS");
        assert!(complex(input.temporary_password()));
        *self.temporary.lock().unwrap() = Some(Zeroizing::new(input.temporary_password().into()));
        if self.exists {
            return Err(ProvisioningError::AlreadyExists);
        }
        if self.uncertain_create {
            return Err(ProvisioningError::Uncertain);
        }
        let mut result = user(UserStatus::ForceChangePassword);
        if self.contact_drift {
            result
                .attributes
                .insert("email_verified".into(), "false".into());
        }
        Ok(result)
    }
    async fn confirm(&self, input: &ConfirmOpaqueUser) -> Result<(), ProvisioningError> {
        self.calls.lock().unwrap().push("confirm");
        assert_eq!(input.username, USER);
        assert_eq!(input.user_pool_id, POOL);
        assert!(input.permanent());
        assert!(complex(input.password()));
        assert!(self.temporary.lock().unwrap().as_ref().unwrap().as_str() != input.password());
        if self.confirm_fails {
            return Err(ProvisioningError::Uncertain);
        }
        Ok(())
    }
    async fn read(&self, pool: &str, username: &str) -> Result<DirectoryUser, ProvisioningError> {
        self.calls.lock().unwrap().push("read");
        assert_eq!((pool, username), (POOL, USER));
        Ok(user(UserStatus::Confirmed))
    }
}

#[tokio::test]
async fn new_user_is_created_silently_then_confirmed_with_a_different_internal_password() {
    let port = Port::default();
    let result = create_owned_user(&port, POOL, USER, "synthetic@example.invalid")
        .await
        .unwrap();
    assert_eq!(
        result,
        CreatedIdentity {
            user_pool_id: POOL.into(),
            username: USER.into(),
            subject: SUB.into()
        }
    );
    assert_eq!(
        *port.calls.lock().unwrap(),
        vec!["create", "confirm", "read"]
    );
}

#[tokio::test]
async fn an_existing_user_or_uncertain_create_is_never_confirmed_reset_or_retried() {
    for port in [
        Port {
            exists: true,
            ..Default::default()
        },
        Port {
            uncertain_create: true,
            ..Default::default()
        },
    ] {
        assert!(
            create_owned_user(&port, POOL, USER, "synthetic@example.invalid")
                .await
                .is_err()
        );
        assert_eq!(*port.calls.lock().unwrap(), vec!["create"]);
    }
}

#[tokio::test]
async fn failed_confirmation_is_not_reported_as_a_ready_passwordless_user() {
    let port = Port {
        confirm_fails: true,
        ..Default::default()
    };
    assert_eq!(
        create_owned_user(&port, POOL, USER, "synthetic@example.invalid").await,
        Err(ProvisioningError::Uncertain)
    );
    assert_eq!(*port.calls.lock().unwrap(), vec!["create", "confirm"]);
}

#[tokio::test]
async fn email_username_and_contact_bearing_create_response_fail_before_further_mutation() {
    let port = Port::default();
    assert_eq!(
        create_owned_user(
            &port,
            POOL,
            "synthetic@example.invalid",
            "synthetic@example.invalid"
        )
        .await,
        Err(ProvisioningError::Invalid)
    );
    assert!(port.calls.lock().unwrap().is_empty());
    let port = Port {
        contact_drift: true,
        ..Default::default()
    };
    assert_eq!(
        create_owned_user(&port, POOL, USER, "synthetic@example.invalid").await,
        Err(ProvisioningError::IdentityModelDrift)
    );
    assert_eq!(*port.calls.lock().unwrap(), vec!["create"]);
}
