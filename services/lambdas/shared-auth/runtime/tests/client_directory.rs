//! Consumer directory keys and labels must match the configured physical record.
use async_trait::async_trait;
use authentication_core::{
    client_directory::ClientDirectory,
    flows::Error,
    workspace_store::{DocumentStore, Operation, StoreError},
};
use serde_json::{Value, json};
struct Directory {
    expected: Value,
    response: Value,
}
#[async_trait]
impl DocumentStore for Directory {
    async fn execute(&self, op: Operation, input: Value) -> Result<Value, StoreError> {
        assert_eq!(op, Operation::Get, "directory access must be GetItem only");
        assert_eq!(input, self.expected);
        Ok(self.response.clone())
    }
}
fn platform() -> Value {
    json!({"tableName":"Platform-Client","partitionKeyAttribute":"pk","partitionKeyValueTemplate":"CLIENT#{id}","sortKeyAttribute":"sk","sortKeyValue":"ACCOUNT#PROFILE","displayNamePath":"data.displayName"})
}
#[tokio::test]
async fn workspace_defaults_keep_accountings_existing_key_and_name_read() {
    let mapping: ClientDirectory =
        serde_json::from_value(json!({"tableName":"Accounting-ClientDetail"})).unwrap();
    let store = Directory {
        expected: json!({"TableName":"Accounting-ClientDetail","Key":{"clientId":"client-a"},"ConsistentRead":true}),
        response: json!({"Item":{"businessName":"Accounting company"}}),
    };
    assert_eq!(
        mapping.read_name(&store, "client-a").await.unwrap(),
        "Accounting company"
    );
}
#[tokio::test]
async fn platform_profile_uses_composite_keys_and_a_nested_name_and_missing_names_fail_visibly() {
    let mapping: ClientDirectory = serde_json::from_value(platform()).unwrap();
    let expected = json!({"TableName":"Platform-Client","Key":{"pk":"CLIENT#client-a","sk":"ACCOUNT#PROFILE"},"ConsistentRead":true});
    for (response, name) in [
        (
            json!({"Item":{"data":{"displayName":"Platform company"}}}),
            Some("Platform company"),
        ),
        (json!({"Item":{"data":{}}}), None),
        (json!({"Item":{"data":{"displayName":""}}}), None),
        (json!({"Item":{"data":{"displayName":"  "}}}), None),
        (json!({"Item":{"data":{"displayName":12}}}), None),
        (json!({}), None),
    ] {
        let store = Directory {
            expected: expected.clone(),
            response,
        };
        let result = mapping.read_name(&store, "client-a").await;
        if let Some(name) = name {
            assert_eq!(result.unwrap(), name);
        } else {
            assert!(matches!(result, Err(Error::Unavailable)));
        }
    }
}
#[test]
fn malformed_mapping_fields_are_refused_before_any_directory_request() {
    for (field, value) in [
        ("tableName", json!("ab")),
        ("partitionKeyAttribute", json!("pk.bad")),
        ("partitionKeyValueTemplate", json!("CLIENT#")),
        ("partitionKeyValueTemplate", json!("{id}{id}")),
        ("partitionKeyValueTemplate", json!("{id}{other}")),
        ("sortKeyAttribute", Value::Null),
        ("sortKeyAttribute", json!("pk")),
        ("sortKeyValue", json!("")),
        ("displayNamePath", json!("data..displayName")),
        ("displayNamePath", json!("data[0].name")),
    ] {
        let mut bad = platform();
        bad[field] = value;
        assert!(
            !serde_json::from_value::<ClientDirectory>(bad).is_ok_and(|d| d.validate().is_ok()),
            "accepted invalid {field}"
        );
    }
    let mut bad = platform();
    bad["unknown"] = true.into();
    assert!(serde_json::from_value::<ClientDirectory>(bad).is_err());
}

#[tokio::test]
async fn delegated_directory_check_strongly_reads_the_business_key_and_rejects_missing_wrong_typed_or_disabled_categories()
 {
    use authentication_core::client_directory::DirectoryCondition;
    let mapping: ClientDirectory = serde_json::from_value(platform()).unwrap();
    let conditions:Vec<DirectoryCondition>=serde_json::from_value(json!([{"path":"recordType","equals":"ClinicProfile"},{"path":"data.vendor","equals":"connectedmind"},{"path":"data.enabled","equals":true}])).unwrap();
    for (response, allowed) in [
        (
            json!({"Item":{"recordType":"ClinicProfile","data":{"vendor":"connectedmind","enabled":true}}}),
            true,
        ),
        (
            json!({"Item":{"recordType":"ClinicProfile","data":{"vendor":"connectedmind","enabled":"true"}}}),
            false,
        ),
        (
            json!({"Item":{"recordType":"CompanyDirectoryProfile","data":{"vendor":"connectedmind","enabled":true}}}),
            false,
        ),
        (json!({}), false),
    ] {
        let store = Directory {
            expected: json!({"TableName":"Platform-Client","Key":{"pk":"CLIENT#client-a","sk":"ACCOUNT#PROFILE"},"ConsistentRead":true}),
            response,
        };
        assert_eq!(
            mapping
                .eligible(&store, "client-a", &conditions)
                .await
                .unwrap(),
            allowed
        );
    }
}
