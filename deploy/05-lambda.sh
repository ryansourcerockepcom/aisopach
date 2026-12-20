#!/usr/bin/env bash
# 5. The functions from CodeBuild's out/<function>/bootstrap.zip (services/lambdas/buildspec.yml, arm64):
#   ais-api     the HTTP API's handler, 1 GB, 29 s (API Gateway's limit)
#   ais-assist  Claude assist jobs ais-api starts and the app polls, 512 MB, 300 s; one at a time per job, at most
#               10 at once across all tenants so a burst cannot run up the Claude bill
#   ais-eval    PayZone evaluations: the same code as ais-assist under its own name, 1 GB, 900 s (a data room
#               is read file by file), at most 5 at once, no retries (a retry would charge twice)
# Each log group keeps LOG_RETENTION_DAYS.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

common="AIS_TABLE=$TABLE_ACCOUNTS,AIS_UPLOADS_BUCKET=$BUCKET_UPLOADS,AIS_SSM_PREFIX=$SSM_PREFIX"

# ensure_function NAME ROLE MEMORY TIMEOUT ENVIRONMENT [CODE] (CODE: whose build to deploy, default NAME)
ensure_function() {
  local fn=$1 role="arn:aws:iam::$ACCOUNT_ID:role/$2" memory=$3 timeout=$4 env="Variables={$5}"
  local zip="$HERE/../out/${6:-$fn}/bootstrap.zip"
  step "log group /aws/lambda/$fn"
  if [[ $(aws logs describe-log-groups --region "$REGION" --log-group-name-prefix "/aws/lambda/$fn" \
          --query "length(logGroups[?logGroupName=='/aws/lambda/$fn'])" --output text) == 1 ]]; then
    ok "exists"
  else
    change "create it" aws logs create-log-group --region "$REGION" --log-group-name "/aws/lambda/$fn" \
      --tags "$TAG_KEY=$TAG_VALUE"
  fi
  change "retention $LOG_RETENTION_DAYS days" aws logs put-retention-policy --region "$REGION" \
    --log-group-name "/aws/lambda/$fn" --retention-in-days "$LOG_RETENTION_DAYS"

  step "function $fn"
  [[ -f $zip ]] || (( PLAN )) || die "$zip is missing: run the CodeBuild build first"
  if exists aws lambda get-function --region "$REGION" --function-name "$fn"; then
    change "update its code" aws lambda update-function-code --region "$REGION" --function-name "$fn" \
      --zip-file "fileb://$zip" --architectures arm64
    (( PLAN )) || aws lambda wait function-updated-v2 --region "$REGION" --function-name "$fn"
    change "update its settings" aws lambda update-function-configuration --region "$REGION" \
      --function-name "$fn" --role "$role" --memory-size "$memory" --timeout "$timeout" --environment "$env"
  else
    change "create it (provided.al2023, arm64, $memory MB, $timeout s)" aws lambda create-function \
      --region "$REGION" --function-name "$fn" --runtime provided.al2023 --architectures arm64 --handler bootstrap \
      --role "$role" --zip-file "fileb://$zip" --memory-size "$memory" --timeout "$timeout" --environment "$env" \
      --tags "$TAG_KEY=$TAG_VALUE"
  fi
}

ensure_function "$FUNCTION_ASSIST" "$ROLE_ASSIST" 512 300 "$common"
change "at most 10 assist jobs at once" aws lambda put-function-concurrency --region "$REGION" \
  --function-name "$FUNCTION_ASSIST" --reserved-concurrent-executions 10
change "no retries of a failed job (the job records why; the app offers a retry)" aws lambda \
  put-function-event-invoke-config --region "$REGION" --function-name "$FUNCTION_ASSIST" --maximum-retry-attempts 0
ensure_function "$FUNCTION_EVAL" "$ROLE_ASSIST" 1024 900 "$common" "$FUNCTION_ASSIST"
change "at most 5 PayZone evaluations at once" aws lambda put-function-concurrency --region "$REGION" \
  --function-name "$FUNCTION_EVAL" --reserved-concurrent-executions 5
change "no retries of a failed evaluation (a retry would charge twice; the job records why)" aws lambda \
  put-function-event-invoke-config --region "$REGION" --function-name "$FUNCTION_EVAL" --maximum-retry-attempts 0
ensure_function "$FUNCTION_API" "$ROLE_API" 1024 29 "$common,AIS_ASSIST_FUNCTION=$FUNCTION_ASSIST,AIS_EVAL_FUNCTION=$FUNCTION_EVAL,AIS_AUTH_USERS_TABLE=$TABLE_AUTH"
