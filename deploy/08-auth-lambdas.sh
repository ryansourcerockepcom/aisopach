#!/usr/bin/env bash
# 8. The sign-in module's three functions and what wires them, after 07-auth-stack.sh. Fifth Meridian's
# 05d-shared-auth-lambdas.sh, renamed, without the staff, migration and audit-bridge functions AIsopach has no use for.
#
#   ais-auth-Api, ais-auth-Triggers, ais-auth-OriginAuthorizer  his binaries (CodeBuild's out/<fn>/bootstrap.zip), each
#       repacked here with config/auth.json (SSM /ais/auth/runtime-config) and config/jwks.json (the pool's keys), as
#       his artifacts.py does. arm64, provided.al2023, no environment variables, its own role and log group.
#   The pool's Define, Create and Verify challenge, Post Authentication and Pre Token Generation (V2) triggers go to
#       ais-auth-Triggers, and only that pool may invoke it.
#   ais-auth-Http  his HTTP API: execute-api endpoint off, $default stage throttled to 5/s bursts of 10, ANY and OPTIONS
#       /auth/{proxy+} to ais-auth-Api behind his origin authorizer (header x-auth-origin = ais-auth-OriginSecret). It
#       answers only through CloudFront's /auth/* behaviour on app.aisopach.com (the CDN script, still to come).
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

readonly ZIP_DIR="$HERE/../out"
readonly RATE=5 BURST=10
read -r -a FUNCTIONS <<<"$AUTH_FUNCTIONS"

arn_lambda() { printf 'arn:aws:lambda:%s:%s:function:%s' "$REGION" "$ACCOUNT_ID" "$1"; }
arn_table() { printf 'arn:aws:dynamodb:%s:%s:table/%s' "$REGION" "$ACCOUNT_ID" "$1"; }

# ---- what 07 made ----
step "the stack 07 made"
POOL_ID=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
  --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
STORE_ID=""
for id in $(read_or_empty aws verifiedpermissions list-policy-stores --region "$REGION" \
    --query 'policyStores[].policyStoreId' --output text); do
  [[ $(aws verifiedpermissions get-policy-store --region "$REGION" --policy-store-id "$id" --query description \
    --output text) == "$AUTH_POLICY_STORE" ]] && STORE_ID=$id
done
SECRET_ARN=$(read_or_empty aws secretsmanager describe-secret --region "$REGION" --secret-id "$AUTH_ORIGIN_SECRET" \
  --query ARN --output text)
RUNTIME=$(read_or_empty aws ssm get-parameter --region "$REGION" --name "$SSM_AUTH_RUNTIME" --query Parameter.Value \
  --output text)
# Bot sign-in, once 16-mcp.sh has made its key and configuration; without it the module has no OAuth routes at all.
OAUTH=$(read_or_empty aws ssm get-parameter --region "$REGION" --name "$SSM_AUTH_OAUTH" --query Parameter.Value \
  --output text)
