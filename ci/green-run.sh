#!/usr/bin/env bash
# Has a run of CI already passed the full suite on this tree?
#
#   ci/green-run.sh <owner/repo> <key>   the key is `green-tree.sh key`
#
# Prints the run's URL and exits 0 when one has; exits 1 otherwise.
#
# The merge queue tests a batch, Mergify squashes it onto main, and the push to
# main then ran the whole suite again on the tree that had just passed. The
# Buildkite host remembers such trees in a directory (green-tree.sh); GitHub's
# runners are new each time, so ci.yml's last job leaves an artifact named after
# the key instead. Not the Actions cache: a pull request's cache cannot be read
# from main.
#
# An artifact proves something only when this repository's own CI made it on a
# branch that runs everything: anyone may open a pull request from a fork, name
# its branch as they like and upload what they like. And the run must have
# ended green: a re-run that went red takes the proof away.
#
# Anything that goes wrong reads as "not known", and the suite runs.
set -uo pipefail

repo="${1:-}" key="${2:-}"
[ -n "$repo" ] && [[ "$key" =~ ^[0-9a-f]{40,64}$ ]] || exit 1

runs=$(gh api "repos/$repo/actions/artifacts?name=green-$key&per_page=20" --jq '
  .artifacts[] | select(.expired | not) | .workflow_run
  | select(.repository_id != null and .repository_id == .head_repository_id)
  | select(.head_branch == "main" or (.head_branch // "" | startswith("mergify/merge-queue/")))
  | .id' 2>/dev/null) || exit 1

for run in $runs; do
  # The queue merges as soon as the last job reports, which can be a moment
  # before the run itself is marked completed.
  for _ in 1 2 3 4 5 6; do
    seen=$(gh api "repos/$repo/actions/runs/$run" --jq '"\(.status) \(.conclusion) \(.path) \(.html_url)"' 2>/dev/null) || break
    read -r status conclusion path url <<<"$seen"
    if [ "$status" = completed ]; then
      if [ "$conclusion" = success ] && [ "$path" = .github/workflows/ci.yml ]; then echo "$url"; exit 0; fi
      break
    fi
    sleep "${FRESNEL_CI_GREEN_POLL:-5}"
  done
done
exit 1
