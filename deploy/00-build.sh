#!/usr/bin/env bash
# 0. Build the five arm64 Lambda zips in CodeBuild (services/lambdas/buildspec.yml), natively on Amazon Linux 2023,
# because a Windows PC (Smart App Control, no make) cannot. Creates the build bucket, role and project if missing,
# uploads the current commit as source, runs the build, and unpacks its output into out/ for 05-lambda.sh and
# 08-auth-lambdas.sh. Plan mode only reads.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"
ROOT=$(cd "$HERE/.." && pwd)
PY=$(command -v python3 >/dev/null && python3 -c 'print(1)' >/dev/null 2>&1 && echo python3 || echo python)

step "bucket $BUCKET_BUILD"
if exists aws s3api head-bucket --bucket "$BUCKET_BUILD"; then ok "exists"; else
  change "create $BUCKET_BUILD in $REGION" aws s3api create-bucket --bucket "$BUCKET_BUILD" --region "$REGION" \
    --create-bucket-configuration "LocationConstraint=$REGION"
fi
change "block all public access on $BUCKET_BUILD" aws s3api put-public-access-block --bucket "$BUCKET_BUILD" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
change "default encryption on $BUCKET_BUILD" aws s3api put-bucket-encryption --bucket "$BUCKET_BUILD" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
change "build zips expire after 30 days" aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET_BUILD" \
  --lifecycle-configuration '{"Rules":[{"ID":"expire","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":30}}]}'
change "tag $BUCKET_BUILD" aws s3api put-bucket-tagging --bucket "$BUCKET_BUILD" \
  --tagging "TagSet=[{Key=$TAG_KEY,Value=$TAG_VALUE}]"

trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"codebuild.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
policy=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogGroup","logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/aws/codebuild/$BUILD_PROJECT*"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:GetObjectVersion","s3:PutObject"],
  "Resource":"arn:aws:s3:::$BUCKET_BUILD/*"},
 {"Effect":"Allow","Action":["s3:GetBucketLocation","s3:GetBucketAcl"],"Resource":"arn:aws:s3:::$BUCKET_BUILD"}
]}
JSON
)
step "role $ROLE_BUILD"
if exists aws iam get-role --role-name "$ROLE_BUILD"; then ok "exists"; else
  change "create $ROLE_BUILD" aws iam create-role --role-name "$ROLE_BUILD" \
    --assume-role-policy-document "$trust" --tags "Key=$TAG_KEY,Value=$TAG_VALUE"
fi
change "set its inline policy (its logs, $BUCKET_BUILD only)" aws iam put-role-policy --role-name "$ROLE_BUILD" \
  --policy-name "$ROLE_BUILD-Access" --policy-document "$policy"

step "project $BUILD_PROJECT"
have=$(read_or_empty aws codebuild batch-get-projects --region "$REGION" --names "$BUILD_PROJECT" \
  --query 'projects[0].name' --output text)
if [[ $have == "$BUILD_PROJECT" ]]; then ok "exists"; else
  (( PLAN )) || sleep 10   # a new role takes a few seconds to be usable by CodeBuild
  change "create $BUILD_PROJECT ($BUILD_IMAGE, $BUILD_COMPUTE)" aws codebuild create-project --region "$REGION" \
    --name "$BUILD_PROJECT" --service-role "arn:aws:iam::$ACCOUNT_ID:role/$ROLE_BUILD" \
    --source "type=S3,location=$BUCKET_BUILD/source/source.zip,buildspec=services/lambdas/buildspec.yml" \
    --artifacts "type=S3,location=$BUCKET_BUILD,path=output,name=out.zip,packaging=ZIP,namespaceType=NONE,overrideArtifactName=false" \
    --environment "type=ARM_CONTAINER,image=$BUILD_IMAGE,computeType=$BUILD_COMPUTE" \
    --timeout-in-minutes 60 --tags "key=$TAG_KEY,value=$TAG_VALUE"
fi

if (( PLAN )); then ok "plan: would upload $(git -C "$ROOT" rev-parse --short HEAD), build, and unpack to out/"; exit 0; fi

step "build $(git -C "$ROOT" rev-parse --short HEAD)"
src=$(mktemp -d)
git -C "$ROOT" archive --format=zip -o "$src/source.zip" HEAD
aws s3 cp "$src/source.zip" "s3://$BUCKET_BUILD/source/source.zip" --only-show-errors
id=$(aws codebuild start-build --region "$REGION" --project-name "$BUILD_PROJECT" --query build.id --output text)
echo "   started $id (about 10-20 minutes)"
while :; do
  st=$(aws codebuild batch-get-builds --region "$REGION" --ids "$id" --query 'builds[0].buildStatus' --output text)
  [[ $st == IN_PROGRESS ]] || break
  sleep 30
done
[[ $st == SUCCEEDED ]] || die "build $id ended $st: see CloudWatch logs /aws/codebuild/$BUILD_PROJECT"
aws s3 cp "s3://$BUCKET_BUILD/output/out.zip" "$src/out.zip" --only-show-errors
rm -rf "$ROOT/out"; mkdir -p "$ROOT/out"
"$PY" -I -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$src/out.zip" "$ROOT/out"
ls "$ROOT"/out/*/bootstrap.zip
ok "out/ ready for 05-lambda.sh and 08-auth-lambdas.sh"
