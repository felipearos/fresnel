# Harness learnings

Lessons about Ralph itself. They apply to every project. See `README.md` for
how learnings are split.

## Open: fix these

### The merge queue's 30-minute timeout is shorter than its own test job may take (2026-12-22)
<!-- learning: merge-queue-timeout-shorter-than-test-job -->
- **Seen:** PR #756 (#645, rafa), dequeued 2026-12-22 15:04Z with `CHECKS_TIMEOUT`. Queue build 2185 had no failed job. The agent's log shows its test job started at 14:48:09Z, when build 2145 released the only `software-factory/test` slot, 13 minutes after the build was created (14:34:46Z). It was still running 16 minutes later, on a host at load 50 to 57.
- **Workaround:** on a `CHECKS_TIMEOUT` dequeue with no failed job, do not push or rebase. Read when the test job started with `journalctl --user -u software-factory-buildkite-agent.service -o cat | grep 'Starting job'`. While the host is loaded or another build holds the slot, end RETRY_LATER; once it is quiet, post `@mergifyio requeue` once.
- **Fix:** https://github.com/felipearos/fresnel/issues/788
- **Change:** raise `checks_timeout` in `.mergify.yml` from 30 min to at least 80 min, so it covers one full test job ahead in the concurrency group plus the queue build's own (`timeout_in_minutes: 40` each in `.buildkite/pipeline.yml`).
- **Verify:** a test that reads both files and fails when `checks_timeout` is less than twice the test step's `timeout_in_minutes`; it is red with today's 30 min and green after the change.

### Journal pushes to main keep restarting the merge queue's test (2026-12-22)
<!-- learning: merge-queue-reset-by-journal-pushes -->
- **Seen:** PR #681, green and queued since 06:28Z on 2026-12-22, was still unmerged at 08:31Z after two 3600 s merge waits. Nothing was red: each direct push to `main` (journals, learnings) closed the queue draft and opened a new one, up to draft #727. PR #696 records the same for #648.
- **Workaround:** do not enqueue again while the PR carries `queued`, and do not push to its branch. Hand the merge wait back; when the waits run out, hand off with the claim kept.
- **Fix:** PR #696 (`reset_on_external_merge: never`), open and not queued as of 2026-12-22 08:33Z.

### A host lease pauses CI under a merge-queue build and Mergify times it out (2026-12-22)
<!-- learning: host-lease-pause-expires-merge-queue-build -->
- **Seen:** loggd PR #5460 (#5269, rico), dequeued 2026-12-22 03:55Z with `CHECKS_TIMEOUT`. Its queue build 7379 had no failed job. `docker logs buildkite-agent` shows no job started on any of the three agents between 03:14:18Z and 04:06:47Z, and remo's supervisor log shows its host lease for #5290 waiting with "the loggd agents are paused and idle", then "resumed 3 Buildkite agent(s)". Mergify's 60-minute `checks_timeout` kept counting through the pause.
- **Workaround:** on a `CHECKS_TIMEOUT` dequeue with no failed job, look for a gap with no "Starting job" in `docker logs --since 90m buildkite-agent` and for "resumed N Buildkite agent(s)" in the other loops' supervisor logs. The diff is not at fault: do not push or rebase. Once the backlog the pause built up has drained and no lease is held, post `@mergifyio requeue` once.
- **Fix:** https://github.com/felipearos/fresnel/issues/660
- **Change:** before `claims/host-lease.ts` pauses the Buildkite agents, wait while a merge-queue build (branch `mergify/merge-queue/*`) of that project is unfinished, within the lease's existing wait budget, and say so in the draining line.
- **Verify:** a host-lease test with one unfinished `mergify/merge-queue/*` build: no agent is paused until that build finishes, then the pause and the grant go ahead; with only pull-request builds pending, behaviour is unchanged.

### The executor refuses to start: /tmp/claude-1000 is owned by root (2026-12-20)
<!-- learning: executor-tmpdir-root-owned -->
- **Seen:** remo #4755, 2026-12-20 22:17Z: delegate.sh exit 1, "Temp directory /tmp/claude-1000 is owned by uid 0, expected 1000". On 2026-12-21 ralph #5258 ran delegate.sh twice with exit 0 while /tmp/claude-1000 was still root-owned.
- **Workaround:** run delegate.sh first; the directory's owner alone does not mean it will refuse. Only if it exits 1 with this message, write the slice in-session and journal that delegate.sh was unavailable.
- **Fix:** https://github.com/felipearos/fresnel/issues/571
- **Seen again:** 2026-12-21

