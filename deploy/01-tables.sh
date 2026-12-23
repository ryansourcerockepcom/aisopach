#!/usr/bin/env bash
# 1. The tables, all with partition TenantId, sort Key and records as JSON in Data. On-demand, deletion protection on,
# point-in-time recovery on, tagged.
#   $TABLE_ACCOUNTS   licences, ledgers, people's projects (LICENCE, LEDGER#<reference>, USER#<user>)
#   $TABLE_CORESTAKE  Corestake: companies, holders' pages, data rooms, sign-in codes, desks (USERLR#<user>, LR...)
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

ensure_table() {
  local table=$1 keys prot pitr
  step "table $table"
  if ! exists aws dynamodb describe-table --region "$REGION" --table-name "$table"; then
    change "create $table (on-demand, deletion protection, tagged)" \
      aws dynamodb create-table --region "$REGION" --table-name "$table" \
        --attribute-definitions AttributeName=TenantId,AttributeType=S AttributeName=Key,AttributeType=S \
        --key-schema AttributeName=TenantId,KeyType=HASH AttributeName=Key,KeyType=RANGE \
        --billing-mode PAY_PER_REQUEST --deletion-protection-enabled \
        --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
    (( PLAN )) || aws dynamodb wait table-exists --region "$REGION" --table-name "$table"
  else
    keys=$(aws dynamodb describe-table --region "$REGION" --table-name "$table" \
      --query "join(',', Table.KeySchema[].join(':', [AttributeName, KeyType]))" --output text)
    [[ $keys == "TenantId:HASH,Key:RANGE" ]] || die "$table has another key schema ($keys). Decide by hand."
    ok "keys $keys"
    prot=$(aws dynamodb describe-table --region "$REGION" --table-name "$table" \
      --query Table.DeletionProtectionEnabled --output text)
    if [[ $prot == True ]]; then ok "deletion protection on"; else
      change "turn on deletion protection" aws dynamodb update-table --region "$REGION" \
        --table-name "$table" --deletion-protection-enabled
    fi
  fi

  step "point-in-time recovery on $table"
  pitr=$(aws dynamodb describe-continuous-backups --region "$REGION" --table-name "$table" \
    --query ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus --output text 2>/dev/null || echo NONE)
  if [[ $pitr == ENABLED ]]; then ok "on"; else
    change "turn on point-in-time recovery" aws dynamodb update-continuous-backups --region "$REGION" \
      --table-name "$table" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true
  fi
}

ensure_table "$TABLE_ACCOUNTS"
ensure_table "$TABLE_CORESTAKE"
