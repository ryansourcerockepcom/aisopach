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
ensure_function "$FUNCTION_API" "$ROLE_API" 1024 29 "$common,AIS_CORESTAKE_TABLE=$TABLE_CORESTAKE,AIS_ASSIST_FUNCTION=$FUNCTION_ASSIST,AIS_EVAL_FUNCTION=$FUNCTION_EVAL,AIS_AUTH_USERS_TABLE=$TABLE_AUTH,AIS_MAIL_FROM=$SENDER_ADDRESS,AIS_ACCESS_TO=$ACCESS_REQUESTS_TO"
