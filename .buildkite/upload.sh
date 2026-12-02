#!/usr/bin/env bash
# Uploads .buildkite/pipeline.yml, or nothing when the build cannot change a
# result. The pipeline's Buildkite settings run this when it exists (and the
# old inline upload otherwise, for branches cut before it).
#
# The loops push their journal and learnings straight to main, dozens of times
# a day. Markdown no test reads cannot change the result, so such a push
# uploads no steps and its build passes in seconds. Deciding here, not in the
# test step, keeps those builds out of the test step's concurrency group,
# where each one used to wait for a full suite ahead of it just to exit.
#
# Pull requests and merge-queue branches always upload: their check is
# required. A commit without a parent always uploads: there is nothing to
# diff against.
set -euo pipefail

if [ "${BUILDKITE_PULL_REQUEST:-false}" = "false" ] && [ "${BUILDKITE_BRANCH:-}" = "main" ] \
  && changed=$(git diff --name-only HEAD~1 HEAD 2>/dev/null) \
  && ! grep -qvE '^(journal|learnings)/' <<<"$changed"; then
  echo "journal/learnings-only push to main: nothing to test"
  exit 0
fi

buildkite-agent pipeline upload
