#!/usr/bin/env bash
# 10. CloudFront for app.aisopach.com (ais-cdn-App, found by its comment), after 09-certificates.sh and 08:
#   default   the app's bucket through origin access control ais-cdn-AppOac (the bucket stays private; its policy lets
#             only this distribution read), the managed CachingOptimized and SecurityHeaders policies, and the
#             function ais-cdn-SpaRewrite so a path like /cases/12 serves /index.html;
#   /auth/*   the sign-in module's API at auth-origin.aisopach.com, sending x-auth-origin (ais-auth-OriginSecret, read
#             here and never printed), no caching, every viewer header but Host.
# HTTPS only (redirect), TLS 1.2 (2021 policy), HTTP/2 and 3, PriceClass_100. A distribution that exists is checked, not
# rewritten: when its origins or aliases differ from this plan the script stops to be fixed by hand.
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

# AWS managed policies (the same ids in every account).
readonly CACHING_OPTIMIZED=658327ea-f89d-4fab-a63d-7e88639e58f6
readonly CACHING_DISABLED=4135ea2d-6df8-44a3-9df3-4b5a84be39ad
readonly ALL_VIEWER_EXCEPT_HOST=b689b0a8-53d0-40ab-baf2-68738e2966ac
readonly SECURITY_HEADERS=67f7725c-6f97-4210-82d7-5512b31e9d03
readonly S3_ORIGIN="$BUCKET_APP.s3.$REGION.amazonaws.com"

# ---- the SPA rewrite ----
step "function $CDN_SPA_FUNCTION"
code='function handler(event) {
  var r = event.request;
  if (r.uri.indexOf(".") === -1) { r.uri = "/index.html"; }
  return r;
}'
etag=$(read_or_empty aws cloudfront describe-function --name "$CDN_SPA_FUNCTION" --stage LIVE --query ETag --output text)
if [[ -n $etag ]]; then ok "live"; else
  scratch=$(mktemp); trap 'rm -f "$scratch"' EXIT
  printf '%s' "$code" >"$scratch"
  change "create and publish $CDN_SPA_FUNCTION (cloudfront-js-2.0)" aws cloudfront create-function \
    --name "$CDN_SPA_FUNCTION" --function-config "Comment=AIsopach SPA rewrite,Runtime=cloudfront-js-2.0" \
    --function-code "fileb://$scratch"
  if (( ! PLAN )); then
    etag=$(aws cloudfront describe-function --name "$CDN_SPA_FUNCTION" --query ETag --output text)
    aws cloudfront publish-function --name "$CDN_SPA_FUNCTION" --if-match "$etag" >/dev/null
  fi
fi
FUNCTION_ARN="arn:aws:cloudfront::$ACCOUNT_ID:function/$CDN_SPA_FUNCTION"

# ---- origin access control ----
step "origin access control $CDN_OAC"
OAC_ID=$(read_or_empty aws cloudfront list-origin-access-controls \
  --query "OriginAccessControlList.Items[?Name=='$CDN_OAC'].Id | [0]" --output text)
if [[ -n $OAC_ID ]]; then ok "$OAC_ID"; else
  change "create $CDN_OAC (S3, sign always, SigV4)" aws cloudfront create-origin-access-control \
    --origin-access-control-config "Name=$CDN_OAC,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3"
  OAC_ID=$(read_or_empty aws cloudfront list-origin-access-controls \
    --query "OriginAccessControlList.Items[?Name=='$CDN_OAC'].Id | [0]" --output text)
  OAC_ID=${OAC_ID:-$(planned_id oac)}
fi

