#![cfg(feature = "aws")]
//! Actual AWS SDK JSON transport catches wrong digest mode, signing algorithm,
//! key binding and JWT encoding without a live key or private credential file.
use authentication_core::oauth::{
    aws::{KmsSigner, OAuthRuntimeConfig},
    *,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use openssl::{
    pkey::PKey,
    rsa::{Padding, Rsa},
};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[path = "support/oauth_fixture.rs"]
mod f;

#[tokio::test]
async fn kms_adapter_signs_exact_rs256_digest_and_reuses_one_public_key_fetch() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let arn = "arn:aws:kms:us-east-2:000000000000:key/00000000-0000-4000-8000-000000000001";
    let key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
    let server = tokio::spawn(async move {
        for operation in ["GetPublicKey", "Sign"] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let end = loop {
                let mut b = [0; 2048];
                let n = stream.read(&mut b).await.unwrap();
                assert!(n > 0);
                bytes.extend_from_slice(&b[..n]);
                assert!(bytes.len() < 65536);
                if let Some(n) = bytes.windows(4).position(|s| s == b"\r\n\r\n") {
                    break n + 4;
                }
            };
            let header = std::str::from_utf8(&bytes[..end]).unwrap();
            let fields: Vec<_> = header
                .split("\r\n")
                .filter_map(|s| s.split_once(':'))
                .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_owned()))
                .collect();
            let length = fields
                .iter()
                .find(|(k, _)| k == "content-length")
                .unwrap()
                .1
                .parse::<usize>()
                .unwrap();
            let target = fields
                .iter()
                .find(|(k, _)| k == "x-amz-target")
                .unwrap()
                .1
                .clone();
            while bytes.len() < end + length {
                let mut b = [0; 2048];
                let n = stream.read(&mut b).await.unwrap();
                assert!(n > 0);
                bytes.extend_from_slice(&b[..n]);
            }
            let v: Value = serde_json::from_slice(&bytes[end..end + length]).unwrap();
            assert_eq!(v["KeyId"], arn);
            assert!(
                target.ends_with(operation),
                "expected {operation}, got {target}"
            );
            let response=if operation=="GetPublicKey"{
                json!({"KeyId":arn,"KeySpec":"RSA_2048","KeyUsage":"SIGN_VERIFY","SigningAlgorithms":["RSASSA_PKCS1_V1_5_SHA_256"],"PublicKey":STANDARD.encode(key.public_key_to_der().unwrap())})
            }else{
                assert_eq!(v["MessageType"],"DIGEST");assert_eq!(v["SigningAlgorithm"],"RSASSA_PKCS1_V1_5_SHA_256");
                let digest=STANDARD.decode(v["Message"].as_str().unwrap()).unwrap();assert_eq!(digest.len(),32);
                let mut info=vec![0x30,0x31,0x30,0x0d,0x06,0x09,0x60,0x86,0x48,0x01,0x65,0x03,0x04,0x02,0x01,0x05,0x00,0x04,0x20];info.extend_from_slice(&digest);
                let rsa=key.rsa().unwrap();let mut signature=vec![0;rsa.size() as usize];let n=rsa.private_encrypt(&info,&mut signature,Padding::PKCS1).unwrap();signature.truncate(n);
                json!({"KeyId":arn,"SigningAlgorithm":"RSASSA_PKCS1_V1_5_SHA_256","Signature":STANDARD.encode(signature)})
            }.to_string();
            stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-amz-json-1.1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
        }
    });
    let client = aws_sdk_kms::Client::from_conf(
        aws_sdk_kms::config::Builder::new()
            .behavior_version(aws_sdk_kms::config::BehaviorVersion::latest())
            .region(aws_sdk_kms::config::Region::new("us-east-2"))
            .credentials_provider(aws_sdk_kms::config::Credentials::new(
                "dummy",
                "dummy",
                None,
                None,
                "local-kms-oauth",
            ))
            .endpoint_url(endpoint)
            .build(),
    );
    let config = OAuthRuntimeConfig {
        protocol: f::config(),
        signing_key_arn: arn.into(),
        verification_key_arns: vec![arn.into()],
    };
    let signer = KmsSigner::new(client, config.clone());
    let (first, concurrent) = tokio::join!(signer.jwks(), signer.jwks());
    let jwks = first.unwrap();
    assert_eq!(concurrent.unwrap(), jwks);
    assert_eq!(signer.jwks().await.unwrap(), jwks);
    let now = authentication_core::flows::instant().epoch_seconds;
    let claims = f::access(now);
    let token = signer.sign_access(&claims).await.unwrap();
    let verified = TokenVerifier::new(config.protocol, &jwks.to_string())
        .unwrap()
        .verify(&token, &claims.aud, now)
        .unwrap();
    assert_eq!(verified.claims(), &claims);
    server.await.unwrap();
}
