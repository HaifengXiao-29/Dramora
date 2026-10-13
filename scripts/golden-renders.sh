#!/usr/bin/env bash
# Regenerates the golden English renders for a diff (review item R-14,
# reviewer G-1). The repository keeps only their sha256 fingerprints
# (tests/golden/fingerprints.json, checked by tests/i18n-english-golden*.test.ts);
# the renders go to tests/golden/renders/ (gitignored).
#
#   scripts/golden-renders.sh            render the working tree
#   scripts/golden-renders.sh <commit>   also render <commit> and diff the two
#
# <commit> must have the golden tests too (any commit since R-14 phase 1);
# use the last commit whose fingerprints matched, usually HEAD. It is checked
# out in a throwaway worktree that shares this checkout's node_modules.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
out="$root/tests/golden/renders"

render() { # <checkout> <output dir>
  rm -rf "$2"
  mkdir -p "$2"
  # A run with differences fails; the renders are written either way.
  (cd "$1" && GOLDEN_RENDER=1 GOLDEN_RENDER_DIR="$2" npx vitest run tests/i18n-english-golden*.test.ts >/dev/null 2>&1) || true
  echo "rendered $(find "$2" -type f | wc -l | tr -d ' ') files into ${2#"$root"/}"
}

render "$root" "$out/working"

if [ "$#" -eq 0 ]; then exit 0; fi

sha="$(git rev-parse --short "$1^{commit}")"
tmp="$(mktemp -d)"
trap 'git worktree remove --force "$tmp" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
git worktree add --detach "$tmp" "$sha" >/dev/null
ln -s "$root/node_modules" "$tmp/node_modules"
render "$tmp" "$out/$sha"

if diff -rq "$out/$sha" "$out/working" >/dev/null; then
  echo "no differences between $sha and the working tree"
else
  echo "differences ($sha → working tree):"
  diff -rq "$out/$sha" "$out/working" | sed "s|$out/||g"
  echo "see one with: diff -u tests/golden/renders/$sha/<file> tests/golden/renders/working/<file>"
fi