OAUTH_KEY=""
if [[ -n $OAUTH && -n $RUNTIME ]]; then
  OAUTH_KEY=$(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])["signingKeyArn"])' "$OAUTH")
  OAUTH_KEY=${OAUTH_KEY//$'\r'/}
  RUNTIME=$(python3 -I -c 'import json,sys; c=json.loads(sys.argv[1]); c["oauth"]=json.loads(sys.argv[2]); print(json.dumps(c,separators=(",",":")))' \
    "$RUNTIME" "$OAUTH")
  ok "bot sign-in is configured"
fi
if [[ -z $POOL_ID || -z $STORE_ID || -z $SECRET_ARN || -z $RUNTIME ]]; then
  (( PLAN )) || die "07-auth-stack.sh hasn't made the stack yet (pool, store, secret, configuration). Run it first."
  echo "   note: 07 hasn't made the stack yet; the roles below name what it will make"
fi
POOL_ARN="arn:aws:cognito-idp:$REGION:$ACCOUNT_ID:userpool/${POOL_ID:-planned}"
STORE_ARN="arn:aws:verifiedpermissions::$ACCOUNT_ID:policy-store/${STORE_ID:-planned}"
SECRET_RES=${SECRET_ARN:-arn:aws:secretsmanager:$REGION:$ACCOUNT_ID:secret:$AUTH_ORIGIN_SECRET-*}
USERS=$(arn_table "$TABLE_AUTH")
SES_ARN="arn:aws:ses:$SES_REGION:$ACCOUNT_ID:identity/${SENDER_ADDRESS#*@}"

# policy_for FN: his release.py grants, on our names.
policy_for() {
  local fn=$1 s=()
  s+=("{\"Effect\":\"Allow\",\"Action\":[\"logs:CreateLogStream\",\"logs:PutLogEvents\"],\"Resource\":\"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/lambda/$fn:*\"}")
  s+=("{\"Effect\":\"Allow\",\"Action\":\"secretsmanager:GetSecretValue\",\"Resource\":\"$SECRET_RES\"}")
  local rw='"dynamodb:GetItem","dynamodb:PutItem","dynamodb:UpdateItem","dynamodb:DeleteItem","dynamodb:Query","dynamodb:Scan","dynamodb:ConditionCheckItem"'
  local ses="{\"Effect\":\"Allow\",\"Action\":\"ses:SendEmail\",\"Resource\":\"$SES_ARN\",\"Condition\":{\"StringEquals\":{\"ses:FromAddress\":\"$SENDER_ADDRESS\"}}}"
  # The stake probe reads one key and asks for TenantId alone (workspace_store.rs has_stake), never the licence.
  # dynamodb:Attributes must also name the table's sort key (Key), or AWS denies the read: without it a first passkey
  # added from an e-mailed-code session failed with "Failed to process authentication" (2026-12-21).
  local stake
  stake="{\"Effect\":\"Allow\",\"Action\":\"dynamodb:GetItem\",\"Resource\":\"$(arn_table "$TABLE_ACCOUNTS")\",\"Condition\":{\"ForAllValues:StringEquals\":{\"dynamodb:Attributes\":[\"TenantId\",\"Key\"]}}}"
  case $fn in
    ais-auth-Api)
      s+=("{\"Effect\":\"Allow\",\"Action\":[$rw],\"Resource\":[\"$USERS\",\"$USERS/index/*\"]}")
      s+=("{\"Effect\":\"Allow\",\"Action\":\"dynamodb:PutItem\",\"Resource\":\"$(arn_table "$TABLE_AUTH_AUDIT")\"}")
      s+=("{\"Effect\":\"Allow\",\"Action\":[\"dynamodb:PutItem\",\"dynamodb:DeleteItem\"],\"Resource\":\"$(arn_table "$TABLE_AUTH_EXCHANGE")\"}")
      s+=("{\"Effect\":\"Allow\",\"Action\":\"dynamodb:GetItem\",\"Resource\":\"$(arn_table "$TABLE_AUTH_DIRECTORY")\"}")
      s+=("$stake")
      s+=("{\"Effect\":\"Allow\",\"Action\":[\"cognito-idp:ListUsers\",\"cognito-idp:AdminCreateUser\",\"cognito-idp:AdminGetUser\",\"cognito-idp:AdminUpdateUserAttributes\",\"cognito-idp:AdminSetUserPassword\",\"cognito-idp:AdminUserGlobalSignOut\"],\"Resource\":\"$POOL_ARN\"}")
      s+=("{\"Effect\":\"Allow\",\"Action\":\"verifiedpermissions:IsAuthorized\",\"Resource\":\"$STORE_ARN\"}")
      s+=("$ses")
      if [[ -n $OAUTH_KEY ]]; then
        s+=("{\"Effect\":\"Allow\",\"Action\":\"dynamodb:GetItem\",\"Resource\":\"$(arn_table "$TABLE_AUTH_EXCHANGE")\"}")
        s+=("{\"Effect\":\"Allow\",\"Action\":[\"kms:Sign\",\"kms:GetPublicKey\"],\"Resource\":\"$OAUTH_KEY\"}")
      fi
      ;;
    ais-auth-Triggers)
      s+=("{\"Effect\":\"Allow\",\"Action\":[$rw],\"Resource\":[\"$USERS\",\"$USERS/index/*\"]}")
      s+=("{\"Effect\":\"Allow\",\"Action\":\"dynamodb:PutItem\",\"Resource\":\"$(arn_table "$TABLE_AUTH_AUDIT")\"}")
      s+=("$stake")
      s+=("$ses")
      ;;
    ais-auth-OriginAuthorizer) ;;
    *) die "no policy for $fn" ;;
  esac
  printf '{"Version":"2012-10-17","Statement":[%s]}' "$(IFS=,; echo "${s[*]}")"
}

