#!/usr/bin/env bash
# 2. Buckets. Uploads: private, public access blocked, encrypted, uploads expire after UPLOAD_EXPIRE_DAYS, and CORS
# lets only the app's origin PUT to a presigned URL. App: private, served only through CloudFront (a later script).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

ensure_bucket() {
  local b=$1
  step "bucket $b"
  if exists aws s3api head-bucket --bucket "$b"; then ok "exists"; else
    change "create $b in $REGION" aws s3api create-bucket --bucket "$b" --region "$REGION" \
      --create-bucket-configuration "LocationConstraint=$REGION"
  fi
  change "block all public access on $b" aws s3api put-public-access-block --bucket "$b" \
    --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  change "default encryption (SSE-S3) on $b" aws s3api put-bucket-encryption --bucket "$b" \
    --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
  change "objects owned by the bucket owner on $b" aws s3api put-bucket-ownership-controls --bucket "$b" \
    --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
  change "tag $b" aws s3api put-bucket-tagging --bucket "$b" \
    --tagging "TagSet=[{Key=$TAG_KEY,Value=$TAG_VALUE}]"
}

ensure_bucket "$BUCKET_UPLOADS"
change "uploads expire after $UPLOAD_EXPIRE_DAYS days" aws s3api put-bucket-lifecycle-configuration \
  --bucket "$BUCKET_UPLOADS" --lifecycle-configuration "{\"Rules\":[{\"ID\":\"expire-uploads\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"tenants/\"},\"Expiration\":{\"Days\":$UPLOAD_EXPIRE_DAYS},\"AbortIncompleteMultipartUpload\":{\"DaysAfterInitiation\":1}}]}"
change "CORS: PUT and GET from https://$APP_DOMAIN only (GET: shared team projects)" aws s3api put-bucket-cors --bucket "$BUCKET_UPLOADS" \
  --cors-configuration "{\"CORSRules\":[{\"AllowedOrigins\":[\"https://$APP_DOMAIN\"],\"AllowedMethods\":[\"PUT\",\"GET\"],\"AllowedHeaders\":[\"content-type\",\"content-length\"],\"MaxAgeSeconds\":3000}]}"

ensure_bucket "$BUCKET_APP"
