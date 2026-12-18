#!/usr/bin/env bash
# 1. The accounts table: partition TenantId, sort Key (LICENCE, LEDGER#<reference>, USER#<user>), records as JSON in
# Data. On-demand, deletion protection on, point-in-time recovery on, tagged.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

step "table $TABLE_ACCOUNTS"
if ! exists aws dynamodb describe-table --region "$REGION" --table-name "$TABLE_ACCOUNTS"; then
  change "create $TABLE_ACCOUNTS (on-demand, deletion protection, tagged)" \
    aws dynamodb create-table --region "$REGION" --table-name "$TABLE_ACCOUNTS" \
      --attribute-definitions AttributeName=TenantId,AttributeType=S AttributeName=Key,AttributeType=S \
      --key-schema AttributeName=TenantId,KeyType=HASH AttributeName=Key,KeyType=RANGE \
      --billing-mode PAY_PER_REQUEST --deletion-protection-enabled \
      --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
  (( PLAN )) || aws dynamodb wait table-exists --region "$REGION" --table-name "$TABLE_ACCOUNTS"
else
  keys=$(aws dynamodb describe-table --region "$REGION" --table-name "$TABLE_ACCOUNTS" \
    --query "join(',', Table.KeySchema[].join(':', [AttributeName, KeyType]))" --output text)
  [[ $keys == "TenantId:HASH,Key:RANGE" ]] || die "$TABLE_ACCOUNTS has another key schema ($keys). Decide by hand."
  ok "keys $keys"
  prot=$(aws dynamodb describe-table --region "$REGION" --table-name "$TABLE_ACCOUNTS" \
    --query Table.DeletionProtectionEnabled --output text)
  if [[ $prot == True ]]; then ok "deletion protection on"; else
    change "turn on deletion protection" aws dynamodb update-table --region "$REGION" \
      --table-name "$TABLE_ACCOUNTS" --deletion-protection-enabled
  fi
fi

step "point-in-time recovery on $TABLE_ACCOUNTS"
pitr=$(aws dynamodb describe-continuous-backups --region "$REGION" --table-name "$TABLE_ACCOUNTS" \
  --query ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus --output text 2>/dev/null || echo NONE)
if [[ $pitr == ENABLED ]]; then ok "on"; else
  change "turn on point-in-time recovery" aws dynamodb update-continuous-backups --region "$REGION" \
    --table-name "$TABLE_ACCOUNTS" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true
fi
