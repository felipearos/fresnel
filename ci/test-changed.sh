#!/usr/bin/env bash
# `bun run test:changed`: the tests this checkout's changes can reach, for a
# loop's `test` gate and anyone about to open a pull request.
#
# The gate was the whole suite: over an hour of one core, on a host where up to
# ten loops run theirs at once, so a run took 7 minutes at the median and 35 at
# the 95th percentile. CI asks ci/test-scope.ts what a branch has to run; this
# asks the same, and leaves the demo's browser suites the branch did not edit to
# the branch's own CI build. main and the merge queue run everything.
#
# Anything that keeps the selection from being made runs the whole suite.
# Further arguments go to vitest.
set -uo pipefail
cd "$(dirname "$0")/.."

git fetch -q origin main 2>/dev/null || echo "could not fetch origin/main; comparing with the last one fetched" >&2
if base=$(git merge-base HEAD origin/main) && out=$(bun ci/test-scope.ts "$base" --local); then
  mapfile -t scope <<<"$out"
  if [ "${scope[1]:-}" = "related" ] || [ "${scope[1]:-}" = "run" ]; then
    echo "--- since ${base:0:8}: ${scope[0]}"
    exec bun x vitest "${scope[@]:1}" "$@"
  fi
fi
echo "--- the whole suite: what changed could not be worked out"
exec bun run test "$@"
