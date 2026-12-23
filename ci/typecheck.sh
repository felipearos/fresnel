#!/usr/bin/env bash
# `bun run typecheck`: the root project, the dashboard shell, the landing
# page and the service worker, at once and incrementally.
#
# They ran one after another, from scratch: 25-31 s of every CI build and of
# every loop's `typecheck` gate, 20 of them the root project. Each now keeps a
# build-info file in node_modules/.cache/tsc (per checkout, and kept between
# CI jobs with node_modules), so a run re-checks only what changed: about 6 s
# for the root project against 22 s cold, on a loaded host.
#
# A build-info file tsc cannot read, or one written by another TypeScript
# version, is ignored and the project is checked in full. Each project's
# output is printed whole, in the order below, so parallel errors never
# interleave.
set -uo pipefail
cd "$(dirname "$0")/.."

cache=node_modules/.cache/tsc
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

# name, then the arguments that pick the project.
projects=("root" "shell -p dashboard/ui" "site -p dashboard/site" "worker -p dashboard/app-worker")
pids=()
for project in "${projects[@]}"; do
  read -r name args <<<"$project"
  # shellcheck disable=SC2086 # $args is the project flag and its path, split on purpose.
  bun x tsc --noEmit --incremental --tsBuildInfoFile "$cache/$name.tsbuildinfo" $args >"$out/$name" 2>&1 &
  pids+=($!)
done

status=0
for i in "${!projects[@]}"; do
  read -r name _ <<<"${projects[$i]}"
  wait "${pids[$i]}" || status=1
  cat "$out/$name"
done
exit "$status"
