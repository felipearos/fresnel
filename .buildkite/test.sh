#!/usr/bin/env bash
# CI's test step, for GitHub Actions (.github/workflows/ci.yml) and for the
# Buildkite fallback (.buildkite/pipeline.yml): typecheck, lint, then the tests.
# The host lock and the green-tree marks matter only on the Buildkite host; a
# GitHub runner is new each time and finds neither.
# main and the merge queue run the full suite, decided here and not by the
# selector, so a change to the selector cannot narrow the gate that tests it.
# Any other branch runs what ci/test-scope.ts says its change can reach.
set -euo pipefail

# One suite at a time on this host, whatever Buildkite dispatches. The step's
# concurrency group should already ensure it, but with two agents Buildkite
# twice started two test jobs in the same second (builds 96/97, 100/101), and
# the pair starved each other into timeouts. A second job waits here instead.
# Every command below gets `9>&-`: a process a test leaves behind must not
# inherit the lock and hold it after the job.
lock="${FRESNEL_CI_LOCK:-${XDG_RUNTIME_DIR:-/tmp}/fresnel-ci-test.lock}"
exec 9>"$lock"
if ! flock -n 9; then
  echo "--- waiting for the suite already running on this host"
  flock -w 1200 9 || { echo "the lock was held for 20 minutes; giving up" >&2; exit 1; }
fi

# upload.sh already asked, but this job may have queued behind the build that
# was testing the same tree: ask again now that the lock is ours.
if tested=$(.buildkite/green-tree.sh has 2>/dev/null 9>&-); then
  echo "--- this tree already passed the full suite: nothing to test"
  echo "  $tested"
  exit 0
fi

# A build of this tree that fails, whichever step and however it was started,
# takes its mark away: after a red rebuild the next build must run, not skip.
trap 'status=$?; [ "$status" -eq 0 ] || .buildkite/green-tree.sh forget 9>&- 2>/dev/null; exit "$status"' EXIT

# Typecheck, lint and every test passed: the next build of this tree skips.
# A mark that cannot be written costs that build a run, not this one its result.
full_suite() {
  bun run test 9>&-
  .buildkite/green-tree.sh mark 9>&- || echo "could not record this tree as green; the next build of it runs" >&2
}

bun install --frozen-lockfile 9>&-
bun run typecheck 9>&-
bun run lint 9>&-

case "${BUILDKITE_BRANCH:-}" in
  main | mergify/merge-queue/*)
    echo "--- full suite: ${BUILDKITE_BRANCH} gates main"
    full_suite
    exit 0
    ;;
esac

git fetch -q origin main 9>&-
base=$(git merge-base HEAD FETCH_HEAD)
# Captured first, so a failing selector fails the step instead of an empty scope.
out=$(bun ci/test-scope.ts "$base" 9>&-)
mapfile -t scope <<<"$out"

if [ "${scope[0]}" = "full" ]; then
  echo "--- full suite: ${scope[1]}"
  full_suite
elif [ "${scope[0]}" = "affected" ] && [ "${#scope[@]}" -gt 1 ]; then
  echo "--- affected tests since ${base:0:8}: $(( ${#scope[@]} - 1 )) paths, then what imports them"
  printf '  %s\n' "${scope[@]:1}"
  bun x vitest related --run "${scope[@]:1}" 9>&-
else
  echo "ci/test-scope.ts printed no scope: $out" >&2
  exit 1
fi
