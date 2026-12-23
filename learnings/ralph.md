# ralph learnings

Lessons from running Ralph on its own repository (self-hosting). See
`README.md` for how learnings are split.

## Open: fix these

### A UI ticket that asks for pictures in the PR has no supported way to publish them here (2026-12-23)
<!-- learning: ui-ticket-pictures-no-publisher -->
- **Seen:** 2026-12-23, #864 / PR #887. `ui-shots.ts status` exits 3 on this project (no `screenshots` block in `.ralph/config.json`), so the pictures were taken from the built demo by hand. The hand-written command that commits them to `ralph-screenshots` was refused by the session's permission rules, with no reason. PR #884 does have its demo pictures published, so the refusal does not hit every session. A finished, green PR was blocked over it.
- **Workaround:** take the pictures from the built demo before opening the PR. If the publish is refused, do not retry it or go around it: ask on the PR at once, and block the ticket if nobody has answered when CI is green.
- **Fix:** https://github.com/felipearos/fresnel/issues/890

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
