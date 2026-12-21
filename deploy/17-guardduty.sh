#!/usr/bin/env bash
# 17. Virus scanning of PayZone uploads (Ryan, 2026-12-21: "deploy guard duty"; names confirmed on his card). GuardDuty
# Malware Protection for S3 scans every new object under tenants/ in $BUCKET_UPLOADS and tags it
# GuardDutyMalwareScanStatus (NO_THREATS_FOUND, THREATS_FOUND, UNSUPPORTED, ACCESS_DENIED, FAILED). PayZone then reads
# only files tagged NO_THREATS_FOUND and lists the rest as not read. Creates: the role $ROLE_GUARDDUTY (GuardDuty uses
# it to watch the bucket and tag objects) and one malware protection plan on the bucket. No GuardDuty detector is
# needed. Then writes "scan": true into the "payzone" key of $SSM_PREFIX/config and restarts ais-api, ais-assist and
# ais-eval. Run 04-iam.sh first (ais-eval needs s3:GetObjectTagging) and 15-payzone.sh before this.
# Cost: free for the first 1,000 objects and 1 GB scanned a month for 12 months, then per GB and per object scanned.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

command -v python3 >/dev/null || die "python3 is needed to edit the config JSON"
bucket_arn="arn:aws:s3:::$BUCKET_UPLOADS"
role_arn="arn:aws:iam::$ACCOUNT_ID:role/$ROLE_GUARDDUTY"

trust=$(cat <<JSON
{"Version":"2012-10-17","Statement":[{"Effect":"Allow",
  "Principal":{"Service":"malware-protection-plan.guardduty.amazonaws.com"},"Action":"sts:AssumeRole"}]}
JSON
)
# AWS's documented policy for a malware protection plan on one bucket (no KMS: the bucket uses SSE-S3).
policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Sid":"AllowManagedRuleToSendS3EventsToGuardDuty","Effect":"Allow",
  "Action":["events:PutRule","events:DeleteRule","events:PutTargets","events:RemoveTargets"],
  "Resource":["arn:aws:events:$REGION:$ACCOUNT_ID:rule/DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*"],
  "Condition":{"StringLike":{"events:ManagedBy":"malware-protection-plan.guardduty.amazonaws.com"}}},
 {"Sid":"AllowGuardDutyToMonitorEventBridgeManagedRule","Effect":"Allow",
  "Action":["events:DescribeRule","events:ListTargetsByRule"],
  "Resource":["arn:aws:events:$REGION:$ACCOUNT_ID:rule/DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*"]},
 {"Sid":"AllowPostScanTag","Effect":"Allow",
  "Action":["s3:PutObjectTagging","s3:GetObjectTagging","s3:PutObjectVersionTagging","s3:GetObjectVersionTagging"],
  "Resource":["$bucket_arn/*"]},
 {"Sid":"AllowEnableS3EventBridgeEvents","Effect":"Allow",
  "Action":["s3:PutBucketNotification","s3:GetBucketNotification"],"Resource":["$bucket_arn"]},
 {"Sid":"AllowPutValidationObject","Effect":"Allow","Action":["s3:PutObject"],
  "Resource":["$bucket_arn/malware-protection-resource-validation-object"]},
 {"Sid":"AllowCheckBucketOwnership","Effect":"Allow","Action":["s3:ListBucket"],"Resource":["$bucket_arn"]},
 {"Sid":"AllowMalwareScan","Effect":"Allow","Action":["s3:GetObject","s3:GetObjectVersion"],
  "Resource":["$bucket_arn/*"]}
]}
JSON
)

step "role $ROLE_GUARDDUTY"
if exists aws iam get-role --role-name "$ROLE_GUARDDUTY"; then ok "exists"; else
  change "create $ROLE_GUARDDUTY (trusted by GuardDuty Malware Protection for S3)" aws iam create-role \
    --role-name "$ROLE_GUARDDUTY" --assume-role-policy-document "$trust" \
    --description "GuardDuty scans uploads in $BUCKET_UPLOADS" --tags "$(tags_json)"
  (( PLAN )) || sleep 15   # a new role takes a few seconds before GuardDuty can use it
