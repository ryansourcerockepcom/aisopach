#!/usr/bin/env bash
# 7. The shared sign-in module's stack (Christian Lehinger's Authentication module, services/lambdas/shared-auth; Ryan
# confirmed its licence covers AIsopach, docs/forecast/DECISIONS.md). Fifth Meridian's 05c-shared-auth-stack.sh, renamed
# and cut to what a new product needs: there is no live pool to stand beside, no staff gate and no audit-chain bridge.
#
# What it makes:
#   - tables ais-auth-Users (pk/sk, email-index and credentialId-index projecting all, TTL on ttl), ais-auth-Exchange
#     (code, TTL on ttl), ais-auth-LoginAudit (pk/sk, kept forever) and ais-auth-ClientDirectory (clientId);
#   - the pool ais-auth-UserPool as his deployer plans it: opaque UUID usernames with the e-mail as alias,
#     admin-create-only (his sign-up route creates the user, never Cognito's own), deletion protection, no MFA (his
#     passkeys and e-mail codes are the factors), Essentials tier; its client ais-auth-App (custom auth and refresh
#     only, no secret, lifetimes from shared-auth/settings.json);
#   - the policy store ais-auth-PolicyStore (STRICT, deletion protection) with his schema and the policies in
#     deploy/shared-auth/;
#   - the secret ais-auth-OriginSecret (random once, never printed), which CloudFront sends as x-auth-origin;
#   - the company AIsopachUsers in ais-auth-ClientDirectory, which self sign-up joins (with the one role Basic);
#   - the topic ais-ops-Alarms and an alarm on his EMF WriteFailed metric (a lost sign-in row is seen the same day);
#   - SSM /ais/auth/runtime-config: his runtime configuration, which 08-auth-lambdas.sh bakes into his zips.
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

readonly SETTINGS_FILE="$HERE/../services/lambdas/shared-auth/settings.json"
readonly STORE_DIR="$HERE/shared-auth"
[[ -f $SETTINGS_FILE ]] || die "no services/lambdas/shared-auth/settings.json"
command -v python3 >/dev/null || die "python3 is needed to read settings.json and write the configuration"

setting() { python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1]))[sys.argv[2]]; assert isinstance(v,int); print(v)' \
  "$SETTINGS_FILE" "$1" || die "settings.json has no number $1"; }
ACCESS_MINUTES=$(setting accessTokenMinutes)
ID_MINUTES=$(setting idTokenMinutes)
REFRESH_HOURS=$(setting refreshTokenHours)
CODE_MINUTES=$(setting codeMinutes)
case $AUTH_SELF_SIGNUP in on|off) ;; *) die "AUTH_SELF_SIGNUP is '$AUTH_SELF_SIGNUP': on or off (names.env)" ;; esac

# ---- tables ----
ensure_ttl() {
  local name=$1 have
  have=$(read_or_empty aws dynamodb describe-time-to-live --region "$REGION" --table-name "$name" \
    --query 'TimeToLiveDescription.[TimeToLiveStatus,AttributeName]' --output text)
  if [[ $have == ENABLED*ttl || $have == ENABLING*ttl ]]; then ok "TTL on ttl"; else
    change "TTL on $name.ttl" aws dynamodb update-time-to-live --region "$REGION" --table-name "$name" \
      --time-to-live-specification Enabled=true,AttributeName=ttl
  fi
}
ensure_auth_table "$TABLE_AUTH" pk sk "$INDEX_AUTH_EMAIL:email:sk" "$INDEX_AUTH_CREDENTIAL:credentialId"
ensure_ttl "$TABLE_AUTH"
ensure_auth_table "$TABLE_AUTH_EXCHANGE" code ""
ensure_ttl "$TABLE_AUTH_EXCHANGE"
ensure_auth_table "$TABLE_AUTH_AUDIT" pk sk
ensure_auth_table "$TABLE_AUTH_DIRECTORY" clientId ""

step "company $AUTH_SIGNUP_COMPANY in $TABLE_AUTH_DIRECTORY"
have=$(read_or_empty aws dynamodb get-item --region "$REGION" --table-name "$TABLE_AUTH_DIRECTORY" \
  --key "{\"clientId\":{\"S\":\"$AUTH_SIGNUP_COMPANY\"}}" --consistent-read --query Item.clientId.S --output text)
if [[ $have == "$AUTH_SIGNUP_COMPANY" ]]; then ok "present"; else
  change "add $AUTH_SIGNUP_COMPANY (AIsopach Forecast users), only if absent" \
    aws dynamodb put-item --region "$REGION" --table-name "$TABLE_AUTH_DIRECTORY" \
      --item "{\"clientId\":{\"S\":\"$AUTH_SIGNUP_COMPANY\"},\"businessName\":{\"S\":\"AIsopach Forecast users\"}}" \
      --condition-expression "attribute_not_exists(clientId)"
