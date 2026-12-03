# Fresnel

A software factory: a crew of AI coding agents that works a GitHub backlog on
its own. It takes a ticket, builds it, reviews it, gets it through CI and code
review, and merges it. You decide what is worth building; the factory does the
rest. Named after the Fresnel lens, which lets a lighthouse be seen for miles.

**Website:** <https://fresnel-factory.vercel.app> · **Live demo:** <https://fresnel-demo.vercel.app>
(a simulated factory in your browser, nothing to install)

It has merged nearly 1,300 tickets across three codebases since August 2026,
this repository among them.

![1,298 tickets merged by agents since 18 August 2026, by month](docs/images/numbers.png)

The harness is called **Ralph**: the supervisor is [`ralph.sh`](ralph.sh), its
settings are `RALPH_*`, and each project opts in with a committed `.ralph/`
directory. The harness itself carries no project-specific knowledge.

## The crew

Each loop on a project's roster holds one role, and a role is the one place its
behaviour is declared ([`roles/roles.ts`](roles/roles.ts)).

| Role | Does | Never does |
| --- | --- | --- |
| `coder` | Claims a ready ticket, plans, writes the code and tests, and shepherds the PR to merge | Triage: it applies no labels and promotes nothing |
| `triager` | Turns untriaged issues into buildable tickets, or says why it can't | Write code or open PRs |
| `ci-doctor` | Watches the base branch's CI and diagnoses, retries or fixes what breaks it | Take tickets off the backlog |
| `pr-medic` | Takes a red PR and gets it back to green | Merge |
| `sentinel` | Turns new or regressed production errors into diagnosed tickets | Write code, or mark anything ready for an agent |
| `verifier` | Follows merged PRs into production and checks each against its ticket | Write code |
| `clerk` | Files reports from a Slack channel as tracker issues for a person to confirm | Write anything from the session itself; code makes every write |

Several coders can share one backlog. Each claims its ticket under a lease and
a `<loop>-wip` label, so no two ever build the same ticket.

<p>
  <img src="docs/images/crew.png" width="49%" alt="The crew: triager, coders, gates, review, merge, with a CI doctor, PR medic and sentinel alongside">
  <img src="docs/images/coders.png" width="49%" alt="Tickets merged per coding agent">
</p>

## How a ticket ships

```mermaid
flowchart LR
  H["You: file an issue"] --> T["triager: make it buildable"]
  T --> C["coder: claim, plan, code + tests"]
  C --> G1{"3 self-reviews<br/>standards · spec · correctness"}
  G1 -- finding --> C
  G1 --> G2{"typecheck · lint · tests"}
  G2 -- red --> C
  G2 --> PR["open PR"] --> CI{"CI"}
  CI -- red --> C
  CI --> R{"code review of the<br/>exact final commit"}
  R -- valid finding --> C
  R -- clean --> M["merge"]
  R -- disputed twice --> Y["hand off to you"]
```