fi
change "set its inline policy (watch $BUCKET_UPLOADS through its managed EventBridge rule, read and tag objects)" \
  aws iam put-role-policy --role-name "$ROLE_GUARDDUTY" --policy-name "$ROLE_GUARDDUTY-Access" --policy-document "$policy"

step "malware protection plan on $BUCKET_UPLOADS (prefix tenants/, tag results)"
plan_id=""
for id in $(aws guardduty list-malware-protection-plans --region "$REGION" \
    --query 'MalwareProtectionPlans[].MalwareProtectionPlanId' --output text 2>/dev/null); do
  [[ $id == None ]] && continue
  b=$(aws guardduty get-malware-protection-plan --region "$REGION" --malware-protection-plan-id "$id" \
    --query 'ProtectedResource.S3Bucket.BucketName' --output text 2>/dev/null)
  [[ ${b//$'\r'/} == "$BUCKET_UPLOADS" ]] && plan_id=${id//$'\r'/}
done
if [[ -n $plan_id ]]; then ok "exists ($plan_id)"; else
  change "create the plan (scans new objects under tenants/, tags each GuardDutyMalwareScanStatus)" \
    aws guardduty create-malware-protection-plan --region "$REGION" --role "$role_arn" \
      --protected-resource "S3Bucket={BucketName=$BUCKET_UPLOADS,ObjectPrefixes=[tenants/]}" \
      --actions "Tagging={Status=ENABLED}" --tags "$TAG_KEY=$TAG_VALUE"
fi
if ! (( PLAN )); then
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    for id in $(aws guardduty list-malware-protection-plans --region "$REGION" \
        --query 'MalwareProtectionPlans[].MalwareProtectionPlanId' --output text); do
      s=$(aws guardduty get-malware-protection-plan --region "$REGION" --malware-protection-plan-id "${id//$'\r'/}" \
        --query '[ProtectedResource.S3Bucket.BucketName,Status]' --output text)
      [[ ${s//$'\r'/} == "$BUCKET_UPLOADS"* ]] && status=${s##*[[:space:]]}
    done
    [[ ${status:-} == ACTIVE ]] && break
    [[ ${status:-} == ERROR ]] && die "the plan is in ERROR; see its StatusReasons in the GuardDuty console"
    sleep 10
  done
  [[ ${status:-} == ACTIVE ]] && ok "plan ACTIVE" || die "the plan is not ACTIVE yet (${status:-unknown}); rerun later"
fi

step "\"scan\": true in the \"payzone\" key of $SSM_PREFIX/config"
current=$(aws ssm get-parameter --region "$REGION" --name "$SSM_PREFIX/config" --query Parameter.Value --output text) \
  || die "no $SSM_PREFIX/config yet. Run 03-ssm.sh first."
current=${current//$'\r'/}
next=$(printf '%s' "$current" | python3 -I -c '
import json, sys
c = json.load(sys.stdin)
if "payzone" not in c:
    sys.exit("no payzone key: run 15-payzone.sh first")
c["payzone"]["scan"] = True
print(json.dumps(c, separators=(",", ":")))
') || die "could not set scan"
next=${next//$'\r'/}
if [[ $next == "$current" ]]; then ok "already on"; else
  change "set payzone.scan = true (PayZone reads only files the scan passed); everything else unchanged" \
    aws ssm put-parameter --region "$REGION" --name "$SSM_PREFIX/config" --type String --overwrite --value "$next"
  for fn in "$FUNCTION_API" "$FUNCTION_ASSIST" "$FUNCTION_EVAL"; do
    change "restart $fn so it reads the new config" aws lambda update-function-configuration --region "$REGION" \
      --function-name "$fn" --description "AIsopach (config $(date -u +%Y-%m-%dT%H:%MZ))"
  done
fi
