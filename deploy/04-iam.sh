#!/usr/bin/env bash
# 4. The API's role: logs, its own table, its own upload prefix, its own parameters. Nothing else.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$FUNCTION_API:*"},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:PutItem","dynamodb:Query"],
  "Resource":"arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_ACCOUNTS"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],
  "Resource":"arn:aws:s3:::$BUCKET_UPLOADS/tenants/*"},
 {"Effect":"Allow","Action":["ssm:GetParameter"],
  "Resource":"arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/*"}
]}
JSON
)

step "role $ROLE_API"
if exists aws iam get-role --role-name "$ROLE_API"; then ok "exists"; else
  change "create $ROLE_API" aws iam create-role --role-name "$ROLE_API" \
    --assume-role-policy-document "$trust" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi
change "set its inline policy (logs, $TABLE_ACCOUNTS, $BUCKET_UPLOADS/tenants/*, $SSM_PREFIX/*)" \
  aws iam put-role-policy --role-name "$ROLE_API" --policy-name "$ROLE_API-Access" --policy-document "$policy"
