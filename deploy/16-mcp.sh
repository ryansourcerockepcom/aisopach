#!/usr/bin/env bash
# 16. The MCP server people's own bots connect to: https://$API_DOMAIN/mcp (services/lambdas/mcp). It makes:
#   - $KEY_AUTH_OAUTH, a KMS RSA-2048 signing key for bots' access tokens (about $1 a month); only ais-auth-Api may sign;
#   - $SSM_AUTH_OAUTH, the bots that may connect (deploy/shared-auth/oauth.json) with the key's ARN;
#   - $FUNCTION_MCP with $ROLE_MCP: it reads the accounts table, the sign-in's user table, people's saved projects and
#     its configuration, asks Cognito and Cedar, and writes nothing anywhere but its log;
#   - its routes on $API_NAME, with no gateway authorizer: the function checks the bot's own token on every request;
#   - on $CDN_APP, the path /.well-known/oauth-authorization-server/*, where a bot reads how to sign in.
# Run 07 first (the bot policies) and 08 after (it puts the bot sign-in into the module). Plans only until
# MCP_CONFIRMED=yes in names.env.
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"
(( PLAN )) || [[ $MCP_CONFIRMED == yes ]] || die "the MCP names are not confirmed (names.env MCP_CONFIRMED). Ryan names every resource first."
command -v python3 >/dev/null || die "python3 is needed to write the configuration"

readonly RESOURCE="https://$API_DOMAIN/mcp"
readonly BOTS_FILE="$HERE/shared-auth/oauth.json"

