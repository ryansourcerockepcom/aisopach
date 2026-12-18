#!/usr/bin/env bash
# 9. ACM certificates, validated by DNS records in the aisopach.com zone. Each is found by its Name tag; a certificate's
# names can't change, so one whose names differ stops the script to be fixed by hand.
#   ais-cdn-Certificate  us-east-1 (CloudFront requires it): app.aisopach.com
#   ais-api-Certificate  us-east-2 (regional custom domains): api.aisopach.com, auth-origin.aisopach.com
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

# ensure_cname NAME VALUE: one validation record, upserted (Route 53 changes are idempotent).
ensure_cname() {
  local have
  have=$(read_or_empty aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
    --start-record-name "$1" --start-record-type CNAME --max-items 1 \
    --query "ResourceRecordSets[?Name=='$1' && Type=='CNAME'].ResourceRecords[0].Value | [0]" --output text)
  if [[ $have == "$2" ]]; then ok "CNAME $1"; return; fi
  change "CNAME $1 -> $2" aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --change-batch \
    "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$1\",\"Type\":\"CNAME\",\"TTL\":300,\"ResourceRecords\":[{\"Value\":\"$2\"}]}}]}"
}

# ensure_certificate REGION TAG DOMAIN [MORE...]
ensure_certificate() {
  local rg=$1 tag=$2 domain=$3 arn expected names token
  shift 3
  step "certificate $tag ($rg)"
  expected=$(printf '%s\n' "$domain" "$@" | LC_ALL=C sort | paste -sd,)
  arn=$(find_cert "$rg" "$tag")
  if [[ -n $arn ]]; then
    names=$(aws acm describe-certificate --region "$rg" --certificate-arn "$arn" \
      --query "join(',', sort(Certificate.SubjectAlternativeNames))" --output text)
    [[ $names == "$expected" ]] || die "$tag covers $names, not $expected. Fix by hand."
  else
    token=$(printf '%s' "$expected" | md5sum | cut -c1-32)
    local sans=()
    (( $# == 0 )) || sans=(--subject-alternative-names "$@")
    change "request $domain${*:+ $*} (DNS validation, Name=$tag)" aws acm request-certificate --region "$rg" \
      --domain-name "$domain" "${sans[@]}" --validation-method DNS --idempotency-token "$token" \
      --tags "Key=Name,Value=$tag" "Key=$TAG_KEY,Value=$TAG_VALUE"
    (( PLAN )) && { echo "   would: add the validation CNAMEs ACM asks for, then wait for it to be issued"; return; }
    sleep 5
    arn=$(find_cert "$rg" "$tag")
  fi
  local records="" name value
  for _ in $(seq 1 30); do
    records=$(read_or_empty aws acm describe-certificate --region "$rg" --certificate-arn "$arn" \
      --query 'Certificate.DomainValidationOptions[].ResourceRecord.[Name, Value]' --output text | sort -u)
    [[ -n $records ]] && break
    (( PLAN )) && break
    sleep 2
  done
  while IFS=$'\t' read -r name value; do
    [[ -n $name ]] && ensure_cname "$name" "$value"
  done <<<"$records"
  local status
  status=$(aws acm describe-certificate --region "$rg" --certificate-arn "$arn" --query Certificate.Status --output text)
  if [[ $status == ISSUED ]]; then ok "issued"
  elif (( PLAN )); then echo "   note: status $status; the real run waits until ACM issues it"
  else
    echo "   waiting for ACM to issue $tag (usually a few minutes)"
    aws acm wait certificate-validated --region "$rg" --certificate-arn "$arn"
    ok "issued"
  fi
}

ensure_certificate "$EDGE_REGION" "$CERT_EDGE_TAG" "$APP_DOMAIN"
ensure_certificate "$REGION" "$CERT_REGIONAL_TAG" "$API_DOMAIN" "$AUTH_ORIGIN_DOMAIN"
