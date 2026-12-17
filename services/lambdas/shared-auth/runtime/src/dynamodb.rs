//! Accounting SDK transport, with Workspace document requests and flat items.
use crate::workspace_store::{DocumentStore, Operation, StoreError};
use async_trait::async_trait;
use aws_sdk_dynamodb::{Client, types::*};
use serde_json::{Value, json};
use std::collections::HashMap;

pub struct DynamoDb(pub Client);
type Item = HashMap<String, AttributeValue>;
fn text(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().map(str::to_owned)
}
fn item(v: &Value, k: &str) -> Result<Option<Item>, StoreError> {
    v.get(k)
        .map(|v| serde_dynamo::to_item(v).map_err(|_| StoreError::Invalid))
        .transpose()
}
fn names(v: &Value) -> Result<Option<HashMap<String, String>>, StoreError> {
    v.get("ExpressionAttributeNames")
        .map(|v| serde_json::from_value(v.clone()).map_err(|_| StoreError::Invalid))
        .transpose()
}
fn document(v: Item) -> Result<Value, StoreError> {
    serde_dynamo::from_item(v).map_err(|_| StoreError::Unavailable)
}
fn error(code: Option<&str>) -> StoreError {
    if code == Some("ConditionalCheckFailedException") {
        StoreError::Conflict
    } else {
        StoreError::Unavailable
    }
}
#[async_trait]
impl DocumentStore for DynamoDb {
    async fn execute(&self, op: Operation, v: Value) -> Result<Value, StoreError> {
        match op {
            Operation::Get => {
                let o = self
                    .0
                    .get_item()
                    .set_table_name(text(&v, "TableName"))
                    .set_key(item(&v, "Key")?)
                    .set_consistent_read(v["ConsistentRead"].as_bool())
                    // Ours (NOTICE.md item 3): a stake probe reads only the key, never a payout row's details.
                    .set_projection_expression(text(&v, "ProjectionExpression"))
                    .set_expression_attribute_names(names(&v)?)
                    .send()
                    .await
                    .map_err(|_| StoreError::Unavailable)?;
                Ok(match o.item {
                    Some(i) => json!({"Item":document(i)?}),
                    None => json!({}),
                })
            }
            Operation::Put => {
                self.0
                    .put_item()
                    .set_table_name(text(&v, "TableName"))
                    .set_item(item(&v, "Item")?)
                    .set_condition_expression(text(&v, "ConditionExpression"))
                    .set_expression_attribute_names(names(&v)?)
                    .set_expression_attribute_values(item(&v, "ExpressionAttributeValues")?)
                    .send()
                    .await
                    .map_err(|e| error(e.as_service_error().and_then(|e| e.meta().code())))?;
                Ok(json!({}))
            }
            Operation::Update => {
                let o = self
                    .0
                    .update_item()
                    .set_table_name(text(&v, "TableName"))
                    .set_key(item(&v, "Key")?)
                    .set_update_expression(text(&v, "UpdateExpression"))
                    .set_condition_expression(text(&v, "ConditionExpression"))
                    .set_expression_attribute_names(names(&v)?)
                    .set_expression_attribute_values(item(&v, "ExpressionAttributeValues")?)
                    .set_return_values(
                        text(&v, "ReturnValues").map(|s| ReturnValue::from(s.as_str())),
                    )
                    .send()
                    .await
                    .map_err(|e| error(e.as_service_error().and_then(|e| e.meta().code())))?;
                Ok(match o.attributes {
                    Some(i) => json!({"Attributes":document(i)?}),
                    None => json!({}),
                })
            }
            Operation::Delete => {
                let o = self
                    .0
                    .delete_item()
                    .set_table_name(text(&v, "TableName"))
                    .set_key(item(&v, "Key")?)
                    .set_condition_expression(text(&v, "ConditionExpression"))
                    .set_expression_attribute_names(names(&v)?)
                    .set_expression_attribute_values(item(&v, "ExpressionAttributeValues")?)
                    .set_return_values(
                        text(&v, "ReturnValues").map(|s| ReturnValue::from(s.as_str())),
                    )
                    .send()
                    .await
                    .map_err(|e| error(e.as_service_error().and_then(|e| e.meta().code())))?;
                Ok(match o.attributes {
                    Some(i) => json!({"Attributes":document(i)?}),
                    None => json!({}),
                })
            }
            Operation::Query => {
                let o = self
                    .0
                    .query()
                    .set_table_name(text(&v, "TableName"))
                    .set_index_name(text(&v, "IndexName"))
                    .set_key_condition_expression(text(&v, "KeyConditionExpression"))
                    .set_filter_expression(text(&v, "FilterExpression"))
                    .set_projection_expression(text(&v, "ProjectionExpression"))
                    .set_expression_attribute_names(names(&v)?)
                    .set_expression_attribute_values(item(&v, "ExpressionAttributeValues")?)
                    .set_consistent_read(v["ConsistentRead"].as_bool())
                    .set_limit(v["Limit"].as_i64().and_then(|i| i32::try_from(i).ok()))
                    .set_exclusive_start_key(item(&v, "ExclusiveStartKey")?)
                    .send()
                    .await
                    .map_err(|_| StoreError::Unavailable)?;
                let rows = o
                    .items
                    .unwrap_or_default()
                    .into_iter()
                    .map(document)
                    .collect::<Result<Vec<_>, _>>()?;
                let mut result = json!({"Items":rows});
                if let Some(key) = o.last_evaluated_key {
                    result["LastEvaluatedKey"] = document(key)?;
                }
                Ok(result)
            }
            Operation::Scan => {
                let o = self
                    .0
                    .scan()
                    .set_table_name(text(&v, "TableName"))
                    .set_filter_expression(text(&v, "FilterExpression"))
                    .set_consistent_read(v["ConsistentRead"].as_bool())
                    .set_expression_attribute_names(names(&v)?)
                    .set_expression_attribute_values(item(&v, "ExpressionAttributeValues")?)
                    .set_exclusive_start_key(item(&v, "ExclusiveStartKey")?)
                    .send()
                    .await
                    .map_err(|_| StoreError::Unavailable)?;
                let mut result = json!({"Items":o.items.unwrap_or_default().into_iter().map(document).collect::<Result<Vec<_>,_>>()?});
                if let Some(key) = o.last_evaluated_key {
                    result["LastEvaluatedKey"] = document(key)?;
                }
                Ok(result)
            }
            Operation::Transact => {
                let mut actions = Vec::new();
                for a in v["TransactItems"].as_array().ok_or(StoreError::Invalid)? {
                    let action = if let Some(c) = a.get("ConditionCheck") {
                        TransactWriteItem::builder()
                            .condition_check(
                                ConditionCheck::builder()
                                    .set_table_name(text(c, "TableName"))
                                    .set_key(item(c, "Key")?)
                                    .set_condition_expression(text(c, "ConditionExpression"))
                                    .set_expression_attribute_names(names(c)?)
                                    .set_expression_attribute_values(item(
                                        c,
                                        "ExpressionAttributeValues",
                                    )?)
                                    .build()
                                    .map_err(|_| StoreError::Invalid)?,
                            )
                            .build()
                    } else if let Some(c) = a.get("Update") {
                        TransactWriteItem::builder()
                            .update(
                                Update::builder()
                                    .set_table_name(text(c, "TableName"))
                                    .set_key(item(c, "Key")?)
                                    .set_update_expression(text(c, "UpdateExpression"))
                                    .set_condition_expression(text(c, "ConditionExpression"))
                                    .set_expression_attribute_names(names(c)?)
                                    .set_expression_attribute_values(item(
                                        c,
                                        "ExpressionAttributeValues",
                                    )?)
                                    .build()
                                    .map_err(|_| StoreError::Invalid)?,
                            )
                            .build()
                    } else if let Some(c) = a.get("Put") {
                        TransactWriteItem::builder()
                            .put(
                                Put::builder()
                                    .set_table_name(text(c, "TableName"))
                                    .set_item(item(c, "Item")?)
                                    .set_condition_expression(text(c, "ConditionExpression"))
                                    .set_expression_attribute_names(names(c)?)
                                    .set_expression_attribute_values(item(
                                        c,
                                        "ExpressionAttributeValues",
                                    )?)
                                    .build()
                                    .map_err(|_| StoreError::Invalid)?,
                            )
                            .build()
                    } else if let Some(c) = a.get("Delete") {
                        TransactWriteItem::builder()
                            .delete(
                                Delete::builder()
                                    .set_table_name(text(c, "TableName"))
                                    .set_key(item(c, "Key")?)
                                    .set_condition_expression(text(c, "ConditionExpression"))
                                    .set_expression_attribute_names(names(c)?)
                                    .set_expression_attribute_values(item(
                                        c,
                                        "ExpressionAttributeValues",
                                    )?)
                                    .build()
                                    .map_err(|_| StoreError::Invalid)?,
                            )
                            .build()
                    } else {
                        return Err(StoreError::Invalid);
                    };
                    actions.push(action);
                }
                self.0.transact_write_items().set_transact_items(Some(actions)).send().await.map_err(|e| {
                    if let Some(aws_sdk_dynamodb::operation::transact_write_items::TransactWriteItemsError::TransactionCanceledException(e))=e.as_service_error() {
                        if e.cancellation_reasons().iter().any(|r|r.code()==Some("TransactionConflict")) { StoreError::TransactionConflict }
                        else if e.cancellation_reasons().iter().any(|r|r.code()==Some("ConditionalCheckFailed")) { StoreError::Conflict }
                        else { StoreError::Unavailable }
                    } else { StoreError::Unavailable }
                })?;
                Ok(json!({}))
            }
        }
    }
}
