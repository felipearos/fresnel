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
# Only `main` ever skips this way: a pull request's or a merge-queue branch's
# check is required, so a journal-only change there uploads unless its tree
# is already known green (below). A commit without a parent always uploads:
# there is nothing to diff against.
#
# Only HEAD~1..HEAD is diffed. Should a code commit's build be superseded by
# a journal push before it runs, main's newest tree goes green untested; the
# merge queue already tested that code before it landed (README: skip and
# cancel superseded builds).
set -euo pipefail

if [ "${BUILDKITE_PULL_REQUEST:-false}" = "false" ] && [ "${BUILDKITE_BRANCH:-}" = "main" ] \
  && changed=$(git diff --name-only --no-renames HEAD~1 HEAD 2>/dev/null) \
  && ! grep -qvE '^(journal|learnings)/' <<<"$changed"; then
  echo "journal/learnings-only push to main: nothing to test"
  exit 0
fi

# A tree that already passed the full suite on this host is not tested again
# (green-tree.sh): above all the push to main that follows a merge, whose tree
# the merge queue's build has just tested. Any branch may skip: the tree is
# what the tests read, and its check goes green as it would have.
if tested=$(.buildkite/green-tree.sh has 2>/dev/null); then
  echo "this tree already passed the full suite: nothing to test"
  echo "  $tested"
  exit 0
fi

# A merge-queue build goes ahead of branch builds in the test step's
# concurrency group: it is what lands PRs, and branch builds are advisory.
if [[ "${BUILDKITE_BRANCH:-}" == mergify/merge-queue/* ]]; then
  sed 's/^    priority: 0$/    priority: 10/' .buildkite/pipeline.yml | buildkite-agent pipeline upload
else
  buildkite-agent pipeline upload .buildkite/pipeline.yml
fi
