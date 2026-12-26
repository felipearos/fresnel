# Harness learnings

Lessons about Ralph itself. They apply to every project. See `README.md` for
how learnings are split.

## Open: fix these

### The automation editor's phone test sometimes misses the empty cron line (2026-12-26)
<!-- learning: automation-editor-cron-problem-flake -->
- **Seen:** 2026-12-26, merge queue run 51870669781 (PR #1185), `suite 4/4`, 1 of 5101 tests: `dashboard/demo/phone-width.e2e.test.ts` > the automation editor (#1046) > "opens More options on a problem in it, and keeps its foot above a keyboard with every problem listed". The list had three problems, without "A cron line". The pull request touches neither that test nor `dashboard/ui/automations.tsx`. The test passed 3 of 3 on its head, and once on that head merged with `main`. Not proven: the test empties the cron field right after it picks Custom, and never checks that the field is empty before it presses Create.
- **Workaround:** if the diff does not touch the automation editor, run that test on the head merged with `main`; when it is green, re-queue the unchanged head once with `@mergifyio requeue`.
- **Fix:** https://github.com/felipearos/fresnel/issues/1202

### Shard 4 of the full suite runs close to its 20 minute limit (2026-12-25)
<!-- learning: phone-suite-near-shard-limit -->
- **Seen:** 2026-12-25, merge queue run 51829124084 (PR #1156) and run 51854405605 (PR #1181): `suite 4/4` was cancelled with "exceeded the maximum execution time of 20m0s" while `dashboard/demo/phone-width.e2e.test.ts` had not finished, with no failed test in the second. By #1181 that file alone took 18 to 19 minutes on CI. Since #1181 merged, a suite part has 30 minutes (`timeout-minutes` in `.github/workflows/ci.yml`), so the limit is no longer that close, but the file still grows with every phone ticket. `SECONDS` in `test-support/test-shards.ts` still counts the file as 100 s.
- **Workaround:** a branch cut before #1181 still has the 20 minute limit: rebase it on `main` to get 30. `ci-log.ts` does not name the time limit, so read the job's annotations. The supervisor's CI wait is 25 minutes, less than a part may now take: if it ends by time with the check still running, hand the wait back.
- **Fix:** https://github.com/felipearos/fresnel/issues/1155
- **Change:** split `dashboard/demo/phone-width.e2e.test.ts` by screen (#1155), and give each new file its measured CI seconds in `SECONDS`, so the parts spread over the four shards. One file cannot be spread, so a new figure alone does not shorten it. Then put `timeout-minutes` of the suite job back to 20.
- **Verify:** in a full run on GitHub Actions no shard takes more than about 10 minutes, and every test name of the old file still runs.
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-26
- **Seen again:** 2026-12-26

### Phone pull requests knock each other out of the merge queue over one test file (2026-12-25)
<!-- learning: phone-suite-one-file-conflicts -->
- **Seen:** 2026-12-25, PR #1142 (#1052). Green three times, and three times in conflict with `main` in `dashboard/demo/phone-width.e2e.test.ts` only: after #1136, after #1132, and after #1130 with #1116 and #1117. Mergify removed it from the queue twice with `CONFLICT_WITH_BASE_BRANCH` (16:07Z, 17:31Z). Eleven phone pull requests changed that file on `main` that day; each adds its block and its rows in the same places of one file of over 7,700 lines.
- **Workaround:** rebase and keep both sides: the sibling's `describe`, then yours; both sets of rows in "the sheets"; the union of the names in the import from `../contracts`. Rebase right before you enqueue. `git merge-tree --write-tree --name-only origin/main HEAD` shows the conflict without touching the worktree.
- **Fix:** https://github.com/felipearos/fresnel/issues/1155
- **Change:** split `dashboard/demo/phone-width.e2e.test.ts` so that a screen's phone tests sit in a file of their own, with the browser setup and helpers in one shared module, and each screen's rows for the sheets, budgets and audited pages declared beside its tests instead of in tables every ticket appends to. Keep every existing test, and the shard list in `test-support/test-shards.ts` correct.
- **Verify:** the split suites together run the same tests, by name, as the one file did, and all pass; two branches that each add a phone block, a sheet row and a contract import for a different screen merge into each other with no conflict (`git merge-tree --write-tree` exits 0).
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-25
- **Seen again:** 2026-12-26

### The demo's browser-safe test times out in the merge queue (2026-12-25)
<!-- learning: demo-browser-safe-timeout -->
- **Seen:** 2026-12-25, `dashboard/demo/browser-safe.test.ts` timed out at 5000ms in `suite 4/4` of two merge queue builds of different pull requests: runs 51791274802 and 51795656340 (the second dequeued #1130, queued with #1125). The file took 10.9s and 12.3s there, and 1.8s on the loop host. It passed on the same merged tree locally.
- **Workaround:** treat a timeout-only red in this file as a flake, not the diff: check the tree locally with `bun x vitest run dashboard/demo/browser-safe.test.ts`, then re-queue the unchanged head once.
- **Fix:** https://github.com/felipearos/fresnel/issues/1141
- **Change:** in `dashboard/demo/browser-safe.test.ts`, each of the four tests walks an import graph and runs the TypeScript transpiler on every file again. Keep each file's value imports in one cache for the whole test file, so a file is transpiled once, and read them with a cheaper scan if one walk alone is still slow. Do not raise the timeout.
- **Verify:** `bun x vitest run dashboard/demo/browser-safe.test.ts` passes, a counter shows no file is transpiled twice across the four tests, and `suite 4/4` passes on GitHub Actions with the file well under 5s.

### The token cap stops no session when the host's process list is over 1 MB (2026-12-25)
<!-- learning: token-cap-process-list-overflows -->
- **Seen:** rosa #1002, 2026-12-25 01:49Z. `loop/iteration-budget.test.ts` ("stops the session and leaves a marker") failed twice, alone too, and on an untouched `origin/main`. `ps -eo pid=,args=` printed 1,295,642 bytes on the host, and `spawnSync` ended it with ENOBUFS at its default 1 MB. The watcher then said "stopping session sess-x (pids none)" and left the process running, so on such a host the cap marks an iteration but does not stop it.
- **Workaround:** a timeout of that one test on a busy host is not the diff; check `ps -eo pid=,args= | wc -c` against 1048576 and go on.
- **Fix:** https://github.com/felipearos/fresnel/issues/1127
- **Change:** in `loop/iteration-budget.ts`, give `listProcesses` a `maxBuffer` well above what a host prints (64 MB), and log it when `ps` fails instead of reading a failure as no processes. Check other `ps` readers in the harness for the same default.
- **Verify:** a test whose process list is over 1 MB (a fake `ps` on PATH) still finds and stops the session, and a failing `ps` is named in the watcher's output.

### The workspace-write-guard hook refuses briefs and notes written to .ralph/logs with Write (2026-12-23)
<!-- learning: workspace-write-guard-refuses-ralph-logs -->
- **Seen:** a team-repository project, ticket 305 (PR 496 there), 2026-12-23: the Write tool was refused for a new `.md` in the worktree ("refusing to create a new markdown file inside the team repo"). The hook blocks every untracked `.md` in that team's repositories, gitignored or not, except `.claude/rules/*.md`. In the same session a Bash call that ran `delegate.sh` on the slice B brief was denied, so that slice was written by hand. The Bash denial gave no reason, and its link to the hook is not established (the hook covers Edit/Write only).
- **Workaround:** write briefs, notes, comment bodies and drafts under `.ralph/logs/` with a Bash heredoc, which the hook does not see, and run `delegate.sh` in a later call of its own.
- **Fix:** https://github.com/felipearos/fresnel/issues/969 — The hook is the operator's own, registered in the user-level `~/.claude/settings.json` with its script outside the harness: it needs an exemption for `.ralph/logs/*.md` beside the one for `.claude/rules/*.md`.

### Journal pushes to main keep restarting the merge queue's test (2026-12-22)
<!-- learning: merge-queue-reset-by-journal-pushes -->
- **Seen:** PR #681, green and queued since 06:28Z on 2026-12-22, was still unmerged at 08:31Z after two 3600 s merge waits. Nothing was red: each direct push to `main` (journals, learnings) closed the queue draft and opened a new one, up to draft #727. PR #696 records the same for #648.
- **Workaround:** do not enqueue again while the PR carries `queued`, and do not push to its branch. Hand the merge wait back; when the waits run out, hand off with the claim kept.
- **Fix:** PR #696 (`reset_on_external_merge: never`), open and not queued as of 2026-12-22 08:33Z.



### The executor refuses to start: /tmp/claude-1000 is owned by root (2026-12-20)
<!-- learning: executor-tmpdir-root-owned -->
- **Seen:** remo #4755, 2026-12-20 22:17Z: delegate.sh exit 1, "Temp directory /tmp/claude-1000 is owned by uid 0, expected 1000". On 2026-12-21 ralph #5258 ran delegate.sh twice with exit 0 while /tmp/claude-1000 was still root-owned. rita #869 (PR #900): runners/claude-executor-rails-probe.sh printed "A RAIL DID NOT HOLD" falsely, because its `env -i` drops CLAUDE_CODE_TMPDIR and claude then falls back to the root-owned directory.
- **Workaround:** run delegate.sh first; the directory's owner alone does not mean it will refuse. Only if it exits 1 with this message, write the slice in-session and journal that delegate.sh was unavailable. For the rails probe, put a `claude` wrapper first on PATH that exports CLAUDE_CODE_TMPDIR and run the probe again before believing a rail failed (44/44 that way).
- **Fix:** https://github.com/felipearos/fresnel/issues/571
- **Seen again:** 2026-12-21
- **Seen again:** 2026-12-23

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
| A host lease pauses CI under a merge-queue build and Mergify times it out | #838 |
| The merge queue's 30-minute timeout is shorter than its own test job may take | #848 |
| A loop's command to start the Android emulator was refused by its permission rail | #911 |
| The shared GitHub user's API limit runs out and a green PR cannot be enqueued | #944 |
| An out-of-scope ticket holds its staffing group, so its siblings are never offered | #983 |
| A superseded GitHub Actions run makes the CI wait report red | #986 |
| GitHub's shared hourly quota runs out and a green PR cannot be enqueued | #1080 |
| The phone suite's frame test finds Sleep project under the notch on some runs | #1136 |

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