A loop never waits forever on a missing signal: every gate degrades to the
existing behaviour instead of a stuck loop ([house rule 1](AGENTS.md#house-rules)).

On this repository, Qodo reviews every PR and the loop waits for a finished
review of the exact head before it merges
([A Qodo review as a merge condition](docs/operations.md#a-qodo-review-as-a-merge-condition)).

<p>
  <img src="docs/images/qodo.png" width="49%" alt="82% of Qodo's findings fixed: 168 of 205 across 50 PRs">
  <img src="docs/images/hours.png" width="49%" alt="56% of tickets merged outside 09:00-19:00">
</p>

The ticket cards are a snapshot taken on 2 December 2026 and the Qodo card one
taken on 1 December 2026, rendered from
[`docs/images/data.json`](docs/images/data.json) by `bun run docs:images`.

## Not tied to one model or tool

Every stage (orchestrator, executor, mapper and three review axes) picks its own
runner and model in [`models.json`](models/models.json): Claude Code and Codex for
every stage, and OpenCode for the executor. Tickets can be routed to loops by
difficulty label ([Jav](docs/operations.md#jav-difficulty-routing)). Issues
can live in GitHub, Linear or Jira, behind one `Tracker` interface
([`tracker/`](tracker/)).

## Try it

The quickest look needs no install: [the demo](https://fresnel-demo.vercel.app)
runs a simulated factory in the browser: ten projects with their crews at
work, every page of the dashboard alive, a clock you can speed up or pause,
and Reset demo to start the day again. The landing page at
<https://fresnel-factory.vercel.app> is built from [`dashboard/site/`](dashboard/site/README.md).

Prerequisites: Linux, [Bun](https://bun.sh) 1.4 or newer, and git.

```bash
git clone https://github.com/felipearos/fresnel.git ~/ralph
cd ~/ralph
bun install --frozen-lockfile
bun run dashboard:preview      # http://127.0.0.1:8792 — fake loops, touches nothing
bun run dashboard:demo         # http://127.0.0.1:8795 — a simulated factory, all in the browser
```

The preview serves the real operator dashboard over canned projects, so you can
click through loops, the backlog, CI health and the lineup editor without a
token or a running agent.

To check the harness itself:

```bash
bun run typecheck
bun run lint
bun run test                   # ~490 test files, about six minutes
```

## Run it on your project

Running real loops needs more: the `gh` CLI signed in to the project's
repository, the Claude Code CLI (or Codex) signed in, and a project worktree.

1. Copy [`examples/.ralph/`](examples/.ralph/) into your project as `.ralph/`,
   append its `gitignore` to your project's `.gitignore`, add
   [`examples/plan.md`](examples/plan.md) as `.ralph/plan.md`, then edit
   `config.json` (repository, owner, test and typecheck commands, the `loops`
   roster). Commit it.
2. From the project worktree, create the log directory preflight requires and
   the labels the loop needs (`preflight.ts --labels` only prints them), then
   run preflight:

   ```bash
   mkdir -p .ralph/logs
   gh label list --limit 200 --json name -q '.[].name' > /tmp/have
   RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts --labels |
     while read -r label; do grep -qix "$label" /tmp/have || gh label create "$label"; done
   RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts
   ```

   Preflight checks that `claude` (or `codex`) is on your `PATH`, not that it
   is signed in. Sign it in before step 5, or the loop's first iteration fails.
3. File an issue with acceptance criteria and label it `ready-for-agent`.
4. Ask whether a loop would take it:
   `bun ~/ralph/frontier/frontier-gate.ts --once`.
5. Start the loop: `~/ralph/start.sh`. Watch it with
   `bun ~/ralph/dashboard/server.ts` (http://127.0.0.1:8791).

[`docs/operations.md`](docs/operations.md#per-project-setup) covers every
config field, secrets (Doppler or a dotenv file), required checks, and
recovery. [`docs/adding-an-agent.md`](docs/adding-an-agent.md) walks through adding a
loop in any role.

Optional services, each needing its own account: Buildkite or GitHub Actions
(CI logs), Sentry (sentinel, verifier) or PostHog (sentinel), Linear or Jira (tracker), Slack
(clerk), Qodo (PR review as a merge condition), Doppler (secrets).

## Where human judgment stays

- Deciding what is ready to build (`ready-for-agent` versus `ready-for-human`).
- Anything an agent disputes twice with the reviewer, or a CI failure it can't
  explain: the PR is handed to you with a `<loop>-blocked` label.
- Anything listed in a project's `.ralph/plan.md` as never to be picked.

## Documentation

| Document | What it covers |
| --- | --- |
| [`docs/operations.md`](docs/operations.md) | The operations manual: setup, roles, commands, recovery |
| [`AGENTS.md`](AGENTS.md) | Where things live, house rules and rules for changes; read before editing |
| [`docs/adding-an-agent.md`](docs/adding-an-agent.md) | Adding a loop in any role |
| [`dashboard/README.md`](dashboard/README.md) | The operator dashboard |
| [`lineup/README.md`](lineup/README.md) | The lineup editor for `models.json` |
| [`journal/README.md`](journal/README.md), [`learnings/README.md`](learnings/README.md) | What every iteration records, and how recurring findings become fixes |
| [`incidents/`](incidents/) | Incident write-ups |

Issue and PR numbers written before 2026-11-20 (#1–#888) refer to the private
repository this public one replaced.

## License

[MIT](LICENSE).
