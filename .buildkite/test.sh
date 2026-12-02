#!/usr/bin/env bash
# The test step (.buildkite/pipeline.yml): typecheck, lint, then the tests
# ci/test-scope.ts picks. A branch runs what its change can reach; main and
# the merge queue run everything, so main only ever gets a fully tested tree.
set -euo pipefail

# One suite at a time on this host, whatever Buildkite dispatches. The step's
# concurrency group should already ensure it, but with two agents Buildkite
# twice started two test jobs in the same second (builds 96/97, 100/101), and
# the pair starved each other into timeouts. A second job waits here instead.
lock="${FRESNEL_CI_LOCK:-${XDG_RUNTIME_DIR:-/tmp}/fresnel-ci-test.lock}"
exec 9>"$lock"
if ! flock -n 9; then
  echo "--- waiting for the suite already running on this host"
  flock 9
fi

bun install --frozen-lockfile
bun run typecheck
bun run lint

git fetch -q origin main
base=$(git merge-base HEAD FETCH_HEAD)
mapfile -t scope < <(bun ci/test-scope.ts "$base")

if [ "${scope[0]}" = "full" ]; then
  echo "--- full suite: ${scope[1]}"
  bun run test
else
  echo "--- affected tests since ${base:0:8}: $(( ${#scope[@]} - 1 )) paths, then what imports them"
  printf '  %s\n' "${scope[@]:1}"
  bun x vitest related --run "${scope[@]:1}"
fi
