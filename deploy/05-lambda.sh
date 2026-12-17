#!/usr/bin/env bash
# 5. The API function from out/ais-api/bootstrap.zip, which CodeBuild (services/lambdas/buildspec.yml) builds on arm64.
# Its log group keeps LOG_RETENTION_DAYS.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

zip="$HERE/../out/ais-api/bootstrap.zip"
env="Variables={AIS_TABLE=$TABLE_ACCOUNTS,AIS_UPLOADS_BUCKET=$BUCKET_UPLOADS,AIS_SSM_PREFIX=$SSM_PREFIX}"
role="arn:aws:iam::$ACCOUNT_ID:role/$ROLE_API"

step "log group /aws/lambda/$FUNCTION_API"
if [[ $(aws logs describe-log-groups --region "$REGION" --log-group-name-prefix "/aws/lambda/$FUNCTION_API" \
        --query "length(logGroups[?logGroupName=='/aws/lambda/$FUNCTION_API'])" --output text) == 1 ]]; then
  ok "exists"
else
  change "create it" aws logs create-log-group --region "$REGION" --log-group-name "/aws/lambda/$FUNCTION_API" \
    --tags "$TAG_KEY=$TAG_VALUE"
fi
change "retention $LOG_RETENTION_DAYS days" aws logs put-retention-policy --region "$REGION" \
  --log-group-name "/aws/lambda/$FUNCTION_API" --retention-in-days "$LOG_RETENTION_DAYS"

step "function $FUNCTION_API"
[[ -f $zip ]] || (( PLAN )) || die "$zip is missing: run the CodeBuild build first"
if exists aws lambda get-function --region "$REGION" --function-name "$FUNCTION_API"; then
  change "update its code" aws lambda update-function-code --region "$REGION" --function-name "$FUNCTION_API" \
    --zip-file "fileb://$zip" --architectures arm64
  (( PLAN )) || aws lambda wait function-updated-v2 --region "$REGION" --function-name "$FUNCTION_API"
  change "update its settings" aws lambda update-function-configuration --region "$REGION" \
    --function-name "$FUNCTION_API" --role "$role" --memory-size 1024 --timeout 29 --environment "$env"
else
  change "create it (provided.al2023, arm64, 1 GB, 29 s)" aws lambda create-function --region "$REGION" \
    --function-name "$FUNCTION_API" --runtime provided.al2023 --architectures arm64 --handler bootstrap \
    --role "$role" --zip-file "fileb://$zip" --memory-size 1024 --timeout 29 --environment "$env" \
    --tags "$TAG_KEY=$TAG_VALUE"
fi
