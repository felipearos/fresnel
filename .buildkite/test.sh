#!/usr/bin/env bash
# CI's test step, for GitHub Actions (.github/workflows/ci.yml) and for the
# Buildkite fallback (.buildkite/pipeline.yml): typecheck, lint, then the tests.
# The host lock and the green-tree marks matter only on the Buildkite host; a
# GitHub runner is new each time and finds neither.
# main and the merge queue run the full suite, decided here and not by the
# selector, so a change to the selector cannot narrow the gate that tests it.
# Any other branch runs what ci/test-scope.ts says its change can reach.
#
# On GitHub Actions the work is split over jobs, each its own call of this
# script (Buildkite and a run by hand set neither, and do it all here):
#   FRESNEL_CI_PART   `check` for typecheck and lint, `suite` for the tests
#   FRESNEL_CI_SHARD  `<n>/<count>`: which part of the tests
#                     (test-support/test-shards.ts). The scope is worked out
#                     in every shard, from the same two commits.
#   FRESNEL_CI_BASE   the commit to compare a branch with, when HEAD is GitHub's
#                     merge of a pull request into main (`HEAD^1`). It needs no
#                     history; without it, the merge base with main is looked up.
set -euo pipefail

part="${FRESNEL_CI_PART:-all}"
case "$part" in all | check | suite) ;; *) echo "FRESNEL_CI_PART is '$part', not check or suite" >&2; exit 2 ;; esac
shard=()
if [ -n "${FRESNEL_CI_SHARD:-}" ]; then shard=("--shard=$FRESNEL_CI_SHARD"); fi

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
# A part of the work proves nothing about the tree, so it leaves no mark.
full_suite() {
  bun run test ${shard[@]+"${shard[@]}"} 9>&-
  if [ "$part" != all ] || [ "${#shard[@]}" -gt 0 ]; then return 0; fi
  .buildkite/green-tree.sh mark 9>&- || echo "could not record this tree as green; the next build of it runs" >&2
}

bun install --frozen-lockfile 9>&-
if [ "$part" != suite ]; then
  bun run typecheck 9>&-
  bun run lint 9>&-
fi
if [ "$part" = check ]; then exit 0; fi

case "${BUILDKITE_BRANCH:-}" in
  main | mergify/merge-queue/*)
    echo "--- full suite: ${BUILDKITE_BRANCH} gates main"
    full_suite
    exit 0
    ;;
esac

if [ -n "${FRESNEL_CI_BASE:-}" ] && git rev-parse -q --verify 'HEAD^2' >/dev/null; then
  base=$(git rev-parse --verify "$FRESNEL_CI_BASE^{commit}")
else
  # A shallow checkout of anything but such a merge has no merge base to find.
  if [ "$(git rev-parse --is-shallow-repository)" = true ]; then git fetch -q --unshallow origin 9>&-; fi
  git fetch -q origin main 9>&-
  base=$(git merge-base HEAD FETCH_HEAD)
fi
# Captured first, so a failing selector fails the step instead of an empty scope.
out=$(bun ci/test-scope.ts "$base" 9>&-)
mapfile -t scope <<<"$out"

if [ "${scope[0]}" = "full" ]; then
  echo "--- full suite: ${scope[1]}"
  full_suite
elif [ "${scope[0]}" = "most" ] && [ "${#scope[@]}" -gt 2 ]; then
  echo "--- every suite but the demo's browser ones ($(( ${#scope[@]} - 2 ))): ${scope[1]}"
  # Never marked as a green tree: it is not the full suite.
  bun run test ${shard[@]+"${shard[@]}"} "${scope[@]:2}" 9>&-
elif [ "${scope[0]}" = "affected" ] && [ "${#scope[@]}" -gt 1 ]; then
  echo "--- affected tests since ${base:0:8}: $(( ${#scope[@]} - 1 )) paths, then what imports them"
  printf '  %s\n' "${scope[@]:1}"
  if [ "${#shard[@]}" -gt 0 ]; then
    # A small change can leave a shard with no test of its own.
    bun x vitest related --run "${shard[@]}" --passWithNoTests "${scope[@]:1}" 9>&-
  else
    bun x vitest related --run "${scope[@]:1}" 9>&-
  fi
else
  echo "ci/test-scope.ts printed no scope: $out" >&2
  exit 1
fi
