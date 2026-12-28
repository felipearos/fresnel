#!/usr/bin/env bash
# `bun run typecheck`: the root project, the dashboard shell, the landing
# page and the service worker, at once and incrementally.
#
# They ran one after another, from scratch: 25-31 s of every CI build and of
# every loop's `typecheck` gate, 20 of them the root project. Each now keeps a
# build-info file in node_modules/.cache/tsc (per checkout, and kept between
# CI jobs with node_modules), so a run re-checks only what changed.
#
# The compiler is TypeScript 7, the native one, under the name `typescript7`:
# every loop runs this gate on the host they share, and over the four projects
# it takes 19 s of CPU cold against 99, and 5 against 20 when little changed.
# `typescript` stays at 6 for the tests and `ci/test-scope.ts`, which import
# its API. A checkout whose node_modules is older than this has no `typescript7`
# yet: it is checked with 6, slower and as strictly, rather than not at all.
#
# A build-info file tsc cannot read, or one written by another TypeScript
# version, is ignored and the project is checked in full. Each project's
# output is printed whole, in the order below, so parallel errors never
# interleave.
set -uo pipefail
cd "$(dirname "$0")/.."

tsc=(node_modules/typescript7/bin/tsc)
cache=node_modules/.cache/tsc7
if [ ! -e "${tsc[0]}" ]; then
  echo "no typescript7 in node_modules (bun install --frozen-lockfile adds it); checking with typescript 6" >&2
  tsc=(bun x tsc)
  cache=node_modules/.cache/tsc
fi
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

# name, then the arguments that pick the project.
projects=("root" "shell -p dashboard/ui" "site -p dashboard/site" "worker -p dashboard/app-worker")
pids=()
for project in "${projects[@]}"; do
  read -r name args <<<"$project"
  # shellcheck disable=SC2086 # $args is the project flag and its path, split on purpose.
  "${tsc[@]}" --noEmit --incremental --tsBuildInfoFile "$cache/$name.tsbuildinfo" $args >"$out/$name" 2>&1 &
  pids+=($!)
done

status=0
for i in "${!projects[@]}"; do
  read -r name _ <<<"${projects[$i]}"
  wait "${pids[$i]}" || status=1
  cat "$out/$name"
done
exit "$status"
