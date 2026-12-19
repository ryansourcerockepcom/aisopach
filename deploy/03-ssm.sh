#!/usr/bin/env bash
# 3. Configuration in SSM. $SSM_PREFIX/config is the API's Config (JSON): no plan until Ryan settles pricing, so
# checkout refuses licences until then. The two Stripe secrets are SecureStrings Ryan puts himself; this script only
# checks they exist and never reads or prints their values. Without the Stripe pair the API still runs with payments
# off (checkout and the webhook answer payments_off). So is the Anthropic API key ais-assist uses (anthropic/api-key).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

step "parameter $SSM_PREFIX/config"
if exists aws ssm get-parameter --region "$REGION" --name "$SSM_PREFIX/config"; then
  ok "present (left as it is; change it with aws ssm put-parameter --overwrite)"
else
  config=$(cat <<JSON
{"plan":null,"packs":[],"upload_max_bytes":$UPLOAD_MAX_BYTES,"app_url":"https://$APP_DOMAIN","stripe_tolerance_s":300}
JSON
)
  change "create $SSM_PREFIX/config with no plan on sale yet" aws ssm put-parameter --region "$REGION" \
    --name "$SSM_PREFIX/config" --type String --value "$config" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi

for name in stripe/secret-key stripe/webhook-secret anthropic/api-key; do
  step "secret $SSM_PREFIX/$name"
  if exists aws ssm describe-parameters --region "$REGION" \
      --parameter-filters "Key=Name,Values=$SSM_PREFIX/$name" --query 'Parameters[0].Name' --output text \
     && [[ $(aws ssm describe-parameters --region "$REGION" --parameter-filters "Key=Name,Values=$SSM_PREFIX/$name" \
              --query 'Parameters[0].Type' --output text) == SecureString ]]; then
    ok "present as a SecureString"
  else
    echo "   missing: Ryan puts it with"
    echo "     aws ssm put-parameter --region $REGION --name $SSM_PREFIX/$name --type SecureString --value '...'"
  fi
done
