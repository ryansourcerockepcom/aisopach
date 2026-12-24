#!/usr/bin/env bash
# 6. The HTTP API in front of ais-api: CORS for the app and the marketing page, a JWT authorizer on the
# shared sign-in's pool, the signed-in routes behind it, and two open routes: the Stripe webhook (checked by its
# signature in the function) and the marketing page's access request.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

# The marketing page calls one route, the open access request; every other route still needs the app's sign-in token.
origins="https://$APP_DOMAIN,$SITE_ORIGINS"
cors="AllowOrigins=$origins,AllowMethods=GET,POST,DELETE,AllowHeaders=authorization,content-type,MaxAge=3000"
step "API $API_NAME"
api_id=$(aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$API_NAME'].ApiId | [0]" --output text)
if [[ $api_id == None || -z $api_id ]]; then
  change "create $API_NAME (HTTP, CORS $origins)" aws apigatewayv2 create-api --region "$REGION" \
    --name "$API_NAME" --protocol-type HTTP --no-disable-execute-api-endpoint \
    --cors-configuration "$cors" \
    --tags "$TAG_KEY=$TAG_VALUE"
  (( PLAN )) && { echo "   (the rest needs the API's id; run again after --apply)"; exit 0; }
  api_id=$(aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$API_NAME'].ApiId | [0]" --output text)
else
  ok "id $api_id"
  have=$(aws apigatewayv2 get-api --region "$REGION" --api-id "$api_id" \
    --query "CorsConfiguration.[AllowOrigins,AllowMethods][]" --output text)
  missing=""
  for w in ${origins//,/ } GET POST DELETE; do
    tr -s '[:space:]' '\n' <<<"$have" | grep -Fxq -- "$w" || missing+=" $w"
  done
  if [[ -z $missing ]]; then ok "CORS allows the app and the marketing page"; else
    change "CORS: allow$missing" aws apigatewayv2 update-api --region "$REGION" --api-id "$api_id" \
      --cors-configuration "$cors"
  fi
fi

fn_arn="arn:aws:lambda:$REGION:$ACCOUNT_ID:function:$FUNCTION_API"
step "integration"
integ=$(aws apigatewayv2 get-integrations --region "$REGION" --api-id "$api_id" \
  --query "Items[?IntegrationUri=='$fn_arn'].IntegrationId | [0]" --output text)
if [[ $integ == None || -z $integ ]]; then
  change "integrate $FUNCTION_API (payload 2.0)" aws apigatewayv2 create-integration --region "$REGION" \
    --api-id "$api_id" --integration-type AWS_PROXY --integration-uri "$fn_arn" --payload-format-version 2.0
  integ=$(aws apigatewayv2 get-integrations --region "$REGION" --api-id "$api_id" \
    --query "Items[?IntegrationUri=='$fn_arn'].IntegrationId | [0]" --output text 2>/dev/null || true)
else ok "$integ"; fi

step "permission for API Gateway to call $FUNCTION_API"
lambda_policy=$(aws lambda get-policy --region "$REGION" --function-name "$FUNCTION_API" --query Policy --output text 2>/dev/null || true)
if [[ $lambda_policy == *ais-api-invoke* ]]; then ok "present"; else
  change "allow $api_id to invoke" aws lambda add-permission --region "$REGION" --function-name "$FUNCTION_API" \
    --statement-id ais-api-invoke --action lambda:InvokeFunction --principal apigateway.amazonaws.com \
    --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$api_id/*/*"
fi

ensure_route() {
  local key=$1 auth=${2:-}
  # One route key per line. The CLI pages get-routes (25 a page) and applies --query to each page, so a filter like
  # "[?RouteKey==...] | [0]" printed "None" for each page without it and reported a missing route as present.
  if [[ -n $api_id ]] && aws apigatewayv2 get-routes --region "$REGION" --api-id "$api_id" \
      --query "Items[].[RouteKey]" --output text | grep -Fxq -- "$key"; then
    ok "route $key"; return
  fi
  if [[ -n $auth ]]; then
    change "route $key (JWT)" aws apigatewayv2 create-route --region "$REGION" --api-id "$api_id" \
      --route-key "$key" --target "integrations/$integ" --authorization-type JWT --authorizer-id "$auth"
  else
    change "route $key (open)" aws apigatewayv2 create-route --region "$REGION" --api-id "$api_id" \
      --route-key "$key" --target "integrations/$integ"
  fi
}

# Open: Stripe signs its webhook, an access request comes from people with no account (capped per day), and a holder's
# page is opened by the long random link in their email, or by signing in with a code (api/src/keystone.rs).
ensure_route "POST /v1/billing/webhook"
ensure_route "POST /v1/access"
ensure_route "POST /v1/holder"

step "JWT authorizer on the shared sign-in"
# Unless names.env pins them, the issuer and audience are the sign-in pool and client 07-auth-stack.sh made.
if [[ -z $AUTH_ISSUER ]]; then
  pool=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
    --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
  [[ -n $pool ]] && AUTH_ISSUER="https://cognito-idp.$REGION.amazonaws.com/$pool"
fi
if [[ -z $AUTH_AUDIENCE && -n ${pool:-} ]]; then
  AUTH_AUDIENCE=$(read_or_empty aws cognito-idp list-user-pool-clients --region "$REGION" --user-pool-id "$pool" \
    --max-results 60 --query "UserPoolClients[?ClientName=='$AUTH_CLIENT'].ClientId" --output text)
fi
if [[ -z $AUTH_ISSUER || -z $AUTH_AUDIENCE ]]; then
  echo "   stop: no $AUTH_POOL or $AUTH_CLIENT yet. Run 07-auth-stack.sh first."
  exit 0
fi
auth=$(aws apigatewayv2 get-authorizers --region "$REGION" --api-id "$api_id" \
  --query "Items[?Name=='ais-jwt'].AuthorizerId | [0]" --output text)
if [[ $auth == None || -z $auth ]]; then
  change "create authorizer ais-jwt ($AUTH_ISSUER)" aws apigatewayv2 create-authorizer --region "$REGION" \
    --api-id "$api_id" --name ais-jwt --authorizer-type JWT --identity-source "\$request.header.Authorization" \
    --jwt-configuration "Audience=$AUTH_AUDIENCE,Issuer=$AUTH_ISSUER"
  auth=$(aws apigatewayv2 get-authorizers --region "$REGION" --api-id "$api_id" \
    --query "Items[?Name=='ais-jwt'].AuthorizerId | [0]" --output text 2>/dev/null || true)
else ok "ais-jwt $auth"; fi

for key in "GET /v1/me" "POST /v1/uploads" "POST /v1/intake" "POST /v1/billing/checkout" \
    "POST /v1/assist/map" "POST /v1/assist/extract" "GET /v1/assist/jobs/{id}" \
    "POST /v1/requests" "GET /v1/requests/mine" "GET /v1/admin/requests" "POST /v1/admin/requests/{id}"; do
  ensure_route "$key" "$auth"
done
# PayZone: the quote before a run, the run itself (an ais-eval job the app polls on /v1/assist/jobs/{id}), and
# each person's saved evaluations.
for key in "POST /v1/payzone/quote" "POST /v1/payzone/start" \
    "GET /v1/evaluations" "GET /v1/evaluations/{id}" "POST /v1/evaluations/{id}" "DELETE /v1/evaluations/{id}"; do
  ensure_route "$key" "$auth"
done
# The admin panel's billing routes (prices, promo codes, subscribers). The JWT gets a signed-in caller this far; the
# function itself refuses anyone whose sub is not in the config's "admins" (deploy/14-admin.sh).
for key in "GET /v1/admin/plans" "POST /v1/admin/plans" "GET /v1/admin/promos" "POST /v1/admin/promos" \
    "POST /v1/admin/promos/{id}" "GET /v1/admin/subscribers" \
    "GET /v1/admin/free" "POST /v1/admin/free" "POST /v1/admin/free/remove" \
    "GET /v1/admin/ended" "POST /v1/admin/ended/delete"; do
  ensure_route "$key" "$auth"
done

# Teams: shared projects (api/src/teams.rs). Every route checks the caller is in the team.
for key in "GET /v1/teams" "POST /v1/teams" "POST /v1/teams/join" "POST /v1/teams/{team}/invites" \
    "POST /v1/teams/{team}/members/{user}" "DELETE /v1/teams/{team}/members/{user}" \
    "GET /v1/teams/{team}/projects" "GET /v1/teams/{team}/projects/{project}" \
    "DELETE /v1/teams/{team}/projects/{project}" \
    "POST /v1/teams/{team}/projects/{project}/upload" "POST /v1/teams/{team}/projects/{project}/commit"; do
  ensure_route "$key" "$auth"
done

# Each person's own projects, saved on the server as they work (api/src/myprojects.rs). Only the caller's own.
for key in "GET /v1/projects" "GET /v1/projects/{project}" "DELETE /v1/projects/{project}" \
    "POST /v1/projects/{project}/upload" "POST /v1/projects/{project}/commit"; do
  ensure_route "$key" "$auth"
done

# Corestake: companies' ownership records, email to their holders, and what holders send back (api/src/corestake.rs).
for key in "GET /v1/corestake" "GET /v1/corestake/{book}" "POST /v1/corestake/{book}" "DELETE /v1/corestake/{book}" \
    "POST /v1/corestake/{book}/send" "POST /v1/corestake/{book}/pages" "POST /v1/corestake/{book}/revoke" \
    "GET /v1/corestake/{book}/inbox" "POST /v1/corestake/{book}/inbox" "POST /v1/corestake/{book}/invite" \
    "POST /v1/corestake/{book}/sign" \
    "POST /v1/corestake/{book}/rooms" "POST /v1/corestake/{book}/files" "GET /v1/corestake/{book}/files/{file}" \
    "DELETE /v1/corestake/{book}/files/{file}"; do
  ensure_route "$key" "$auth"
done

step "stage \$default"
if [[ $(aws apigatewayv2 get-stages --region "$REGION" --api-id "$api_id" \
        --query "length(Items[?StageName=='\$default'])" --output text) == 1 ]]; then ok "present"; else
  change "create \$default, auto-deploy, throttled" aws apigatewayv2 create-stage --region "$REGION" \
    --api-id "$api_id" --stage-name "\$default" --auto-deploy \
    --default-route-settings ThrottlingBurstLimit=50,ThrottlingRateLimit=20
fi
