#!/usr/bin/env bash
# Helpers for the AIsopach Forecast deploy scripts. Source it, don't run it.
#
# The Fifth Meridian pattern: look a resource up (read-only), create it only if missing, then bring it to the desired
# state; a second run changes nothing. Plan mode is the default and makes read-only calls only. --apply makes changes,
# and only when names.env says NAMES_CONFIRMED=yes. Write calls go through `change`, which logs its description, never
# its command line, so no secret is printed.
# shellcheck disable=SC2034
set -euo pipefail
# Git Bash on Windows rewrites arguments that look like paths (/aws/lambda/x, /ais/config) into Windows paths.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=names.env
source "$HERE/names.env"

PLAN=1
init() {
  for a in "$@"; do
    case $a in
      --apply) PLAN=0 ;;
      --plan) PLAN=1 ;;
      *) die "unknown flag $a (use --plan or --apply)" ;;
    esac
  done
  if (( ! PLAN )) && [[ $NAMES_CONFIRMED != yes ]]; then
    die "names.env is not confirmed (NAMES_CONFIRMED=$NAMES_CONFIRMED). Ryan names every resource first."
  fi
  command -v aws >/dev/null || die "the AWS CLI is not installed"
  local acct
  acct=$(aws sts get-caller-identity --query Account --output text) || die "no AWS credentials"
  [[ $acct == "$ACCOUNT_ID" ]] || die "signed in to account $acct, expected $ACCOUNT_ID"
  echo "== $(basename "$0") $( (( PLAN )) && echo '(plan: read-only)' || echo '(apply)') account $acct region $REGION"
}

step() { echo "-- $*"; }
ok() { echo "   ok: $*"; }
die() { echo "!! $*" >&2; exit 1; }

# change DESCRIPTION COMMAND...: runs the command in apply mode, describes it in plan mode.
change() {
  local what=$1; shift
  if (( PLAN )); then echo "   would: $what"; return 0; fi
  echo "   doing: $what"
  "$@" >/dev/null
}

# exists COMMAND...: true when a read-only lookup succeeds.
exists() { "$@" >/dev/null 2>&1; }

tags_json() { printf '[{"Key":"%s","Value":"%s"}]' "$TAG_KEY" "$TAG_VALUE"; }

# read_or_empty COMMAND...: a read-only lookup's text output, with None and errors as empty.
read_or_empty() {
  local out
  out=$("$@" 2>/dev/null) || out=""
  [[ $out == None ]] && out=""
  printf '%s' "$out"
}

# planned_id LABEL: the stand-in for an id that only exists after --apply.
planned_id() { printf '(planned %s)' "$1"; }
is_planned() { [[ $1 == "(planned "* ]]; }

# ensure_auth_table NAME HASH [RANGE] [GSI...]: an on-demand table with deletion protection and PITR. Each GSI is
# NAME:HASH[:RANGE], projecting all. A table that exists is only checked for deletion protection and PITR.
ensure_auth_table() {
  local name=$1 hash=$2 range=${3:-}; shift 3 || shift $#
  step "table $name"
  local prot
  prot=$(read_or_empty aws dynamodb describe-table --region "$REGION" --table-name "$name" \
    --query Table.DeletionProtectionEnabled --output text)
  if [[ $prot == True ]]; then
    ok "exists, deletion protection on"
    [[ $(read_or_empty aws dynamodb describe-continuous-backups --region "$REGION" --table-name "$name" \
      --query ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus --output text) == ENABLED ]] ||
      change "point-in-time recovery on $name" aws dynamodb update-continuous-backups --region "$REGION" \
        --table-name "$name" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true
    return
  fi
  [[ -z $prot ]] || die "$name exists without deletion protection. Fix by hand."
  local attrs="AttributeName=$hash,AttributeType=S" keys="AttributeName=$hash,KeyType=HASH" gsis=() seen=" $hash "
  if [[ -n $range ]]; then
    attrs+=" AttributeName=$range,AttributeType=S"; keys+=" AttributeName=$range,KeyType=RANGE"; seen+="$range "
  fi
  local g gname ghash grange gkeys
  for g in "$@"; do
    IFS=: read -r gname ghash grange <<<"$g"
    gkeys="{\"AttributeName\":\"$ghash\",\"KeyType\":\"HASH\"}"
    [[ $seen == *" $ghash "* ]] || { attrs+=" AttributeName=$ghash,AttributeType=S"; seen+="$ghash "; }
    if [[ -n $grange ]]; then
      gkeys+=",{\"AttributeName\":\"$grange\",\"KeyType\":\"RANGE\"}"
      [[ $seen == *" $grange "* ]] || { attrs+=" AttributeName=$grange,AttributeType=S"; seen+="$grange "; }
    fi
    gsis+=("{\"IndexName\":\"$gname\",\"KeySchema\":[$gkeys],\"Projection\":{\"ProjectionType\":\"ALL\"}}")
  done
  local gsi_arg=()
  if (( ${#gsis[@]} )); then gsi_arg=(--global-secondary-indexes "[$(IFS=,; echo "${gsis[*]}")]"); fi
  # shellcheck disable=SC2086 # attrs and keys are space-separated CLI shorthand lists
  change "create $name (on-demand, deletion protection${gsis:+, ${#gsis[@]} index(es)})" \
    aws dynamodb create-table --region "$REGION" --table-name "$name" --billing-mode PAY_PER_REQUEST \
      --attribute-definitions $attrs --key-schema $keys "${gsi_arg[@]}" --deletion-protection-enabled \
      --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
  (( PLAN )) || aws dynamodb wait table-exists --region "$REGION" --table-name "$name"
  change "point-in-time recovery on $name" aws dynamodb update-continuous-backups --region "$REGION" \
    --table-name "$name" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true
}

# ensure_param NAME VALUE: a String parameter with this value (the value is never printed).
ensure_param() {
  local name=$1 value=$2 have
  have=$(read_or_empty aws ssm get-parameter --region "$REGION" --name "$name" --query Parameter.Value --output text)
  if [[ $have == "$value" ]]; then ok "$name"; return; fi
  change "$([[ -n $have ]] && echo update || echo create) parameter $name" aws ssm put-parameter --region "$REGION" --name "$name" \
    --type String --value "$value" --overwrite
}

# find_cert REGION TAG: the ARN of the certificate tagged Name=TAG, or nothing.
find_cert() {
  local rg=$1 tag=$2 arn
  for arn in $(read_or_empty aws acm list-certificates --region "$rg" \
      --query 'CertificateSummaryList[].CertificateArn' --output text); do
    [[ $(aws acm list-tags-for-certificate --region "$rg" --certificate-arn "$arn" \
      --query "Tags[?Key=='Name'].Value | [0]" --output text) == "$tag" ]] && { printf '%s' "$arn"; return; }
  done
  return 0
}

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
