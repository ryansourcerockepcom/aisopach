#!/usr/bin/env bash
# 12. The app: upload a built dist/ to the app bucket and refresh CloudFront. Hashed assets are cached for a year;
# index.html and the icons are revalidated every time, so a new version shows on the next load.
#   deploy/12-app.sh [--apply] [DIST]   DIST defaults to applications/app/dist, built with
#   VITE_API_BASE=https://$API_DOMAIN pnpm build (applications/app).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
DIST="$HERE/../applications/app/dist"
args=()
for a in "$@"; do case $a in --apply|--plan) args+=("$a") ;; *) DIST=$a ;; esac; done
init "${args[@]}"

[[ -f $DIST/index.html ]] || die "$DIST/index.html is missing: build the app first"
grep -rqs "$API_DOMAIN" "$DIST/assets" || die "$DIST was built without VITE_API_BASE=https://$API_DOMAIN"

step "bucket $BUCKET_APP"
exists aws s3api head-bucket --bucket "$BUCKET_APP" || (( PLAN )) || die "$BUCKET_APP is missing: run 02-storage.sh"
change "upload hashed assets (cached a year)" aws s3 sync "$DIST/assets" "s3://$BUCKET_APP/assets" \
  --cache-control "public,max-age=31536000,immutable" --only-show-errors
change "upload index.html and icons (revalidated)" aws s3 sync "$DIST" "s3://$BUCKET_APP" --exclude "assets/*" \
  --cache-control "no-cache" --only-show-errors
change "remove files no longer in the build" aws s3 sync "$DIST" "s3://$BUCKET_APP" --delete --size-only \
  --only-show-errors

step "distribution $CDN_APP"
DIST_ID=$(read_or_empty aws cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='$CDN_APP'].Id | [0]" --output text)
if [[ -z $DIST_ID || $DIST_ID == None ]]; then
  (( PLAN )) && ok "not created yet (10-cdn.sh): nothing to refresh" || die "$CDN_APP is missing: run 10-cdn.sh"
else
  change "refresh index.html on $DIST_ID" aws cloudfront create-invalidation --distribution-id "$DIST_ID" \
    --paths "/index.html" "/" --query Invalidation.Id --output text
fi
echo "== done: https://$APP_DOMAIN"