fi

# ---- the pool and its client ----
step "user pool $AUTH_POOL"
POOL_ID=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
  --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
[[ $POOL_ID != *$'\t'* ]] || die "two pools are named $AUTH_POOL. Fix by hand."
if [[ -z $POOL_ID ]]; then
  change "create $AUTH_POOL (UUID usernames, e-mail alias, admin-create-only, deletion protection, no MFA, Essentials)" \
    aws cognito-idp create-user-pool --region "$REGION" --pool-name "$AUTH_POOL" \
      --alias-attributes email --username-configuration CaseSensitive=true \
      --admin-create-user-config AllowAdminCreateUserOnly=true \
      --schema "Name=email,AttributeDataType=String,Mutable=true,Required=false" \
      --mfa-configuration OFF --deletion-protection ACTIVE --user-pool-tier ESSENTIALS \
      --account-recovery-setting "RecoveryMechanisms=[{Priority=1,Name=admin_only}]" \
      --user-pool-tags "$TAG_KEY=$TAG_VALUE"
  POOL_ID=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
    --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
  POOL_ID=${POOL_ID:-$(planned_id pool)}
else
  # shellcheck disable=SC2016 # JMESPath literals use backticks
  have=$(aws cognito-idp describe-user-pool --region "$REGION" --user-pool-id "$POOL_ID" \
    --query 'UserPool.[DeletionProtection, join(`,`, AliasAttributes), AdminCreateUserConfig.AllowAdminCreateUserOnly, MfaConfiguration]' \
    --output text)
  [[ $have == $'ACTIVE\temail\tTrue\tOFF' ]] || die "$AUTH_POOL differs from the plan ($have). Fix by hand; this never loosens a pool."
  ok "$POOL_ID"
fi

step "app client $AUTH_CLIENT"
CLIENT_ID=""
is_planned "$POOL_ID" || CLIENT_ID=$(read_or_empty aws cognito-idp list-user-pool-clients --region "$REGION" \
  --user-pool-id "$POOL_ID" --max-results 60 --query "UserPoolClients[?ClientName=='$AUTH_CLIENT'].ClientId" --output text)
# shellcheck disable=SC2054 # the commas belong to one CLI value
client_args=(--explicit-auth-flows ALLOW_CUSTOM_AUTH ALLOW_REFRESH_TOKEN_AUTH
  --prevent-user-existence-errors ENABLED --enable-token-revocation
  --auth-session-validity "$CODE_MINUTES" --access-token-validity "$ACCESS_MINUTES" --id-token-validity "$ID_MINUTES"
  --refresh-token-validity "$REFRESH_HOURS"
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=hours
  --read-attributes email email_verified)
if [[ -z $CLIENT_ID ]]; then
  change "create $AUTH_CLIENT (custom auth and refresh, no secret; $ACCESS_MINUTES/$ID_MINUTES min tokens, $REFRESH_HOURS h refresh)" \
    aws cognito-idp create-user-pool-client --region "$REGION" --user-pool-id "$POOL_ID" \
      --client-name "$AUTH_CLIENT" --no-generate-secret "${client_args[@]}"
  is_planned "$POOL_ID" || CLIENT_ID=$(read_or_empty aws cognito-idp list-user-pool-clients --region "$REGION" \
    --user-pool-id "$POOL_ID" --max-results 60 --query "UserPoolClients[?ClientName=='$AUTH_CLIENT'].ClientId" --output text)
  CLIENT_ID=${CLIENT_ID:-$(planned_id client)}