step "the bots in deploy/shared-auth/oauth.json"
bots=$(BOT_RESOURCE="$RESOURCE" ISSUER="https://$APP_DOMAIN/auth/oauth" python3 -I -c '
import json, os, sys
c = json.load(sys.stdin)
assert c["issuer"] == os.environ["ISSUER"], "the issuer is not this app"
assert [r["id"] for r in c["resources"]] == [os.environ["BOT_RESOURCE"]], "the resource is not this server"
print(json.dumps(c, separators=(",", ":")))' <"$BOTS_FILE") || die "oauth.json does not fit names.env"
bots=${bots//$'\r'/}
ok "valid"

# ---- the signing key ----
step "key $KEY_AUTH_OAUTH"
key_arn() {
  read_or_empty aws kms describe-key --region "$REGION" --key-id "$KEY_AUTH_OAUTH" --query KeyMetadata.Arn --output text
}
KEY_ARN=$(key_arn)
if [[ -z $KEY_ARN ]]; then
  # A key made by a run that stopped before naming it is picked up, never doubled.
  for id in $(read_or_empty aws kms list-keys --region "$REGION" --query 'Keys[].KeyId' --output text); do
    [[ $(read_or_empty aws kms list-resource-tags --region "$REGION" --key-id "$id" \
      --query "Tags[?TagKey=='Name'].TagValue | [0]" --output text) == "$KEY_AUTH_OAUTH" ]] || continue
    [[ $(read_or_empty aws kms describe-key --region "$REGION" --key-id "$id" --query KeyMetadata.KeyState \
      --output text) == Enabled ]] && KEY_ID=$id
  done
  if [[ -z ${KEY_ID:-} ]]; then
    change "create it (RSA_2048, SIGN_VERIFY)" true
    (( PLAN )) || KEY_ID=$(aws kms create-key --region "$REGION" --key-spec RSA_2048 --key-usage SIGN_VERIFY \
      --description "AIsopach: signs the access tokens of bots people connect" \
      --tags "TagKey=$TAG_KEY,TagValue=$TAG_VALUE" "TagKey=Name,TagValue=$KEY_AUTH_OAUTH" \
      --query KeyMetadata.KeyId --output text)
  fi
  change "name it $KEY_AUTH_OAUTH" aws kms create-alias --region "$REGION" --alias-name "$KEY_AUTH_OAUTH" \
    --target-key-id "${KEY_ID:-planned}"
  KEY_ARN=$(key_arn)
else
  have=$(aws kms describe-key --region "$REGION" --key-id "$KEY_ARN" \
    --query 'KeyMetadata.[KeySpec, KeyUsage, KeyState]' --output text)
  [[ $have == $'RSA_2048\tSIGN_VERIFY\tEnabled' ]] || die "$KEY_AUTH_OAUTH differs from the plan ($have). Fix by hand."
  ok "$KEY_ARN"
fi

step "parameter $SSM_AUTH_OAUTH"
if [[ -z $KEY_ARN ]]; then change "write it once the key exists" true; else
  ensure_param "$SSM_AUTH_OAUTH" \
    "{\"protocol\":$bots,\"signingKeyArn\":\"$KEY_ARN\",\"verificationKeyArns\":[\"$KEY_ARN\"]}"
fi

# ---- the function ----
POOL_ID=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
  --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
STORE_ID=""
for id in $(read_or_empty aws verifiedpermissions list-policy-stores --region "$REGION" \
    --query 'policyStores[].policyStoreId' --output text); do
  [[ $(aws verifiedpermissions get-policy-store --region "$REGION" --policy-store-id "$id" --query description \
    --output text) == "$AUTH_POLICY_STORE" ]] && STORE_ID=$id
done
[[ -n $POOL_ID && -n $STORE_ID ]] || (( PLAN )) || die "no sign-in stack yet. Run 07-auth-stack.sh first."

trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$FUNCTION_MCP:*"},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:Query"],
  "Resource":["arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_ACCOUNTS",
              "arn:aws:dynamodb:$REGION:$ACCOUNT_ID:table/$TABLE_AUTH"]},
 {"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::$BUCKET_UPLOADS/projects/users/*"},
 {"Effect":"Allow","Action":"ssm:GetParameter",
  "Resource":["arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_PREFIX/config",
              "arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_AUTH_RUNTIME",
              "arn:aws:ssm:$REGION:$ACCOUNT_ID:parameter$SSM_AUTH_OAUTH"]},
 {"Effect":"Allow","Action":"cognito-idp:AdminGetUser",
  "Resource":"arn:aws:cognito-idp:$REGION:$ACCOUNT_ID:userpool/${POOL_ID:-planned}"},
 {"Effect":"Allow","Action":"verifiedpermissions:IsAuthorized",
  "Resource":"arn:aws:verifiedpermissions::$ACCOUNT_ID:policy-store/${STORE_ID:-planned}"}
]}
JSON
)
step "role $ROLE_MCP"
if exists aws iam get-role --role-name "$ROLE_MCP"; then ok "exists"; else
  change "create $ROLE_MCP" aws iam create-role --role-name "$ROLE_MCP" --assume-role-policy-document "$trust" \
    --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
  (( PLAN )) || sleep 10 # a new role takes a moment before Lambda accepts it
fi
change "set its inline policy (its log; reading $TABLE_ACCOUNTS, $TABLE_AUTH, people's own saved projects and three parameters; asking Cognito and Cedar)" \
  aws iam put-role-policy --role-name "$ROLE_MCP" --policy-name "$ROLE_MCP-Access" --policy-document "$policy"

# A 5,000-well project takes about 1.7 GB while it runs; the timeout is API Gateway's.
ensure_function "$FUNCTION_MCP" "$ROLE_MCP" 3008 29 \
  "AIS_TABLE=$TABLE_ACCOUNTS,AIS_UPLOADS_BUCKET=$BUCKET_UPLOADS,AIS_SSM_PREFIX=$SSM_PREFIX,AIS_AUTH_RUNTIME_PARAM=$SSM_AUTH_RUNTIME,AIS_AUTH_OAUTH_PARAM=$SSM_AUTH_OAUTH,AIS_MCP_RESOURCE=$RESOURCE"
change "at most 10 bot requests at once" aws lambda put-function-concurrency --region "$REGION" \
  --function-name "$FUNCTION_MCP" --reserved-concurrent-executions 10

