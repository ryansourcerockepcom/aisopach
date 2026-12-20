#!/usr/bin/env bash
# 15. PayZone on. Writes the "payzone" key of $SSM_PREFIX/config with the prices Ryan confirmed on 2026-12-20: $49 a
# run, $2 a well for a quick look and $4 for a full evaluation, the AI's cost x3 (markupBps 20000), and no charge at
# all for the admins (owner mode). PayZone reads the model and the token prices from the "assist" key, so when that
# key is absent this adds it too: Claude Opus 5.5 at its published prices (checked 2026-12-20: $4 in, $20 out,
# $0.20 cache read, $5 cache write per million tokens), the same x3. That also switches on the import assistant's
# column mapping and PDF reading at cost x3. Then restarts ais-api, ais-assist and ais-eval so they read it.
# Creates nothing. Needs the Anthropic key at $SSM_PREFIX/anthropic/api-key (03-ssm.sh checks it).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
init "$@"

command -v python3 >/dev/null || die "python3 is needed to edit the config JSON"

step "the Anthropic key"
if exists aws ssm get-parameter --region "$REGION" --name "$SSM_PREFIX/anthropic/api-key"; then ok "present"; else
  echo "   missing: put the key at $SSM_PREFIX/anthropic/api-key (SecureString) before anyone runs PayZone."
fi

step "\"payzone\" (and \"assist\" if absent) in $SSM_PREFIX/config"
current=$(aws ssm get-parameter --region "$REGION" --name "$SSM_PREFIX/config" --query Parameter.Value --output text) \
  || die "no $SSM_PREFIX/config yet. Run 03-ssm.sh first."
current=${current//$'\r'/}
next=$(printf '%s' "$current" | python3 -I -c '
import json, sys
c = json.load(sys.stdin)
c["payzone"] = {"baseFeeCents": 4900, "perWellQuickCents": 200, "perWellFullCents": 400, "markupBps": 20000,
                "ownerFree": True}
c.setdefault("assist", {
    "model": "claude-opus-5-5", "map_effort": "low", "extract_effort": "high",
    "prices": [{"model": "claude-opus-5-5", "input_per_mtok": 4000000, "output_per_mtok": 20000000,
                "cache_read_per_mtok": 200000, "cache_write_per_mtok": 5000000}],
    "markup_bps": 20000, "map_estimate_micros": 50000, "extract_estimate_micros": 500000, "max_tokens": 16000,
    "fallbacks": True})
print(json.dumps(c, separators=(",", ":")))
')
next=${next//$'\r'/}
if [[ $next == "$current" ]]; then ok "already set"; else
  had_assist=$(printf '%s' "$current" | python3 -I -c 'import json,sys; print("assist" in json.load(sys.stdin))')
  change "set payzone (\$49 + \$2/\$4 a well + AI x3, admins free)$([[ $had_assist == True ]] || echo ' and assist (Opus 5.5, x3)'); everything else unchanged" \
    aws ssm put-parameter --region "$REGION" --name "$SSM_PREFIX/config" --type String --overwrite --value "$next"
  for fn in "$FUNCTION_API" "$FUNCTION_ASSIST" "$FUNCTION_EVAL"; do
    change "restart $fn so it reads the new config" aws lambda update-function-configuration --region "$REGION" \
      --function-name "$fn" --description "AIsopach (config $(date -u +%Y-%m-%dT%H:%MZ))"
  done
fi
