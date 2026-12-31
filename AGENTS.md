# Fresnel — autonomous backlog loops

Fresnel, a software factory, runs Claude Code iterations unattended, overnight, against the
GitHub issues of a project (today: loggd, and this repository itself). Its
harness is called Ralph: `ralph.sh`, the `RALPH_*` settings, `.ralph/` configs. Nothing here
may hang, halt or lose a claim while nobody is watching: a missing or
malformed signal falls back to existing behaviour, never to a stuck loop.

Issue and PR numbers written before the move (#1–#888) in code, docs, journals
and commit messages refer to the private repository this public one replaced on
2026-11-20, where that history stays; this repository numbers from #1 again.

## Commands

| Purpose | Command | Notes |
| --- | --- | --- |
| Install | `bun install --frozen-lockfile` | Bun >= 1.4 |
| Typecheck | `bun run typecheck` | root `tsconfig.json` plus `dashboard/ui`, `dashboard/site` and `dashboard/app-worker`, at once and incrementally (`ci/typecheck.sh`) |
| Lint | `bun run lint` | oxlint; a warning fails it (`--deny-warnings`) |
| Tests | `bun run test` | vitest, the whole suite; CI runs it before a merge |
| Tests a change reaches | `bun run test:changed` | the local gate (`ci/test-changed.sh`); exits 3, untested, when that is everything, or all but the demo's browser suites, and the host is busy |
| One suite | `bun x vitest run <file>.test.ts` | |
| Dashboard | `bun dashboard/server.ts` | local, 127.0.0.1:8791 |
| Landing page | `bun run site:dev` / `bun run site:build` | `dashboard/site/README.md` |
| Render a prompt | `bun models/models.ts --render-prompt prompts/prompt.md` | run from a project worktree |

CI is GitHub Actions (`.github/workflows/ci.yml`, required check `test`):
on GitHub-hosted runners, through `.buildkite/test.sh`: a `plan` job, then
typecheck with lint and the suite in sixteen shards of about equal time
(`test-support/test-shards.ts`), all at once; `test` is the last job and passes
only when every other did. A branch runs only the tests its change can reach
(`ci/test-scope.ts`: `vitest related` plus tests that name a changed file,
every suite but the demo's browser ones when a script reaches the change and the
demo is not built of it, or everything when the suite's configuration changes); `main` and the merge
queue run the full suite, and `main` skips a tree the queue has just passed
(`ci/green-run.sh`). The
loops run `bun run test:changed` on their own host, the same selection over
uncommitted work too, so every test must pass on a loaded machine. The Buildkite pipeline
(`.buildkite/pipeline.yml`, agent in `ops/buildkite`) is the fallback.

## Where things live

The root holds only the entry points (`ralph.sh`, `ralph-once.sh`, `start.sh`,
`status.sh`), their suites and the repo config. Everything else sits in a
folder by what it does; tests sit beside their sources.

- `ralph.sh` — the supervisor (bash). One iteration is one `claude -p` session
  driven by `prompts/prompt.md`, with phases, control checkpoints and gates.
  `RALPH_HOME` is the repo root: every harness path is written from there.
- `prompts/` — the harness prompts (`prompt.md`, `coder.md`, `inspector.md`,
  one per role) and the code that assembles them (`prompt-overlay.ts`,
  `phase-prompt.ts`, `ship-prompt.ts`). `{{PROJECT_*}}` placeholders are
  filled from the project's `.ralph/*.md` fragments by `models/models.ts`.
- `models/` — `models.ts` / `models.json`: which model and runner each stage
  uses; `jav.ts` (difficulty routing), the roster, `harness-catalog.ts` and
  `model-updates.ts`.
- `roles/` — `roles.ts` (coder, triager, ci-doctor, pr-medic, …), each role's
  behaviour and its leases.
- `projects/` — a project with several repositories (#914, ADR 0003):
  `project-file.ts` (the host's project file, the marker in a member clone, and
  `membershipOf`, the one question the rest asks; filesystem reads only, since
  the project id is read through it; `sharedStateDir`, where its repositories
  keep the state they share, #917), `project-store.ts` (every write to them, as
  a plan of refusals and steps that can be run again after an interruption,
  #923), `repo-config.ts` (a repository's committed config, or that it is not set up
  yet, #926) and `projects.ts`, the CLI (`create`, `add`, `remove`, `route`, `cap`, `tracker`, `show`, and
  `add-loop` / `remove-loop` for the shared roster, #927, #928).
  `two-repos-end-to-end.test.ts` and `two-repos-github-end-to-end.test.ts` (one
  run, `test-support/two-repos-run.ts`) start a real `ralph.sh` in each of two
  repositories, with the tickets in a keyed tracker and in GitHub issues (#924). A checkout with no marker is a project of its own and reads neither file.
- `loop/` — the supervisor's TypeScript half: `paths.ts` (where `RALPH_HOME`
  is), `project-config.ts`, `gate-rules.ts` (the rule leaf for a project's gates
  and worktree setup: the config check and the dashboard's Settings form both
  use it, and it imports nothing, #1267), `verifier-rules.ts`, `sentinel-rules.ts`
  and `reviewer-rules.ts` (the same for those roles' config blocks: modes, rule
  keys, defaults and checks, #1268), `preflight.ts`, `phase.ts`, `backoff.ts`,
  `controls.ts` / `control-inbox.ts` (the operator command inbox),
  `gate-runner.ts` (the one blocking wait an intake gate runs on: ask,
  poll, waiting line, control and secret re-read hand-backs, and the wait
  helpers every module imports from it; #315, #326: a gate is a poll and its
  wiring) with `gate-contract.ts`, the shared suite every gate on it passes,
  and `gate-imports.test.ts`, which pins that no gate imports another (the
  triager's wrapping the coder's is the one exception),
  `bounded-run.ts` (one run of a command that always ends, whatever the child
  does with its signals and pipes; node builtins only, so the tracker can use
  it, #1250), `probe-run.ts` (one bounded command a gate asks, and a safe
  one-line reason when it fails, #633),
  `push-fence.ts` (a loop in a project with several repositories pushes only to
  its own: the `origin` check every gate waits on, and the git environment
  `ralph.sh` starts a session with, #919),
  `gate-blind.ts` (which loops of the host cannot read what their gate polls,
  and the one alert that is owed for it, #634),
  `harness-version.ts` (which merged changes the checkout the loops run from is
  missing, and which loops started before its last update, #941),
  `loop-memory.ts` (the memory limit all loops share, as `start.sh` asks for it
  before it sets it on `ralphloops.slice`, #957),
  `harness-update.ts` (what every start of a loop runs first: fast-forward that
  checkout, and name the version the run is on),
  `reload.sh` (how a running supervisor replaces itself with the newest harness
  between two iterations: the same process and claim, never stopped; whatever
  fails leaves it running as it was), `reload-state.ts` (what a loop's control
  record says of that), `harness-reload.ts` (the CLI that updates the checkout
  and asks every running agent on older code to do it),
  `run-log.ts` (every run's start and end with its version, and the CLI that lists them),
  `locked-file.ts` (the one way to change a JSON record that processes share:
  its lock, breaking one whose holder died, and the whole write; a new store
  uses it and writes no lock of its own, #1254; `locked-stores.test.ts` holds
  the ones that share state between loops to that, one row each, #1255;
  `lock-files.test.ts` fails, naming the file, when another module opens a file
  exclusively, but for a short list with reasons, #1257; only
  `dashboard/projects.ts`, which may not import it, keeps a copy of its rules,
  held to it by `projects/project-list-lock.test.ts`, #1256),
  `loop-state.ts`, `process-start.ts` (whether a recorded pid is still the
  process that recorded it), `observe.ts`, `timeline.ts`, `speed.ts` (the
  claim-to-hand-off ledger, #578), `push-notification.ts`, `inspect.sh`.
  Durable state the dashboard reads over a process boundary.
- `frontier/` — `next-tasks.ts`, `frontier-gate.ts`: pick the next ticket; the
  `--take-one` claim lock and `<loop>-wip` labels fence loops from each other.
  The coder's gate is one poll (`coderPoll`) on the gate runner, which the
  triager's gate (`triage/gate.ts`) wraps with its hand-off pass (#323).
  `next.ts` runs `next-tasks.ts` from `origin/main`, out of the copy
  `kept-tree.ts` keeps per commit for every loop of the host.
  `census.ts` is the backlog as one value, made by the GitHub and the keyed
  reader alike, with every fact on its issue; the loops, the plan apply and the
  simulation get a frontier only by asking `frontierOf` of one (#612).
  `relations.ts` is the one rule for a ticket's parent, children and blockers
  (`## Parent` text wins over the tracker's own link); it takes the project's
  identity as an argument and holds no state (#611).
  `pull-requests.ts` (the provenance pattern and the shepherdable pull
  request) and `plan.ts` (where the plan lives and whose tickets it names) are
  what other modules read instead of the coder's gate (#314).
  `repo-route.ts` is the one rule for which of a project's repositories builds
  a ticket (its repo label, never a guess), which the frontier and every claim
  path ask (#918). `pr-cap.ts` counts the project's open pull requests against
  its cap (`maxOpenPullRequests` in the project file), under the claim lock (#921).
  `github-quota.ts` is the host's one record of the GitHub GraphQL quota left,
  asked for at most once a minute (`--json` prints whether it is low), and
  `quota-stand-down.ts` whether a loop leaves the frontier unasked because of
  it, for an hour at most (#1003).
  `shared-backlog.ts` is the one reading of a GitHub project's backlog that its
  waiting loops share: only a dry run uses it, a loop's only to learn that there
  is nothing to do, and the dashboard's to draw the backlog. `backlog-mark.ts`
  asks GitHub what changed last, which says whether that reading still holds; its
  CLI is how the dashboard asks.
- `claims/` — `loop-name.ts` (which loop this is, the project's roster, and the
  labels made from a loop's name; it never imports the frontier, #1258),
  `claim-lease.ts`, `host-lease.ts` (with `buildkite-fence.ts`,
  the agent pause a lease drains behind, #90), `claim-race.ts`,
  `resume-holder.ts` (whether another loop holds the ticket Resume work
  would put this loop back on, #281), `loop-turn.ts` (which one of a loop's
  supervisors, one in each repository of its project, may work now, #920), the park and
  blocker stores, `park-blocked-pr.ts` (parks a PR that waits on a `hold` or on
  an open issue, so its loop takes other work), `block-spent-ticket.ts` (makes a coder's
  ticket `<loop>-blocked` when its backoff budget is spent there with no pull request, #1413), `merge-handoff.ts` (a coder's
  green PR handed to the merge queue so its loop takes its next ticket, and the
  sweep that looks after it until it merges), and `gate-verdict-store.ts` (the verdict a holding gate
  waits on after an iteration refuted it, #771), and `migration-lane.ts` (which
  open PR's migration goes next): leases and locks the loops on
  one host share (stored in git's common directory).
- `tracker/` — the `Tracker` interface every issue read and write goes through
  (GitHub today; Linear and Jira per #330), its in-memory fake and shared
  contract suite, and `tracker/tracker.ts`, the CLI bash and the prompts call
  instead of `gh issue`. `tracker/command.ts` is the one way to run `gh` from
  TypeScript: `gh` and `ghSync` always end, and say whether the call worked,
  failed or may have landed, and whether GitHub throttled it (the rule is
  `frontier/github-rate-limit.ts`); `ghText` is the same call for a caller that
  wants the text or a throw. `tracker/one-gh-runner.test.ts` fails, naming the
  file, when another module starts `gh`; its two exceptions are
  `loop/preflight.ts` and `frontier/frontier-gate.ts` (#1251, #1253).
  `tracker/look-back.ts` decides whether a comment, a new ticket or a pull
  request that timed out is there after all.
  `tracker/closed-census.ts` caches GitHub's
  closed-issue census in git's common directory and refreshes it by delta
  (#115). Linear/Jira credentials live on the host, never in `.ralph/`.
- `ci/` — `ci-log.ts` reads a red check's log: routes to `bk-log.ts`
  (Buildkite) or `gh-actions-log.ts` (GitHub Actions, with a one-time
  `--rerun`); also `check-reading.ts` (what a pull request's or commit's checks say: the one
  reading and verdict, which the CI wait, the backoff, the park probe and the host lease ask,
  #604, #607; `check-table.test.ts` pins that no second table is added, and
  `required-checks-env.test.ts` that no other module reads the startup list of required checks, #608), `pr-wait.ts`, `merge-wait.ts`,
  `ci-queue.ts`, `ci-cancelled.ts` (a cancelled build is not a red one), `base-red.ts`,
  and this repository's own CI helpers: `test-scope.ts`, `green-run.sh` (whether
  a run already passed the full suite on this tree) and `typecheck.sh`; `merge-queue-timeout.test.ts`
  pins that `.mergify.yml`'s `checks_timeout` covers two test jobs in a row (#788).
- `review/` — the review stages' helpers: `local-review.ts`,
  `review-threads.ts`, `findings.ts`, `issue-spec.ts`, `ui-shots.ts`.
- `runners/` — what runs a model: `delegate.sh`, `codex-executor.sh`,
  `opencode-run.sh`, the stream renderers, `claude-account.ts` (which Claude
  account a loop runs on, and what a spent limit does), `runner-limit.ts`
  (the per-host mark of a runner account's usage limit that makes
  `delegate.sh` exit 2 until the limit resets, #78, #631), `runner-failure.ts`
  with `runner-signals.json`, and the permission rails
  (`claude-executor-settings.json`, `claude-orchestrator-settings.json`).
- `usage/` — `usage.py` and the usage-limit guards.
- `evals/`, `backtest/` — the eval CLI (`evals/experiments.ts`) and its parts;
  backtests replay merged work in a sandboxed trial.
- `records/` — `publish-journal.ts`, `learnings.ts`: what every iteration
  records into `journal/` and `learnings/`, pushed to this repository's `main`;
  `journal-cache.ts`, the observer's on-disk journal cache keyed on the
  resolved commit, so one read per commit serves every worktree's observer.
- `reporter/` — the `Reporter` interface the sentinel (#678) reads error
  reporters through (Sentry and PostHog, #163), shaped like `tracker/`: its in-memory fake,
  shared contract suite and the Sentry and PostHog adapters, each tested over
  an emulated API.
- `secrets/` — the `SecretSource` interface every named-secret read goes
  through (value, absent or unread; #759): the Doppler, dotenv-file (#49),
  1Password (`onepassword.ts`, #166) and environment sources, its in-memory
  fake and shared contract suite, `read.ts`, the CLI `ralph.sh` calls,
  `check-exit.ts` (the exit of a token check that could not ask its service, #653), and
  `dotenv-run.sh` / `onepassword-run.sh`, the wrappers a dotenv or 1Password
  project's children run under.
- `ci-doctor/`, `pr-medic/`, `triage/`, `clerk/`, `verifier/`, `sentinel/`, `reviewer/` —
  each role's own gate, stores and rails. No role's gate imports another
  role's gate, but the triager's wrapping the coder's, and no other
  source module imports the coder's gate (`loop/gate-imports.test.ts` pins it, #314,
  #326): what two roles share sits in a module that is not a gate, such as
  `loop/gate-runner.ts` (the wait helpers),
  `ci-doctor/gh.ts` (the doctor's `gh` calls and its ticket writes),
  `ci-doctor/wait-policy.ts` and `ci-doctor/retry-wiring.ts` (the jittered wait
  and the CI retry the pr-medic's gate shares) and `tracker/command.ts`.
  `pr-medic/open-prs.ts` is the one GraphQL query the medic's gate lists the
  open pull requests with, and the reading of its answer (#1073).
  `pr-medic/put-down.ts` is what `ralph.sh` runs when a medic's backoff budget
  is spent: the pull request becomes `<loop>-blocked` and the loop goes on (#940).
- `plugins/` — the plugin host, `plugin-doctor.ts`, `ticket-openers.ts`
  (a ticket opened in another app, for the dashboard's Open in menu) and `ticket-work.ts`
  (what is open in those apps, for the Backlog's icons; `t3-code` answers only that); the `slack` and
  `discord` (#165) notify plugins, which can be on together, and `webpush`
  (#870), which sends an alert to the push devices. A project turns
  plugins on in its config; `~/.config/ralph/plugins.json` turns one on for the
  whole host, for alerts only (#868).
- `push/` — the operator's own phones and desktops, for encrypted push alerts
  (#869): `store.ts` (the devices and the host's signing keys, in
  `~/.config/ralph/push/`, secrets), `choices.ts` (which kinds and projects
  each one gets, #873), `send.ts` (one message to the ones that want it
  within 8 seconds, no retries), `push.ts`, the CLI, and `kinds.ts` (every kind
  of alert, its plain name and whether a device gets it by default: a new kind
  goes in here too, #870). A device belongs to the host, not to a project, and is not a
  Connector (ADR 0002). The dashboard changes the devices through the CLI
  (`dashboard/push-adapter.ts`, #871).
- `automations/` — `automations.ts` (scheduled loop actions and agent
  prompts, per project or across all of them, fired by the
  `ralph-automations` systemd user timer running `automations.ts tick`) and
  `schedule.ts` (cron in a timezone).
- `connectors/` — the Connector catalog (each Connector in the one Slot it
  fills; `GLOSSARY.md`, ADR 0001) and `connectors/connectors.ts`, the
  read-only CLI that says whether each is connected on this host and as whom,
  never a token's value. The dashboard's Connectors page reads it (#159).
  `connectors/store.ts` is the host connector store (#160, #162): a
  Connector's tokens (Sentry, PostHog, Vercel, Netlify, Buildkite, Slack's settings and Discord's webhook) kept
  in `~/.config/ralph/connectors/<project>/` (mode 0600), tested, saved and
  removed by the Add connector modal; `secrets/read.ts` hands them to the
  loops when the secrets manager has no entry.
- `dashboard/` — the local operator page (Bun HTTP + React). It shells out to
  the CLIs above for everything about loop state, and imports ralph TypeScript only
  where house rule 3 allows it. `dashboard/read-only.test.ts`
  pins that with rules over every module it finds in the folders: which may import
  which harness module, start a process, signal one or write a file, each a closed
  list with reasons. An import between two of the dashboard's own modules edits
  nothing there; a rule that fails is a finding, not a list to widen (#1266).
  Every HTTP route is one row of the route registry
  (`dashboard/route-table.ts`), decided by four adapters: the local server's
  feature groups (`*-group.ts`, put together in `local-world.ts`), the design
  preview, the demo and the hosted function. To add one, follow "The route
  registry" in `dashboard/README.md`: the row with its response type, a
  handler in the feature's group, a decision in the preview and in the demo,
  and the `read-only.test.ts` pins for a new command line.
  `dashboard/remote/` and `api/index.ts` are the Vercel-hosted
  remote dashboard; `dashboard/demo/` is the demo, the shell over a simulated
  factory in the browser (`bun run dashboard:demo`, `bun run demo:build`; its
  `kitchen-sink` project, `demo/showcase.ts`, holds every state the page
  draws, so a new state gets its example there; its phone suite, `demo/phone/`,
  has a `<screen>.screen.ts` and a `<screen>.e2e.test.ts` for each screen, so a
  phone ticket edits its own screen's files and no list of all of them, #1155), and
  `dashboard/site/` the public landing page that links to it, with the
  install guide at `/docs` (`src/docs.tsx`, which restates the README's
  install steps; static Vite +
  React, Linear-style components from the Better Design registry; its README
  says how to build and deploy it).
  `lineup/` is the lineup editor for `models/models.json`.
- `test-support/` — the suite's shared setup: `test-timeouts.ts`
  (`subprocessSuite`), `subprocess-suite-guard.test.ts` (fails, naming the
  file, when a test imports `node:child_process` and never calls it, #774),
  `module-scan.ts` (what a module imports, starts, signals and writes, read off its
  syntax tree, for the dashboard's guard, #1266),
  `test-workers.ts`, `test-shards.ts` (which files each
  CI shard runs), the temp-dir and logs guards,
  `test-ralph-fixture.ts` (the scratch worktree the `ralph-*.test.ts` suites
  drive `ralph.sh` against), `fake-gate-bin.ts` (fake `gh`, `bun` and `git`
  a frontier gate polls through in the gate contract suites);
  `alert-pulls.ts` (which pull request an alert is about, for the push plugin and the dashboard);
  `census.ts` (a census out of one list of issues, for the frontier and triage
  suites); `two-repos.ts` (a project of two repositories, on disk, #917); `stalling-server.ts` (a local server that never finishes an answer);
  `push-service.ts` (a fake push service, and a browser that decrypts what it
  gets);
  `gh-run.ts` (the shared `gh` runner's answers, for a fake `gh`, #1252);
  `fake-issues.ts` (the GitHub issues of several repositories, behind `gh`, #924);
  `fake-gh/` is the fake `gh`, `fixtures/` the mirrored project fixtures.
- `fixtures/mirror-check.ts` — the daily comparison of `fixtures/loggd/.ralph`
  with loggd's `origin/main`, on a systemd user timer. It is not a test, so
  another repository's merge cannot turn a build here red (#775);
  `fixtures/sync-fixtures.ts` is the fix it names.
- `tools/` — `docs-sync.ts` keeps the docs in step with the code: the Claude
  Code Stop hook in `.claude/settings.json` (reminds an interactive session
  once when it changed code but not the doc that describes it) and the
  dead-link check `docs-sync.test.ts` runs over every Markdown file; the same
  suite fails when a path in its `AREAS` table no longer covers a file (#1249).
  `name-guard.ts` is the pre-push hook that refuses a push naming a client
  (house rule 5); install it in every clone a loop pushes from with
  `bun tools/name-guard.ts --install`.
  `prod-explain.ts` (with `tools/prod-explain/`) is the production EXPLAIN
  broker and its client (#346).
- `.ralph/` — this repository's own project config: ralph is a Ralph project.
- `.claude/skills/` — procedures a Claude Code session loads on demand
  (Agent Skills format): `ticket-pickup-check` says whether a loop will take
  an issue and why not.
- `docs/images/` — the README's cards: `data.json` is the snapshot, `render.ts`
  the look, the PNGs their output (`bun run docs:images`). Restyle in
  `render.ts` or refresh `data.json`; never edit a PNG by hand.

Docs: `README.md` is the front page (what it is, the crew, a safe first run)
and `docs/operations.md` the operations manual (5000 lines). Also
`dashboard/README.md`, `lineup/README.md`, `docs/adding-an-agent.md`,
`journal/README.md`, `learnings/README.md`, `incidents/`. A change that adds,
renames or removes a file, a role, a command, a config field or a `RALPH_*`
setting updates the doc that describes it in the same PR; the Stop hook
(`tools/docs-sync.ts`, wired in `.claude/settings.json`) reminds an interactive session that has not.
A dashboard module is described by its own header comment, which changes with
the code, and `dashboard/README.md` describes what is between modules.

## House rules

Five rules this harness will not bend. Each says where it applies and why it
exists; the "Rules for changes" below are the day-to-day conventions.

1. **No stuck loop.** *Where:* `ralph.sh`, every gate and wait (`*-gate.ts`,
   `*/gate.ts`, `await-*.ts`, `claims/claim-lease.ts`, `claims/host-lease.ts`),
   and above all `loop/gate-runner.ts`, the one home of a gate's wait: a new
   gate is a poll and its wiring, never a wait of its own. A missing or malformed
   signal falls back to the existing behaviour; a wait degrades on error and
   never throws. *Why:* the loops run overnight with nobody watching, and a
   halted loop or a lost claim costs a whole night of the backlog.
2. **One door to the tracker.** *Where:* any issue read or write, in code and
   in prompts. Go through the `Tracker` interface (`tracker/`, `tracker/tracker.ts`),
   never `gh issue`. *Why:* projects track work in GitHub, Linear or Jira
   (#330); a direct `gh issue` call works on one and silently misses the
   others.
3. **The dashboard only looks.** *Where:* `dashboard/`. It shells out to the
   CLIs for everything about loop state. It imports ralph TypeScript only from
   the closed list in the read-only test: the lineup editor it serves, the
   helpers that find the harness and name a project, and rule leaves. A rule
   leaf is a module that imports nothing and only computes: allowed values,
   defaults, formats and checks. (The test is `dashboard/read-only.test.ts`.)
   *Why:* the operator page must not be able to change loop state behind
   the supervisor's back, and a process boundary keeps that true. Its writes
   (sleep, controls, automations) go through a harness CLI that reaches a loop
   only through the doors an operator uses by hand: the inbox, `start.sh`,
   the sleep marker.
4. **Tests survive a loaded host.** *Where:* every `*.test.ts`. A test that
   spawns a process calls `subprocessSuite(...)`; wait on a predicate, never a
   fixed sleep; never raise `testTimeout`; assert a wall-clock figure as a
   floor, never an exact value. *Why:* each loop's test gate runs on the
   same machine as the other live loops, so a test that only passes on an
   idle host fails every loop's PR at night.
5. **No client lives in the harness.** *Where:* code, prompts, tests, fixtures
   and docs. A deployment's names (repos, labels, boards, Slack ids, people)
   belong in that project's `.ralph/config.json` or on the host; tests use
   `acme-*` / `example-org` placeholders. `tools/name-guard.ts`, a pre-push hook
   reading a list kept on the host, refuses a push that adds one. *Why:* the
   harness serves several projects and is public; a default spelled with one
   client's names leaked them into every other project and into the history
   of the private repository this one replaced.

## Rules for changes

- Tests sit beside sources as `*.test.ts`. A file that spawns `bash`, `bun`,
  `git` or another process calls `subprocessSuite("<what it spawns>")` from
  `test-support/test-timeouts.ts` at the top. Never raise `testTimeout` in `vitest.config.ts`.
- No fixed sleeps where a predicate wait works; the worker count follows the
  host's free cores (`test-support/test-workers.ts`).
- A wall-clock figure in a test is a floor: `toBeGreaterThanOrEqual(2)`, not
  `toContain("after 2s")`. The startup-preflight test in `ralph-preflight.test.ts` pinned
  "after 2s" and failed on the first GitHub-hosted run (#10); to pin an exact
  figure, inject the sleep the way `loop/backoff.test.ts` does.
- Shared lifecycle changes need `end-to-end.test.ts`; prompt changes need
  `prompts/prompt-render.test.ts`, which renders against `fixtures/loggd/.ralph/`.
- Never write into this checkout's `.ralph/logs` from a test: a globalSetup
  guard (`test-support/test-ralph-logs.global.ts`) fails the run if `.ralph/` changes.
- Match the surrounding style: double quotes, two-space indent, comments that
  say WHY. A supervisor wait degrades on error; it does not throw.
- Permission rails (`runners/claude-executor-settings.json`,
  `pr-medic/orchestrator-settings.json`,
  `ci-doctor/orchestrator-settings.json`) are probed, not read: after editing
  one, run `runners/claude-executor-rails-probe.sh`.
- Commit subjects are `<area>: <what changed> (#issue)`, with a body that says
  why. PRs are squash-merged with `gh pr merge --squash`.
