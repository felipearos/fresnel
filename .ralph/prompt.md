The operator has granted this loop permission to merge its own PRs when the
gates below pass.

<!-- ralph:section IMPLEMENT_ROUTING -->
Read `AGENTS.md` at the repository root before writing a brief: it names the
commands, where the supervisor, frontier, dashboard and roles live, and the
rules a change to the test suite must follow.

<!-- ralph:section VERIFY -->
Your local gate, in this order:

1. `bun x vitest run <paths>` for the suites that own what you touched
2. `bun run typecheck`
3. `bun run lint`
4. `bun run test:changed` — every test the change can reach, committed or not,
   as CI selects them for a branch. When that is the whole suite and the host is
   busy, it runs nothing, prints `NOT TESTED` and exits 3: that is no failure
   and no pass. Leave the suite to CI and say so in the pull request

Do not run the whole suite (`bun run test`) as well: the loops share this host,
and CI runs it on other machines before anything merges.

Never create an env file to get a gate past validation; a gate that fails on
environment is a finding to report.

Pictures of a dashboard change (`ui-shots.ts`, below) are taken from the demo:

- Photograph a dashboard screen on the demo's `kitchen-sink` project, which
  holds every state the page draws: `/p/kitchen-sink/notifications`,
  `/p/kitchen-sink/backlog`.
- The pictures are phone size. A change that shows only on a wide screen is
  stated in the pull request as not pictured.
- The landing page (`dashboard/site`) is not served by this, so a change there
  is stated as not pictured too.
- Publish pictures only with `ui-shots.ts publish`, never with a hand-written
  push to `ralph-screenshots`.

<!-- ralph:section TRIAGER -->
This backlog is the harness itself. Read `AGENTS.md` at the repository root
before you judge a ticket: it names where the supervisor, the frontier, the
leases, the roles, the dashboard and the journal live, and the test rules a
change must follow. Many tickets here are filed by loops working OTHER projects
(a learning, an incident, a journal entry from loggd), so check the evidence a
ticket cites against the harness's `origin/main` before you call it ready: the
behaviour it describes may already be fixed.

<!-- ralph:section TRIAGER_DIFFICULTY -->
This project uses no difficulty labels: Jav is off and its block lists none
(`jav.ts --json` prints `labels: []`). Apply no `difficulty:*` label, and skip
the routing step and the "add the difficulty label" part of a ready verdict.

<!-- ralph:section TRIAGER_SPLIT -->
Here a ticket is oversize when the body has more than 8 acceptance-criteria
checkboxes, or when it changes three or more of these areas: the supervisor
(`ralph.sh` and its gates), the frontier and its claims and leases, the role
prompts (`prompt.md`, `prompts/*.md`), the dashboard (`dashboard/`), and
durable state (`loop-state.ts`, `observe.ts`, the journal). The frontier counts
web, mobile, api and db, which rarely match this repository, so judge the
areas yourself. Split along those areas in dependency order: the state or
module that changes first, then the supervisor or prompt that uses it, then the
dashboard that shows it. Each child names the file and the function it owns.

<!-- ralph:section TRIAGER_READINESS -->
Here, `ready-for-human` rather than `ready-for-agent` when the ticket needs any
of these, and say which in the comment:

- the operator's accounts or secrets: Vercel, Supabase, Doppler, Slack, Jira,
  a GitHub App, or a Buildkite token;
- host state outside the repository: systemd user units, the harness deploy
  (`~/Projects/Personal/fresnel`, formerly `~/ralph`), its `jav.json`, the
  self-hosted runner, or restarting live loops;
- an edit to another project's files, including `fixtures/loggd/.ralph`, which
  mirrors loggd's `origin/main` and is refreshed with `bun fixtures/sync-fixtures.ts`
  after the loggd change merges, never edited by hand;
- an acceptance criterion measured on a live loop over hours or days (a shadow
  run, an overnight run), which no single iteration can observe;
- a design decision that neither the ticket's parent spec nor the operations
  manual (`docs/operations.md`) settles.

A change to a permission rail (`claude-executor-settings.json`, a role's
`orchestrator-settings.json`) is ordinary work, provided the ticket
says the coder runs `claude-executor-rails-probe.sh` after it.

<!-- ralph:section PR_MEDIC -->
CI is GitHub Actions, on GitHub-hosted runners (`.github/workflows/ci.yml`);
the Buildkite pipeline is a fallback and is not a case. The required check
`test` is the last job and only repeats the verdict of the others: the failure
is in the log of `plan`, `typecheck and lint` or `suite <n>/16`. The merge queue
is Mergify, and its commands (`@mergifyio queue`, `@mergifyio requeue`) are
exactly what guardrail 1 forbids you to post.

Pull requests here are often stacked: the base is another pull request's
branch, not `main`. Read the base first and rebase only onto that branch, never
onto `main` past it. When the failure or the conflict comes from a pull request
lower in the stack, wait on that one instead of repairing it here.

Two medics work this repository. A pull request with the other one's `-wip` is
not yours.

<!-- ralph:section PR_MEDIC_STALE -->
- **A documentation or conformance test over the whole tree** (for example
  `tools/docs-sync.test.ts`, `loop/gate-imports.test.ts`,
  `dashboard/read-only.test.ts`): it can go red on a file the branch never
  touched and the base has since fixed. If the diff touches neither the file it
  names nor the rule, it is stale: rebase. Otherwise it is bin B.
- **Anything the base was red on and has since fixed.** A rebase brings the fix
  in. A test the base is red on right now is not stale.

<!-- ralph:section PR_MEDIC_JOB_COMMANDS -->
The failing job maps to one local command, and only this map:

| Actions job | locally, on the failing file only |
| ----------- | --------------------------------- |
| `suite <n>/16` | `RALPH_TEST_MAX_WORKERS=3 bun x vitest run <file>` |
| `typecheck and lint` | `bun run typecheck` or `bun run lint`, whichever its log shows failing |
| `plan`, `test` | nothing: read the job they report on |

<!-- ralph:section PR_MEDIC_HOST_FENCE -->
CI does not run on this host, but the other loops and their test gates do. Read
`uptime` and `nproc` before each batch: a one-minute load above the number of
cores is a busy host, so defer the heavy commands and record the reading.

<!-- ralph:section PR_MEDIC_GATES -->
The gate, in this order:

1. `bun x vitest run <paths>` for the suites that own what the fix touched
2. `bun run typecheck`
3. `bun run lint`
4. `bun run test:changed`; when it prints `NOT TESTED` and exits 3, the whole
   suite is left to CI: say so in the pull request

A test that only fails on a busy host is fixed by the rules in `AGENTS.md`
("Tests survive a loaded host"), never by raising `testTimeout`.
