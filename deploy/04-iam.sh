#!/usr/bin/env bash
# 4. The API's role and the assist role: logs, their table, the upload prefix, their parameters. ais-api may also
# start ais-assist; ais-assist may only read uploads, keep jobs and book what a call cost. Nothing else.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
# ais-api may email only the site's owner, unless HOLDER_MAIL is on: then Corestake may email a company's holders, whoever
# they are, always from SENDER_ADDRESS (daily limits in api/src/corestake.rs).
recipients=",\"ForAllValues:StringEquals\":{\"ses:Recipients\":[\"$ACCESS_REQUESTS_TO\"]}"
[[ ${HOLDER_MAIL:-off} == on ]] && recipients=""
policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$FUNCTION_API:*"},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:PutItem","dynamodb:Query","dynamodb:Scan","dynamodb:DeleteItem"],
  "Resource":"arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_ACCOUNTS"},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:PutItem","dynamodb:Query","dynamodb:DeleteItem"],
  "Resource":"arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_CORESTAKE"},
 {"Effect":"Allow","Action":["dynamodb:GetItem"],
  "Resource":"arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_AUTH"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],
  "Resource":["arn:aws:s3:::$BUCKET_UPLOADS/tenants/*","arn:aws:s3:::$BUCKET_UPLOADS/projects/*"]},
 {"Effect":"Allow","Action":["s3:DeleteObject"],
  "Resource":"arn:aws:s3:::$BUCKET_UPLOADS/projects/users/*"},
 {"Effect":"Allow","Action":["ssm:GetParameter"],
  "Resource":["arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/config",
              "arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/stripe/*"]},
 {"Effect":"Allow","Action":["lambda:InvokeFunction"],
  "Resource":["arn:aws:lambda:$REGION:$ACCOUNT_ID:function:$FUNCTION_ASSIST",
              "arn:aws:lambda:$REGION:$ACCOUNT_ID:function:$FUNCTION_EVAL"]},
 {"Effect":"Allow","Action":["ses:SendEmail"],
  "Resource":"arn:aws:ses:$SES_REGION:$ACCOUNT_ID:identity/$SES_DOMAIN",
  "Condition":{"StringEquals":{"ses:FromAddress":"$SENDER_ADDRESS"}$recipients}}
]}
JSON
)
assist_policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":["arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$FUNCTION_ASSIST:*",
              "arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$FUNCTION_EVAL:*"]},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:PutItem","dynamodb:Query"],
  "Resource":"arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_ACCOUNTS"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:GetObjectTagging"],
  "Resource":"arn:aws:s3:::$BUCKET_UPLOADS/tenants/*"},
 {"Effect":"Allow","Action":["ssm:GetParameter"],
  "Resource":["arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/config",
              "arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/anthropic/*"]}
]}
JSON
)

step "role $ROLE_API"
if exists aws iam get-role --role-name "$ROLE_API"; then ok "exists"; else
  change "create $ROLE_API" aws iam create-role --role-name "$ROLE_API" \
    --assume-role-policy-document "$trust" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi
change "set its inline policy (logs, $TABLE_ACCOUNTS, $TABLE_CORESTAKE, reading a sign-in email from $TABLE_AUTH, $BUCKET_UPLOADS/tenants/* and projects/*, deleting old saves of people's own projects, $SSM_PREFIX config, start $FUNCTION_ASSIST and $FUNCTION_EVAL, email $ACCESS_REQUESTS_TO from $SENDER_ADDRESS)" \
  aws iam put-role-policy --role-name "$ROLE_API" --policy-name "$ROLE_API-Access" --policy-document "$policy"

step "role $ROLE_ASSIST"
if exists aws iam get-role --role-name "$ROLE_ASSIST"; then ok "exists"; else
  change "create $ROLE_ASSIST" aws iam create-role --role-name "$ROLE_ASSIST" \
    --assume-role-policy-document "$trust" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi
change "set its inline policy (logs for $FUNCTION_ASSIST and $FUNCTION_EVAL, $TABLE_ACCOUNTS, reading $BUCKET_UPLOADS/tenants/* and its virus-scan tags, $SSM_PREFIX config and the Anthropic key)" \
  aws iam put-role-policy --role-name "$ROLE_ASSIST" --policy-name "$ROLE_ASSIST-Access" --policy-document "$assist_policy"
