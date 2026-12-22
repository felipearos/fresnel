#!/usr/bin/env bash
# Remembers which trees passed typecheck, lint and the full suite on this
# host, so the same tree is not tested twice.
#
# The merge queue tests a batch on a `mergify/merge-queue/*` branch, Mergify
# squashes it onto main, and the push to main then ran the whole suite again
# on the tree that had passed minutes earlier (builds 363 and 364: the same
# tree, 357 s each), holding the test step's concurrency group while branch
# builds waited behind it.
#
#   green-tree.sh has    exit 0 when HEAD's tree is known green, and say which
#                        build proved it; exit 1 otherwise
#   green-tree.sh mark   record HEAD's tree as green
#   green-tree.sh forget drop HEAD's mark, if it has one
#   green-tree.sh key    print the key alone. GitHub's runners keep no marks:
#                        there the record is an artifact named after the key
#                        (.github/workflows/ci.yml, ci/green-run.sh)
#
# The key is HEAD's tree without journal/ and learnings/ (the loops push those
# to main all day and no test reads them, as in upload.sh and
# ci/test-scope.ts), plus the bun version. Marks older than a week are
# dropped: the rest of the host (node, chromium, git, bubblewrap) drifts too.
#
# Only a checkout whose tracked files are HEAD's can be marked: a run by hand
# over uncommitted edits proves nothing about the commit. And a build that
# fails forgets the mark (test.sh), so a rebuild that goes red is not followed
# by builds that skip to green.
#
# Anything that goes wrong reads as "not known green", and the suite runs: a
# broken cache costs a run, never a skipped one. A build someone rebuilt by
# hand always runs, or a rebuild could never re-test a tree.
set -uo pipefail

dir="${FRESNEL_CI_GREEN_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/fresnel-ci/green-trees}"

key() {
  local tree bun_version
  tree=$(git ls-tree -r HEAD) || return 1
  bun_version=$(bun --version) || return 1
  [ -n "$tree" ] && [ -n "$bun_version" ] || return 1
  { grep -vE $'\t(journal|learnings)/' <<<"$tree"; echo "bun $bun_version"; } | git hash-object --stdin
}

case "${1:-}" in
  has)
    [ -z "${BUILDKITE_REBUILT_FROM_BUILD_ID:-}" ] || exit 1
    k=$(key) && [ -n "$k" ] || exit 1
    # -mtime -7: a mark older than a week no longer counts.
    [ -n "$(find "$dir/$k" -maxdepth 0 -type f -mtime -7 2>/dev/null)" ] || exit 1
    cat "$dir/$k"
    ;;
  mark)
    git diff --quiet HEAD 2>/dev/null || exit 1
    k=$(key) && [ -n "$k" ] || exit 1
    mkdir -p "$dir" || exit 1
    # Written whole, then renamed: the other agent's upload may read it now.
    tmp=$(mktemp "$dir/.mark.XXXXXX") || exit 1
    echo "${BUILDKITE_BUILD_URL:-a run outside Buildkite} (${BUILDKITE_BRANCH:-no branch}, $(date -u +%FT%TZ))" >"$tmp" && mv -f "$tmp" "$dir/$k" || { rm -f "$tmp"; exit 1; }
    find "$dir" -maxdepth 1 -type f -mtime +7 -delete 2>/dev/null || true
    ;;
  forget)
    k=$(key) && [ -n "$k" ] || exit 1
    rm -f "$dir/$k"
    ;;
  key)
    k=$(key) && [ -n "$k" ] || exit 1
    echo "$k"
    ;;
  *)
    echo "usage: green-tree.sh has|mark|forget|key" >&2
    exit 2
    ;;
esac
