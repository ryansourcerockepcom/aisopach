#!/usr/bin/env bash
# 13. Email for sign-up codes: the SES domain identity for $SES_DOMAIN with Easy DKIM (three CNAMEs in the existing
# Route 53 zone), then a request to AWS for production access, so mail reaches any address and not only verified
# ones. AWS reviews that request by hand, usually within a day. Plan mode only reads.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

step "SES identity $SES_DOMAIN ($SES_REGION)"
st=$(read_or_empty aws sesv2 get-email-identity --region "$SES_REGION" --email-identity "$SES_DOMAIN" \
  --query 'DkimAttributes.Status' --output text)
if [[ -n $st ]]; then ok "exists, DKIM $st"; else
  change "create identity $SES_DOMAIN with Easy DKIM" aws sesv2 create-email-identity --region "$SES_REGION" \
    --email-identity "$SES_DOMAIN" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi

tokens=$(read_or_empty aws sesv2 get-email-identity --region "$SES_REGION" --email-identity "$SES_DOMAIN" \
  --query 'DkimAttributes.Tokens' --output text)
if [[ -z $tokens ]]; then ok "plan: DKIM records come once the identity exists"; else
  changes=""
  for t in $tokens; do
    changes+="{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$t._domainkey.$SES_DOMAIN\",\"Type\":\"CNAME\",\"TTL\":1800,\"ResourceRecords\":[{\"Value\":\"$t.dkim.amazonses.com\"}]}},"
  done
  change "DKIM CNAMEs in the $SES_DOMAIN zone" aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
    --change-batch "{\"Comment\":\"AIsopach SES DKIM\",\"Changes\":[${changes%,}]}"
fi

step "production access"
prod=$(read_or_empty aws sesv2 get-account --region "$SES_REGION" --query ProductionAccessEnabled --output text)
if [[ $prod == True ]]; then ok "already out of the sandbox"; else
  review=$(read_or_empty aws sesv2 get-account --region "$SES_REGION" --query 'Details.ReviewDetails.Status' --output text)
  if [[ $review == PENDING ]]; then ok "request pending with AWS"; else
    change "ask AWS for production access (transactional: sign-up and sign-in codes)" aws sesv2 put-account-details \
      --region "$SES_REGION" --production-access-enabled --mail-type TRANSACTIONAL --website-url "https://$APP_DOMAIN" \
      --contact-language EN --use-case-description "AIsopach Forecast ($APP_DOMAIN) sends only transactional email from $SENDER_ADDRESS: account verification and one-time sign-in codes to users who sign up themselves. No marketing or bulk mail."
  fi
fi
