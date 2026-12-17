#!/usr/bin/env bash
# 11. Custom domains and DNS, after 06, 08, 09 and 10:
#   api.aisopach.com          regional custom domain (ais-api-Certificate, TLS 1.2) mapped to ais-api-Http
#   auth-origin.aisopach.com  regional custom domain mapped to ais-auth-Http; only CloudFront calls it, and only with the
#                             origin secret does his authorizer let a request through
#   app.aisopach.com          A and AAAA aliases to ais-cdn-App
# Records are upserted, so a rerun changes nothing. aisopach.com itself (GitHub Pages) is never touched.
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

readonly CLOUDFRONT_ZONE=Z2FDTNDATAQYW2 # CloudFront's alias hosted zone (the same for every distribution)
CERT_ARN=$(find_cert "$REGION" "$CERT_REGIONAL_TAG")

# ensure_alias NAME TYPE TARGET TARGET_ZONE
ensure_alias() {
  local have
  have=$(read_or_empty aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
    --start-record-name "$1" --start-record-type "$2" --max-items 1 \
    --query "ResourceRecordSets[?Name=='$1.' && Type=='$2'].AliasTarget.DNSName | [0]" --output text)
  if [[ ${have%.} == "${3%.}" ]]; then ok "$2 $1"; return; fi
  change "$2 alias $1 -> $3" aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
    --change-batch "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$1\",\"Type\":\"$2\",\"AliasTarget\":{\"HostedZoneId\":\"$4\",\"DNSName\":\"$3\",\"EvaluateTargetHealth\":false}}}]}"
}

# ensure_domain DOMAIN API_NAME: the custom domain, its mapping to the API's $default stage, and its A/AAAA records.
ensure_domain() {
  local domain=$1 api_name=$2 api_id target zone
  step "custom domain $domain -> $api_name"
  api_id=$(read_or_empty aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='$api_name'].ApiId | [0]" \
    --output text)
  if [[ -z $CERT_ARN || -z $api_id ]]; then
    (( PLAN )) || die "no $CERT_REGIONAL_TAG or no $api_name yet. Run 09 and the API's script first."
    change "create $domain, map it to $api_name and point DNS at it, once both exist" true
    return
  fi
  if exists aws apigatewayv2 get-domain-name --region "$REGION" --domain-name "$domain"; then ok "domain"; else
    change "create $domain (regional, TLS 1.2)" aws apigatewayv2 create-domain-name --region "$REGION" \
      --domain-name "$domain" --tags "$TAG_KEY=$TAG_VALUE" \
      --domain-name-configurations "CertificateArn=$CERT_ARN,EndpointType=REGIONAL,SecurityPolicy=TLS_1_2"
  fi
  if [[ -n $(read_or_empty aws apigatewayv2 get-api-mappings --region "$REGION" --domain-name "$domain" \
      --query "Items[?ApiId=='$api_id'].ApiMappingId | [0]" --output text) ]]; then ok "mapping"; else
    # shellcheck disable=SC2016 # the stage really is called $default
    change "map $domain to $api_name's \$default stage" aws apigatewayv2 create-api-mapping --region "$REGION" \
      --domain-name "$domain" --api-id "$api_id" --stage '$default'
  fi
  (( PLAN )) && ! exists aws apigatewayv2 get-domain-name --region "$REGION" --domain-name "$domain" && {
    change "A and AAAA aliases $domain -> its regional endpoint" true; return; }
  read -r target zone < <(aws apigatewayv2 get-domain-name --region "$REGION" --domain-name "$domain" \
    --query 'DomainNameConfigurations[0].[ApiGatewayDomainName, HostedZoneId]' --output text)
  ensure_alias "$domain" A "$target" "$zone"
  ensure_alias "$domain" AAAA "$target" "$zone"
}

ensure_domain "$API_DOMAIN" "$API_NAME"
ensure_domain "$AUTH_ORIGIN_DOMAIN" "$AUTH_API_NAME"

step "app $APP_DOMAIN -> $CDN_APP"
dist=$(read_or_empty aws cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='$CDN_APP'].DomainName | [0]" --output text)
if [[ -z $dist ]]; then
  (( PLAN )) || die "no $CDN_APP yet. Run 10-cdn.sh first."
  change "A and AAAA aliases $APP_DOMAIN -> $CDN_APP once it exists" true
else
  ensure_alias "$APP_DOMAIN" A "$dist" "$CLOUDFRONT_ZONE"
  ensure_alias "$APP_DOMAIN" AAAA "$dist" "$CLOUDFRONT_ZONE"
fi
