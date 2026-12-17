#!/usr/bin/env bash
# Helpers for the AIsopach Forecast deploy scripts. Source it, don't run it.
#
# The Fifth Meridian pattern: look a resource up (read-only), create it only if missing, then bring it to the desired
# state; a second run changes nothing. Plan mode is the default and makes read-only calls only. --apply makes changes,
# and only when names.env says NAMES_CONFIRMED=yes. Write calls go through `change`, which logs its description, never
# its command line, so no secret is printed.
# shellcheck disable=SC2034
set -euo pipefail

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