# ---- his zips, with their configuration ----
# repack FN: CodeBuild's bootstrap plus config/auth.json and config/jwks.json, with fixed times, modes and order, so the
# same inputs make the same zip.
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
repack() {
  local fn=$1 dir="$SCRATCH/$1" jwks
  mkdir -p "$dir/config"
  python3 -I -c 'import sys,zipfile; open(sys.argv[2],"wb").write(zipfile.ZipFile(sys.argv[1]).read("bootstrap"))' \
    "$ZIP_DIR/$fn/bootstrap.zip" "$dir/bootstrap"
  printf '%s' "$RUNTIME" >"$dir/config/auth.json"
  jwks=$(curl -fsS --max-time 10 "https://cognito-idp.$REGION.amazonaws.com/$POOL_ID/.well-known/jwks.json") ||
    die "could not read $AUTH_POOL's keys"
  [[ $jwks == *'"keys"'* ]] || die "$AUTH_POOL's key set is empty"
  printf '%s' "$jwks" >"$dir/config/jwks.json"
  python3 -I - "$dir" <<'PY' || die "could not pack $fn"
import sys, zipfile
d = sys.argv[1]
with zipfile.ZipFile(d + "/out.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for name, mode in (("bootstrap", 0o755), ("config/auth.json", 0o644), ("config/jwks.json", 0o644)):
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.external_attr = (0o100000 | mode) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        with open(d + "/" + name, "rb") as f:
            z.writestr(info, f.read())
PY
  printf '%s' "$dir/out.zip"
}

trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
for fn in "${FUNCTIONS[@]}"; do
  step "role ${fn}Role"
  if exists aws iam get-role --role-name "${fn}Role"; then ok "exists"; else
    change "create ${fn}Role" aws iam create-role --role-name "${fn}Role" --assume-role-policy-document "$trust" \
      --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
  fi
  change "set its inline policy" aws iam put-role-policy --role-name "${fn}Role" --policy-name "${fn}-Access" \
    --policy-document "$(policy_for "$fn")"
done
(( PLAN )) || sleep 10 # a new role takes a moment before Lambda accepts it

for fn in "${FUNCTIONS[@]}"; do
  step "function $fn"
  if [[ ! -f $ZIP_DIR/$fn/bootstrap.zip ]]; then
    echo "   not built yet (CodeBuild's out/$fn/bootstrap.zip). Nothing created."
    continue
  fi
  if [[ -z $RUNTIME || -z $POOL_ID ]]; then echo "   no configuration yet (07): packed once it exists"; continue; fi
  zip=$(repack "$fn")
  if ! exists aws logs describe-log-groups --region "$REGION" --log-group-name-prefix "/aws/lambda/$fn" ||
     [[ $(aws logs describe-log-groups --region "$REGION" --log-group-name-prefix "/aws/lambda/$fn" \
       --query "length(logGroups[?logGroupName=='/aws/lambda/$fn'])" --output text) != 1 ]]; then
    change "create log group /aws/lambda/$fn ($LOG_RETENTION_DAYS days)" aws logs create-log-group --region "$REGION" \
      --log-group-name "/aws/lambda/$fn" --tags "$TAG_KEY=$TAG_VALUE"
  fi
  change "retention $LOG_RETENTION_DAYS days" aws logs put-retention-policy --region "$REGION" \
    --log-group-name "/aws/lambda/$fn" --retention-in-days "$LOG_RETENTION_DAYS"
  if exists aws lambda get-function --region "$REGION" --function-name "$fn"; then
    change "update its code (bootstrap + config)" aws lambda update-function-code --region "$REGION" \
      --function-name "$fn" --zip-file "fileb://$zip" --architectures arm64
  else
    change "create it (provided.al2023, arm64, 512 MB, 30 s)" aws lambda create-function --region "$REGION" \
      --function-name "$fn" --runtime provided.al2023 --architectures arm64 --handler bootstrap \
      --role "arn:aws:iam::$ACCOUNT_ID:role/${fn}Role" --zip-file "fileb://$zip" --memory-size 512 --timeout 30 \
      --tags "$TAG_KEY=$TAG_VALUE"
  fi
done

# allow FN SID PRINCIPAL SOURCE_ARN: one resource-policy statement on a function.
allow() {
  local have
  have=$(read_or_empty aws lambda get-policy --region "$REGION" --function-name "$1" --query Policy --output text)
  if [[ $have == *"\"Sid\":\"$2\""* ]]; then ok "permission $2"; return; fi
  change "let $3 invoke $1 ($2)" aws lambda add-permission --region "$REGION" --function-name "$1" \
    --statement-id "$2" --action lambda:InvokeFunction --principal "$3" --source-arn "$4"
}
deployed() { exists aws lambda get-function --region "$REGION" --function-name "$1"; }

# ---- the pool's triggers ----
if [[ -n $POOL_ID ]] && deployed ais-auth-Triggers; then
  step "triggers of $AUTH_POOL"
  t=$(arn_lambda ais-auth-Triggers)
  allow ais-auth-Triggers PoolTriggers cognito-idp.amazonaws.com "$POOL_ARN"
  have=$(aws cognito-idp describe-user-pool --region "$REGION" --user-pool-id "$POOL_ID" \
    --query 'UserPool.LambdaConfig.[DefineAuthChallenge, CreateAuthChallenge, VerifyAuthChallengeResponse, PostAuthentication, PreTokenGenerationConfig.LambdaArn, PreTokenGenerationConfig.LambdaVersion]' \
    --output text)
  if [[ $have == "$t"$'\t'"$t"$'\t'"$t"$'\t'"$t"$'\t'"$t"$'\tV2_0' ]]; then ok "five triggers -> ais-auth-Triggers"; else
    # update-user-pool resets what it isn't given, so the pool's own settings go with it.
    change "bind $AUTH_POOL's triggers to ais-auth-Triggers" aws cognito-idp update-user-pool --region "$REGION" \
      --user-pool-id "$POOL_ID" --admin-create-user-config AllowAdminCreateUserOnly=true --mfa-configuration OFF \
      --deletion-protection ACTIVE --account-recovery-setting "RecoveryMechanisms=[{Priority=1,Name=admin_only}]" \
      --user-pool-tags "$TAG_KEY=$TAG_VALUE" \
      --lambda-config "DefineAuthChallenge=$t,CreateAuthChallenge=$t,VerifyAuthChallengeResponse=$t,PostAuthentication=$t,PreTokenGenerationConfig={LambdaArn=$t,LambdaVersion=V2_0}"
  fi
fi

# ---- his API ----
if deployed ais-auth-Api && deployed ais-auth-OriginAuthorizer; then
  step "API $AUTH_API_NAME"
  api_id=$(read_or_empty aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$AUTH_API_NAME'].ApiId" \
    --output text)
  [[ $api_id != *$'\t'* ]] || die "two APIs are named $AUTH_API_NAME. Fix by hand."
  if [[ -z $api_id ]]; then
    change "create $AUTH_API_NAME (execute-api endpoint off)" aws apigatewayv2 create-api --region "$REGION" \
      --name "$AUTH_API_NAME" --protocol-type HTTP --disable-execute-api-endpoint --tags "$TAG_KEY=$TAG_VALUE"
    (( PLAN )) && { echo "   (the rest needs the API's id; run again after --apply, then 07 again to name it)"; exit 0; }
    api_id=$(aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$AUTH_API_NAME'].ApiId" --output text)
    # shellcheck disable=SC2016 # the stage really is called $default
    change "its \$default stage (auto-deploy)" aws apigatewayv2 create-stage --region "$REGION" --api-id "$api_id" \
      --stage-name '$default' --auto-deploy
  else
    ok "$api_id"
  fi
  # shellcheck disable=SC2016 # the stage really is called $default
  have=$(aws apigatewayv2 get-stage --region "$REGION" --api-id "$api_id" --stage-name '$default' \
    --query '[DefaultRouteSettings.ThrottlingRateLimit, DefaultRouteSettings.ThrottlingBurstLimit]' --output text)
  if [[ $have == "$RATE.0"$'\t'"$BURST" ]]; then ok "throttled $RATE/s burst $BURST"; else
    # shellcheck disable=SC2016 # the stage really is called $default
    change "throttle \$default to $RATE/s burst $BURST" aws apigatewayv2 update-stage --region "$REGION" \
      --api-id "$api_id" --stage-name '$default' \
      --default-route-settings "ThrottlingRateLimit=$RATE,ThrottlingBurstLimit=$BURST"
  fi
  api_fn=$(arn_lambda ais-auth-Api)
  integ=$(read_or_empty aws apigatewayv2 get-integrations --region "$REGION" --api-id "$api_id" \
    --query "Items[?IntegrationUri=='$api_fn'].IntegrationId | [0]" --output text)
  if [[ -z $integ ]]; then
    change "integrate ais-auth-Api (payload 2.0, 30 s)" aws apigatewayv2 create-integration --region "$REGION" \
      --api-id "$api_id" --integration-type AWS_PROXY --integration-uri "$api_fn" --payload-format-version 2.0 \
      --timeout-in-millis 30000
    integ=$(read_or_empty aws apigatewayv2 get-integrations --region "$REGION" --api-id "$api_id" \
      --query "Items[?IntegrationUri=='$api_fn'].IntegrationId | [0]" --output text)
  else ok "integration"; fi
  authz=$(read_or_empty aws apigatewayv2 get-authorizers --region "$REGION" --api-id "$api_id" \
    --query "Items[?Name=='AuthenticationOrigin'].AuthorizerId | [0]" --output text)
  if [[ -z $authz ]]; then
    # shellcheck disable=SC2016 # $request.header.* is API Gateway's, not Bash's
    change "origin authorizer (x-auth-origin, no caching) -> ais-auth-OriginAuthorizer" aws apigatewayv2 \
      create-authorizer --region "$REGION" --api-id "$api_id" --name AuthenticationOrigin --authorizer-type REQUEST \
      --authorizer-payload-format-version 2.0 --enable-simple-responses --authorizer-result-ttl-in-seconds 0 \
      --identity-source '$request.header.x-auth-origin' \
      --authorizer-uri "arn:aws:apigateway:$REGION:lambda:path/2015-03-31/functions/$(arn_lambda ais-auth-OriginAuthorizer)/invocations"
    authz=$(read_or_empty aws apigatewayv2 get-authorizers --region "$REGION" --api-id "$api_id" \
      --query "Items[?Name=='AuthenticationOrigin'].AuthorizerId | [0]" --output text)
  else ok "origin authorizer"; fi
  routes=$(read_or_empty aws apigatewayv2 get-routes --region "$REGION" --api-id "$api_id" \
    --query 'Items[].RouteKey' --output text)
  keys=('ANY /auth/{proxy+}' 'OPTIONS /auth/{proxy+}')
  # Where a bot reads how to sign in (RFC 8414 puts it outside /auth/).
  [[ -n $OAUTH ]] && keys+=('GET /.well-known/oauth-authorization-server/auth/oauth')
  for key in "${keys[@]}"; do
    if grep -qF -- "$key" <<<"$routes"; then ok "route $key"
    elif [[ $key == OPTIONS* ]]; then
      change "route $key (no authorizer, as his routes.py)" aws apigatewayv2 create-route --region "$REGION" \
        --api-id "$api_id" --route-key "$key" --target "integrations/$integ" --authorization-type NONE
    else
      change "route $key behind the origin authorizer" aws apigatewayv2 create-route --region "$REGION" \
        --api-id "$api_id" --route-key "$key" --target "integrations/$integ" --authorization-type CUSTOM \
        --authorizer-id "$authz"
    fi
  done
  allow ais-auth-Api AuthenticationHttp apigateway.amazonaws.com "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$api_id/*/*/auth/*"
  [[ -n $OAUTH ]] && allow ais-auth-Api AuthenticationOAuthMetadata apigateway.amazonaws.com \
    "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$api_id/*/*/.well-known/oauth-authorization-server/auth/oauth"
  allow ais-auth-OriginAuthorizer AuthenticationOrigin apigateway.amazonaws.com \
    "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$api_id/authorizers/$authz"
fi