# ---- the distribution ----
step "distribution $CDN_APP"
CERT_ARN=$(find_cert "$EDGE_REGION" "$CERT_EDGE_TAG")
found=$(read_or_empty aws cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='$CDN_APP'].[Id, ARN] | [0]" --output text)
DIST_ID=${found%%$'\t'*}
DIST_ARN=${found#*$'\t'}
if [[ -n $DIST_ID ]]; then
  have=$(aws cloudfront get-distribution-config --id "$DIST_ID" \
    --query "[join(',', DistributionConfig.Aliases.Items), join(',', sort(DistributionConfig.Origins.Items[].DomainName))]" \
    --output text)
  [[ $have == "$APP_DOMAIN"$'\t'"$(printf '%s\n' "$AUTH_ORIGIN_DOMAIN" "$S3_ORIGIN" | LC_ALL=C sort | paste -sd,)" ]] ||
    die "$CDN_APP differs from the plan ($have). Fix by hand."
  ok "$DIST_ID"
elif [[ -z $CERT_ARN ]]; then
  (( PLAN )) || die "no $CERT_EDGE_TAG yet. Run 09-certificates.sh first."
  change "create $CDN_APP once $CERT_EDGE_TAG is issued" true
elif is_planned "$OAC_ID"; then
  change "create $CDN_APP (app bucket + /auth/* to $AUTH_ORIGIN_DOMAIN) once $CDN_OAC exists" true
else
  secret=""
  (( PLAN )) || secret=$(aws secretsmanager get-secret-value --region "$REGION" --secret-id "$AUTH_ORIGIN_SECRET" \
    --query SecretString --output text) || die "no $AUTH_ORIGIN_SECRET. Run 07-auth-stack.sh first."
  config=$(SECRET="$secret" python3 -I - <<PY
import json, os
s3 = {"Id": "app", "DomainName": "$S3_ORIGIN", "OriginPath": "",
      "CustomHeaders": {"Quantity": 0}, "S3OriginConfig": {"OriginAccessIdentity": ""},
      "OriginAccessControlId": "$OAC_ID"}
auth = {"Id": "auth", "DomainName": "$AUTH_ORIGIN_DOMAIN", "OriginPath": "",
        "CustomHeaders": {"Quantity": 1, "Items": [{"HeaderName": "x-auth-origin", "HeaderValue": os.environ["SECRET"]}]},
        "CustomOriginConfig": {"HTTPPort": 80, "HTTPSPort": 443, "OriginProtocolPolicy": "https-only",
                               "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
                               "OriginReadTimeout": 30, "OriginKeepaliveTimeout": 5}}
all_methods = {"Quantity": 7, "Items": ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
               "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}}
print(json.dumps({
  "CallerReference": "$CDN_APP", "Comment": "$CDN_APP", "Enabled": True,
  "Aliases": {"Quantity": 1, "Items": ["$APP_DOMAIN"]},
  "DefaultRootObject": "index.html",
  "Origins": {"Quantity": 2, "Items": [s3, auth]},
  "DefaultCacheBehavior": {
    "TargetOriginId": "app", "ViewerProtocolPolicy": "redirect-to-https", "Compress": True,
    "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"], "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
    "CachePolicyId": "$CACHING_OPTIMIZED", "ResponseHeadersPolicyId": "$SECURITY_HEADERS",
    "FunctionAssociations": {"Quantity": 1, "Items": [{"EventType": "viewer-request", "FunctionARN": "$FUNCTION_ARN"}]}},
  "CacheBehaviors": {"Quantity": 1, "Items": [{
    "PathPattern": "/auth/*", "TargetOriginId": "auth", "ViewerProtocolPolicy": "https-only", "Compress": True,
    "AllowedMethods": all_methods, "CachePolicyId": "$CACHING_DISABLED",
    "OriginRequestPolicyId": "$ALL_VIEWER_EXCEPT_HOST", "ResponseHeadersPolicyId": "$SECURITY_HEADERS"}]},
  "ViewerCertificate": {"ACMCertificateArn": "$CERT_ARN", "SSLSupportMethod": "sni-only",
                        "MinimumProtocolVersion": "TLSv1.2_2021"},
  "PriceClass": "PriceClass_100", "HttpVersion": "http2and3", "IsIPV6Enabled": True,
}))
PY
)
  change "create $CDN_APP (app bucket + /auth/* to $AUTH_ORIGIN_DOMAIN, the origin secret never printed)" \
    aws cloudfront create-distribution-with-tags --distribution-config-with-tags \
      "{\"DistributionConfig\":$config,\"Tags\":{\"Items\":[{\"Key\":\"$TAG_KEY\",\"Value\":\"$TAG_VALUE\"}]}}"
  unset secret config
  found=$(read_or_empty aws cloudfront list-distributions \
    --query "DistributionList.Items[?Comment=='$CDN_APP'].[Id, ARN] | [0]" --output text)
  DIST_ID=${found%%$'\t'*}
  DIST_ARN=${found#*$'\t'}
fi

# ---- the app bucket: readable by this distribution only ----
step "bucket policy on $BUCKET_APP"
if [[ -z $DIST_ARN ]]; then
  change "let only $CDN_APP read $BUCKET_APP, once it exists" true
else
  policy="{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"CloudFrontOnly\",\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"cloudfront.amazonaws.com\"},\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::$BUCKET_APP/*\",\"Condition\":{\"StringEquals\":{\"AWS:SourceArn\":\"$DIST_ARN\"}}},{\"Sid\":\"TlsOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET_APP\",\"arn:aws:s3:::$BUCKET_APP/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
  change "let only $CDN_APP read $BUCKET_APP (TLS only)" aws s3api put-bucket-policy --bucket "$BUCKET_APP" \
    --policy "$policy"
fi
