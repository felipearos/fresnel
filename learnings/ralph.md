# ralph learnings

Lessons from running Ralph on its own repository (self-hosting). See
`README.md` for how learnings are split.

## Open: fix these

### backtest-score.test.ts fails with ENOTEMPTY while its scoring clone is removed (2026-12-29)
<!-- learning: backtest-score-clone-gc-race -->
- **Seen:** the merge queue's build of PR #1382, suite 2/16 of https://github.com/felipearos/fresnel/actions/runs/52455501080, 2026-12-29: `judges each ticket's arm diffs blind, seeded by the config` failed with `ENOTEMPTY: directory not empty, rmdir '…/clone/.git'`. The PR touches only `dashboard/`. Not reproduced locally: the file passed 3 of 3 alone and once in the whole suite on main plus that head. Likely cause, read from the code and not caught in the act: `git fetch` in the scoring clone starts git's detached auto maintenance, which still writes into `.git` while `rmSync(scratch, { recursive: true })` deletes it.
- **Workaround:** when this is the only red and the diff does not touch `backtest/`, it is not the diff: re-run CI once, or `@mergifyio requeue` once for a queue build.
- **Fix:** https://github.com/felipearos/fresnel/issues/1386
- **Change:** in `backtest/backtest-score.ts`, have the `git()` helper pass `-c maintenance.auto=false -c gc.auto=0` on every call, as `records/publish-journal.ts` does, so no git process outlives the call in either scratch clone (the two `finally` blocks that `rmSync(scratch, …)`).
- **Verify:** a test in `backtest/backtest-score.test.ts` that records the git calls (a `git` wrapper first on PATH, or `GIT_TRACE`) and asserts that the scoring run's fetches carry both settings and start no `git maintenance` or `git gc`; it fails before the change and passes after it.

### Software Factory loops cannot read a red Buildkite build's log (2026-12-02)
<!-- learning: sf-loops-no-buildkite-read-token -->
- **Seen:** rosa on PR #140 (#134), 2026-12-02. buildkite/software-factory builds #39 and #44 were red. For both, `ci-log.ts` answered `RALPH_BUILDKITE_READ_TOKEN is not set`, while the full local suite was green. The two reds could be neither diagnosed nor classed as flakes, so the ticket blocked on the unreproducible-red budget. Main was red on four commits in a row in the same window.
- **Workaround:** none from the loop. Spend the one re-run, then block with both build numbers and ask the operator to read the log.
- **Fix:** https://github.com/felipearos/software-factory/issues/146
- **Change:** put a read-only Buildkite token (read_builds, read_build_logs, read_artifacts) in the Software Factory project's secrets scope, so that the supervisor exports RALPH_BUILDKITE_READ_TOKEN for its loops.
- **Verify:** from a Software Factory loop worktree, `bun $RALPH_HOME/ci-log.ts <a red build url>` prints the failed jobs instead of the no-token line.

## Fixed: kept for context







| Problem | Fixed by |
| --- | --- |
| Setup's `git add` refused ralph's gitignored `.ralph/` files | #181 |
| The setup PR had no required checks; `test` added by hand | #188 |
| The test suite timed out under load, so the pre-push hook was unusable, plus colour and teardown races | #192 (#187) |
| The test gate inherited the loop's `RALPH_*` identity | #198 |
| Suites wrote into the working checkout's `.ralph/logs`, which is the live loop's when ralph works on itself; every suite now gets a scratch project and a guard fails the run if `.ralph/` changes | #199 |
| codex-executor's index-rebuild test fails on a loaded host | #356 |
| fixture-mirror goes red on every branch when loggd's .ralph/config.json changes | #833 |
| A UI ticket that asks for pictures in the PR has no supported way to publish them here | #895 |
