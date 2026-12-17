use authentication_core::binding::Binding;
use authentication_core::contracts::{PasskeyCredential, WebAuthnAssertion};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use openssl::{
    bn::{BigNum, BigNumContext},
    ec::{EcGroup, EcKey},
    hash::MessageDigest,
    nid::Nid,
    pkey::{PKey, Private},
    sign::Signer,
};
use serde_cbor_2::Value;
use serde_json::json;
use std::collections::BTreeMap;

pub const USER: &str = "synthetic-user";
pub const SUBJECT: &str = "synthetic-cognito-subject";
pub const ORIGIN: &str = "https://auth.connectedmind.invalid";
pub fn binding() -> Binding {
    Binding {
        client_id: "fixtureclient123".into(),
        rp_name: "Synthetic project".into(),
        rp_id: "connectedmind.invalid".into(),
        origins: vec![ORIGIN.into()],
    }
}
pub fn credential() -> (PasskeyCredential, PKey<Private>) {
    let group = EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap();
    let key = EcKey::generate(&group).unwrap();
    let mut x = BigNum::new().unwrap();
    let mut y = BigNum::new().unwrap();
    key.public_key()
        .affine_coordinates_gfp(&group, &mut x, &mut y, &mut BigNumContext::new().unwrap())
        .unwrap();
    let cose = Value::Map(BTreeMap::from([
        (Value::Integer(1), Value::Integer(2)),
        (Value::Integer(3), Value::Integer(-7)),
        (Value::Integer(-1), Value::Integer(1)),
        (
            Value::Integer(-2),
            Value::Bytes(x.to_vec_padded(32).unwrap()),
        ),
        (
            Value::Integer(-3),
            Value::Bytes(y.to_vec_padded(32).unwrap()),
        ),
    ]));
    (
        PasskeyCredential {
            user_id: USER.into(),
            credential_id: URL_SAFE_NO_PAD.encode(b"synthetic-credential"),
            user_handle: URL_SAFE_NO_PAD.encode(SUBJECT.as_bytes()),
            cognito_username: SUBJECT.into(),
            email: "synthetic@example.invalid".into(),
            public_key: URL_SAFE_NO_PAD.encode(serde_cbor_2::to_vec(&cose).unwrap()),
            counter: 0,
            transports: vec!["internal".into()],
            backup_eligible: false,
            backed_up: false,
            friendly_name: "Synthetic".into(),
            rp_id: binding().rp_id,
            created_at_epoch_seconds: crate::common::NOW - 10,
            last_used_at_epoch_seconds: None,
            version: 1,
        },
        PKey::from_ec_key(key).unwrap(),
    )
}

pub fn assertion(
    row: &PasskeyCredential,
    key: &PKey<Private>,
    challenge: &str,
    origin: &str,
    counter: u32,
    flags: u8,
    cross_origin: bool,
) -> WebAuthnAssertion {
    let data = serde_json::to_vec(&json!({"type":"webauthn.get","challenge":challenge,"origin":origin,"crossOrigin":cross_origin})).unwrap();
    let mut auth = openssl::sha::sha256(row.rp_id.as_bytes()).to_vec();
    auth.push(flags);
    auth.extend(counter.to_be_bytes());
    let mut signed = auth.clone();
    signed.extend(openssl::sha::sha256(&data));
    let mut signer = Signer::new(MessageDigest::sha256(), key).unwrap();
    signer.update(&signed).unwrap();
    let signature = signer.sign_to_vec().unwrap();
    serde_json::from_value(json!({"id":row.credential_id,"rawId":row.credential_id,"type":"public-key","clientExtensionResults":{},"response":{"authenticatorData":URL_SAFE_NO_PAD.encode(auth),"clientDataJSON":URL_SAFE_NO_PAD.encode(data),"signature":URL_SAFE_NO_PAD.encode(signature),"userHandle":row.user_handle}})).unwrap()
}