### The db-write-guard hook refuses Bash commands that only write migration SQL to a file (2026-12-15)
<!-- learning: db-write-guard-refuses-migration-text -->
- **Seen:** remo #4985 (PR #4990), 2026-12-15: three Bash calls were refused as "runs a migration / restore tool that writes schema or data". One was a heredoc writing `drizzle/*.sql`, one a `git commit -m` whose message mentioned the migration, one a python heredoc whose text named `drizzle-kit push`. None touched a database. The guard matches on the command text.
- **Workaround:** write migration SQL, commit messages and any script that quotes migration commands with the Write tool, then run `git commit -F <file>` or `python3 -I <file>` in a separate Bash call. `bun run db:generate` and `bun run scripts/classify-migrations.ts` themselves went through.
- **Fix:** https://github.com/felipearos/fresnel/issues/558

### A shared blocker on a queue-only step is marked cleared while nothing is fixed (2026-12-13)
<!-- learning: shared-blocker-cleared-by-green-pr-head -->
- **Seen:** 2026-12-13, blocker `ci:buildkite/loggd:migration-apply` (loggd #4737, open throughout). The supervisor logs of rafa, ralph and rico print "shared blocker … cleared — cleared for every waiting loop" about a minute into a 3600s shared wait, rafa three times, ralph twice, rico once at 18:35Z (iteration 8, PR #4603). `clearedProbe` in `loop/backoff.ts` cleared on the key's check passing on the waiting PR's own head, which stays green when the step fails only in merge-queue builds. Fixed on `main` at 18:04Z by PR #553, before rico's sighting: the host's harness checkout was 171 commits behind `main` and did not have the fix.
- **Workaround:** first check whether the running harness has the fix: `git -C "$RALPH_HOME" merge-base --is-ancestor 9e458b2e HEAD`. If it does not (non-zero exit), do not take that wake as proof. Check the ticket in `clearedBy` and a later queue build that really applied a migration before requeueing; with neither, end RETRY_LATER again. Do not file this again: nothing is left to code.
- **Fix:** https://github.com/felipearos/fresnel/pull/553 (merged). What is left is the operator's: update the harness checkout when no loop is mid-iteration and restart the loops, then close this entry with `--pr 553`.

### An intended screenshot change parks the ticket: the read token can't fetch artifacts (2026-10-08)
<!-- learning: bk-read-token-no-artifacts -->
- **Seen:** loggd #2013 / PR #2182, 2026-10-06. Build 3191 failed only `show detail at 1280px` (`e2e/poster-sizing.spec.ts:324`) on a deliberate desktop layout change. The fix is to commit the run's `-actual.png` as the new baseline, but `RALPH_BUILDKITE_READ_TOKEN` then carried only `read_builds` and `read_build_logs`, so rulo blocked the ticket for a human. The token has `read_artifacts` since at least 2026-12-13: loggd #4636 / PR #4798 refreshed two baselines from queue build 6474 without a human.
- **Workaround:** do not block. `bk-log.ts --check-token` should list `read_artifacts`. List the build's artifacts (`GET /v2/organizations/<org>/pipelines/<pipeline>/builds/<n>/artifacts?per_page=100`), then fetch each `playwright-report/data/*.png` from its `download_url` with the same bearer token (`curl -fsSL`). They are the expected, actual and diff images: the expected one has the same sha1 as the committed baseline. Compare the actual with the old baseline before replacing it. Only without the scope, block and name the scope in the reason.
- **Fix:** the token half is done. What remains is an artifact mode in `bk-log.ts`, so a loop doesn't need hand-written API calls; no issue yet.
- **Change:** add `--artifacts <glob> --full <dir>` to `ci/bk-log.ts`, downloading a build's matching artifacts with the read token.
- **Verify:** a `bk-log.test.ts` case with a faked artifacts response writes only the matching files to the directory, and a token without `read_artifacts` gets an error naming the scope.









### Staffing groups serialise whole specs
- **Seen:** each spec's children share one staffing group, so a single parked
  or slow PR holds back all its siblings. It happens on loggd and on ralph's
  own frontier.
- **Fix:** the triager's first job, adding `## Staffing group` sections to
  split independent children (spec #131).

### Onboarding: colour codes reach the problem list
- **Seen:** the onboarding problem list would show ANSI colour codes if the
  dashboard is started from a shell that exports `FORCE_COLOR`. The tests are
  now hermetic (#192), but production isn't.
- **Fix:** strip ANSI in `parseConfigProblems`, or unset the variable when the
  dashboard starts. No issue yet.

### The remote dashboard's command mechanism is unproven
- **Seen:** spec #165 relies on Supabase Realtime with a dedicated Auth user,
  which hasn't been tested live.
- **Fix:** #168 includes an opt-in live test. Run it before go-live (#176).

## Fixed: kept for context



























































| Problem | Fixed by |
| --- | --- |
| Dashboard read the roster from the main checkout's working tree, a stale feature branch, and showed 4 loops instead of 5 | #190 (#183) |
| Add project could register the live harness `~/ralph`, and setup would switch its branch under the running loops | #191 (#182) |
| A project that isn't set up showed "Unavailable: HTTP 500" | #191 (#184) |
| Setup had no required-checks field and defaulted to `[]`, so loops would merge without CI | #191 (#185) |
| Check passed, then setup failed at `git add` on gitignored files; the rollback left a local `ralph-setup` branch; the push error showed only one line | #191 (#186) |
| Parked PRs starved the loops: a ticket parked on a flake was never unparked, and a coder's block was never cleared. (Still open as an idea: the gate reports "frontier is empty" rather than "work waiting on an operator"; see `backlog-starved-blocked-rollouts`.) | #155, #150 |
| A red PR on infrastructure needed a human rebuild | #161 |
| A loop that setup put on the roster got no worktree, and needed `mkdir .ralph/logs` by hand | #189 |
| The `.ralph` test guard fails the suite on a live operator control | #489 |
| Every learning's fix ticket fails to file because `findings.ts` combines `gh api --slurp` with `--jq` | #478 |
| An open PR on a parent spec does not fence the children a triager split out of it | #488 |
| A loop's claim label vanishes across a rate-limit restart while it keeps working the ticket | #494 |
| One learning gets two fix tickets, and the frontier hands the duplicate to a second loop | #496 |
| The frontier claims Jira tickets already closed as "Mergeado" | #675 |
| GitHub GraphQL refuses the loops while rate_limit still shows budget | #676 |
| The shared GitHub GraphQL quota runs out and the CI wait reads "unreadable" | #703 |
| server-handler.test.ts ownership case reds on a host running live loops | #758 |
| A comment whose body file is written in the same command is refused by the guard | #800 |
| One issue whose Staffing group section carries a trailing footer crashes the frontier for every loop | #326 |
| A measurement printed by a passing CI job can't be read by the loop | #258 |
| AWAIT_PR handed back the issue number, so the supervisor waited on a PR that does not exist | #832 |
| A loop's `*-wip` claim does not fence work done outside the loops | #834 |
| A project-scoped learning whose fix is a harness change becomes a ticket no project loop can land | #833 |
| Both loops are starved: the backlog is operator-blocked work | #835 |
| Every opencode runner refuses, and the cause is not always the same | #837 |
| Two loops race on the same parent-closure maintenance task | #838 |
| name-guard refuses a rebased branch's force-push over commits already on main | #44 |
| frontier tests read the host's real claim-lease store | #77 |
| delegate.sh exits 4 for every slice: Codex usage limit | #141 |
| A CI wait times out on a check that will never report | #149 |
| A host lease times out while CI never drains the shared host | #221 |
| The Qodo merge gate can't be met: Qodo is paused and its tool is missing | #343 |
| A loop keeps waiting on an old required check until it restarts | #459 |
| A queue-only blocker is called cleared when a waiting loop's PR is green | #553 |
| The claude executor refuses to start: /tmp/claude-1000 is owned by root | #572 |
| delegate.sh's executor refuses a root-owned /tmp/claude-1000 | #572 |
| The delegate executor refuses to start: /tmp/claude-1000 owned by root | #572 |

## Operator notes

- **Dashboard env.** Never export `RALPH_DASHBOARD_ROOTS` in a shell profile:
  it makes the project registry read-only. Removed from `~/.zshrc`.
- **Killing a process:** kill by exact pid. `pgrep -f "<pattern>"` also matches
  the shell running it.
- **agent-browser:** set the viewport to about 1280×1000, or `scrollintoview`
  first. A click below the fold silently does nothing.
- **Deploying the harness:** `~/ralph` only changes when pulled, so a bad merge
  can't break running loops until it's deployed. Dashboard-only changes need a
  dashboard restart, not a loop restart.