# ---- its routes ----
step "routes on $API_NAME"
api_id=$(read_or_empty aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$API_NAME'].ApiId | [0]" --output text)
[[ -n $api_id ]] || die "no $API_NAME yet. Run 06-api.sh first."
fn_arn="arn:aws:lambda:$REGION:$ACCOUNT_ID:function:$FUNCTION_MCP"
integration() {
  read_or_empty aws apigatewayv2 get-integrations --region "$REGION" --api-id "$api_id" \
    --query "Items[?IntegrationUri=='$fn_arn'].IntegrationId | [0]" --output text
}
integ=$(integration)
if [[ -n $integ ]]; then ok "integration $integ"; else
  change "integrate $FUNCTION_MCP (payload 2.0)" aws apigatewayv2 create-integration --region "$REGION" \
    --api-id "$api_id" --integration-type AWS_PROXY --integration-uri "$fn_arn" --payload-format-version 2.0
  integ=$(integration)
fi
lambda_policy=$(read_or_empty aws lambda get-policy --region "$REGION" --function-name "$FUNCTION_MCP" --query Policy --output text)
if [[ $lambda_policy == *ais-mcp-invoke* ]]; then ok "permission"; else
  change "allow $api_id to invoke it" aws lambda add-permission --region "$REGION" --function-name "$FUNCTION_MCP" \
    --statement-id ais-mcp-invoke --action lambda:InvokeFunction --principal apigateway.amazonaws.com \
    --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$api_id/*/*"
fi
routes=$(aws apigatewayv2 get-routes --region "$REGION" --api-id "$api_id" --query "Items[].[RouteKey]" --output text)
for key in "POST /mcp" "GET /mcp" "DELETE /mcp" "GET /.well-known/oauth-protected-resource/mcp" \
    "GET /.well-known/oauth-protected-resource"; do
  if grep -Fxq -- "$key" <<<"${routes//$'\r'/}"; then ok "route $key"; else
    change "route $key (open: the function checks the bot's token)" aws apigatewayv2 create-route --region "$REGION" \
      --api-id "$api_id" --route-key "$key" --target "integrations/$integ"
  fi
done

# ---- where a bot reads how to sign in ----
readonly WELL_KNOWN="/.well-known/oauth-authorization-server/*"
step "path $WELL_KNOWN on $CDN_APP"
dist=$(read_or_empty aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='$CDN_APP'].Id | [0]" --output text)
[[ -n $dist ]] || die "no $CDN_APP yet. Run 10-cdn.sh first."
if [[ $(aws cloudfront get-distribution-config --id "$dist" \
    --query "length(DistributionConfig.CacheBehaviors.Items[?PathPattern=='$WELL_KNOWN'])" --output text) == 1 ]]; then
  ok "present"
elif (( PLAN )); then
  change "send it to the sign-in API, as /auth/* goes; everything else unchanged" true
else
  # The whole configuration goes back with one path added. It holds the origin secret, so it is never printed.
  full=$(aws cloudfront get-distribution-config --id "$dist" --output json)
  etag=$(python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ETag"])' <<<"$full")
  config=$(PATTERN="$WELL_KNOWN" python3 -I -c '
import copy, json, os, sys
c = json.load(sys.stdin)["DistributionConfig"]
b = c["CacheBehaviors"]
auth = [x for x in b["Items"] if x["PathPattern"] == "/auth/*"]
assert len(auth) == 1, "no /auth/* path"
new = copy.deepcopy(auth[0])
new["PathPattern"] = os.environ["PATTERN"]
b["Items"].append(new)
b["Quantity"] = len(b["Items"])
print(json.dumps(c, separators=(",", ":")))' <<<"$full") || die "could not add the path"
  change "send it to the sign-in API, as /auth/* goes; everything else unchanged" aws cloudfront update-distribution \
    --id "$dist" --if-match "${etag//$'\r'/}" --distribution-config "$config"
  unset full config
fi

echo "   next: 08-auth-lambdas.sh --apply puts bot sign-in into the module, then 12-app.sh the approval screen."
