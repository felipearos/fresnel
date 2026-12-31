# Fresnel

A software factory: a crew of AI coding agents that works a GitHub backlog on
its own. It takes a ticket, builds it, reviews it, gets it through CI and code
review, and merges it. You decide what is worth building; the factory does the
rest. Named after the Fresnel lens, which lets a lighthouse be seen for miles.

**Website:** <https://fresnel-factory.vercel.app> · **Install guide:** <https://fresnel-factory.vercel.app/docs> · **Live demo:** <https://fresnel-demo.vercel.app>
(a simulated factory in your browser, nothing to install)

**Qodo Hackathon 2026:** this repository is my entry in [Build a Software Factory in 30 Days](https://github.com/qodo-hackathon/software-factory-hackathon). Every daily submission is linked [below](#qodo-hackathon-2026).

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
| `reviewer` | Reviews each open PR with a panel of models (Claude, OpenCode Go, …) and posts their merged findings as one summary comment, filing the serious, credible ones as tickets | Fail a check or request changes: it only advises |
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
  CI --> R{"review threads on the<br/>exact final commit"}
  R -- valid finding --> C
  R -- clean --> M["merge"]
```

A loop never waits forever on a missing signal: every gate degrades to the
existing behaviour instead of a stuck loop ([house rule 1](AGENTS.md#house-rules)).

A merge waits for no outside reviewer: the required checks, no conflict and no
open review thread are the whole gate
([No external review gate](docs/operations.md#no-external-review-gate)).

<p>
  <img src="docs/images/hours.png" width="49%" alt="56% of tickets merged outside 09:00-19:00">
</p>

The ticket cards are a snapshot taken on 2 December 2026, rendered from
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

The commands on this page use `~/ralph` for the clone; cloned elsewhere, use
its root instead.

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
   gh label list --limit 1000 --json name -q '.[].name' > /tmp/have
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

A product split over several repositories can be one project, with one tracker
and one crew: [joining them](docs/operations.md#a-project-with-several-repositories).

[`docs/operations.md`](docs/operations.md#per-project-setup) covers every
config field, secrets (Doppler, 1Password or a dotenv file), required checks, and
recovery. [`docs/adding-an-agent.md`](docs/adding-an-agent.md) walks through adding a
loop in any role.

Optional services, each needing its own account: Buildkite or GitHub Actions
(CI logs), Sentry (sentinel, verifier) or PostHog (sentinel), Linear or Jira (tracker), Slack
(clerk), Doppler or 1Password (secrets).

## Where human judgment stays

- Deciding what is ready to build (`ready-for-agent` versus `ready-for-human`).
- A CI failure an agent can't explain: the PR is handed to you with a `<loop>-blocked` label.
- Anything listed in a project's `.ralph/plan.md` as never to be picked.

## Qodo Hackathon 2026

Fresnel is my entry in Qodo's [Build a Software Factory in 30 Days](https://github.com/qodo-hackathon/software-factory-hackathon)
(November 2 to December 2, 2026). The repository was called Software Factory during the challenge, and old links redirect.
Qodo's trial has since ended and the factory no longer uses it: the Qodo merge gate, its config and its connector were
removed in December 2026, so the links below to those files point at the last commit that had them.

**What existed before, and what was built during it.** The harness has run my own projects since August 2026 in a private
repository. On 2026-11-20 I published it here as a fresh history, and everything since is public. That includes the Qodo merge
gate, the tracker CLI, the learnings-to-tickets pipeline, the dashboard's onboarding, the demo, and the move to Buildkite and Mergify.

**Footprint during the challenge** (2026-11-21 to 2026-12-02):
- 114 PRs merged into this repository; the loops built and merged 55 of them end to end.
- Qodo reviewed every PR but one ([#194](https://github.com/felipearos/fresnel/pull/194), a missed event). The loops fixed 168 of its 205 findings across 50 PRs ([`docs/images/qodo.png`](https://github.com/felipearos/fresnel/blob/a2d37ef6d5cad8e099bf6b304613e8b895a02f15/docs/images/qodo.png)).
- Qodo reads 26 imported rules from [`AGENTS.md`](AGENTS.md) and the frontier's contracts from [`.pr_agent.toml`](https://github.com/felipearos/fresnel/blob/a2d37ef6d5cad8e099bf6b304613e8b895a02f15/.pr_agent.toml).

| Day | Challenge | What it shows | Submission |
|---|---|---|---|
| 1 | Your factory's first delivery | The first ticket → PR on the public repo ([#10](https://github.com/felipearos/fresnel/pull/10)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/2#discussioncomment-19788420) |
| 2 | Your factory, your rules | Five house rules in [`AGENTS.md`](AGENTS.md); a test-timing rule mined from a CI failure ([#13](https://github.com/felipearos/fresnel/pull/13)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/4#discussioncomment-19788421) |
| 3 | Connect your factory to the backlog | The tracker CLI as the loops' only door to issues ([#27](https://github.com/felipearos/fresnel/pull/27), [#34](https://github.com/felipearos/fresnel/pull/34), [#35](https://github.com/felipearos/fresnel/pull/35)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/5#discussioncomment-19800625) |
| 4 | Automate your factory's first job | A loop claims an unblocked ticket and takes it to merge ([#16](https://github.com/felipearos/fresnel/issues/16) → [#34](https://github.com/felipearos/fresnel/pull/34)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/6#discussioncomment-19800626) |
| 5 | Make your factory self-improve | A rule imported into Qodo Review Standards from `AGENTS.md` | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/7#discussioncomment-19821206) |
| 6 | Ask your codebase before you build | Qodo Codebase Wisdom on ticket [#22](https://github.com/felipearos/fresnel/issues/22) before building it | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/8#discussioncomment-19819531) |
| 7 | Close the feedback loop | Loops read and answer Qodo's findings; a merge needs a finished review ([#26](https://github.com/felipearos/fresnel/pull/26), [#33](https://github.com/felipearos/fresnel/pull/33)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/9#discussioncomment-19800639) |
| 8 | Review before you commit | `qodo review` on an uncommitted change to the frontier (#22) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/10#discussioncomment-19819670) |
| 9 | Set up quality gates | The written gate in [`.ralph/prompt.md`](https://github.com/felipearos/fresnel/blob/a2d37ef6d5cad8e099bf6b304613e8b895a02f15/.ralph/prompt.md) and [`review/qodo-review.ts`](https://github.com/felipearos/fresnel/blob/a2d37ef6d5cad8e099bf6b304613e8b895a02f15/review/qodo-review.ts) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/11#discussioncomment-19819541) |
| 10 | Factory with verification | The ticket-to-merge pipeline diagram with every gate | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/12#discussioncomment-19819542) |
| 11 | Make the reviewer yours | [`.pr_agent.toml`](https://github.com/felipearos/fresnel/blob/a2d37ef6d5cad8e099bf6b304613e8b895a02f15/.pr_agent.toml) teaches Qodo the frontier's contracts ([#42](https://github.com/felipearos/fresnel/pull/42)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/13#discussioncomment-19819984) |
| 12 | Give your factory the full picture | Every PR carries its ticket and acceptance criteria ([#17](https://github.com/felipearos/fresnel/issues/17) → [#35](https://github.com/felipearos/fresnel/pull/35)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/14#discussioncomment-19819544) |
| 13 | Teach your factory a new skill | The `ticket-pickup-check` skill: "will a loop take #N, and why not" ([#21](https://github.com/felipearos/fresnel/pull/21)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/15#discussioncomment-19797466) |
| 14 | Turn your quality gate into a workflow | A Qodo workflow labels clean PRs; an approval guard keeps `.github/**` for me | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/16#discussioncomment-19843232) |
| 15 | Show your factory | A public LinkedIn post on how the factory works | [Post](https://www.linkedin.com/posts/felipe-aros-70719046_i-built-a-software-factory-a-crew-of-ai-ugcPost-7534079228104007681-l2Of/) · [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/17#discussioncomment-20096542) |
| 16 | Scan your repo with Arnica | A full Arnica scan and the one Medium SAST finding investigated | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/18#discussioncomment-19892441) |
| 17 | What did your agent decide? | One decision in a loop-built PR traced back to its ticket ([#45](https://github.com/felipearos/fresnel/issues/45) → [#59](https://github.com/felipearos/fresnel/pull/59)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/19#discussioncomment-19892443) |
| 18 | Turn a red build into useful feedback | A failed CI job on a loop-built PR traced to its cause ([#54](https://github.com/felipearos/fresnel/pull/54)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/20#discussioncomment-19892448) |
| 19 | What is your factory learning? | An audit of action-required findings merged unaddressed; how learnings become tickets | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/21#discussioncomment-20087547) |
| 20 | Monitor your factory's output | A Checkly check on the search of loggd, the app the factory builds | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/22#discussioncomment-20087161) |
| Final | Finalize your software factory | A factory-filed ticket built, reviewed and merged with no human ([#143](https://github.com/felipearos/fresnel/issues/143) → [#149](https://github.com/felipearos/fresnel/pull/149)); a fresh-setup run ([#194](https://github.com/felipearos/fresnel/pull/194)) | [Comment](https://github.com/qodo-hackathon/software-factory-hackathon/discussions/23#discussioncomment-20096545) |

Screenshots for the daily posts live on the [`hackathon-assets`](https://github.com/felipearos/fresnel/tree/hackathon-assets/shots) branch.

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