else
  have=$(aws cognito-idp describe-user-pool-client --region "$REGION" --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" \
    --query 'UserPoolClient.[AccessTokenValidity, IdTokenValidity, RefreshTokenValidity, AuthSessionValidity]' --output text)
  if [[ $have == "$ACCESS_MINUTES"$'\t'"$ID_MINUTES"$'\t'"$REFRESH_HOURS"$'\t'"$CODE_MINUTES" ]]; then ok "$CLIENT_ID"; else
    change "update $AUTH_CLIENT's lifetimes (now $have)" aws cognito-idp update-user-pool-client --region "$REGION" \
      --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" --client-name "$AUTH_CLIENT" "${client_args[@]}"
  fi
fi

# ---- the policy store ----
step "policy store $AUTH_POLICY_STORE"
STORE_ID=""
for id in $(read_or_empty aws verifiedpermissions list-policy-stores --region "$REGION" \
    --query 'policyStores[].policyStoreId' --output text); do
  desc=$(aws verifiedpermissions get-policy-store --region "$REGION" --policy-store-id "$id" --query description --output text)
  [[ $desc == "$AUTH_POLICY_STORE" ]] && STORE_ID+="${STORE_ID:+ }$id"
done
[[ $STORE_ID != *' '* ]] || die "two policy stores are described $AUTH_POLICY_STORE. Fix by hand."
if [[ -z $STORE_ID ]]; then
  change "create $AUTH_POLICY_STORE (STRICT, deletion protection)" aws verifiedpermissions create-policy-store \
    --region "$REGION" --validation-settings mode=STRICT --description "$AUTH_POLICY_STORE" --deletion-protection ENABLED
  STORE_ID=$(planned_id store)
  (( PLAN )) || for id in $(aws verifiedpermissions list-policy-stores --region "$REGION" \
      --query 'policyStores[].policyStoreId' --output text); do
    [[ $(aws verifiedpermissions get-policy-store --region "$REGION" --policy-store-id "$id" --query description \
      --output text) == "$AUTH_POLICY_STORE" ]] && STORE_ID=$id
  done
else
  ok "$STORE_ID"
fi

json_compact() { python3 -I -c 'import json,sys; print(json.dumps(json.load(sys.stdin), separators=(",",":"), sort_keys=True))'; }
json_string() { python3 -I -c 'import json,sys; print(json.dumps(sys.stdin.read()))'; }
schema=$(json_compact <"$STORE_DIR/schema.json")
if is_planned "$STORE_ID"; then
  change "put his schema (deploy/shared-auth/schema.json)" true
else
  have=$(read_or_empty aws verifiedpermissions get-schema --region "$REGION" --policy-store-id "$STORE_ID" \
    --query schema --output text)
  if [[ -n $have && $(json_compact <<<"$have") == "$schema" ]]; then ok "schema"; else
    change "put his schema (deploy/shared-auth/schema.json)" aws verifiedpermissions put-schema --region "$REGION" \
      --policy-store-id "$STORE_ID" --definition "{\"cedarJson\":$(json_string <<<"$schema")}"
  fi
fi

# One static policy per deploy/shared-auth/*.cedar, found by its description (the file name).
for file in "$STORE_DIR"/*.cedar; do
  name=$(basename "$file" .cedar)
  text=$(grep -v '^//' "$file")
  definition="{\"static\":{\"description\":\"$name\",\"statement\":$(json_string <<<"$text")}}"
  if is_planned "$STORE_ID"; then change "create policy $name" true; continue; fi
  id=$(read_or_empty aws verifiedpermissions list-policies --region "$REGION" --policy-store-id "$STORE_ID" \
    --query "policies[?definition.static.description=='$name'].policyId" --output text)
  if [[ -z $id ]]; then
    change "create policy $name" aws verifiedpermissions create-policy --region "$REGION" \
      --policy-store-id "$STORE_ID" --definition "$definition"
  else
    have=$(aws verifiedpermissions get-policy --region "$REGION" --policy-store-id "$STORE_ID" --policy-id "$id" \
      --query definition.static.statement --output text)
    if [[ $(tr -d ' \t\r\n' <<<"$have") == "$(tr -d ' \t\r\n' <<<"$text")" ]]; then ok "policy $name"; else
      change "update policy $name" aws verifiedpermissions update-policy --region "$REGION" \
        --policy-store-id "$STORE_ID" --policy-id "$id" --definition "$definition"
    fi
  fi
done

# ---- the origin secret ----
step "secret $AUTH_ORIGIN_SECRET"
SECRET_ARN=$(read_or_empty aws secretsmanager describe-secret --region "$REGION" --secret-id "$AUTH_ORIGIN_SECRET" \
  --query ARN --output text)
if [[ -n $SECRET_ARN ]]; then ok "present (never printed)"; else
  change "create $AUTH_ORIGIN_SECRET with a random value (never printed)" aws secretsmanager create-secret \
    --region "$REGION" --name "$AUTH_ORIGIN_SECRET" \
    --secret-string "$(python3 -I -c 'import secrets; print(secrets.token_urlsafe(32))')" \
    --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
  SECRET_ARN=$(read_or_empty aws secretsmanager describe-secret --region "$REGION" --secret-id "$AUTH_ORIGIN_SECRET" \
    --query ARN --output text)
  SECRET_ARN=${SECRET_ARN:-arn:aws:secretsmanager:$REGION:$ACCOUNT_ID:secret:$AUTH_ORIGIN_SECRET-planned}
fi

# ---- alarms ----
step "topic $OPS_ALARMS_TOPIC and the sign-in alarm"
TOPIC_ARN="arn:aws:sns:$REGION:$ACCOUNT_ID:$OPS_ALARMS_TOPIC"
if exists aws sns get-topic-attributes --region "$REGION" --topic-arn "$TOPIC_ARN"; then ok "topic"; else
  change "create topic $OPS_ALARMS_TOPIC (Ryan subscribes his address himself)" aws sns create-topic \
    --region "$REGION" --name "$OPS_ALARMS_TOPIC" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi
if [[ $(read_or_empty aws cloudwatch describe-alarms --region "$REGION" --alarm-names ais-auth-LoginAuditWriteFailed \
    --query 'MetricAlarms[0].AlarmActions[0]' --output text) == "$TOPIC_ARN" ]]; then ok "alarm"; else
  change "alarm ais-auth-LoginAuditWriteFailed -> $OPS_ALARMS_TOPIC" aws cloudwatch put-metric-alarm \
    --region "$REGION" --alarm-name ais-auth-LoginAuditWriteFailed \
    --alarm-description "the sign-in module could not write a sign-in row" --treat-missing-data notBreaching \
    --alarm-actions "$TOPIC_ARN" --namespace "$AUTH_AUDIT_NAMESPACE" --metric-name WriteFailed --statistic Sum \
    --period 300 --evaluation-periods 1 --threshold 0 --comparison-operator GreaterThanThreshold
fi

# ---- his runtime configuration ----
step "parameter $SSM_AUTH_RUNTIME"
if is_planned "$POOL_ID" || is_planned "$CLIENT_ID" || is_planned "$STORE_ID"; then
  change "write $SSM_AUTH_RUNTIME once the pool, client and store exist" true
  exit 0
fi
API_ID=$(read_or_empty aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$AUTH_API_NAME'].ApiId" \
  --output text)
# The stake probe: a person with a paid licence of their own has something to lose, so a passkey added from a session
# that proves little waits youngPasskeyHours before it can remove another (his step-up, NOTICE.md item 3).
runtime=$(python3 -I - "$SETTINGS_FILE" <<PY
import json, sys
settings = json.load(open(sys.argv[1]))
app = {
  "id": "$AUTH_APP_ID", "name": "AIsopach Forecast", "clientId": "$CLIENT_ID", "vendor": "$AUTH_APP_ID",
  "rpName": "AIsopach Forecast", "senderIdentity": "$SENDER_ADDRESS",
  "loginBranding": {"displayName": "AIsopach Forecast", "logoUrl": None, "badgeLight": None, "badgeDark": None,
                    "primaryColor": "#0a1416", "termsUrl": None},
  "rpId": "aisopach.com", "origins": ["https://$APP_DOMAIN"], "callbackUrls": ["https://$APP_DOMAIN/auth/callback"],
  "policyStoreId": "$STORE_ID", "appRoles": ["Admin"], "clientRoles": ["Admin", "Basic"], "clientManagerRoles": [],
  "managedClientApplications": [], "clientDirectoryConditions": [],
}
if "$AUTH_SELF_SIGNUP" == "on":
    app["selfSignup"] = {"clientId": "$AUTH_SIGNUP_COMPANY", "roles": ["Basic"]}
print(json.dumps({
  "region": "$REGION", "poolId": "$POOL_ID", "userTable": "$TABLE_AUTH", "exchangeTable": "$TABLE_AUTH_EXCHANGE",
  "auditTable": "$TABLE_AUTH_AUDIT", "auditMetricNamespace": "$AUTH_AUDIT_NAMESPACE",
  "jwksPath": "/var/task/config/jwks.json",
  "clientDirectory": {"tableName": "$TABLE_AUTH_DIRECTORY", "partitionKeyAttribute": "clientId",
                      "partitionKeyValueTemplate": "{id}", "sortKeyAttribute": None, "sortKeyValue": None,
                      "displayNamePath": "businessName"},
  "origin": {"region": "$REGION", "accountId": "$ACCOUNT_ID", "apiId": "${API_ID:-pending}",
             "originDomain": "$AUTH_ORIGIN_DOMAIN", "originSecretArn": "$SECRET_ARN"},
  "email": {"provider": "ses", "region": "$SES_REGION"},
  "applications": [app],
  "settings": settings,
  "stakeProbes": [{"table": "$TABLE_ACCOUNTS", "partitionKey": "TenantId", "sortKey": "Key", "sortValue": "LICENCE"}],
}, separators=(",", ":")))
PY
)
ensure_param "$SSM_AUTH_RUNTIME" "$runtime"
[[ -n $API_ID ]] || echo "   note: no $AUTH_API_NAME yet: run 08-auth-lambdas.sh, then this script again to name it"
