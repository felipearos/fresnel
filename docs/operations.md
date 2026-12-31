# Fresnel — operations manual

Fresnel, a software factory, runs autonomous Claude Code loops against a project's backlog. Its
harness is called Ralph: the supervisor is `ralph.sh`, the settings are `RALPH_*`, and
each project keeps its config in `.ralph/`.

Ralph works one backlog item per iteration. The harness is one shared checkout
(`RALPH_HOME`, the checkout's root, wherever you clone it; this guide writes it
as `~/ralph`) that runs against any project worktree
(`RALPH_PROJECT`, the git toplevel of the directory you launch it from). The
project opts in by committing `.ralph/config.json` plus its prompt fragments;
the harness never carries project-specific knowledge.

[prompt.md](../prompts/prompt.md) owns the agent's generic behaviour, the project's
fragments own its local rules, scripts own execution, and GitHub owns the
backlog. This guide covers install, per-project setup, observation, recovery,
and the boundaries an operator must preserve.

## Install

```bash
git clone git@github.com:felipearos/fresnel.git ~/ralph
cd ~/ralph && bun install
```

Every command below is run from **inside a project worktree** and names the
harness by path; with the harness cloned elsewhere, put its root in place of
`~/ralph`. A supervisor refuses to start when the project worktree is behind its
base branch.

**The harness updates itself.** Every start of a loop, a restart from the
dashboard and the reconciler's included, first runs `loop/harness-update.ts`,
which fast-forwards the checkout to `origin/main`, and then runs the `ralph.sh`
that brought in. So restarting a loop is all it takes for a merged fix to reach
it. A running supervisor keeps the `ralph.sh` it was started with, but shares
the checkout: the scripts it calls are the new ones from that moment, as after a
pull by hand. It takes the new `ralph.sh` without being stopped when it is
[asked to reload](#moving-running-agents-to-the-newest-harness).

- Only a branch that tracks `origin/main` and has no commits of its own is
  moved. A detached checkout or another branch is left alone.
- Uncommitted edits are never overwritten: when an update touches the same file,
  it is held. `models/models.json` is the exception, since the dashboard edits
  it in place: its local edits are merged with the incoming file, and the update
  is held only when both changed the same place.
- `bun install --frozen-lockfile` runs when `package.json` or `bun.lock` changed.
  One that fails is tried again at the next start.
- Loops that start together update one at a time (`flock` on
  `ralph-harness-update.lock` in the checkout's git directory).
- Whatever goes wrong, the loop starts on the code that is there, with a warning
  that says why. `ralph.sh` waits at most `RALPH_HARNESS_UPDATE_TIMEOUT` seconds
  (default 240; anything but a positive whole number is the default).
- `RALPH_HARNESS_AUTO_UPDATE=off` in the environment of a start leaves the
  checkout as it is, for one launch on a version you chose.

**Every run has a version**, such as `v412-abc1234`: the 412th merged change and
its commit. Commits that touch only `journal/` or `learnings/` do not count, so
two loops with one version run the same code. `+local` at the end marks code
with uncommitted edits (the lineup aside). The version is the first line of a
start in `loop.stdout`, is repeated in the run's supervisor log, sits in
`state.json` as `harness`, and is what `status.sh` and the dashboard show.

`.ralph/logs/runs.jsonl` keeps one line for each run's start, with its version
and what the update came to, and one for its end, with how, why and after how
many iterations. A run with no end line was killed. To see which version a loop
was on when it began to fail, use the loop page's **Runs**, or, in a project
worktree:

```bash
bun ~/ralph/loop/run-log.ts                          # every loop of the project, newest first
bun ~/ralph/loop/run-log.ts --version v412 --failed  # what failed, stopped blocked or died on v412
bun ~/ralph/loop/run-log.ts --loop ralph --limit 5 --json
```

What the run then did is in `.ralph/logs/supervisor-<run>.log`, named after the
run id the list prints with `--json`.

`loop/harness-version.ts` says what a checkout is missing (#941), for the
dashboard's notice:

```bash
bun ~/ralph/loop/harness-version.ts --home ~/ralph --json
bun ~/ralph/loop/harness-version.ts --json --start ~/ralph/start.sh --worktree <loop worktree>
```

It fetches `origin main` (`RALPH_FETCH_TIMEOUT` seconds, default 30, tried twice)
and counts the changes that touch anything outside `journal/` and `learnings/`.
The answer is `current`, `behind` or `unknown`; a failed fetch is `unknown`. The
second form reads the checkout each running loop was started from, and says
which loops run older code than that checkout now holds: by the commit the
supervisor carries in its environment, else by its start time. An old loop also
has `reload`: `{"state": "not-asked" | "asked" | "paused" | "cannot" | "failed", "why": …, "ticket": …}`.
`asked` is one still finishing what it is on (`ticket`, when it is known),
`paused` one that was asked and waits for its hold to be lifted, `cannot` one whose
`ralph.sh` has no reload, `failed` one that was asked and did not reload, and `why`
says what is in the way and what to do. A loop with `"asked": true` was asked in
the last update of its checkout, also once it has reloaded: that is how a page
counts them. `--no-fetch`, on the second form, compares with the `origin/main` of
the last fetch. A reading takes at most 90 seconds.

### Moving running agents to the newest harness

Press **Update** in the strip under the dashboard's header, on the local page or
the hosted one, or run what it runs. A hosted store made before the button needs
`dashboard/remote/migrations/20261231-harness-update-command.sql` run once; until
then only the local page can update.

```bash
bun ~/ralph/loop/harness-reload.ts --home ~/ralph --dry-run
bun ~/ralph/loop/harness-reload.ts --home ~/ralph
```

It updates the checkout the way a start does, under the same lock, and leaves a
`reload` command for every running agent that was started from it and is on older
code. Each agent finishes the iteration it is in, then replaces itself: the same
process, ticket and claim, with every setting read afresh and a new run id. An
idle agent does it at once. Nothing is stopped, so there is no moment at which an
agent is down.

The answer is one JSON object, with exit 0 whatever it says; 2 is a command line
it does not know:

```json
{
  "version": 1,
  "dryRun": false,
  "checkout": "/home/me/ralph",
  "update": { "state": "updated", "version": "v412-abc1234", "detail": null },
  "reason": null,
  "current": 3,
  "agents": [{ "loop": "ralph", "worktree": "/home/me/acme-app", "pid": 4242, "result": "asked", "paused": false, "why": null }]
}
```

- `update.state` is `current`, `updated`, `held`, `unknown`, `off`, `none`, or
  `would-update` under `--dry-run`. When the checkout could not be brought up to
  date, `reason` says why and no agent is asked.
- `result` is `asked`, `would-ask`, `already-asked` (running it twice asks nobody
  twice), `cannot` (that agent was started before there was a reload: stop it and
  start it again, once), `failed`, or `unknown`. One agent that cannot be asked
  does not stop the others.
- It ends in about five and a half minutes at worst: the update has 240
  seconds, as at a start, and the rest is local git. How far the agents have got is
  `loop/harness-version.ts`'s to say, from the
  record of who was asked, `harness-update.json` in `$XDG_STATE_HOME/ralph/`.

Before it replaces itself, an agent updates the checkout once more, since the
request can be hours old, and has that `ralph.sh` go through its startup checks and
its preflight in a child. The version it tried is the one it goes to. When that refuses, for a config the new
version does not accept say, or when the replacement itself fails, the agent goes
on as it was, and its log, `controls.ts status` and `harness-version.ts` say why.
It does not try again until it is asked again. A run with a fixed number of
iterations goes on with the ones it has left. See `loop/reload.sh`.

When a checkout that running loops use has been missing a change for more than
24 hours, the dashboard raises one `harness-behind` alert for the whole host,
through the harness's own project when it is registered. It says to press Update,
or why the update cannot be installed. The ones already told
are in `$XDG_STATE_HOME/ralph/harness-behind.json` (default `~/.local/state/…`),
by checkout and oldest missing commit, so more merges do not raise it again. An
update that leaves another change missing for a day does.

## Per-project setup

A project commits a `.ralph/` directory. [examples/.ralph/](../examples/.ralph/)
is a starting point; Loggd's is the reference (`fixtures/loggd/.ralph/` mirrors
it for the render test).

```text
.ralph/config.json   what the harness needs to know (validated strictly)
.ralph/prompt.md     project guidance spliced into the orchestrator prompt
.ralph/coder.md      project conventions spliced into the executor rails
.ralph/plan.md       scope fences: never-pick issues, parent closure exceptions
```

and ignores per-worktree state:

```gitignore
.ralph/logs/
.ralph/loop-name
.ralph/control/
```

(`.ralph/control/` also ignores itself with its own `.gitignore`, so a project
that commits `.ralph/` never commits a pending operator command.)

`.ralph/config.json` (Loggd's values):

```json
{
  "repo": "felipearos/loggd",
  "owner": "felipearosr",
  "baseBranch": "main",
  "displayName": "Loggd",
  "secrets": { "runner": "doppler", "project": "loggd-web", "config": "dev",
    "withhold": ["PRODUCTION_MIGRATIONS_DATABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SELF_HOSTED_RUNNER_GH_PAT", "BUILDKITE_AGENT_TOKEN", "BUILDKITE_API_TOKEN", "BUILDKITE_OPERATOR_TOKEN", "RENOVATE_TOKEN"] },
  "refuseFiles": [".env.local"],
  "envCheck": ["bun", "--no-env-file", "scripts/check-loop-env.ts"],
  "requiredChecks": ["buildkite/loggd", "Vercel"],
  "gates": { "test": "bun run test", "typecheck": "bun run typecheck", "build": "bun run build" },
  "promptFragment": ".ralph/prompt.md",
  "coderFragment": ".ralph/coder.md",
  "plan": ".ralph/plan.md",
  "journal": { "dir": "journal/loggd" }
}
```

| Field | Meaning |
| --- | --- |
| `repo`, `owner` | GitHub repository and the login claims are assigned to |
| `baseBranch` | every freshness check and base read is against `origin/<baseBranch>` |
| `displayName` | used in journal commit subjects |
| `secrets.runner` | `doppler` (explicit `project`/`config` scope), `dotenv` (a `file` on the host; see "Environment"), `1password` (a `vault` and `item`; see "Environment") or `none` |
| `secrets.withhold` | names stripped from every child after injection — a deny list |
| `prodExplain` | optional; `{ secret, config?, plansPerHour? }`. Turns on the host-side `prod-explain` broker (`tools/prod-explain.ts`, #346), which runs a production `EXPLAIN (ANALYZE, BUFFERS)` for a loop and hands back only the plan. `secret` names the read-only connection string (an uppercase name), read by the broker through the project's own `secrets` source; it must also be listed in `secrets.withhold`, so no loop is ever handed it. `config` is a Doppler config to read it from instead of `secrets.config` (production in `prd` while the loops run on `dev`), valid only with `secrets.runner` `doppler`. `plansPerHour` is the per-loop rate limit, an integer from 1 to 600 (default 30). Absent: the broker is off. Never exported to a loop |
| `refuseFiles` | files whose presence refuses startup (they would shadow the env) |
| `envCheck` | argv run inside the project, under the injected env, before every child; `[]` for none |
| `requiredChecks`, `gates` | the project's merge checks and local gate commands. The harness reads `requiredChecks` from `.ralph/config.json` at `origin/<baseBranch>` when it needs it, not from the list exported at startup, so a change to it needs no loop restart, with the limits below (#372, #608). The readers are the CI wait (`ci/pr-wait.ts`), the merge hand-off sweep, the quiet-host lease, the log readers (`ci/ci-log.ts` and the two it routes to), and the ci-doctor's scan and retry. The order is: an explicit `--required` (the CI wait only); the base branch's list, used as it is even when empty; the startup list, when the config at the base cannot be read or parsed; the project's own config, when there is no startup list, as in a run by hand. A fallback from an unreadable base prints one line on stderr saying why and which list is used. A base list that differs from the startup one is used, with one line naming both. Each line starts with the name of the reader that said it (`pr-wait:` for the CI wait), and a process does not repeat it while it stays the same. `origin/<baseBranch>` is as fresh as the iteration's own fetch. The limits: the pr-medic (its reading of a pull request's checks, its Buildkite pipeline and its retry) and the verifier's check on a revert still take the list when their gate starts, so a change needs a restart of those loops |
| `merge` | optional; `loop` (default) or `human`. With `human` the loop never merges: a green PR with no open thread is handed to a person (`tracker/tracker.ts handoff`: claim off, `ready-for-agent` off, `<loop>-done` on ticket and PR, the ticket moved to `tracker.states.review` when named), and the orchestrator is denied `gh pr merge`. A person takes `<loop>-done` off the PR to hand it back |
| `mergeMethod` | optional; how a PR the loop merges lands (#51). `mergify`: the loop comments `@mergifyio queue` (`@mergifyio requeue` to re-queue) and the wait reads Mergify's `queued` label. `github-queue`: GitHub's native merge queue, entered with `gh pr merge <pr>` and read from the PR's `isInMergeQueue`. `direct`: no queue; the loop runs `gh pr merge <pr> --squash` once the required checks are green and the wait returns once it has merged. Absent: today's path, the enqueue and re-queue commands from the prompt fragment's `ENQUEUE`/`REQUEUE` sections and the wait on Mergify's label. A project that declares a method drops those two fragment sections, or the prompt carries the command twice. Exported as `RALPH_MERGE_METHOD` |
| `mergeHandoff` | optional; `{ "maxOpen": 2 }`. A coder hands a green, enqueued PR over and claims its next ticket instead of waiting for the merge; see [Handing a PR to the merge queue](#handing-a-pr-to-the-merge-queue). `maxOpen` is the most unmerged handed-over PRs one loop may have, a whole number, 2 when left out; at the bound the loop waits for the merge as before. `0` hands over nothing new while the sweep still looks after what is out, so a project drains before it removes the block. Refused beside `merge: "human"` and `mergeMethod: "direct"`, which have no queue. Absent: off, and nothing changes. Exported as `RALPH_MERGE_HANDOFF_MAX` (empty when off) |
| `migrationsDir` | optional; the directory of the project's numbered migrations (`<n>_<name>.sql`), from the repository root, such as `"db/migrations"`. Open PRs that add one then go one at a time instead of racing for the next number; see the parking rules under [Commands](#commands). Absent: nothing looks. Add it only once the running harness has the setting, since an older one refuses a key it does not know |
| `hostLease` | optional; `{ "buildkite": { "org", "queues" } }`. The Buildkite organization and agent queue tags a host lease pauses while it drains and holds, so CI the loops did not start cannot keep the host busy (#90). It waits for an unfinished merge-queue build before the pause (#660; see the host lease under "Commands" below). Needs `RALPH_HOST_LEASE_BUILDKITE_TOKEN`; without the block or the token the lease drains on the checks |
| `configChanges` | optional; `commit` (default) or `pr`. How the dashboard's Sentinel and Verifier sheets save a rules edit: `commit` pushes the validated config straight onto `baseBranch` as a fast-forward (and opens a config PR instead when that push is refused — a protected branch, a race, the network); `pr` always opens a config PR. Roster and Settings edits are PRs either way |
| `relayEvalPatches` | optional; `false` (default) or `true`. Off: a trial's patch is read on the host only — the bridge pushes no patch and the remote Evals tab offers no Patch link. On: the bridge pushes the newest trials' patches (each cut at 256 KiB, 768 KiB in all; older trials beyond that open only locally) through the scrubber to the hosted store, and the remote page opens them. Turning it off withdraws them only when the bridge next reads the key (minutes while the bridge runs); it does not purge the store. The same flag decides whether the Test set's snapshot carries each case's curation `reason` and `notes` (#856); off, the remote Test set shows titles, tags and grader kinds only. For a project whose code may leave the host |
| `evalSuggestionWeights` | optional; an object overriding the Evals Suggestions ranker's weights (#858): any of `blocked`, `parked`, `reverted`, `reviewRounds`, `doctor`, `slow`, `finishedByPerson`, plus the thresholds `reviewRoundsThreshold` (default 2 reviews) and `slowHours` (default 24), each a number >= 0. A key left out keeps the default; an unknown key is refused |
| `evalsNoiseFloor` | optional; `{ arms?, staleShare? }`. The test set's noise-floor run (#859): `arms` is how many identical live arms it runs, an integer from 2 to 6 (default 3); `staleShare` is the share of the floor's cases that may be added or retired before the floor no longer describes the set, above 0 and at most 1 (default 0.2). A noise-floor plan always runs the whole set, with no repeats |
| `evalsSaturation` | optional; `{ runs? }`. Saturated test-set cases (#860): `runs` is N, how many newest set runs in a row every arm must pass a case in before the Test set screen flags it saturated, an integer from 1 to 20 (default 3) |
| `evalsGuardrails` | optional; `{ maxCostRise?, minTokenCut? }`. The guardrail verdict's thresholds (#871): `maxCostRise` is how much more a quality proposal may cost than the baseline, a number from 0 to 10 (default 0.15, +15%); `minTokenCut` is how far a cost proposal must cut tokens, a number above 0 and below 1 (default 0.10, −10%) |
| `evalsImprover` | optional; `{ size?, failed?, autoMerge? }`. The improver's recommended run (#873): `size` is the most cases it takes, an integer from 1 to 200 (default 12); `failed` is whether the source run's failed cases go in first, a boolean (default true). `autoMerge` (#875) is a boolean, default off, and not wired to anything: a person merges every PR the improver opens |
| `promptFragment`, `coderFragment`, `plan` | project-relative paths |
| `journal.dir` | where this project's journal entries live in the harness repo |
| `journal.branch` | optional: publish this project's journal and project learnings to this branch of the project's own repo instead (see [The journal](#the-journal)) |
| `loops` | the roster: each entry a loop name (a coder) or `{ "name": "tria", "role": "triager" }` — see [GitHub side](#github-side) |
| `plugins` | optional; plugins to turn on, by name (e.g. `["orca"]`). Off by default — see [Plugins](#plugins) |
| `qodo` | retired, and ignored. It switched the loop's wait on a Qodo PR review, which was removed when Qodo's trial ended; a config that still carries the block loads as before, whatever the block holds |
| `executorGuard` | optional; `{ "refuse": [...], "requireTargets": [...] }` — project commands the executor may not run at all, or only with file targets, on top of the built-in ones (see [Delegated code generation](#delegated-code-generation)) |
| `ciDoctor` | optional, and only on a roster that names a `ci-doctor`; `{ "fixScope": [...], "neverTouch": [...], "pollSeconds": 300, "windowHours": 72, "autoRevert": true, "testTimeoutCeilingMs": 30000, "hookTimeoutCeilingMs": 120000, "retry": { "perCandidate": 1, "perDay": 6 }, "quarantine": { "file": "<path>", "cap": 3 } }` — every key optional and defaulted by the harness. `retry` may be lowered, never raised (see [The CI doctor](#the-ci-doctor)). `quarantine` has no default: it opts the project into [quarantine proposals](#the-ci-doctors-quarantine-proposals), and needs both keys |
| `prMedic` | optional, and required once the roster names a `pr-medic`; `{ "branches": ["felipearosr/*"], "quietMinutes": 15, "maxPushes": 3 }`; a `maxPushes` above 20 counts as 20. `branches` says whose pull requests the medic may touch and has no default — a glob reaching a roster loop's own `<loop>/` branches, or one outside the harness's `*`/`?`/`**` dialect, is refused. The other two are bounded here and defaulted by the medic's own tickets (see [The PR medic](#the-pr-medic)) |
| `clerk` | optional, and required once the roster names a `clerk`; `{ "mode": "shadow", "channel": "C…", "canvas": "F…", "shadowCanvas": "F…", "operator": "U…", "dashboardUrl": "https://…/p/<project>/intake", "ignoreUsers": ["U…"], "jira": { "site": "example.atlassian.net", "project": "OA", "intakeProject": "OAI" }, "settleMinutes": 10, "joinMinutes": 3, "canvasMinutes": 15, "batchSize": 20, "regressionDays": 30, "rowCap": 32, "attachmentMaxMb": 100 }`. `channel` and `jira` have no default; `jira.intakeProject` is the Jira intake board a live clerk files on and reads its duplicate candidates from (required in `live` and `quiet`; see [Slack intake on a Jira board](#slack-intake-on-a-jira-board)) and `jira.project` the person board a confirmed ticket moves to; `operator` is the Slack user a canvas the clerk has to create is shared with; `ignoreUsers` (optional, Slack `U…`/`W…` ids, empty by default) are the team members whose messages are never reports (see [The clerk](#the-clerk)); `prRepos` (optional, `owner/name` repos, default `example-org/acme-backoffice` and `example-org/acme-pwa`, empty for none) are the app repos whose PRs the intake page links when one names a ticket's key; `dashboardUrl` (optional, https) is the intake page the canvas links to on a `Ver todo el backlog:` line, left out when absent (see `dashboard/README.md`, "The intake page"); `mode` defaults to `shadow`, which writes nothing to Slack or Jira, and `quiet` writes Jira as live does and nothing the team sees in Slack (see [Quiet mode](#quiet-mode)); `holdOaMove` (live or quiet; default true in quiet, false in live) keeps a confirmed to-person ticket on the intake board instead of creating it on `jira.project`; `pwaAgents` (optional, default false) says an agent project works the pwa repo, so a `pwa` report the session judges `agent` is not forced to a person; the plan validator and the clerk's prompt both read it; the numbers default to the values shown, `rowCap` may not exceed 32, `batchSize` 50 and `attachmentMaxMb` (the largest report file attached to a ticket, in MB) 1024 (see [The clerk](#the-clerk) and [Report files on the ticket](#report-files-on-the-ticket)) |
| `appLabels` | optional, and required beside a `clerk` and for a triager on a Linear or Jira tracker; `{ "backoffice": "<label>", "pwa": "<label>" }`. The Slack intake's two app labels on the tracker: the clerk files each ticket under its app's label, and the rules that send a report to a person (both apps, or the pwa app with no agent project) read them. Not a harness default, because they are one deployment's label names; a keyed triager without them is refused at preflight, and a plan applied without them sends the report to a person. |
| `verifier` | optional, and required once the roster names a `verifier` (and refused when it names none); `{ "productionUrl": "https://…", "deploy": { "source": "vercel" \| "github-deployments" \| "netlify", … }, "sentry": { "org": "…", "project": "…" }, "windowHours": 24, "checkIns": [1, 6, 24], "trafficFloor": true, "revert": { "rateFactor": 5, "minEvents": 10, "minUsers": 2 }, "follow": { "loopPrs": true, "humanPrs": true }, "mode": "observe" }`, plus optional `language` and `mergeCommand`, and `enabled` (default `true`; `false` switches the verifier off while its gate keeps polling). `productionUrl`, `deploy` and `sentry` have no default (see [The verifier](#the-verifier)) |
| `sentinel` | optional, and required once the roster names a `sentinel` (and refused when it names none); `{ "reporter": { "kind": "sentry", "org": "…", "project": "…", "environment": "production" }, "lookbackHours": 24, "minEvents": 10, "minUsers": 2, "maxPerDay": 5, "mode": "observe" }`, plus optional `language`, and `enabled` (default `true`; `false` switches the sentinel off while its gate keeps polling). PostHog instead takes `{ "kind": "posthog", "project": "<numeric id>", "host": "https://eu.posthog.com" }` (`host` optional, an https URL, PostHog Cloud US when absent; no `org`). Connecting a reporter again keeps only the old `environment`; the Add connector modal refuses a key for one reporter while an active sentinel reads the other (disconnect it first). `reporter.kind`, `reporter.org` (Sentry's) and `reporter.project` have no default; `reporter.environment` is optional, and absent reads every environment (see [The sentinel](#the-sentinel)) |
| `worktreeSetup` | optional; the ordered steps a new agent worktree runs right after `git worktree add`, e.g. `[{ "name": "install", "command": "bun install --frozen-lockfile", "timeoutSeconds": 120, "installsDependencies": true }]`. `name` is kebab-case and unique, `command` one line; `timeoutSeconds` (1–150, default 120) and `installsDependencies` (default false) are optional. Every step's limit, defaults included, may sum to at most 150 s: the dashboard runs the steps inside the Add agent / Create checkout request, alongside its fetch, roster edit, push and PR, and its server times out an idle request at 255 s. Absent means `[]`, and a worktree is made exactly as before. Add agent and Create checkout run the steps in the new worktree, with the main checkout's path in their environment, so a step can copy an untracked env file from it (`dashboard/README.md` names the variable); the first step that fails or times out stops the rest and keeps the worktree, and the agent's page has Rerun setup. With an `installsDependencies` step, the readiness checklist's dependencies item reads that step's recorded result (`.ralph/logs/worktree-setup.json` in the worktree) instead of looking for `node_modules` (see `dashboard/README.md`) |

Unknown keys are refused, not ignored (the retired `qodo` alone is
ignored). Check a config with
`bun ~/ralph/loop/project-config.ts --json`.

`displayName`, `baseBranch`, `gates`, `requiredChecks`, `refuseFiles` and
`worktreeSetup` are the keys the dashboard's Settings page may change.
`--set-project` reads a JSON object on stdin that sets any of them (a gate
key's value replaces the whole object or list, and `worktreeSetup`'s the whole
list, `[]` included), nothing else, and prints the whole config, validated, ready to
commit; the Settings page runs it to open a config pull request
(`ralph-roster/project-settings-*`):

```bash
echo '{ "baseBranch": "dev" }' |
  bun ~/ralph/loop/project-config.ts --set-project --at origin/main
```

`tracker` and `secrets` are not among them: they decide what a loop can
reach. The Connectors page changes them through `--set-connector` instead
(#161), which reads `{ "tracker": <block> | null }` and/or `{ "secrets": {
"runner": "doppler", "project": "…", "config": "…" } }` (or `dotenv` with its
`file`, `1password` with its `vault` and `item`, or `none`) and keeps the existing `secrets.withhold` (an edit that
sets `withhold` itself is refused); `null` removes
the tracker block. It also takes `{ "slack": true | false }` and `{
"discord": true | false }` (#165), which add or remove that name in
`plugins`, and `{ "verifierDeploy": { "source":
"netlify", "site": "…" } }`, which replaces `verifier.deploy` whole and is
refused for a project with no `verifier` block (#164). It too lands only as a
config PR a person merges.

A loop reads the config once, at start: after the change merges, restart the
project's loops (for a new base branch, stop each, check out the new base in
its worktree, start it). The sentinel's and the verifier's rules are an
exception: their gates read them from `origin/<baseBranch>` every poll (see
those sections). So is `requiredChecks`: the CI wait, the merge hand-off sweep,
the quiet-host lease, the log readers and the ci-doctor's scan and retry read it
from `origin/<baseBranch>` each time they need it (#372, #608). The pr-medic and
the verifier are not among them: they take the list when their gate starts, so
restart those loops after a change to it.

Fragments are split into sections with `<!-- ralph:section NAME -->` markers;
the harness templates place each section with a `{{PROJECT_PROMPT_NAME}}` /
`{{PROJECT_CODER_NAME}}` placeholder (text before the first marker fills
`{{PROJECT_PROMPT}}`). A section the template does not place is refused rather
than silently dropped. `bun ~/ralph/models/models.ts --render-prompt ~/ralph/prompt.md`
prints the fully rendered prompt for the project you are standing in.

A template may also wrap lines in `<!-- ralph:if NAME -->` …
`<!-- ralph:endif NAME -->`: the block renders only when the project's config
turns `NAME` on (`PROMPT_CONDITIONS` in `models/models.ts`; today only
`CI_DOCTOR_QUARANTINE`, on when `ciDoctor.quarantine` is set), and the marker
lines never render. Blocks are resolved before the fragments are spliced, so a
project section placed only inside a block that is off counts as unplaced and
is refused. An unknown name, a nested block and an unclosed one are refused.

One fragment carries every role's guidance, namespaced by a prefix the role
declares: `TRIAGER_*` sections are the triager's, `CI_DOCTOR_*` the doctor's,
and unprefixed sections are the coder's. A render walks past the sections
another role owns, so adding a triager's guidance cannot break a coder's
prompt — while each role still refuses its own unplaced sections, and a
template that places another role's section is refused outright. The refusal
is therefore per role, not absolute: a section under a prefix no loop on the
roster holds reaches no model and nothing says so, because the render that
would refuse it never runs. Each role
also names the template it renders (`prompt.md` for a coder, `prompts/<role>.md`
otherwise): `--render-prompt --role triager` renders that one, and the
supervisor passes nothing but the role.

Five parts of the prompt are generated from `loops` rather than written out, so
they name the project's own roster ([`models/roster-prompt.ts`](../models/roster-prompt.ts)): the
"Who you are" section, §1's `git ls-remote` branch globs, and §5.3's provenance
lines, head-branch globs and `<Loop>` capitalisation example. The "Who you are"
block lists the **coders**, because it tells the reader who its peers are at
taking tickets; the other four list **every loop on the roster whatever its
role**, because they tell the reader whose branch, whose `-wip` and whose
provenance line are not theirs to touch. So a triager joining the roster does
change a coder's prompt — in those four lists and nowhere else, which
`prompts/prompt-render.test.ts` holds it to. How many LINES move is a different
question: the provenance list wraps, so a long enough roster spills it onto
further lines and shifts the paragraphs after it down.


### A project with several repositories

Why it is built this way: [ADR 0003](adr/0003-a-project-file-groups-repositories.md).
Its tickets are in Linear or Jira, or in the GitHub issues of its home
repository ([below](#github-issues-for-several-repositories)). The dashboard
shows one as a single project, with each ticket's repository on its row (#925).

**From the dashboard** (#926): name the project when you add it, or later in its
Settings, General. **Repositories** there lists what the project has and adds or
removes one. Each change is shown first as the list of what it will do, with
everything that is in the way, and nothing happens until you confirm it. It runs
the CLI below, so the rules are the same.

A project may hold several repositories, worked by one crew from one tracker.
Two files on the host say so, and a checkout with neither is a project of its
own, exactly as before:

- `~/.config/ralph/projects/<id>.json` (`$XDG_CONFIG_HOME/ralph/…` when set), the
  **project file**: `version`, `id`, `name`, `home` (the key of the home
  repository), `repos` (each a `key`, an absolute `path`, a `slug` and
  optionally a `label`, `repo:<key>` by default), `tracker`, `loops` and
  optionally `maxOpenPullRequests`. `tracker` and `loops` are spelled as in
  `.ralph/config.json`, and are required with more than one repository.
- `ralph-project.json` in the clone's git common directory, the **marker**: the
  project, this repository's key, and the home repository's common directory.

In a marked checkout the tracker and the roster are the project's. Everything
else is the repository's own `.ralph/config.json`, which must still be valid by
itself. The project id is the project's in every one of its repositories, also
over a `RALPH_PROJECT_ID` left in the environment, so they share one tracker
credential and one lineup. What belongs to one app stays apart: the home
repository's screenshot login is under the project's id, another's under its
folder's name.

**Joining repositories** (`projects/projects.ts`, #923). Run it in a checkout of
the project. Each command below takes `--dry-run`, which lists what it would do
and writes nothing, and `--json`.

| Command | What it does |
| --- | --- |
| `show` | Prints this checkout's project as JSON. |
| `create [--name N] [--key K]` | Gives a project of one repository a file and a name. Its loops see no change. |
| `rename N` | Changes the project's name. The id stays. |
| `cap N` or `cap none` | Sets or lifts the cap on open pull requests. |
| `tracker BLOCK` or `tracker github` | Moves a project of several repositories to another tracker, or changes how it reads the one it has. `BLOCK` is a config's `tracker` block as JSON. No pull request: the loops read it at their next poll. |
| `add PATH [--key K] [--label L]` | Adds the repository cloned at `PATH`. The first time, `--home-key` and `--home-label` name this one. |
| `remove K` | Takes a repository out. |
| `route TICKET K` | Labels an open ticket for one repository and takes any other repository's label off. Refused while the ticket is claimed. |
| `add-loop NAME [--role R]` | Puts a loop on the roster its repositories share. No pull request: the roster is in the project file. |
| `remove-loop NAME` | Takes a loop off it. Its worktrees stay. |

To make one project out of two that already run:

1. Choose the home repository. Its project id, tracker credential, claims and
   roster become the project's, and its loops may go on running. If they were
   started before this release, update the harness and restart them first; the
   command refuses until then.
2. Stop the loops of the other repository and let its pull requests merge.
   Sign its tracker token out later if you like: the project uses home's.
3. In the home checkout: `bun projects/projects.ts add ../acme-web --key web
   --home-key api --dry-run`. It says everything that is in the way at once.
4. Run it without `--dry-run`. It creates the repo labels in the tracker, puts
   home's on every open ticket home was already offered, and writes the project
   file and the two markers. It takes the other repository off the dashboard's
   list, where the project now stands for both.
5. Put the repo label on the new repository's tickets, make the crew's worktrees
   there (**Create their worktrees** on the dashboard, below) and start them. The project's roster is home's: a loop name that
   is only in the other repository's config is not in it, and the command says so.

**A repository that is not set up yet** (no `.ralph/config.json`) can join too
(#926). Its slug is read from its `origin`, and tickets with its label wait,
with "repository web is not set up on this host" as the reason, until its setup
pull request is merged and fetched. The config is looked for in the clone's main
checkout, then on `origin`'s default branch, then in its other worktrees, so a
main checkout left behind does not hold anything up. Open that pull request with
**Set up** on the repository's row. The form offers the project's coders as its
loops and leaves the tracker out, which the project already has.

`add` is refused while the repository has a running loop, a ticket one of its
loops still has claimed, or an open pull request from a loop; when its `origin`, its config and
its slug disagree; when it belongs to another project; and when a key, label or
repository is there twice. `remove` is refused for the same work in progress, and
while an open ticket carries the repository's label. Something it cannot read
counts as in the way. A refusal writes nothing. After an interruption, run the
same command again: at every point in between, tickets are held rather than
built twice.

`remove` leaves the clone, its branches and its `.ralph/` alone. The repository
is a project of its own again, on the tracker its own config names. The home
repository goes last, and takes the project file with it. Tickets keep their repo
labels.

`state-dir` prints the directory the project's shared state is in, and
`sibling-key` this repository's key when it is not home; scripts use both.

The repositories share what says who has a ticket: the claim leases and their
lock, the sleep, the usage-stop and Claude account overrides, the host lease,
the speed ledger, the triage locks, and the clerk's and sentinel's stores. All
of it is in the home repository's git common directory, where a project of one
repository already keeps it. So wherever this manual says "git's common directory" for
one of those, a second repository's loops use home's. Parks, blockers, CI
health, the closed-issue cache and the pr-medic's, reviewer's and verifier's
stores are about one repository's pull requests, and stay in its own. A claim
lease records the `repo` it was taken in; one without it is the home
repository's.

<a id="github-issues-for-several-repositories"></a>**GitHub issues for several repositories** (#924). The home repository's issues
are the tickets of all. The project file says so, as
`"tracker": { "kind": "github", "repo": "<home's slug>" }`; `add` writes it, and
any other `repo` is refused. File every ticket there, also one for the web
app, with its repo label. The other repositories' own issues are not read.

- Every issue call names that repository, wherever the loop runs. A pull request
  stays in the repository of its code, so issue 12 and pull request 12 are two
  things: only a pull request that closes, or is a part of, `owner/name#12`
  counts for ticket 12.
- In a ticket, `#12` is another ticket, whichever repository builds it.
- A pull request in another repository closes its ticket with
  `Closes owner/name#12`, the line `tracker.ts pr-ref 12` prints there. GitHub
  acts on it only when the merger may write to both repositories and the merge
  is into the default branch. Otherwise the loop's own `done`, after the merge, closes the
  ticket, as on Linear and Jira.
- The loops' `gh` login needs to read and write issues in the home repository
  from every one of them, and the labels a loop needs are looked for there.
- `RALPH_ISSUE_REPO` is that repository in the loops' environment. It is empty in
  the home repository, on Linear and Jira, and in a project of one.

**Which repository builds a ticket** is said by exactly one of the project's repo
labels on it, and by nothing else (`frontier/repo-route.ts`, #918). None, two,
a `repo:` label the project does not have, or one whose clone is not on this
host: no loop claims the ticket, on any path, and the frontier lists it under
**NO CLEAR REPOSITORY** (`human` with the reason `no-repository` and a `detail`
in its JSON), as the Backlog page does under "For you". A parent's label is not
inherited and no repository is the default. A spec needs no label unless a plan
lists it for closing.

- A loop is offered only the tickets of the repository its checkout is in.
  Every other ticket still counts as a blocker, so a web ticket waits for the
  api ticket it names.
- Once claimed, the claim decides: moving the label halfway does not move the
  work, and an unfinished claim is resumed only where it was made. A ticket
  with an open pull request in one repository is not claimed in another.
- The triager may claim an unlabelled ticket, since it builds nothing; it
  does not choose the repository.

**A loop pushes only to the repository its checkout is of** (`loop/push-fence.ts`,
#919):

- Before every poll, and again at the claim, `origin`'s fetch and push
  addresses, the repository's own `.ralph/config.json` and the project file must
  name the same repository. If they do not, the gate waits and says which one
  to correct. The supervisor stays up and goes on once it is mended.
- Every session runs with git set up, through its environment only, to send a
  push for any other GitHub address, over HTTPS or SSH, to one that does not
  exist (`ralph-push-refused://…`). `--no-verify` does not change that. No file
  in the clone is touched, and its own hooks run as before.
- The same environment adds a pre-push check of the exact address, beside the
  clone's hooks and the name guard. It is what stops a remote that has a push
  address of its own (`remote.<name>.pushurl`), which git exempts from the
  rewrite; `--no-verify` does skip this one. It needs a git that reads hooks
  from its config (`git hook list pre-push`; 2.55 does).
- `GH_REPO` is set for the session, so a `gh pr create` that names no repository
  goes to this one.

The journal and learnings still go to the harness's own repository: the CLIs
that write them drop the fence for that push alone.

This stops mistakes. It is not a security boundary: the host's GitHub login can
write to every repository, and nothing here takes that away. A token limited to
one repository is the only real one.

**A loop works in one repository at a time** (`claims/loop-turn.ts`, #920). It
has one supervisor in each repository, started there as always, and they share a
turn: `ralph/loop-turns/<loop>.json` beside the claim leases.

- The supervisor with the turn works. The others wait, reading no tracker, and
  their waiting line says `this loop is working in repository web`. They ask
  again within seconds of the turn being free.
- A supervisor takes the turn before it claims. It first lets each other one
  look at its own tickets, and gives way to one with a ticket that comes earlier
  in the project's order: urgent, then progress, then what frees most, then the
  lower number, as in one repository.
- The turn stays through waits on CI, reviews and merges, and ends when the
  supervisor looks and finds nothing begun. Work left unfinished comes before
  any new ticket. If it cannot read its tracker it keeps the turn, as it cannot
  tell whether it has work; the `gate-blind` alert covers that.
- A supervisor that died holds nothing. One that is paused and has no turn is
  waited for during two of its polls at most. A paused one that has the turn
  keeps it, as a paused loop keeps its ticket.
- A turn file that is malformed or cannot be written stops nobody: the gate says
  so and goes on, and the claim still keeps a ticket to one session.
- `--once` cannot wait for the others to look, so it only checks that none of
  them has the turn.

It holds for every role whose gate runs on the gate runner. A project of one
repository has no turn and no file. Outside the home repository the systemd unit
of a supervisor has the repository's key at the end:
`ralph-loop-<project>-<loop>-<key>`.

**A cap on open pull requests** (`frontier/pr-cap.ts`, #921). With
`maxOpenPullRequests` in the project file, no loop claims a new ticket while that
many are open. It works for a project file with one repository too. Without it
there is no cap, and nothing more is asked of GitHub.

- Counted, over all the repositories: open pull requests that carry a loop's
  stamp, waiting for a person included, and live claims that have none yet.
- Not counted: drafts, pull requests people opened, the claim of a loop that
  died, and a spec claimed to be closed.
- Only new tickets are held. A loop goes on with the work it has, hand-offs and
  spec closing go on, and so do the other roles.
- The gate's line says `no new ticket: 6 of 6 open (5 pull requests, 1 claim
  without one)`. `next.ts --dry-run` ends with the same count, and its JSON has
  it as `cap`.
- The count is made again under the claim lock, so two loops cannot both take
  the last place. A dead loop that comes back to its ticket can go one over.
- A repository whose pull requests cannot be read holds new claims. The gate
  names it, asks again, and the `gate-blind` alert covers it.

**Which agents run where** (#922). The triager, the clerk and the sentinel work
on the backlog of the whole project, so they run in the home repository only
(`homeOnly` in `roles/roles.ts`). Started in another one, each waits, saying which
is home, and asks its tracker nothing. The other roles work on one repository's
code, checks or pull requests: start one in every repository that needs it.

- A ticket a role files about its own repository carries that repository's label:
  the ci-doctor's, the verifier's fix ticket and the reviewer's follow-up. A
  split's children carry the label of the ticket they came from. Nothing else sets
  one. The triager's plan is refused if it does, and `tracker.ts create` says so
  when no loop would take the ticket it opened.
- An alert is the project's, for the devices that chose it, and its subject begins
  with the repository: `web: …`. The speed ledger's events have it as `repo`. The
  journal names each repository by its own `displayName`.
- An automation's start, stop, pause or resume reaches a loop's supervisor in every
  repository. One whose clone cannot be listed fails the run, and the others are
  still reached. A prompt runs at home, or in the repository its action names
  (`"repo": "web"`), which the dialog on the Automations page offers.

**The project's settings on the dashboard** (#928). Three things belong to the
project, and each is set once:

- **Its cap**, on Settings beside its repositories, with the count the gate goes
  by. While the cap is what holds the crew, the agents and the Backlog page say
  so, for example `6 of 6 open`.
- **Its tracker**, on Connectors. In a project with several repositories it is
  saved in the project file, with no setup pull request. Another team or project
  is refused while a loop holds a ticket, since its numbers name other tickets;
  the tickets themselves are not moved. GitHub issues are always the home
  repository's.
- **Its agents**, as above.

Gates, base branch, required checks and worktree setup stay in each repository's
own `.ralph/config.json`. Settings shows one repository at a time, with a choice
of which, and saves by a pull request in that one. Its merge rule is shown there
and changed only by hand. The other Connectors go by the home repository's
config.

**The crew on the dashboard** (#927). An agent is one row, which names the
repository it is working in; its page lists its supervisor in each one, and which
are waiting for their turn.

- **Add agent** makes a worktree in every repository and puts the name on the
  project's roster. The triager, the clerk and the sentinel get one, at home. A
  repository that is not set up yet is passed over, and the answer says so.
- The home repository's worktrees stay where they always were. Another's go in a
  folder with its key: `~/.local/share/ralph/workspaces/<project>/<key>/<name>-loop`.
- After **Add repository**, **Create their worktrees** on the project's
  Repositories makes the ones its agents have none of there yet.
- Start, Stop, Restart, Pause and Resume go to each of the agent's supervisors. If
  one refuses, the answer names its repository, and the others have done as told.
- Removing an agent, or the project from the dashboard, looks for live work in
  every repository first, and changes nothing if one has a running supervisor or
  cannot be read.
- The watch that restarts crashed loops, and the one that hands work back after a
  migration was applied by hand, look after every repository.

**When the project file cannot be read** (missing, malformed, from a newer
harness, or not listing this checkout), nothing falls back to a project of one
repository. Every role's gate waits, printing the reason, and asks again at its
interval, and the operator gets the `gate-blind` alert if that lasts. It goes on
by itself once the file is mended. A supervisor *started* in that state refuses,
as it does for an invalid `.ralph/config.json`.

### Linear and Jira projects

A project's tickets may live in GitHub issues (the default), one Linear team, or
one Jira project (felipearos/ralph#330). Pull requests, checks and branches stay
on GitHub whatever the tracker; only the tickets move.

**Connect it from the dashboard.** In the project's setup form, the Tracker
section lists the issue tracker's connector cards (GitHub issues, Linear,
Jira, and Local shown but not chosen); choosing Linear or Jira opens its form,
the same one the Connectors page's Add connector modal draws (#161). It takes
the token (a Linear personal API key, or a Jira site, account
email and API token). **Connect** tests it and, once the tracker accepts it,
stores it on this machine in the same step. Pick the team or project (the only
one the token sees is picked for you), the state a claim moves to and the
state a finished ticket moves to (preselected to `In Progress` and `Done` when
the tracker has them), and an optional scope label; the `tracker` block goes
into `.ralph/config.json` through the setup PR. On a project already set up,
the Connectors page connects Linear or Jira the same way and opens a config PR
(`ralph-roster/project-settings-*`) writing only the `tracker` block;
reconnecting the tracker the project already reads merges onto its block, so
a hand-set `scopeLabel`, `states.review` or `states.canceled` survives. Its
Disconnect opens the PR removing the block (back to GitHub issues) and keeps
the stored credential while that PR is open, since running loops still read
the tracker: once it merges, restart the loops and Disconnect again, and with
the base branch already off Linear and Jira and the project's checkout
config pulled off it too (a checkout that still names Linear or Jira, or
whose config cannot be read, keeps the credential) it deletes the credential
(`tracker/tracker.ts connect-remove --project <id>`). A chosen card whose
credential is missing offers Disconnect as well as Add, and a Linear or Jira
card the config no longer names whose credential is still stored offers
Disconnect, so a leftover token can be removed. A project keeps one tracker
credential, so switching between Linear and Jira means disconnecting the one
first, whether it is connected or only stored (a setup PR still open):
the other's Add waits, and `connect-save` refuses to store one kind over a
valid credential of the other (a same-kind save rotates the token). Project
setup, before the checkout has a `.ralph/config.json`, may switch it: nothing
reads the stored credential yet, so its save runs `connect-save --replace`:

```json
"tracker": { "kind": "linear", "team": "AND", "workspace": "exampleorg", "scopeLabel": "acme-backoffice" }
"tracker": { "kind": "jira", "site": "example.atlassian.net", "project": "OA", "states": { "claimed": "En curso", "done": "Listo" } }
```

A third keyed kind, `local`, keeps a trial sandbox's tickets in one JSON file on
the host (felipearos/ralph#527): `{ "kind": "local", "key": "SBX", "file":
"/abs/path/tickets.json" }`. It needs no credential, `file` must be absolute
(every `tracker/tracker.ts` call runs from its caller's directory), and it takes no
`scopeLabel`. `seedLocalTracker` in `tracker/local.ts` writes a ticket into it.
The dashboard's connector never offers it.

`states` defaults to `{ "claimed": "In Progress", "done": "Done" }`. A third,
`canceled`, has no default and is only worth spelling when a ticket routed
elsewhere should not land in the state the two above name: on Linear the
adapter finds the team's own `canceled`-type state unaided, whatever it is
called, and on Jira — which has no cancelled status type — a cancel falls back
to the `done` state rather than leaving the ticket open. A fourth, `review`,
also undefaulted, is where a ticket handed to a person goes on a
`merge: "human"` project (`For Review` on the backoffice's Linear team); a
workflow without one leaves the ticket where the claim put it.
`scopeLabel`, when set, narrows every listing to the issues carrying it: one
Linear team often holds several repositories' tickets, and without it a loop
would take a sibling repo's ready work.

**The credential** is `$XDG_CONFIG_HOME/ralph/trackers/<project-id>.json` (else
`~/.config/ralph/trackers/…`), mode 0600, never in the repo. A file other users
can read is refused. The orchestrator's rails deny reading the directory; the
session reaches the tracker only through `bun "$RALPH_HOME/tracker/tracker.ts"`, which
loads the file itself. With no credential, preflight refuses to start (pointing
at the dashboard), and a running loop's gate waits, naming why, until the
project is connected again; it never halts over it.

**Filing a ticket.** `bun tracker/tracker.ts create --title <text> (--body <text> |
--body-file <path|->) [--label <name>]...` opens one issue through the same
door, on whichever tracker the project uses; use it instead of
`gh issue create`. It makes any missing label first and opens nothing when a
label cannot be made, then prints `<ref>\t<url>` on one line.

**Ticket numbers stay integers.** The project is pinned to one team or project,
so `AND-184` is ticket 184: branches are `<loop>/184-…`, the lease is 184, the
spec file is `spec-184.md`. `tracker/tracker.ts ref 184` prints the tracker's spelling.
In a Linear or Jira body only `<KEY>-n` is a ticket reference (`## Parent`,
`## Blocked by`, `plan.md`'s fences); `#73` there is a GitHub pull request. A
reference with another key is ignored with a warning. The tracker's native
parent and "blocks" relations count as `## Parent` and `## Blocked by`. When
the `## Parent` text and the native parent disagree, the text wins; the native
one counts only when the text names no ticket of this project. The frontier's
graph and the triager's spec-closing pass read that rule from
[frontier/relations.ts](../frontier/relations.ts), which is told which
repository or key is the project's own (#611). So is every reader of the
plan's fences: `planIdentity` in [frontier/plan.ts](../frontier/plan.ts) takes
it from the config, so the fences read the same with the tracker disconnected
(#613).

**Claims.** A claim adds `<loop>-wip` and moves the ticket to the claimed state;
finishing moves it to the done state, removes every `-wip` and adds
`<loop>-done`; a stuck ticket gets `<loop>-blocked` and keeps its state. A
block or a hand-off to a person removes only the calling loop's own `-wip`:
another loop's is its live claim on a duplicated ticket (#274). A
failed state move is a warning: the label is the fence. The tracker cannot see
GitHub, so an open PR fences its ticket when its branch is `<loop>/<n>-…` or its
body names `<KEY>-n` outside code, and the PR body carries `tracker/tracker.ts pr-ref <n>`'s line
(`Ticket: AND-184 <link>`) instead of `Closes #184`, which would close an
unrelated GitHub issue. With `--criteria` it also prints the ticket's
`## Acceptance criteria` section, every ticket reference in it quoted as code,
so a criterion naming a sibling ticket neither closes nor fences it.

**Time limit.** One request to Linear or Jira, its body included, may take 30
seconds; then it fails with an error naming the tracker, and Add connector
reports the tracker as unreachable (#652).

**Roles.** Coder loops and the triager run on Linear or Jira. There the triager
does the Slack intake only (#396): an open `slack-intake` report in scope with
no outcome label is either rewritten into an agent brief and labelled
`agent-proposed` (`ready-for-agent` with `triage.autoReady: true` in
`.ralph/config.json`), or recorded as a person's with a one-line Spanish
reason. A person's report is moved to Jira by the triager's intake gate
([`triage/gate.ts`](../triage/gate.ts), #397), never by the model: with
`triage.jira: "live"` (plus `jiraSite`, `jiraProject` and an optional
`issueTypes` map from `Error`/`Tarea`) it files the Jira ticket with clara's
fields, the reason and links back, comments `Pasa al equipo: OA-n`, adds
`moved-to-jira` and cancels the Linear issue, each step re-runnable after a
crash; `"shadow"` writes one `Se crearía OA-? con: …` comment and the label
and makes no Jira call. Reports routed in shadow stay open with the label, and
switching to live does not re-send them: close them by hand. Only one
triager's gate hands off at a time (a lock in git's common directory). `RALPH_CLERK_JIRA_TOKEN` is a gate-only secret of the
triager, checked at preflight only when live, and a denied Jira call stops the
loop with the remedy. Its plan is applied through the tracker interface
([`triage/keyed.ts`](../triage/keyed.ts)), and a report with a `Prioridad: Highest`
line, `por-decidir`, both app labels, or the pwa label outside a pwa project is
always a person's (the labels are the project's `appLabels`; a keyed triager
without them is refused at preflight). The ci-doctor still creates issues past what the interface
carries, so the config refuses it on such a project, and findings skip filing a
ticket.

### Screenshots of a UI change

A loop whose diff changes what a screen draws photographs each screen it
touches, as the base draws it and as its head does, looks at both itself
before the PR, and puts them side by side in the PR body
([`review/ui-shots.ts`](../review/ui-shots.ts)). A person reviewing then sees the change
instead of imagining it from JSX, and a broken layout is caught by the loop
rather than by them. A project opts in with a `screenshots` block:

```json
"screenshots": {
  "viewport": "phone",
  "serve": "node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port {port} --strictPort",
  "requireEnv": { "VITE_SUPABASE_URL": "https://example-ref.supabase.co" },
  "dismiss": ["Ahora no"],
  "locale": "es"
}
```

`viewport` is the size the project's users hold it at: `phone` (393×852 at 2×,
an iPhone 15, with its safe areas emulated and its Dynamic Island drawn over
the shot, for the PWA) or `desktop` (1440×900, for the backoffice). The
browser's locale follows `locale` (`es-CL` or `en-US`). `serve`
runs in a throwaway worktree at the photographed commit, with the project's
`node_modules` hard-linked in (Vite will not serve fonts through a symlink).
`login` is `supabase` (the default: a password sign-in, injected as the session
supabase-js keeps in localStorage) or `none`. `requireEnv` is checked before
the server starts, so a swapped credential file cannot point a loop's dev
server at production. `dismiss` names buttons clicked when showing, before each
shot: a welcome tour that covers the page. `locale` is the PR section's
language.

Each page is given time to draw, once after it loads and again before its shot:
until its `#root`, when it has one, holds text, and no visible
`[data-slot="skeleton"]` is left. Each of the two waits ends after 30 seconds.
A page still loading at its shot is photographed as it stands, and its output
line says `STILL LOADING`. A dialog that loads without a skeleton is not
noticed: give its route a `wait:<text>` step.

**The credential** is `$XDG_CONFIG_HOME/ralph/screenshots/<project-id>.env`
(else `~/.config/ralph/screenshots/…`), mode 0600, never in the repo:
`SHOTS_EMAIL` and `SHOTS_PASSWORD` are the test account, every
other `KEY=value` line goes to the dev server's environment. The orchestrator's
rails deny the directory. A project with `login: "none"` needs no credential
file: this repository's own block is one, and photographs the dashboard's demo
at phone size. Without a file the project needs, or without a chromium in
Playwright's cache, `review/ui-shots.ts status` says why and the loop notes in the PR
that it took none; it never blocks a ticket over it.

A route reaches a state no URL does with steps after it, `|`-separated, run
before its shot: `click:<name>`, `fill:<label>=<value>`, `press:<key>`,
`wait:<text>`, `eval:<js>` — `"/|click:Abrir menú lateral|click:Almacenamiento"`.
A failed step is reported, and so is a page that shows a password field: a
login under the route's own URL is still a login.

`publish <pr>` commits the PNGs to the repository's `ralph-screenshots` branch
through the GitHub API, under `pr-<n>/<stamp>/`, and links them from the PR
body, so the PR's own diff carries no images and a private repository's images
show to anyone who can read the PR. Delete the branch whenever it grows; an
old PR's images go with it.

## Roles

Each loop on the roster holds a **role** ([`roles/roles.ts`](../roles/roles.ts)): `coder`,
`triager`, `ci-doctor`, `pr-medic`, `clerk`, `verifier`, `sentinel` or `reviewer`. The role is the one
place a loop's behaviour is declared — which stages it runs, which prompt it renders, what its intake asks,
which preflight checks apply, which labels it needs and which verdicts it may
end on. No decision reads the role from the environment: `RALPH_LOOP_ROLE` is
exported FROM the roster and never read as the source of truth, so a hand-run
command asks the same questions the supervisor does.

### The roster

The roster is `loops` in the project's committed `.ralph/config.json`, required
and non-empty. An entry takes either form:

```json
"loops": ["ralph", "rafa", { "name": "tria", "role": "triager" },
          { "name": "doc", "role": "ci-doctor" }, { "name": "nova" }]
```

A plain name is a **coder**, exactly as before roles existed; any other role is
written as an object. `role` may be left out and defaults to `coder`, so `nova`
above is a coder too. Names are one lowercase word (`a-z`, then `a-z` or `0-9`)
and unique across both forms and every role; `default` and the stage heads
`orchestrator`, `executor`, `mapper` and `review` are reserved and refused as
loop names. Every claim fence reads every name whatever its role, so a
triager's `tria-wip` keeps coders off an issue and a coder's `-wip` keeps the
triager off.

```bash
bun ~/ralph/loop/project-config.ts --json             # each loop's role, under `roster`
bun ~/ralph/loop/project-config.ts --role-of tria     # one loop's role
bun ~/ralph/loop/project-config.ts --add-loop tria --role triager
```

`--add-loop` without `--role` writes a bare string rather than an object, so a
roster of coders stays spelled the way it always was.

### What each role is

| | `coder` | `triager` | `ci-doctor` | `pr-medic` | `clerk` | `verifier` | `sentinel` | `reviewer` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Does | takes a ready ticket off the frontier, builds it and shepherds its pull request to merge | reads untriaged issues and makes them ready for a coder, or says why not | watches the base branch's CI and diagnoses, retries or fixes what breaks it | takes a red run on one of the operator's pull requests and gets it back to green | files the settled reports of one Slack channel as Linear issues, and keeps the channel's canvas in step | follows merged pull requests into production and verifies each against its ticket | watches the error reporter and files diagnosed `ready-for-human` tickets for new or regressed production errors | reviews each open pull request's head with every reviewer on its panel and posts their merged findings as one advisory review |
| Never does | triages nothing: applies no difficulty label and promotes nothing | writes no code, opens no pull request, waits for no CI | takes nothing off the frontier | merges nothing, and touches an agent loop's own branch only to adopt the red pull request of a loop that is unattended, handing it back when that loop returns | writes nothing from the session: it only classifies, and code makes every Slack and Linear write | writes no code and opens no pull request from the session: act mode's revert is the gate's | writes no code, never writes to Sentry and never labels `ready-for-agent`; the session makes no tracker write — code does | writes no code, never fails a check or requests changes, and the session makes no GitHub write — the gate posts |
| Stages | all six | `orchestrator`, `mapper`, `review.spec` | all six | all six | `orchestrator`, `code-context` | `orchestrator` | `orchestrator` | `orchestrator` (its panel runs `review.correctness` / `review.standards` through `loop/inspect.sh`) |
| Intake gate | `frontier/frontier-gate.ts` | `frontier/frontier-gate.ts` | `ci-doctor/gate.ts` | `pr-medic/gate.ts` | `clerk/gate.ts` | `verifier/gate.ts` | `sentinel/gate.ts` | `reviewer/gate.ts` |
| Frontier bucket | READY NOW | the triage buckets | none — a case lease, then the issue by number | none — a red operator pull request, or an unattended loop's adopted one, claimed with `-wip` on the PR | none — settled reports in its Slack channel | none — a due check-in of a watch, leased | none — a qualifying reporter issue, leased | none — a settled pull request head, leased |
| Prompt | [`prompt.md`](../prompts/prompt.md) | [`prompts/triager.md`](../prompts/triager.md) | [`prompts/ci-doctor.md`](../prompts/ci-doctor.md) | [`prompts/pr-medic.md`](../prompts/pr-medic.md) | [`prompts/clerk.md`](../prompts/clerk.md) | [`prompts/verifier.md`](../prompts/verifier.md) | [`prompts/sentinel.md`](../prompts/sentinel.md) | [`prompts/reviewer.md`](../prompts/reviewer.md) |
| Fragment prefix | none (unprefixed) | `TRIAGER` | `CI_DOCTOR` | `PR_MEDIC` | `CLERK` | `VERIFIER` | `SENTINEL` | `REVIEWER` |
| Poll interval | 300s | 600s | 300s | 300s | 300s | 300s | 300s | 120s |
| Phases | yes | no | yes | yes | no | no | no | no |
| Host lease | yes | no | yes | yes | no | no | no | no |
| Worktree invariant | none | `clean-detached` | none | none | `clean-detached` | `clean-detached` | `clean-detached` | `clean-detached` |
| Jav-routed | yes | no | no | no | no | no | no | no |
| Sigils | all eight | `DONE`, `ALL_BLOCKED`, `RETRY_LATER`, `NEEDS_TRIAGE` | all but `COMPLETE` | all but `COMPLETE` | `DONE`, `ALL_BLOCKED`, `RETRY_LATER`, `NEEDS_TRIAGE` | `DONE`, `ALL_BLOCKED`, `RETRY_LATER`, `NEEDS_TRIAGE` | `DONE`, `ALL_BLOCKED`, `RETRY_LATER`, `NEEDS_TRIAGE` | `DONE`, `ALL_BLOCKED`, `RETRY_LATER`, `NEEDS_TRIAGE` |
| Labels beyond the triple | none | the seven triage labels, plus the project's Jav difficulty labels | `ci-health`, `priority:urgent` | none — its triple goes on the pull request | none | `following`, `verified`, `unexercised`, `inconclusive`, `needs-human` | `ready-for-human` | none |

The five stages are `orchestrator`, `executor`, `mapper`, `review.standards`
and `review.spec`. The eight sigils are `DONE`, `ALL_BLOCKED`, `COMPLETE`,
`NEEDS_TRIAGE`, `RETRY_LATER`, `AWAIT_PR`, `AWAIT_HOST` and `PHASE`. The seven
triage labels are `needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`, `spec` and `duplicate`. Every loop also needs its
own `<loop>-wip`, `<loop>-blocked` and `<loop>-done` whatever its role. The
behaviours in the last four rows are the ones the supervisor used to hold for a
coder alone; [GitHub side](#github-side) describes what each of them does.

### The gate runner

An intake gate blocks between iterations until its role has work, and
`ralph.sh` reads its verdict from its outcome file (below) and its exit status
alone (#325). The gate's printed lines are for the operator; gates keep
printing them unchanged, which also serves a supervisor from before #325 that
is still running. The wait
itself is one module, `loop/gate-runner.ts` (#315): a role's gate gives it the
gate's name (the prefix of its lines), the role's default poll interval, and a
poll that answers *work* (the case text), *idle* (a reason, and optionally its
own wait before the next poll), *broken* (a reason) or *control* (the poll
itself queued a command the supervisor must read, and the run ends on the
control hand-back exactly as a command seen during the sleep ends it; #322);
any of the four may carry extra log lines, which the runner prints in order
before that poll's waiting or final line (#320: whether a line is worth
printing is the poll's call, not the runner's); a holding role's poll
may also answer one of the two hold hand-backs (below). Each poll is told
whether it is a single ask, its (resumed) poll number and the run's interval.
The runner owns the
rest: the single ask (`--once`: work is exit 0 with an outcome file saying
work, the operator seeing `<gate>: work available — …`; nothing is exit 1,
seen as `<gate>: nothing to do — …`; broken is exit 2 with the reason on
stderr; the supervisor judges by the exit status and the outcome file, never
the printed line, #325), the blocking loop and its waiting line
(`<gate>: <reason> at <time> — waiting <n>s (poll <k>, idle <d>)`), resuming a
wait across hand-backs (`RALPH_GATE_WAITING_SINCE`, `RALPH_GATE_POLLS`),
sleeping in `RALPH_CONTROL_POLL_SECONDS` slices, the control hand-back
(`<gate>: control command waiting — handing back to the supervisor`), the stop
when the supervisor is gone (`<gate>: supervisor <pid> is gone — stopping.`),
and the secret re-read hand-back (polls 1, 2, 4, 8, then every 12th from 24,
only with `RALPH_SECRET_REREAD=1` and an unread secret the gate uses). A poll
that throws during a blocking wait is one idle poll, logged as
`the poll failed: …`, and the wait goes on. Before each poll the runner asks
whether the checkout can say which project it is, and while it cannot the poll is
idle with that reason ([above](#a-project-with-several-repositories)).

**A gate that cannot read its source.** A gate that fails to read what it polls
waits and asks again, for as long as that takes. An idle answer therefore says
whether the poll read its source (`unread`, #634), and the runner notes each
poll of a blocking wait in `loop/gate-blind.ts`. When every poll for
`RALPH_GATE_BLIND_ALERT_SECONDS` (default 3600; anything but a positive whole
number is the default) was unreadable, it pushes one high-priority `gate-blind`
notification naming the source, the reason and since when, and the gate keeps
waiting. A poll that read its source and found nothing never counts, and the
next readable poll ends the episode, so a later one alerts again.

- *Once per host.* The record is one file per host,
  `$XDG_STATE_HOME/ralph/gate-blind.json` (default `~/.local/state/…`). Loops
  that cannot read the same source for the same reason share one alert,
  whatever their project; a loop with another source or another cause gets its
  own. A refused or missing credential, a refused access and a reason the gate
  does not recognise are shared within one project only (GitHub's login is the
  host's, so a refused one is shared by all).
- *One source at a time.* A gate that reads two sources (the ci-doctor's CI,
  then GitHub) starts its count again when the one it cannot read changes.
- *Throttled reads* are left out until the reset they named has passed (the
  gate's own wait, when they named none). A service that still throttles after
  that counts as unreadable from then on.
- *Cached answers.* The ci-doctor's and the pr-medic's gates go on deciding from
  what they last read. A failed read still counts until one succeeds.
- *Gaps.* A loop that made no polls for longer than its wait explains (a
  suspended host, a sleeping project) starts its count again.
- *What it says.* The reason is one of a few fixed phrases ("it could not be
  reached", "it refused the login"), never the error's own text, so no token or
  private name can reach it. The gate's waiting line in the supervisor log has
  the detail. With the host's network down the push itself may not leave the
  host; the dashboard's alert feed still shows it.

A single ask (`--once`) and a gate run by hand record nothing.

Two hand-backs exist only for a role that holds a refuted verdict (#771, the
coder's): *hold budget spent* (`<gate>: hold budget spent — <subject> held
since <time> (<age>) — after poll <k>`, `<k>` the resumed poll count) and
*hold released* (`<gate>: hold released — <reason>`). Both end the wait at
once with exit 0, with no waiting line and no sleep.

The reviewer's gate, the verifier's (#318), the sentinel's (#319), the ci-doctor's (#320), the pr-medic's (#321), the clerk's (#322) and the coder's gate run on it
(#323), and the triager's gate reaches it through the coder's poll: it adds only its hand-off pass
before each poll, and its wait lines keep the `frontier-gate` prefix. The
coder's poll (`coderPoll` in `frontier/frontier-gate.ts`) carries what the
coder's gate does around a probe: the park sweep (blocking waits only, when
the supervisor asks) and the wrapping gate's step, each best-effort; the
hold read before the probe; the claim, only under `--claim` and only on a
reported ticket, fenced off the held subject; and the throttled wait, which
grows with each consecutive throttled poll and is the wait the poll names.
The ci-doctor's poll keeps what the runner knows nothing about by closing
over it: the read cache one poll hands the next (so its GitHub reads stay in
their budget), and the last retry line, printed only when it changes (always
on a single ask). It names its own wait: what a throttled read asked for, else
a jittered interval, and a poll that throws is an idle poll on that same
jittered wait (a single ask still exits 2). Its interval is the project's `ciDoctor.pollSeconds` when
set, which wins over the argv interval `ralph.sh` passes, else that argv
interval, else the role descriptor's; an unreadable config falls back and the
gate goes on.
The pr-medic's poll (#321) closes over the same two things, its read cache and
the last retry lines printed (only when they change, always on a single ask),
and names its wait the same way, from its argv or role-descriptor interval. It
adds the resumed line (`pr-medic-gate: PR #<n> already carries <loop>-wip —
resuming this loop's claim`) after the retry lines and before the work line. A
single ask under `--dry-run` claims nothing and retries nothing: that is the
gate's wiring, not the runner's.
The clerk's poll (#322) is one clerk poll: a settled report batch first, else
one prepared code-context case, else idle on the clerk's own backoff. A
refused poll (no Slack token, no Jira credential or intake board, a
permission Slack denies: a denial the clerk cannot work past) prints its
remedy line, queues a `stop` in the control inbox and answers *control*; when
the stop could not be written it answers *broken*
(`clerk-gate: the stop could not be written to the inbox — failing so the
supervisor stops`), and a single ask of a refusal is broken either way, its
`nothing to do` line on stderr. Every intake gate now runs on the runner; none
carries its own copy of the wait. Every gate on the runner passes the shared gate contract suite
(`loop/gate-contract.ts`), run against the real gate as a process in a scratch
project (`reviewer/gate-contract.test.ts`, `verifier/gate-contract.test.ts`, `sentinel/gate-contract.test.ts`, `ci-doctor/gate-contract.test.ts`, `pr-medic/gate-contract.test.ts` (a fake `gh` that lists no PR), `clerk/gate-contract.test.ts` (the clerk fixture's `.ralph/`, a store no poll has started),
`frontier/gate-contract.test.ts`, `triage/gate-contract.test.ts`; the last two with fake `gh`, `bun` and `git`
from `test-support/fake-gate-bin.ts`).

The gate runner is the one home of a gate's wait: the supervisor pid and
gone-supervisor checks, the secret re-read, the wait resume, sleeping in
slices, the control slice, the interval reader and the duration format all
live in `loop/gate-runner.ts`, and every module that needs one imports it from
there; the coder's gate no longer passes them through (#326). Writing a new
gate is writing its poll and its wiring (the name, the default interval, the
`gateMain` call), never a wait.

No role's gate imports another role's gate (#314), with one exception: the
triager's gate wraps the coder's gate. No other source module (tests aside)
imports the coder's gate (`frontier/frontier-gate.ts`), and every intake gate a role declares in
`roles/roles.ts` runs through the gate runner with no wait of its own.
`loop/gate-imports.test.ts` pins all three, reading the roles from their
descriptors so a role added later is covered. What gates and other modules
share lives in a module that is not a gate: `loop/gate-runner.ts` (the wait),
`frontier/pull-requests.ts` (the provenance
pattern, adoption and the shepherdable pull request), `frontier/plan.ts`
(where the plan lives and whose tickets it names; its fences are parsed in
`frontier/next-tasks.ts`),
`loop/bounded-run.ts` (one run of a command that always ends),
`tracker/command.ts` (the one way to run `gh`, which
`tracker/one-gh-runner.test.ts` pins with two exceptions, the start-up check and
the frontier gate's probes, #1253), `ci-doctor/gh.ts`
(the doctor's `gh` calls, and its ticket writes with their second look),
`ci-doctor/wait-policy.ts` (the jittered interval and the throttle wait) and
`ci-doctor/retry-wiring.ts` (the CI retry the pr-medic's gate wires the same
way as the doctor's).

#### The outcome file

A gate on the runner also reports its outcome as fields (#316). Before each
ask, blocking or `--once`, the supervisor removes any earlier file and names a
path in **`RALPH_GATE_OUTCOME_FILE`** (`.ralph/logs/.gate-outcome-<pid>`).
Given the path, the runner writes the outcome there, whole to a temporary file
renamed into place, before it prints its last line; without it, it writes
nothing and prints exactly what it prints with it. A file that cannot be
written costs one line just before the last (`<gate>: could not write the outcome file …`),
and the lines and the exit status are unchanged. A broken gate writes no file.

The file is plain text, one `key=value` per line, every value one line:

```
version=1
gate=<gate name>
outcome=<work | nothing | control | supervisor-gone | secret-reread | hold-budget | hold-released>
case=<case text>                       work
fields=<yes | no>                      work: written, no longer consulted (#325)
ticket=<n>  claimed=yes  watch_pr=<n>  held=yes        work; each optional
intake.<name>=<value>                  work; any number
reason=<text>                          nothing (only from --once)
pid=<n>                                supervisor-gone
wait=<seconds>  poll=<n>               secret-reread
reason=<text>  poll=<n>                hold-budget (reason: the held subject), hold-released
end
```

(one field per line; the table above only groups them). The supervisor reads
it with shell built-ins, and only when it is whole: the `version=1` line
first, the `end` line last, an outcome it knows. Unknown keys are skipped.
Anything else (no file, no end marker, an unknown version or outcome) is no
usable file. The supervisor log says which it found:
`gate outcome: read from the outcome file (<outcome>)` or
`gate outcome: no usable outcome file`.

Exit 0 with no usable file is a gate that did not reach a verdict (#325), and
the supervisor never spawns a session on a guess. It takes the same bounded
retry as a failed exit: the say line `<loop>: the intake gate did not reach a
verdict (status 0) — retrying in <n>s (try <k> of <N>)`, a `gate-retry`
record, and the try's note in `.ralph/logs/runner-failures.jsonl`, which
quotes the gate's last line. After
`RALPH_GATE_RETRY_MAX` tries it says `the intake gate failed to start;
stopping.`, records a `gate-broken` stop and exits 1, with no session spent.
A single ask that exits 1 is "nothing to do" and needs no file.

What to do: the gate is not writing its file. Usually that is a gate older
than #316 under this supervisor (a worktree or harness checkout left behind),
less often a gate killed mid-write or a full disk. Update the worktree and the
harness so the gate runs on the runner (`loop/gate-runner.ts`), read the
gate's own lines in the supervisor log, then restart the loop with
`start.sh`.

The outcome decides what happens next, and the lines are never consulted: `work` spawns, `control` goes back to the control checkpoint,
`secret-reread` re-reads the secrets and sleeps the rest of `wait` (resuming
the wait at poll `poll`), `nothing` is a single ask's empty verdict.
`hold-budget` tells the operator once (the `gate-hold-exhausted` push), marks
the verdict record notified and keeps waiting without a session, resuming the
wait at poll `poll`; `hold-released` marks the record released, says why from
`reason`, and asks again (#324). A single `--once` ask never holds, so a
`--once` file naming either is ignored as unusable there.

A work outcome's details come only from its fields, and an absent field means
"not applicable": the supervisor takes the frontier ticket the claim-race
check asks about from `ticket`, whether the gate already holds its claim from
`claimed`, the pull request the backoff watches from `watch_pr` and nothing
else, and whether a usage drain may take it from `held`. It never parses the
case text, which reaches the session as `RALPH_INTAKE_CASE` as it is. The coder's gate,
and the triager's through it, describes its work since #324: a frontier
ticket as `ticket`, plus `claimed=yes` when its claim run took it; a claimed
closable spec as `claimed=yes` only; its own PR as `watch_pr` and `held=yes`;
its own unfinished claim and a local recovery as `held=yes`. The fields come
from what the poll decided, never from the case text, which is unchanged. Each
`intake.<name>` field (a name of `[a-z][a-z0-9_]*`, never `case`) reaches the
session as the **intake variable** `RALPH_INTAKE_<NAME>`, uppercased, and is
unset before the next ask, so it never reaches the next gate or session; an
intake field holding a PR number never makes the backoff watch it: the
verifier's gate describes its check-in as `intake.pr` and `intake.offset_hours`
(`RALPH_INTAKE_PR`, `RALPH_INTAKE_OFFSET_HOURS`) and names no `watch_pr`, so
the backoff watches nothing for that role; the reviewer's gate likewise
describes its pull request as `intake.pr` and `intake.head` (`RALPH_INTAKE_PR`,
`RALPH_INTAKE_HEAD`, #317) and names no `watch_pr`. The pr-medic's gate describes its
pull request as `intake.pr` and `intake.reason` (`RALPH_INTAKE_PR`,
`RALPH_INTAKE_REASON`) and names the same PR in `watch_pr`, so the backoff
watches it as before; it does not set `held`. The clerk's gate describes
what it hands over as `intake.kind`, `report-batch` or `code-context`, and a
code-context case's `intake.ticket_key` (`RALPH_INTAKE_KIND`,
`RALPH_INTAKE_TICKET_KEY`), and the supervisor picks a code-context
iteration from those fields alone.

### The prompt a role renders

[Per-project setup](#per-project-setup) covers the templates, the fragment
prefixes and how a section reaches a placeholder. One thing it does not say:
there is no fallback. A role's template is a descriptor value, and an
unreadable one is an error rather than some other role's template quietly
rendered in its place.

```bash
bun ~/ralph/models/models.ts --render-prompt --role triager
```

### Stages and the lineup

A role declares WHICH stages it runs, so a block written for a triager names
three and is refused for naming a fourth, while the `default` blocks stay
complete over all five because every role falls back to them. A project's
`@<role>` block is the default for every loop in that role.
[Models and harnesses](#models-and-harnesses) has the resolution order and the
rest.

### Preflight

Which checks run is the role's answer, and a dropped check is not run at all
rather than left out of the report; a role may also add to the labels
`loop-labels` requires. [Preflight and frontier](#preflight-and-frontier) has
the per-role lists. Either form of the question answers with this loop's whole
label set:

```bash
RALPH_LOOP_NAME=tria bun ~/ralph/loop/preflight.ts --labels
bun ~/ralph/loop/preflight.ts --labels --loop tria --role triager   # before it is rostered
```

### The triager's guardrails

- **Read-only on code.** A triager writes no code, edits no worktree, runs no
  gate, opens no pull request and never waits for CI. The fence is its
  `clean-detached` invariant rather than a sandbox: a violation saves the diff
  against the base ref to `.ralph/logs/<role>-violation-<ts>-<pid>.patch`,
  detaches before resetting so a branch it wrongly created is abandoned rather
  than rewritten, pushes a `role-invariant` notification and carries on. It is
  a repair, so the evidence survives it.
- **Writes only through `triage/triage-apply.ts`.** It runs no `gh issue edit`,
  `create` or `close` to carry out a decision: it writes the decision to
  `.ralph/logs/triage-plan-<unit>.json` and hands it over to be validated,
  simulated, ordered, paced and replayed, and a refusal makes no writes at all.
  [Applying a triage decision](#applying-a-triage-decision) has the rules the
  tool holds.
- **It promotes and closes on its own authority.** No person approves a
  promotion to `ready-for-agent` and no person confirms a close. What the
  authority costs is evidence: a close carries `done-in` or `duplicate-of`, and
  a close without it, or of a spec, a claimed issue or one with an open pull
  request, is refused.
- **It decides a product question only from a cited documented rule** — a
  quote that resolves at `origin/<baseBranch>` and is named in a comment on the
  issue, never the working tree and never precedent in the code. With no such
  rule the issue goes to `ready-for-human` instead.
- **A migration alone is not `ready-for-human`** where the project's
  `TRIAGER_READINESS` section gives its coders a safe-migration path
  (felipearos/ralph#324): then only an evidently destructive or data change — a
  drop, a rename, a tightened constraint, a backfill — goes to a person, and an
  additive schema change is an ordinary ticket. A project whose section is
  stricter, or says nothing about migrations, keeps today's behaviour: an
  unstated path is no path, and every migration is a person's.
- **It applies exactly one difficulty label per ticket**, from the project's
  Jav vocabulary (`bun ~/ralph/models/jav.ts --json`, never invented), saying why for
  each; when unsure it routes hard, and it never removes a difficulty label it
  did not set. That one is its prompt's rule rather than the validator's, which
  fences the vocabulary and not the count.
- **It may clear a coder's block, bounded, and only through `unblock`.**
  `remove-label` on any `*-blocked` is still refused outright, so every guard
  hangs off the one op that is allowed to: the ticket must be ready, non-spec,
  unheld, free of an open PR, carrying exactly one coder's block whose newest
  record is an ordinary `blocked:` — not a migration, not a flaky test, not
  unreadable — and the **same plan must change the spec or the route**, since
  an unblock alone hands the identical ticket back. At most twice per ticket
  ever and once per `RALPH_TRIAGE_UNBLOCK_DAYS` (7), counted off the
  `op=unblock` markers on the ticket itself so the bound survives a fresh
  checkout — read in full for the op, where the Rescue bucket below sees only
  the census's comment tail, so the bucket may offer a ticket the op then
  refuses.
- **It sets its own `<loop>-blocked`** by hand on the stuck path, with
  `gh issue edit` — the one pair of writes no plan carries. That one is its own
  label, and the restriction above is about a coder's.

### What is live for the ci-doctor

The role, its descriptor, its case lease, its gate (`ci-doctor/gate.ts`), the
case issue it files and claims before it works (below), the supervisor wiring
that runs that gate and the model-facing prompt (`prompts/ci-doctor.md`,
felipearos/ralph#157) are live: a rostered ci-doctor starts, passes preflight,
polls Buildkite (or GitHub Actions; see "A GitHub Actions project"), claims a case and works it — fixing a confirmed in-scope
flake through the coder's five phases, filing anything out of scope, and
unparking a coder ticket that was parked on a flake. The prompt calls the diff
guard and `unpark.ts`, so neither is hand-run any more.

Its session runs under rails of its own, `ci-doctor/orchestrator-settings.json`
(`roles.ts`'s `orchestratorSettings`, #277): the harness file's secrets rules
plus a deny on approving a pull request (`gh pr review --approve` / `-a`),
closing one (`gh pr close`), merging around the queue (`gh pr merge --admin`)
and the `gh api` spellings of a merge and an approving review. The doctor
enqueues its own fix with the project's queue command, so the queue comment
stays open; `gh pr merge` itself is denied by `ralph.sh` with
`--disallowedTools` under `mergeMethod: "mergify"`, and with no `mergeMethod`
unless the prompt fragment's `ENQUEUE` section is itself `gh pr merge`. It is
left open under `github-queue` and `direct`, where it is the queue or merge
command — and since a rail filters commands, not pull requests, there the
prompt alone keeps the doctor off another loop's PR. A doctor whose lineup
names the codex orchestrator refuses to start, as the medic does. The
executors it delegates to are denied `gh` by every runner's rails (claude's
`runners/claude-executor-settings.json`, opencode's
`runners/opencode-executor.jsonc`, codex's `runners/codex-executor.sh`) and run
in `delegate.sh`'s cleared environment, with no `GH_TOKEN`. Like every rail
these are tripwires (a `--body-file` or a path to `gh` goes round them);
`runners/claude-executor-rails-probe.sh` probes them.

The dashboard reads the doctor too (felipearos/ralph#160). A **CI health**
page in the project's sidebar (`/ci`) shows the base branch's colour and since when, any
open infra incident, the flake and regression table with what each has cost in
72 hours, the tickets parked on a flake and their unpark history (shown until the gate
sees the ticket released), the estimated
CI time lost to known flakes, the day's retries against their cap, and any
revert with its forward fix. A ci-doctor's loop card leads with the case its
lease holds rather than with a ticket, and a ticket parked on a flake is listed
as the doctor's work rather than under "waits for you". The whole panel is one
`readFileSync` of `<git-common-dir>/ralph/ci-health.json` — no API call, and a
missing store renders an empty panel rather than an error. The reverts list is
live as of #162 — `ci-doctor/revert.ts` writes `reverts` — and the section is
hidden while no culprit has been reverted. The retries line is live —
`ci-doctor/retry.ts` writes `retries` — and reads "no failed job has been
retried yet" on a day the doctor spent none of its six. The CI-time figure is an
estimate from the median red BUILD's wall time, because nothing persists a
per-job duration.

The auto-revert of a main regression is live as of felipearos/ralph#162 and the
prompt offers it at §2.4: on an unambiguous culprit the doctor opens a revert
pull request through the ordinary required checks and files the forward fix
behind it, and on anything else — an ambiguous culprit, a culprit that is
itself a revert or touches `ciDoctor.neverTouch`, a culprit whose one attempt
is spent, a revert that will not apply, or `ciDoctor.autoRevert: false` — it
files the regression for the coders as `priority:urgent` instead.
`ci-doctor/revert.ts` opens the pull request and stops: enqueueing is the
project's own command and the merge wait is the supervisor's, so no revert
reaches main without the checks every other change passes.

The failed-job retry, by contrast, is live and the
prompt offers it nowhere, on purpose — `ci-doctor/gate.ts` makes it with no
model turn (see "The second token: the ci-doctor's retry"). The five project fragment sections the prompt places
— `CI_DOCTOR` in the preamble, `CI_DOCTOR_JOB_COMMANDS`,
`CI_DOCTOR_KNOWN_FLAKES` and `CI_DOCTOR_HOST_FENCE` in §3.1's measurement, and
`CI_DOCTOR_GATES` at the head of §4 — render empty for a project that defines
none of them, and loggd's are a loggd pull request: the five bodies to apply
there are written out in two comments on felipearos/ralph#164, which owns
loggd's roster change, and `bun fixtures/sync-fixtures.ts` refreshes the mirror once
they are on loggd's `main`.

The three SEAMS between those pieces are covered by
`ci-doctor/end-to-end.test.ts` (felipearos/ralph#164), over one scratch
repository with a `doc` loop in its roster: the gate's verdict reaching a
`ci-health` issue the doctor claims with `doc-wip`; that flake's fix reaching
the coder ticket parked on it — unparked, and then accepted by the coder's own
shepherd answer, on the pull request `unpark.ts` itself readied; and a culprit
the doctor may not touch reaching the coders as `priority:urgent`, ahead of a
backlog that outranks it on every other key the frontier ranks by, losing the
label again when the regression retires. `case-issue.ts`, `unpark.ts` and
`revert.ts` run there as real subprocesses; the gate runs in-process, because
`ci/bk-log.ts`'s `API` is a module constant and cannot be pointed at a fake
Buildkite across a process boundary. The first criterion is only partly
executed: the provenance line comes out of the rendered prompt and the gate is
shown offering a pull request carrying it, but the `doc-done` label and the
journal's `**Case:**` line are the model's steps that no CLI performs — those
are **pinned against the rendered prompt** — and "merged" is reached by nothing
there at all.

One defect that suite found — an urgent `ci-health` filing carrying no
difficulty label, which routing used to drop, so a red base branch was offered
to no coder while the ordinary backlog proceeded — was fixed in
felipearos/ralph#233: routing now exempts such a filing. The suite pins the
fixed behaviour, with a fixture of exactly that shape. See
[Jav: difficulty routing](#jav-difficulty-routing).

Loggd's doctor also has its lineup already — `loggd.@ci-doctor` in
[`models.json`](../models/models.json), a role default that serves whatever loggd names
the loop — and the five labels a `doc` loop needs (`doc-wip`, `doc-blocked`,
`doc-done`, `ci-health`, `priority:urgent`) exist on that repository. What is
still outstanding for loggd itself is the roster pull request above, the two
Buildkite tokens in the operator's Doppler, and the first supervised night.

### The ci-doctor's quarantine proposals

A flaky E2E test can drop pull request after pull request from a serial merge
queue while its fix, which the doctor may not write, takes hours. A project
that opts in keeps a **quarantine list** in its own repository: a file of test
ids whose failures its own test fixture reports as expected. The harness never
reads that file and knows nothing of its syntax; it knows the path and a cap:

```json
"ciDoctor": { "quarantine": { "file": "e2e/quarantine.ts", "cap": 3 } }
```

`file` is one repo-relative path as git names it (no glob), outside `neverTouch`; `cap` a
whole number of at least 1. With the block set, `prompts/ci-doctor.md` renders
§2.5 and its routing row (prompt-level routing: the gate is unchanged, and its
`confirmed flake …` verdict is what reaches §2.5), and guardrail 1 names the
list as its one exception. The project states the entry syntax in a
`CI_DOCTOR_QUARANTINE` prompt-fragment section, which §2.5 places; a project
that writes that section without the block is refused at render.

The doctor proposes an entry only for a confirmed flake with an open
`ci-health` issue and `cost72h.dequeues` or `cost72h.mainReds` of at least 1,
that it cannot fix in scope this iteration, that no open pull request changes,
while the list is under its cap — at the cap it files or comments and says the
list is full. The pull request adds one entry and changes nothing else (the
diff guard enforces that half), links the issue with `Refs`, and goes through
the project's queue like any other. The fix pull request removes the entry;
an entry older than 7 days whose issue is open with no fix pull request gets
one `quarantine reminder:` comment per 7 days, rate-limited by reading the
issue's comments first.

Two limits follow from leaving the gate alone. The gate offers a flake only
while it is `confirmed`, so the cost check runs in the iteration that files
it: a filed flake whose dequeues arrive later is not offered for a
quarantine. And reminders run only on iterations the gate starts for some
other case, so a quiet week may send none. Either would need a gate verdict
of its own.

### The ci-doctor's case issue

The doctor does not fix or revert anything off the books. Before it touches a
diff it turns the case into an ordinary claimed ticket, with
`ci-doctor/case-issue.ts`:

```bash
# Find or create the case's ci-health issue and claim it.
RALPH_RUN_ID=$RALPH_RUN_ID RALPH_LOOP_NAME=doc bun ci-doctor/case-issue.ts ensure "flake:src/a.test.ts > flaps" \
  --title "Flake: src/a.test.ts > flaps" --body-file .ralph/logs/diagnosis.md

# File a case for the coders instead — out of scope, E2E, PR-specific,
# a forward fix, an urgent regression. Never claimed by the doctor.
bun ci-doctor/case-issue.ts file "regression:src/b.test.ts > does" \
  --title "Regression: src/b.test.ts > does" --body-file .ralph/logs/diagnosis.md

# Count a failed fix of its own, and hand the issue over on the second.
RALPH_RUN_ID=$RALPH_RUN_ID RALPH_LOOP_NAME=doc bun ci-doctor/case-issue.ts fix-failed "flake:src/a.test.ts > flaps" \
  --findings-file .ralph/logs/findings.md
```

`ensure` exits 0 when the issue is claimed, 3 when another doctor holds the
case or the claim, 75 when GitHub throttled a write, and 1 on a fault —
`claims/claim-lease.ts`'s and `frontier/github-rate-limit.ts`'s codes, because
neither losing a race nor being throttled is a fault.

Four things about it are worth knowing, because each is a decision rather
than a detail:

- **The dedupe key is a body marker**,
  `<!-- ci-doctor case="<case key>" id=ci-doctor-case-<hash> -->`, and the
  HASH is what is searched and compared. It is on GitHub and not in the
  ci-health store because that store is a cache that may be deleted, and a
  filing identity that dies with it would file a duplicate issue on every
  poll. The hash rather than the key because a case key is a test id, and test
  ids carry `"`, `:`, `/` and `>` — punctuation that makes a search phrase
  unreliable, where `[a-f0-9]{16}` searches exactly. A read that merely
  *failed* is kept distinct from one that found nothing, for the same reason:
  "none" licenses a create, so one 403 read as "none" would file the duplicate
  the marker exists to prevent. The issue the store remembers is checked first,
  because GitHub's index is not synchronous.
- **A doctor's own case issue is created with `ci-health` alone** — no
  `ready-for-agent`, which is what a coder's frontier requires, and no
  `<loop>-wip` either. The claim writes the wip label, through the same
  `claimByNumberWithLock` every other claim path uses; creating the issue
  already wearing it would make that claim refuse the doctor's own issue.
  What a coder is offered instead carries `ci-health`, `ready-for-agent` and
  `bug`.
- **A case key that CHANGES shape is a second filing, so BOTH halves of the
  identity move.** A jest `● describe › test` block names no file, and before
  #237 `identify` could resolve one only when the whole job had named exactly
  one test file — so every failure from a job that ran hundreds landed as
  `describe > test` with `file: null`. The digest now carries the path from
  jest's `FAIL <path>` header, which is a different key for the same test, and
  the marker above would find nothing and file a fresh issue for a flake that
  already has one. Two moves, because the identity lives in two places:
  `ci-doctor/rekey.ts` runs in `applyBatch` before the classification and moves
  the STORE's half — the case key itself, its issue, pull request, fix attempts
  and state, plus the lease, the retry ledger, a revert's case key and a parked
  ticket's unpark record — mapping bare id to file from the rows that now carry
  one and refusing any bare id two files claim. The marker on GITHUB is the
  other half, and it still names the key the issue was filed under, so the
  rekey records that key in `Case.filedAs` and `ensureCaseIssue` looks it up as
  well and re-stamps the body with the new marker once; after that GitHub
  carries the new identity alone and the bridge is cleared. Aging the old keys
  out instead is not an option at all: `prune` never touches `cases` and
  `mergeCases` keeps a `filed` one for good, so there is nothing to age. Nor is
  a `CI_HEALTH_VERSION` bump — that would discard the live 72-hour window and
  the `filed` state with it, which is the record that stops the second page.
- **The case lease, not the search, is what stops two doctors filing twice.**
  Both would read an empty registry and both create; the lease decides inside
  the store's lock, and the store lives in Git's common directory, so every
  worktree of the project shares it. Two doctors on two clones share nothing —
  the residual exposure, and one this project does not plan for, since it runs
  one doctor by design.

A second failed fix of the doctor's own does not park the ticket as
`<loop>-blocked`. It comments the findings, **releases the claim lease**, and
then swaps whichever claim or stuck label the issue actually carries for
`ready-for-agent` and `bug`; the ticket becomes a coder's, because a fix the
doctor cannot land is work, not a dead end.

Two details there are the whole of why it is more than one `gh` call. The lease
release is not tidiness: a lease outlives the label, the supervisor's heartbeat
renews it, and a ticket whose label went but whose lease stayed is offered in
READY and refused to every coder that tries to claim it. And the labels are
read off the issue rather than assumed — `gh` 404s on removing a label that is
not there, and a ticket handed over still wearing `<loop>-blocked` is dropped
by the frontier however ready it looks.

`file` opens what it finds for the same reason. A case the doctor had already
`ensure`d has its own issue, with a claim on it and no `ready-for-agent`;
returning that unchanged would print "filed for the coders", mark the case
handed-off — which the gate then skips for good — and leave a ticket nobody
can see. Two doctors filing one coder case concurrently can still both create,
though: that path takes no case lease, and one doctor per project is the
design.

### The ci-doctor's unpark

A coder whose pull request goes red a fourth time on a test its diff does not
touch parks the work: `blocked: PR #<pr> red on a flaky test (<file>), not the
diff` on the ticket (`prompt.md` §5.4), and the pull request marked a draft
(§6). That is
the right move and it is also a dead end. A stamped draft is deliberately
never shepherded again, and the `<loop>-blocked` label hides the ticket from
every frontier, so finished work goes invisible — loggd #1557/PR #1681,
#1574/PR #1662 and #1537/PR #1710 all sit there.

`ci-doctor/unpark.ts` is the way back out, and the doctor is the one that may
take it, because it is the only agent that can say the test rather than the
diff was at fault:

```bash
bun ci-doctor/unpark.ts 1557 --pr 1681 \
  --diagnosis "flake:src/queue/retry.test.ts > retries" \
  --evidence-file .ralph/logs/diagnosis.md
```

It exits 0 when it unparked, resumed, declined or found nothing to do; 1 when
it refuses its arguments or cannot attribute what it is being asked to change;
and 75 when GitHub throttled it, read or write, because a throttle is time
rather than a fault.

Three writes, in an order where a crash between any two is harmless:

1. comment the diagnosis on the issue — first line `unparked: <diagnosis>`,
   then the evidence, then a marker;
2. `--remove-label <owner>-blocked`, the owner being the loop the draft's
   provenance line names;
3. `gh pr ready <pr>`, which makes the pull request shepherdable again, so the
   owning coder's own gate picks it up and re-runs CI.

**Step 3 is last on purpose.** Interrupted before it, the ticket is unblocked
and the pull request is still a draft nobody shepherds — visibly unfinished,
and the next poll completes it. The other order would leave a ready pull
request on a ticket still labelled blocked, which reads as done to everything
that looks at it.

Three things decide, and they are deliberately not the same thing:

- **What is left to do is read off GitHub every run** — the marker in the
  comments, the label on the issue, the draft flag on the pull request. Not one
  of the three steps is taken because a previous run said so. That is the whole
  of why a second run writes nothing and a killed run finishes, without either
  being a special case in the code.
- **The budget is counted off the issue's comments**, not off the ci-health
  store: at most one unpark per (ticket, diagnosis) and two per ticket ever,
  counted as distinct `diagnosis=<hash>` markers. The store says in its own
  header that it is a cache which may be deleted and rebuilt from a scan, and a
  budget kept only there would reset with it — while the thing it protects is a
  coder's attention. Past the budget the doctor only comments, once per
  diagnosis, under a separate `unpark-declined` marker so a refusal cannot
  spend the allowance it is reporting.
- **Whether a resume is a resume is decided by the ORDER of the comments.**
  This is the one state nothing else can see. A chronic flake's steady state is
  that the ticket is unparked, the pull request goes red on the same test
  again, and the coder parks it a second time — and on GitHub that is
  byte-identical to an unpark interrupted after step 1: marker present, label
  present, draft. Read as a resume it would be unparked again, silently, with
  no comment and no bound, for as long as the test stays flaky. So a block
  record NEWER than the diagnosis' marker means parked again; no newer record
  means unfinished, which it completes. Position rather than a timestamp,
  because `gh` lists comments oldest first and that needs no clock and no
  `createdAt`. The newer record's KIND then picks the refusal: another
  `ci-flake` is a re-park, which the one-per-diagnosis budget refuses, while a
  `migration` or an ordinary block means the ticket became somebody else's
  problem and unparking over either would undo their decision.

"Nothing to do" is asked before any of that, and from the three steps alone —
marker on, no block label, not a draft. Nothing else can change that answer,
and asking anything else first is how a completed unpark comes back to write a
second comment on a ticket that has since been blocked for an unrelated reason.

The store record is written last of all, because the gate reads it to stop
offering a ticket it has already unparked for this diagnosis. It is the first
writer of `Case.unparks`, whose reader had been waiting in
`ci-doctor/gate.ts`. Written any earlier it would strand a draft with the gate
convinced the work was done.

Two things about that record are easy to get wrong, and both cost an iteration
per poll rather than anything visible:

- **It is keyed the way the gate READS it**, which is the parked case's own
  `rule` and not the `--diagnosis` the doctor was given. The gate derives that
  rule from the coder's block comment, so it is often the bare test file where
  a ci-health case key is `flake:<file> > <test>`. Recorded under the doctor's
  spelling the gate's lookup misses and the ticket comes back for ever, with
  the record sitting right there — which is why `--diagnosis` must be a
  `flake:` key at all: it is the only shape the gate ever looks up.
- **A refusal is recorded too, and so is a run that finds nothing to do.** A
  refused ticket keeps its block label, so it stays in the gate's parked
  search, and its refusal comment is suppressed by its own marker — a run that
  wrote neither GitHub nor the store would be offered again every poll in
  silence. The gate honours the record whether the flake is `confirmed` or
  `fixed`. A completed unpark has dropped the label and left that search, so
  there the record only closes the window where the search answer is still
  cached. Only a fault records nothing, because a fault has established
  nothing.

What the doctor may not do is a fence in the code rather than a line in a
brief: the only label verb is `--remove-label` on a `*-blocked`, and the only
`pr` verb is `ready`. It never removes a `-wip` — the claim is the coder's —
and never pushes, rebases, requeues or closes a coder's pull request. Three
things it refuses rather than guesses at, each because the wrong guess writes
to somebody else's work: a `*-blocked` label the draft's provenance line does
not account for (whose block it is has to be read), a `--pr` whose body does
not name the ticket (a transposed number would ready a stranger's draft), and
a `--diagnosis` that is not a `<kind>:<subject>` case key (the gate reads the
test id back out of the case it would write, and never re-reads a ticket it
already has a case for, so a malformed key blinds it for good).

A block record written that way now reads as its own `BlockKind`, `ci-flake`
(`claims/block-reason.ts`), so the triager's rescue bucket skips it — re-specifying a
ticket whose test was at fault changes nothing — and the dashboard's stuck
chips say `flaky test` rather than the loop's own block label, which is how an
operator tells the doctor's intake from the tickets actually waiting on a
person. The kind keys on the flake vocabulary, a `flak` stem on the record's
first line, rather than on the exact sentence `prompt.md` mandates, so a block
lightly reworded by hand still reads as one.

### The PR medic

Nobody looks after a red pull request that no loop opened: a coder owns only
its own branch, and the ci-doctor's guardrail 4 forbids it from touching
another loop's branch — neither of them is the operator's. The `pr-medic` role (felipearos/ralph#244) takes a red
required check — or a conflicting branch — on one of the operator's open,
**ready** pull requests and gets it back to green. It rebases a stale branch,
fixes a failure that comes from the branch's own diff under the doctor's
guardrails, and leaves a known flake or an open infrastructure incident to the
doctor. It **stops at green** and comments: merging and enqueueing stay the
operator's.

**What is live is the declaration (felipearos/ralph#245), the push fence
(felipearos/ralph#247), the intake gate (felipearos/ralph#246) and the
iteration prompt (felipearos/ralph#248).** The role's descriptor is reachable
from `roles/roles.ts`, `prMedic` is validated, a `pr-medic` loop's preflight asks for
its claim triple and the read token, `pr-medic/gate.ts` picks and claims a PR,
and [`prompts/pr-medic.md`](../prompts/pr-medic.md) works it. What is left is a
project's onboarding (felipearos/ralph#249): its roster entry, its
`PR_MEDIC_*` prompt sections and a first supervised run.

The iteration diagnoses `RALPH_INTAKE_PR` with `ci/bk-log.ts` and its `known:`
lines, sorts every failure into one of three bins, and acts on each:

| Bin | What the iteration does |
| --- | --- |
| stale or conflicting | rebases onto `origin/<base>`, resolving only mechanical conflicts (a resolved commit is signed); a conflict that needs a product judgement is aborted and the PR labelled `<loop>-blocked` with both sides |
| red from the branch's own diff | fixes it the coder's way — delegated, reviewed, one signed commit — under the diff guard |
| a flake or infra incident the gate could not retry away | `case.ts handoff`: a comment naming the doctor's case, and the claim dropped |

**Migrations are a case of the first bin, and the production ledger is what
decides it** (felipearos/ralph#324, for loggd's safe-migration path,
felipearos/loggd#2543). A migration-number collision — two branches that both
wrote the next number — is mechanical while the branch's migration is **not**
in the production ledger: the medic takes the base's generated migration and
snapshot, regenerates the branch's with the project's own generate command,
which also refreshes the journal `when`, and signs that commit. It never
renames a migration file by hand, because the migrator orders by the journal
`when` and a renumbered file whose entry stayed behind is skipped in silence.
Once the ledger holds the migration, the collision is the operator's: the fix
is a new migration, not a renumbered one. A ledger check that reports *pending
safe apply* — the branch's migrations next in sequence and classified safe, so
the queue applies them on merge — **passes**, so it is green, it starts no case
and it is never a reason to block; a verdict that calls a statement *unsafe* is
the operator's, with the classifier's per-statement reasons quoted and the
expand/contract split sketched. The triager narrows with it: needing a
migration alone is no longer `ready-for-human`, and only an evidently
destructive or data change — a drop, a rename, a tightened constraint, a
backfill — stays there, unless a project's own readiness section is stricter.

It runs the project's gates behind the host fence, pushes only through
`push.ts` (each exit code has one answer in §5.3; a lost lease means the
operator is in the branch, so it steps back and never retries), comments what
was red, what it changed and which commits, and ends `AWAIT_PR <pr> ci`. At
green it says "green, ready for you to merge" and releases the claim to
`<loop>-done`; red again, it keeps the claim and the gate hands the PR back to
a fresh iteration, until the push cap sends it to `<loop>-blocked`. Nothing in
the prompt, its PR-wait session or its budget handoff (`ship-prompt.ts
--role pr-medic`) merges, enqueues, drafts or waits on a merge.

The claim's release is `pr-medic/case.ts`, which re-reads the PR before every
write and refuses what the reading does not support:

| Verb | Writes |
| --- | --- |
| `status <pr>` | nothing: where the PR stands (`green`, `red`, `cancelled`, `conflicting`, `pending`, `draft`, `closed`), its head, red, cancelled and pending required checks, medic pushes against the cap, this loop's labels, whether the doctor has it (`handed`) and the PR this head was put down for (`waited`) |
| `done <pr> --comment-file f` | the green comment, then `-wip` → `-done`; refused (exit 3) unless every required check on the head is green, none pending or cancelled, and the branch not `DIRTY` |
| `blocked <pr> --comment-file f` | the diagnosis, whose first line starts `blocked:`, then `-wip` → `-blocked`; also finishes a swap that lost `-wip` without gaining `-blocked` |
| `handoff <pr> --comment-file f` | the comment naming the doctor's case, then drops `-wip`; labels nothing |
| `wait <pr> --on <n> --comment-file f` | the comment with a marker naming `<n>` and the head, then `-wip` → `waits-on-pr`; `merge-rescue` stays on. Refused (exit 3) when `<n>` is the PR itself, is not an open PR, or waits, directly or through others, on this one |
| `drop <pr>` | drops `-wip` only, no comment — a PR that was closed, merged or turned into a draft |

Each comment carries a marker naming the verb, the loop and the head, so a
re-run never says it twice. Exit 0 done or nothing to do, 1 gh unreadable, 3
refused, 64 usage, 75 throttled.

**Waiting on another PR** (#931). A medic holds one PR at a time, so one that
only waits for another open PR to close, such as a migration number known only
after that merge, is put down with `case.ts wait` and the iteration ends `DONE`.
Any other wait keeps the claim and ends `RETRY_LATER`. The wait is on the PR
itself (`pr-medic/waiting.ts`): it stands while the PR carries `waits-on-pr`,
the newest wait marker this login wrote names its current head, and `<n>` is
open. Meanwhile no medic is offered the PR. Once `<n>` merges or closes, the
branch gets a push, or no marker explains the label, the gate judges it by the
rules below, except that `maxPushes` does not hold it back: an iteration has to
end it `blocked`. The claim takes `waits-on-pr` off, and gives up when a newer
wait was written since the list was read. Taking the label off by hand ends a
wait too, and so does every other `case.ts` ending, with the claim. The gate remembers what it read in the ci-health store
(`medicWaits`). It asks GitHub about a wait only right after a list read, and
only with a call to spare beyond one adoption and the hour's remaining list
reads, so it can take an hour or so to see that a PR the list does not show has
closed. The hand-off sweep tells it sooner for a PR it looks after. A failed
read leaves the PR waiting.

#### A spent backoff ends the case, not the loop

A pr-medic whose backoff budget runs out (#940) does not stop, because the
project's other red pull requests would wait on a loop nothing restarts.
`ralph.sh` runs `pr-medic/put-down.ts`, with no model turn. It sends one
high-priority `ticket-blocked` alert naming the pull request, comments
`blocked: waited 6h on this pull request, last for: …` through `case.ts blocked`, swaps `<loop>-wip` for
`<loop>-blocked`, and detaches the checkout at the base branch. The timeline
says `backoff-put-down`, and the gate is asked for the next case at once.
**Remove `<loop>-blocked` to give the pull request back to the medics.**

- A pull request that is closed, a draft or no longer claimed by then gets no
  label, comment or alert; the loop goes on. If this loop won the escalation of a
  shared blocker, that alert is still sent.
- When GitHub does not answer, the loop goes on to the gate once and tries again
  at the next spent wait. A second failure in a row stops it as blocked.
- It stops at once, and changes nothing, when the backoff names no pull request
  or the checkout holds work nothing else has: uncommitted or untracked files, an
  unfinished rebase, or commits on no branch. Commits on the local
  `<loop>/pr-<n>` branch stay there.
- `case.ts` comments once per head. If the label is removed and the same head
  spends the budget again, the label and the alert come back without a second
  comment.

Every other role, the ci-doctor included, still stops on a spent budget. A coder
that waited on a ticket with no pull request also leaves it `<loop>-blocked`, so
that no other coder waits on it in turn; remove the label to give it back.

The five project fragment sections the prompt places — `PR_MEDIC` in the
preamble, `PR_MEDIC_STALE` (what goes red on a branch merely behind the base:
allowlist ratchets, visual baselines) and `PR_MEDIC_JOB_COMMANDS` (the failed
job → local command map) in §1's diagnosis, `PR_MEDIC_HOST_FENCE` in §3.1, and
`PR_MEDIC_GATES` at the head of §4 — render empty for a project that defines
none of them. A project can reuse its `CI_DOCTOR_JOB_COMMANDS`,
`CI_DOCTOR_HOST_FENCE` and `CI_DOCTOR_GATES` bodies; loggd's are its own pull
request (felipearos/ralph#249), mirrored here by `bun fixtures/sync-fixtures.ts` once on
its `main`.

On a project with `mergeHandoff` the medic is also who a handed-over PR goes to
when the merge queue gives it back: the gate adopts a loop's PR labelled
`merge-rescue` whether that loop is up or not, with the same lease, claim and
push cap. Its reason may end in `dequeued` (green, but the queue would not merge
it), and `done`, `blocked` and `drop` take `merge-rescue` off with the claim
(`wait` leaves it on), so the sweep enqueues the green head; `done` refuses a
head the queue already gave back. See [Handing a PR to the merge queue](#handing-a-pr-to-the-merge-queue).

The gate takes an open, **ready** PR whose head branch a `prMedic.branches`
glob matches and no roster loop's `<loop>/` prefix does, when a required check
on its head commit is red, its build was cancelled and nothing replaces it, or
GitHub reports it conflicting (`DIRTY`), its head commit is older than
`quietMinutes`, no medic has labelled it `<loop>-blocked` or holds another
`<loop>-wip` on it, and fewer than `maxPushes` commits at the top of the branch
carry a `Pr-Medic: <loop>` trailer — the count runs back to
the newest commit without one, so an operator push clears it. Oldest PR first.
It claims by adding `<loop>-wip` under a machine-wide lock
(`<git-common-dir>/ralph/pr-medic-claim.lock`), after re-reading the PR's labels
and head, and reads the labels back afterwards: a claim that finds another
medic's `-wip` beside its own takes its own back. The case line is
`operator PR #<n> on <branch> — <reason>`, and the gate (on the gate runner,
#321) also describes the work as fields: `intake.pr` and `intake.reason`, which
`ralph.sh` exports as `RALPH_INTAKE_PR` and `RALPH_INTAKE_REASON` (`red:
<checks>`, `conflicting`, or both; or `cancelled: build <n>`), and `watch_pr`,
the PR the backoff watches as the one the iteration must move. The supervisor reads them from those
fields alone, never from the case line (#325). A PR this loop
already labelled is resumed without a second claim — including a green one, so
the iteration can release it.

**Adoption** (felipearos/ralph#425). A roster loop's own pull request has no
caretaker once that loop dies, so the gate reads `bun loop/loop-state.ts unattended
--json` once per poll and may adopt an **unattended** owner's red,
cancelled or conflicting PR — never a green one, a draft, or one inside `quietMinutes` or
at `maxPushes` — whatever `prMedic.branches` says, since a loop's branch
matches no glob by construction. One per poll, a `migration-applied` one
first, then the lowest number, and none while the medic already holds one: it
takes the ticket's claim lease (`<owner>/<n>-…` names the ticket) under its
own run and the supervisor's pid, so the heartbeat renews exactly that lease,
and refuses when the owner's lease is still live. The `-wip` on the PR is what
keeps a returning owner off it (`frontier/pull-requests.ts`'s `adoptedBy`), and one
comment says who adopted it from whom, the owner's stop kind and how long it
has been down. A failed or unparseable unattended read adopts nothing and
hands nothing back. That includes a starting loop: while a live supervisor has
no record yet it could be any loop, so the CLI exits 3 with nothing on stdout
rather than print an empty list, which would read as every owner back (#287).
The iteration ends an adoption as it ends any case (`case.ts done`, `blocked`,
`handoff`, `wait`, `drop`), each of which also releases the lease; when the owner is
no longer unattended the gate hands the PR over as `handback: <loop> is back`
and `case.ts handback` comments once and drops the claim with no push. An
adopted PR the operator closes is released by the gate on a re-read that shows
it is not open — never on its absence from the capped list. An adoption
whose owner the operator removed from the roster is released at the next poll
that lists it — lease and `-wip`, both or neither, a half-done release
finished by the poll after — and the PR is left to the operator (#288). A
restarted medic resumes its adoption by the `-wip` alone, so it takes the
ticket's lease again under its new run, taking over its previous run's lease
whether or not it has lapsed, as a restarted supervisor does (#275). It gives
the resume up while another loop's live lease holds the ticket, waits up to
two seconds for a busy lease-store lock, and resumes as before when the store
still cannot be used (#289). The medic still
merges nothing. `push.ts` lifts its glob and owner refusals only for an
adopted push (owner unattended, `-wip` present), and refuses when the
unattended set cannot be read.

A PR red **only** on confirmed flakes, or on a job with no test failure that an
open infra incident in the ci-health store has evidence on for that build
(`pr-medic/known-red.ts`, reading the same `known:` verdicts `ci/bk-log.ts`
prints), starts no iteration: the gate re-runs its failed jobs once per head
commit (`ci-doctor/retry.ts`'s `retryHead`) and then leaves it to the doctor.
That retry spends the **doctor's** daily cap — the same `retries.count` in the
same store — so the two roles share six a day. A medic-only project cannot
lower that cap (`ciDoctor` needs a rostered doctor), but cannot raise it either.
`--once --dry-run` prints the verdict without claiming or retrying.

Three fences will be the whole of its safety, and they are why `prMedic` is
validated as strictly as it is:

- **`branches`.** The medic touches only a pull request whose head branch one
  of these globs matches, and the config refuses a glob that reaches a roster
  loop's own `<loop>/` branches — an agent's pull request belongs to the loop
  that opened it. The dialect is the harness's own: `*` within one segment, `?`
  one character, `**` across segments, and nothing else. A character class, a
  brace list, a negation or a full `refs/` path is refused rather than quietly
  escaped to a literal, because `[r]alph/*` is a literal here and matches
  `ralph/123-x` under fnmatch — and a blast radius may not mean two things.
- **`quietMinutes`** (15, applied by the gate). A head commit younger than this
  is skipped: the operator is probably still working on the branch.
- **`maxPushes`** (3, applied by the gate; more than 20 counts as 20, since the
  gate reads a branch's 20 newest commits). At most this many medic pushes to
  one pull request while it stays red; after that it comments, labels the pull
  request `<loop>-blocked` and stops. A new operator push clears the count. The
  gate counts the `Pr-Medic: <loop>` commits after the newest commit without
  one, and the push fence refuses any push whose new HEAD does not carry that
  trailer — so a pure rebase lands an empty trailered commit and counts too.

#### The push fence

`bun pr-medic/push.ts <pr> --expect <sha>` is the only way a medic writes to a
branch; `<sha>` is the head it fetched. Its session is denied a raw `git push`
(`pr-medic/orchestrator-settings.json`, which `ralph.sh` adds with `--settings`
for this role alone; a medic whose lineup names the codex orchestrator refuses
to start, because that runner cannot carry the rail). The same file denies it
every route to landing or ending a pull request (#277): `gh pr merge`
(auto-merge included), `gh pr close`, an approving `gh pr review`, the
`@mergifyio queue` / `requeue` comment, and the `gh api` spellings of a merge,
an auto-merge, an enqueue and an approving review. The executors it delegates
to cannot merge either: every runner's rails deny them `gh` (claude's
`runners/claude-executor-settings.json`, opencode's
`runners/opencode-executor.jsonc`, codex's `runners/codex-executor.sh`), and
`runners/delegate.sh` starts them with no `GH_TOKEN` in their environment. The fence checks, in
order, and exits with a code the iteration can tell apart:

| Exit | Refused because |
| --- | --- |
| 3 | The pull request, re-read now, is not open, is a draft or a fork, its branch matches no `prMedic.branches` glob or sits under a roster loop's `<loop>/` prefix, or its head is no longer `<sha>`. Also: this loop is not a `pr-medic` on the roster. |
| 10 | The diff guard (`ci-doctor/verify.ts`'s rules, without the doctor's fix scope) refused what the medic wrote: a weakened test, a raised timeout without evidence, or a `neverTouch` path. After a rebase onto a moved base it judges the PR's own diff against the new base and forgives findings the operator's diff already had, so main's commits never count. |
| 5 | A commit the medic wrote lacks `Pr-Medic: <loop>`. A commit a clean rebase replayed patch for patch is the operator's and needs none; one the rebase changed (a resolved conflict) does. The new HEAD must itself carry the trailer, so a pure rebase ends with `git commit --allow-empty` naming the base sha it rebased onto — that commit is what the gate's `maxPushes` counts. A HEAD that only drops commits is refused here too. |
| 4 | The lease failed: the operator pushed since `<sha>`. Their commit stands. Re-read and re-diagnose; do not retry. |

The push itself is `--force-with-lease=<branch>:<sha>`, never a bare force and
never a lease without a sha: a bare lease compares against `origin/<branch>`,
which the next `git fetch` silently moves onto the operator's new commit.

### The clerk

A `clerk` loop (felipearos/ralph#315) watches one Slack channel dedicated to
reporting issues, decides for each settled report whether it is an issue, a
decision for the team or nothing to file, and files it on the Jira intake board
for a person to confirm; a table in the channel's canvas, rebuilt from that
board, shows what the channel
reported and where each report stands. It is hosted in a Ralph project of its own that holds only
`.ralph/` — empty `gates` and `requiredChecks`, a `clerk` block, and its
`CLERK_*` guidance — with one clerk on the roster and that loop's `-wip`,
`-blocked` and `-done` labels on the repo.

The model only classifies. Its session reads a batch of reports and writes a
plan; code validates the plan and makes every Slack and Jira write, and in
`mode: "shadow"` it makes none and records what it would have written instead.

What is live:

- **The declaration** (felipearos/ralph#316) — the descriptor, the validated
  `clerk` block, the prompt template with its `CLERK`, `CLERK_APPS` and
  `CLERK_PRIORITY` sections. The fixture project is
  [`fixtures/clerk/.ralph/`](../fixtures/clerk/.ralph/).
- **The gate reads the channel** (felipearos/ralph#317). `clerk/gate.ts` reads
  the channel's messages after its cursor and their threads
  ([`clerk/slack.ts`](../clerk/slack.ts)), groups them into reports
  ([`clerk/reports.ts`](../clerk/reports.ts)) — a top-level message and its thread
  are one report, and one author's consecutive messages each within
  `joinMinutes` of the last are one report — and hands over the reports that
  have been quiet for `settleMinutes`, at most `batchSize` of them, oldest
  first. Reports go over in the order they were written: a report still
  being written holds back every newer one until it settles, so no poll
  files a newer report before an older one. Threads are read only for the
  reports one batch can take, so a long backlog costs each poll a batch's
  `conversations.replies` calls, never the whole backlog's. The clerk's own
  messages are never reports and never activity, and neither are those of
  `clerk.ignoreUsers` (Slack `U…`/`W…` ids, empty by default): the team
  members who work the tickets and talk in the channel. Their top-level
  messages open no report, get no "Recibido" reply and are not counted
  (the KPI DM leaves them out of the channel's members), and their replies in
  a reporter's thread are not part of the report and do not hold it from
  settling. Only detection skips them: a reply of theirs on a report already
  filed is copied to its ticket like anyone's, because a team member
  answering in the thread is context the ticket should carry. The
  batch, the cursor and the processed reports live in the clerk's store,
  `<git-common-dir>/ralph/clerk/<loop>.json`, so a restarted gate neither
  re-hands nor skips a report; the first poll of a store starts the cursor at
  "now", so nothing posted before the clerk started is filed.

  **A store that cannot be used.** A store that is there but cannot be read (a
  permission, an I/O error) is left as it is: the poll waits and tries again,
  and the third failed poll in a row raises an alert. Restore access to the
  file and the clerk goes on from the same cursor. A store that is not JSON or
  is of another version is copied, byte for byte, to
  `<loop>.json.unusable-<time>` beside it before the clerk starts over at
  "now", and one alert names the copy. If that copy cannot be made, nothing is
  written and the poll waits, as above. After the alert, stop the loop, move
  the cursor back with the `clerk/cursor.ts --since …` command the alert gives,
  in the loop's worktree, and start the loop: the reports the clerk had not
  finished with are read again. The time in it is the old store's own cursor;
  when the old store no longer says it, name a time before the oldest report
  that has no ticket.
  Nothing is restored from the copy; it is there to be looked at, and can be
  deleted afterwards.

  **Moving the cursor.** `bun ~/ralph/clerk/cursor.ts` (in the loop's
  worktree) prints it; `--now` moves it to now; `--since 2026-10-01` (or
  `--since 2026-10-01T09:30`, read in America/Santiago, or with a `Z`/`±HH:MM`
  offset as written) moves it to that moment, so the next polls read the
  channel from then on and nothing before it. Both drop a handed batch;
  processed reports are kept, so moving the cursor back hands none over
  twice. A backfill of weeks drains one batch per poll, oldest first, and a
  429 waits its `Retry-After` before the next poll resumes where it was.
  Stop the loop, move the cursor, start it.

  **Redoing shadow history.** After a change to a shadow clerk's config or
  prompt, `cursor.ts --since 2026-10-01 --redo` also drops this channel's
  processed reports and shadow decisions (would-be tickets, intended writes,
  determinations) from that moment on, so the next polls classify them
  again. It copies the store to `<loop>.json.bak-<time>` beside it first, and
  appends a `superseded` event per dropped report to the metrics ledger,
  which every ledger reader honours: a redone report counts once, as its new
  classification. It exits 64 unless `clerk.mode` is `shadow`, because live
  it would file every one of those reports a second time.

  **Changing `clerk.channel`.** The store records its channel. A store
  written for another channel starts the new channel's reading over — no
  cursor (so the first poll starts at "now"), no processed or re-opened
  reports, no handed batch — and keeps what is keyed by ticket: the shadow
  would-be tickets, the determinations, the confirmation and outcome records
  and the canvas. No manual store step is needed: stop the loop, merge the
  new channel, run `cursor.ts --since …` if the new channel's history
  should be read, and start it. The old channel's cursor is gone once the
  new one is written; moving back starts that channel at "now" too.

  The Slack bot token is `RALPH_CLERK_SLACK_TOKEN`, a `gate` secret: the
  supervisor proves it with `bun clerk/slack.ts --check-token` (`auth.test`,
  and every one of `channels:history`, `channels:read`, `users:read`,
  `canvases:read`, `canvases:write`, `chat:write` granted), hands it to the gate
  alone, and strips it from every other role. The preflight's
  `clerk-credentials` check denies a clerk start without it, or with one its
  check refused. `files:read` is not required, only warned about: it is what
  attaches a report's files to its ticket (below), and without it the files
  stay linked.

  A transient Slack failure (a 5xx, a timeout, the network) is "nothing to do"
  with a wait that doubles per failure in a row, up to an hour; a 429 waits what
  `Retry-After` says. A denial — `invalid_auth`, `token_revoked`,
  `missing_scope`, `not_in_channel`, `channel_not_found` and the like — stops
  the loop: the gate prints the remedy, raises a `credential-expiry` or
  `permission-denial` notification, and writes a `stop` command to the loop's
  own inbox, which the supervisor applies at its checkpoint. A report whose
  message was deleted (`thread_not_found`) is neither: its ticket stays as
  filed, its thread reply is dropped, and the batch goes on, with the deletion
  named in the journal line.

- **The daily KPI DM** (felipearos/ralph#453, [`clerk/kpi.ts`](../clerk/kpi.ts)).
  With a `clerk.kpiReport` block, the gate's poll DMs a short Spanish report
  from the metrics ledger once per local day, at the first poll on or after
  `time` (default `09:00` `America/Santiago`, Monday to Friday): intake volume,
  confirmation and overrides, signal versus noise per reporter, delivery, and
  participation (channel members, minus bots, with no report in `quietDays`,
  and who joined or left since the last report). `exclude` (Slack `U…` ids)
  names people the report leaves out of every per-person line, for channel
  members outside the pilot; unlike `clerk.ignoreUsers` their messages are
  still reports and still count in the totals. `mode: "draft"` (the
  default) sends it to `clerk.operator` alone; `"send"` reaches `recipients`
  (Slack `U…` ids; a `D…` DM id is refused) only while the clerk is live.
  `channels` (Slack `C…` or `G…` ids; a `D…` id is refused) are posted the
  same report as a top-level message, exactly when the recipients are DMed:
  `send` and live, never a draft, never in shadow or quiet. The bot must be
  invited to each; a post it is refused (`not_in_channel`,
  `channel_not_found`) or that fails is a log note naming the channel and
  saying to invite the bot, retried at the next poll, and `--check-token`
  warns about a channel it cannot read. With
  no operator to send a draft to, the report is off: the preflight's
  `project-config` check warns and every poll logs a note, but the clerk runs. The
  day, the text and who it reached are kept in
  `<git-common-dir>/ralph/clerk/<loop>.kpi.json`, so a restart sends nothing
  twice (to a person or in a channel) and a missed 09:00 sends late. It needs `im:write`, `chat:write`,
  `channels:read` and `groups:read`; `--check-token` names a missing one as a
  warning, and a refused or failed send is a log note retried at the next poll,
  never a stop. `bun clerk/clerk-kpi.ts --print [--date YYYY-MM-DD] [--members U1,U2]`
  prints the report without calling Slack.

- **The iteration classifies, code applies, in shadow** (felipearos/ralph#318).
  When the gate hands a batch over it has already gathered each report's
  dedupe candidates from the intake board
  ([`clerk/candidates.ts`](../clerk/candidates.ts), felipearos/ralph#447): every
  open `slack-intake` ticket (fifty at most), plus the 25 most recently
  updated done ones, kept when they reached done within `regressionDays`. A
  done one labelled `moved-to-jira` was moved to the team's OA board and is
  still live there, so it carries the OA key named in its comments. A shadow
  clerk reads them too when it holds a Jira credential and names a board;
  without either its batches go out with no candidates, and the poll's notes
  say so. The
  session ([`prompts/clerk.md`](../prompts/clerk.md)) reads the batch with
  `bun clerk/batch.ts`, writes one plan to `.ralph/logs/clerk-plan-<batch>.json`,
  checks it with `bun clerk/batch.ts --check`, and ends. It holds no Slack or
  Jira credential, and its own rails (`clerk/orchestrator-settings.json`) deny
  it the web tools, `curl` and `wget`.

  The gate's next poll validates the plan ([`clerk/plan.ts`](../clerk/plan.ts)):
  an unknown enum value, a missing field or a report left out refuses the whole
  plan, and the batch is handed to a fresh session once more with the
  problems; a second refusal files every report as a `Tarea` at
  `Sin Prioridad` labelled `intake-sin-clasificar`. A `duplicate_of` the report
  was not offered is downgraded to a new ticket marked "posible duplicado
  (no verificado)" rather than refusing the plan. The valid plan is applied
  ([`clerk/apply.ts`](../clerk/apply.ts)) report by report, each step saved before
  the next, so a gate killed halfway resumes where it stopped and records
  nothing twice. Every write goes through one port: in `shadow` it is the
  shadow port, which holds no client at all and records each intended write —
  and each would-be ticket — in the clerk's store. Each applied batch is a
  journal entry (`records/publish-journal.ts`, `#none`): what was filed, commented,
  replied, and every ignored report with its permalink and reason.

  The Jira credential is `RALPH_CLERK_JIRA_TOKEN`, written
  `<email>:<API token>`, a `gate` secret proved by
  `bun clerk/jira.ts --check-token` (a read of `clerk.jira.project` on
  `clerk.jira.site`). A 401, 403, 404 or 400 from Jira is a denial and stops
  the loop like Slack's; a 5xx or a timeout backs off; a 429 waits
  `Retry-After`. The gate signs each batch it hands over with a key the
  session never holds, and files a batch changed on disk unclassified, with an
  alert.
- **Live writes** (felipearos/ralph#320, #447). With `mode: "live"` the same
  apply goes through the live port ([`clerk/live.ts`](../clerk/live.ts)), which
  files on the Jira intake board `clerk.jira.intakeProject`. A new issue or
  decision is a ticket in "Por confirmar", titled with the Spanish summary and
  labelled as [Slack intake on a Jira board](#slack-intake-on-a-jira-board)
  lists. Its description quotes the report, names the reporter, links the
  permalink and the screenshots, and states the type, priority, app,
  difficulty, suggested points and who does it. Every new report gets the
  thread reply "Recibido, en revisión." at once, tagging nobody. A sure
  duplicate of an open ticket is a comment on it plus a thread reply "Ya está
  reportado: OAI-xxx (reporte original)", linking the Slack message the ticket
  was filed from when its description still names it; of one moved to OA, the
  comment still goes on the intake ticket and the reply names the OA key ("Ya
  está reportado: OA-xxx"). A duplicate of any other ticket done within `regressionDays` is a
  new ticket noted "Posible regresión", and an unsure duplicate one noted
  "posible duplicado", each linked to the ticket it names. Every ticket the
  clerk files carries a marker built from the report's permalink, and before
  every create the port searches the board for a ticket carrying it, so a
  crash between the create and the save files nothing twice. Three failed
  applies in a row raise one `gate-failure` alert; the batch is kept and
  retried every poll.

  <a id="grouping-replies"></a>**Grouping replies.** Slack cannot move a
  message into a thread, so when a report was joined from several top-level
  messages (`joinMinutes`), a live clerk makes the grouping visible with
  replies. The first message's reply lists the others as Slack links with
  their Chile time (America/Santiago): "Recibido, en revisión. Este reporte
  incluye también: <enlace|mensaje de 09:02>, …" — a duplicate's "Ya está
  reportado: OAI-xxx." is extended the same way, and a one-message report
  keeps the plain reply. Each follow-up message then gets the reply
  "Agregado al reporte de arriba: <enlace|ver reporte>", pointing at the
  first. Each posted follow-up reply is recorded in the report's progress,
  and the thread is read for it before every post, so a rerun posts none
  twice. A post that fails is a note in the poll, never a failed apply: the
  report is still marked processed, the follow-up is kept in
  `pendingFollowUps` in the clerk's store and retried every live poll until
  it lands or the thread leaves the 14-day watch. One whose message was
  deleted is dropped with a note instead. Shadow and quiet post none
  of these: only the live port carries the Slack writer they need, and the
  shadow record keeps the plain reply. The follow-up messages' threads are
  watched like the first one's, so a later reply there is still copied to the
  ticket (see "Threads after filing").

  The clerk has no Linear path (felipearos/ralph#466): it was never live
  there, so nothing had to drain. A live clerk needs `clerk.jira.intakeProject`
  (the config validator refuses one without it) and `RALPH_CLERK_JIRA_TOKEN`
  (denied `no_jira_credential` and stopped rather than filed in shadow). A
  shadow clerk without a board files nothing anywhere: its batches go out with
  no candidates, and the shadow port records what live would write. Going live
  is the cutover in [Slack intake on a Jira board](#slack-intake-on-a-jira-board).

  <a id="quiet-mode"></a>**Quiet mode** (felipearos/ralph#443), `"mode": "quiet"`,
  is the test bench between the two: everything live does on Jira, on the real
  intake board, and nothing in Slack the team can see.

  | | shadow | quiet | live |
  | --- | --- | --- | --- |
  | Tickets on the intake board (labels, points, links, comments, idempotency) | recorded only | yes | yes |
  | Duplicate candidates from the board | when it can read it | yes | yes |
  | Confirmation sweep (overrides, `ready-for-agent`, Descartado) | recorded only | yes | yes |
  | Move a confirmed to-person ticket to OA | never | held by default | yes, unless `holdOaMove` |
  | Thread replies copied to Jira comments | recorded only | yes | yes |
  | "Recibido", grouping, "Resuelto" and other thread replies | never | never | yes |
  | Canvas | `shadowCanvas`, from the shadow record | `shadowCanvas`, from the board; skipped without one, never created | the channel's `canvas` |
  | KPI report | draft to `operator` | draft to `operator` | `recipients` and `channels` when `send` |
  | Ledger `mode` | `shadow` | `quiet` | `live` |

  The Slack fence is in code, not in checks at each call: the quiet write port
  (`clerk/live.ts` `quietPort`) is handed no Slack client, the thread watch
  gets a read-only Slack view, and the quiet canvas writer
  (`clerk/gate.ts` `privateCanvas`) holds only `clerk.shadowCanvas`'s replace.
  Quiet needs `jira.intakeProject` and `RALPH_CLERK_JIRA_TOKEN` as live does,
  and the preflight's board check denies a missing board or status as for
  live; `clerk/slack.ts --check-token` does not require `canvases:write` or
  `chat:write` in quiet (it warns that the operator's canvas and KPI draft
  need them).

  **Holding the move to OA.** With `holdOaMove` true — the default in quiet,
  and settable in live — a ticket confirmed for a person is not created on
  `jira.project`: it stays on the intake board in the confirmed status, the
  sweep labels it `para-mover-a-oa`, and the ledger gets a `moved` event with
  `held: true` and a placeholder key `HELD-<key>`. That is how a second, live
  clerk on a private test channel answers in Slack and files on the shared
  intake board without ever putting a test ticket on the team's board. A held
  ticket stays held: flipping the key later does not move it, so move it by
  hand if it should go to the team.

  Quiet data is test data: `bun clerk/clerk-metrics.ts --mode live` leaves it out,
  every summary says how many reports each mode holds, and the dashboard's
  intake page labels the share that is quiet or shadow. `cursor.ts --redo`
  refuses anything but shadow, quiet included.

- **The shadow canvas** (felipearos/ralph#319). The gate itself — code, no
  model turn — redraws the operator's private test canvas, `clerk.shadowCanvas`,
  at its first poll that reaches Slack and then whenever `canvasMinutes` have
  passed since the last rebuild (kept in the clerk's store), replacing the
  whole document with `canvases.edit`. The rows are the would-be tickets the
  shadow apply recorded; [`clerk/canvas.ts`](../clerk/canvas.ts) renders them, a
  pure function, into four tables — open errors (Highest to Low, then
  `Sin Prioridad`, oldest first), open requests, "por decidir", and closed in
  the last 7 days — each capped at `rowCap` rows and ending in "y N más" past
  it, under a header saying the canvas is generated and manual edits are
  overwritten. A would-be ticket links to its report's permalink, since it has
  no Jira page. Shadow writes no other canvas: never `clerk.canvas`, and no
  channel canvas. A test canvas that was deleted or that the bot can no longer
  reach (`canvas_not_found`, `canvas_deleted`, `access_denied`,
  `no_permission`, `not_found`) is created again with `canvases.create`, as is
  one when none is configured; the new id is stored, written by every later
  rebuild, and logged as a `clerk-gate:` line in the supervisor log — put it in
  `clerk.shadowCanvas`. A created canvas belongs to the bot alone until it is
  shared: with `clerk.operator` set, the clerk shares it with that user
  (`canvases.access.set`, write access). The simplest setup is a test canvas
  the operator creates and shares with the bot, named in `clerk.shadowCanvas`.
  A rebuild that fails for any other reason is logged and retried at the next
  poll; it never stops the loop and never holds a report back.

- **Threads after filing** (felipearos/ralph#321). Each poll's history read
  reaches back 14 days, and a reply posted in the thread of a report already
  filed becomes a Jira comment on its ticket — the ticket it created, or the
  one it was folded into as a duplicate — naming who wrote it, quoting it and
  listing its files. The clerk's own replies are never copied; each report
  remembers the newest reply it copied, advanced reply by reply after each
  comment lands, so a failed write leaves the rest for a later poll and a
  comment already there is not written again. A report joined from several
  messages has its every message's thread watched, the follow-ups' included,
  merged into one timeline. In shadow the comment is
  recorded, not written. Live, once a person confirmed the report for the
  team and the confirmation sweep moved it to OA, its replies go to the OA
  ticket the sweep recorded instead, from the next reply on.
- **Report files on the ticket.** Every file a report carries — images,
  videos, PDFs, anything Slack hosts — is attached to its Jira ticket under its
  original name; see [Report files on the ticket](#report-files-on-the-ticket).
- **Code context on filed tickets** (felipearos/ralph#499). Opt-in per
  project: each ticket the clerk files for an app with a configured repo gets
  a "Contexto de código" comment written by a session that read the code; see
  [Code context on filed tickets](#code-context-on-filed-tickets).
- **Reports that live in a file, and reports of several problems.** When the
  gate hands a batch over, it downloads each report's PDFs and images (at most
  12 per batch, 20 MB each, with `files:read`) into the worktree's ignored
  `.ralph/logs/clerk-files/<batch>/`, removing every other batch's, and
  `clerk/batch.ts` lists each local copy under its message's `readable`; the
  session reads them before it classifies. A file the gate could not fetch is
  a note in the poll, and its report is classified from its text as before
  (`clerk/readable.ts`). A report that describes independent problems — a PDF
  of four bugs — is split: the plan entry's `additional_issues` are filed as
  tickets of their own, numbered "Parte n de N", linked to the report's own
  ticket (and to a candidate one names, as a likely duplicate, never a
  comment), each carrying the report's files and its own marker
  (`<permalink>#parte-n`), so a rerun files none of them twice. Thread
  replies are copied to the report's own ticket only, and the metrics ledger
  counts the report once, by its own ticket.
- **The live channel canvas** (felipearos/ralph#322, felipearos/ralph#448).
  In `live` mode the gate rebuilds the channel's own canvas, `clerk.canvas`,
  from the Jira intake board (`clerk.jira.intakeProject`) every
  `canvasMinutes`, replacing it whole, with no model turn. Two searches read the board's
  `slack-intake` tickets, with the story points field when
  `clerk.jira.storyPointsField` is set: at most 100 open, newest first, and at
  most 40 closed ones updated in the last 7 days. The sections, in order:
  "Por confirmar" (open and not yet with the agents, whatever its status),
  "Para agente" (open with `ready-for-agent` or a `*-wip` claim), "En el
  equipo" (`moved-to-jira` or the moved status, with the OA key a comment
  names, linked to Jira), "Cerrados en los últimos 7 días" and "Descartados"
  (the rejected status). Every section has the columns Ticket, Resumen, App,
  Tipo, Prioridad, Dificultad (from `difficulty:*`), Puntos (the field, else
  the description's `Puntos de historia sugeridos` line), Estado (the OA key
  in "En el equipo") and Reportes (one plus every "Nuevo reporte del mismo
  problema" comment). Each section lists the newest first and stops at
  `rowCap` rows with a "y N más" line. A channel canvas that is gone, or none
  configured, is the channel's own canvas if it has one, or is created as the
  channel's canvas (`conversations.canvases.create`); its id is stored and
  logged. A failed read, or no `intakeProject`, leaves the canvas as it was,
  logs why and waits the interval; it never stops the loop or holds back a
  batch. Shadow never builds or writes this canvas.
- **"Esto es un reporte"** (felipearos/ralph#323). A reply on an ignored
  report that mentions the clerk's bot and says "esto es un reporte" (any case
  or accents) hands that report over again at the next poll, with the name of
  who asked as a `hint`; the plan validator refuses `ignore` for it. The same
  mention on a report already filed is one more reply, copied as a comment,
  and files nothing new. A mention written while the report was still being
  written is simply part of the report the session reads: only one after the
  report was ignored re-opens it. A re-opened report that can no longer be
  rebuilt (its message deleted) goes back to being ignored.

### Report files on the ticket

A report's files are copied onto its ticket on the intake board as Jira
attachments ([`clerk/attachments.ts`](../clerk/attachments.ts),
[`clerk/files.ts`](../clerk/files.ts)), so a person confirming it sees the
screenshot or the video without opening Slack.

- **Which files.** Every file Slack hosts on the report's messages, joined
  follow-ups and thread replies included: one with an id, a name and a
  `url_private_download`. A link to another service or a deleted file stays a
  link under "Capturas:", as before. A file posted later in a filed report's
  thread goes onto the ticket beside the comment that copies the reply (#321).
- **How.** Filing never waits on a file. The store write that records a ticket
  or a copied reply queues its files (`attachments` in the clerk's store, by
  ticket and Slack file id); after the channel is read, each poll attaches up
  to 10 due files: downloaded with the bot token (`Authorization: Bearer`,
  redirects followed), **streamed to a temporary file** rather than held in
  memory, and uploaded from that file to `POST /rest/api/3/issue/{key}/attachments`
  (multipart field `file`, `X-Atlassian-Token: no-check`) under the original
  name and media type. Download and upload each time out after 10 minutes.
- **What the ticket says.** The description (or the reply's comment) lists
  the attached files by name under "Adjuntos en el ticket:" instead of their
  Slack links, and keeps the report's own permalink, which leads to every file
  in Slack. A file over `clerk.attachmentMaxMb` (default 100, at most 1024,
  the Jira site's 1 GB) is never downloaded: its line names it, its size and
  its Slack link. One whose size Slack does not state and that turns out
  larger stops downloading at the cap, and the poll's note says so.
- **Failures.** A missing `files:read`, a failed download (Slack answering its
  sign-in page counts) or a failed upload is a `clerk-gate:` note and a retry
  later, 5 minutes after the first failure, doubling, at most 6 hours apart; a
  file that has failed for 14 days, or whose ticket is gone, is given up on
  with a note. None of them fails a poll, holds back a batch or stops the loop,
  and the ticket is filed either way. `clerk/slack.ts --check-token` warns,
  and does not refuse, a token without `files:read`: add the scope to the
  clerk's Slack app, reinstall it and store the new bot token.
- **Never twice.** The store records each file per ticket, so a rerun queues
  and uploads nothing again; a file claimed for an upload is held for 25
  minutes so a gate and a backfill never both send it. A kill between an
  upload and its save is caught by reading the ticket's attachments first: one
  with the same name and size is taken as that file (the size matters, since
  every pasted screenshot is `image.png`).
- **Modes.** Shadow downloads and uploads nothing and records each file it
  would attach (`state: "shadow"`). Quiet and live attach, since an
  attachment is a Jira write; quiet only reads Slack to download, and posts
  nothing there.

**Backfilling tickets filed before.** `clerk/attachments.ts --backfill` reads
every `slack-intake` ticket on `clerk.jira.intakeProject` (oldest first, at
most 1000), finds the reports it carries from the clerk's own lines — the
description's `Reportado por … en Slack:` and each duplicate comment's `Nuevo
reporte del mismo problema por … en Slack:` — reads each report's thread
(every root of a joined report the store still remembers), queues the files
the bot did not post, and attaches them as the gate would, waiting out a 429.
It does not rewrite the old descriptions, which keep their links. It is
idempotent: a second run queues nothing, and with the store lost the ticket's
own attachments keep it from attaching twice. In shadow it records and
attaches nothing. It exits 0 when nothing is left, 1 when a file failed (the
running gate retries it on its backoff).

It needs the gate's two secrets, `RALPH_CLERK_SLACK_TOKEN` and
`RALPH_CLERK_JIRA_TOKEN`. `ralph.sh` reads each by name from the project's
secrets scope (`secrets.project` and `secrets.config` in `.ralph/config.json`,
with `doppler secrets get`), proves it with its `--check-token`, and exports it
only into the preflight and the gate's subshell, never an iteration; the
backfill is run by hand the same way, from the clerk loop's worktree (which
gives it the clerk block and, through `.ralph/loop-name` or
`RALPH_LOOP_NAME`, the loop's store):

```sh
cd ~/.local/share/ralph/workspaces/<project>/<clerk>-loop   # or ~/orca/workspaces/… for a loop not moved yet
doppler run -p <secrets.project> -c <secrets.config> -- bun ~/ralph/clerk/attachments.ts --backfill
```

A secret stored under another name (`<NAME>_SECRET` in the supervisor's
environment) is exported under the clerk's name by hand instead. The loop may
keep running meanwhile.

### Code context on filed tickets

The clerk files a report from its text alone: its session has no network and
never sees the application code, so a ticket cannot say which file is
involved, whether the bug is already fixed on the integration branch, or
whether it works as designed. With `clerk.codeContext` set, every ticket it
files (live or quiet) for an app with a configured repo also gets a comment,
written by a second kind of clerk iteration that reads the code
(felipearos/ralph#499).

**Turning it on.** Map the clerk's apps to a local clone and the ref to read,
in the project's `.ralph/config.json`:

```json
"clerk": {
  "codeContext": {
    "repos": {
      "pwa": { "path": "/srv/acme-pwa", "ref": "origin/dev", "mainRef": "origin/main" },
      "Backoffice": { "path": "/srv/acme-backoffice", "ref": "origin/dev", "mainRef": "origin/main" }
    }
  }
}
```

`ref` is what the session reads (the integration branch); `mainRef` is what
is deployed, so the session can tell "fixed on dev, not deployed yet" from
"not fixed". An app with no entry gets no comment; a `none` ticket never does;
`both` gets both repos. Absent or malformed, the feature is off and nothing
else changes.

**What happens.** Filing queues a case in the clerk's store. Report batches
always go first: only when none is waiting does the gate prepare one queued
case — fetch the clone, check `ref` out detached under
`.ralph/logs/code/<app>` (a worktree of the clone; the clone's own checkout
and branches are never touched), download the report's Slack files (with
frames for a video when `ffmpeg` is installed), write
`.ralph/logs/code-context/<KEY>/case.json`, and hand it over as
`clerk-gate: work available — code context OAI-62 (pwa)`, described in its
outcome file as `intake.kind=code-context` and `intake.ticket_key=OAI-62` (a
report batch is `intake.kind=report-batch`; #322). The supervisor picks the
session from those fields alone (#325). It runs
THAT iteration with [`prompts/clerk-code-context.md`](../prompts/clerk-code-context.md)
on the lineup's `code-context` model, under the clerk's own rails
(`clerk/orchestrator-settings.json`: no web tools, no `curl`/`wget`, no
secrets CLI) and with neither clerk token; every other iteration, and the
sigil-recovery turn of a report batch, is unchanged. The session reads the
case with `bun clerk/code-context.ts --show`, reads the code read-only, and
writes one `result.json` with the comment: six sections (Dónde está, Qué hace
hoy el código, Causa probable, Estado, Propuesta, Estimación), in Spanish, no
emoji, with its confidence stated. The gate's next poll validates it (the
case's key, 200–6000 characters, the `Contexto de código` header, no emoji)
and posts it as a comment on the intake ticket; shadow records it instead. A
refused result is handed back once with the problems, then dropped with a
note in the gate log. A case never holds back report intake.

**The model.** `code-context` is a lineup stage of the clerk alone, shaped like
the orchestrator (`runner`, `model`, `effort`), and `claude` is its only
runner, because only a claude session carries the clerk's rails. Without an
entry it runs `claude-opus-5-6` at effort `high`. To choose another, name it
in the project's `@clerk` block (or the clerk loop's own) — a block that
names it replaces the default wholly, so an entry without `effort` runs with
none:

```json
"@clerk": {
  "orchestrator": { "runner": "claude", "model": "claude-opus-5", "effort": "medium" },
  "code-context": { "runner": "claude", "model": "claude-sonnet-5", "effort": "medium" }
}
```

`bun ~/ralph/models/models.ts --list --role clerk` shows both; the supervisor log's
`models —` line names it, and each code-context iteration logs
`iteration N is code context OAI-62 — prompts/clerk-code-context.md on <model>`.
`RALPH_MODEL_CODE_CONTEXT`, `RALPH_RUNNER_CODE_CONTEXT` and
`RALPH_MODEL_CODE_CONTEXT_EFFORT` override it for one launch, like every
stage. The lineup is read when the loop starts: restart the clerk to apply a
change.

**What it costs.** One fresh session per filed ticket that has a configured
app — twice for a ticket whose result is refused once — on the
`code-context` model, reading a codebase rather than a short batch: much more
than a classification, and on Opus at high effort by default. It is bounded
like every iteration by `RALPH_ITERATION_TOKEN_CAP`, and booked under the
clerk loop in the usage ledger and the dashboard's usage page, so a week of it
is easy to read back before deciding. A cheaper model in `@clerk` is the knob
for cost; the volume is the channel's.

**Fail soft.** A clerk whose code-context prompt cannot be rendered, or whose
lineup gives `code-context` no claude model, still starts: the supervisor log
says `code context is off for this run`, and a code-context case that arrives
then runs as an ordinary clerk iteration (which finds no batch and ends
`ALL_BLOCKED`) with a line saying so.

**Turning it off.** Remove `clerk.codeContext` from `.ralph/config.json`: no
case is queued from then on. Nothing in the lineup has to change — an unused
`code-context` entry costs nothing.

### Slack intake on a Jira board

The clerk, a person and the coders together take a report from a Slack
channel to a merged fix (felipearos/ralph#391, #443). The clerk files every
report onto a Jira project of its own, `clerk.jira.intakeProject`, the
**intake board**, and a person confirms each ticket there before anyone works
on it. There is no triager on this pipeline: the clerk classifies in one pass
and the person on the board is the review. `end-to-end.test.ts` runs the whole
chain against fakes.

1. **clara files it** in "Por confirmar" with a Spanish spec-style description,
   type, priority, app, difficulty, suggested story points and who does it,
   labelled `slack-intake`, the app's repo label (`acme-backoffice`,
   `acme-pwa`), `difficulty:easy|medium|hard` and `para-agente` or
   `para-persona`. What it determined is kept in the clerk's store.
2. **A person confirms it** on the board: fixes any field that is wrong
   (changing `para-agente`/`para-persona` changes who does it) and moves it to
   "Confirmado", or to "Descartado".
3. **The gate acts on it** at its next poll ([`clerk/confirm.ts`](../clerk/confirm.ts)):
   a confirmed `para-agente` ticket gets `ready-for-agent` and stays on the
   board; a confirmed `para-persona` one is filed on the OA board, gets
   `moved-to-jira` and moves to "Movido". Every field the person changed is
   kept in the metrics ledger with both values.
4. **A coder takes it** off the intake board like any ready ticket: the
   frontier gates on `ready-for-agent` and Jav routes on the difficulty label,
   so a ticket nobody has confirmed is offered to no loop
   ([`frontier/intake-board.test.ts`](../frontier/intake-board.test.ts)).
5. **The outcome is recorded** ([`clerk/outcomes.ts`](../clerk/outcomes.ts),
   felipearos/ralph#450). After the sweep, every poll reads the board's
   tickets in Jira's done category (at most 100, other than the rejected and
   moved ones) and the OA tickets the sweep moved (by key, 50 per search, at
   most 100 a poll, the least recently read first) and writes one `closed`
   event per ticket with its resolution and status. A report confirmed and
   closed with a resolution that kept the work is **valuable**; one ignored,
   a duplicate, rejected, or closed as Won't Do, Won't Fix, Duplicate, Cannot
   Reproduce or Descartado is **noise**. It only reads, so it runs in shadow
   too, and a Jira failure is a note in the supervisor log and a retry at the
   next poll, never a stop. `bun ~/ralph/clerk/clerk-metrics.ts [--json] [--by
   reporter|app|week] [--since YYYY-MM-DD]` summarises the ledger
   (`<git-common-dir>/ralph/clerk/<loop>.metrics.jsonl`). A live clerk also
   tells the reporter: a confirmed ticket closed as
   valuable gets one reply in its Slack report's thread, "Resuelto: OAI-22 ya
   está listo. Gracias por reportarlo." (the OA key for a report moved
   there), once a merged PR in `clerk.prRepos` names the ticket (its OA or
   intake key): done in Jira is not shipped while a person still reviews the
   PR, so the reply waits for the merge, for up to 30 days. A Won't Do close,
   a rejection and a ticket filed by hand get none; shadow and quiet post none. The reply is queued in the clerk's store with
   the close and the thread is read for it before each post, so a rerun or a
   kill posts it once; a Slack failure is a note and a retry at the next poll,
   for up to 7 days after the merge. The other replies still go out, except
   after a rate limit or a denial, and the reply to a report whose message was
   deleted is dropped with a note.
6. **Moves merged work** (`clerk/merged.ts`), quiet and live, when
   `clerk.jira.mergedStatus` names a status ("Mergeado" on OAI): a worked
   intake ticket (any status but the confirmation's four) that a merged PR in
   `clerk.prRepos` names takes the transition there. The coder loops on
   `merge: "human"` projects leave a handed-off ticket in its work status, so
   this is what tells the board a person merged it. A ticket still waiting
   for, or just past, its confirmation is never moved by a PR that names it.
   The status is in the done category, so the outcome scan records the close
   and tells the reporter on the same poll. Absent, nothing moves.

**The Jira project** is the operator's to create, once, on the clerk's site:
a project (key `OAI` in the fixtures) whose workflow has the statuses
"Por confirmar" (where a ticket is created), "Confirmado", "Descartado" and
"Movido" (both done category), plus the coder loops' claimed and done states
("En curso" and "Listo" below), with transitions from "Por confirmar" to
"Confirmado" and "Descartado", from "Confirmado" to "En curso", "Movido" and
"Descartado", and from "En curso" to "Listo". A board with no "Movido" closes a
moved ticket by any done transition instead. Add a story points field to the
create and edit screens if the points should land in a field; without one they
go in the description as `Puntos de historia sugeridos: N`. The clerk's
`RALPH_CLERK_JIRA_TOKEN` needs to browse, create and edit issues and
transition them on both boards.

**The `clerk.jira` keys**, in the clerk project's `.ralph/config.json`:

```json
"jira": {
  "site": "example.atlassian.net",
  "project": "OA",
  "intakeProject": "OAI",
  "storyPointsField": "customfield_10016",
  "statuses": { "pending": "Por confirmar", "confirmed": "Confirmado", "rejected": "Descartado", "moved": "Movido" }
}
```

`project` is the person board a confirmed `para-persona` ticket moves to.
`storyPointsField`, `statuses` and `mergedStatus` (a done-category status the
board's work statuses can reach, such as "Mergeado") are optional (the
statuses default to the names above); preflight checks that the board is readable, that each status
exists, and warns when the points field does not.
`readyStatuses` (optional) lists the `project` board's statuses that mean
the work is delivered, before Done, such as `["LISTO PARA QA", "QA"]`: a
report moved there gets its "Resuelto" reply in the Slack thread as soon as
its ticket reaches one, without waiting for a merged PR. Without it, only
Done (plus a merged PR naming the ticket) tells the reporter.

**The backoffice repository's switch** is operator config in that repository,
not in this one: its `.ralph/config.json` points the coder loops at the intake
board, with the states its workflow uses for a claim and a finish,

```json
"tracker": {
  "kind": "jira",
  "site": "example.atlassian.net",
  "project": "OAI",
  "scopeLabel": "acme-backoffice",
  "states": { "claimed": "En curso", "done": "Listo" }
}
```

connected from the dashboard like any Jira project (see [Linear and Jira
projects](#linear-and-jira-projects)), and its block in `jav.json` lists the
three labels the clerk writes, routing each to the loops that should take it:

```json
"acme-backoffice": {
  "enabled": true,
  "labels": ["difficulty:easy", "difficulty:medium", "difficulty:hard"],
  "routes": { "rafa": ["difficulty:hard", "difficulty:medium"], "rulo": ["difficulty:easy"] }
}
```

`scopeLabel` keeps the backoffice loops off the board's `acme-pwa` tickets.

**Cutover**, in this order:

1. **Shadow week.** Set `intakeProject` with `mode: "shadow"`: the clerk
   classifies and records what it would file (shadow canvas, ledger events
   marked shadow) and writes nothing to Jira or Slack.
   Optionally, a **quiet** run next (`mode: "quiet"`, see [Quiet
   mode](#quiet-mode)): real tickets on the intake board from the real
   channel, the sweep acting on confirmations, nothing in Slack and nothing
   on OA.
2. **Live.** Stop the loop, merge `"mode": "live"` and the channel's `canvas`,
   run `bun ~/ralph/clerk/cursor.ts --now` in the loop's worktree so nothing
   classified in shadow is filed again, and start it.
3. **The coder loops.** Merge the backoffice repository's `tracker` and Jav
   change, connect its Jira credential from the dashboard, and restart its
   loops. Until then nothing on the intake board is picked up, which is safe:
   confirmed tickets wait with `ready-for-agent`.

**Linear.** The clerk files nowhere else: its Linear filing, dedupe and
canvas path was removed (felipearos/ralph#466). It was never live there, so
there was nothing to drain; any `slack-intake` issue filed in Linear by hand is
left where it is. The triager's keyed Slack intake on Linear or Jira (#396,
#397, see [Linear and Jira projects](#linear-and-jira-projects)) is unchanged.

### Slack intake on a Jira board

With `clerk.jira.intakeProject` set (felipearos/ralph#443), the clerk files
every report onto a Jira project of its own, the **intake board**, instead of
Linear, and a person confirms each ticket there before anyone works on it.
There is no triager on this pipeline: the clerk classifies in one pass and the
person on the board is the review.

1. **clara files it** in "Por confirmar" with a Spanish spec-style description,
   type, priority, app, difficulty, suggested story points and who does it,
   labelled `slack-intake`, the app's repo label (`acme-backoffice`,
   `acme-pwa`), `difficulty:easy|medium|hard` and `para-agente` or
   `para-persona`. What it determined is kept in the clerk's store.
2. **A person confirms it** on the board: fixes any field that is wrong
   (changing `para-agente`/`para-persona` changes who does it) and moves it to
   "Confirmado", or to "Descartado".
3. **The gate acts on it** at its next poll ([`clerk/confirm.ts`](../clerk/confirm.ts)):
   a confirmed `para-agente` ticket gets `ready-for-agent` and stays on the
   board; a confirmed `para-persona` one is filed on the OA board, gets
   `moved-to-jira` and moves to "Movido". Every field the person changed is
   kept in the metrics ledger with both values.
4. **A coder takes it** off the intake board like any ready ticket: the
   frontier gates on `ready-for-agent` and Jav routes on the difficulty label,
   so a ticket nobody has confirmed is offered to no loop
   ([`frontier/intake-board.test.ts`](../frontier/intake-board.test.ts)).
5. **The outcome is recorded** ([`clerk/outcomes.ts`](../clerk/outcomes.ts),
   felipearos/ralph#450). After the sweep, every poll reads the board's
   tickets in Jira's done category (at most 100, other than the rejected and
   moved ones) and the OA tickets the sweep moved (by key, 50 per search, at
   most 100 a poll, the least recently read first) and writes one `closed`
   event per ticket with its resolution and status. A report confirmed and
   closed with a resolution that kept the work is **valuable**; one ignored,
   a duplicate, rejected, or closed as Won't Do, Won't Fix, Duplicate, Cannot
   Reproduce or Descartado is **noise**. It only reads, so it runs in shadow
   too, and a Jira failure is a note in the supervisor log and a retry at the
   next poll, never a stop. `bun ~/ralph/clerk/clerk-metrics.ts [--json] [--by
   reporter|app|week] [--since YYYY-MM-DD]` summarises the ledger
   (`<git-common-dir>/ralph/clerk/<loop>.metrics.jsonl`). A live clerk also
   tells the reporter: a confirmed ticket closed as
   valuable gets one reply in its Slack report's thread, "Resuelto: OAI-22 ya
   está listo. Gracias por reportarlo." (the OA key for a report moved
   there), once a merged PR in `clerk.prRepos` names the ticket (its OA or
   intake key): done in Jira is not shipped while a person still reviews the
   PR, so the reply waits for the merge, for up to 30 days. A Won't Do close,
   a rejection and a ticket filed by hand get none; shadow and quiet post none. The reply is queued in the clerk's store with
   the close and the thread is read for it before each post, so a rerun or a
   kill posts it once; a Slack failure is a note and a retry at the next poll,
   for up to 7 days after the merge. The other replies still go out, except
   after a rate limit or a denial, and the reply to a report whose message was
   deleted is dropped with a note.
6. **Moves merged work** (`clerk/merged.ts`), quiet and live, when
   `clerk.jira.mergedStatus` names a status ("Mergeado" on OAI): a worked
   intake ticket (any status but the confirmation's four) that a merged PR in
   `clerk.prRepos` names takes the transition there. The coder loops on
   `merge: "human"` projects leave a handed-off ticket in its work status, so
   this is what tells the board a person merged it. A ticket still waiting
   for, or just past, its confirmation is never moved by a PR that names it.
   The status is in the done category, so the outcome scan records the close
   and tells the reporter on the same poll. Absent, nothing moves.

**The Jira project** is the operator's to create, once, on the clerk's site:
a project (key `OAI` in the fixtures) whose workflow has the statuses
"Por confirmar" (where a ticket is created), "Confirmado", "Descartado" and
"Movido" (both done category), plus the coder loops' claimed and done states
("En curso" and "Listo" below), with transitions from "Por confirmar" to
"Confirmado" and "Descartado", from "Confirmado" to "En curso", "Movido" and
"Descartado", and from "En curso" to "Listo". A board with no "Movido" closes a
moved ticket by any done transition instead. Add a story points field to the
create and edit screens if the points should land in a field; without one they
go in the description as `Puntos de historia sugeridos: N`. The clerk's
`RALPH_CLERK_JIRA_TOKEN` needs to browse, create and edit issues and
transition them on both boards.

**The `clerk.jira` keys**, in the clerk project's `.ralph/config.json`:

```json
"jira": {
  "site": "example.atlassian.net",
  "project": "OA",
  "intakeProject": "OAI",
  "storyPointsField": "customfield_10016",
  "statuses": { "pending": "Por confirmar", "confirmed": "Confirmado", "rejected": "Descartado", "moved": "Movido" }
}
```

`project` is the person board a confirmed `para-persona` ticket moves to.
`storyPointsField`, `statuses` and `mergedStatus` (a done-category status the
board's work statuses can reach, such as "Mergeado") are optional (the
statuses default to the names above); preflight checks that the board is readable, that each status
exists, and warns when the points field does not.
`readyStatuses` (optional) lists the `project` board's statuses that mean
the work is delivered, before Done, such as `["LISTO PARA QA", "QA"]`: a
report moved there gets its "Resuelto" reply in the Slack thread as soon as
its ticket reaches one, without waiting for a merged PR. Without it, only
Done (plus a merged PR naming the ticket) tells the reporter.

**The backoffice repository's switch** is operator config in that repository,
not in this one: its `.ralph/config.json` points the coder loops at the intake
board, with the states its workflow uses for a claim and a finish,

```json
"tracker": {
  "kind": "jira",
  "site": "example.atlassian.net",
  "project": "OAI",
  "scopeLabel": "acme-backoffice",
  "states": { "claimed": "En curso", "done": "Listo" }
}
```

connected from the dashboard like any Jira project (see [Linear and Jira
projects](#linear-and-jira-projects)), and its block in `jav.json` lists the
three labels the clerk writes, routing each to the loops that should take it:

```json
"acme-backoffice": {
  "enabled": true,
  "labels": ["difficulty:easy", "difficulty:medium", "difficulty:hard"],
  "routes": { "rafa": ["difficulty:hard", "difficulty:medium"], "rulo": ["difficulty:easy"] }
}
```

`scopeLabel` keeps the backoffice loops off the board's `acme-pwa` tickets.

**Cutover**, in this order:

1. **Shadow week.** Set `intakeProject` with `mode: "shadow"`: the clerk
   classifies and records what it would file (shadow canvas, ledger events
   marked shadow) and writes nothing to Jira or Slack.
   Optionally, a **quiet** run next (`mode: "quiet"`, see [Quiet
   mode](#quiet-mode)): real tickets on the intake board from the real
   channel, the sweep acting on confirmations, nothing in Slack and nothing
   on OA.
2. **Live.** Stop the loop, merge `"mode": "live"` and the channel's `canvas`,
   run `bun ~/ralph/clerk/cursor.ts --now` in the loop's worktree so nothing
   classified in shadow is filed again, and start it.
3. **The coder loops.** Merge the backoffice repository's `tracker` and Jav
   change, connect its Jira credential from the dashboard, and restart its
   loops. Until then nothing on the intake board is picked up, which is safe:
   confirmed tickets wait with `ready-for-agent`.

**Linear intake issues** already filed are not migrated. The clerk was never
live on Linear, so there are none to drain; any filed by hand are left where
they are.

### The verifier

A `verifier` loop (felipearos/ralph#560) follows merged pull requests into
production and checks each one against the ticket it closed: did the change
work for a real user, and did it break anything. It writes no code. Its session
runs one check-in at a time — it signs in to production as the test account
and walks the ticket's acceptance criteria — and code does everything else:
the gate (`verifier/gate.ts`) finds the merges, waits for their deploys, reads
Sentry and traffic, computes the verdict (`verifier/verdict.ts`) and makes
every tracker write and, in act mode, the revert. A project adds one with
`{ "name": "veri", "role": "verifier" }` on the roster and a `verifier` block
in `.ralph/config.json`; [`docs/adding-an-agent.md`](adding-an-agent.md) walks the
setup, credentials and preflight: the gate alone holds the Sentry read token
and, for a Vercel or Netlify deploy source, that vendor's one, and the session signs in with
the test account in the `ui-shots` credential store.

**What it watches.** A merged pull request opens a watch when it merged within
`windowHours` and closes a tracker ticket (a GitHub closing reference or a
`Closes|Fixes|Resolves #n` line; on Linear or Jira, a `Ticket: KEY-n` line).
Skipped: journal and learnings commits, ci-doctor and pr-medic pull requests,
the verifier's own reverts, loop pull requests (`🤖 <Name> loop` in the body)
when `follow.loopPrs` is false, and anyone else's when `follow.humanPrs` is
false. The watch is anchored on the production deploy that contains the merge
commit, not on the merge: it opens only once that deploy has landed, and the
check-ins (`checkIns`, default 1, 6 and 24 hours) are timed from the deploy.
Each pull request is watched at most once.

**Verdicts.** Each check-in yields one; the first terminal one ends the watch (an
`inconclusive` before the last check-in does not).

| Verdict | Means |
| --- | --- |
| `pending` | Nothing wrong yet and more check-ins are due. |
| `verified` | The last check-in found nothing wrong and the acceptance check ran; with `trafficFloor` on, production also exercised the change. |
| `unexercised` | Nothing went wrong, but with `trafficFloor` on the changed routes saw no traffic, so nothing was proven. |
| `inconclusive` | At the last check-in: Sentry or traffic (with the floor on) was unreachable, no changed route could be measured with the floor on, or the acceptance check never ran, recorded nothing or was itself inconclusive. An earlier check-in that cannot see a signal is also recorded as `inconclusive`, but the watch stays open for the next one. |
| `ticket` | A failed acceptance criterion, or a new Sentry issue that does not meet the revert rule: a linked fix ticket. |
| `revert` | The change is clearly the cause of real harm; see the revert rule below. |
| `needs-human` | A third failed round on the same root ticket: the loop has tried twice. |

An issue is **new** when Sentry first saw it after the deploy, or its rate
since the deploy is at least `revert.rateFactor` times its rate before. Older
issues are noise. "Not verifiable live" on a criterion never fails it.

**The revert rule.** A verdict is `revert` only for a hard break at the
acceptance check (a 500 on the changed page), or a new Sentry issue that is
all of: attributable to this pull request (its frames or routes overlap the
files or routes it changed), not shared with another pull request in the same
deploy, and over the impact bar — `revert.minEvents` events or
`revert.minUsers` distinct users, the test account's own excluded. Anything
less is a `ticket`. An unreachable Sentry or traffic signal is never a revert:
it waits for the next check-in, and at the last one it is `inconclusive`.
The verifier never reverts a pull request that is itself a revert, one already
reverted, or one whose revert conflicts; each of those becomes an urgent fix
ticket with a push and a comment instead.

In act mode the gate opens the revert from `verifier/revert-<pr>`; its body
says `Reopens <root>`, never `Closes`. Where the project's `merge` is `loop`
and `verifier.mergeCommand` is set, the gate waits until the revert is green
and mergeable and runs that command — the project's own gates, never another
way. Otherwise it only proposes the revert with a push, and a person merges
it — within 24 hours, or the watch gives up on it (below). The root ticket is reopened (`ready-for-agent` and a comment with the
evidence) only once the revert has merged, so no coder fixes forward on a base
that still holds the broken change. A revert closed unmerged, red, not merged within 24 hours of being opened
(whoever was to merge it), or refused by the merge command ends the watch
with a push and a comment, and leaves the root closed.

A cancelled CI build is not a red revert (#606). Buildkite reports one as a
failure, so the gate asks Buildkite, by the CI wait's rule (see "Buildkite
logs"): a build cancelled before any job failed leaves the revert waiting, and
a new build that passes lets it merge. Nobody restarts the build for it: at the
24 hours the watch gives up as above, and the text says the build was cancelled
and names its number. A watch pushes once, so where a person merges, the push
that proposed the revert was that one and this text is only the ticket comment.
A Buildkite that cannot be read (down, throttled, or the token not read yet)
gets an hour of polls before the revert counts as red. This needs `RALPH_BUILDKITE_READ_TOKEN`, the coder's
token, which the supervisor reads for a verifier only when `mode` is `act` and
a required check is named `buildkite/…`, and hands to the gate, never the
session. Without it a cancelled build counts as red, and the
`verifier-buildkite` preflight check warns. The supervisor reads the token when
it starts, so restart the loop after promoting a project to `act`.

**The round cap.** A fix ticket carries its lineage, so the watch of the pull
request that closes it knows which failed round it is on. Rounds one and two
may file a ticket or revert; a third failure is `needs-human`: the root ticket
gets `needs-human` and a comment summarising every round, a high-priority
`verifier-alert` push goes out, and no fix ticket is filed.

**Labels.** Preflight's `loop-labels` check creates the five on the tracker
(GitHub, Linear or Jira); a label the tracker refuses to create denies
startup. `ready-for-agent` and `priority:urgent` are not created: a project
whose tracker lacks them (one with no coder or ci-doctor) must add them, or the
first fix ticket fails to file.
The verifier writes them only in `report` and `act` mode (see Modes below).

| Label | On | Applied | Removed |
| --- | --- | --- | --- |
| `following` | the watched ticket | when the watch opens, with one announce comment | when the watch settles |
| `verified`, `unexercised`, `inconclusive` | the watched ticket | at the verdict of that name, with a comment saying why | never |
| `needs-human` | the root ticket | at the round cap | by a person |
| `ready-for-agent` | the fix ticket; a reopened root | when a fix ticket is filed; when a revert has merged | not by the verifier |
| `priority:urgent` | the fix ticket | when the fix ticket stands in for a revert (report mode, or a revert act mode will not make) | never |

**Modes.** `verifier.mode` decides what a verdict may write:

- **`observe`** (the default) — verdicts are computed and recorded in the
  watch store; nothing is written to the tracker and no push is sent. What it
  would have done is recorded as `wouldHaveBeen` and shown under "would have
  acted" in the dashboard.
- **`report`** — the labels and comments above, a linked `ready-for-agent`
  fix ticket for `ticket`, and for `revert` an urgent fix ticket and a
  `verifier-alert` push. It never opens a pull request.
- **`act`** — what report does for every verdict but `revert`, which opens
  the revert pull request as described above instead of filing an urgent fix
  ticket; a push goes out only when the revert needs a person (proposed,
  refused, closed, red, stale or failed).

**Off.** `"enabled": false` in the `verifier` block switches the verifier off
without taking it off the roster (#789). The gate keeps polling and keeps
re-reading its rules from origin, so setting it back to `true` (or deleting
the key) applies on the next poll, with no restart. While it is off it does
nothing else: no merge is listed and no watch opened, no tracker write or
push is made, and no check-in is handed to a session; each poll logs
`verifier-gate: disabled in config — not watching merges or handing over
check-ins`. Watches already open stay in the store, and their check-ins due
meanwhile are handed over, late, once it is on again. A session still running
when it was switched off cannot record a decision (`checkin.ts decide` exits
3) or reach production (`acceptance.ts` exits 3, inconclusive). The
dashboard's Verifier sheet has a kill switch (Turn off, Turn on) that saves at once, through
the same commit-or-PR path as the rules (`ralph: verifier rules — enabled
true → false`), and the verifier's card says `Off: disabled in config`.

A watch keeps the mode it was opened in: promoting or demoting a project
changes only the watches opened afterwards. Promotion is an edit of `mode`,
either from the dashboard's Verifier sheet or by hand. The sheet validates
the config and commits it straight onto the base branch, as a fast-forward
whose subject names the change (`ralph: verifier rules — mode observe →
report`); with `"configChanges": "pr"` in the project config, or when that
push is refused (a protected branch, a race), it opens a config pull request
instead (`ralph-roster/verifier-rules-*`, one at a time) and says why. The
JSON replaces all seven rule keys — a rule it leaves out goes back
to its default, and a left-out `enabled` is `true` — so pass every rule the
project has set, not only `mode`:

```bash
echo '{ "mode": "report", "checkIns": [1, 6, 24], "trafficFloor": true }' |
  bun ~/ralph/loop/project-config.ts --set-verifier --at origin/main
```

which prints the whole config, validated, ready to commit. No restart is
needed: every poll the gate fetches `origin/<baseBranch>` (bounded, at most
once per poll interval) and reads its rules from
`origin/<baseBranch>:.ralph/config.json`, so a merged change applies on the
next poll and the log says `verifier-gate: rules changed on origin/main — mode
observe → report`. The exception is `act` on a Buildkite project: the revert's
read token arrives only with a restart (above). A config that does not parse or validate, a `verifier`
block that is gone, or a fetch that fails changes nothing: the gate keeps the
rules it last held and logs why once (`verifier-gate: rules may be stale — …`).
It keeps the last valid copy in the worktree's `.ralph/logs/live-rules-verifier.json`,
which a restarted gate and the check-in session both read while it is newer
than the worktree. A change outside the `verifier` block (the tracker, the
roster) still applies only when the gate restarts, which it does after every
hand-over. Run `observe` for about a week and read what it would have
done, then `report`, then `act`.

**The config block.** Every key, with its default where it has one:

```json
"verifier": {
  "enabled": true,
  "productionUrl": "https://app.example.com",
  "deploy": { "source": "vercel", "project": "app", "team": "acme" },
  "sentry": { "org": "acme", "project": "app" },
  "windowHours": 24,
  "checkIns": [1, 6, 24],
  "trafficFloor": true,
  "revert": { "rateFactor": 5, "minEvents": 10, "minUsers": 2 },
  "follow": { "loopPrs": true, "humanPrs": true },
  "mode": "observe",
  "language": "en",
  "mergeCommand": ["pr", "merge", "{pr}", "--squash"]
}
```

`productionUrl`, `deploy` and `sentry` are required. `deploy.source` is
`vercel` (`project` required, `team` optional), `github-deployments`
(`environment`, default `production`) or `netlify` (`site` required: the site
id or its `*.netlify.app` name; #164). A Netlify source reads the site's ready
production deploys with the verifier's Netlify token and counts one as landed
only once it is published (`published_at`), so a site with auto-publishing
locked waits for the Publish click. It walks back at most five pages of 50 to
the merge, since Netlify's list has no `since` filter; past that the read says
it cannot tell rather than time check-ins from a later deploy. `checkIns` are
hours after the deploy, strictly ascending, none past `windowHours`; a `windowHours` under 24 needs its
own `checkIns`. `follow.loopPrs` and `follow.humanPrs` may not both be false.
`language` defaults to `screenshots.locale`, else `en`. `mergeCommand` has no
default: without it, act mode only proposes its reverts. `enabled` defaults to
`true` (see Off above). The settings form and `--set-verifier` edit only
`enabled`, `windowHours`, `checkIns`, `trafficFloor`, `revert`, `follow` and
`mode`; the rest are hand edits.

**Operator tools.**

```bash
bun ~/ralph/verifier/following.ts --json   # every watch, open and finished
bun ~/ralph/verifier/gate.ts --once        # one real poll: 0 work, 1 none, 2 config error
```

Run both in the loop's worktree. `following.ts` only reads. `gate.ts --once`
is not a dry run: it does the gate's real work — opens watches, makes report
and act mode's tracker writes and reverts, and leases a due check-in no session
will decide — so inspect with `following.ts`. The watches live in
`<git-common-dir>/ralph/verifier-watches.json`, shared by the loops on the
host. The dashboard's Following panel shows them — in progress, finished,
would have acted, not verifiable live
([`dashboard/README.md`](../dashboard/README.md)).

### The sentinel

A `sentinel` loop (felipearos/ralph#678) watches the project's error reporter
and files a diagnosed ticket for each new or regressed production error worth
one. It writes no code. Its session diagnoses one reporter issue at a time —
it reads the evidence the gate stored and the code, read-only, and drafts a
title and body — and code does everything else: the gate (`sentinel/gate.ts`)
reads the reporter, decides what qualifies, files the ticket, dedupes and
comments on recurrences. A project adds one (run one per project; nothing
enforces it) with `{ "name": "senti", "role": "sentinel" }` on the roster and
a `sentinel` block in `.ralph/config.json`;
[`docs/adding-an-agent.md`](adding-an-agent.md#a-sentinels-prerequisites) walks the
prerequisites, the read-only Sentry token among them (its variable is named
in step 10 there). The gate alone holds that token, and reaches the reporter
through the `Reporter` interface in [`reporter/`](../reporter/) (Sentry, or
PostHog error tracking with `reporter.kind: "posthog"`, #163); the session
never holds it. A PostHog sentinel reads `RALPH_SENTINEL_POSTHOG_TOKEN`, a
personal API key with only read scopes (`error_tracking:read`, `query:read`,
`project:read`): one with a write scope, or the all-access `*`, is refused.
PostHog records no breadcrumbs and no regressed state, so its evidence carries
none and its issues qualify as new ones.

**What qualifies.** Each poll lists the reporter's issues seen inside
`lookbackHours` and keeps the ones that are all of:

- `unresolved`. Ignored, muted and resolved issues are left alone until Sentry
  reports one regressed, which makes it unresolved again.
- new (first seen inside the lookback) or regressed.
- over the bar inside the lookback: `events >= minEvents` or
  `users >= minUsers` (defaults 10 and 2).
- not already drafted or filed in the store.

The oldest `firstSeen` goes first. When nothing qualifies the poll is idle and
no session is spawned.

**The session.** One issue per session. The gate leases the issue, reads its
evidence (the trace, tags and breadcrumbs of its latest event), stores it, and
hands the case over as intake fields: `RALPH_INTAKE_REPORTER` and
`RALPH_INTAKE_ISSUE_ID` (#319), beside the sentence in `RALPH_INTAKE_CASE`,
which is all a supervisor started before #319 hands over and which
`sentinel/issue.ts` falls back to. The session prints the evidence
with `bun "$RALPH_HOME/sentinel/issue.ts" show`, reads the code read-only, and
records its ticket with
`bun "$RALPH_HOME/sentinel/issue.ts" draft --title … --body-file …` (a title
of at most 200 characters). It writes only the store; the gate files the draft
on its next poll and adds the markers, the Sentry link and the label. Its rails
are `sentinel/orchestrator-settings.json`, probed by
`runners/claude-executor-rails-probe.sh`.

**`ready-for-human`.** Every ticket the sentinel files carries
`ready-for-human`, never `ready-for-agent`: it is a model's diagnosis of
production, so a person reads it before any coder may take it. The frontier
already keeps loops off `ready-for-human`.

**Modes.** `sentinel.mode` decides what the gate may write:

- **`observe`** (the default) — drafts and would-be recurrence comments are
  recorded in the store; nothing is written to the tracker and no push is
  sent. A draft recorded in observe mode is never filed later, and its issue
  is never handed to a session again, so switching to file mode does not
  flood the tracker with weeks of would-have-beens — and an error drafted
  during the observe week gets no ticket after the switch, however often it
  keeps firing, unless it regresses after a close.
- **`file`** — drafts are filed as `ready-for-human` tickets, and recurrences
  are commented or filed as below.

**Off.** `"enabled": false` in the `sentinel` block switches the sentinel off
without taking it off the roster (#789). The gate keeps polling and keeps
re-reading its rules from origin, so setting it back to `true` (or deleting
the key) applies on the next poll, with no restart. While it is off it reads
no reporter and writes nothing: no draft or templated fallback is filed, no
recurrence is commented or filed, no cap alert is paged, and no issue is
handed to a session; each poll logs `sentinel-gate: disabled in config — not
polling Sentry`. A session still running when it was switched off cannot
record its draft (`issue.ts draft` exits 3). Issues that qualified while it
was off are picked up afterwards if they are still inside `lookbackHours`.
The dashboard's Sentinel sheet has a kill switch (Turn off, Turn on) that saves at once,
through the same commit-or-PR path as the rules (`ralph: sentinel rules —
enabled true → false`), and the Sentinel panel and the sentinel's card say
`Off: disabled in config`.

The switch is an edit of `sentinel.mode`, either from the dashboard's
Sentinel sheet or by hand. The sheet validates the config and commits it
straight onto the base branch, as a fast-forward whose subject names the
change (`ralph: sentinel rules — mode observe → file`); with
`"configChanges": "pr"` in the project config, or when that push is refused
(a protected branch, a race), it opens a config pull request instead
(`ralph-roster/sentinel-rules-*`, one at a time) and says why. The JSON replaces
all six rule keys — a rule it leaves out goes back to its default, and a
left-out `enabled` is `true` — so pass every rule the project has set, not
only `mode`:

```bash
echo '{ "mode": "file", "minEvents": 10, "minUsers": 2, "maxPerDay": 5, "lookbackHours": 24 }' |
  bun ~/ralph/loop/project-config.ts --set-sentinel --at origin/main
```

which prints the whole config, validated, ready to commit. The settings form
and `--set-sentinel` edit only `enabled`, `lookbackHours`, `minEvents`,
`minUsers`, `maxPerDay` and `mode`; `reporter` and `language` are hand edits. No restart
is needed: every poll the gate fetches `origin/<baseBranch>` (bounded, at most
once per poll interval) and reads its rules from
`origin/<baseBranch>:.ralph/config.json`, so a merged change applies on the
next poll, a new `reporter` project included, and the log says
`sentinel-gate: rules changed on origin/main — mode observe → file`. A config
that does not parse or validate, a `sentinel` block that is gone, or a fetch
that fails changes nothing: the gate keeps the rules it last held and logs why
once (`sentinel-gate: rules may be stale — …`). The last valid copy is kept in
the worktree's `.ralph/logs/live-rules-sentinel.json`; a restarted gate and the
drafting session (`sentinel/issue.ts`, which records the mode a draft was made
in) read it while it is newer than the worktree, so they agree with the gate.

**Dedupe.** Every filed body ends with the Sentry link and two markers:
`<!-- ralph-sentinel: sentry:<id> -->` for a person reading it (a later cycle
adds ` cycle <n>`), and a one-word search token
(`<!-- ralphsentinelsentry<id>end -->`, `r<n>` before `end` for a later cycle)
that the tracker's body search matches reliably. Before it hands an issue over
or files it, the gate searches the tracker for that token and adopts a ticket
it finds, so a lost store or a gate that died between create and record never
files twice.

**The cap.** In file mode at most `maxPerDay` tickets are filed per UTC day.
At the cap the gate takes no new issue, and the rest wait until the next UTC
day — drafts unfiled, issues not yet handed over still `observed`. When any
are waiting, one `sentinel-alert` push ("Sentinel daily cap reached") goes out
that day.

**Recurrence.** Each poll also reads the state of up to ten filed tickets
whose issue is still unresolved, least recently checked first:

- An open ticket gets one comment a UTC day when the issue's events in the
  lookback at least doubled since the count last posted (or counted at filing).
  A comment that timed out and may be on the ticket counts as posted.
- A closed ticket, unless it was closed as canceled (a duplicate or not
  planned), whose issue was seen after the close, is still over the bar, and is
  either flagged regressed by Sentry or seen more than 24 hours after the close,
  starts a new cycle: a new ticket whose body opens `Regressed after <ref>.` (`Regresión después de <ref>.` in
  `es`)
  and links the closed one, which is never reopened.

Observe mode reads the tickets too, and records each would-be comment instead
of posting it.

**The fallback.** An issue handed to two sessions that both ended without a
draft is never handed over again: code builds a templated "Not diagnosed."
ticket from the stored evidence, filed in file mode and recorded in observe
mode.

**The store.** `<git-common-dir>/ralph/sentinel-issues.json`, shared by every
worktree of the project and changed only by a locked read-modify-write. Each
issue is `observed`, `drafted` or `filed` (the type also allows `failed`, but
nothing sets it: an issue two sessions failed stays `observed` with two
attempts until the fallback drafts or files it); a per-day ledger counts the
cap. It is not a cache: never delete it to "reset" the sentinel.

**Operator tools.**

```bash
bun ~/ralph/sentinel/issues.ts --json                   # every issue in the store, and today's cap use
bun ~/ralph/sentinel/gate.ts --once                     # one real poll: 0 work, 1 none, 2 config error
bun ~/ralph/sentinel/credentials.ts --check-token sentry # 0 usable, 1 refused, 75 Sentry could not be asked
```

Run them in the loop's worktree. `issues.ts` only reads. `gate.ts --once` is not a dry run, in either
mode: a work answer leases the issue and spends one of its two session
attempts, so two by-hand runs on one issue send it straight to the templated
fallback; and in file mode it also files, comments and pages as a poll does. `--check-token` refuses a
token with any scope not ending `:read`, and exits 75 for a
token it cannot check because Sentry is unreachable. `ralph.sh` withholds a
token its check refuses and checks an unproved one again later, and a gate with no token logs every poll
`sentinel-gate: no Sentry token — … is not set at <time> — waiting 300s …` (`--once` prints `nothing to do — no Sentry token …`).
An unreachable reporter is the same: one quiet waiting poll, never a spawn and
never a stuck loop. Either one, lasting an hour, pushes one `gate-blind` alert
([The gate runner](#the-gate-runner)).

Rolling one out on loggd is in
[`docs/adding-an-agent.md`](adding-an-agent.md#rolling-out-a-sentinel-on-loggd).

### The reviewer

A `reviewer` loop (loggd#3618) reviews each open pull request once, at the
first head that settles, with a **panel**: several reviewers, each a runner and a model, every one reading the
same diff. Their findings are merged — two reviewers that agree make one
comment signed by both — and posted as one `COMMENT` review whose body lists
every finding, tagged `P1`–`P3`. It is **non-blocking** (#347): it never sets a
check, never requests changes, never opens a review thread, and no loop, `/ship`
step or prompt waits for it or answers it, so pull requests merge on green CI.
A reviewer that fails, times out or has spent its usage
window is left out of that review while the others still post. A project adds
one with `{ "name": "revi", "role": "reviewer" }` on the roster; the
`reviewer` block in `.ralph/config.json` is optional.

**The panel** is `reviewers` in [`models/models.json`](../models/models.json),
beside the stages, resolved like one: the loop's block, the project's
`@reviewer`, the project's `default`, then the file's `default`; the first
that names `reviewers` wins, and with none the built-in panel runs.

```json
"reviewers": [
  { "name": "claude",   "runner": "claude",   "model": "claude-opus-5-6", "effort": "high", "axes": ["correctness"] },
  { "name": "opencode", "runner": "opencode", "model": "opencode-go/deepseek-v4.1-flash",
    "axes": ["correctness"], "fallback": ["opencode-go/glm-5.3-flash"] }
]
```

That is the shipped panel: Opus 5.6, and DeepSeek V4.1 Flash on the Go plan
— on Kodus's code-review benchmark of 2026-12-04 it out-scored Opus 5.5
(34.3% recall, 71.7% precision) at about $0.04 of Go allowance a review.
`fallback` lists models on the same runner, tried in order when the one before
fails on an axis: a timeout, a spent usage window, or a report with no
findings block. Each axis has 14 minutes; with a fallback the first model gets
10 of them, so a model that loops without reporting still leaves the fallback
time to answer. An OpenCode reviewer's brief also carries the diff (its first
100 KB) and a budget of minutes and tool calls for that attempt, because without them it often read on
until the timeout. A usage limit is remembered per runner account, as for the
executor, so a spent Go window skips the whole `opencode` reviewer until the
reset time the runner names, or for an hour when it names none.

`name` signs the reviewer's comments, with the model that answered. `runner` and `model` (and each `fallback` entry) follow the
lineup's id rules (`provider/model` through OpenCode, bare ids through Claude
or Codex). An `opencode` reviewer must name an `opencode-go/…` model: Zen
(`opencode/…`) is billed apart from the Go plan, and a Claude model inside
opencode is refused. `axes` picks the review stages it runs, `correctness`
(`review.correctness`) and `standards` (`review.standards`); each axis is one
run. At most six reviewers. The list is open to any runner `models.ts` knows,
so a third engine joins it as a runner, not as a new mechanism.

```bash
bun ~/ralph/models/models.ts --reviewers   # the resolved panel and where it came from, as JSON
```

**What it skips.** Drafts; pull requests opened by `skipAuthors` (Renovate
and Dependabot by default) or from a `skipBranchPrefixes` branch; empty diffs;
diffs whose every file matches `docsPattern` (docs, journals, learnings,
`.md`/`.mdx`/`.txt`/`.rst`); and diffs of nothing but tests, or tests and docs
(`testsPattern`: `*.test.*` and `*.spec.*` files, `__tests__/` and `e2e/`),
recorded as `a tests-only diff`. CI, scripts and configuration are not tests,
so by default `.github/`, `.sh`, YAML and TOML files, `*.config.*`,
`package.json`, `tsconfig*.json` and `.env*` do not count, in a test folder
either. A diff of 100 files or more is never skipped for its paths, since
GitHub's list may be cut short there. A pull request that has had its published
review, in either mode, is not reviewed again when its head moves. A head is
reviewed once it has not moved for `settleMinutes` (5), at most `maxPerDay`
heads a UTC day (80), so the panel's
usage windows — OpenCode Go's five-hour and weekly limits are shared with
other tools on the host — go to code that settled.

**The iteration.** The gate (`reviewer/gate.ts`) lists open pull requests,
records each head in `<git-common-dir>/ralph/reviewer-pulls.json`, leases the
oldest settled one and hands it over as intake fields: the number in
`RALPH_INTAKE_PR` and the full head sha in `RALPH_INTAKE_HEAD` (#317), beside
the sentence in `RALPH_INTAKE_CASE`, which is all a supervisor started before
#317 hands over and which `reviewer/review.ts` falls back to. The session runs
`bun "$RALPH_HOME/reviewer/review.ts" run`, which checks the head out in a
throwaway worktree per reviewer and axis and runs them at once through
`loop/inspect.sh` with the reviewer's runner and model (its logs and reports
under `.ralph/logs/reviewer/pr-<n>-<sha>/`), then merges the findings into a
draft. Before it removes a worktree it books the tokens of every run there that
left counts, a failed one or a fallback's too, into the loop's
`usage-ledger.tsv`, one row each, labelled `reviewer-panel: <reviewer> <axis>,
pr <n>` (#1427). `status.sh`, `usage/usage.py` and the dashboard count those rows
as the reviewer's, as tokens with no price; the dashboard lists each model as
`<model> (panel)`, apart from the session's own. A row that cannot be booked is a
line on stderr, and the review goes on. So is a Claude run killed at its timeout:
it reports its tokens only at its end, so it leaves none to book. The session may refine that draft — merge what the automatic match
missed, drop a false positive — and hands it over with `review.ts draft
<file>`, or `review.ts draft --keep`. A session that ends without either
leaves the automatic draft, which is posted as it is. A head whose panel
failed entirely is retried once, then left. A failed head, or a draft dropped
because the head moved before it was published, does not count as the pull
request's review: the next head to settle gets it.

**Posting.** The gate is the only GitHub writer. On its next poll it reads the
pull request's reviews and review comments, drops every finding already posted
(by the hidden `<!-- ralph-reviewer:… -->` marker each finding carries in our
earlier reviews, or, on an older pull request, by one of our inline comments
near the same line on the same subject), and posts the rest as one body-only
review: each finding with its `P1`–`P3` badge, `path:line`, scenario and the
reviewers that made it. A body-only review opens no review thread, so a merge
rule that waits on resolved threads (Mergify's, on loggd) is not held by it,
while human and other bots' threads still gate. A push after that is not
reviewed: the record stays at the head that was. A record from an older store
that kept only the posted findings of an earlier head counts as reviewed too.

**A pull request that merged first.** Nothing waits for the review, so a pull
request often merges while its panel runs. Its review is still published, on
the gate's next poll and by the project's mode, follow-up tickets included,
when it merged at the head the panel read (#642). When it was closed without
merging, or merged at another head, the review is dropped and the gate's log
says which. One missing from a full list but still open is treated as any open
one: published at the same head, started over at a new one. A state GitHub does
not answer keeps the review for the next poll, three failed attempts at most,
as for a failed post. A pull request that closes with no review finished or
running is forgotten, so one reopened later is reviewed again, and none is
handed to a session once it has left the open list. That list stops at 100 pull
requests: a full one proves nothing about those missing from it, so their
records stay.

**Follow-up tickets.** Before posting, the gate files some of the fresh
findings, each as one ticket (#1424):

- a `P1`, unless its only reviewer runs on OpenCode;
- a `P2` that two or more reviewers reported.

Every other finding, each `P3` included, stays in the review's comment only. A
`P1` whose only reviewer has no run on record is filed: a gap in the record
must not hide a serious bug. When a second review, as of a pull request closed
and reopened, makes a finding that was only commented on earn a ticket (Claude
confirms a `P1` that OpenCode alone had reported), it is filed then, and posted
once more with its ticket's name.

The ticket goes to the project's tracker (through the `Tracker` interface, so
GitHub, Linear or Jira), labelled `needs-triage` so the triager routes it. It
gives the finding's severity and the reviewers that reported it, and links the
pull request and the head sha. The review names the ticket beside the finding.
Its body carries a one-word token
(`ralphreviewer<repo>pr<pr>k<finding key>end`) the gate searches for first, so a
retry after a failed post, or a second review with the same finding, files
nothing twice. A tracker error fails that
publish and the next poll retries it; a tracker that cannot be built at all (an
unconnected Linear or Jira) still lets the review post, and the review and the
gate's log line say how many findings were not filed and why.

**Modes.** `observe` (the default) does every read and records what it would
have posted, in the store and the gate's log line, which also counts the
tickets it would have filed, and writes nothing to GitHub or the tracker.
`comment` posts the review and files the tickets. Switch with a merged config
change; the gate reads the rules from the base branch on each poll, so no
restart is needed. A pull request already `observed` has had its review, so
`comment` does not post on it:

```json
"reviewer": { "mode": "comment" }
```

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` stops listing, posting and handing over |
| `mode` | `observe` | `observe` or `comment` |
| `settleMinutes` | `5` | how long a head must sit still before it is reviewed |
| `maxPerDay` | `80` | heads handed to a session per UTC day |
| `skipAuthors` | Renovate and Dependabot logins | authors never reviewed |
| `skipBranchPrefixes` | `renovate/`, `dependabot/` | head branches never reviewed |
| `docsPattern` | docs, journals, learnings and prose files | a diff whose every path matches is skipped |
| `testsPattern` | `*.test.*`, `*.spec.*`, `__tests__/` and `e2e/`, without CI, scripts and configuration | a diff whose every path matches this or `docsPattern` is skipped |

Every key above is a rule the dashboard edits (`project-config
--set-reviewer`), from the header's Agents menu → Reviewer (local dashboard
only), committed to the base branch or opened as a PR as the sentinel's rules
are. The sheet edits the two skip lists one entry per line and the docs and
tests patterns as regular expressions, starting from the project's own values; a
save writes the whole block, so a key it leaves out falls back to its default,
and a pattern that does not compile is refused with the harness's message.

**Where each part is edited.**

| What | Where |
| --- | --- |
| The rules above | Agents menu → Reviewer (`project-config --set-reviewer`) |
| The panel (`reviewers`) | the lineup page's Reviewers section, for the loop's own block and the `default` it shows; saved through `models.ts --validate` like any lineup edit. The `@reviewer` block stays hand-edited |
| What it has done | read-only: the Reviewer panel on the agents page |

**The Reviewer panel.** The agents page shows one row per pull request in the
store: its number and title, the short sha of its latest head (of the reviewed
one once its review is published), the state (`seen`,
`reviewing`, `drafted`, `posted`, `observed`, `skipped`, `failed`), the skip
reason, attempts, the inline and outside-the-diff counts (with the review id
once one was posted), and each reviewer of the draft with its runner and model
and why one did not answer; and the reviews handed out today against
`maxPerDay`. In observe mode it is the place to read what `comment` would have
posted. It reads the store through a read-only CLI (`GET /api/reviewer`):

```bash
bun ~/ralph/reviewer/pulls.ts --json   # the pull store and today's count; empty when there is no store, exit 1 when it is unreadable
```

Nothing the reviewer posts is a review thread, so nothing it says waits for
an answer: a finding that matters is read through its ticket, not through a
held merge.

### The ci-doctor's diff guard

The doctor may make a flaky test reliable and a slow test fast. It may not buy
green by weakening a test, and it may not touch CI configuration at all. The
diff guard enforces that on the diff rather than in the prompt, because a
sentence in a brief has already failed once (see
[Delegated code generation](#delegated-code-generation)). It refuses a diff
that:

- touches a path outside `ciDoctor.fixScope` (the one file
  `ciDoctor.quarantine.file` names is let through), or any
  `ciDoctor.neverTouch` path;
- adds to the quarantine file (a binary change counts as adding) and changes
  any other file in the same diff, or renames another file onto it; removing
  an entry may ride with a fix, and the list itself is never read for
  weakening patterns, since its syntax is the project's;
- adds `.skip`, `.only`, `.todo`, `.fails`, `.fixme`, `skipIf`, `runIf`, `xit`,
  `xdescribe` or a retry count — each counted **net within one hunk**, so
  moving or reindenting a line that already had one is not a refusal, but
  taking one off one test and putting it on another is;
- adds an `exclude` entry or drops a coverage threshold in a test runner's config;
- deletes an assertion or a test without replacing it, or deletes a test file;
- raises a timeout further than its evidence allows.

A raised bound is the one weakening move with a legitimate use — a whole-tree
walk needs more than the 5 s default — so it is permitted on three conditions:
the PR body carries a `timeout-evidence: ci=<t> local=<t>` line, the new bound
is at most 3× the worst observed CI duration, and it stays under the ceiling
for its kind (`ciDoctor.testTimeoutCeilingMs`, 30 s by default;
`ciDoctor.hookTimeoutCeilingMs`, 120 s).

The evidence is **one pair of times for the whole diff**, not one per test:
the PR body carries a single line, so a raise anywhere in the diff is judged
against the same worst observed duration. A diff raising bounds in two files
with very different runtimes should be two PRs.

**The ceiling is the control; the evidence is not.** The doctor writes its own
PR body, so the measured times are self-attested and the 3× rule binds only an
honest claim. What the evidence rule actually buys is that a raise cannot be
silent — the number has to be written down, next to the bound it justifies,
where a human reviewing the PR can see both. The ceiling is what binds the
dishonest case.

**The shipped defaults refuse loggd #1728**, the diff this guard was specified
around, and a project adopting it should know why before it meets the refusal.
That commit raises five bounds to 120 s: two `beforeAll` hooks, which the
120 s hook ceiling allows, and three `it(…)` bounds, four times the 30 s
per-test ceiling. A project whose conformance walks legitimately run that long
sets `ciDoctor.testTimeoutCeilingMs` to `120000`; the guard then accepts the
diff whole. Separately, #1728's real PR body carries no measured durations at
all — a bound raised *because* the walk timed out has no worst observed
duration to measure — so adopting the rule means those PRs must start carrying
a `timeout-evidence` line. Both points belong on felipearos/ralph#152, which
is where the rule and the acceptance criterion were written.

The **exact-revert exception** is for the auto-revert path: a diff
byte-identical to `git revert <culprit>` on the same base may leave the fix
scope, because it is the culprit's own change backwards rather than the
doctor's writing. Being the culprit's own change, it also skips the weakening
and timeout rules — reverting a commit that weakened a test is the point, not
a violation. It buys nothing against `neverTouch`, which is refused either
way.

Because the exception skips almost everything, only a caller that *generated*
the comparison may offer one. `ci-doctor/verify.ts --revert-of <sha>` derives
it from git; `guard.ts diff` has no such flag at all, because in the sandbox
its caller is the executor, which could otherwise clear any diff by offering
a copy of itself as the revert it reverts.

Both places that judge a diff run the same rules, in
`executor-guard/diff-guard.ts`:

```bash
# the verify phase: collects the diff itself, working tree and untracked included
bun ci-doctor/verify.ts [--base <ref>] [--revert-of <sha>] [--pr-body <file>] [--json]

# the doctor's executor, through the guard already on its PATH; diff on stdin
git diff | bun executor-guard/guard.ts diff --cwd . [--revert <file>] [--pr-body <file>]
```

Both exit `0` when the diff may land and `10` when it is refused, with the
findings on stderr. A refusal is a finding, not a crash: the fix goes back to
implement, or it is filed. On a diff it cannot read — a combined diff, or
anything that is not `git diff` output — it refuses rather than passing: a
guard whose default on confusion is "allow" is no guard.

The doctor's own iteration calls the first of those entry points:
`prompts/ci-doctor.md` §4 runs `ci-doctor/verify.ts` after the local gates and
reads exit 10 as a finding — the fix goes back to `implement`, or the case is
filed for the coders. The executor's entry point is reached through the same
brief, which states the guardrails the guard enforces.

`ciDoctor` is a validated key of `.ralph/config.json` ([Project config](#project-config)):
unknown keys are refused at both levels, every key is optional and falls back to
the harness's own default, and the whole block is refused unless the roster
names a `ci-doctor`. A project with no such loop that carries these rules has
configured nothing: every value here has a silent default, so the block would
look live while no loop of this project ever read it. `retry.perCandidate` and
`retry.perDay` may be lowered and never raised past 1 and 6: they bound what
the doctor spends on somebody else's CI. An empty `fixScope` or `neverTouch` is
refused rather than read as "no rules", because an empty list takes the
default, which is the whole scope.

The guard and the gate still READ the block leniently, each for its own reason:
`executor-guard/diff-guard.ts` is mounted into the sandbox and may import
nothing from the harness, and `ci-doctor/gate.ts` may be pointed at a project
whose config predates the key. Neither diagnoses a config it cannot parse —
`loop/preflight.ts` has already refused the start by then.

## Commands

```bash
~/ralph/start.sh                        # background, waits for eligible work
~/ralph/ralph-once.sh                   # one watched iteration
~/ralph/ralph.sh 5                      # bounded foreground run
RALPH_WAIT_FOR_WORK=60 RALPH_MAX_ITERATIONS=10 ~/ralph/start.sh
bun ~/ralph/frontier/next.ts -- --dry-run   # inspect independent ready groups
```

`start.sh` takes the iteration cap from the loop's role (`roles/roles.ts`'s
`maxIterations`): a coder stops after 50 iterations per launch; the triager,
reviewer, CI doctor, PR medic, clerk, verifier and sentinel run uncapped, since
the gate spawns nothing without work and each iteration has its own token cap.
`RALPH_MAX_ITERATIONS` overrides it for one launch, `0` meaning no cap.

`frontier/next.ts` runs the frontier from the harness's `origin/main`, not from
the checkout: each run fetches, asks git which commit `origin/main` is, and runs
that commit's code. The code itself is kept per commit in
`${XDG_CACHE_HOME:-~/.cache}/ralph/frontier/` (`frontier/kept-tree.ts`), about
2 MB each, and shared by every loop of the host, so git reads the ~60 modules
once per commit instead of on every poll. Every file is checked against its hash
before a run, and a damaged tree is rebuilt. A tree is removed when it was last
used over an hour ago and no running process names it, each time a new one is
built. When the folder cannot be written, or git fails half way through a build,
the run makes a temp copy instead, as every run once did. The folder is safe to
delete while no loop is polling.

Run bare, `frontier/next.ts` assigns every READY NOW ticket to the project's
owner, which is the operator's bulk claim. Inside a loop session (`RALPH_RUN_ID`
set, which `ralph.sh` exports) a run that is neither `--take-one` nor
`--dry-run` is read-only instead, as `--dry-run`, and says so on stderr: an
agent that ran it only to look once left every loop of a project waiting on
tickets the owner never took (#786). Loops claim through `--take-one`, and for
a coder the supervisor's gate is what runs it (#5): `ralph.sh` calls
`frontier/frontier-gate.ts --claim`, whose polls stay `--dry-run` and which claims a
frontier ticket with a real `--take-one`, under the run's lease, only at the
moment it reports it. Its line then ends `claim held by this loop`, and the
session resumes that claim instead of claiming; the supervisor learns it from
the outcome file's `claimed=yes` (#324) alone, never from the line. A lost race is a no-work poll,
so no session is spent on it. A hand-run `frontier/frontier-gate.ts --once` passes no
`--claim` and claims nothing; neither does a usage drain. When the gate could
not read the open PRs or the loop's claim list it does not claim either, and
the session claims as before. The
fence covers the iteration's own session; a delegated executor or an
`loop/inspect.sh` stage runs with a cleared environment that carries no
`RALPH_RUN_ID`, and is kept off the tracker by its rails instead.

A claiming gate that finds this loop's own `<loop>-wip` on an open ticket (a
restarted supervisor resuming its unfinished claim) re-leases it before
reporting it: `frontier/next.ts --recover <n>` writes a lease for the new run
under the claim lock, so the old run's lapsed lease does not read as an
abandoned claim another loop may take (#275). When another loop already holds
a live lease on the ticket (a pr-medic that adopted its PR, say), or the ticket
is closed or lost its label, the recovery refuses and writes nothing, leaving
the label for a hand-back to find. The gate logs `frontier-gate: gave up claim #<n> — <why>` and goes on
as if the label had not been there. A recovery run that fails or answers
unreadably, or takes longer than two minutes, keeps the claim, as before.
`ralph.sh` passes `--recover-own` to the coder's gate always, also during a
usage drain that withholds `--claim`, because re-leasing a claim the loop
already holds is not a new claim. A hand-run gate, with neither flag, writes
nothing and keeps every claim.

`start.sh` is idempotent within a worktree and survives terminal closure. Its
worktree-local lock (`.ralph/logs/supervisor.lock`), and a check that the pid in
`.ralph/logs/supervisor.pid` is not a live supervisor of this worktree, prevent
duplicate supervisors. Where a systemd user manager answers, it runs the
supervisor in a transient user scope of its own,
`ralph-loop-<project>-<loop>.scope` (`<project>` is `RALPH_PROJECT_ID`, which
the dashboard's start route sets, else the worktree directory's name), so
`systemctl --user status ralph-loop-<project>-<loop>.scope` shows it and a kill
of the dashboard's cgroup leaves it running. A scope still held by a dead
supervisor's children is stopped before the name is taken again. When another
worktree's live loop holds the name (two projects can each have a `rafa-loop`),
the loop runs as `ralph-loop-<project>-<loop>-<hash>.scope`, where `<hash>` is
the first 8 hex digits of the SHA-256 of the worktree's real path. It takes that
name too when a dead supervisor's children cannot be stopped in time. Every start
looks under both names for a live supervisor of its worktree first. Without
`systemd-run --user`, when it refuses, or when other worktrees hold both names,
it falls back to `nohup setsid`; `loop.stdout` says which path it took. A user
manager that gives no answer within 3 seconds, as after a boot on a loaded host,
does not hold up the start either: the loop is launched the same way. After a
stalled manager, or a `systemd-run` that refused or stalled, a background step
then moves the running loop into the `<hash>` scope (#1301). It waits up to 15
minutes for the manager to answer, and ends early when the manager refuses or the
loop ends. Until it has moved the loop, or if it cannot, the loop shares the
cgroup it was launched from, such as the dashboard's, and that cgroup's memory
limit. Memory that a process already had in use when it was moved stays counted
there until the process frees it or ends. Every question to systemd has a time limit, so a start fits the
dashboard's 30 second limit however many of them hang.
`RALPH_LOOP_SCOPE=off` forces the fallback (the test suite sets it). A reboot is covered by the dashboard's
reconciler, which restarts every loop that died without choosing to stop and,
since #6, every loop the shutdown itself stopped: a supervisor's trap records
the SIGTERM a reboot sends it and asks systemd whether the host is going down
(`stopReason.hostStopping`, #284). A SIGTERM recorded before the current boot
is restarted unless systemd said the host was running, which makes it a
`kill`: that stays stopped across a later reboot, as does a Stop now. A record
with no reading keeps the boot-time rule (`dashboard/README.md`, "A shutdown
is restarted at the next boot").

**The memory limit all loops share (#957).** Every scope sits in one systemd
user slice, `ralphloops.slice`, so when the loops together use too much they
slow each other down and not the whole host. `start.sh` sets the slice again at
every start, so a changed setting holds for all running loops from the next
start of any of them; a loop that was started before the slice existed joins it
only when it next starts. What it sets:

- `MemoryHigh`, 50% of RAM by default. Past it the loops slow down; nothing is
  killed for passing it, and no `MemoryMax` is set.
- `MemorySwapMax`, 25% of the host's swap by default, in bytes worked out from
  `SwapTotal` in `/proc/meminfo`. Without it the first limit would only push
  the loops into swap.
- A kill of last resort, so that loops stuck at the limit do not wait all night:
  when the slice has been under memory pressure above 80% for five minutes,
  `systemd-oomd` ends one loop's scope and the dashboard's reconciler starts
  that loop again. The five minutes need systemd 257; on an older one the kill
  is turned off for the slice. They are not guaranteed: Fedora's default for
  every user slice kills after 20 seconds and also covers the user manager
  above this slice, so when little else runs, `systemd-oomd` can still act
  after 20 seconds, and not always on a loop.

The two sizes are the host setting `loopMemory`, on the dashboard's
**Settings → General → Loop memory**, stored in
`~/.config/ralph/host-settings.json`: absent or `null` is the default, `"off"`
is no limit (the kill of last resort stays set), and
`{ "high": "60%", "swap": "8G" }` is a custom one. Sizes are whole numbers:
`high` is `10%` to `100%` or at least `4G`, `swap` is `0%` to `100%` or `0G`
and up. Anything else reads as the default.

```bash
bun ~/ralph/loop/loop-memory.ts    # the two sizes the next start will set
systemctl --user show ralphloops.slice -p MemoryHigh -p MemorySwapMax -p MemoryCurrent
cat "/sys/fs/cgroup$(systemctl --user show -p ControlGroup --value ralphloops.slice)/memory.pressure"
```

The loops are held at the limit when `MemoryCurrent` is near `MemoryHigh` and
the `full` line of `memory.pressure` stays well above 0.

**A new iteration waits while the loops are stalled on memory.** At the limit a
further session does no work of its own, it only slows the running ones. So
before the first turn of an iteration, `ralph.sh` reads `full avg60` of the
slice's `memory.pressure`: the share of the last minute in which every task in
it waited for memory. At 30% or more the loop says so, records `memory-wait`
and waits, looking again every 15 to 45 seconds, until the figure falls below
that or 15 minutes have passed; then the turn runs either way. A later turn of
an iteration and a resumed iteration never wait, and an operator's stop or pause
is answered during the wait. `RALPH_MEMORY_HOLD_SECONDS` (900; 0 turns it off),
`RALPH_MEMORY_HOLD_PERCENT` (30) and `RALPH_MEMORY_HOLD_POLL_SECONDS` (15) in the
loop's environment change it. A loop outside the slice never waits.

These do not count towards the limit: Docker containers (they belong to the
Docker daemon), Buildkite builds, eval runs (`evals/eval-runs.ts` gives each a
scope of its own), a loop that stayed on the `nohup setsid` fallback, and a `ralph.sh` run
by hand. Everything else a loop starts does.

A loop always starts, whatever fails here, and `loop.stdout` says what it got:
`memory limit not confirmed` when the slice could not be set (the loop still
runs in it), `moved the loop into` a scope after a fallback, `the loop runs in
cgroup` with its name when that move failed, and `no memory limit` when no user
manager could be asked. When `loop/loop-memory.ts` itself
fails or takes too long, an active slice keeps its limits and an inactive one
gets the defaults. All of
this adds at most 6 seconds to a start.

Waiting does not consume an iteration; the cap counts spawned turns. All loops
on a machine run the same `~/ralph/ralph.sh`; each is told apart by its working
directory.

**Holding at the gate.** A gated coder or triager loop does not respawn on a
verdict its iteration already refuted. When an iteration ends `ALL_BLOCKED` or
`COMPLETE` on a frontier ticket or a closable spec the gate named, the
supervisor records that verdict in `.ralph/logs/gate-verdict.json`
(`claims/gate-verdict-store.ts`), and the gate holds on it: it keeps polling, spawns
nothing, and logs each poll as `holding on an unchanged verdict`. The hold ends
when the verdict changes: another ticket or another kind is reported as work,
or a definite "nothing to do" (an empty or fully held frontier) releases it.
Unchanged means the same kind and ticket; a title edit or an `(open PRs
unreadable…)` note is still the same verdict. An undetermined or throttled poll
never releases a hold.

A hold has a budget, `RALPH_GATE_HOLD_BUDGET_HOURS` (default 48; a positive
whole number, or the supervisor refuses to start). Past it the supervisor
pushes one `gate-hold-exhausted` alert, and the loop reads `blocked` (needs
you) until the hold is released. It still spawns nothing.

Holds are bounded in sessions as well as in time. The record keeps one verdict
per loop, and the gate naming another ticket clears it, so two refuted tickets
taking turns at the head of the frontier would each hold afresh. The supervisor
therefore counts the holds taken since work last flowed (an iteration that
did work: not `ALL_BLOCKED`, `COMPLETE` or `RETRY_LATER`, nor one cut short by
a usage limit): the first two are free, and from the third on a hold still
takes but its refutation counts as a disagreement, logged as `<k> refuted
verdicts in a row with no work between`. Two counted disagreements stop the
loop with `gate-disagreement`, so alternating verdicts cost four sessions and
then stop for a human (#290), even with `RETRY_LATER` iterations between them.
The same verdict offered again while held, or returning a second time after a
release, counts at once. The count lives in the supervisor: only work flowing
or a restart starts it again, so clearing the record by hand (below) does not.

The record survives a supervisor restart, unlike `backoff.json`. To unstick a
held loop by hand:

```bash
cd <worktree> && bun ~/ralph/claims/gate-verdict-store.ts clear   # also: read, describe
```

A coder or triager loop no longer stops with `gate-disagreement` after two empty
iterations in a row, unless the bound above is reached, so the three pushes that
halt raised are rarer for those two roles, on purpose. Every other role
(ci-doctor, pr-medic, clerk, verifier, sentinel) keeps that halt.
It also remains the fallback for a coder or triager when the record cannot be
written, or when the gate offers the held verdict again (the hold did not
take). An ungated `ralph.sh N` still stops on `ALL_BLOCKED`, and `--once` is
unchanged.

An iteration blocked only on something external (a CI or deploy provider
outage, blocked deployments) ends `<ralph>RETRY_LATER</ralph>`, and one that
leaves its shepherd PR exactly as it found it is treated the same way. The
supervisor then backs off with no model turn: `RALPH_BACKOFF_BASE_SECONDS`
(300), doubling to `RALPH_BACKOFF_MAX_SECONDS` (3600), polling the PR every
`RALPH_BACKOFF_POLL_SECONDS` (60) so a change wakes it early. Once a streak has
waited `RALPH_BACKOFF_BUDGET_SECONDS` (21600) it stops as blocked for a human,
except a pr-medic, which puts the pull request down and goes on (see
[the pr-medic's section](#a-spent-backoff-ends-the-case-not-the-loop)).
A restart clears the backoff. See `loop/backoff.ts`.

A coder that stops this way on a ticket with no pull request also changes the
ticket's `<loop>-wip` to `<loop>-blocked` (`claims/block-spent-ticket.ts`,
#1413). Without that the ticket stays `ready-for-agent`, and once the stopped
loop's lease lapses the next coder claims it and waits just as long.
**Restarting the loop does not give the ticket back: remove `<loop>-blocked`, or
let the triager's Rescue change the ticket.** The supervisor's log says the same.

- The ticket is the one the run held a lease on at every settle of the streak. A
  streak that saw two tickets, or a settle with no lease, names none; a settle
  that could not read the leases changes nothing.
- The label is left as it was when the wait was on a pull request or on a CI step
  (a `ci:` blocker), when the ticket is closed, no longer this loop's or has an
  open pull request, and when any of that cannot be read. The log says which.
- The stop itself does not change. The script runs after the stop is recorded,
  and is ended after `RALPH_SPENT_TICKET_TIMEOUT` seconds (180).
- When no alert has said on the ticket why it is blocked (another loop escalated
  the shared blocker, or the alert's comment did not land), the script first
  comments `blocked:` and what the loop waited on. Rescue needs a reason there.
- The ticket's phase notes are dropped with the claim, so whoever gets it back
  starts from the top.

A coder does not wait out that backoff when the end of the wait is something a
probe can see. Once the backoff is armed the supervisor runs
`claims/park-blocked-pr.ts`, which parks the PR's ticket if the PR carries
`hold`, or if the blocker's `clearedBy` names an issue or PR that is open. The
PR becomes a draft, the checkout leaves its branch, the claim becomes
`<loop>-blocked`, and the loop asks the gate for other work. The open PR still
keeps other loops off the ticket and its staffing group. The park sweep wakes
the ticket when `hold` comes off or the reference closes: it readies the PR and
drops the label, and the loop shepherds it before any new work.

- `hold` is a person's stop. The harness never adds or removes it, a park on it
  has no budget, and a PR closed while held stays parked until a person takes
  the `-blocked` label off.
- With `migrationsDir` set, the PRs that add a migration go one at a time
  (`claims/migration-lane.ts`): one labelled `migration-applied` first, then the
  lowest number needed, then the lowest PR number. A PR whose wait has ended
  while another's migration goes first is parked again on that
  (`migration-lane`) rather than woken to take a number that is about to go. A
  PR on `hold`, a draft untouched for 48 hours or a ready PR untouched for 7
  days holds nobody back unless it is `migration-applied`; if GitHub cannot be
  read, the PR wakes as before.
- One loop carries at most three parked PRs (`MAX_PARKED_PRS`). Past that, and
  whenever anything is unsure (an unreadable PR, unpushed commits, an assigned
  ticket, a blocker with no reference), it backs off as above.
- A park past its 48 hours pages once and still wakes when its condition holds.

When two or more loops back off on one shared blocker (a `ci:<check>:<step>` or
`ref:<owner/repo#n>` key, escalated once on the host's blocker store), the wait
is shared: the interval holds at the ceiling, the budget runs from the
blocker's first sighting rather than per loop, and the first loop to see it
clear (the key's check passing on its PR, when that loop saw it fail there; or
on a new base head, when the episode began red there; or the named PR or issue
closing) clears it for every waiter. A step that fails only in the merge
queue's builds leaves every PR green, so a PR that was never seen red proves
nothing about it. Only the check is compared, not the step: a PR seen red on
another step of the same check still counts when it turns green. A
shared episode that never clears still stops every loop but a pr-medic, and only
the first records `backoff-exhausted`; the rest record
`backoff-exhausted-shared`, which pushes no second blocked notification. A
pr-medic puts its pull request down instead. If it is the first, its alert
carries the escalation and names every waiting loop. A medic whose next pull
request waits on that same spent blocker waits its own full budget there, and
still wakes when the blocker clears.

A turn the account's usage limit rejected (the stream's `rate_limit_event`
with `status: rejected`, rendered `rate limit: rejected — five_hour`) ends at
once with no sigil. That is a wait, not a failure: the supervisor skips the
sigil recovery, keeps the claim, and waits with no model until the reset the
event names (`resetsAt`, else the "resets 10:30pm (<zone>)" text, else
`RALPH_USAGE_WAIT_DEFAULT_SECONDS`, 1800), plus `RALPH_USAGE_RESET_MARGIN_SECONDS`
(120), never longer than the limit's window and never shorter than
`RALPH_USAGE_MIN_WAIT_SECONDS` (60), so a retry is never back to back. The
dashboard shows the loop as parked on `usage-wait`; Stop now and pause still
reach it. The wait lives in `.ralph/logs/usage-wait.json` and survives a
restart, which would only hit the same limit (delete the file to retry now); it
does not spend the iteration cap. Only the Claude runner reports a limit this
way: the Codex orchestrator emits no `rate_limit_event`, so it stops as before.
See `usage/usage-limit.ts`.

The account's limit only rejects at 100%, by which time the loops have spent
the week you meant to keep for yourself. A **plan usage stop** draws the line
earlier, in `.ralph/config.json`:

```json
"usageStop": { "percent": 80, "window": "seven_day", "hardPercent": 95 }
```

`window` is `seven_day` (the default) or `five_hour`; `hardPercent` defaults to
95, never below `percent`. A `loops` entry may carry its own
(`{ "name": "tria", "role": "triager", "usageStop": { "percent": 95 } }`) or
`"usageStop": null` to exempt that loop. Because utilisation belongs to the
account, different thresholds are priority tiers: a loop stopped at 60% leaves
the rest of the plan to the ones that stop at 90%. Without the key nothing
changes.

At `percent` the loop **drains**: it takes no new ticket and spawns only on
work it already holds (a PR of its own to shepherd, its unfinished claim, local
recovery work), which the gate marks `held=yes` in its outcome file. Once nothing held is left, or at `hardPercent`, it **parks**:
no model, claim kept, until the window resets plus
`RALPH_USAGE_RESET_MARGIN_SECONDS`. Roles other than the coder have no held
work to drain, so for them the stop parks straight away. The reading is the
loop's own newest `rate_limit_event` for the window (events name no account,
and loops on one host may run on different ones), so a loop learns it crossed
the line only by spending, and may pass it by one iteration; it never aborts a
turn. No reading, a reading from a window that has since reset, or a check
that cannot run all mean "run". The dashboard shows the park as `usage-stop`
(blocked) and the drain as `usage-drain`; a park pages once (`usage-stop`
notification, never a ticket comment).

The committed value is read once at startup, so the live knob is a host-local
override in git's common directory (`ralph-usage-stop.json`), re-read at every
checkpoint (`RALPH_USAGE_STOP_RECHECK_SECONDS`, 300, while parked):

```bash
bun ~/ralph/usage/usage-stop.ts show  --loop rafa                 # rule, source, reading, verdict
bun ~/ralph/usage/usage-stop.ts show  [--json]                    # every roster loop, each from its own worktree;
                                                            # a worktree naming no roster loop is listed, not credited
bun ~/ralph/usage/usage-stop.ts set   --loop rafa --percent 90    # or --loop '*' for the project
bun ~/ralph/usage/usage-stop.ts set   --loop doc --off            # no stop, whatever the config says
bun ~/ralph/usage/usage-stop.ts clear --loop rafa                 # back to the committed config
bun ~/ralph/usage/usage-stop.ts waive --loop rafa                 # run past it until the window resets
```

The override wins over the config, the loop's entry over the project's (`*`).
Run it from the loop's worktree. The roster `show` gives each reading's age;
a `run` drawn from one older than an hour reads `unknown (stale reading)`,
since an idle loop's last number is not today's. A park or drain on an old
reading stands: usage only rises until the window resets. See `usage/usage-stop.ts`.

Settings that belong to the host rather than to one project live on the
dashboard's global **Settings** page (`/settings`, in the sidebar footer;
the per-project page is **Project settings**). Today that is the **Time
zone** the dashboard shows times in, Automatic (each viewer's browser zone)
or a named IANA zone, and the **Loop memory** limit ("The memory limit all
loops share" above). They are stored once per host in
`~/.config/ralph/host-settings.json` (`$XDG_CONFIG_HOME/ralph/` when that is
set) as `{ "version": 1, "timeZone": "America/Santiago", "loopMemory": null }`,
where `null` is Automatic and the default limit; a missing or corrupt file, or
a bad value, reads the same. Every browser and
the remote page read the same value; only the local page writes it. See
`dashboard/README.md`, "Host settings".

A host may have **more than one Claude account** logged in, each in its own
config directory. The dashboard does all of this: **Project settings →
Claude accounts** lists the accounts it finds in `~/.claude` and `~/.claude-*` (with
the address each is logged in as) to register with one click, adds a new one,
shows which are out of usage until when, and has two dropdowns per row — the
project and each agent — for the account it runs on and what happens when that
account is out of usage. Those choices are this host's override
(`<git-common-dir>/ralph-claude-accounts.json`), read before the committed
config and picked up at each agent's next iteration: no commit, no restart.
Logging an account in is the one step left to a terminal
(`CLAUDE_CONFIG_DIR=<dir> claude`, then `/login`); the page shows the command.

By hand, register them once, by a name of your choosing, in
`~/.config/ralph/claude-accounts.json` (host-only, never committed), and log
each one in:

```bash
bun ~/ralph/runners/claude-account.ts add --name personal --dir ~/.claude
bun ~/ralph/runners/claude-account.ts add --name work     --dir ~/.claude-work
CLAUDE_CONFIG_DIR=~/.claude-work claude          # then /login, once per account
bun ~/ralph/runners/claude-account.ts login --account work  # or: open that in a new terminal window
bun ~/ralph/runners/claude-account.ts list               # logged in? at its limit until when?
```

A project then says which accounts its loops run on, and what a loop does
when the one it runs on spends its usage limit, in `.ralph/config.json`:

```json
"claudeAccounts": { "use": ["work", "personal"], "onLimit": "next" }
```

| `onLimit` | When the account hits its limit |
| --- | --- |
| `wait` (default) | wait for that account's reset, as above; only the first account in `use` runs |
| `next` | move to the next account in `use` that is not at its limit, at once; wait for the earliest reset only when every one is; go back to the first as soon as it resets |
| `stop` | stop the loop as blocked (`usage-limit-stop`), claim kept, for you to restart |

A `loops` entry may carry its own
(`{ "name": "tria", "role": "triager", "claudeAccounts": { "use": ["personal"] } }`),
or `"claudeAccounts": null` to run on the environment's account. The choice is
made between iterations, never inside one, and applies to everything the
iteration runs (orchestrator, executors, inspector) through `CLAUDE_CONFIG_DIR`.
The loop that hits a limit marks the account (`<configDir>/.ralph-limit.json`),
so every other loop on that account, in any project on the host, moves or waits
at its next checkpoint instead of spending a turn to find out; an account
router's `.router-full-until` counts the same. `runners/claude-account.ts clear
--account <name>` forgets a mark, and `show --loop <name>` prints a loop's rule
and choice. `assign --target <loop|*> --use a,b --on-limit next` (or `--env`)
and `unassign --target <loop|*>`, run from the project's checkout, write and
drop the host override the dashboard writes. Without the key, an account name the host does not register, or
any read that fails, the loop runs on the account its environment gives it,
exactly as before. The plan usage stop above reads the loop's newest
`rate_limit_event`, which after a switch is the new account's. See
`runners/claude-account.ts`.

The one block time will not clear by itself is a project host fence that
refuses a heavy local command while CI is busy, when a hard acceptance
criterion needs that command's output and no CI job produces it (loggd #1604:
a bundle measurement from two production builds). The loops are what keep the
host busy, so the session asks the supervisors for a quiet window instead: it
writes `.ralph/logs/host-lease-request.json` and ends
`<ralph>AWAIT_HOST <n></ralph>`. `claims/host-lease.ts` queues the request FIFO; at the
head it holds every other loop of the project before its next model turn,
waits until none is inside one and no required check is pending on any open PR
or the base branch, grants the host for `RALPH_HOST_LEASE_SECONDS` (3600), and
the same session resumes with the answer. The lease is released when that turn
ends. It is narrow on purpose: one request per iteration, only for the claimed
ticket, `RALPH_HOST_LEASE_PER_TICKET` (2) grants and
`RALPH_HOST_LEASE_ASKS_PER_TICKET` (3) asks per ticket ever, one grant per loop
every `RALPH_HOST_LEASE_LOOP_COOLDOWN_SECONDS` (21600),
`RALPH_HOST_LEASE_SPACING_SECONDS` (1800) between leases, a queue of
`RALPH_HOST_LEASE_QUEUE_MAX` (2), and bounded waits
(`RALPH_HOST_LEASE_DRAIN_SECONDS` 5400, `RALPH_HOST_LEASE_QUEUE_SECONDS`
10800). The wait for other loops' turns has a shorter limit of its own,
`RALPH_HOST_LEASE_TURN_DRAIN_SECONDS` (1200, counted from the start of the
drain), because every other loop is held meanwhile and a turn that outlasts it
is unusual (#650). When it passes, the request yields: the held loops go, and
it goes to the back of the queue and waits one
`RALPH_HOST_LEASE_SPACING_SECONDS` before it drains again, with the requests
behind it free to go first. That costs the ticket no ask, and the queue limit,
counted from the first request, still ends it. A value above
`RALPH_HOST_LEASE_DRAIN_SECONDS` never applies: the drain ends first. A refusal
or a timeout sends the ticket down the ordinary blocked path.
A loop held before its next turn looks at its control inbox every control-poll
slice and hands an operator command back to the supervisor's checkpoint, so a
Stop sent to a loop parked behind a sibling's lease is read within a slice
rather than after the lease.
`bun ~/ralph/claims/host-lease.ts status` shows the holder and the queue of
each kind of lease.

Not all of that work needs a quiet host. A request's optional `needs` field
says which kind of lease it asks for (#651); any other value is refused:

| `needs` | Ask for it when | What it does |
| --- | --- | --- |
| `quiet-host` (default) | other load would change the result, or the project's rules forbid the command while CI is busy | everything described here: holds the other loops, pauses the CI agents, waits for CI |
| `device` | the work drives an emulator or a phone the loops share, such as screenshots or a recording | keeps other loops off the device, and nothing else |

A `device` lease holds no loop, pauses no agent and reads no CI. It has its own
queue and its own counts per ticket, under the same `PER_TICKET`,
`ASKS_PER_TICKET`, `QUEUE_MAX`, `QUEUE_SECONDS` and `RALPH_HOST_LEASE_SECONDS`
limits, with no spacing and no cooldown. It waits while a `quiet-host` lease is
granted. One that is only draining does not hold it: the `device` turn goes
ahead, and the drain waits for it like any other turn, and so may yield to it.
It is released when its turn ends and pruned with its supervisor. The project's
own host rules still win: if they forbid an emulator while CI runs, a `device`
lease does not lift that, and the resumed session is told so.

Holding the loops is not always enough to quiet the host. On 2026-12-01 a
loggd lease drained for the full 5400 s because Mergify's merge queue kept
batching PRs that were approved before the drain began, and every batch and
every merge to the base started another ~45 min build (fresnel #90). Nothing a
loop does starts those builds. A project whose CI runs on Buildkite agents on
this host can therefore name them in `.ralph/config.json`:

```json
"hostLease": { "buildkite": { "org": "<buildkite-org>", "queues": ["<agent-queue>"] } }
```

With that and `RALPH_HOST_LEASE_BUILDKITE_TOKEN` in the secrets scope (see
"The third token: the host lease's agent pause" below), a lease that starts
draining first waits until no other loop is inside a turn, with the agents
still taking jobs, since it cannot be granted before that and an earlier pause
only leaves CI idle (#649). Next it waits while a merge-queue build is
unfinished (#660). Paused agents cannot start that build's remaining jobs, but
Mergify's `checks_timeout` keeps counting, and the pull request would leave the
queue though nothing failed. The lease reads this from GitHub: an open pull
request on a `mergify/merge-queue/` branch with a required check that is
pending or has not reported. After such a build it wants two clear reads in a
row (`RALPH_HOST_LEASE_IDLE_READS`), because the queue opens its next batch some
seconds later. When GitHub cannot be read three times in a row, the lease goes
on to the pause as if there were no build. Builds of ordinary pull requests are not waited for.
There is also no wait when every agent is already paused, because the build
could not run anyway. A queue that never empties ends in a drain timeout with
nothing paused. The lease then pauses every connected agent tagged
`queue=<one of queues>` (`claims/buildkite-fence.ts`), and waits for those
agents to finish their running jobs, read twice in a row, instead of waiting
for the checks: new builds queue up in Buildkite with their checks pending, and
they run once the agents resume. A job an agent picked up just before the last
turn ended is waited for too. `RALPH_HOST_LEASE_DRAIN_SECONDS` covers all
three waits together (turns, merge queue, running jobs), and
`RALPH_HOST_LEASE_TURN_DRAIN_SECONDS` ends the first one sooner. A drain that
ends during either of the first two has paused nothing.
`release`, a drain timeout or an error resumes only the
agents this lease paused; an agent someone else had paused stays paused.
A lease cleared as lapsed (a grant that ran out before its turn ended, or a
wait that woke past its drain deadline) keeps the agents it paused in the
store (`orphanFences`) for its own `release`, or its wait's exit, to resume
(#285); a later lease that finds any of them still paused takes them over and
resumes them when it ends. A stopped supervisor's, and any past their pause's own timeout, are dropped and left to Buildkite.
Each pause carries a Buildkite-side timeout of the drain plus the grant plus
an hour, so a supervisor that dies mid-lease cannot leave CI paused for longer
than that. If the pause does not take on every agent (no agent on the queues,
a refused token, Buildkite unreachable), the lease undoes it, logs why, and
drains on the checks as before. Only the project's own queues are paused;
other projects' agents on the same host keep running.

All loops share one GitHub account, so the frontier keeps its request count
flat: open issues arrive with their blockers in one paged GraphQL query, and
the per-ticket reads that remain run `RALPH_FRONTIER_CONCURRENCY` (2) at a
time. A throttled read (GitHub's secondary limit, or a spent hourly quota)
waits out `Retry-After` or backs off with jitter for up to
`RALPH_FRONTIER_RATE_LIMIT_BUDGET_SECONDS` (120), then `--take-one` answers
`rateLimited: true` and exits 75. The iteration ends `RETRY_LATER` on it; the
gate logs "GitHub rate-limited the frontier read" and waits its poll interval,
doubling per throttled poll up to `RALPH_GATE_RATE_LIMIT_MAX_SECONDS` (1800),
with ±25% jitter. See `frontier/github-rate-limit.ts`.

Any other failed read ends the gate's waiting line with its reason (#633), for
example `neither probe could be read: error connecting to api.github.com`: the
last useful line `gh` printed, or the `error` the frontier's JSON carries. It is
one line of at most 240 characters with secrets redacted, and when both probes
failed one reason is shown, the pull request list's first. Every read has a time
limit (`loop/probe-run.ts`), since Stop and Pause wait for a poll to end: 60
seconds for `gh`, `git` and a Linear or Jira read, two minutes to re-lease a
claim, and for the frontier's own runs the rate-limit budget above plus the
minute they may wait for the claim lock plus five minutes. A read that reaches
its limit counts as one that could not be read (`gh timed out after 60s`). When
the claim run itself fails, the gate logs why and the session claims instead; if
the run was cut off after it took the ticket, that session finds `<loop>-wip` on
it and resumes it as this loop's own claim.

Every other `gh` call of the harness but the start-up check's runs through
`tracker/command.ts`, which gives it a limit (#1250, #1253): two minutes unless
the caller asks for another, such as five before a pr-medic's push, and four for the two
reads that page a whole backlog (all closed issues, and a capped project's open
pull requests). At the limit the command gets SIGTERM and, five seconds later,
SIGKILL; a caller that cannot wait for it sends SIGKILL at once. In a loop's log
such a call reads like this, with the call named by its first words:

```text
gh issue view failed: timed out after 120s; if it was a write, it may have landed
gh issue comment failed: timed out after 120s; if it was a write, it may have landed; looked again and did not find it
gh pr create failed: timed out after 60s; if it was a write, it may have landed; it could not be read back
```

The first is a call nothing looked for: a read, or most writes that only set a
state, such as a label that is added. It is never read as a throttle. No run sends it again by itself
but `claims/park-blocked-pr.ts`, which sets a pull request to draft or ready once
more, because setting a state twice is harmless (#1252).
A write that would make a second thing is looked for once: a comment, a new
ticket that carries a marker, a revert's pull request, by its branch, the
revert's merge and a merge-queue entry. So is a label taken off by itself
through the tracker (not the one a claim or a hand-off changes), and so is every write of the triager's
apply, labels and closes included. An alert's comment is not looked for: the
record says `ambiguous`, and it is not sent again. Found, the write counts as made and the log says nothing of the
timeout. Otherwise the message ends as in the second line (the look did not
find it) or the third (the look failed too), and the write is not sent again
in that run: check on GitHub before you send it by hand (#1251, #1253). After a
merge the verifier could not confirm, it alerts a person at once, and its watch
stays open and follows the pull request. A reply to a review
thread is looked for the same way by `review-threads.ts reply`, the command its
list prints under each thread: it posts with a limit of 45 seconds and looks with
one of 20, also after a 5xx or a dropped connection, since GitHub may have stored
the reply first. It exits 0 when the reply is there, and 6 when it cannot tell,
in which case the reply must not be sent again (#1252).
A claim that ends this way also ends the look for a ticket, so a loop does not
take a second one. Other calls keep their own limits: the reads of checks (30
seconds), of Actions logs (two minutes) and of the host lease (one minute) get
SIGKILL at once, and the verifier's, the sentinel's and the reviewer's gates
end a call after one minute the way described above.

`review/review-threads.ts`, the merge step's read of a pull request's review
threads, waits on the same policy for at most 60 seconds (its `reply`, 40) and
then exits 75.
When GitHub's answer says the hourly quota is spent and when it resets, the
message names both, the reset as a UTC time taken from GitHub's own header.
Any other throttle (a secondary limit, or an answer without those headers)
exits 75 with no reset time. The reset is when that one quota window ends, not
a promise about the next read: on 2026-12-23 one user's GraphQL reads came from
two quota windows in turn (2926 points used, reset 18:17Z; 233 used, reset
18:39Z), so a spent window does not mean the next read is refused (#939).

**A reserve for the work that ships** (#1003). When fewer than 1,000 GraphQL
points are left in any quota window that has not reset, the coder's and the
triager's gates stop asking the frontier for new work and wait their usual
interval: `GitHub quota low — not looking for new work until <reset, UTC>`.
A loop still picks up its own pull request, its own claim and its unpushed
work, and the merge steps and the CI wait go on as before.

- `frontier/github-quota.ts` keeps the host's one record,
  `$XDG_STATE_HOME/ralph/github-quota.json` (default `~/.local/state/…`), with
  one entry per window. The whole host asks GitHub at most once a minute, for
  one point. `bun frontier/github-quota.ts --json` prints
  `{"low":…,"resetAt":…}` and always exits 0.
- After 60 minutes of standing down a loop asks the frontier once anyway, and
  the 60 minutes start again. When each loop started is in
  `quota-stand-down.json`, in the same directory.
- Only projects whose tickets are GitHub issues stand down, and `--once` never
  does. An answer from the shared reading below costs no points, so it is given
  while the quota is low too. A quota or a start that cannot be read or written means no stand-down.
- A stand-down is no failed read for the `gate-blind` alert, but it does not end
  a count that has begun, and a pull request or claim list that could not be
  read in the same poll counts as ever. It keeps an active hold, and gives the
  loop turn (#920) back when nothing is begun here. A poll that was offered a
  ticket and only waited for the turn asks again at the next one.
- The dashboard asks the same command and refreshes its GitHub lists less often
  while it says low (#1074; the times are in `dashboard/README.md`).
- The 1,000 points and the 60 minutes are constants, not settings.

The closed issues (the census that resolves a parent spec's children and
whether a blocker is closed) are cached in
`<git-common-dir>/ralph-closed-census.json`, one file every worktree and loop
of the project shares (#115). A warm read asks GitHub's REST issue listing
(not search, whose index lags a close) only for the issues updated since the
last sync, minus a ten-minute margin, merges the ones closed or edited and
drops the ones reopened; the full 1000-issue read took 8.7 s of
a 9.7 s frontier read on a large repo, and `--take-one` reads this census too.
The listing is read a page at a time and stops at the bound rather than
reading every page first. The cache is scoped to the repository: an unpinned
read under another `GH_REPO` reads in full. A missing, unreadable or
malformed cache (a delta row whose state is neither open nor closed
included), a failed delta, a delta that reaches the 1000-row bound, a reopen that leaves a full census one short, a
timestamp from the future, or a last full read six hours old all fall back to the
full read and rewrite the file (write-then-rename, so concurrent loops never
leave a torn one). Deleting the file is always safe. Linear and Jira projects
read their closed issues as before. See `tracker/closed-census.ts`.

**Waiting loops share one reading of the backlog** (`frontier/shared-backlog.ts`).
From its second poll on, a waiting coder or triager first asks GitHub what
changed last: the five most recently updated issues and pull requests, one REST
call and no GraphQL points. If a loop of the same project on this host has read
the backlog since that change, its reading answers, and the 7 or so points of a
poll are not spent.

- A shared reading can only say that there is nothing to do. Whatever else it
  shows (a ticket, the loop's own pull request or claim, a doubt) is asked again
  live, and a claim always reads live. The first poll after an iteration, `--once`
  and a loop that holds a verdict (#771) read live too.
- A new ticket, a label, an edit, a comment, a close or a merge is seen by the next poll,
  as before. GitHub does not stamp a blocker link that is added or removed, a
  blocker closed in another repository, or a deleted issue: those can stay
  unseen for up to 10 minutes, and the loop's poll after that.
- The reading is `<git-common-dir>/ralph-shared-backlog.<key>.json`. The key
  covers the repository, the GitHub account and the harness code, so loops that
  differ in one never share. There is no lock: loops that find it out of date
  together each read for themselves. Missing, damaged, too old or not writable,
  it means a live read. Deleting it is always safe.
- Nothing is kept within 10 seconds of a change, so that GitHub's servers agree
  on it first. A backlog that changes every half minute gains nothing.
- Loops that share wait their poll interval give or take a tenth, so
  that they do not drift onto the same moment and race for a ticket.
- Linear and Jira projects, and a project of several repositories, read as before.
- The dashboard's backlog page uses and makes the same reading. It asks what
  changed last with `bun frontier/backlog-mark.ts`, which prints `{ mark, settled,
  order }`, or `null` when GitHub did not say. It only draws what it gets, so it
  does not ask again live.

The open issues are read newest first and stop at 500 (`OPEN_ISSUE_CENSUS_LIMIT`
in `tracker/github.ts`). When more remain, the frontier prints `warning: the
open-issue census hit its 500-issue bound` on stderr, and a `## Blocked by` ref
older than every issue the census holds, found in neither census and not an open
PR, counts as an open blocker rather than as resolved (#286): it may be an old
open issue past the cut. A newer unseen ref still gates nothing, as before.
Linear and Jira reads stop at 500 open issues too, and a cut one is treated the
same way (#612).

**Blockers in another repository** (#577). On GitHub, a `## Blocked by` entry
naming another repository's issue, as `owner/repo#n` or as a full
`https://github.com/owner/repo/issues/n` URL, is a foreign blocker; a URL of the
project's own repository is a local edge, like `#n`. A native dependency on
another repository's issue is one too: the census reads each blocker's
repository (`repository_url` in the REST fallback) and never reads it as the
local issue with the same number. Every foreign prose ref of one frontier pass
is read in a single batched GraphQL request (`Tracker.foreignIssueStates`, one
alias per ref; a pass with none makes no read). A ref may name an issue or a
pull request, and a merged pull request reads closed. Each is `open`, `closed`, or
`unreadable` with a reason: `not found or no access` (GitHub answers NOT_FOUND
for both) or `read failed`. An error on one alias marks only that ref. A ticket
is blocked while any foreign blocker is open or unreadable, so it is never
offered nor counted as in flight, and it is listed under Blocked with the ref.
The JSON report carries `foreignBlockers: {reference, state, reason?}[]` on
every ticket that has any. If the whole read fails (a throttle, the transport),
every foreign ref is `read failed`, the census still completes, and stderr says
so. Under `## Parent` and the plan's fences another repository's ref is still
dropped, and a Linear or Jira project still drops another team's or project's
key.

An iteration yields at each boundary between its five phases (select,
implement, verify, review, finish): it writes a handoff note
(`.ralph/logs/phase-<n>-<phase>.md`) and ends with
`<ralph>PHASE <next> <n></ralph>`. The supervisor records the phase in the
loop state, appends the finished one to `.ralph/logs/phases/<n>.jsonl`, and
resumes the same session. `RALPH_PHASE_YIELDS` (12) bounds the boundaries one
iteration may take. See `loop/phase.ts`.

How a session ended is read in one place (#1263). After each turn the
supervisor runs `loop/phase.ts ending --final <file> --sigils "<the role's>"`
on the session's final message, and everything that depends on the ending uses
that one answer: the recovery of a missing sigil, the waits on a host and on a
pull request, the phase boundary, the backoff, the stops and the speed ledger.
The answer is one `key=value` per line:

```
version=1
kind=<stop | host | await | phase | none>
sigil=<the ending that decided>        empty for none
ticket=<n>                             host; phase, when it names one
pr=<n>  mode=<ci | merge>              await
next=<phase>                           phase
last=<name>                            the last ending named in the text, whatever the role; only the speed ledger uses it
end
```

(one field per line, all of them always there; the table only groups them).
When a message carries several endings, a stop sigil wins, then `AWAIT_HOST`,
`AWAIT_PR` and `PHASE`; among the stops `NEEDS_TRIAGE`, `RETRY_LATER`,
`COMPLETE`, `ALL_BLOCKED`, `DONE`. An ending the role may not use is ignored.
A running supervisor is often older than the command on disk, so fields may
only be added; a change of meaning needs a new version.

The supervisor has no other way to read a message (#1264). When the command
gives no usable answer (it failed or took over 60 seconds, its answer was cut
off, it was of another version, or it named no ending this loop can use), the
supervisor log says `ending: loop/phase.ts gave no usable answer (<reason>)`
and the command is asked again, with growing pauses, until about a minute after
its first failure (`RALPH_ENDING_RETRY_SECONDS`, 60). An answer in that time and
the iteration goes on as usual. Without one the run stops as failed. The stop is
recorded as `no-sigil`, so the reconciler starts the loop again as it does
after a missing sigil, and its reason names `loop/phase.ts ending`. The claim,
the branch and the phase ledger are kept, and no recovery turn is spent, because
the session may have ended properly. The speed ledger names such an iteration's
ending `unread`. A turn the usage limit rejected waits for the reset as always,
readable or not. To repair the reader, run the command by hand on the turn's
`.ralph/logs/iter-*.final.txt`: the fault is in the harness checkout.

At every boundary but `select → finish` (the shepherd path, which runs on a
closed ticket by design), a coder's supervisor first reads the
ticket's state (`tracker/tracker.ts view --json`, bounded by
`RALPH_RECOVERY_PROBE_TIMEOUT`). When it was closed outside the loops — a PR
merged by hand while the loop worked on it — the session does not go on into
the next phase: it is resumed once with a wrap-up that commits unpushed,
comments, drops the `-wip`, detaches and ends `DONE`, and the ticket's claim
lease is released. A read that fails or says anything but `closed` changes
nothing. No other role is probed: the pr-medic's phase number is a pull request's,
and a ci-doctor case has its own store to settle.

A pause or stop sent with `"scope": "phase"` (the dashboard's "After this phase" under Pause's and Stop's chevrons)
takes effect at the next phase boundary rather than the next iteration, which
stays the default. A pause holds the loop there with the session intact —
no model runs and no tokens are spent while held, and the claim lease keeps
renewing — and resume continues the same session into the next phase. A stop
there ends the iteration with the claim kept and records the phase it stopped
before. See `loop/controls.ts`.

While a loop is held at a phase boundary, `retry-phase` (the dashboard's
"Retry <phase>") runs the phase that just finished again, in a fresh session
whose prompt is the previous phase's handoff note plus that phase's sections of
`prompt.md` (`prompts/phase-prompt.ts`, which also builds the PR-wait and budget
sessions). It is refused, with the reason, anywhere else. The retry spends
from the iteration's token cap like any other session; its ledger line is the
next `attempt` of the phase and supersedes the earlier one without removing it.

Before any PR wait starts, `ci/await-pr-check.ts` judges the number in
`AWAIT_PR <n>` (#807: a session waited on its issue, 2694, read off its branch
name, while its PR was 2768). When gh says `<n>` is no pull request at all, no
wait starts: the SAME session is resumed with the branch's open PR (or, with
none open, a request to open one) and a `pr-sigil-refused` event is recorded.
A real PR is never refused for belonging to another branch, since a session may
shepherd a queued PR from a checkout still on a different one.
`RALPH_AWAIT_PR_REFUSALS` (default 2) bounds the refusals per iteration; past
it, or whenever the check cannot judge (gh down), the wait starts as asked.

A gate before a named phase (`{"command": "arm-gate", "phase": "finish"}`, or
a pill in the dashboard's "Ask me before" row) holds the loop for approval every time an
iteration reaches that phase; a gate before `select` asks at the top of each
iteration. It stays armed across iterations and supervisor restarts, in
`.ralph/logs/controls.json`, until `disarm-gate` names the same phase. The hold
is an ordinary approval: `approve` continues the same session into the phase,
and `deny` ends the iteration there with the claim kept and the stop recorded,
as a phase stop does. With no gate armed, nothing changes.

An iteration cut off between phases (a phase stop, a gate deny, Stop now, a
crash, a restart) is resumed from the phase after the last one it finished. Each ledger
line records the branch and head the phase finished on. When the next
iteration resumes this loop's claim, or the ticket Stop now interrupted,
`prompts/phase-prompt.ts resume` checks the ledger against the worktree: same branch,
the head still in its history, the handoff note on disk. If it agrees, the
iteration starts a fresh session at the next phase, and the dashboard shows
"resuming at `<phase>`". That session enters its phase across the phase's
boundary, so a phase pause or stop, an armed gate or `retry-phase` still
applies there: a gate denied before `finish` is asked again, not skipped. A missing, stale or mismatched ledger falls back to
the whole prompt and §1's claim recovery, and the supervisor log and the
iteration's record say why. DONE, `release` and `abandon` clear the ticket's
ledger and notes.

`RALPH_PROJECT` may be exported to point a command at a project other than the
current directory's; the supervisor exports it (and `RALPH_HOME`) to every child.

### Marking a hand-applied migration

A coder may not apply a migration. When its diff carries one it parks the
work as a draft pull request and blocks the ticket with a comment that starts
`needs-migration:` (`prompt.md` §6), naming the PR and the migration file. That
comment ends with the command to run once the SQL is applied to production by
hand, with the paths already filled in:

```bash
cd /path/to/project-worktree && bun /path/to/ralph/loop/migration-applied.ts 1242
```

Run it from the project's worktree, since it reads the project's tracker and
GitHub repository from there. It reads the ticket's newest block record and
refuses, writing nothing, unless that record is a `needs-migration` block that
names a PR. Otherwise it writes four things, in this order:

1. a comment on the ticket that the migration was applied, carrying a marker;
2. removal of every `*-blocked` label the ticket carries (its `*-wip`, if any,
   is left alone);
3. the `migration-applied` label on the ticket and on the PR. The label is
   created on the GitHub repository first, because on a Linear or Jira project
   the tracker's label is not the repository's and `gh pr edit` refuses a label
   the repository lacks;
4. `gh pr ready <pr>`, last, so the PR is not shepherdable before the ticket
   is unblocked. A merged or closed PR is never readied.

Every step is decided from what the tracker and GitHub show now, so a run
that dies part-way is finished by running it again, and a second run on a
finished ticket writes nothing. The marker only stops a second comment. A
ticket blocked again on a new migration after an earlier apply gets a new
comment.

Exit codes: 0 done or nothing to do; 1 refused, or a write failed; 2 usage;
69 the project's tracker is not connected; 75 GitHub or the tracker throttled
it.

Nobody creates the `migration-applied` label by hand: coder preflight creates
it on the project's tracker (the coder role declares it in `roles/roles.ts`), and
the command itself runs `gh label create` on the GitHub repository whenever
the ticket or the PR still lacks the label, treating "already exists" as done.

### Operator dashboard

```bash
bun ~/ralph/dashboard/server.ts          # http://127.0.0.1:8791
```

A local-only, read-only page showing all four loops at once, with each loop's
token usage (`usage/usage.py --json --no-record`) and recent journal entries. It binds
`127.0.0.1`, consumes the same read-only projections as the CLI, and never
writes loop state. See [dashboard/README.md](../dashboard/README.md) for its
configuration.

### Connectors page

```bash
bun ~/ralph/connectors/connectors.ts [--json]       # run from a project worktree
bun ~/ralph/connectors/store.ts test|save sentry --project <id>     # {"token","org"?,"project"?} on stdin
bun ~/ralph/connectors/store.ts test|save posthog --project <id>    # {"token","project"?,"host"?}
bun ~/ralph/connectors/store.ts test|save vercel --project <id>     # {"token"}
bun ~/ralph/connectors/store.ts test|save netlify --project <id>    # {"token","site"?}
bun ~/ralph/connectors/store.ts test|save buildkite --project <id>  # {"token","retryToken"?}
bun ~/ralph/connectors/store.ts test|save slack --project <id>      # {"token","channel"}
bun ~/ralph/connectors/store.ts test|save discord --project <id>    # {"token"}: the channel webhook URL
bun ~/ralph/connectors/store.ts remove <connector> --project <id>
```

**The host connector store (#160).** A Connector's token can live on the
host instead of the secrets manager, in
`~/.config/ralph/connectors/<project>/<connector>.json` (mode 0600; a looser
file is refused). Each stored field stands in for one role secret: Sentry's
`token` for `RALPH_SENTINEL_SENTRY_TOKEN`, PostHog's for
`RALPH_SENTINEL_POSTHOG_TOKEN` (#163), Vercel's for the verifier's
Vercel token, Netlify's for the verifier's Netlify token (#164),
Buildkite's `token` and `retryToken` for
`RALPH_BUILDKITE_READ_TOKEN` and `RALPH_BUILDKITE_RETRY_TOKEN`, Slack's
for `RALPH_SLACK_BOT_TOKEN` (#162), and Discord's webhook URL, its `token`,
for `RALPH_DISCORD_WEBHOOK_URL` (#165). `connectors/store.ts` tests each before
`save` keeps it: Sentry and PostHog with the sentinel's own check (refusing
one that can write), Vercel against the verifier's Vercel project (refused when the
verifier does not read Vercel), Netlify against the site it is given, else
the verifier's own Netlify site (refused when the project has no verifier,
or when its verifier already reads a different Netlify site: that token is
still the one the loops check),
Buildkite with `bk-log.ts`'s read-only and
retry-scope checks (a stored retry token a save carries over that Buildkite
refuses or that has the wrong scopes is dropped with a note, not a refusal;
one whose check fails on an outage, a timeout or a 5xx is kept with a note; a
pasted one is refused), Slack with `auth.test` (refused when its
`x-oauth-scopes` header has neither `chat:write` nor a legacy bot token's
`bot`) and a channel id, Discord by the webhook's URL shape and a GET of
the webhook, which reads it without posting. It prints one
JSON line and never prints a token. When a loop starts,
`secrets/read.ts` hands the stored token over only when the secrets manager
answers that it has no entry: a manager entry wins, and an unreadable manager
stays unread. A refused stored file (a loose mode) reads as absent, with one
stderr line saying why, so the loop runs without the role secret rather than
waiting on it. The dashboard's Add connector modal writes the store through
this CLI.

The dashboard's **Connectors** page (`/p/<project>/connectors`, local only)
lists the project's Connectors Slot by Slot — issue tracker, error
monitoring, deploys, CI, chat and notifications, secrets — each
`connected`, `not connected` or `unknown`, as whom, and why (#159). It reads
`connectors/connectors.ts --json`, which judges each one from the project's
`.ralph/config.json` and what this host holds, reusing the existing readers:
the tracker credential under `~/.config/ralph/trackers/`, the secrets runner
(a named secret is read only to learn that it exists), the Slack plugin's
settings, and the `gh`, `doppler` and `op` sign-ins (`op whoami`, then `op
vault list` when whoami says signed out, as the 1Password desktop app's
integration does before a command has authorised the process). `unknown` means a read failed,
never that the Connector is absent. A project with no secrets runner reads its
token-backed Connectors as `unknown`: their tokens ride in the loops' own
launch environment, which the dashboard cannot see. Its **Add connector**
modal (#160) searches the catalog by name and Slot and shows how many are
added; for Sentry it tests a token, stores it in the host connector store
(`POST /api/connectors/test`, `/save`) and, when the project's config does not
read Sentry yet, opens the sentinel setup PR; while a sentinel rules PR is
still open it stores nothing and asks for that PR to merge or close first. A
Sentry card the sentinel reads offers Disconnect (one only the verifier reads
does not): it opens the PR switching the sentinel off and, once that PR is
open, removes the stored token (`/api/connectors/remove`); a refused
switch-off keeps the token. Linear and Jira (#161) connect through the
setup form's own tracker form (the credential stored on Connect), then open
the config PR writing the `tracker` block (`POST /api/settings/connector`);
Doppler connects through the host's `doppler login`, never a pasted token, and
opens the PR writing the `secrets` runner; 1Password connects the same way
through the host's `op` sign-in (`op whoami`, `op vault list`), the vault
picked and the item typed, and opens the same PR. Their Disconnect opens the PR
taking the block out, naming the card clicked (`from`) so a card the base
branch has moved past is refused instead of taking out the new tracker or
runner; for Linear and Jira the stored credential stays while the loops may
still read it, and a Disconnect once both the base branch and the project's
checkout read no Linear or Jira tracker removes it (`POST
/api/setup/tracker/remove`). A card the config chooses but that is not
connected shows Disconnect beside Add, as does a Linear or Jira the config no
longer names whose credential is still stored; that stored credential also
holds the other tracker's Add. A credential stored before
#161 keeps working: it is the same file. Vercel and Buildkite (#162) store
their tokens through the same test and save (Vercel only once the verifier
reads Vercel deploys, set on the Agents page; Buildkite's retry token is
optional, for a ci-doctor loop), and Disconnect removes the stored token, or
says the token comes from the secrets manager when none is stored. Netlify
(#164) takes a token and a site: Connect stores the token and, when the
verifier does not read that site yet, opens the PR setting `verifier.deploy`
to `{ "source": "netlify", "site": … }` (`--set-connector` with
`verifierDeploy`; refused for a project with no verifier, whose Add stays
held until one is set up on the Agents page); its Disconnect removes the
stored token, as Vercel's does. Slack
stores its bot token and channel id and opens the PR adding `slack` to
`plugins`; its Disconnect opens the PR taking it out and keeps the stored
settings while the loops may still read them: a Disconnect once the base
branch has Slack off removes them, and `connectors/store.ts remove slack`
refuses while the project's checkout still lists `slack` in `plugins`, while
the environment's `RALPH_PLUGINS` lists it (the host's override), or while
its config cannot be read, saying to pull the base branch and restart the
loops first. Discord (#165) does the same with one field, the channel's
webhook URL, adding `discord` to `plugins`. Each Slot holds one Connector,
except chat and notifications (ADR 0001): Slack and Discord can be on
together, and each alert goes to both. In any other Slot, a card's Add waits
while another non-builtin Connector there is connected and names it to
disconnect first (a Sentry only the verifier reads holds nothing back), and
`connectors.ts --json` marks each Slot `several: true | false`. Buildkite's Add waits for a required
`buildkite/<pipeline>` check, and a token stored but no longer read keeps
its Disconnect. GitHub Actions stores nothing: it reads this host's
`gh` login, its Add says to run `gh auth login` and check again, and its
Disconnect says to run `gh auth logout`. The catalog is
`connectors/catalog.ts`; a new Connector is one entry there and one check in
`connectors/status.ts`.

The modal's **Custom** section is **Create with agent** (#167, ADR 0001): name
an app and a Slot, and the dashboard opens its chat sheet as a fresh session on
the lineup's default orchestrator model, seeded to write a Custom connector:
implement the Slot's interface, pass its contract tests, add the catalog
entry and open a PR against the harness. The agent works in a new clone
under `~/.local/share/ralph/connector-worktrees/` (made on the first chat), on
a `connector/<slug>-<id>` branch from `origin/main`, under the orchestrator's
rails plus denies on editing the live harness checkout and on merging,
queueing or reviewing its own PR, inside an OS sandbox with no network. It
pushes and opens the PR only through `dashboard/connector-push.sh <clone>
<branch>`, the one command let out of the sandbox, which reads nothing of the
clone's git dir as its own. So the Connector shows on this page only once a person merges that PR
and the harness is deployed. The worktree outlives the chat (its branch is
the agent's work): remove it with `git worktree remove <dir>` once the PR is
in. Details: `dashboard/README.md`.

### Lineup editor

```bash
bun ~/ralph/lineup/server.ts <project>   # http://127.0.0.1:8796
```

`<project>` is the project's id, as the dashboard shows it in the address of the
project's page (`/p/<project>`): `RALPH_PROJECT_ID` when that is set, else usually
the directory name of the repo's main checkout, in lowercase. Without it the
editor does not start; it prints the ids `models.json` has blocks for.

The local-only lineup editor page and its HTTP adapter: edit each loop's
stages — one project's keys at a time — from a form constrained by the runtime schema, preview the resolved
lineup with sources and env overrides, and save. Read the current
`models.json` with each stage's resolved model, runner and `source`; re-resolve
a candidate; commit a validated one atomically. Every read, preview and save
spawns `ralph/models.ts` (`--json`, `--schema`, `--validate`) through a single
runtime adapter — the handlers import no `ralph/*.ts` and hold no validation
logic — and a save takes effect at the next `start.sh`, never mid-turn. See
[lineup/README.md](../lineup/README.md) for its configuration and HTTP surface.

### Keeping models current

`models.json` names a full id per stage, so a loop pinned to `claude-opus-5`
keeps running it after `claude-opus-5-5` ships, and nothing says so (#851).
The dashboard's **Agents** page lists every block of the project — and the
file's own `default` — with a stage on an older Claude id than its family's
latest, and asks per block:

| Answer | What it writes | Asked again |
| --- | --- | --- |
| Update to … | the outdated stages' `model`, nothing else | when the next model ships |
| Not now | `updates.snoozedUntil` = now + 7 days | after the snooze |
| Skip … | the latest ids into `updates.skip` | only for a newer id |
| Never for … | `updates.policy: "pinned"` | never (Ask again undoes it) |
| Always update … automatically | `updates.policy: "auto"`, and moves now | never |

"Latest" is the installed Claude Code's own `latest_per_family` map (what
`--model opus` means on this host), read out of the binary even when `claude`
on `PATH` is a wrapper script; `models/models.ts` `ALIASES` answers only when no
binary can be read. Only `claude`-runner stages with a `claude-<family>-<n>`
id are moved; aliases, other runners and fallback chains are left alone, and
nothing is ever moved to an older id. A missing `updates` object means
`ask`; a malformed one is read as `pinned`, so a bad file never changes a model.

A change applies when the loop next starts: `ralph.sh` runs
`models/model-updates.ts --apply-auto --project <id>` before it resolves the lineup,
moves the project's `auto` blocks, and logs one line per change. That step is
best effort — if it fails, the loop starts on the lineup as configured and the
log says why. Nothing here restarts a loop.

```bash
bun ~/ralph/models/model-updates.ts --json --project loggd          # every block, its outdated stages and policy
bun ~/ralph/models/model-updates.ts --answer skip --project loggd --block testo
bun ~/ralph/models/model-updates.ts --answer pin --file-default     # the file's own default block
```

### Jav: difficulty routing

`jav.json` in the harness (beside `models.json`) says which loop takes which
kind of ticket, per project: one block per project id, plus an optional
`default` block for a project with none. It is off when the file, or the
project's block, is absent. Edit a project's block from its dashboard
**Routing** page, which writes that project's block and no other, or by hand:

```json
{
  "loggd": {
    "enabled": true,
    "labels": ["difficulty:easy", "difficulty:hard"],
    "routes": { "ralph": ["difficulty:hard"], "rafa": ["difficulty:hard"],
                "default": ["difficulty:easy"] }
  }
}
```

A route may only name a **coder**: a triager or a ci-doctor never picks from the
frontier, so `routes.tria` is refused, and a `default` route counts as draining a
label only when some coder actually falls back to it. A block written before roles
that routes a non-coder must have that key deleted **by hand** — every loop's pick
fails until it is, and the Routing page lists no row for the offending loop, so it
cannot untick it for you. Claim labels go the other
way — every roster loop's `-wip`/`-blocked`/`-done` is refused as a difficulty
label, whatever the loop's role.

A loop's labels resolve `routes.<loop>`, then `routes.default`, in its
project's block, else in the `default` block. The project id is
`RALPH_PROJECT_ID` (the supervisor exports it), else the directory name of the
repo's main checkout (`loggd`); one of a project's several repositories always
uses the project's. A file from before project keys (one unkeyed
block) is moved under `loggd` on its first read. When it is on, `--take-one` offers a loop only the tickets that carry one of
its labels. A ticket with none of the configured labels is untriaged, and no
loop picks it. A loop with no route picks nothing, so its gate waits.

Two labels — `priority:urgent` and `ci-health` — **exempt** a ticket routing
would otherwise strand, meaning one that carries none of the configured
difficulty labels at all: routing keeps such a ticket for every loop that takes
anything. Those two mark the ci-doctor's filings for the coders, and routing
them does the opposite of what they are for. A red base branch blocks the merge
queue for every loop, so the one lane that puts it in front of the queue must
not be the lane nobody is offered, and the doctor cannot label its own filings
because a regression's difficulty is not knowable from the failure.
`ci-health` rather than `priority:urgent` alone is what extends the exemption to
the forward fix and the `fix-failed` hand-off, which carry no urgency
(`CODER_FILING_LABELS`, felipearos/ralph#233). The exemption is by label, not by
author, so a human filing a regression by hand gets the same lane, and so does
any other unlabelled ticket somebody marks urgent — the lane is the operator's
to use, and only an operator or the doctor can apply the label
(`NEVER_TOUCHED_LABELS`); every label a filing carries is reserved, so no
project can route on one and turn the exemption off by accident; a loop with no
route at all still picks nothing; and the triager's routing bucket skips an
exempt ticket, since there is no difficulty for it to apply.

The exemption is narrow on purpose: an urgent ticket a triager HAS labelled is
filtered like any other, because some loop takes it and the lane puts it first
there — rescuing it everywhere would hand hard work to a small model on the
strength of its urgency. Only a ticket no route could match is rescued. Loops read
the file on every pick, so a change applies without a restart. A broken file is
reported as the pick's `error`, never read as "off". `bun ~/ralph/models/jav.ts --json`
prints this project's block with its problems. `RALPH_JAV` points at a different file.
Applying the labels is the **triager's** work, not Jav's: one of this same
`labels` list per ticket, added through `triage/triage-apply.ts` like any other label
it sets (see [Roles](#roles) and [The triager's intake](#the-triagers-intake)).
Jav never applies a difficulty label; it only routes on the ones already there,
and a project running no triager applies them by hand.

### The triager's intake

`--take-one --role triager` asks the same frontier the same way a coder does —
one GraphQL census, one claim lock, the same `<loop>-wip` and the same lease —
but hands over a **unit** rather than a ticket, from the first non-empty of five
buckets:

| # | Bucket | What it offers |
|---|--------|----------------|
| 1 | Staffing | a spec parent whose tree holds somebody and still has a child with no `## Staffing group` |
| 2 | Routing | up to `RALPH_TRIAGE_ROUTE_BATCH` (10) tickets carrying none of the project's Jav labels, bar the ones routing exempts |
| 3 | Intake | an issue labelled `needs-triage`, or carrying no state label at all |
| 4 | Oversize | a queued ticket past the split thresholds (`RALPH_TRIAGE_SPLIT_CRITERIA`, default 8 acceptance-criteria checkboxes; `RALPH_TRIAGE_SPLIT_SURFACES`, default 3 of web/mobile/api/db) |
| 5 | Rescue | a ready ticket a coder parked with its `<loop>-blocked` for an ordinary reason, due again under `RALPH_TRIAGE_UNBLOCK_DAYS` (7) |

The order is what is STALLED, not how much work each holds: an ungrouped tree
makes coders collide, and with Jav on an unlabelled ticket is invisible to every
coder unless routing exempts it. Rescue is last for the same reason rather than despite it — a parked
ticket is already in front of a person, so it is the one bucket where waiting an
iteration costs nothing that was not already lost. A routing unit's whole batch is claimed under one lock, and a unit that
loses some of its tickets to another triager still takes the rest.

`--dry-run --json` reports every bucket's size under `triage`, not just the one
the intake would hand over, so a reader can see the backlog behind the leading
bucket. `triage.routing` is `untriaged` after the fences below, so it is never
larger than it.

No bucket offers a ticket somebody already holds, one either of the plan's
lists fences out (a triager is fenced off the **Parent closure exceptions** too,
where a coder treats them as a maintenance task), one this project's owner did
not open, one carrying any loop's `-blocked` — Rescue excepted, since lifting
one is its whole subject — or one whose triage decision still stands. That last is a marker the triager leaves on
its own comment:

```
<!-- ralph:triage attempt=1 outcome=routed body=3f2a1c9e5b70 -->
```

`body=` is a hash of the issue body the decision was made against, so an edit —
or anyone's later comment — brings the issue back. Two attempts ending
`outcome=gave-up` retire it until a person intervenes.

An apply adds `loop=`, `unit=`, `op=`, `labels=` and, when the plan names
any, `blockers=` to the same marker. They are extra fields the intake ignores
(only the re-queue pass below reads `blockers=`), deliberately: a second marker format would not
parse here, and the issue would then sit in the intake bucket forever.

The triager's gate also closes a spec once every child of it is closed
([triage/split-specs.ts](../triage/split-specs.ts), #348, #575), so the
tickets the spec blocks are freed. A child is any of three: an issue the
triager split off (its body carries a triage-op marker and names the spec in
the `Split from #N.` line the apply stamps under it, or, for children created
before the stamp, in its `create-<spec>-` op id); an issue whose parent is the
spec by the frontier's own rule (#611: the `## Parent` text, or, for an open
issue on Linear and Jira whose text names no ticket of the project, the
tracker's parent link; a closed one counts only by its text, and another
repository's `owner/repo#n` never counts); or one of the spec's native
sub-issues, read through the tracker (GitHub only today, in two batched
GraphQL reads). Specs written with `/to-spec` and split with
`/to-tickets` have only the last two. The spec closes as completed, with a
comment listing the children and the `spec-drained` label. A spec carrying
`hold` (a label only this pass reads), a `-wip` or `-blocked` label or an
assignee, one with an open child of any kind, and one with no child at all are
never closed; the spec and every child it lists, sub-issues included, are
re-read right before the write. A spec whose sub-issues could not be read (a
failed read, more than 100 of them, an open sub-issue in another repository)
is neither closed nor reopened that pass, and the pass logs it as unknown. When
the open-issue read stopped at its bound (above), the pass closes no spec, since
a child it did not reach may still be open, and logs one line saying so (#612);
it still reopens. Sub-issues are read only for the open
specs that could close and the closed `spec-drained` ones. A `spec-drained`
spec one of whose children reopens, or gains an open `## Parent` child or
sub-issue, is reopened and loses the label (its comment goes first, so a
reopen cut short is finished on the next pass); one a person reopens with the
label still on is left open. The
pass runs before a poll, on every tracker, at most every 10 minutes (the last
run is `ralph-split-specs-last-run` in git's common directory; delete it to run
the pass on the next poll) and under a lock (`ralph-split-specs.lock`), and on
GitHub reads the frontier's delta-cached closed census
([tracker/closed-census.ts](../tracker/closed-census.ts)), so it adds no full
closed read.

On GitHub the gate also sends a ticket the triager gave up on back to triage
once what it waited on in other repositories has closed
([triage/requeue-blocked.ts](../triage/requeue-blocked.ts), #579). A plan may
carry `blockers`, a list of `owner/repo#n` references (below), which the apply
writes into the marker as `blockers=`; the plan that gives up for the second
time must name every cross-repo issue the ticket waits on. The pass lists the
open tickets carrying the triager's own `<loop>-blocked` (derived from
`RALPH_LOOP_NAME`, so `tria-blocked` on a loop named `tria`), reads the
blockers their newest marker names in one batched GraphQL request, and when
every one reads closed comments (first line `Re-queued for triage: …`, naming
them, with a `requeue-<n>-<hash>` op marker keyed on the ticket and the
blocker set), removes the block and adds `needs-triage`. An open or unreadable
blocker leaves the ticket alone. A pass that finds its own comment after the
newest marker finishes the label writes without a second comment, so a crash
between writes is recovered (`needs-triage` goes on before the block comes off,
so the ticket stays listed until both are done); two hosts racing could both
comment, which is accepted because the label writes are idempotent. A ticket
whose re-queue comment another comment follows was blocked again since, and
is left to a person. The frontier stops reading
an `attempt=2` `gave-up` as spent once a re-queue comment follows it, so the
intake offers the ticket as attempt 3, and a third give-up stops it again; a
ticket re-queued once and given up on again is left to a person. Tickets
blocked before `blockers=` existed are not backfilled: re-queue them by hand.
The pass runs before a poll, at most every 10 minutes
(`ralph-requeue-blocked-<loop>-last-run` in git's common directory), under
`ralph-requeue-blocked-<loop>.lock`, only when the gate has a loop name, and
logs and skips any tracker failure.

### Applying a triage decision

A triager never runs `gh issue edit`, `create` or `close`. It writes the
decision to `.ralph/logs/triage-plan-<unit>.json` and hands it over:

```bash
bun ~/ralph/triage/triage-apply.ts --plan .ralph/logs/triage-plan-142.json [--dry-run] [--json]
```

The plan is JSON: `unit`, `loop`, `attempt`, `outcome`, an `ops` array, an
optional `decisions` array, and on GitHub an optional `blockers` array of
`owner/repo#n` references to issues in other repositories (a malformed entry
refuses the plan; a Linear or Jira plan carrying it is refused), which the
marker records for the re-queue pass above. The ops are `add-label`, `remove-label`,
`set-section` (only `Parent`, `Blocked by`, `Staffing group`,
`Acceptance criteria`, `What to build`), `comment`, `create-issue`,
`add-blocker`, `close` and `unblock`; each carries an `opId` that is its replay
key. `unblock` is the Rescue bucket's op and the only one that may remove
another loop's label; its conditions are above.

The tool is the one place the rules live:

- **Validate.** A label must exist and be in the role's set (when the
  repository's labels cannot be read, the tool says so and exits 1, or 75 when
  GitHub throttled the read, with nothing written); no loop's claim
  triple but this one's, and never `queued`, `dequeued`, `ready-to-merge` or
  `priority:urgent`. A claimed issue takes only a `## Staffing group` edit. A
  `close` carries evidence — `done-in` with a file or test per acceptance
  criterion, or `duplicate-of` an issue that is open or closed as completed —
  and never closes a spec, a claimed issue, one with an open PR, or either of
  `plan.md`'s lists. A plan that decides a product question carries
  `decisions: [{ question, rule, quote }]`, and the rule has to resolve at
  `origin/<baseBranch>` with the quote in it verbatim and named in a comment on
  the unit. Only the owner's issues are touched. At most
  `RALPH_TRIAGE_MAX_WRITES` (30) mutations and `RALPH_TRIAGE_MAX_NEW_ISSUES` (6)
  creations. The cap counts planned steps, the derived ones included: a child's
  deferred `ready-for-agent`, and one per native edge added or removed (below),
  whether or not GitHub turns out to hold that edge already. An edge an
  `add-blocker` in the plan also names counts once.
- **Derive the native edges.** A ticket's `## Blocked by` section also becomes
  GitHub's native dependency, with no `add-blocker` in the plan (#567). After a
  `create-issue`, and after a `set-section` on `Blocked by`, the tool links
  each open issue the resulting section names, read with the frontier's own
  parser. A closed issue, a pull request and the ticket itself add nothing, and
  neither does anything in the section's opening paragraph when that opens with
  `None` ("None. If #12 merges first, ..."); the frontier reads no blocker
  there either, but does in what follows. When a `set-section` drops a blocker
  the old section named, its native edge is removed, before the body edit, so a
  crash in between leaves the ticket gated. An edge the old section did not
  name, or that the plan adds with `add-blocker`, is never removed. In a
  repository with no dependency data (GitHub answers 404 or 410) the derived
  steps are skipped; an explicit `add-blocker` still fails there. Linear and
  Jira projects write no edges.
- **Simulate.** The plan's bodies, labels and edges, the derived ones included,
  are applied to the census the apply just read, which gives another census,
  and the frontier is read from it as the loops read theirs (`frontierOf`,
  `frontier/census.ts`): native and foreign blockers, live loop branches,
  leases and a cut read all count (#612). Refused if the frontier would throw, if a tree comes out
  partly annotated, or if a container reaches READY NOW — and the same question
  is asked of every INTERMEDIATE state of the ordered writes, so a plan that
  would offer a half-written child between two `gh` calls is refused before the
  first one. That step-by-step check ignores a tree that was already collapsed
  before the plan, so one unannotated spec does not refuse every split. It still
  refuses when that tree is the unit's own, when the ticket offered is one the
  plan creates, or when the plan gives the tree another ungrouped child.
- **Order.** Children are created without `ready-for-agent`, the parent is
  demoted, structure and difficulty land, then the children are promoted, then
  the comment, then any close. Within the structure step, dropped native edges
  go first, then the plan's own `add-blocker`s, then the section edits, then
  the derived links, so a ticket moved to a new blocker is never without one.
- **Pace and replay.** One write at a time, `RALPH_TRIAGE_WRITE_SPACING_MS`
  (1500) apart; a 403 stops the apply and exits 75. Every op is logged to
  `.ralph/logs/triage-apply-<unit>.jsonl`, and comments, new issues and the
  release marker carry their op id in a marker GitHub itself holds — so a rerun
  after a crash finishes the plan without duplicates, ledger or no ledger.
- **Verify and release.** `frontier/next.ts --dry-run --json` runs after the
  writes. If it says the backlog cannot be read, every body a `set-section`
  changed is restored and the tool exits 6. Native edges are not reverted,
  neither the added nor the removed ones. A created issue is not restorable,
  which is why its op marker goes above the first heading rather than inside
  the last section. A throttled or unrunnable check reverts nothing and is
  reported as unverified. Then the unit is released by `releaseUnit`
  (`triage/release.ts`), the same on every tracker: the `<loop>-wip` comes off
  every ticket of the unit, every lease the unit's claim wrote is released
  (`claims/claim-lease.ts release <unit> --unit`, the tickets read from the
  lease store under this run and loop), and the marker comment lands. Each
  ticket's labels are read just before, so a claim already gone is left alone.
  The marker carries a hash of the unit's body: a body that cannot be read
  leaves no marker. A label, a lease or a marker that failed is reported as the
  `problem` of an apply that still exits 0. A failed marker is the exception on
  Linear, Jira and the local tracker: the apply exits 75 when it was throttled
  and 1 otherwise, so the plan is run again.

A refusal writes nothing at all. Exit codes: 0 applied, 1 a write failed or the labels could not be read,
3 refused, 6 reverted, 64 usage, 75 rate limited.

### Preflight and frontier

```bash
bun ~/ralph/loop/preflight.ts --json
bun ~/ralph/frontier/frontier-gate.ts --once
```

A hand-run preflight needs the identity exported, for example
`RALPH_LOOP_NAME=rafa bun ~/ralph/loop/preflight.ts`. The supervisor resolves it for
you. Preflight validates the project config first, then distinguishes denied
access (repair the reported prerequisite) from unavailable services (wait and
recheck). When `gh auth status` fails without saying which (it calls the token
invalid when GitHub is merely unreachable, as right after a boot), preflight
asks the API itself and goes by that answer: a refused or missing login is
denied; a failed connection, a timeout, a 5xx or a rate limit is waited out.
Doppler is read the other way round from GitHub: a failed
`doppler secrets` read is denied only when its output names an authentication,
setup or scope problem, and is waited out otherwise, with Doppler's own words
in the reason. A wait that outlasts `RALPH_PREFLIGHT_ALERT_SECONDS` (default
1800) pushes one high-priority `preflight-stalled` notification naming the
check, and keeps waiting. A gate that cannot read its source has its own
limit, `RALPH_GATE_BLIND_ALERT_SECONDS` (default 3600; see
[The gate runner](#the-gate-runner)). (The dashboard's `migration-applied-stalled` alert,
for a PR left open after its migration was applied by hand, and the variable
that sets its threshold are documented beside the reconciler in
`dashboard/README.md`.)
A refusal records the failing check names as the
`preflight-denied` event's detail, so the dashboard can tell a Doppler refusal
from a local config one without reading the log. A broken check is not
evidence of readiness, and neither is it evidence of a denial: a preflight
that could not run at all (the runtime failed to start, as `bun: Text file
busy` did on 2026-11-10, exit 126 or 127; the preflight crashed; or it exited
1 without writing a verdict, a `loop/preflight.ts` bun could not load) waits and
asks again, its wait doubling from the preflight's interval up to ten
minutes, or the poll interval if longer, and never stops the loop (#767). It
also checks that the executor can run the tools briefs name (`bunx`, `npm`,
`npx` beside `bun` and `node`). For a Codex executor it asks from inside the sandbox, through
`bash ~/ralph/runners/codex-executor.sh --probe-tools`. A `buildkite-logs` warning
means iterations cannot read CI logs (see "Buildkite logs"); warnings never
stop a start — though a role may override one: it is a denial for the ci-doctor,
whose whole iteration is reading those logs. An `actions-logs` warning is its
GitHub Actions counterpart: gh's token cannot read the repo's Actions runs, so
iterations cannot read a red Actions check's logs; it is only ever a warning,
and asked only of a project with a required check not named `buildkite/…`. A
`verifier-buildkite` warning means an acting verifier has no Buildkite read
token, so a cancelled build of its revert counts as failed (see "The verifier"). A
`buildkite-retry` warning means the ci-doctor cannot re-run a candidate
flake's failed job itself and so only ever sees a second verdict on a rerun somebody else triggered; it is asked of
the ci-doctor alone, since that is the one role declaring the token, and it
reads the supervisor's lists of resolved and withheld secrets rather than the
environment, which that token — a `gate` secret — is deliberately kept out of.
It distinguishes a token that is **missing** from one that is **stored but
withheld** — `ralph.sh` withholds a credential whose check refused it exactly as
it does one with no checker at all — and the withheld remedy names the check to
go and look at rather than telling an operator to store a token they have
already stored. The supervisor's own lists outrank what the environment shows,
and withheld is read before available: a hand-run preflight under the secrets
manager can see a value the start it is reporting on refused.

A named secret has a third answer besides a value and **absent**: **unread**,
when the secrets manager failed for a reason other than "not found". Every
named secret is read through one secret-source seam (`secrets/`), which tells
the three apart, because they need different handling. Loops start unattended
after the daily reboot, often before the login keyring unlocks, and an unread
token taken as absent cost the run that token until somebody restarted it. So
`ralph.sh` reads every unread secret again before each gate poll and each
iteration, at most once per poll interval and without lengthening it. A gate
that polled without one hands back to the supervisor for that read instead of
sleeping. A secret that passes its read and its check reaches its targets from
then on. A secret whose **check** could not ask its service is unread too
(#653): each check command exits 75 (`secrets/check-exit.ts`) for a network
error, a timeout (a 408 too), a 429 or a 5xx, and a check that runs past 60 seconds counts
the same. The log says the secret `could not be checked`, it is given to
nothing, and it is checked again with the re-reads. Any other non-zero exit is
a refusal and withholds the secret, as does a token no header can carry (copied
while masked). `clerk/slack.ts` is the exception: it passes
a token Slack could not be asked about, since the clerk's gate proves it on
every poll. Absent and withheld secrets are never read again: storing or fixing
them is an operator's job. An unread secret is never a denial (#767): a
check that would deny on it waits instead (`clerk-credentials`,
`verifier-credentials`, and `buildkite-logs` for the ci-doctor and the
pr-medic), while a warning stays a warning (`buildkite-logs` for a coder,
`buildkite-retry`, `verifier-buildkite`) and the secret is read again before each poll. Likewise, a
turn whose secrets scope cannot be read
(`doppler run` fails) waits and asks again on the preflight's interval rather
than running and being recorded as a failure; a failure that names auth or
setup (the preflight's "denied") stops the loop with the remedy instead. A
dotenv project's file that is missing, unreadable or malformed at refusals
spanning at least one retry interval (`RALPH_PREFLIGHT_RETRY_SECONDS`) stops the
loop too; a shorter run of refusals is waited on, as a file mid-save.

**Which checks run is the loop's role's answer** (`roles/roles.ts`, `preflight`), read
off the project's roster and never off `RALPH_LOOP_ROLE`, so a hand-run
preflight asks the same list the supervisor does. A triager drops
`executor-tools`, `buildkite-logs`, `actions-logs`, `doppler-scope` and
`secrets-file` — it delegates no code, reads no CI logs, and is given no
application environment, so the secrets CLI is
not required of it either — and a ci-doctor drops `frontier-prerequisites`,
taking no work off the frontier. A dropped check is not run at all, not merely
left out of the report. A role also adds to the labels `loop-labels` requires:
a coder's `migration-applied`, a triager's verdict vocabulary plus the
project's Jav difficulty labels, a ci-doctor's `ci-health` and
`priority:urgent`, a verifier's `following`, `verified`, `unexercised`,
`inconclusive` and `needs-human`, a sentinel's `ready-for-human`. Missing ones are DENIED rather than warned about, for the
reason the claim triple is — a role whose verdict label does not exist writes
nothing and reports success. The exception is a label in `roles/roles.ts`'s
`CREATED_LABELS` (`migration-applied`, the verifier's five and the sentinel's `ready-for-human`, which a triager's preflight now creates too): a label a release declares
would otherwise refuse every loop's next start, so preflight creates it with
`gh label create`, and denies it only if the token may not create labels (a
network failure reads as unavailable). Preflight reads up to 1000 labels
(`REPOSITORY_LABEL_LIMIT` in `tracker/github.ts`, the limit every engine label
read uses). When that many came back and a wanted one is not among them, the
list may be cut short, so the check is unavailable rather than denied. On Linear or Jira the tracker's
`ensureLabels` creates the labels a loop needs.
`bun ~/ralph/loop/preflight.ts --labels` prints the whole set for this loop, one per
line, which is what the Add-agent flow creates from
(`docs/adding-an-agent.md` §6). The frontier is read-only; the iteration atomically claims work
when it begins.

`.ralph/plan.md` holds local exclusions, not another backlog; the gate reads it
from `origin/<baseBranch>`. Child issues under a spec share one staffing group
unless explicitly and consistently split through their `## Staffing group`
sections. Different worktrees do not make competing edits safe.

One open child without that section keeps its whole spec at one ticket at a
time, because nobody can say what it overlaps. The exception is a child no loop
can be working on: labelled `needs-info`, `needs-triage` or `ready-for-human`,
not `ready-for-agent`, unclaimed, and carrying no `-wip` or `-blocked` label.
Its siblings keep their own groups until it becomes ready; from the next read
the spec is one group again and the child waits behind the siblings already
claimed. Give it a group before you promote it. A person starting on a
`ready-for-human` ticket should assign themselves: that claims it, and an
ungrouped claimed child holds the spec. When the gate finds no free ticket but
others are held, its line says how many and names the ungrouped ticket:
`the frontier is empty — 41 unblocked but held behind another ticket in their
staffing group; 40 of them under #12 because of no staffing group on #34`.

The gate's verdict is its exit with its outcome file: work available, or
(`--once`) nothing to do. Anything else means it never got to ask (or, exit 0
with no usable outcome file, never reached a verdict; "The outcome file"), and that is sometimes transient —
loggd's rafa took `ETXTBSY: text file is busy, posix_spawn 'bun'` while idle at
the gate on 2026-10-07, with the self-hosted runner writing at the time, and
the supervisor stopped for 25 minutes over a frontier that was merely empty. So
the supervisor retries such an ask instead. `RALPH_GATE_RETRY_MAX` (3) bounds
the ASKS, so at the default it retries twice, waiting
`RALPH_GATE_RETRY_SECONDS` (15) and doubling, held at
`RALPH_GATE_RETRY_MAX_SECONDS` (120) — a ceiling only a `RALPH_GATE_RETRY_MAX`
above 3 reaches, since the defaults wait 15s and then 30s and then stop. The
wait goes through the control inbox, so a stop is not slept through, and each
try is recorded in `.ralph/logs/runner-failures.jsonl` under the `gate` stage,
classified `spawn-failure` rather than "the harness is not installed". That
recorder is itself a `bun` script: under a sustained spawn failure it is the
first thing that cannot run, and the supervisor's own line is then the only
evidence. A signal counts as a non-verdict exit too, so killing an idle loop's
gate takes the retries before the supervisor stops. Only a gate that keeps
failing stops the loop, with the message, event and exit status it always had.
The streak is per ask, so a gate that recovers starts the next one fresh.

### Models and harnesses

[`models.json`](../models/models.json) owns the lineup. Loop blocks nest under their project
id, so two projects' `ralph`s run their own lineups; a loop resolves
`<project>.<loop>`, then `<project>.@<role>`, then `<project>.default`, then the
top-level `default`, and the environment overrides below still win over all four.
`@<role>` is a project's default for every loop in that role — `@triager` covers
a second triager with no edit at all — and the `@` keeps such a key from
colliding with a loop named after its role.

A role also declares WHICH stages it runs ([`roles/roles.ts`](../roles/roles.ts) `stages`):
coders, ci-doctors and pr-medics resolve all six, a triager resolves `orchestrator`,
`mapper` and `review.spec`, a verifier or a sentinel `orchestrator` alone, and a clerk resolves `orchestrator` and
`code-context`, a stage no other role has, which a block may leave out
(it then runs `claude-opus-5-6` at `high`; see
[Code context on filed tickets](#code-context-on-filed-tickets)). The coder's
sixth is `review.correctness`, the third pre-PR review axis: an adversarial bug
hunt over the diff (races, failure paths, missing permission or visibility
checks) whose brief carries the base, the files and the change's purpose but
never the author's reasoning. It came after every block was written, so a
block may leave it out too and then runs `claude-opus-5-6` at `high`; every
checked-in block names it. Its P1/P2 findings are checked against the code
before they are fixed, and each iteration journals the tally. So a triager's lineup holds three stages, its
`--export` sets three stage variables, and it defines two named subagents
rather than three. A block written FOR a role — its loop's own, or its `@role`
default — is complete over that role's stages and is refused for naming one
outside them; the `default` blocks stay complete over all five, because every
role falls back to them. `--role <role>` on any `models/models.ts` command resolves as
that role; without it, the roster answers for the loop being resolved. The
dashboard's lineup form sends it on every call it makes — the read, the preview
and the save — because the roster that declares a loop's role lives in the
PROJECT's `.ralph/config.json` while the form edits a HARNESS checkout. Without
it a triager's form offers five stages, and `--validate` (which needs the loop's
identity as well as the role, since it keys the role by `RALPH_PROJECT_ID` and
`RALPH_LOOP_NAME`) then refuses the three-stage block the form helped write. A file from before
project keys (loop blocks at the top level) is moved under `loggd` on its first
read, values unchanged (`bun ~/ralph/models/models.ts --migrate` does it by hand);
after that a bare top-level loop block is refused. Inspect the resolved model
and runner before starting rather than copying model IDs from an old run:

```bash
bun ~/ralph/models/models.ts --list
bun ~/ralph/models/models.ts mapper --runner
bun ~/ralph/models/models.ts --list --role triager   # as a triager: its stages, its @triager block
```

Overrides are resolved by [`models/models.ts`](../models/models.ts). Change model and runner
together when moving a stage between providers. The orchestrator supports Claude
Code and Codex; executors support OpenCode, Claude Code and Codex. Mapping and
the review stages support all three runners. A runner change must preserve the stage's permissions, not just accept its model ID.

To run every stage on Codex for one launch (choose a model available to your
Codex login):

```bash
export RALPH_RUNNER_ORCHESTRATOR=codex RALPH_MODEL_ORCHESTRATOR=gpt-5.6-terra
export RALPH_RUNNER_EXECUTOR=codex RALPH_MODEL_EXECUTOR=gpt-5.6-terra
export RALPH_RUNNER_MAPPER=codex RALPH_MODEL_MAPPER=gpt-5.6-terra
export RALPH_RUNNER_REVIEW_STANDARDS=codex RALPH_MODEL_REVIEW_STANDARDS=gpt-5.6-terra
export RALPH_RUNNER_REVIEW_SPEC=codex RALPH_MODEL_REVIEW_SPEC=gpt-5.6-terra
export RALPH_RUNNER_REVIEW_CORRECTNESS=codex RALPH_MODEL_REVIEW_CORRECTNESS=gpt-5.6-terra
export RALPH_MODEL_ORCHESTRATOR_EFFORT=high
bun ~/ralph/models/models.ts --list
~/ralph/start.sh
```

The lineup editor offers the same choices for permanent configuration. Existing
lineups keep their selected runners. `effort` maps to Claude's `--effort` or
Codex's `model_reasoning_effort` on every Codex stage, and to the named agent's
`effort` on a Claude mapping or review stage. Each loop stores its own
stage efforts; for example, choose `gpt-5.6-luna` with `xhigh` in the lineup
editor. An unset effort uses the CLI default. Override a single stage with
`RALPH_MODEL_EXECUTOR_EFFORT=xhigh` (or the corresponding stage name).

Install and authenticate Codex with `codex login`; see the
[official non-interactive execution documentation](https://learn.chatgpt.com/docs/non-interactive-mode).
Codex execution and inspection require Linux with working Bubblewrap user namespaces and file authentication
in `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`). The executor receives
no project secrets, cannot write Git or loop metadata, has no MCP or web tools,
and its model-generated commands have no network access. It can edit source and
run local checks. `runners/delegate.sh --continue` resumes only that run's recorded
Codex thread. Missing prerequisites degrade through the existing fallback path.

The Codex orchestrator has the same trusted automation role as the Claude
orchestrator: it can run project gates, GitHub operations and journal publication
without interactive approvals. Ralph tracks its thread explicitly for recovery,
starts fresh threads after PR waits, and redacts events before storing them.
Live token counts come from Codex's native session records; the final exec usage
summary reconciles them without counting cached input twice.

With a Claude orchestrator, a mapping or review stage on the `claude` runner is a
named subagent (`ralph-mapper`, `ralph-review-standards`, `ralph-review-spec`,
`ralph-review-correctness`).
`ralph.sh` defines them for each run through `claude --agents`, each with the
stage's model (an alias or a full `claude-…` id), its effort, the rails in
`inspector.md`, and read-only tools plus Bash. For example, to review on
Opus 5.6 at medium effort:

```json
"review": {
  "standards": { "runner": "claude", "model": "claude-opus-5-6", "effort": "medium" },
  "spec": { "runner": "claude", "model": "claude-opus-5-6", "effort": "medium" }
}
```

Mixed lineups work too: a Codex orchestrator invokes Claude mapping/review stages
through an isolated `claude -p` process with file-reading tools, a supplied
base-branch diff, and the same model and effort. That path also requires
Bubblewrap and Claude's file credential. The usage ledger books subagent turns
under the model their transcript records, read from the session's
`subagents/` directory.

Fallback rows have independent harness and model selectors. Codex fallbacks also
offer an effort selector. Their optional settings are stored in the stage's
`fallbackEfforts` map (for example, `{"gpt-5.6-luna": "xhigh"}`); a fallback
without an effort uses the CLI default rather than the primary model's effort.

Three additive, machine-readable surfaces let a tool consume the lineup across
a process boundary without importing `models/models.ts`:

```bash
bun ~/ralph/models/models.ts --json [F]   # resolved lineup as JSON (F defaults to models.json)
bun ~/ralph/models/models.ts --schema     # allowed runners and effort per stage, agent names, alias set, model-id rules
                                   #   --role R reports R's stages, which is the set a new block must be complete over
bun ~/ralph/models/models.ts --validate F # validate a candidate config; F is a path or '-' for stdin
bun ~/ralph/models/models.ts --reviewers  # the reviewer role's resolved panel (see The reviewer)
```

`--json` prints `{ "project": …, "loop": …, "role": …, "stages": { "<stage>": { model, runner, effort?, fallback?: string[], source } } }`
with `source` one of `env`/`loop`/`role`/`project`/`default` (`role` is the
project's `@<role>` block, `project` its own `default`) and `stages` holding the
role's stages alone; a stage omits a field it does not have. `--validate`
judges the whole document (the `default` block and every project's blocks), prints `{ "valid": bool, "problems": string[] }` — the resolver's
complete collected list, not the first failure — exits 0 when valid and 1 when
not, and never writes. It reads the candidate as-is, without the environment
overrides `--json` applies, so a candidate is judged on its own.

For a read-only stage on an external runner, `fallback` is an ordered model-id
array. `provider/model` entries run through OpenCode, bare model ids through
Codex, and the Agent aliases (`opus`, `sonnet`, `haiku`, `fable`) as an ad-hoc
Agent call. A Claude fallback takes an alias only. A claude primary takes no
fallback: it runs in-session, so no harness can be missing.
The next route is tried after an unavailable or failed external inspection.

### Environment

The supervisor runs every child under the project's secrets runner with an
explicit scope — for Loggd, Doppler `loggd-web/dev` — never a per-directory
setup. It then strips `secrets.withhold` from the child environment
(`RALPH_WITHHELD_SECRETS` carries the list), and runs the project's `envCheck`
inside the project before launch, including recovery turns and redactors. A
failing check stops the child; the check must not print credentials. Loggd's
check verifies the database URLs and public API URL target its development
project.

| Loggd withholds from orchestrator children | Reason |
| --- | --- |
| `PRODUCTION_MIGRATIONS_DATABASE_URL` | Production audit belongs to CI/operators |
| `SUPABASE_SERVICE_ROLE_KEY` | No Auth/Storage admin bypass needed |
| `SELF_HOSTED_RUNNER_GH_PAT` | GitHub uses the CLI's own credential store |
| `BUILDKITE_AGENT_TOKEN`, `BUILDKITE_API_TOKEN`, `BUILDKITE_OPERATOR_TOKEN`, `RENOVATE_TOKEN` | Infrastructure administration is outside the loop's task; the operator token can retry, cancel and start builds. CI logs are read with a separate, dedicated `RALPH_BUILDKITE_READ_TOKEN`, and the ci-doctor and the pr-medic re-run failed jobs with a second, gate-only `RALPH_BUILDKITE_RETRY_TOKEN`; the host lease pauses the project's agents with a third, `RALPH_HOST_LEASE_BUILDKITE_TOKEN`, that only its supervisor process holds (see "Buildkite logs") |

It is a deny list: new secrets otherwise pass through. Review it when adding
secrets. The secrets CLI stays authenticated on the host, so a claude
orchestrator is denied it and its store by `runners/claude-orchestrator-settings.json`
(a tripwire; the executor has the same in `runners/claude-executor-settings.json`).
That file also denies listing the whole environment (`env`, `printenv`,
`export -p`, `/proc/*/environ`), which printed tokens into transcripts; the
executor needs no such rule, since `delegate.sh` clears its environment. A
listing by plain `export` is denied only when it is piped (`export |*`, also after
`;` or `&&`): Claude Code applies an exact `Bash(export)` rule to
`export NAME=value` as well, so that rule refused ordinary assignments (#910).
A bare `export` with no pipe (to a file included), or piped in a spelling the
rules do not list (after `||`, on a later line), is left to the prompts. Every
role's prompt states both rules — the only fence a codex orchestrator has,
since no settings file can be handed to one. Refusing `refuseFiles` (Loggd:
`.env.local`) prevents an accidental local override; do not work around it by
fabricating env files.

#### A dotenv file instead of a secrets manager

A project with no secrets manager can hand the loops a dotenv file:

```json
"secrets": { "runner": "dotenv", "file": "/etc/ralph/acme-app.env", "withhold": ["ACME_ADMIN_TOKEN"] }
```

`file` is absolute, or relative to the project root; the dashboard's setup
form offers it beside `none`. Every child runs under
`secrets/dotenv-run.sh <file> --`, which exports the file's `KEY=value` lines
with the shell builtin (no value ever sits in a process's argv) and execs the
command, so a file variable overrides an inherited one exactly as under
`doppler run`; `withhold` is then stripped and `envCheck` runs, the same as for
Doppler. Named secrets a role reads (`secrets/read.ts`) come from the same file.
The parser takes blank and `#` lines, an optional `export `, single-quoted
literals and double-quoted values with `\n`/`\t`/`\"`/`\\` escapes, which may
span lines.

The preflight's `secrets-file` check refuses to start when the file is
missing, unreadable, malformed (it names the line number, never the text),
tracked by git in the project, or inside the project and not git-ignored (a
coder's `git add -A` would publish it), and says which. A file that cannot be
read at per-turn probes whose refusals span at least one retry interval
(`RALPH_PREFLIGHT_RETRY_SECONDS`) stops the loop before the turn; a shorter run
is waited on, since an operator saving it clears by the next probe.

The supervisor keeps `RALPH_SECRETS_FILE` out of every child's environment,
but the file stays readable by the loop's user, and `.ralph/config.json` names
it: like Doppler's own fence, that is a tripwire, not a boundary. So do not
put a name you would `withhold` in the file at all; `withhold` strips the
environment, not the file. Keep the file outside the worktree.

#### A 1Password item

A project whose secrets live in 1Password names one item; each of its fields
is one variable, the field's label the name:

```json
"secrets": { "runner": "1password", "vault": "acme-loops", "item": "acme-app", "withhold": ["ACME_ADMIN_TOKEN"] }
```

It reads through the host's own `op` sign-in (`op signin`, or the desktop
app's CLI integration), the way Doppler uses `doppler login`: no token is
ever configured, and the dashboard's 1Password card connects by asking `op
whoami` and `op vault list`, then takes the vault picked and the item typed.
`vault` and `item` are names (or ids) of letters, digits, spaces, `.`, `_`
and `-`, with no leading or trailing space and no leading `-`, since they
become `op://<vault>/<item>/<NAME>` and `op read` accepts nothing else in a
segment; a vault or item whose name has other characters (`acme (prod)`) is
given by its id. A whoami that says signed out while `op vault list`
answers is the desktop app's integration, and connects with no account named. The preflight requires `op` on PATH, and
`ralph.sh` exports `RALPH_SECRETS_VAULT` and `RALPH_SECRETS_ITEM`.

Every child runs under `secrets/onepassword-run.sh <vault> <item> --`, which
reads the item once (`bun secrets/onepassword.ts export`, i.e. `op item get
--format json --reveal`), exports each field whose label is an environment
variable name with the shell builtin and execs the command, as
`dotenv-run.sh` does; `withhold` is stripped after it. A named secret a role
reads (`secrets/read.ts`) is one `op read --no-newline
op://<vault>/<item>/<NAME>`; a field inside a custom section, which that
reference misses, is then looked for in the whole item as the export reads it.
A field the item does not hold is absent, while a missing item or vault and a
signed-out or locked `op` are unread, so the supervisor waits and says why. A Login's or Secure Note's built-in fields (`username`,
`password`, `notesPlain`) are never exported nor read by name: only the
item's custom fields are secrets. Every failed probe of the item waits (with the usual stall
alert), never stops the loop, at startup too: a desktop app still locked after
a reboot holds the loop until someone unlocks it.
No session runs `op`, the exporter or the wrapper itself: the permission rails
deny them by spelling (`op …`, `env op …`, `/usr/bin/op …`), and the executor
also finds a refusing `op` ([executor-guard/bin/op](../executor-guard/bin/op))
first on its PATH, so `env op` and shells cannot reach the host's sign-in.

Migration generation is allowed; SQL execution and migration application remain
human-owned. The executor receives `env -i` plus its explicit allowlist and no
injected credentials. Permission files deny credential recovery tools.
The claude executor also gets `CLAUDE_CODE_TMPDIR`, a temp root this user owns
(the orchestrator's own, else `${XDG_CACHE_HOME:-~/.cache}/claude-tmp`), since
claude refuses a `/tmp/claude-<uid>` another user created; if it refuses anyway,
`delegate.sh` exits 2 (executor unavailable) rather than 4 (#571).

### CI logs: one command, either provider

```bash
bun ~/ralph/ci/ci-log.ts --pr 12                        # the failing check's reader, picked for you
bun ~/ralph/ci/ci-log.ts --pr 12 --job test --grep 'FAIL'
bun ~/ralph/ci/ci-log.ts --pr 12 --rerun                # GitHub Actions only: re-run the failed jobs once
bun ~/ralph/ci/gh-actions-log.ts --check-token --repo <owner/name>
```

`ci/ci-log.ts` is what the prompt names for a red check (#50). It hands its
arguments, unchanged, to the reader of the check's CI provider:
`ci/gh-actions-log.ts` when the failing check links a GitHub Actions run,
`ci/bk-log.ts` when it links a Buildkite build, and otherwise by the project's
required checks (a `buildkite/…` one means Buildkite). A Buildkite project
reads exactly what `ci/bk-log.ts` printed before.

`ci/gh-actions-log.ts` prints the same digest as `ci/bk-log.ts` (no `history:` or
`known:` lines) and reads through gh, so it needs no token of its own: gh's
must read Actions on the repository, which the `actions-logs` preflight
warning checks. `--rerun` re-runs the run's failed jobs once and refuses a
run that is still going, one already on its second attempt, or one of a
commit that is not the PR's head: one re-run per red, as on the Buildkite path.
A Buildkite check has no session re-run here; the prompt's retry stands.

### Buildkite logs

```bash
bun ~/ralph/ci/bk-log.ts --pr 1710                   # the build the PR's check links
bun ~/ralph/ci/bk-log.ts 2425 --full .ralph/logs     # a build number or URL; save full logs
bun ~/ralph/ci/bk-log.ts --branch mergify/merge-queue/<id>
bun ~/ralph/ci/bk-log.ts 3205 --job e2e --grep '^\[step-timing\]'  # any job's log, passing ones too
cd ~/loggd && doppler run -- bun ~/ralph/ci/bk-log.ts 2425   # by hand (injects RALPH_BUILDKITE_READ_TOKEN)
```

`ci/bk-log.ts` prints a bounded digest of each failed job: its name and step,
the command it was running, the failing tests with the first lines of their
error, a `timeout only` marker, the runner's totals and the exit line. The
prompt makes an iteration read it before any re-run or block, and quote its
failing line in a CI block.

The digest opens failed jobs only. When the evidence is in a job that passed
(a measurement a green e2e job printed, as #1898's step timings were), `--job
<step-key>` prints that job's whole cleaned log in any state, and `--grep
<regex>` narrows it to the matching lines with their line numbers.

Once the ci-doctor has scanned the pipeline, the digest also carries what the
doctor already knows. Under each failing test the store recognises:

```
   - FAIL src/feed.test.ts > Private feed controls > persists
       known: loggd #1901 — confirmed flake (timeout, 9 reds/72h), fix PR #1910 open
       known: main red since build 2701 on this test — not the diff
```

and, just before `history:`, a `known infra:` section for open infra cases (a
bootstrap failure, a long scheduled wait, a non-Buildkite required check red
across several PRs) — the three costliest by the same weight the doctor's gate
ranks cases with, then `… 2 more infra incidents in the store`, so an outage
cannot scroll the failing test out of view.

That turns the prompt's flake branch from a guess into a read of recorded
evidence, and stops a loop re-running into a flake the doctor has already
filed. It costs no API call: the lines come from
`<git-common-dir>/ralph/ci-health.json`, the same local store the doctor
writes, and a missing or unreadable one changes neither the digest nor the
exit code. `--json` carries the same thing as a `known` key, keyed by the
store's test id, `null` when the store knows nothing.

What a pull request's checks say is decided in one module,
`ci/check-reading.ts`: it reads them (`gh pr view`, or REST when GraphQL is rate
limited), takes the required list from the base branch and answers green, red,
still running or none yet. The CI wait (`ci/pr-wait.ts`) asks it on every poll
and decides only how long to wait. A check reported more than once under one
name counts in its worst state: failed, then running, then passed. When REST
returns only part of a head's checks (more than 100), a failure on that page is
red, but passes alone are never green: the wait goes on.

The readers of a commit's checks ask the same module, over REST, and each keeps
its own policy. The backoff and the park sweep take a check as passed only when
every report of that name passed: one that is failing, running, skipped or
missing, or a page that leaves checks out, clears nothing. The host lease counts
only checks that have reported, and takes a read that failed or was incomplete
as a busy host; an open PR with 100 or more checks is such a read, because
`gh pr list` shows no more than 100. `ci/check-table.test.ts` refuses a second
list of failed check conclusions in another harness module
(`ci/gh-actions-log.ts` lists failed jobs, and the dashboard keeps its own copy
under its own test).

The supervisor's CI wait reads Buildkite with the same token. A cancelled build
reaches GitHub as a failed status, so before a check counts as `red` the module
asks Buildkite about each failed one (`ci/ci-cancelled.ts`). If the build was
cancelled before any of its jobs failed, the wait goes on while another build of
the same commit is running, and otherwise ends as `cancelled`: the next session
pushes an empty commit to start a build instead of diagnosing a failure. A build
with a failed job is `red` even when it was cancelled afterwards, and so is
anything Buildkite does not answer clearly, a missing token included.

The CI wait asks GitHub the same about a failed GitHub Actions check. Marking a
pull request ready can start a second run at the same head, and the workflow's
concurrency group then cancels the first one, whose checks stay on the head as
failed. If no job of the cancelled run failed and a newer run of the same
workflow exists at that head, the wait judges the newer run's checks and goes on
until they report. The check stays `red` when a job or step of the cancelled run
failed, when there is no newer run or it ended without that check, and when the
first read of the runs fails. A summary job that runs with `if: always()`
and fails because the jobs it needs were cancelled counts as a failed job. The
pr-medic and the verifier do not ask this yet.

The pr-medic's gate and its `case.ts` (`status` and `done`) use the same reading (#605). While
another build replaces the cancelled one, the PR counts as still running and is
not handed over. With no replacement it is handed over as `cancelled: build <n>`,
and the session pushes an empty commit instead of looking for a failure. The gate
asks Buildkite only about a PR it is about to hand over as red, and not about one
that also conflicts with its base. Its PR list can be ten minutes old, so before
it claims a cancelled case it checks that GitHub still shows that failed status.

It reads `RALPH_BUILDKITE_READ_TOKEN`, a token that exists for this alone.
Create a Buildkite API access token (Personal Settings → API Access Tokens)
with **only** `read_builds`, `read_build_logs` and `read_artifacts`, for the
project's organization.
`read_artifacts` is what lets a loop download a failed Playwright run's
`-actual.png` to update a screenshot baseline after an intended layout change;
without it the loop parks the ticket for a human (loggd #2013). `--check-token`
names any of the three the token lacks, and the supervisor prints that line at
startup. Store it in the loop's secrets scope:

```bash
doppler secrets set RALPH_BUILDKITE_READ_TOKEN -p loggd-web -c dev
```

It is deliberately not `BUILDKITE_API_TOKEN`. Loggd withholds that one from
every child (see the table above) because it is a shared infrastructure
credential with wider reach; the harness never reads it. A dedicated token
keeps the loop's access to exactly "read builds and their logs", revocable on
its own.

At startup the supervisor reads it (`doppler secrets get
RALPH_BUILDKITE_READ_TOKEN` in the configured scope; a `<NAME>_SECRET` variable
names a differently spelt entry to read in place of `<NAME>`) and exports it only
after `ci/bk-log.ts --check-token` shows every scope is `read_*`. It is the coder's
one named secret: a role declares which credentials the supervisor reads by name,
what proves each one narrow, and which process gets it.
A token with any write scope is refused and stripped from the children's
environment, since `doppler run` would inject it again. No token, or a refused
one, is a one-line warning plus a `buildkite-logs` preflight warning, and the
loop starts without logs. A token Doppler could not hand over (unread, not
absent), or whose check could not reach Buildkite, is read again before each later iteration, and the first iteration
after a read that passes has the logs. An operator-set
`RALPH_BUILDKITE_READ_TOKEN` is checked the same way. The value is never
logged; the redactors strike it by name and by its `bkua_` shape.

The pipeline is `RALPH_BUILDKITE_PIPELINE`, else the project's one
`buildkite/<slug>` required check; the organization is `RALPH_BUILDKITE_ORG`,
else the one the token's 30 most recent builds are under, whatever their
pipeline; when they are under several, the one with builds of this pipeline. A
build URL supplies both. If that read fails, the error is the failure itself
(`Buildkite 503 on /builds…`), not a question about the organization.

#### The second token: the ci-doctor's retry

There are **two** Buildkite tokens, and the difference between them is the
whole of the loops' write access to Buildkite (an Actions project's retry goes through `gh`; see "A GitHub Actions project" below):

| | `RALPH_BUILDKITE_READ_TOKEN` | `RALPH_BUILDKITE_RETRY_TOKEN` |
| --- | --- | --- |
| Scopes | `read_builds`, `read_build_logs`, `read_artifacts` | exactly `write_builds`, and nothing else |
| Proved by | `ci/bk-log.ts --check-token` — every scope is `read_*` | `ci/bk-log.ts --check-retry-token` — the scope list IS `["write_builds"]` |
| Held by | the coder's and the doctor's model sessions, the doctor's gate, and an acting verifier's gate | the ci-doctor's **intake gate alone** |
| Roles | coder, ci-doctor, verifier (`act` mode only) | ci-doctor |
| Used for | reading a failed job's log and its artifacts; telling a cancelled build from a failed one | re-running one candidate flake's failed job |

```bash
doppler secrets set RALPH_BUILDKITE_RETRY_TOKEN -p loggd-web -c dev
```

The retry token is declared `targets: ["gate"]` (`roles/roles.ts`), so `ralph.sh`
exports it to `ci-doctor/gate.ts` and strips it from the iteration with
`RALPH_ENV_FILTER` — whether or not its check passed. **No model turn, of any
role, is ever handed it.** That is the fence: the doctor's gate can re-run a
job, and the model that decides what the red means cannot. A token with any
scope beyond `write_builds` is refused and stripped too, because a superset
would make the write token a drop-in for the read one. The value is never
logged; the redactors strike it by name and by its `bkua_` shape, and
`ci-doctor/retry.ts` is handed a bound `put` rather than the token, so no code
path in it can print one.

Without the token — or with one the check refuses — the doctor runs on natural
reruns alone, exactly as it did before the exception existed. The
`buildkite-retry` preflight check says which of the three states a start is in
(available / stored but withheld / absent) and never denies.

#### The third token: the host lease's agent pause

`RALPH_HOST_LEASE_BUILDKITE_TOKEN` carries **exactly `read_agents` and
`write_agents`** (`claims/buildkite-fence.ts --check-token` refuses anything
wider or narrower). Every role that may end `AWAIT_HOST` (coder, ci-doctor,
pr-medic) declares it with `targets: ["host-lease"]`: `ralph.sh` exports it
only into the subshells that run `claims/host-lease.ts acquire` and
`release`, and strips it from every iteration and gate like the retry
token. **No model turn is handed it**, since it can stop CI taking jobs. It
does nothing unless the project also names `hostLease.buildkite` in its
config. Without it, a lease drains on the checks as it did before #90.

```bash
doppler secrets set RALPH_HOST_LEASE_BUILDKITE_TOKEN -p loggd-web -c dev
```

What the gate may then do with it is capped by code, not by instruction
(`ci-doctor/retry.ts`): at most **one retry per candidate per 72-hour window**
and **six per UTC day** across every doctor sharing the store, lowerable (never
raisable) through `ciDoctor.retry` in `.ralph/config.json`; only a `flake`/`candidate` case, never
a confirmed one, a regression, an infra failure or a PR-specific one; never a
`mergify/merge-queue/*` build, an unfinished build, or a PR branch whose head
has moved off the build's commit; and only while the host is idle —
`claims/host-lease.ts`'s `readCi` reports no required check pending and no host lease
is held or queued, with an unreadable answer counting as busy. One retry per
poll at most.

That idle read costs three `gh` calls, and they are spent on the doctor gate's
own GitHub allowance (`ci-doctor/gh-budget.ts`, twelve an hour) rather than
beside it: the retry asks whether it can afford them before reading, reports
what it reserved, and the poll records it on the same ledger as its own reads.
An hour with no room left makes no retry, which is the right way round — the
ceiling is what protects the account. It is asked LAST, after the local
host-lease file and after the eligibility rules, so a poll with nothing to
retry and a poll on a busy host both cost nothing — and the Buildkite
organization is resolved lazily, once per process (a failed lookup is asked again) and only when there is a
retry to make, for the same reason. The gate logs the retry's outcome only
when it CHANGES: both "nothing to retry" and "the host is busy" are steady
states, and either repeated every five minutes would bury the lines that
matter.

**The retry needs the read token too.** `resolveOrg` finds the organization by
listing builds, which a `write_builds`-only token cannot do, so a doctor with
the retry token and no read token makes no retry at all. In practice this costs
nothing — the doctor's gate already requires the read token to find a case —
but it is why the gate checks for both.

The window in "one per candidate" is the store's own: the guard is the retried
job's row, and `ci-doctor/scan.ts` prunes rows older than 72 hours. A test that
is still a candidate three days after its retry may be retried again, which is
a second measurement of a test that has stayed unexplained for three days
rather than a cap that leaked. The six-a-day ceiling bounds it either way.

A retry can **confirm** a flake and can never, by itself, convict one. The next
scan records the retried job, a pass gives `classify.ts` its "same tree, both
colours" rule, and a second red is a `retried: true` row that every rule leaves
out of its evidence.

#### A GitHub Actions project

A project none of whose required checks is a `buildkite/<slug>` one, and that
sets no `RALPH_BUILDKITE_PIPELINE`, runs GitHub Actions (#52), and the doctor
reads that instead — the same rule `ci/ci-log.ts` routes a red log by. Its scan
lists the repository's completed workflow runs created in the last 72 hours,
reads the jobs (every attempt) of each run updated since the last poll, and
reads each newly failed job's log once. One run is one build; a job a re-run
replaced is a retried job. A run with no job named like a required check
(CodeQL, Dependabot, Pages) is not the project's CI and is not a build, so a
green side workflow cannot call a red main green. `RALPH_ACTIONS_WORKFLOW`
(a workflow file or id) narrows the listing to one workflow.

No token of ours is involved: every read goes through the host's own `gh`
auth, and so does the retry, which re-runs one failed job
(`repos/<repo>/actions/jobs/<id>/rerun`) under the same `ciDoctor.retry`
ceilings, idle check and one-per-candidate guard as the Buildkite one, and
charges its POST to the gate's allowance. A host whose `gh` cannot write
Actions gets a `fault` per attempt, inside the same six-a-day ceiling; set
`ciDoctor.retry.perDay` to 0 to turn the retry off. Unlike the Buildkite
scan's reads, which are no GitHub calls, the Actions scan's are charged to the
gate's allowance too — every list page, jobs read and log read, also on a poll
whose scan failed part-way: on an idle repository they are one list call and
one jobs call a poll. A project with neither required checks nor
`RALPH_ACTIONS_WORKFLOW` is not scanned (nothing tells its CI from a side
workflow), and a look-back holding more than ten full pages of runs fails the
poll rather than skip the oldest; narrow it with `RALPH_ACTIONS_WORKFLOW`.

### Watch it

```bash
~/ralph/status.sh
~/ralph/status.sh -w
bun ~/ralph/loop/observe.ts --once
bun ~/ralph/loop/observe.ts --json
bun ~/ralph/loop/timeline.ts
bun ~/ralph/loop/timeline.ts --iteration 3
bun ~/ralph/loop/timeline.ts --json
bun ~/ralph/runners/runner-failure.ts status --json
bun ~/ralph/loop/loop-state.ts status
bun ~/ralph/loop/loop-state.ts unattended --json
```

`unattended` lists the loops that died rather than decided to stop — a
`failed` ending, or a dead supervisor with none — and have stayed down past 30
minutes (`RALPH_UNATTENDED_AFTER_SECONDS` overrides), as `loop`, `stopKind` and
`downSince`. It sees only the worktrees of the clone it runs in. While a live
supervisor has no record yet — a fresh start before its first `record` — it
cannot name anybody, so it exits 3 with nothing on stdout and a line on stderr
instead of printing an empty list; pr-medic's gate reads that as a failed read
(adopts nothing, hands nothing back) and `push.ts` refuses (#287).

A read for one run (`--run`, and every `loop-state.ts status`) opens only the
event logs that can be that run's, told by the pid and the start time in their
names, or by its age for a log with another name, so a loop with no log yet
normally costs one directory listing (#1205). A run id that does not end in a
start time and a pid is looked for in every log.

`loop-state.ts status` needs only the last activity of each log, so it parses
the log's last 64 KB and searches the bytes before them for a later receipt
time. When the tail does not prove the answer (no activity of the run in it, or
a later one before it) it parses a larger tail, and in the end the whole log.
`observe.ts` and `timeline.ts` use every event and always parse the whole log.

Use the timeline to correlate stages and the failure record to distinguish a
runner denial, provider outage, timeout, or model-level stop. Absence of a signal
is unknown state, not successful execution. A turn that ends in an error of its
own (an expired login, a provider failure) is recorded under that kind, or as
`runner-error` with its text when no pattern knows it, and when it stops the
loop on a missing sigil the `no-sigil` stop quotes it: `ended without a sigil
(authentication: Failed to authenticate: …)`. Logs and durable state live under
the project's `.ralph/logs/`; they are gitignored and scoped to the worktree/run.

Keep stderr separate from model prose. Transcripts must be redacted before
persistence, with the same injected environment available to the redactor as to
the child. Observability must not gain write/network permissions merely to
inspect another stage. Do not publish raw credential-bearing logs.

Events are redacted one string or number at a time, so every line of the
timeline and of a stage's `.jsonl` log stays valid JSON. An event the redactor
cannot make safe is replaced whole by
`{"type":"invalid","raw":"[redacted:event]"}`, which the timeline lists as
`invalid event`, and the renderer goes on to the next one.

### Token reporting

```bash
~/ralph/usage/usage.py --step peek --no-record
~/ralph/usage/usage.py --step review --md
~/ralph/usage/usage.py --step review --json
```

`--no-record` inspects without advancing the baseline. The normal command records
step, iteration, and run usage. `--json` prints the same `step`, `iteration`, `run`,
and `context` scopes as one raw-number object (`input`, `output`, `cache_5m`,
`cache_1h`, `cache_read`, `input_total` per scope) for a panel or script to
consume; `context.window` is `null` when the model is unknown. Preserve
run/session attribution and existing GitHub provenance footers; do not infer costs
or context limits from old transcripts.

### Loop speed

```bash
bun ~/ralph/loop/speed.ts report                       # per project and loop
bun ~/ralph/loop/speed.ts report --since 2026-10-01 --json
```

Every coder loop appends to `<git-common-dir>/ralph/speed/<loop>.jsonl`: the
frontier's claim, each iteration's start and end (with its sigil and the seconds
it spent in a PR wait or the host lease), and `handed-off` / `merged` /
`blocked` / `released` from `tracker/tracker.ts`. The report gives, per project and
loop, the tickets handed off, median and p90 claim-to-hand-off (first claim to
the hand-off, however many iterations), median active time (iterations only,
the supervisor's PR waits, host lease and operator holds taken out; a wait the
model runs inside its own turn still counts as active) and the slowest tickets.
`tracker/tracker.ts done|handoff <n> --pr <url>` carries the PR into the ledger. A write that fails is a line in the
supervisor log; it never stops an iteration. `RALPH_SPEED_DIR` moves the
ledger, which backtest trials use to keep their own: the scorecard's agent arms
report the same claim-to-hand-off beside the human's open-to-merge.

### Delegated code generation

```bash
~/ralph/runners/delegate.sh <brief-file>
~/ralph/runners/delegate.sh --continue <brief-file>
~/ralph/loop/inspect.sh <stage> <brief-file>
```

A successful executor exit does not prove its changes correct: review the diff
and run appropriate checks. Exit 2 means unavailable, 3 invalid usage/lineup,
and 4 an error or timeout; inspect partial work before retrying.

A runner account's usage limit is remembered until it resets (#78, #631). When a run
fails with a runner-sourced `usage-limit` signal (the runner's own error, never
the model's prose or a tool's output), that call still exits 4, and
[runner-limit.ts](../runners/runner-limit.ts) writes a mark keyed by the runner and its
account home: `CODEX_HOME` (default `~/.codex`) for codex, `CLAUDE_CONFIG_DIR`
(default `~/.claude`) for claude, each resolved with `readlink -f`, and the
runner name alone for opencode. While the mark lasts, `delegate.sh`'s preflight
prints `delegate: <runner> usage limit until <time>` and exits 2 without
starting the executor, so a limit that lasts weeks costs one failed call
instead of one per slice. Another account of the same runner is not
affected. The marks live in one per-host JSON file,
`RALPH_RUNNER_LIMIT_FILE` (default
`${XDG_STATE_HOME:-~/.local/state}/ralph/runner-limits.json`), because one
account serves loops on several projects. A missing, unreadable or malformed
file, or a mark in the past, means no limit.

The mark lasts until the reset time the runner's error names, plus two minutes,
and never more than 31 days. It reads the two forms Codex prints, in the host's
timezone: `try again at Dec 22nd, 2026 11:32 PM` and, on the last day,
`try again at 11:32 PM`. An error that names no time, a time already past or one
in another form gives a mark of 60 minutes, and so does a limit on one model
(`usage limit for <model>`), since the account's other models still work. To retry early, for example after
buying more usage, delete the marks file; that clears every mark on the host.

Each round runs under a time budget ([executor-budget.ts](../runners/executor-budget.ts)):
25 minutes by default (`RALPH_DELEGATE_TIMEOUT`, in seconds), or what the
brief declares on a `Budget: 1800s` / `Budget: 30m` line, held between 2 minutes
and `RALPH_DELEGATE_MAX_TIMEOUT` (40 minutes by default). The executor is told
its deadline and a wrap-up point at 80% of it, after which it stops verifying
and leaves the diff. `runners/delegate.sh` prints the budget, the wait it needs, and a
done-file (`<log>.exit`) holding its exit code once it ends. On a timeout it
also saves the partial diff to `<log>.partial.diff` and prints the executor's
last activity. `ralph.sh` raises the orchestrator's `BASH_MAX_TIMEOUT_MS` above
the largest budget, so the orchestrator never needs a shorter shell timeout to
wait on a delegation. The permission
files and [coder.md](../prompts/coder.md) (with the project's coder fragment) define
executor rails; [inspector.md](../prompts/inspector.md) and the read-only harness
configuration define inspection rails.

Repo-wide verification is refused to the executor by the harness, not only by
the brief. `executor-guard/bin` shims `bun`, `bunx`, `node`, `npx`, `npm`,
`pnpm` and `yarn` first on the executor's PATH (mounted inside Bubblewrap for
Codex, prepended by `runners/delegate.sh` for the other runners), and
[executor-guard/guard.ts](../executor-guard/guard.ts) judges what each command
would run — expanding package scripts — before the real binary starts. Builds,
e2e, dev servers and watchers are refused outright; test runners and linters
are refused with no file target or with `.`/a top-level directory, so
`bun run test` and `bun lint` fail at once with a message pointing at targeted
checks, while `bun run test path/to/a.test.ts` runs normally. A project adds
its own commands with `executorGuard` in `.ralph/config.json`. The guard is a
tripwire against a model ignoring its brief, not a boundary: the real binaries
remain reachable by absolute path.

Read-only stages must stay confined to the checkout and unable to write through
shell redirects, Git options, metadata, or credential-store paths. A harness's
sandbox label alone does not establish those guarantees. Verify changed harnesses
with the existing inspection/delegation tests.

### When a runner never reaches the model

Inspect its failure record before widening a timeout. The OpenCode watchdog
separates a pre-request startup stall from a healthy long-running request; it
must not kill a process that is making progress or belongs to another invocation.
The implementation owns its signals and bounded retry policy.

```bash
RALPH_OPENCODE_FIRST_STREAM_SECONDS=120 ~/ralph/ralph.sh
RALPH_OPENCODE_STALL_SECONDS=180 ~/ralph/ralph.sh
RALPH_OPENCODE_WATCHDOG=0 ~/ralph/ralph.sh
```

Disabling the watchdog removes recovery, not the underlying stall. Inspect the
current defaults in the runner wrapper before changing them.

OpenCode 2.x (2.4.6 on the loop host) changed the CLI the wrappers drive:
`run --dir` and `--pure` are gone, so `runners/opencode-run.sh` changes into
the checkout instead, and every run passes `--standalone`. Without it a run
attaches to a shared `opencode serve` service, which ignores the
`OPENCODE_CONFIG` the read-only and executor rails are written to and fails
with `Agent not found`. The credential check (`opencode auth list`) and the
model catalog (`opencode models`) run standalone too: through the service
they start one as a side effect, and fail outright when another home's
service already holds its port. The watchdog attributes a 2.x run by its `location
services booted directory=<root>` log line, as it did a 1.x run by `creating
instance`.

### GitHub side

`ready-for-agent` makes an unassigned ticket eligible. `<loop>-wip` is an active
claim, `<loop>-blocked` needs human attention, and `<loop>-done` records completion.

`priority:urgent` is the frontier's one priority lane. An eligible ticket that
carries it is offered before every other READY NOW ticket, and within a
staffing group it is picked over a sibling that frees more work. It reorders
and nothing more: a claimed, stuck, blocked, spec or `--exclude`-fenced ticket
stays unofferable, and an urgent ticket whose staffing group already has one in
flight waits like any other. A `--exclude`-fenced ticket (the plan's Out of
scope list) that is not in flight does not hold its staffing group either: the
group offers its next sibling, and the claim is refused with `staffing group
held by #n` if another loop or a person took one of the group since. Jav
difficulty routing filters after the ordering but **exempts** a `priority:urgent` or `ci-health` ticket that carries no
difficulty label at all (felipearos/ralph#233), so such a ticket is still
offered — the lane would otherwise be the one thing routing hid, which is the
opposite of its purpose. See
[Jav: difficulty routing](#jav-difficulty-routing). Both terminal views name it — `READY NOW`
tags the ticket `URGENT`, under `--tree` too — and both JSON surfaces, the
`--json` report and `--take-one`'s line, carry `urgent: true` on it and only on
it. The dashboard's panel reorders with them but shows no tag: its contract
narrows the report field by field, and adding one belongs with the panel.

The ci-doctor writes the label, and it is the only role that does. Its
regression path (`ci-doctor/revert.ts`, felipearos/ralph#162) adds
`priority:urgent` as a second write on top of the `ci-health`,
`ready-for-agent` and `bug` that `fileForCoders` applies, and takes it off
again with `revert.ts retire` once the case has retired and main is green — a
lane full of regressions that were fixed days ago puts nothing at the front of
anyone's frontier. No triager may touch it (`NEVER_TOUCHED_LABELS`).

The loop identity comes from `RALPH_LOOP_NAME` or its worktree's `.ralph/loop-name`.
The roster is the project's: `loops` in its `.ralph/config.json` (one lowercase
word each, unique, non-empty, and required). Loop names may repeat across
projects.

Each loop holds a role — [Roles](#roles) has the two roster forms and what
each role does. What matters on this side is that every claim fence reads
every name whatever its role, so a triager's `tria-wip` keeps coders off that
issue and a coder's `-wip` keeps the triager off. The supervisor exports the
loop's role as `RALPH_LOOP_ROLE`; `RALPH_PROJECT_LOOPS` stays names only.

A claim has two halves, and both fence a `--take-one`: the `<loop>-wip` label
GitHub holds, and the durable lease in `claims/claim-lease.ts`'s store. **A dry run
reads the lease too** (felipearos/ralph#328). It used to read only the label, so
a lease that outlived its label — a loop that parked its ticket `<loop>-blocked`
while its supervisor kept renewing — left the gate reporting `work available`
for a ticket that every iteration then failed to claim: on 2026-10-17 loggd's
triager spent about 40 of its 50 iterations that way. The dry run now obstructs
exactly where the real claim refuses, in the same words
(`lease <status> for issue #<n>`), and the gate waits instead. It never
obstructs on the asking loop's own lease (both `run` and `loop` must match),
an expired lease is still offered even with no label on the issue, and a store
that will not parse falls back to offering the ticket rather than fencing every
loop off every candidate.

A run holds one **unit** at a time, not one ticket (#282). A triager's routing
batch is claimed one ticket after another, and each lease records the ticket
the unit is named by; claiming the next unit ends the run's other leases, but
never those of the unit it is claiming, and the heartbeat renews every lease of
the unit the run is working. `bun ~/ralph/claims/claim-lease.ts release <n>`
drops this run's lease on `<n>`; with `--unit` it drops every lease of the unit
`<n>` names, which is how `triage-apply.ts` releases a whole batch. Both wait a
bounded while (about 10 seconds) for the claim lock a `--take-one` may be
holding, then fail with "the lease store was locked; try again".

A role also declares its **intake**: which command the supervisor runs to decide
whether to spend an iteration, and which of the frontier's buckets that
iteration may claim from. `--intake-gate-of <loop>` prints the first — a coder's
and a triager's is `frontier/frontier-gate.ts`, the ci-doctor's is its own, because its
case is a red build and the backlog cannot see one. For the second,
`bun ~/ralph/frontier/next.ts --take-one --role <role>` offers a coder the
frontier's READY NOW picks (the default, and unchanged without the flag) and a
triager the tickets difficulty routing strands; the ci-doctor takes nothing off
the frontier and claims its issue by number instead, with
`bun ~/ralph/claims/claim-lease.ts claim <n> [--label <loop>-wip]` — the same claim
lock, the same `-wip` and the same lease, exiting 3 when the issue is already
held. "Already held" includes by the claiming loop itself: the fence reads every
roster claim label without excepting the caller's, so a loop resuming its own
work reads the label rather than re-claiming it, and `--label` is refused unless
it is one of the roster's. `--role` is only accepted with `--take-one`; the
rendered frontier and `--dry-run --json` always picture the whole backlog.

The same descriptor says **how often that gate asks** and **which questions it
asks at all**. `--poll-seconds-of <loop>` prints the interval `start.sh` uses
when the start line names no `RALPH_WAIT_FOR_WORK` — 300s for a coder or a
ci-doctor, 600s for a triager, whose bucket answers "what has nobody looked at"
and so cannot change as fast as a coder's frontier (with no loop named it
answers for the roster's first, as `ralph.sh` itself defaults). And a role that
may never hand back `AWAIT_PR` opens no pull request, so its gate spends no
`gh pr list`: for such a role a dirty worktree is not recovery work either but
a violation of its own `clean-detached` invariant, named in the gate's waiting
line and repaired by the supervisor whenever an iteration next ends.
Difficulty routing (Jav) narrows a coder's intake only. Whichever gate answers,
the supervisor reads its outcome file ("The outcome file") the same way and hands
the `case` field to the iteration as `RALPH_INTAKE_CASE`; a pr-medic's case also arrives as `RALPH_INTAKE_PR` and `RALPH_INTAKE_REASON`, and a verifier's arrives as `RALPH_INTAKE_PR` and `RALPH_INTAKE_OFFSET_HOURS` too (`verifier/checkin.ts` reads those first and falls back to the case text, which is all a supervisor started before #318 hands over), and a sentinel's as `RALPH_INTAKE_REPORTER` and `RALPH_INTAKE_ISSUE_ID` (`sentinel/issue.ts`, the same fallback, #319), and a reviewer's as `RALPH_INTAKE_PR` and `RALPH_INTAKE_HEAD` (`reviewer/review.ts`, the same fallback, #317). The ci-doctor's prompt reads
it as the first thing it does (`prompts/ci-doctor.md` §0), because a red build
is not a ticket number it could look up; a coder's prompt reads the backlog and
ignores it.

The ci-doctor's gate (`ci-doctor/gate.ts`) answers the same way, from a
different question, on the gate runner (#320; "The gate runner"): it runs one Buildkite poll into the ci-health store
(`ci-doctor/scan.ts`) and hands over the first of six cases — its own open pull
request, its own unfinished claim, a regression on `main` with no open
`ci-health` issue, a coder ticket parked on a flake that has since been
confirmed or fixed, the confirmed flake with the highest 72-hour cost
(`mainReds×3 + dequeues×2 + redBuilds`), or a fixed flake that came back. Three
things deliberately start no iteration: an **infrastructure** case, which the
doctor has no operator token to fix and which is pushed once per signature as a
`ci-incident` and then sat out; a flake still short of confirming evidence; and
a case another doctor already holds. Every case it hands over is described by
fields in the outcome file: its own pull request names that PR as the one the
backoff watches (`watch_pr`) and marks the work held (`held=yes`, which a
usage drain takes), its own unfinished claim is marked held, and every other
case carries neither.

Two bounds make it safe to poll forever. A **case lease** in the store
(`ci-doctor/case-lease.ts`, 120 s, renewed by the heartbeat) is what stops two
doctors being handed one flake — the case is not a GitHub object, so there is no
label to claim. And a **GitHub budget** (`ci-doctor/gh-budget.ts`) of twelve
`gh` calls per idle hour, per doctor, persisted in the store so a restarted gate
gets no fresh allowance: three fifteen-minute cadences (open pull requests with
their check rollup, the `ci-health` registry, one OR'd search over every coder's
`-blocked` label) plus one read of each newly parked ticket's block comments,
recorded as a `parked:<n>` case so a ticket that stays parked is not read twice.
The comments are read again only when the ticket is parked again: a parked search
that succeeded and was not cut at its limit (100) drops the case of every ticket
it no longer lists, and the next search that lists the ticket reads its newest
block. A block older than the ticket's latest unpark is already answered, so it
does not count. A failed, skipped or full search drops nothing. A ticket released
and parked again between two searches keeps its old reading; the gate does not
search while its own iteration runs or the doctor is stopped, so that gap can be
hours. A cadence is stamped
only when its read succeeds, and a read with no cached answer yet — `--once`, or
a restarted gate — is always attempted, so only the ceiling ever refuses one.

A throttled read starts no iteration at all, before any of the six priorities
are considered: the model would otherwise be handed a store whose GitHub half
the gate could not refresh. It then waits five minutes, or whatever GitHub asked
for when it said — which is only when the message carries it, since
`classifyRateLimit` reads `retry-after` off response headers and neither
`gh pr list` nor `gh issue list` can be asked for them.

A role finally declares the five behaviours the supervisor used to hold for a
coder alone (`roles/roles.ts`; `bun ~/ralph/roles/role-behaviour.ts --json <role>` prints
what a given role answers, and `--export <role>` the shell `ralph.sh` evals):

- **Sigils**, and the recovery text that offers only those. A sigil outside the
  role's set is not read at all — it takes the missing-sigil recovery turn, and
  a second such ending stops the supervisor as a no-sigil death does. A triager
  may end `DONE`, `ALL_BLOCKED`, `RETRY_LATER` or `NEEDS_TRIAGE`; the ci-doctor
  has the coder's set minus `COMPLETE`, since the branch it watches is never
  drained.
- **Phases.** Off for the triager: no `phase_resume`, no ledger under
  `.ralph/logs/phases/`, no `PHASE` handling, and no phase on its records. On
  for the ci-doctor, which reuses the coder's five for the fixes it opens.
- **Secrets**, each with a check command and a target. `iteration` reaches the
  model session; `gate` reaches the role's intake gate alone and is stripped
  from the iteration, which is how a credential that can retry a build stays
  out of every model turn. A declared name must also be listed in
  `runners/runner-signals.json`'s `never.except`, or the redactor does not know it is a
  credential; `roles/role-behaviour.test.ts` fails if one is missing. A secret whose check refuses it — or that has no checker
  yet — is withheld with a one-line warning, never a stop (one that could not ask
  its service exits 75 and is run again later), and another role's
  declared secrets are stripped by name, because the manager injects the whole
  scope into every child. The triager is given no application environment at
  all, and the project's env check is skipped with it.
- **An invariant** on the worktree the role must leave behind. The triager's is
  `clean-detached`: nothing uncommitted, HEAD detached at the base branch. A
  base that moved during the iteration is not a violation: every worktree shares
  the remote-tracking ref, so another loop's fetch moves it, and a clean,
  detached HEAD that is an ancestor of the base is moved forward quietly, with
  no patch and no notification. A violation saves the diff against the base ref to
  `.ralph/logs/<role>-violation-<ts>-<pid>.patch` (so a commit the role should
  never have made is in it too), detaches before resetting so a branch it
  wrongly created is abandoned rather than rewritten, pushes a `role-invariant`
  notification and carries on; a role with no invariant (a coder, whose whole
  job is a branch) is never touched.
- **The host lease.** A role that runs no local gates takes no part in it: it
  never holds the host, is never held waiting for one, and cannot ask, since
  `AWAIT_HOST` is not among its sigils.

Existing owned PRs and unfinished claims are recovered before new work. Never
remove another live loop's claim to take its ticket. After a merge, finalization
must clear the issue's in-flight claim and finish the provenance/usage handoff;
a merged PR alone is not proof that cleanup completed.

`main` merges only through a merge queue (Mergify, configured in the project's
`.mergify.yml`). An iteration never runs `gh pr merge`: it comments
`@mergifyio queue` on a green PR and then runs `bun ~/ralph/ci/merge-wait.ts <pr>`,
which polls the PR and exits 0 only on `MERGED`. Its other exits — dequeued,
closed, timeout, unreadable — are findings to act on or hand off, never a
merge. Being behind the base branch is no longer a reason to rebase; the queue
builds the combination itself, and a rebase is reserved for a real conflict.

### Handing a PR to the merge queue

Off unless the project sets `mergeHandoff`. Without it a coder waits for the
merge (`AWAIT_PR <pr> merge`) before it takes its next ticket. With it, the
session enqueues the green PR and runs:

```bash
bun "$RALPH_HOME/claims/merge-handoff.ts" handoff <pr> --issue <n> [--retire <slug>:project|harness]...
```

Exit 0 means the PR is handed over: the ticket stays open with `<loop>-done`
and neither `<loop>-wip` nor `ready-for-agent`, so no loop can claim it and
what it blocks stays blocked; the lease is dropped; the PR carries
`merge-handoff`. The session posts its token footer, detaches, journals and
ends `DONE`. Any other exit (3 refused, 75 throttled, 1 a failed read or
write) means it is not handed over, and the session waits for the merge as it
always did. It refuses a PR that is not green, conflicts, is a draft, carries
`hold` or another loop's `-wip`, has an open review thread or came back from an
earlier hand-off, and a loop already at `maxOpen`.

The `merge-handoff` label goes on last, and a write GitHub answers with an error
may still have landed, so on a failure the labels are read again: on it, the PR
is handed over (0); not on it, it is not (1). When they cannot be read the label
is taken off (1). When that fails too the command exits 0, since letting go
leaves one owner either way: with the label the sweep has the PR, and without
it the loop's gate offers the PR before new work and it is handed over again.

A queue rule that enqueues green PRs by itself can take the PR between two polls
of the CI wait. The wait then ends `green`, so the session still gets its turn
to hand the PR over; without the hand-off it waits on for the merge.

From there `merge-handoff.ts sweep` has it. Every supervisor runs it before it
asks its gate, and the coder's and the pr-medic's gates run it while they wait,
at most once per `RALPH_MERGE_HANDOFF_SWEEP_SECONDS` (120) for the whole clone.
It never starts a model, and a sweep that fails is one log line.

| The PR | Whose it is | What happens |
| --- | --- | --- |
| is in the queue | the queue's | nothing; past 3 hours a person is told once |
| merged | the sweep's | `tracker.ts done`, the learnings named with `--retire` retired, `<loop>-done` on the PR, the `pr-merged` push |
| is red, conflicting, or out of the queue 10 minutes after it was enqueued | a running pr-medic's | the sweep adds `merge-rescue`, and the medic's gate adopts it although its loop is up. After the medic's `done` the sweep enqueues the new head, once per head |
| is out of the queue because Mergify's own checks timed out (`CHECKS_TIMEOUT` in its status comment) | the sweep's | `@mergifyio requeue` on the unchanged head, once per head; the next time it is the medic's, as above |
| is in that state and a medic put it down to wait on another PR (`waits-on-pr`) | nobody's until that PR closes | nothing, while a medic is running; past 3 hours a person is told once for that PR and head. When the other PR closes, or a push ends the wait, a medic has a full hour again to take it; when nothing shows when the wait ended (the label taken off by hand, a push that started no check), the hour starts at a comment the sweep makes |
| is in that state and no medic is rostered or running, none took it within an hour, or it was rescued twice already | its own loop's | the hand-off is undone: labels off, `ready-for-agent` back on the ticket, and the loop's gate offers the PR before new work, as it does any PR of its own. If that loop is not running, a person is told |
| has open review threads, or checks still running after 3 hours | its own loop's | the same |
| is held by a medic that stopped | its own loop's | the same, once that medic's lease has lapsed. If the lease store cannot be read, a person is told once and it waits |
| was closed without merging | a person's | the ticket goes `<loop>-blocked` with a `blocked:` comment, and a push, once per closing |
| is a draft, or a medic marked it `<medic>-blocked` | a person's | told once; readying it, or taking the label off, puts it back in the sweep |
| carries `hold` | a person's | nothing until the label comes off |

Only one of them ever pushes: the owner's gate skips a `merge-handoff` PR, the
medic pushes only while the PR carries `merge-handoff`, `merge-rescue` and its
own `-wip`, and the sweep gives a PR back under the lock medics claim with. A PR
that came back is not handed over again.

What it does not see: medics and loops are looked for on this host and in this
clone, so a medic elsewhere counts as not running. While no loop of the project
runs, nothing sweeps: the queue still merges and `Closes #<n>` still closes the
ticket, and the next loop to start finishes the labels.

**Turning it on.** Merge the config change, then restart the pr-medic and each
coder once, between iterations. A supervisor reads the setting at start, from the
checkout it has fast-forwarded to, so the log must say `fast-forwarded it` or the
worktree must already have the change. One that starts on an unfinished claim or
uncommitted work stays on its old checkout and keeps the old setting: restart it
again once that ticket is done. A coder not yet restarted waits for its merges as
before, and a medic not yet restarted takes no rescues.

**Turning it off.** Set `maxOpen` to `0`, merge that and restart the same way,
wait until no open PR carries `merge-handoff`, then remove the block and restart
once more. Removing it at once is safe too,
if the pr-medic is restarted before the coders, so it adopts nothing new:
the label stops meaning anything, and each loop shepherds its own PRs again. The
tickets of PRs that merge after that keep `<loop>-done` from the hand-off; on a
tracker that does not close from the PR, close them by hand.

### No external review gate

A merge needs only §5 step 6: every required check green, no conflict, and no
open review thread. Until 2026-12 this repository also waited on a finished
Qodo review of the head (`review/qodo-review.ts`, a `CODEX` section in its
`.ralph/prompt.md`, and a Code review Slot on the Connectors page). Qodo's
trial ended, so all of it was removed rather than switched off: a gate on a
reviewer that no longer answers would only hand every PR to a person after
its 30-minute budget. A project whose reviewer leaves review threads (as
loggd's Codex does) is already covered by step 6's thread check.

### Controlling a loop

```bash
bun ~/ralph/loop/controls.ts status --json
bun ~/ralph/loop/controls.ts poll
```

A command reaches a loop one way: its **local inbox**, which needs nothing but
the loop's worktree. The dashboard writes it, an operator can write it by hand,
and an enabled plugin can write it through its `inbox` hook. One command is one
file, written atomically (temp file, then rename) as
`.ralph/control/inbox/<id>.json`:

```json
{"version":1,"id":"pause-1","command":"pause","loop":"ralph","run":"<RALPH_RUN_ID>","why":"frontier needs triage"}
```

`id` is the idempotency key, shared by every writer, so the same command
delivered twice is applied once. `run` is optional: a command naming a run is
refused `needs-reconfirmation` once that run no longer holds the loop, and one
naming no run is addressed to whoever does. Once its record is written
(`.ralph/logs/controls.json`), the poller moves each file to
`.ralph/control/processed/` with `<id>.outcome.json` beside it. A malformed
file is moved aside as `malformed` and never holds or stops the loop.

The commands are `pause`, `resume`, `stop`, `request-approval`, `approve`,
`deny`, `arm-gate`, `disarm-gate`, `retry`, `abandon`, `release` and `reload`. Pause, resume, stop
and reload take effect between iterations. They do not interrupt an in-flight model turn. Approval
controls answer a pending `request-approval` hold; they do not grant unrelated
task permissions. A command for an old owner must not silently control a new
run. Inspect the recorded outcome: an unreachable owner is not a confirmed stop.
Repeated delivery must not repeat an already applied command.

A poll answers with its first line and its exit status: 0 go on, 10 hold, 20
stop, 30 run a phase again, 40 reload. `reload` has the loop
[replace itself with the newest harness](#moving-running-agents-to-the-newest-harness).
A stop and a hold go before it, so a paused loop reloads when it is resumed; a
loop of a sleeping project reloads and stays asleep. Only a `ralph.sh` that
polls with `--can-reload` is answered 40. One started before there was a reload
shares this script and does not know that status, so its poll refuses the
command and says to stop the loop and start it again, once.

A poll of the controls can fail: a full disk, no memory for `bun`, a harness
checkout in the middle of an update. A loop that is not held goes on. A loop
that is held (a pause, an approval, or its project asleep) stays held and polls
again, for as long as it takes; only a poll that answers releases, stops or
retries it. (A supervisor that has just started is not held until its first poll
says so.) After `RALPH_CONTROL_BLIND_ALERT_SECONDS` (default 600; anything but a
non-negative whole number refuses the start) of failed polls in a row, one high-priority `control-blind` notification names the loop
and the error. Until a poll works again a `resume` or a `stop` does not reach
the loop, so fix the error it names, or end the loop with **Stop now**.

A pause and an open question (a gate's, or a `request-approval`) do not
cancel each other. Pausing a loop that is waiting for approval keeps the
question under the pause, and `approve` or `deny` still answer it while the
loop is paused: approve leaves it paused with the gate answered, deny stops it
as blocked and lifts the pause with it. A `resume` over a paused question lifts the pause and puts the
question back; it never answers one, so a `resume` sent while the loop is
waiting for approval is refused with a pointer to `approve` or `deny`. A
scheduled or hand-sent `resume` therefore cannot walk a loop past a gate.

### Putting a project to sleep

```bash
bun ~/ralph/loop/project-sleep.ts sleep --why "overnight: CI is being migrated"
bun ~/ralph/loop/project-sleep.ts status
bun ~/ralph/loop/project-sleep.ts wake
```

Run from any checkout of the project, these softly pause **every** loop of
it at once: coders, the triager, ci-doctor, pr-medic, sentinel and the rest.
Each loop finishes the iteration it is in (the PR it is shipping, the ticket
it is halfway through), then holds before its next one, as if paused (`sleep`
in its pane, `paused` on the dashboard). A loop idling in its gate or a
backoff hands back and holds too, so it does not claim new work. Waking the
project lets them all go on at their next poll, every
`RALPH_CONTROL_POLL_SECONDS`. The dashboard's moon button (**Sleep project**) does
the same thing.

The sleep is one marker, `ralph-sleep.json` in git's common directory beside
the claim leases, so every worktree of the repository shares it, and every
[repository of the project](#a-project-with-several-repositories). Loops started
or restarted while it stands hold at their first checkpoint. It is read at
each poll and never copied into a loop's own control record, so there is
nothing per loop to clear after a wake. An operator's own `pause` of one loop
is a separate instruction: it outlives a wake, and a `resume` does not wake
one loop of a sleeping project. A stop still ends a sleeping loop. A marker
that cannot be parsed counts as awake.

A sleep can end by itself:

```bash
bun ~/ralph/loop/project-sleep.ts sleep --until 2026-12-07T08:00-03:00
bun ~/ralph/loop/project-sleep.ts sleep --until 2026-12-07T08:00
bun ~/ralph/loop/project-sleep.ts sleep --for 4h        # or 90m, 2d
```

`--until` takes a time with an offset (or `Z`) as it is; a bare local time is
read in the dashboard's global **Time zone** setting, or in the host's zone
(`TZ`) when that is Automatic. `--for` counts from now. Either is stored in the
marker as `until`, a UTC instant, and `status` (and the loop's pane) says
`wakes 2026-12-07 08:00 -03`. Nothing has to run at that time: each loop reads
the marker at its next poll after it, finds the sleep over and goes on, so the
project wakes by itself. A wake time that is not in the future, both flags at
once, or a value that does not parse exits 64 with nothing written. Changing a
wake time is a wake and a new sleep: a second `sleep` leaves a standing one as
it is, and says on stderr when it keeps a wake time other than the one asked
for. A scheduled **sleep** automation is the exception: it means "until a
wake", so it drops a standing wake time and keeps the rest. The first
`status` after the wake time removes the ended marker, so the supervisor's
cheap check for one stops running the CLI. An `until` that cannot be read as a time counts as awake, like any other
marker that cannot be parsed, never as a sleep with no end.

### Automations

```bash
bun ~/ralph/automations/automations.ts install-timer   # once per host
bun ~/ralph/automations/automations.ts list
bun ~/ralph/automations/automations.ts run --id weekday-loop-start
```

An automation is scheduled work for one project or for every registered
project: a name, a five-field cron schedule read in a timezone (default: the host's), an
optional precheck, and one action:

- **Loop action**: `start` runs each loop's `start.sh` (a running loop is left
  alone); `stop`, `pause` and `resume` drop an inbox command the loop applies
  at its next boundary, exactly like the dashboard's buttons (a stop is
  recorded as `completed`, `via: "automation"`); `sleep` and `wake` set or
  clear the project's sleep marker above. An automation scoped to one project
  may name loops; empty means every loop of the project, found as the
  worktrees holding a `.ralph/logs/state.json`.
- **Prompt**: `claude -p` under `runners/claude-executor-settings.json` (or `codex exec
  --full-auto`) with the prompt on stdin, in a fresh detached worktree of the
  project's default branch (or the named base) under
  `$XDG_DATA_HOME/ralph/automations/<project>/<run>`. A worktree the agent left
  clean is removed afterwards; one holding work is kept for you to look at, and
  so is one whose state git could not report, with the reason in the run's log.
  A run is stopped after 180 minutes.

The precheck is a `bash -c` command run in each project's checkout before
the action reaches it; a non-zero exit skips that project. A run whose
precheck said no for every project is recorded as `skipped`, with the last
line the precheck printed as the reason.

What fires them is the `ralph-automations.timer` systemd user timer, which
runs `automations/automations.ts tick` every minute, so automations fire with the
dashboard closed. A tick records what is due under a lock and hands each run
to a detached `automations.ts exec`, so a long prompt never delays the next
tick. A slot the timer reaches late (the host was off) still runs within the
automation's grace; past it, the newest late slot is recorded as one `missed`
run and the earlier ones are dropped, never queued. A slot that falls due
while the automation's previous run is still going is recorded as `skipped`:
one automation never runs twice at once. Creating an automation,
changing its schedule, or resuming a paused one starts its schedule from that
moment. A run whose `exec` died without an outcome is failed by the next tick,
even when another process has its pid by then, as after a reboot.
A start, stop, pause or resume on a project whose worktrees git could not list
(an error, or no answer in 15 seconds) is a failed run with git's reason, since
nothing was sent to its loops.

Definitions live in `$XDG_CONFIG_HOME/ralph/automations.json`; the cursor, run
records and per-run logs in `$XDG_STATE_HOME/ralph/automations/`. A record in
that file that does not validate never runs, but every edit keeps it as it is,
and `list` and the tick name it with the reason; to change or delete it, edit
the file by hand. A file that cannot be read at
all, or that a newer release wrote, starts nothing and refuses every edit and
manual run (exit 2) until you repair it. The
dashboard's **Automations** page lists, edits, pauses and runs them through
this CLI. `uninstall-timer` removes the timer.

### Plugins

The loop runs, is controlled and reports its state with no plugin at all. A
plugin is a directory, `plugins/<name>/plugin.ts`, that the host
(`plugins/plugins.ts`) runs as a subprocess on three hooks: `on-event` (every event
the loop recorded durably, and a `pulse` while an iteration runs), `inbox`
(deliver commands into the local inbox, at every control checkpoint) and
`notify` (an alert the loop raised and recorded). The host bounds each hook
(`RALPH_PLUGIN_TIMEOUT_SECONDS`, default 60), backs off from a plugin that
timed out (`RALPH_PLUGIN_RETRY_SECONDS`, default 60), discards everything a
plugin prints, and records every failure as that plugin's health in
`.ralph/logs/plugins.json` — never as the loop's. A plugin cannot hold, stop,
slow or fail a loop.

Plugins are off by default. A project turns one on with `"plugins": ["orca"]`
in `.ralph/config.json`, and it gets all three hooks. With none enabled, no
plugin subprocess is made at all.

A plugin that only sends alerts can also be turned on once for the whole host,
in `~/.config/ralph/plugins.json` (under `$XDG_CONFIG_HOME/ralph/` when that is
set), because a phone belongs to a person and not to a project (#868):

```json
{ "version": 1, "plugins": ["discord"] }
```

Which plugins a run has on is decided in this order:

1. `RALPH_PLUGINS`, when it is set for a run, decides alone: `RALPH_PLUGINS=orca`
   turns on that one, `RALPH_PLUGINS=` turns every plugin off. Neither list
   below counts.
2. Otherwise the project's `plugins`, as they were when the loop started, plus
   the names in the host's file that the project does not list already.

A plugin on only through the host's file is offered `notify` and nothing else:
no `on-event`, no pulse, no `inbox`. One in both lists runs once per alert and
keeps every hook. So only a plugin that can send an alert from the alert alone
belongs in the host's file: `orca` needs the events it is not given there, and
every alert to it would fail. A plugin's settings are still its own, so a plugin that keeps them
per project, as `slack` and `discord` do, reports an alert it could not send
in a project that has none. The Connectors page and the connector store read
the project's list only.

Edit the file with `plugins.ts host-add <name>` and `host-remove <name>`. Both
exit 0 when there was nothing to change, and exit 1, saying why, when the
plugin to add is not installed or the file cannot be read as a list; they never
overwrite such a file. A running loop reads the file at each alert, so an edit
needs no restart, but a loop started before this feature was deployed does.
A file that is missing, unreadable or malformed turns on no host-wide plugin,
the project's own plugins keep delivering, and `plugins.ts status` says which
of the three it is.

The `slack` plugin posts alerts to a channel, `pr-opened` by default, so a
team that merges by hand (`merge: "human"`) hears of each PR where it works.
Its settings hold a bot token, so they live on the host, never in `.ralph/`:
in the host connector store, `~/.config/ralph/connectors/<project id>/slack.json`
(mode 0600), with `token` (`xoxb-…`, `chat:write`, the bot invited to the
channel), `channel` (the id), and optionally `kinds` and a `template` over
`{loop} {pr} {url} {title} {ticket}`. The Connectors page's Add connector
modal writes it and opens the PR adding `slack` to `plugins` (#162). A
project set up before that, with `~/.config/ralph/slack/<project id>.json`,
keeps notifying: the loop's first notify copies that file into the store and
renames it `.migrated` (a failed copy posts from the old file; the copy only
creates the store record, so a dashboard save that landed meanwhile wins), while the
`status` hook the dashboard runs reads it in place. A `RALPH_SLACK_BOT_TOKEN`
from the secrets manager wins over the stored token; an alert of a kind the
settings do not post is dropped before the secrets manager is asked.

The `discord` plugin (#165) posts the same alerts, in the same words, to a
Discord channel webhook: its settings are
`~/.config/ralph/connectors/<project id>/discord.json` (mode 0600), with
`token` (the webhook URL, which is the secret) and optionally `kinds` and a
`template` over the same placeholders (the default writes the PR as a
Markdown link wrapped in `<…>`, so Discord shows no preview); mentions in
the text never ping. The Add connector modal writes it and opens the PR adding
`discord` to `plugins`. A `RALPH_DISCORD_WEBHOOK_URL` from the secrets manager
wins over the stored URL. With `slack` and `discord` both listed, each alert
is offered to both; one failing is that plugin's health, never the other's
post or the loop.

```bash
bun ~/ralph/plugins/plugins.ts status        # which plugins are on, their health and panel lines, and where the list came from
bun ~/ralph/plugins/plugins.ts host-add discord      # its alerts from every project on this host; host-remove undoes it
bun ~/ralph/plugins/plugin-doctor.ts         # diagnose each enabled plugin: its checks, and the repair for each failure
bun ~/ralph/plugins/plugin-doctor.ts --plugin orca --fix-all
```

A plugin may also answer `doctor`, outside the loop: `plugins/plugin-doctor.ts` runs it
for an operator (and the dashboard's **Fix** panel runs `plugins/plugin-doctor.ts`,
never a plugin's backend). The plugin names its checks in order, each passed,
failed or not checked, with the repairs that fit a failed one; `--repair
<check>:<repair>` applies one it offered, and `--fix-all` applies each failing
check's default repair in turn, stopping at the first that cannot be repaired
and saying why. Turning a plugin off for the project (`disable-plugin`, which
edits `.ralph/config.json`) is carried out by the doctor host, not the plugin.
It never edits the host's list: for a plugin that is on there, it names the
`host-remove` command instead.
Every diagnosis and repair is appended to `.ralph/logs/plugin-doctor.jsonl`, the
loop's repair history. The doctor reads and writes none of the loop's own
records, so no repair can hold, stop or slow a loop.

A plugin may answer `open-ticket` too, for the dashboard's **Open in** menu:
`plugins/ticket-openers.ts list` asks every installed plugin, enabled or not,
whether its app is on this machine (its answer may carry a `mark`, the app's icon
as `{"viewBox","path"}`), and `open --plugin <name>` has one show a
ticket (`{"ref","title","url"}` on stdin). The Orca plugin does: it brings up
the workspace already linked to the ticket, or makes one from the project's
checkout (adding the project to Orca if needed) and links it. It starts no
agent. It runs `RALPH_ORCA_CLI`, else `orca-ide` on Linux, where a bare `orca`
can be the screen reader, and `orca` elsewhere.

A plugin may answer `ticket-work` as well, for the app icons on the Backlog's rows:
`plugins/ticket-work.ts list` asks every installed plugin what is open in its app
and which tickets and pull requests it is about. It only reports: a loop may
still take the ticket. The Orca plugin lists the workspaces with an agent or a
terminal in them. The `t3-code` plugin does nothing else; it lists the threads that
are not settled, snoozed or archived. A ticket is matched by what is linked in the
app: the ticket, or a pull request tied to it. Only with neither is a number read,
from a name like `Fix the form (#12)` or a branch like `12-fix-it`. T3 Code's CLI
refuses to run beside an app of another version, so the plugin reads its database
(`T3CODE_HOME`, else `~/.t3`) without writing; if an update moves the tables, the
icons are gone and `ticket-work.ts list` says why in `problem`. The switch is
in the dashboard's Settings, General, **Other apps**.

**Push devices (`push/`, #869).** The host can keep a list of the operator's own
phones and desktops and send each of them an encrypted push. A device belongs
to the host, not to a project (`docs/adr/0002-push-devices-belong-to-the-host.md`).
The `webpush` plugin, below, sends the alerts. The dashboard serves the same
list and the same changes, locally and relayed (`GET /api/push`,
`POST /api/push/devices`, #871), and its page **Settings → Factory →
Notifications** is where a device is turned on (#872) and its alerts are chosen
(#873; `dashboard/README.md`). A hosted store made
before that needs `dashboard/remote/migrations/20261223-push-device-command.sql`
run once.

```bash
bun ~/ralph/push/push.ts view            # the public key, whether alerts are on, and the kinds of alert, the host's projects, and each device's id, name, origin, dates, last result and choices
bun ~/ralph/push/push.ts register        # {"endpoint","keys":{"p256dh","auth"},"name","origin"} on stdin; a known endpoint is updated
bun ~/ralph/push/push.ts rename <id>     # {"name"} on stdin
bun ~/ralph/push/push.ts choose <id>     # {"kinds","projects"} on stdin: which alerts it gets, below
bun ~/ralph/push/push.ts remove <id>     # a malformed device too
bun ~/ralph/push/push.ts test            # one message to every device, and whether each took it
```

Each prints one line of JSON; a refusal is `{"ok":false,"message":…}` with exit
1 (64 for a wrong command). The files are in `~/.config/ralph/push/` (under
`$XDG_CONFIG_HOME/ralph/` when that is set), folders 0700 and files 0600:

| File | What it holds |
| --- | --- |
| `vapid.json` | the key pair every push is signed with, made the first time it is needed |
| `devices/<id>.json` | one device and its choices; its id is the first 16 hex digits of its endpoint's SHA-256 |
| `results/<id>.json` | when it was last sent to, and why that failed if it did |
| `lock` | there only while a device is being changed |

An endpoint and its keys are secrets: they come in on stdin, no command prints
them, and the redactor strikes an endpoint from any log. An endpoint must be on
the push service of Google, Mozilla, Apple or Microsoft, and there are at most
20 devices. A file that other users can read, or that holds no valid device, is
skipped and listed under `malformed` in the view with the reason.

A send goes to its devices at once, ends within 8 seconds, and neither retries
nor follows a redirect. A device its push service no longer knows (404 or 410)
is removed; any other failure keeps it and records the reason. A broken
`vapid.json`, or a missing one while there are devices, is reported and never
replaced, because every device is tied to the key it was registered with.

Registering a device, a known one too, puts `webpush` in the host's
`plugins.json` (above), and removing the last one takes it out. A malformed
device counts until it is removed. If
`plugins.json` cannot be edited, the device is still saved, and the answer and
the view say why under `alerts`; register the device again once it is repaired.

To remove everything by hand:

```bash
bun ~/ralph/plugins/plugins.ts host-remove webpush
rm -r ~/.config/ralph/push
```

The next `view` makes a new key pair, so every device has to be registered again.

**Push alerts (the `webpush` plugin, #870).** An alert raised by any
loop of any project goes to every registered device that wants its kind and its
project, unless the run's own `RALPH_PLUGINS` leaves `webpush` out. It shows the project and the loop, the
alert's subject (redacted like every alert, on one line, cut to 120
characters), its kind, and the pull request or ticket. The alert's body is
never sent, because it can quote logs and a lock screen shows what arrives. A
tap opens the dashboard at the address the device registered from:

| The alert names | Page |
| --- | --- |
| a pull request (`PR #<n>` in the subject, or a body that is only its link) | `/p/<project>/loops/<loop>?pull=<n>` |
| a ticket | `/p/<project>/loops/<loop>?ticket=<n>` |
| only a loop | `/p/<project>/loops/<loop>` |
| no loop | `/p/<project>/notifications` |

A repeat of the same kind for the same ticket (with no ticket, the same pull
request, else the same loop) replaces the older one on the screen. The push service keeps a high
priority alert for a device that is off for 24 hours, any other for 4.

`push/kinds.ts` lists every kind of alert with its plain name and whether a
device gets it by default. On are the ones that need a person: `ticket-blocked`,
`gate-failure`, `credential-expiry`, `ci-incident`, `loop-restart-capped`,
`loop-retry-capped`, `preflight-stalled`, `migration-applied-stalled`,
`shared-blocker`, `verifier-alert`, `sentinel-alert`, `gate-hold-exhausted`,
`gate-blind`, `control-blind` and `harness-behind`. The rest are off. A new kind that is missing
from the list fails a test.

Each device can choose otherwise (#873), on the Notifications page or with the
CLI. The host applies the choice before it sends, so an unwanted alert never
leaves it:

```bash
echo '{"kinds":{"pr-merged":true,"gate-failure":false}}' | bun ~/ralph/push/push.ts choose <id>
echo '{"projects":["acme-shop"]}' | bun ~/ralph/push/push.ts choose <id>   # only this project
echo '{"projects":null}' | bun ~/ralph/push/push.ts choose <id>            # all of them, new ones included
```

What a change does not name stays as it was. The device's file keeps only the
kinds that differ from their default, so a kind added later follows its own
default on every device. By default a device hears of every project, the ones
added later included. A project is named by its id in
`~/.config/ralph/projects.json`. An unknown kind or project is refused; in a
stored file it is ignored, and a choice that cannot be read counts as the
default. A device whose chosen projects have all left the host stays registered
and gets no project's alerts until it is set again. `gate-blind` and `harness-behind` are raised
once for the whole host, about the loops of every project, so a project list does
not hold them back. Renaming a device or registering it
again keeps its choices, and `test` goes to every device whatever it chose.

An alert counts as delivered when at least one device took it. When no device
wants it, or there is none, nothing has failed: the alert's delivery line says
`webpush: not sent — no device asked for it`. When every device it went to
failed, the line says why, and `plugins.ts status` shows how many devices
there are and when one last failed. The plugin ends within the 10 seconds the
host calls slow, so a push service that never answers does not hold the loop.

Every alert a loop raises — a gate failure, a runner failure, a blocked
ticket, the run's end — is also written to `.ralph/logs/notifications.jsonl`,
the local feed the dashboard reads. It is the one delivery that needs nothing
enabled: one `raised` line (kind, ticket, iteration, time, and the subject and
body redacted through `runners/runner-signals.json`) before the alert is offered
anywhere, then one `delivery` line for each plugin's answer and for the ticket
comment. The feed is written even with pushes switched off
(`RALPH_PUSH_NOTIFICATIONS=0`) and when the notification record cannot be
locked: the alert then reaches nothing else, and its line says why
(`unsent`). An alert a plugin could not take — backed off from, not installed, or
answering that it had nowhere to send it — stays in the feed as undelivered,
with the plugin's reason.

**Orca** (`plugins/orca/`) mirrors a loop onto Orca's board — a Run for the
supervisor, a Task for the ticket, a Dispatch per attempt, a heartbeat on every
pulse — reads the Run's mailbox and decision gates into the local inbox, and
sends alerts to the Run. A command sent through Orca therefore obeys exactly
the fences a dashboard command does:

```bash
orca orchestration send --run <run> --type status --subject 'ralph control: pause' \
  --payload '{"control":{"command":"pause","run":"<RALPH_RUN_ID>","why":"frontier needs triage"}}'
```

Its verb allowlists refuse `worker-start`, `dispatch --inject` and
`terminal send`. `RALPH_ORCA_LIFECYCLE=0` turns the board mirror off and
`RALPH_ORCA_CONTROLS=0` the mailbox route, with the plugin still enabled. The
long-lived `loop/observe.ts` process announces itself to plugins, and the Orca
plugin binds its terminal as the replaceable mailbox consumer, at a bounded
interval and immediately when the Run changes. A terminal already bound to
another Run is never stolen. `--once` and `--json` observations announce
nothing.

The Orca plugin's doctor checks, in order: the **CLI** is present (if not, the
only offer is to turn the plugin off); the **runtime** is reachable (`orca
status`; started with `orca serve`, headless, by default, or `orca open`); the
loop's **Run is registered** (re-registered from the loop's own record, from its
terminal or one the plugin opens); a **consumer is bound** to that Run, without
which a command sent from Orca never reaches the loop (the Run rebound to the
loop's terminal, or to an idle terminal the plugin opens in the worktree — never
one that runs a command); and nothing is in a **back-off window** (ended, and
the mailbox read once, now). A loop not started from an Orca terminal speaks to
Orca from the terminal the doctor bound for its run.

### Stop it and recover work

Use the run's `stop` control for an orderly stop at the next iteration boundary.
An idle loop is already at one: the frontier gate, a backoff, a blocked wait and
a turn held for the host lease check the control inbox every
`RALPH_CONTROL_POLL_SECONDS` (15s by default; the backoff checks on its own 60s
poll) and hand the command to the supervisor's checkpoint. A loop held for the
host answers it at the hold rather than at the next iteration boundary, which
it may not reach for hours.
For an emergency, use the loop page's **Stop now** rather than a hand-typed
`kill`. It signals only the process group named by the checkout's
`.ralph/logs/supervisor.pid`. Before any signal it checks that the pid is alive,
is running `ralph.sh`, and works in that checkout; that last check also catches
a reused pid. It also checks that the group is led by the supervisor or its
`start.sh` wrapper and is not the dashboard's own. A target that fails a check
is refused with the mismatch named, and nothing is sent. Stop now sends SIGTERM
to the group, then SIGKILL if anything in it, a child that ignored SIGTERM
included, is still running after ten seconds. SIGKILL goes only to a group that
is still provably the loop's: the kernel keeps a group's number while any member
holds it, so it could only be reused after the pid counter wrapped, and Stop now
checks that it has not. Every refusal and signal, with its target, checks,
outcome and the operator's reason, is appended to
`.ralph/control/signals.jsonl`. The entry for a signal is written before the
signal is sent. Once the supervisor is gone, the loop's own `controls.ts
interrupted` records the stop as `confirmed`, with the stop kind `interrupted`,
the iteration it cut short and the ticket. Do not use broad `pkill` commands:
every loop runs the same `ralph.sh`, so a pattern match hits all of them.

A killed iteration may leave commits, uncommitted files, and a claim. Stop now
keeps the claim, so no other loop takes the ticket while its work is in flight,
and the lease lapses on its own. The stopped loop's page shows the branch,
uncommitted changes and unpushed commits, and offers **Resume work** and
**Release**. Resume work runs `start.sh` in the same worktree with
`RALPH_RESUME_WORK=1` and `RALPH_RESUME_ISSUE` naming the ticket. `ralph.sh`
then leaves HEAD where it is: it never resets or fast-forwards to `origin/main`.
The new run reconnects that one ticket's claim, even a lease that lapsed
meanwhile, as long as no other run has taken it. If another loop has taken it
(its `-wip`, unless the lease under the ticket has expired, as the frontier
reads a claim; or its stamped open PR on the ticket's branch or closing it),
`claims/resume-holder.ts` says so before the resume: the supervisor log reads
`Resume work drops #<n> — <why>`, and the iteration runs on what the gate
answered instead. A check that cannot read the tracker, the lease store or the
open PRs resumes as before. Release gives the ticket back
and leaves the branch and commits as they are. Do not reset to `origin/main`
while recovery work remains. A clean checkout behind main must be refreshed
before starting; a mid-ticket checkout must be recovered first.

A loop's branch is a claim too (#480). A `<loop>/<n>-…` branch, local or on
`origin`, whose tip is recent and which has commits ahead of the base branch
keeps ticket n out of every loop's frontier, even after its `-wip` label is
lost, as in a rate-limit restart. "Recent" is `RALPH_BRANCH_CLAIM_MAX_AGE_HOURS`
(default 24). A stuck label on the ticket, or a hand-back comment newer than
the branch tip (a `blocked:` or `needs-migration:` record, a triager's
decision, an `### Operator decision`), ends the branch claim; any other comment
leaves it. The operator's **Release** does not delete the branch, so a
released ticket stays fenced until the window passes or the branch is deleted.

`abandon` may reclaim only an expired lease; a PID missing on this host does not
prove an owner on another host is dead. A lease past its expiry is not expired
while the supervisor that holds it still runs on this host: neither `abandon`
nor another loop's frontier takes it, and its heartbeat renews it again. It
expires once that supervisor is gone. `release` applies only to the owning run,
even once its lease has expired — another run's lapsed claim is `abandon`'s.
Both take the claim's `<loop>-wip` label off the issue before dropping the
lease, so every loop can claim the ticket again. If the label edit fails, the
command is refused with `gh`'s answer and nothing changes, so sending it again
is safe. A `release` that finds no lease still removes this loop's leftover
label, and never another loop's.
`retry` applies only when the last attempt failed, once per failure. The loop
page offers all three; with the supervisor gone it applies them at once through
the loop's own poll, with the Orca route off, under the worktree's
`supervisor.lock` so it never runs beside a supervisor.

A role may hold a lease outside that store — the ci-doctor's case lease, in
`<git-common-dir>/ralph/ci-health.json`, which expires in 120s. Every write
copies it to `ci-health.claims.json` beside it, and a deleted or unreadable
`ci-health.json` takes its leases back from that copy, so a doctor working a
case keeps it while the next scan rebuilds the rest of the cache. A role
registers its store in `roles/role-leases.ts`, and the supervisor's heartbeat renews
whatever the running loop's role declares on the same pulse that renews the
claim, for as long as that run holds it. A holder the beat finds gone is
cleared from that store, under the rule `abandon` follows above — a pid
missing on this host says nothing about a holder on another one, so a reader
of those leases still honours their expiry. A role that registers no store,
which is every coder and triager, reads no file and takes no lock.

The small JSON records that loops, gates and the dashboard's commands share
(the host lease, the blockers, the parks, the gate verdicts, each role's store,
the eval inbox, a local tracker's file, the push devices, the project list) are each changed under a lock file beside
them, held for milliseconds. A process killed while it holds one leaves the file
behind. The next change waits until that file is 10 seconds old, clears it and
goes on; it gives up only after 20 seconds, so nobody has to delete such a lock
by hand. An alert that is out of its own time budget waits less, and leaves the
change to the next send. The rules are in `loop/locked-file.ts`. The claim lock
below is another kind, with rules of its own.

The heartbeat's pulse breaks a `next-tasks-claim.lock` whose holder pid is
dead, or that is empty (or unreadable) and older than two minutes, and says so
in the watcher's log; it never breaks one a live process holds, whatever its
age (#283). Operator commands and recovery still never break the lock, so for
them the guidance below stands.

If recovery reports a stale `next-tasks-claim.lock`, verify no writer owns it
before clearing it, then reissue the command. Never break a lock to beat a live owner.

## Production plans

A loop that tunes a query wants the plan production would run, not the plan
its own small database runs. `prod-explain` (`tools/prod-explain.ts`, with
`tools/prod-explain/`; #346) gets it that plan without handing it the
production URL. The broker is a long-lived process that holds a read-only
connection string. A loop's client sends it a statement and gets back the
`EXPLAIN (ANALYZE, BUFFERS)` text and nothing else: no rows, no URL.

It is off until the project's `.ralph/config.json` has a `prodExplain` block
(the `prodExplain` row in [Per-project setup](#per-project-setup)):

```json
"secrets": { "runner": "doppler", "project": "acme-web", "config": "dev",
  "withhold": ["AGENT_READONLY_DATABASE_URL"] },
"prodExplain": { "secret": "AGENT_READONLY_DATABASE_URL", "config": "prd", "plansPerHour": 30 }
```

The secret must be in `secrets.withhold`, so it is never injected into a loop,
and it should be a role that can only read, with no grants on tables holding
data a plan has no business touching.

**The operator starts the broker** from a worktree of the project, outside any
loop, in their own shell or in a systemd user unit they write:

```bash
cd ~/acme-web && bun ~/ralph/tools/prod-explain.ts serve
# prod-explain: serving acme-web on /run/user/1000/ralph/prod-explain-acme-web.sock; audit at ~/.local/state/ralph/prod-explain/acme-web.jsonl
```

It reads the secret once, in-process, through the project's own `secrets`
source (`prodExplain.config` replacing the Doppler config when set), and
keeps it only in memory: never in its environment, a file or a line it
prints. It refuses to start when `RALPH_LOOP_NAME` is set (exit 2). One
broker serves a socket: a second `serve` finds the first answering there and
exits 1 (`another prod-explain broker is already serving …`); only a dead
socket left by a killed broker is replaced. SIGINT or SIGTERM closes the
socket and the connection.

Both ends name the project by the checkout's directory (`projectIdFor`), not
`RALPH_PROJECT_ID`, so a dashboard-started loop finds the broker the
operator's shell started. The broker binds
`$XDG_RUNTIME_DIR/ralph/prod-explain-<project>.sock`, or
`$XDG_STATE_HOME/ralph/run/…` without `XDG_RUNTIME_DIR`; the client tries
both, in that order.

**A loop runs the client:**

```bash
bun $RALPH_HOME/tools/prod-explain.ts --statement query.sql --params '[42, "active"]'
echo 'SELECT ...' | bun $RALPH_HOME/tools/prod-explain.ts --statement - --params @params.json --ticket 346
```

The loop is `RALPH_LOOP_NAME` (`operator` outside one); the broker refuses a
name that is neither on the project's `loops` nor `operator`, since the rate
limit is per loop. The ticket is `--ticket`, else the `<loop>/<n>-…` branch's
number.

| Exit | Meaning |
| --- | --- |
| 0 | the plan on stdout |
| 1 | the broker answered an error (see below for what it may say) |
| 2 | usage error; `serve` inside a loop |
| 3 | no `prodExplain` block in this project |
| 4 | the broker is not running (the message names the `serve` command); for `serve`, the secret could not be read |
| 5 | the statement was refused |
| 6 | this loop's plans for the hour are spent |
| 7 | the plan timed out |

**The rails**, each of which holds without the others:

- The credential lives only in the broker process. A loop sends
  `{ loop, ticket, statement, params }` over a unix socket (mode 0600, in
  `$XDG_RUNTIME_DIR/ralph/`) and never sees it.
- The statement guard (`tools/prod-explain/statement.ts`) accepts one
  read-only `SELECT` or refuses it, in the client and again in the broker;
  the plan then runs in a `BEGIN READ ONLY` transaction, as the read-only
  role.
- Plans only: the broker returns the `EXPLAIN` text, never a result row.
  An error's text can quote a row value (`invalid input syntax for type
  integer: "<an email>"`), so only a SQLSTATE class 42 message (syntax,
  undefined table or column, privilege) or 25006 (read-only transaction)
  passes, scrubbed of the URL, and never its detail, where or hint. Any other
  is `Postgres error <code> (<class>); the message is withheld …`, and an
  error with no SQLSTATE is `could not reach the database (<name>)`.
- A 10s statement timeout, set on the connection and in the transaction.
- `plansPerHour` per loop (default 30), one plan at a time over one
  connection.
- Every request leaves an audit line in
  `$XDG_STATE_HOME/ralph/prod-explain/<project>.jsonl` (default
  `~/.local/state/…`): the time, loop, ticket, the statement's hash, the
  params and the outcome, never the statement text or the URL.

**The caveat.** The broker runs as the same OS user as the loops. The
secret's isolation rests on it living only in that process's memory, plus
the permission rails that deny a loop the secrets manager's CLI, not on OS
separation: a loop that could read another process's memory or run the
secrets manager as that user would reach it.

## Running a second loop

Use a separate worktree and a supported identity. Never check `main` out in the
loop worktree. Check `bun ~/ralph/frontier/next.ts -- --dry-run` first: a second
loop needs an independent ready staffing group, not merely another ticket under
the same spec.

The name must be in the project's `loops` (`.ralph/config.json`); adding a loop
means adding it there, through a reviewed PR, before its first start. For a
fresh `rafa` worktree of a project that already commits `.ralph/` with `rafa` in
its `loops`, after verifying the path is available:

```bash
git fetch origin
git worktree add --detach /path/to/project-rafa origin/main
cd /path/to/project-rafa
echo rafa > .ralph/loop-name
# The log directory preflight denies a start without (`logs-writable`). Git
# creates it only where the project tracks a file inside `.ralph/logs`.
mkdir -p .ralph/logs
# Create missing labels only; do not overwrite an existing loop's labels.
gh label create rafa-wip --color 1D76DB
gh label create rafa-blocked --color D93F0B
gh label create rafa-done --color 0E8A16
# A loop whose role is not `coder` needs more than the triple — its verdict
# vocabulary, and the project's difficulty labels. Ask, do not remember:
#   RALPH_LOOP_NAME=rafa bun ~/ralph/loop/preflight.ts --labels
bun install
RALPH_LOOP_NAME=rafa bun ~/ralph/loop/preflight.ts
RALPH_LOOP_NAME=rafa bun ~/ralph/frontier/frontier-gate.ts --once
~/ralph/start.sh
```

Authenticate the secrets CLI with access to the configured scope
(`secrets.project`/`secrets.config`; Loggd: `loggd-web/dev`); the supervisor
pins that scope itself. No per-directory `doppler setup` is required. Remove or
relocate an existing refused file (Loggd: `.env.local`) deliberately before
startup. To refresh a clean, finished checkout, fetch and run
`git checkout --detach origin/main`; never do that over an unfinished claim or
uncommitted recovery work.

If board visibility is wanted, enable the Orca plugin (`"plugins": ["orca"]`, or
`RALPH_PLUGINS=orca` for one run) and start from an Orca terminal in this
worktree; `ORCA_TERMINAL_HANDLE` identifies the pane. Verify
`bun ~/ralph/plugins/plugins.ts status` after launch. Missing mirroring is not proof the
loop never started.

If `git fetch` refuses to update a checked-out local `main`, inspect the fetch
refspec. Remove only an unintended self-updating `refs/heads/main` mapping; the
normal remote-tracking ref must remain. Do not delete a branch to bypass the error.

Loops share GitHub, provider quotas, development data, and physical CI capacity.
Separate worktrees isolate files; they do not isolate those services.

## Editing Ralph

Use [prompt.md](../prompts/prompt.md), [models.json](../models/models.json), and the relevant script as
the source of truth; project rules belong in the project's fragments, never
here. Update the stage's permission configuration whenever its runner changes.
Run the focused owning tests; shared lifecycle changes also need
[end-to-end.test.ts](../end-to-end.test.ts), which exercises multiple loops
together, and prompt changes need [prompt-render.test.ts](../prompts/prompt-render.test.ts),
which renders against Loggd's fragments in `fixtures/loggd/.ralph/`.

The suite has to pass on a loaded host, since the pre-push hook and a loop's
`test` gate both run it there. A test file that spawns `bash`, `bun`, `git` or
another process calls `subprocessSuite("<what it spawns>")` from
[test-timeouts.ts](../test-support/test-timeouts.ts) at the top. That gives it a 30 s budget in
place of Vitest's 5 s, and a hang still fails.
[subprocess-suite-guard.test.ts](../test-support/subprocess-suite-guard.test.ts) names any test file
that imports `node:child_process` and never makes the call. Don't raise `testTimeout` in
`vitest.config.ts`. The worker count follows the host's free cores
([test-workers.ts](../test-support/test-workers.ts)); `RALPH_TEST_MAX_WORKERS=<n>` overrides it.

## The name guard

This repository is public and the loops push to it unattended, so every clone
a loop pushes from carries a pre-push hook, [name-guard.ts](../tools/name-guard.ts). It
refuses a push whose new commits add a name the host keeps private: in an
added line, a path, a commit message or an author. The names are not in the
repository (that would publish them). They live on the host, one
case-insensitive regex per line, in `~/.config/ralph/name-guard` (or the file
`RALPH_NAME_GUARD` names).

```bash
bun ~/ralph/tools/name-guard.ts --install          # run inside each clone
bun ~/ralph/tools/name-guard.ts --scan origin/main # check existing commits by hand
```

The guard fails closed: with the hook installed and no list, every push is
refused with the reason. A refused journal publish leaves its draft in place,
and a refused loop push fails that iteration; neither publishes anything.
Removed lines are not scanned, so a commit that deletes a name passes.

## The journal

[The journal guide](../journal/README.md) owns naming and format. Journals live in
**this** repository, under each project's `journal.dir`. An iteration writes its
entry as a draft in the project (`.ralph/logs/journal-draft-<ts>-<n>-<session>.md`)
and runs `bun "$RALPH_HOME/records/publish-journal.ts" --draft <draft> --issue <n>`.

The publisher takes a lock (`~/.ralph/journal.lock`, or `RALPH_JOURNAL_LOCK`,
waiting up to `RALPH_JOURNAL_LOCK_SECONDS`), works in a harness-owned worktree
(`~/.ralph/journal-wt`, or `RALPH_JOURNAL_WORKTREE`) of the harness repo
(`RALPH_JOURNAL_HOME`, default this checkout) detached at `origin/main`,
commits exactly `<journal.dir>/<name>.md` as
`chore(<loop>): journal <project> #<n>`, pushes `HEAD:main`, and retries a
rejected push up to five times from a fresh `origin/main`. Every git call is
bounded by `RALPH_JOURNAL_COMMAND_TIMEOUT_MS`. It then deletes the draft; on
failure the draft stays for the next publish from that worktree. It never
touches the project checkout.

Once its own entry is out, a publish sends the older drafts still in that
`.ralph/logs/`, oldest first and at most three per run, each under its own name;
it starts none after 10 seconds, since other loops wait on the lock. It says
`kept draft published:`, `kept draft was already published:` or `kept draft not
published:` on stderr, and the exit code stays that of the entry it was asked
for. A draft that is empty, that a pre-push hook refuses, or that is published
already with other content is refused on every run until a person fixes or
removes it; the ones behind it still go. A draft written within the lock wait plus a minute is left for the
publisher that may be waiting with it. Kept learning drafts are not sent: they
need a session's judgement.

A git process killed while it writes leaves `index.lock` in the publishing
worktree's git directory, and git then refuses every later checkout there. The
publisher removes it before it refreshes the worktree and says `removed …`. It
does so only while it holds the machine-wide lock, which its git commands in
that worktree hold too, so a git still running after its publisher was killed
keeps the next publisher waiting, until that command's own time limit at most.
Lock files of the project's
checkout and of the harness checkout are never removed.

`RALPH_JOURNAL_DIR` overrides the config's journal dir. Readers —
the prompt's orientation step (`records/journal-read.ts recent`), `status.sh`,
`loop/observe.ts`, the dashboard — read `origin/main:<journal.dir>` from the
harness repo. `loop/observe.ts` keeps what it read in a cache keyed on the
resolved commit (`records/journal-cache.ts`, under the repo's git common directory in
`ralph-journal-cache/`), so the dashboard's one observer per worktree reads
the journal from git once per commit between them. Deleting that directory
is always safe. `journal-read.ts` fetches the ref first, at most once in five
minutes for all the loops of a clone (`ralph-journal-fetched-<branch>` in the
same git directory marks the last fetch; deleting it is safe too). The old `journal/loggd/progress.md` is an archive, not the
active journal.

### A journal in the project's repository (`journal.branch`)

A project whose journal should not sit in the harness — a client's, say, when
the harness is shared with someone — sets `"journal": { "dir": …, "branch":
"ralph-journal" }`. Its journal entries and its project learnings file then go
to that branch of the **project's** repository; `learnings/harness.md` stays
here. `records/journal-home.ts` resolves the location, and every writer and reader goes
through it.

- The first publish creates the branch as an orphan (no shared history with
  the code) holding a marked `README.md` and a `vercel.json` that turns off
  Vercel's git deployments for it. The publisher refuses any existing branch
  whose README lacks the marker, so a typo naming a code branch is never
  pushed to. The config refuses the base branch and `main`/`master`/`dev`/
  `develop` outright.
- Commits are built with plumbing (a private index and `commit-tree`), not a
  worktree, so nothing is added to the project's `git worktree list`. Subjects
  end in `[skip ci]`.
- Same lock, same five retries, same draft-kept-on-failure as the harness.

Moving an existing project: seed the branch from the harness's
`<journal.dir>/` and `learnings/<name>.md` first, then set the key, then
restart its loops so `ralph.sh` re-exports `RALPH_JOURNAL_BRANCH`.

## Continuous improvement from findings

Systemic findings live in the existing learnings files. When a learning has
a **Fix** that starts with `no issue yet`, publishing it now creates or reuses a
GitHub ticket and puts the ticket URL at the head of that field in the same
learning commit. Whatever the loop wrote after the placeholder (`no issue yet.
Make the parser read one line`) stays after the link and goes into the ticket
as its **Suggested fix**.
Project findings go to the project's configured repository; harness findings
go to the harness repository. The learning stays open until its fix merges.

An actionable finding also carries these fields:

```markdown
- **Change:** the bounded code change that removes the cause.
- **Verify:** the reproducible check that proves the cause is fixed.
```

With both fields, the ticket carries `learning-fix` and `ready-for-agent`.
Without them it carries `learning-fix` and `needs-triage`, and so does a fix
whose suggested text names an operator, a human, a person or something done by
hand: that is not a coder's ticket however well the code side is described. Every ticket includes
the evidence, current workaround and acceptance criteria. A ready finding with
no difficulty label remains available to routed coders; an explicit difficulty
label still controls which coder takes it. Coders use their normal claim,
implementation, review and merge gates, then retire the learning through
`records/publish-journal.ts --close` as before.

The publisher serialises filing and linking under the journal lock. A marker
in the ticket body identifies the learning across retries, including a failed
push; a paginated read includes closed tickets and avoids GitHub search-index
delays. This serialises loops on one host, as the journal publisher does.
Because even that read can miss a ticket created seconds earlier, the host
also keeps its own record of filed markers, `~/.ralph/findings.json`
(`RALPH_FINDINGS_RECORD` moves it), written the moment a ticket is created.
A record that exists but does not parse stops every filing on the host until
it is fixed or removed — reading it as empty is how a second ticket gets filed
— and each refusal prints `finding not promoted: findings record <path>
unreadable`. A revise also keeps a linked `Fix` over a draft that still says
`no issue yet`, so resetting one is a hand edit of the learnings file.
GitHub failures keep the pending learning for retry. Supervisors reconcile a
bounded batch before intake, with a 60-second startup ceiling, and coders retry
at orientation. To reconcile an existing backlog manually:

```bash
bun "$RALPH_HOME/review/findings.ts" reconcile
```

Each call handles at most three pending entries with stable learning slugs.
Set `RALPH_FINDINGS_DISABLED=1` to keep publishing evidence while disabling
automatic ticket creation. Entries that already name a fix are left alone.

To file one entry now, whatever its Fix says (the dashboard's **File ticket**):

```bash
bun "$RALPH_HOME/review/findings.ts" file <slug> --scope project|harness
```

It rewrites the entry's Fix to `no issue yet — <what it said>` and publishes
it through the same publisher, so the lock, the registry and the host record
still keep it to one ticket. The old Fix text becomes the ticket's suggested
fix, so an operator's job still goes to triage. It refuses an entry whose Fix
already names a ticket or a duplicate, or that lacks Seen or Workaround. It
prints `{ version, slug, url }`; `url` is null when the publish landed but
GitHub refused the issue, which leaves the entry queued for reconciliation.
`RALPH_FINDINGS_DISABLED` does not hold it: the operator asked by name.

## Compare arms on merged work

`evals/experiments.ts eval <plan>` replays merged work against several **arms** and
compares them. Each arm runs one real coder iteration in a trial sandbox from
the work's merge-base, the same way a backtest trial does (below): the frozen
ticket, the simulated Revisión Claude review rounds up to the real cap, and a
fake GitHub and tracker, so nothing leaves the host. Every arm is then scored
the same way, a blind **judge panel** scores them on named axes, and an
unblinded **analyst** says what to change. The merged PR is the **reference**,
reported as arm `a`.

```bash
bun "$RALPH_HOME/evals/experiments.ts" eval plan.json --dry-run
bun "$RALPH_HOME/evals/experiments.ts" eval plan.json [--run-dir <dir>]
bun "$RALPH_HOME/evals/experiments.ts" eval plan.json --rescore [--run-dir <dir>]
```

A plan with a `source` replays the PRs it names: the A/B on one PR.

```json
{
  "project": "/abs/path/to/the/project",
  "source": { "kind": "pr", "repo": "felipearos/loggd", "prs": [2731], "ticket": "#2702" },
  "arms": [
    { "name": "opus" },
    { "name": "sonnet", "lineup": "sonnet-coder" },
    { "name": "short-prompt", "overlay": "/abs/path/to/overlays/short-prompt" }
  ],
  "caps": { "trialMinutes": 90, "batchMinutes": 360 },
  "sources": { "felipearos/loggd": "/abs/path/to/loggd" },
  "scoring": {
    "setup": "bun install --frozen-lockfile",
    "judge": { "panel": [{ "runner": "claude", "model": "claude-opus-5-6" }, { "runner": "codex", "model": "gpt-6-luna", "name": "gpt" }] },
    "analyst": { "model": "claude-opus-5-6" }
  }
}
```

- `source.prs` are one ticket's merged PRs (1 to 10), in one repo. The case
  starts from the merge-base of the earliest-opened PR's first commit, and the
  ticket keeps only the comments from before that PR opened. `source.ticket`
  is `#<n>` for a GitHub issue of that repo, `<owner>/<repo>#<n>` for one of
  another, or a key of the project's Linear or Jira tracker; left out, it is the one issue the first PR closes. A PR
  that is not merged, or a ticket that cannot be read or named, is refused
  before any model runs. A loop's merged PR may be the reference too; the
  dry run and the report say whose work it was.
- A plan whose `source` is `{ "kind": "set", "tags": [...], "cases": [...] }`
  runs the project's test set (#854), the cases committed under
  `evals/<project id>/` in ralph's repository (`evals/evals-set.ts`). Both lists are
  optional (at most 200 entries each): no list runs every active and
  saturated case, `tags` keeps a case carrying any of them, `cases` keeps only
  the listed ids. A retired case never runs, the source names no `repo` (each
  case carries its own), and a selection that matches nothing is refused. A
  selected case whose checkout, base commit or PRs cannot be read here, or a
  picked id that is retired or gone, is listed under `## Unrunnable` with its
  reason while the rest run; the report records the set's commit as
  `set.version`. The Run screen offers it as "Test set" (all, by tag or
  hand-picked) and shows the trial count before the start.
- `arms` (1 to 6) each name a `lineup` — `live` (the default), or a file
  `~/.ralph/lineups/<name>.json` as `ralph-lineup-switch` keeps them — and an
  optional `overlay`: an absolute path to a directory of replacement prompt
  files (`prompt.md`, `coder.md`, `inspector.md`, `prompts/*.md`). The
  overlay is laid over the trial's staged copy of the harness, never the one
  on disk; any other file, a symlink, or a file the harness does not have is
  refused before the first lease. The run keeps each overlay's content hash
  in `overlays.json`, and a resume whose overlay was edited since is refused:
  one arm's name never covers two prompts. Names are kebab-case; `a` is the
  reference's. Arms rotate per case, so none always runs on the fresher host.
- `caps`, `rates`, `sources` and the rest of `scoring` mean what they mean for
  a backtest, below.

- `repeats` (0 to 3; 2 on a plan with a `source`, 0 on a clerk backtest or a
  noise-floor plan)
  is how many more trials each arm gets on a **disputed** case: one whose arms
  disagree on a green PR, or whose panel contested an axis. A case every arm
  passed, or every arm failed, is a clear answer and is not paid for again.
  Repeats run after the case's first trials (contested ones after scoring).
  Each repeat is scored and judged as a first trial is — held-out tests,
  gates, review, panel — into `<case>/scores-r<n>.json`, with its judges'
  logs in `<case>/scoring-logs-r<n>/` and its own shuffle seed (`<seed>/r<n>`).
  The merged PR is the same every time, so a repeat reuses its gates, review
  and rounds from the first scoring; its diff still goes to the panel.
  `## Repeats` in report.md, and Repeats on the Evals tab, show per case and
  arm the green runs, each axis's mean over the runs the panel scored with
  its lowest and highest, and the first trial's outcome and rank. The verdict
  stays the first trial's: the summary, the judge section and the ledger read
  only it, so a case's verdict means one thing.

- `usageGuard` (default 90; `false` turns it off) keeps the live loops
  first. Before each trial the run reads the session and weekly windows of
  every provider it spends from UsageBar (`codexbar usage --format json`,
  what the dashboard's usage bar shows): Claude's always, and Codex's too
  when an arm's lineup or a judge of the panel runs on Codex. When the
  fullest of them is at or over that share, the trial waits for it to reset,
  rereading at least every 15 minutes. The wait is not counted against
  `caps.batchMinutes`, and a trial waits at most 6 hours: past that, or when
  the wait itself fails, it runs. No UsageBar, or a provider it cannot read,
  guards nothing for that provider; with no reading at all the trial runs.

A plan with `clerk` and `sample` instead of `source` is a clerk backtest;
`evals/experiments.ts backtest <config>` is the same command under its old name, so
existing configs and the nightly unit keep working.

### The judge panel and the analyst

`scoring.judge.panel` lists the judges, each a `runner` (any runner
`models.json` defines whose judge can be sandboxed: `claude`, `opencode` or
`codex`; the Run screen lists them) and a `model`, with a `name` when two
share a model. A config that names
neither a panel nor `scoring.judge.model` (no `judge` block, or one with only a
`seed`) is judged by the default panel: `opus` (Claude, `claude-opus-5-6`) and
`gpt` (Codex, the first `codex` model the harness's `models.json` names) — the
panel the Run screen shows. When `models.json` names no Codex model, Opus judges
alone and the report's notes say why. A `model` without a panel keeps one
Claude judge on that model, as before. Every judge gets the
same prompt: the frozen ticket and each candidate's final head, plus its first
pushed head where review changed it, under neutral labels in an order shuffled
from the seed. It scores each candidate 1 to 5 on five axes, with evidence
(a file and line, or what is missing):

| Axis | Question |
| --- | --- |
| correctness | Does the final change do what the ticket asks, and correctly? |
| scope | No more than the ticket asks: no unrelated edits, no speculative extras? |
| tests | Do its tests pin the changed behaviour, without weakening others? |
| maintainability | Does it fit the codebase's patterns, clear and easy to change? |
| review | Did its review rounds make it better, first head to final? (— on one head) |

Each judge also says what each candidate did better than the others, and
ranks them. Where two **families** disagree on an axis, the axis is
**contested**: the report's `## Panel` section and the Evals view mark it ⚑,
list it and name the rule that decided it. It is never averaged away; it is
where to read the diffs. `scoring.judge.contested` picks the rule (#818):
`"inversion"`, the default when the key is absent, contests a pair of arms two
families order the opposite way; `{ "spread": N }` (above 0, at most 4)
contests one arm whose families' mean scores on the axis differ by N points or
more. A family's score is the mean of its judges', so a one-family panel never
contests anything. A judge
whose answer does not parse, or whose call fails, abstains, and the rest still
answer. The panel's ranking is each arm's mean place across the judges that
answered; it fills the old `## Judge` section and the ledger.

A Codex judge runs through `evals/judge-codex.sh`: `codex exec` in bubblewrap over
an empty directory, with an in-memory Codex home holding only `auth.json`.
Codex cannot run without a shell, and its read-only sandbox does not scope
reads, so without bubblewrap a judge could read the scoring clone and tell the
human's diff from the agents'. No `bwrap` or no `auth.json` is that judge
abstaining, logged in `scoring-logs/judge-<name>.log`.

An OpenCode judge runs the same way through `evals/judge-opencode.sh`: bubblewrap
over an empty directory, with only OpenCode's `auth.json` mounted, under the
deny-every-tool rails in `evals/opencode-judge.jsonc`. Its `model` is
`provider/model`, as OpenCode names it; the config is refused without the
`/`. Only an API-key credential judges: an OAuth one would refresh inside the
sandbox and spend the host's token, so it abstains. An OpenCode judge that is
not logged in, or whose key is refused, abstains too, and the report gives the
script's reason. `RALPH_OPENCODE_BIN` (like `RALPH_CODEX_BIN` for the Codex
judge) points the script at another binary; the tests use it for a stub. A runner `models.json` adds with no sandboxed judge is
refused when the config is parsed, never at judging time.

The **analyst** runs once after the panel (`scoring.analyst`, on by default on
`claude-opus-5-6`; `false` turns it off). Unlike the judges it is told which
arm ran which lineup and prompt overlay, with the overlay's prompt text, each
case's metrics and every verdict. It returns improvements, each tagged with
the **knob** it changes (`prompt`, `lineup`, `model`, `gate`, `review`), its
target, the change, and the cases it rests on. An improvement that cites no
case of the run is dropped, and the report says so. The answer is kept in
`analysis.json` and the report's `## Analyst` section. Its improvements are
suggestions for a person to try as another arm; nothing applies them.

## Backtest human tickets

A backtest replays tickets people already solved and compares the loop's work
with theirs. The human's merged PRs are arm A, the live lineup is arm B, and an
optional second lineup is arm C. Every arm's result is scored the same way and
judged blind, and the batch ends with one summary table.

`evals/experiments.ts backtest` picks the batch a clerk backtest would replay: the
person tickets the clerk moved to the team board whose work merged as human
PRs. `--dry-run` only prints that batch; without it the batch runs.

```bash
bun "$RALPH_HOME/evals/experiments.ts" backtest backtest.json --dry-run
bun "$RALPH_HOME/evals/experiments.ts" backtest backtest.json [--run-dir <dir>]
bun "$RALPH_HOME/evals/experiments.ts" backtest backtest.json --rescore [--run-dir <dir>]
```

```json
{
  "project": "/abs/path/to/the/clerk/project",
  "clerk": "clara",
  "sample": { "cap": 10, "since": "2026-10-01T00:00:00Z", "repos": ["example-org/acme-backoffice"] },
  "lineup": "codex",
  "caps": { "trialMinutes": 90, "batchMinutes": 720 },
  "rates": { "inputPerMTok": 15, "outputPerMTok": 75 },
  "sources": { "example-org/acme-backoffice": "/abs/path/to/acme-backoffice" },
  "scoring": { "review": true, "judge": { "model": "claude-opus-5-6" } }
}
```

- `project` (absolute) is a checkout of the clerk's project; its ledger and PR
  cache are read from that checkout's git common dir. `clerk` is the clerk
  loop's name, and must be a clerk on that project's roster.
- `sample.cap` is how many tickets to include. `sample.since` (optional, ISO
  time with a timezone) drops moves before it. `sample.repos` (optional) narrows
  to some of the project's `clerk.prRepos`; any other repo is an error.
- `lineup` (optional) is arm C's lineup, the file
  `~/.ralph/lineups/<name>.json`; arm B is always the live lineup.
- `sources` (optional; the run needs it) maps each sampled `owner/name` repo to
  the absolute path of a local checkout; the dry run ignores it. Point it at
  the checkout the live loops' worktrees belong to: the host lease lives in
  that checkout's git common dir, so a separate clone takes a lease no live
  loop reads. A trial also runs with that checkout's `.ralph/` and its
  `.github/workflows/revision-claude.yml` (tracked files, read from the working
  tree), not the base commit's, so it uses the config and the review the live
  loop gets today, even from a base that predates them; scoring reviews every
  arm, the human's included, with that same workflow file.
- `caps.trialMinutes` and `caps.batchMinutes` are positive, trial at most batch.
  `rates` (optional) needs both `inputPerMTok` and `outputPerMTok`.
- Unknown keys are refused, and every error names its key's dotted path.

The dry run reads the clerk's `moved` events (newest first, one per OA key,
`HELD-`/`SHADOW-` placeholders dropped) and the cached PR list, then for each
ticket views its merged PRs. The ticket is frozen at the earliest-opened human
PR, whose merge-base the trial starts from; the PRs are listed in merge order. Loop PRs (a `🤖 <loop> loop — run` line in the
body, or a `<loop>/` branch) are left out. It prints, per included ticket, the
keys, the repo, the human PRs in merge order, the first PR's merge-base and
start time, and how many ticket comments predate that start (kept) or not
(dropped); then the skipped tickets with a reason (`no merged PR`, `only loop
PRs`, `unknown repo` — split across repos, or outside `sample.repos`, `unreadable PR`, `unreadable ticket`), the arms and any
notes. It calls no model and writes nothing to the tracker, Slack or GitHub;
the one write is the clerk's local PR cache, refreshed when it is stale (a
failed refresh still stamps it, so the live clerk skips its next one for 15
minutes). Only comments are cut off: the title and description are as fetched.
The merge-base is taken from the first PR's first commit. A ticket moved before
the oldest PR of a full cached list (200 per repo) is skipped, as is one whose
PRs another sampled ticket already holds. On a clerk project without a keyed
`tracker` (GitHub's, or none), the tickets are read from the clerk's Jira
(`clerk.jira`: the OA key first, then the OAI one) with `RALPH_CLERK_JIRA_TOKEN`,
which is checked against `clerk.jira.project` before anything is sampled.

The run replays every ticket in a fresh trial sandbox built from its repo's
`sources` clone at the merge-base: arm B, then arm C when `lineup` is set,
alternating which goes first per ticket. Before any trial it refuses a sampled
repo with no `sources` entry (naming the key to add) and a missing lineup
file. Trials run one at a time, each under the host lease as its own `backtest`
party, so the live loops keep their turns between trials. A trial is killed at
`caps.trialMinutes`; when `caps.batchMinutes` runs out, the trials left are
reported as not run. A host lease not granted is asked for again every 5
minutes, and that wait counts against the batch cap. A trial that never ran
(no lease, a sandbox that would not build, the cap) is reported as not run and
left out of the state, so a rerun retries it. A usage limit the trial's own
supervisor waits out inside the trial counts against the trial and batch caps.
Only the batch runner's own pause, for a trial that ended without a sigil on a
usage limit, does not: it waits for the reset and reruns the trial, up to
three times. A trial still rejected after the third pause is reported as not
run, with the window and its reset (`usage limit: the five_hour window still
rejected it after 3 pauses; resets …`), never as failed against its arm: it
stays out of the state, so a rerun after the reset runs it. Each rejected
attempt's files are kept under `<ticket>/<arm>/usage-limited-<n>/`.

The run directory defaults to
`<project>/.ralph/logs/experiments/backtest-<hash of the config>`, so rerunning
the same config resumes the batch where it stopped, with the sample it started
with; `--run-dir` names another. The hash leaves out `scoring`, so a rescore
with other scoring settings reads the same dir. Each trial writes `<ticket>/<arm>/`:
`ticket.json` (the frozen ticket), `result.json`, `patch.diff` (what it pushed),
`partial.patch` (its whole work tree against the base, pushed or not),
`arm.bundle` (its commits past the merge base) and its `logs/`. The batch writes `report.md` and `report.json`, and prints the
report. Ctrl-C kills the current trial and exits 1; rerun to resume. Nothing is
published: no PR, push, tracker write or Slack message.

Under its header the report records what the run actually used (#816), so two
runs of one lineup name can be told apart: each arm's stages as runner, model
and effort, resolved when the arm's first trial was built (`live` from the
harness's `models.json`) and kept across a resume, its overlay's sha256, and
the judge panel with its seed. A rescore rewrites the panel and seed to the ones
it scored with. `report.json` carries the same under `resolved`; a report from
before it has none, and the Evals tab shows it as before.

A trial's patch is the project's code, so the Evals tab's Patch link opens it
on the local dashboard always, and on the remote dashboard only for a project
that set `relayEvalPatches` in its config (#825); without it the remote page
shows no Patch link.

The Evals tab's **Test set** screen (#856) lists the committed cases
(`evals/evals-set.ts view`) and adds, edits and retires them through `evals-set.ts
add|edit|retire`, one commit each; both pages can do it, since the three
writes are relayed commands. The remote store must know the new command
kinds: run `dashboard/remote/migrations/20261119-eval-set-commands.sql` once,
as its header says, or the remote page's writes fail on `command_kind_check`.
A case's notes and reason reach the remote page only under
`relayEvalPatches`; the local edit form reads them from a local-only route.

**Attach check** (#857) gives a case with no objective grader an operator
check: `evals/evals-set.ts check --case <id> (--test <path> | --command <cmd>)`. A
`--test` path is read from the case's reference commit and run with
`scoring.testCommand`; a `--command` runs at the tree's root, exit 0 passing.
The CLI clones the source, runs the check on the case's base and on its
reference, and stores it, with both outcomes, only when it fails on the base
and passes on the reference. Passing on the base, failing on the reference, or
not running at all (a missing file, a missing command, a timeout) is refused
with the reason, and nothing is stored. `--source <checkout>` names the repo's
checkout when it is not the project's; `--timeout <seconds>` bounds each run
(the dashboard passes 45, so all four runs, setup included, fit its 240 s bound). The remote page's Attach check needs
`dashboard/remote/migrations/20261119-eval-set-check-command.sql` run once as
well.

The **Suggestions** screen (#858) ranks the project's last 200 merged PRs by
how much the loops struggled on them (`evals/evals-set.ts suggest`): a linked ticket
carrying a `<loop>-blocked` label or parked, a revert, review rounds past a
threshold, a ci-doctor or pr-medic journal entry naming the PR, a slow
claim-to-hand-off in the speed ledger, or a person finishing a ticket a loop
claimed. Each suggestion states
its reasons; a PR any case holds, retired included, is never suggested, and a
source that cannot be read is named on the screen instead of failing it. Its
Add opens the Test set's add form prefilled; nothing is added on its own. The
weights are `evalSuggestionWeights` in the project config.

After the batch, every arm is scored, and the report gains a `## Scoring`
section. Each ticket's source is cloned into a scratch dir; each agent arm's
commits come from its `<ticket>/<arm>/arm.bundle`, and the human arm's from
its PRs. The held-out tests are the test files the human PRs' own commits
changed: first-parent, no merges, so a test a PR branch merged in from main
does not count, and each PR's tests are read from that PR. They run first on
the merge base: a file that already passes there is no evidence, and the
report says so. Then they run on each agent arm's final tree; a test that does
not apply there is `n/a`. The human arm's gates run on its final head; an agent
arm keeps its trial's. Gates are read from the merge base's `.ralph/config.json`,
or from an arm's sandbox base when the merge base has none.

A base that is already red is not held against anyone (#579). Before the
iteration starts, the trial runs the gates once on its base, in a clone beside
the work tree (after `scoring.setup`), and records which tests fail there:
vitest and jest `FAIL` lines and tsc errors. A trial check that fails only on
those tests reports green, with a note naming them. Any new failure, or a
failure whose output names no test, stays red. Scoring records the merge
base's red tests in the same way. It judges the human arm's gates against
them. It also re-runs an agent arm's failing gate when the base fails that gate
too. A trial row whose only red is base-red is rewritten `green-pr`, so a
rescore corrects a run made before this. The report lists each ticket's
base-red gates under `### Base-red gates`, and a Gates cell counts forgiven
ones as `(1 base-red)`. Without `setup`, a project that needs its dependencies
installed records no test names on the base, and its gates are judged by exit
code as before. The trial keeps `gates.json`, `base-red.json` (the record)
and `base-gates.log` under its scratch root. Scoring writes
`scoring-logs/base-gates.log`, `a-gates.log` and `<arm>-gates.log`. Both run
`bun ci/base-red.ts record --gates <gates.json> --out <record>` for the base and
`bun ci/base-red.ts checks --gates <gates.json> --base-red <record>` for a head,
and either command can be run by hand to see how a gate is judged.

A local Revisión Claude reviews each arm's first and
final heads against the base. The human arm also gets its open-to-merge time
and its review rounds: the distinct commits reviewed on each PR, less one per
PR. An agent's rounds are its pushes after the first. The two are close, not
identical. Each ticket writes `<ticket>/scores.json` and its command logs in
`<ticket>/scoring-logs/` (rewritten on each rescore), each review
`<ticket>/<arm>/review-<first|final>/`, and report.json and report.md are
rewritten with the scores. A scoring failure leaves the trial report as it
was. A stopped batch is not scored, and a Ctrl-C during scoring keeps the
previous report and scores. `--rescore` scores a run dir again
without running a trial: it needs the dir's `state.json` and `report.json`.

The optional `scoring` block sets how arms are scored:

```json
"scoring": { "testGlobs": ["**/*.test.ts"], "testCommand": "npx vitest run {file}", "setup": "npm ci", "review": true, "judge": { "model": "claude-opus-5-6", "seed": "march" } }
```

- `testGlobs` picks the held-out files from the human PRs' changes; the
  default is `**/*.test.ts`, `**/*.test.tsx`, `**/*.spec.ts`, `**/*.spec.tsx`
  and `e2e/**`.
- `testCommand` runs one file, with `{file}` replaced by its path; the default
  is `npx vitest run {file}`. Each command is killed at `caps.trialMinutes`.
- `setup` (default none) runs once in each tree before its tests or gates.
  Before a case's first trial, under the host lease, the merge base is cloned
  and `setup` is run there once (#820). A case whose setup fails or times out
  runs no trial: every arm is reported not run, with the setup's tail under
  `## Not run`, and is left unsaved so a rerun builds the base again. A base
  that builds but whose gates are red still runs; base-red covers that.
- `review` (default `true`) turns the local review on or off.
- `judge` (default on) configures the blind judge below. With neither `model`
  nor `panel` it is the default panel: Opus plus the Codex model `models.json`
  names, Opus alone (with a report note) when it names none. `model` alone is
  one Claude judge on that model. `seed` fixes the shuffle and defaults to the
  run's id. `false` turns the judge off. `panel` lists Claude and Codex judges
  scored on axes (see "The judge panel and the analyst" above).
- `analyst` (default on, model `claude-opus-5-6`) runs the analyst after the
  panel; `false` turns it off.

With `model` and no panel, the judge makes one Claude call per ticket. That
call gets the frozen ticket and every arm's final diff, each labelled only
"Candidate 1", "Candidate 2" and
so on, in an order shuffled from the seed and the ticket key. It runs with no
tools, in a scratch directory, so nothing tells it which diff the human wrote
or which lineup wrote the others. It ranks the candidates in tiers, best first,
and a shared top tier is a tie. The labels are mapped back to arms only after
the call. The verdict, the order the judge saw and the seed are kept in
`scores.json` and listed under `## Judge` in the report. The human candidate
is each PR's own change in merge order, read like the held-out tests: the
paths its first-parent, non-merge commits touched, diffed from the PR's first
commit's parent to its head. Files only main changed stay out, whether main
was merged into the branch or moved between two PRs. A file the PR touched
shows its whole change, including any main merged into that same file. A run is held to 20
minutes, or `caps.trialMinutes` if that is shorter. An arm with no diff is left out of the
candidates, with a note saying why. With fewer than two candidates, a failed
call or an answer that does not name every candidate exactly once, the ticket
is reported as not judged. The run does not stop.

### What the numbers mean

`report.md` opens its comparison with `## Summary`, one row per arm:

- **Gates**: the share of tickets whose required checks all passed on the
  final head. The agents' come from their trials. The human's are rerun on
  scoring.
- **Held-out**: the human's own tests that failed on the merge base and pass on
  the arm's final tree. Tests that already passed on the base are left out,
  because a pass there proves nothing. The human arm has none: those tests are
  its own.
- **Median findings**: the local review's P1 to P3 count on the final head.
  Unreviewed heads are counted beside it, never as zero.
- **Judge wins**: outright wins and ties among the tickets the judge ranked
  that arm on. A ticket where the arm had no diff is counted beside them
  (`without a diff`), never as a loss.
- **Median rounds, wall time, cost**: an agent's rounds are its pushes after
  the first, and its time is the trial's run time. The human's rounds are its
  re-reviewed commits, and its time is open-to-merge. The clocks differ, so
  compare times within an arm across batches, not between A and an agent. The
  human arm has no cost.

A test-set run (#855) adds `## Objective and judge scores` after the summary.
Each case gets a grader:

- `tests`: at least one held-out test fails on the base.
- `check`: the case carries an operator check, and no held-out test fails on
  the base. Scoring runs the check on each agent arm's final tree; a check
  that cannot run there fails the arm. A score written before #857 ran no
  check, and its check cases read as *pending*.
- `judge-only`: anything else. UI and refactor cases belong here, and they
  stay in the set.

A case whose held-out tests all already pass on the base is also flagged
`no evidence`.

Per arm, the section shows two scores:

- **Objective**: the graded cases the arm passed (every held-out test the base
  failed now passes, or the operator check passes), out of the graded cases,
  with any pending checks counted beside it.
- **Judge**: the panel's mean 1–5 over the cases it scored, with that count.
  Each case's score pools the non-null axis scores of the judges that answered.

The two are never added, averaged or weighted into one number. The same
columns appear in the Evals run view and, for graded ledger lines, in
`RESULTS.md`. Ledger lines carry them as optional `grade`, `objective` and
`judge` fields.

### The noise floor (#859)

A gap between two arms means something only when it is wider than what
identical arms already differ by. **Measure noise floor** on the Test set
screen starts a plan with `noiseFloor: { measuredAt }`: N identical arms on the
live lineup with no overlay (`evalsNoiseFloor.arms`, default 3), over the whole
set, with no repeats. The card shows its trial count and usage before the
button, like any run. `parseBacktest` refuses a `noiseFloor` plan off a set
source, with a non-live arm or an overlay, fewer than 2 arms or repeats above
0, and `completePlan` refuses one that names tags or cases. `measuredAt` is in
the run-directory hash, so measuring an unchanged set again is a new run.

A floor run that finishes whole writes `noise-floor.json` beside its report:
the set version, the cases, and the spread (highest minus lowest) of the
arms' objective pass rate and judge mean, both over the cases every arm
graded, set-wide and per case. Its report.md says `## Noise floor`. A run the
batch cap stopped stores none; a rescore of a finished one rewrites it.

Every later set run's report carries `noise`, its gaps against the newest
floor, and report.md adds `## Against the noise floor`: each later agent arm
against the first, objective and judge in separate columns, `within` or
`beyond`. The floor is **stale** when the cases this run ran and the cases
the floor measured differ by more than `evalsNoiseFloor.staleShare` (default
0.2) of the floor's cases; exactly at the share it is still fresh. On a
whole-set run that is the cases added plus retired since the floor; a run
over a slice of the set reads stale against a whole-set floor. A stale or
missing floor labels a gap `(floor stale)` or `(no floor)`, never `beyond`.
The Test set screen says whether the newest floor still fits the current set,
and each run card repeats its gap lines.

### Saturated cases (#860)

A case every agent arm passed in each of its last N set runs no longer tells
arms apart. `evals/evals-set.ts view` flags it per row (`saturation`), and the Test
set screen shows it **saturated**, suggested for retirement. N is
`evalsSaturation.runs` (default 3). A run counts when it is a finished set run
that graded the case; one run in the window that any arm did not pass clears
the flag, and fewer than N runs never raise it. An arm passes a tests or check
case when its objective result is `pass` (a pending check is not a pass), and
a judge-only case when the panel ranked it at or above the reference.

The flag only suggests. A case's stored status changes only through the
operator: **Retire** (`evals/evals-set.ts retire <id>`), or **Keep**
(`evals/evals-set.ts keep <id>`), which commits `keptAt` so only set runs started
after it count, and the case is flagged again only after N more full passes.
Keep is a relayed command like the other writes; the remote store needs
`dashboard/remote/migrations/20261119-eval-set-keep-command.sql` run once.

**Calibration verdicts (#876).** When the operator thinks the panel got a
case wrong, **I disagree** on any Results case records which of two arms was
better on one axis, and why:

```bash
bun evals/evals-set.ts calibrate --case <id> --arm <a> --arm <b> --axis <axis> --prefer <a|b> --reason "<why>" [--by <name>]
```

The verdict is stored on the test-set case (`calibration`), in one commit,
through the same locked write as every other case change. A case the set
does not hold is refused, and so is a malformed verdict, by its dotted path.
Verdicts are graded-only: `withoutGraded` drops them, so an improver never
fits to a person's verdicts. A Results case from a run that did not come from
the set is matched to the set by repo and PRs. The Test set screen counts each
case's verdicts and lists them with their reasons only when the project relays
details (`relayEvalPatches`). A summary-only project shows the counts and never
the reasons. **Calibrate next** lists the cases that the newest set run holding
them contested, with the cases that have no verdict yet first: there a person's
verdict matters most. A verdict sent from the dashboard is recorded `by
dashboard`, because no page knows who the operator is. I disagree is a
relayed command; the remote store needs
`dashboard/remote/migrations/20261119-eval-set-calibrate-command.sql` run once.

**Judge accuracy (#877).** The share of calibration verdicts the panel agrees
with, per axis and overall, each with the number of verdicts it rests on. The
panel's side on a verdict's axis is the arm with the higher mean judge score;
equal means disagree, since the operator saw a difference the panel did not.
A verdict on an axis the panel contested for those arms is left out, and
counted as such. A verdict whose case or arms the run lacks counts nowhere.
With no verdict counted it reads "no calibration yet", never 0% or 100%, or
"no verdict counted" when every verdict was on a contested axis. The means
read only the judges that scored both arms. A noise-floor run gets none. A
set run carries it in three places:

- **Results**, computed fresh from the set (read without a fetch) each time
  the run list is read, so a verdict recorded after the run counts.
- **`report.json` / `## Judge accuracy` in `report.md`**, against the
  verdicts as they stood when the report was written; a rescore re-reads them.
- **The ledger**, where each line keeps the verdicts its case was checked
  against (`calibration`), since a line is written once; `RESULTS.md`
  re-tallies them under `## Judge accuracy`. A line written before #877 has
  none, and the page renders as it did.

The budget bounds hours, not dollars. `caps.trialMinutes` kills one trial,
`caps.batchMinutes` leaves the rest not run, and a not-run trial counts in no
rate. Costs without a runner figure or `rates` stay unknown, and a total that
has unknown costs in it is marked as a lower bound.

These numbers show direction, not significance. A batch is ten tickets or
so, picked from one clerk's board. Judges have their own biases, which a
panel of two families narrows but does not remove, and the human arm had
reviewers and context the agents did not. Read a gap between arms as a reason
to look at the diffs, never as a verdict on its own. The skipped
tickets section says which tickets could not be replayed and why. A sample
that skips most of the board describes the tickets that were left.

### Guardrail verdict (#871)

A set run with exactly two agent arms, one of them the live setup (lineup
`live`, no overlay) and the other the proposal, carries a guardrail verdict in
`report.json`, under `## Guardrails` in `report.md`, and on its Results card.
Runs carry no goal yet, so it judges both goals, each condition with its
reason:

- **quality**: every selected case ran on both arms; objective score up
  beyond the noise floor (a gap exactly at the floor is no gain); no case the
  baseline passes is lost; judge score not down; cost at most
  `evalsGuardrails.maxCostRise` more (default +15%).
- **cost**: every selected case ran on both arms; tokens down at least
  `evalsGuardrails.minTokenCut` (default 10%); no case lost; objective score
  not down; judge score down by no more than the noise floor.

Scores and spend are compared on the cases both arms ran. Cost is reported
USD when every trial of both arms reported it, else tokens. A missing or
stale noise floor fails the floor-bound condition with "remeasure the noise
floor", so the verdict never passes on it. Two live arms, none, or more than
two agent arms get no verdict.

### Recommended-runs inbox (#872)

The inbox is a per-project queue of run plans waiting for the operator, kept
in `.ralph/logs/experiments/inbox.json` beside the run directories. Each entry
is a plan as the Run screen builds it, plus who recommended it (an `agent` or
a `person`), why, and when. `evals/evals-inbox.ts` reads and writes it:

```bash
bun evals/evals-inbox.ts list
bun evals/evals-inbox.ts add --reason "<why>" [--by <name>] [--agent] < plan.json
bun evals/evals-inbox.ts start <id>
bun evals/evals-inbox.ts dismiss <id>
```

`add` stores a plan only if it passes every check a start makes before it
launches, and is refused in the plan parser's words otherwise. `start` takes
the entry out of the inbox, then launches its plan through the same function
as the Run screen's Start (`startRun`, behind `evals/experiments.ts start`). A
second Start of the same entry, from the local or the remote page, finds
nothing. A refused start puts the entry back. `dismiss`
removes an entry without running it. Nothing starts an inbox run by itself:
the store module cannot start a run, and only `start` does, on an operator's
command.

The Evals tab's **Inbox** screen lists the waiting runs, each with its reason,
its worst-case trial count, and an estimate of its usage from the project's
median trial. **Start** and **Dismiss** act on one entry. On the Run screen,
**Add to inbox** stores the form's plan, with the operator as recommender,
instead of starting it. Its rows carry a plan's summary and never the plan
itself, so every project's inbox is relayed in full, summary-only projects
included. Add, start and dismiss are relayed commands; the remote store needs
`dashboard/remote/migrations/20261119-eval-inbox-commands.sql` run once.

### The improver: Propose improvement (#873)

The improver is a one-shot Claude session on a finished run that has an
analysis. It is not a roster role: it takes no claims, leases, labels or
frontier. The operator picks a **goal**, `quality` or `cost`:

```bash
bun evals/evals-improve.ts propose --run <id> --goal quality|cost [--project <path>] [--model <id>] [--detach]
```

Its input is built by `improverInput` in `evals/eval-improver.ts`, which is the
overfitting guard. It takes field by field the analyst's improvements, the
arms' configurations, the live lineup, the arms' own diffs, trial logs and
review threads (title, priority, answer), the current text of every prompt
file an improvement targets, and each case's id, tags, ticket title and body.
Patches keep their head and logs their tail, at 20 000 characters each, and
the whole input stops at 300 000; what that drops is counted for the model. It never takes held-out tests, checks, operator
notes, report scores, or the reference arm `a`'s diff, the change that
actually merged.

The model answers with one **proposal**:

- a goal, and a kind: `prompt-overlay` (the full text of prompt files, held to
  the overlay rule that only `prompt.md`, `coder.md`, `inspector.md` and
  `prompts/*.md` may be replaced) or `lineup` (stage → model and runner).
  A cost proposal may move a stage to a cheaper model.
- content, and a rationale citing the analyst improvements it answers.

A malformed proposal is refused with the reason, and nothing is stored. So is
an overlay file that drops a `{{…}}` placeholder its current text has, and a
lineup that `models.json`'s validator refuses. A stage moved to another runner
keeps only its runner and model, not the old runner's effort or fallback.

An accepted proposal is stored as
`.ralph/logs/experiments/<run>/proposals/<prop-id>.json`. An overlay
proposal's files go beside it under `<prop-id>/overlay/`. A lineup proposal is
written as `~/.ralph/lineups/improver-<prop-id>.json`: the live `models.json`
with those stages changed.

The proposal then puts a **recommended run** in the inbox, recommended by the
agent `improver`. That run is the current setup against the proposal, on a
subset of the test set. The subset is the cases the cited improvements rest
on, the source run's failed cases, and the active cases sharing a tag with
those, in that order, capped. The size and whether failed cases are included
are `.ralph/config.json`'s `evalsImprover: { "size": 12, "failed": true }`.
Only a test-set run can be proposed on, and a subset with no active case is
refused, since an empty case list reads as the whole set. Nothing starts the
run.

On the Results screen, a finished test-set run with analyst improvements
shows **Propose improvement** with a goal picker. It sends the command
`POST /api/evals/improve/propose` (`{run, goal}`, relayed remotely), which runs
the CLI with `--detach`. The run is checked at once, and the model session
runs in the background. Each propose logs to its own
`<run>/improver-<nonce>.log`, and the model's transcript goes to
`improver-<nonce>.model.log`. A refusal after the start is recorded only
there. The
remote store needs
`dashboard/remote/migrations/20261119-eval-improve-command.sql` run once.

### Proposals: from subset run to verdict (#874)

The Evals tab's **Proposals** screen lists every proposal for the project,
newest first, with its goal, kind, status and verdict, and links to the run it
came from and to its subset and full-set runs. Its status is never stored: it
is read off the runs that carry the proposal's arm (lineup
`improver-<prop-id>`, or an overlay under `proposals/<prop-id>/overlay`):

| Status       | Means |
| ------------ | ----- |
| `proposed`   | its subset run waits in the inbox |
| `subset-run` | the subset run is running, or finished promising and its full-set run is not yet recommended |
| `full-run`   | the full-set run is recommended in the inbox, or running |
| `passed` / `failed` | the guardrail verdict (#871) on the full-set run, per condition; for a prompt proposal, its `rejudge` verdict (#878) |
| `suggested` / `confirmed` | a test-set proposal (#878) waiting on the operator's Confirm, or one the set now shows done |

A subset run is **promising** when every condition of the proposal's goal
passes except the noise-floor ones (`objective-up`, `judge-within-floor`):
the floor is measured on the whole set, so a few cases say nothing against it.
A promising subset run earns exactly one full-set run in the inbox (same arms,
scoring and repeats, `cases: []`), recommended by the agent `improver` the next
time the proposals are read (`bun evals/evals-proposals.ts list`, which the page and
the bridge call); the proposal file records it as `full`, under a lock, so it
is never recommended twice, and a dismissed one is not asked again. An
unpromising subset run marks the proposal `failed` with the conditions that
lost it and recommends nothing. A failed proposal stays listed with its
verdict, so the operator can see what was tried and why it lost.

The rows never carry the proposal's overlay, lineup or a diff. The rationale
and the analyst improvements it answers are shown only when the project set
`relayEvalPatches`; a summary-only project relays goal, kind, status and
verdict. The read is `GET /api/evals/proposals`, relayed as the
`evals-proposals` snapshot at the feed cadence; it needs no migration.

### Open PR: a passed proposal becomes a change a person merges (#875)

A `passed` row has one action, **Open PR**. It is a command request
(`POST /api/evals/proposals/open-pr {"proposal"}`, relayed as
`eval-proposal-open-pr`), and the machine runs
`bun evals/evals-proposals.ts open-pr <prop-id>`, which:

- recomputes the proposal's status from its runs and refuses anything but
  `passed`, so a stale or forged page cannot open a PR;
- answers the PR already open on `evals/proposal-<prop-id>` instead of opening
  a second, and refuses when a merged or closed one exists (a person decided);
- applies the change in a scratch worktree of ralph off `origin/main`: an
  overlay's prompt files, or the lineup laid over the CURRENT `models.json`
  (not the trial's snapshot, which would revert later edits). An overlay
  replaces files whole, so the improver records each file's base hash when it
  proposes, and open-pr refuses when `origin/main`'s copy differs (propose
  again on the current prompts). What is staged is fenced to prompt files or
  `models.json` alone;
- commits `prompts: …` or `models: … (#803)` with the rationale as its why,
  pushes the branch, and opens the PR with `gh`. Its body carries the set
  version, the panel and the noise floor it was proven against, the
  scorecard, the guardrail verdict with each condition's reason, the
  quality-vs-cost plot as a table of its numbers, and the contested cases.

Nothing merges it: no code path calls `gh pr merge`, and a test pins that.
`evalsImprover.autoMerge` parses and defaults off but changes nothing. A store
created before this needs
`dashboard/remote/migrations/20261120-eval-proposal-open-pr-command.sql`.

### Evaluation proposals: judges, analyst and the test set (#878)

The improver may also propose a change to the evaluation itself, under rules
that keep it from grading itself up. Five more kinds:

| Kind | Content | Settled by |
| ---- | ------- | ---------- |
| `judge-prompt` | new opening instructions for the judge panel | `rejudge` |
| `analyst-prompt` | new opening instructions for the analyst | `rejudge` (always fails today) |
| `case` | a new case from merged PRs no case holds | the operator, on Test set |
| `check` | a test file as the check for a case that has none | the operator, on Test set |
| `retire-suggestion` | retire a case its set runs show saturated | the operator, on Test set |

The judges' and the analyst's opening instructions live in
`eval-prompts/judge.md` and `eval-prompts/analyst.md`. Every scoring pass reads
them, so a file there changes all judging. When a file is missing or empty, the
text built into `evals/eval-panel.ts` and `evals/eval-analyst.ts` is used, which is the
normal case.

A **prompt proposal** queues no subset run. Instead,
`bun evals/evals-proposals.ts rejudge <prop-id>` scores the run the improver read
twice, in scratch copies (the source run is never written), on the cases that
carry calibration verdicts: once with the current instructions and once with
the proposed ones. It passes only when judge accuracy against the operators'
calibration verdicts rises AND no arm's objective outcome changes. The mean
score is reported, but raising scores alone never passes. The verdict is stored
once, in `proposals/<prop-id>/verdict.json`, and is final: to try again,
propose again. Accuracy is compared only on the same verdicts (the
`same-verdicts` condition), so a prompt cannot gain by contesting the ones it
would get wrong. A `rejudge.lock` beside the verdict fences two re-judges of
one proposal; if a re-judge died, remove the lock it names. An analyst prompt
is not rescored: its instructions never reach the judges, so it fails at once
on `measurable` until an analyst-accuracy measure exists. A passed one has **Open PR**. The PR changes only its
`eval-prompts/` file, is refused when `origin/main`'s copy has moved since the
proposal was measured, and carries an **Accuracy evidence** section (current
vs proposed accuracy per axis, the conditions, the mean score) in place of the
scorecard.

A **test-set proposal** only adds a case or a check, or suggests a retirement.
One that would edit or remove an existing case, its held-out tests, its check
or its notes is refused when proposed, with the reason. An accepted one is
`suggested`. It is listed under **Suggested by the improver** on the Test set
screen, and nothing reaches the set until the operator presses **Confirm**.
Confirm sends the screen's own add, check or retire command, so a suggested
check still has to fail on the base and pass on the reference (`evals-set.ts
check`). An improver's check names a test file only, never a command: a
model-written command would run on the host after one click, so a command
check stays an operator's. Once the set shows the change, the proposal reads `confirmed`; if the
set has moved so that it would now edit something, it reads `failed`. A
test-set proposal never opens a PR. On a summary-only project, the row shows
no content and no Confirm.

## Keep the backtest results

`backtest/backtest-ledger.ts` keeps one permanent record per clerk project on this
repository's `main`: `backtests/<project>/RESULTS.md`, rendered from
`ledger.jsonl` beside it. It publishes under the journal's lock and worktree.

```bash
bun "$RALPH_HOME/backtest/backtest-ledger.ts" nightly backtest.json
bun "$RALPH_HOME/backtest/backtest-ledger.ts" record <run-dir> --project-id <id>
```

`nightly` takes the same config as `evals/experiments.ts backtest`. It reads the
ledger from a freshly fetched `origin/main`, samples only tickets the ledger
does not hold and whose human PRs it does not name, runs them in
`.ralph/logs/experiments/nightly-<day>` and records them. `sample.cap` is how
many new tickets one night may pay for. With nothing new it spends nothing.

- A ticket whose trial did not run is not recorded, so the next night retries it.
- A ticket's first verdict stands; a later run does not replace it.
- A ledger it cannot fetch or parse stops the night before any model runs,
  because reading it as empty would pay for every ticket again.
- A run cut short (a reboot mid-scoring) or whose record failed stays on disk. The
  next night finishes and records it first, in its own directory, and samples
  nothing new until it has. Finished trials are not run again.

Run it from a user timer, not from a session shell. The token comes from the
clerk's secrets, for that one command:

```ini
# ~/.config/systemd/user/ralph-backtest-nightly.service
[Service]
Type=oneshot
WorkingDirectory=<clerk checkout>
ExecStart=/bin/bash -lc 'export RALPH_CLERK_JIRA_TOKEN="$(doppler secrets get RALPH_CLERK_JIRA_TOKEN --plain -p <project> -c <config>)"; exec bun %h/ralph/backtest-ledger.ts nightly %h/.ralph/backtests/<config>.json'

# ~/.config/systemd/user/ralph-backtest-nightly.timer
[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
[Install]
WantedBy=timers.target
```

### The loggd fixture mirror

```bash
bun ~/ralph/fixtures/mirror-check.ts install-timer   # once, on the host that has ~/loggd
bun ~/ralph/fixtures/mirror-check.ts                 # compare now
bun fixtures/sync-fixtures.ts                        # the fix, from a Fresnel worktree
```

`fixtures/loggd/.ralph` is a copy of loggd's `.ralph/`, and many suites read it
as input. No test compares it with loggd: a merge there would turn every build
here red, whatever its diff (#775). `fixtures/mirror-check.ts` compares them
once a day instead, from the `ralph-mirror-check.timer` systemd user timer
(08:00). It fetches both repositories and compares their `origin/main`, so a
harness checkout that lags `main` does not matter. It runs on the host because
loggd is private and GitHub Actions cannot read it.

- **Drift** opens one `ready-for-human` ticket in this repository, or updates
  the open one, with the files that differ and the command to run. The same
  drift the next day writes nothing, and a changed one replaces only the report,
  not what a person wrote around it. It never opens a pull request, and never
  closes the ticket: the pull request that refreshes the mirror does.
- **A side it could not read** (no checkout, a failed fetch, an empty tree) is
  an error, not "no drift": it exits 1 and touches no ticket. A failed tracker
  call exits 1 too, and never opens a second ticket. Either way the unit retries
  every 20 minutes, four tries in all. After that the unit shows as failed;
  `journalctl --user -u ralph-mirror-check` has the reason.

`fixtures/sync-fixtures.ts` fetches the loggd checkout and rewrites the mirror
from its `origin/main`. Open a pull request with the result, and fix in it any
suite that relied on the old configuration. Both commands read `~/loggd`, or the
checkout `RALPH_MIRROR_SOURCE` names; the installed timer does not carry that
variable. `uninstall-timer` removes the timer.

## Known gaps

The frontier cannot prove every prompt-level condition, including every open-PR
relationship. A ready verdict is eligibility evidence, not permission to
duplicate work. Preserve the iteration's recheck before claiming. The rescue
limit is not one of those conditions: it is the `<loop>-blocked` label the
second failed rescue applies, which the frontier and the gate both honour, and
removing the label resets it. Two things remove it — an operator, and the
triager's `unblock` op, bounded as above. No other op may clear another loop's
claim label.

Synthetic multi-loop tests do not measure shared provider quotas, CI capacity, or
live merge races. Observe those when increasing concurrency instead of treating
passing fixture tests as a production capacity measurement.
