#!/usr/bin/env bash
# `bun run test:changed`: the tests this change can reach, for a gate run on the
# host of the live loops. The same selection CI makes for a branch
# (ci/test-scope.ts), but over the files as they are now, committed or not.
#
# Each loop ran the whole suite before every pull request, on the host all the
# loops share, and CI then tested the same tree on GitHub's machines. That
# local run is what loaded the host. Nothing merges on this script's word: the
# branch's CI makes this selection again and the merge queue runs everything.
#
# When the change can reach every test, or every one but the demo's browser
# suites, a busy host (one-minute load above its cores) leaves them to CI, whose
# runners are not this machine: it runs no test and exits 3, so that it is never
# read as a pass. `bun run test` still runs everything.
#
#   exit 0   the selected tests passed, or the whole suite (or most of it) did
#   exit 3   the whole suite is needed, or most of it, and was left to CI
#   other    a test failed, or the selection could not be made
set -euo pipefail
cd "$(dirname "$0")/.."

base="${1:-origin/main}"
if [ "$#" -eq 0 ]; then
  # A fetch that fails costs precision, not safety: an older base selects more.
  git fetch -q origin main || echo "could not fetch origin/main; comparing with the last one fetched" >&2
fi

# Captured first, so a failing selector fails the gate instead of an empty scope.
out=$(bun ci/test-scope.ts --worktree "$base")
mapfile -t scope <<<"$out"

case "${scope[0]}" in
  affected)
    [ "${#scope[@]}" -gt 1 ] || { echo "ci/test-scope.ts named no test: $out" >&2; exit 1; }
    echo "--- the tests this change can reach"
    exec bun x vitest related --run "${scope[@]:1}"
    ;;
  full | most)
    if [ "${scope[0]}" = full ]; then
      echo "--- the whole suite is needed: ${scope[1]}"
    else
      [ "${#scope[@]}" -gt 2 ] || { echo "ci/test-scope.ts named no suite to leave out: $out" >&2; exit 1; }
      echo "--- every suite but the demo's browser ones ($(( ${#scope[@]} - 2 ))) is needed: ${scope[1]}"
    fi
    cores=$(nproc)
    load="${FRESNEL_TEST_LOAD1:-$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo 0)}"
    if [ "${load%%.*}" -ge "$cores" ]; then
      echo "NOT TESTED: the load is $load on $cores cores, so the suite is left to CI. Say so in the pull request."
      exit 3
    fi
    exec bun run test "${scope[@]:2}"
    ;;
  *)
    echo "ci/test-scope.ts printed no scope: $out" >&2
    exit 1
    ;;
esac
