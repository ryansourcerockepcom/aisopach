#!/usr/bin/env bash
# Checks our copy of Christian Lehinger's Authentication module against where it came from (NOTICE.md).
#
#   vendor-check.sh SHARED_TOOLS_CHECKOUT          read-only (the default)
#   vendor-check.sh --copy SHARED_TOOLS_CHECKOUT   the first vendoring only
#
# Read-only, it:
#   1. checks the tag names the release commit;
#   2. recomputes his source digest (deployment/artifacts.py source_digest()) over the tag's tree and checks it equals
#      release-status.json's moduleSourceSha256 and the one recorded here;
#   3. lists every file where our copy differs from the tag, which must be the list in NOTICE.md.
# --copy writes the tag's tree here, without verification/ (his live evidence, not ours). It refuses once a copy exists:
# the copy is ours now, and a later release of his is merged by hand (plan R1).
#
# The checkout is only read (git archive). Nothing in it is changed.
set -euo pipefail

readonly TAG=authentication-v0.1.8
readonly COMMIT=f8b7f183f13cdecd884cf29526a78341ff88de76
readonly MODULE_SHA=e5c04d41267b1f58249d45515a3c906c688a46ade0554e41d6b176bff75d9a56

die() { printf 'vendor-check: %s\n' "$*" >&2; exit 1; }

here=$(cd "$(dirname "$0")" && pwd)
copy=0
if [[ ${1:-} == --copy ]]; then
  copy=1
  shift
fi
[[ $# -eq 1 ]] || die "usage: vendor-check.sh [--copy] SHARED_TOOLS_CHECKOUT"
src=$1
[[ -d $src/.git || -f $src/.git ]] || die "$src is not a git checkout"
command -v python >/dev/null 2>&1 || die "python is needed for the digest"

commit=$(git -C "$src" rev-parse "$TAG^{commit}") || die "no tag $TAG in $src"
[[ $commit == "$COMMIT" ]] || die "$TAG is $commit, not $COMMIT"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# autocrlf off: the archive must carry the blobs' own bytes, as his Linux build saw them.
git -C "$src" -c core.autocrlf=false archive "$TAG" Authentication | tar -C "$tmp" -xf -
tree=$tmp/Authentication

# His source_digest(), in posix paths: SHA-256 over the JSON list of (path, SHA-256) for every file of runtime, ui,
# deployment, contracts and fixtures (no target, node_modules, dist or __pycache__), then build-toolchain.json and deploy.py.
digest() {
  python -I - "$1" <<'PY'
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
def sha(b): return hashlib.sha256(b).hexdigest()
entries = []
for folder in ('runtime', 'ui', 'deployment', 'contracts', 'fixtures'):
    paths = [p for p in (root / folder).rglob('*') if p.is_file()]
    # Ordered by path parts, as his Python's PosixPath sorts (a plain string sort gives another digest).
    for p in sorted(paths, key=lambda p: p.relative_to(root).parts):
        rel = p.relative_to(root)
        if not any(x in ('target', 'node_modules', 'dist', '__pycache__') for x in rel.parts):
            entries.append((rel.as_posix(), sha(p.read_bytes())))
for name in ('build-toolchain.json', 'deploy.py'):
    entries.append((name, sha((root / name).read_bytes())))
print(sha(json.dumps(entries, separators=(',', ':')).encode()))
PY
}

got=$(digest "$tree")
released=$(python -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["moduleSourceSha256"])' "$tree/release-status.json")
[[ $got == "$MODULE_SHA" ]] || die "the tag's source digest is $got, not $MODULE_SHA"
[[ $released == "$MODULE_SHA" ]] || die "release-status.json says $released, not $MODULE_SHA"
printf 'ok   %s is %s, source digest %s\n' "$TAG" "${COMMIT:0:7}" "${MODULE_SHA:0:8}"

if (( copy )); then
  [[ ! -e $here/runtime ]] || die "a copy is already here; the copy is ours now, so merge a later release by hand"
  rm -rf "$tree/verification"
  cp -R "$tree"/. "$here"/
  printf 'done copied %s into %s (verification/ left out)\n' "$TAG" "$here"
  exit 0
fi

# Our changes: every file that differs from the tag, or that only one side has. NOTICE.md, this script and
# LICENSE-PENDING.md are ours; verification/ is left out on purpose.
ours=$(digest "$here" 2>/dev/null || true)
printf 'note our copy digest %s (differs from the release once we change anything; NOTICE.md lists why)\n' "${ours:0:8}"
rm -rf "$tree/verification"
diff -rq --exclude=target --exclude=node_modules --exclude=NOTICE.md --exclude=LICENSE-PENDING.md \
  --exclude=vendor-check.sh "$tree" "$here" | sed -e "s#$tmp/Authentication#tag#g" -e "s#$here#ours#g" || true
