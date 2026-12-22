# ralph learnings

Lessons from running Ralph on its own repository (self-hosting). See
`README.md` for how learnings are split.

## Open: fix these

### Software Factory loops cannot read a red Buildkite build's log (2026-12-02)
<!-- learning: sf-loops-no-buildkite-read-token -->
- **Seen:** rosa on PR #140 (#134), 2026-12-02. buildkite/software-factory builds #39 and #44 were red. For both, `ci-log.ts` answered `RALPH_BUILDKITE_READ_TOKEN is not set`, while the full local suite was green. The two reds could be neither diagnosed nor classed as flakes, so the ticket blocked on the unreproducible-red budget. Main was red on four commits in a row in the same window.
- **Workaround:** none from the loop. Spend the one re-run, then block with both build numbers and ask the operator to read the log.
- **Fix:** https://github.com/felipearos/software-factory/issues/146
- **Change:** put a read-only Buildkite token (read_builds, read_build_logs, read_artifacts) in the Software Factory project's secrets scope, so that the supervisor exports RALPH_BUILDKITE_READ_TOKEN for its loops.
- **Verify:** from a Software Factory loop worktree, `bun $RALPH_HOME/ci-log.ts <a red build url>` prints the failed jobs instead of the no-token line.

### fixture-mirror goes red on every branch when loggd's .ralph/config.json changes (2026-11-05)
<!-- learning: loggd-fixture-mirror-drift -->
- **Seen:** loggd#2909 (senti + a sentinel block, 2026-11-05 13:36Z) turned `fixture-mirror.test.ts` red, and the pre-push hook refused the #696 push. Again on 2026-12-22 06:47Z: loggd#5553 added `mergeHandoff`, and builds 1983 (#700) and 1984 (#701) went red on that test alone. Syncing the fixture by itself then breaks other suites (30 tests in November, 7 in December) that read it as a project without the new block.
- **Workaround:** for the `mergeHandoff` drift, `git cherry-pick -x a3a50bf4` (from PR #700, also in PR #714): it has the fixture and the test fixes, and identical copies merge without a conflict. Skip it once either PR has merged; rebase onto main instead. For a later drift, first look for an open PR that already synced the fixture and cherry-pick its commit. Otherwise run `bun fixtures/sync-fixtures.ts`, run the full suite, and make each suite that needs a block absent remove it itself. Never push with RALPH_SKIP_PRE_PUSH.
- **Fix:** PR #700 or PR #714 ends the current drift. The next loggd config change will cause the same one: no issue yet.

## Fixed: kept for context



| Problem | Fixed by |
| --- | --- |
| Setup's `git add` refused ralph's gitignored `.ralph/` files | #181 |
| The setup PR had no required checks; `test` added by hand | #188 |
| The test suite timed out under load, so the pre-push hook was unusable, plus colour and teardown races | #192 (#187) |
| The test gate inherited the loop's `RALPH_*` identity | #198 |
| Suites wrote into the working checkout's `.ralph/logs`, which is the live loop's when ralph works on itself; every suite now gets a scratch project and a guard fails the run if `.ralph/` changes | #199 |
| codex-executor's index-rebuild test fails on a loaded host | #356 |
