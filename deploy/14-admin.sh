#!/usr/bin/env bash
# 14. The admin. Finds the sign-in account for ADMIN_EMAIL (names.env) in $AUTH_POOL and writes its Cognito sub into
# $SSM_PREFIX/config as "admins", so that account, and only it, sees the admin panel (prices, promo codes, subscribers).
# The sub, not the email, is what ais-api checks: the access token carries no email, and a sub never changes.
# Sign up in the app with that email first. ais-api reads its config only when it starts, so after a change this
# script also sets the function's description, which starts fresh copies that read the new value.
# Creates nothing; changes only the "admins" key of the existing config parameter and ais-api's description.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

[[ -n ${ADMIN_EMAIL:-} ]] || die "set ADMIN_EMAIL in names.env"
command -v python3 >/dev/null || die "python3 is needed to edit the config JSON"

step "the account for $ADMIN_EMAIL in $AUTH_POOL"
pool=$(read_or_empty aws cognito-idp list-user-pools --region "$REGION" --max-results 60 \
  --query "UserPools[?Name=='$AUTH_POOL'].Id" --output text)
pool=${pool//$'\r'/}
[[ -n $pool ]] || die "no $AUTH_POOL yet. Run 07-auth-stack.sh first."
sub=$(read_or_empty aws cognito-idp list-users --region "$REGION" --user-pool-id "$pool" \
  --filter "email = \"$ADMIN_EMAIL\"" --query "Users[0].Attributes[?Name=='sub'].Value | [0]" --output text)
sub=${sub//$'\r'/}
if [[ -z $sub || $sub == None ]]; then
  echo "   no account with that email yet: sign up at https://$APP_DOMAIN with $ADMIN_EMAIL, then run this again."
  exit 0
fi
ok "sub $sub"

step "\"admins\" in $SSM_PREFIX/config"
current=$(aws ssm get-parameter --region "$REGION" --name "$SSM_PREFIX/config" --query Parameter.Value --output text) \
  || die "no $SSM_PREFIX/config yet. Run 03-ssm.sh first."
current=${current//$'\r'/}
next=$(printf '%s' "$current" | SUB="$sub" python3 -I -c '
import json, os, sys
c = json.load(sys.stdin)
c["admins"] = [os.environ["SUB"]]
print(json.dumps(c, separators=(",", ":")))
')
next=${next//$'\r'/}
if [[ $(printf '%s' "$current" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("admins"))') \
      == "['$sub']"* ]]; then
  ok "already set"
else
  change "set admins to [$sub] (everything else in the config unchanged)" aws ssm put-parameter --region "$REGION" \
    --name "$SSM_PREFIX/config" --type String --overwrite --value "$next"
  change "restart $FUNCTION_API so it reads the new config" aws lambda update-function-configuration \
    --region "$REGION" --function-name "$FUNCTION_API" --description "AIsopach API (config $(date -u +%Y-%m-%dT%H:%MZ))"
fi
