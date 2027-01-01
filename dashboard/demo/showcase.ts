/**
 * The demo's showcase project, `kitchen-sink`: one project that holds every
 * state the dashboard can draw, so a visitor finds an example of each without
 * waiting for a simulation to wander into it. A loop per status (running in
 * each phase, held, failed, stale, orphaned, unreadable…), a backlog with every
 * kind of ticket (ready, occupied, blocked, parked, waiting on a person), a
 * pull request in every state, a CI store with every case, a sentinel, a
 * verifier and a reviewer with every outcome, every kind of control record and
 * of alert, a History from every source, and the checkouts that are dirty,
 * unpushed or unreadable. Where `../contracts` lists the states,
 * `showcase.test.ts` holds this project to the list, so a state added there
 * needs an example here.
 *
 * Fixed facts laid out beside the clock, never a simulation, as
 * `automations.ts` lays out the schedule: nothing here moves but the ages. A
 * failed loop stays failed and a held one stays held, which is what a gallery
 * is for; the live projects beside it are where things happen.
 *
 * Like the other projects it answers with RAW facts in the live CLIs' shapes,
 * and the live pure functions build every view from them.
 *
 * Browser-safe: it imports only `../contracts`, `../crew-view`, erased types and the demo's
 * own browser-safe modules, and never reads a clock or `Math.random`.
 */
import {
  PHASES,
  type ActorView,
  type CheckoutReport,
  type CiWaitsView,
  type FollowingWatchView,
  type FrontierForeignBlocker,
  type FrontierTreeNode,
  type FrontierView,
  type HarnessLoopView,
  type HarnessVersionView,
  type IssueHistoryView,
  type JournalEntryView,
  type LearningsRead,
  type LeaseView,
  type LoopRole,
  type LoopStatus,
  type ParkReason,
  type Phase,
  type LoopHarness,
  type PullRowView,
  type PullStatusView,
  type ReviewerPullRow,
  type ReviewerRules,
  type ReviewerRunView,
  type RosterLoop,
  type RuntimeLoop,
  type RuntimeSnapshot,
  type SentinelIssueRow,
  type SentinelRules,
  type Stage,
  type StuckReason,
  type TimelineActivityView,
  type TreeState,
  type UsageView,
  type TicketFactsView,
  type TicketWorkRow,
} from "../contracts";
import type { ControlStatusRead, ControlStatusView } from "../control-adapter";
import { HOME_ONLY_ROLES } from "../crew-view";
import type { RawCommandFile, RawHistory } from "../records";
import { T3_MARK } from "../ui/open-ticket-in-model";
import { SHOWCASE_PLUGINS } from "./doctor";
import { SHOWCASE_ID } from "./page-context";
import { inRepositories, repositoriesCi } from "./repositories";
import { HOST, HOUR, LEASE_MS, MINUTE, NAME_EPOCH_MS, PHASE_LABELS, journalName, type DemoAlert } from "./sim";
import type { DemoProjectFacts } from "./world";
import { SHOWCASE_REVIEWER_RULES } from "./settings-pages";

const DAY = 24 * HOUR;
const BASE = "main";
const REPO_URL = `https://github.com/example-org/${SHOWCASE_ID}`;
const worktreeOf = (loop: string, repo?: string): string => `/home/demo/worktrees/${SHOWCASE_ID}/${repo === undefined ? "" : `${repo}/`}${loop}-loop`;
const runOf = (loop: string, generation = 1): string => `run-${loop}-${String(generation).padStart(2, "0")}`;
export const commitOf = (number: number): string => ((Math.imul(number, 2_654_435_761) >>> 0).toString(16).padStart(8, "0") + "5a0ca5e").repeat(3).slice(0, 40);

/* ------------------------------------------------------------- the crew */

/** What one showcase loop is an example of. */
interface LoopSpec {
  name: string;
  role: LoopRole;
  status: LoopStatus;
  /** Dead unless said otherwise for a status no supervisor is behind. */
  supervisor?: "alive" | "dead" | "unknown";
  stage?: Stage;
  phase?: Phase;
  /** The phase an interrupted ticket was picked back up at. */
  resumedAt?: Phase;
  /** The ticket in hand and, once it has one, its PR. */
  issue?: number;
  title?: string;
  pr?: number;
  /** How long ago the ticket was claimed, in minutes. */
  claimedAgo?: number;
  iteration: number;
  maxIterations?: number;
  /** How long ago the loop last said anything, in minutes: 0 is now. */
  heartbeatAgo?: number;
  lastEvent: [name: string, agoMinutes: number, detail?: string];
  /** What the orchestrator's presence line says. */
  doing?: string;
  stop?: { kind: "completed" | "blocked" | "failed" | "interrupted"; why: string; ago: number; self?: boolean; signal?: string };
  /** The iteration observe reads, where the record is behind it. */
  observedIteration?: number;
  /** Why observe says the run failed. */
  failureReason?: string;
  warning?: string;
  /** The loop's record is missing, unreadable or another loop's: it then carries no state at all. */
  stateProblem?: "missing" | "unreadable" | "foreign";
  worktreeStatus?: RuntimeLoop["worktreeStatus"];
  /** The repository it works in; the first one, unless said otherwise. */
  repo?: "web";
  /** Its supervisor in the other repository went down on its own, while this one runs. */
  besideDown?: true;
}

/**
 * The roster, each loop a different state. Read top to bottom it goes from
 * work in hand, through the ways a loop waits on a person, to the ways it
 * stops and the ways the dashboard cannot vouch for it; the supporting roles
 * come last, as on every roster.
 */
const LOOPS: readonly LoopSpec[] = [
  { name: "ada", role: "coder", status: "running", stage: "iteration", phase: "implement", issue: 4101, title: "Export the monthly report as CSV", claimedAgo: 14, iteration: 7, lastEvent: ["phase.started", 9, "implement"], doing: "implement #4101" },
  { name: "bo", role: "coder", status: "running", stage: "iteration", phase: "finish", issue: 4102, title: "Remember the table's column widths", pr: 7102, claimedAgo: 41, iteration: 12, lastEvent: ["pr.opened", 11, "PR #7102"], doing: "CI is red on PR #7102; the pr-medic medi has it" },
  { name: "cleo", role: "coder", status: "running", stage: "iteration", phase: "finish", issue: 4103, title: "Add keyboard shortcuts to the command palette", pr: 7103, claimedAgo: 55, iteration: 4, lastEvent: ["pr.queued", 3, "PR #7103"], doing: "PR #7103 is in the merge queue" },
  { name: "dex", role: "coder", status: "running", stage: "iteration", phase: "review", resumedAt: "verify", issue: 4104, title: "Validate the import file before the upload starts", claimedAgo: 73, iteration: 9, observedIteration: 10, lastEvent: ["phase.started", 4, "review"], doing: "review #4104", warning: "the correctness reviewer timed out once and was retried" },
  { name: "eli", role: "coder", status: "running", stage: "iteration", phase: "verify", issue: 4105, title: "Show a diff before a bulk edit is applied", claimedAgo: 22, iteration: 3, besideDown: true, lastEvent: ["phase.started", 6, "verify"], doing: "verify #4105" },
  { name: "wes", role: "coder", status: "running", stage: "iteration", phase: "finish", issue: 4155, title: "Remember the last tab on every device", pr: 7102, repo: "web", claimedAgo: 27, iteration: 5, lastEvent: ["pr.opened", 6, "PR #7102"], doing: "waiting for CI on PR #7102" },
  { name: "ori", role: "coder", status: "running", stage: "preflight", iteration: 1, lastEvent: ["preflight.started", 1], doing: "preflight" },
  { name: "fay", role: "coder", status: "blocked", supervisor: "alive", stage: "paused", phase: "review", issue: 4106, title: "Move the settings page to tabs", claimedAgo: 190, iteration: 5, lastEvent: ["held", 96, "paused"] },
  { name: "gus", role: "coder", status: "blocked", supervisor: "alive", stage: "paused", phase: "finish", issue: 4107, title: "Drop the legacy v1 export endpoint", pr: 7107, claimedAgo: 130, iteration: 8, lastEvent: ["held", 48, "decision gate finish"] },
  { name: "hal", role: "coder", status: "blocked", stage: "stopped", iteration: 15, heartbeatAgo: 205, lastEvent: ["loop.stopped", 205, "blocked"], stop: { kind: "blocked", why: "every ready ticket is blocked or waits on a person; nothing left to claim", ago: 205, self: true } },
  { name: "ivy", role: "coder", status: "failed", stage: "stopped", phase: "implement", issue: 4108, title: "Group notifications by project", claimedAgo: 88, iteration: 6, heartbeatAgo: 37, lastEvent: ["iteration.failed", 37, "executor exited 1"], stop: { kind: "failed", why: "the executor exited 1 three times running: the API answered 529 (overloaded)", ago: 37, self: true }, failureReason: "runner failure: api-error at the executor (529 overloaded)" },
  { name: "jax", role: "coder", status: "failed", stage: "stopped", iteration: 21, heartbeatAgo: 310, lastEvent: ["loop.stopped", 310, "usage limit"], stop: { kind: "failed", why: "the Claude account's weekly limit is spent and every retry found it still spent", ago: 310, self: true }, failureReason: "usage limit: the weekly limit resets in 2 days" },
  { name: "kai", role: "coder", status: "completed", stage: "stopped", iteration: 20, maxIterations: 20, heartbeatAgo: 520, lastEvent: ["loop.stopped", 520, "completed"], stop: { kind: "completed", why: "reached its 20 iterations", ago: 520, self: true } },
  { name: "lux", role: "coder", status: "interrupted", stage: "stopped", phase: "implement", issue: 4109, title: "Cache the dashboard's chart queries", claimedAgo: 150, iteration: 11, heartbeatAgo: 64, lastEvent: ["loop.interrupted", 64, "SIGTERM"], stop: { kind: "interrupted", why: "Stop now from the dashboard: it was rewriting a file the migration owns", ago: 64, self: false, signal: "SIGTERM" } },
  { name: "moe", role: "coder", status: "stale", supervisor: "unknown", stage: "iteration", phase: "verify", issue: 4110, title: "Retry a failed webhook delivery with backoff", claimedAgo: 380, iteration: 2, heartbeatAgo: 212, lastEvent: ["phase.started", 212, "verify"] },
  { name: "nox", role: "coder", status: "orphaned", supervisor: "dead", stage: "iteration", phase: "select", iteration: 3, heartbeatAgo: 1500, lastEvent: ["iteration.started", 1500], worktreeStatus: "orphaned" },
  { name: "pia", role: "coder", status: "unknown", supervisor: "unknown", iteration: 0, lastEvent: ["loop.started", 0], stateProblem: "unreadable" },
  { name: "quin", role: "coder", status: "idle", supervisor: "dead", iteration: 0, lastEvent: ["loop.started", 0], stateProblem: "missing" },
  // The medic names no ticket of its own: PR #7102's ticket is bo's claim, and two loops on one ticket would read contested.
  { name: "medi", role: "pr-medic", status: "running", stage: "iteration", phase: "implement", claimedAgo: 6, iteration: 31, lastEvent: ["iteration.started", 6], doing: "fixing CI on PR #7102" },
  { name: "doc", role: "ci-doctor", status: "running", stage: "iteration", phase: "verify", iteration: 18, lastEvent: ["iteration.started", 19], doing: "watching main: holding regression:e2e/report.spec.ts > exports a month" },
  { name: "tria", role: "triager", status: "running", stage: "iteration", issue: 4131, iteration: 44, lastEvent: ["iteration.started", 2], doing: "triaging #4131" },
  { name: "clara", role: "clerk", status: "running", stage: "gate", iteration: 63, lastEvent: ["iteration.ended", 12] },
  { name: "veri", role: "verifier", status: "running", stage: "iteration", issue: 4093, iteration: 27, lastEvent: ["iteration.started", 1], doing: "6h check-in on PR #7093" },
  { name: "senti", role: "sentinel", status: "running", stage: "gate", iteration: 52, lastEvent: ["iteration.ended", 8] },
  { name: "revi", role: "reviewer", status: "running", stage: "gate", iteration: 14, lastEvent: ["iteration.ended", 3] },
];

export const SHOWCASE_ROSTER: readonly RosterLoop[] = LOOPS.map(({ name, role }) => ({ name, role }));

/* ---------------------------------------------------------------- facts */

/** `kitchen-sink`'s facts at real time `nowMs`: every stamp is `nowMs` less a fixed age. */
export function showcaseFacts(nowMs: number): DemoProjectFacts {
  const ago = (ms: number): string => new Date(nowMs - ms).toISOString();
  const minutesAgo = (minutes: number): string => ago(minutes * MINUTE);
  const ahead = (ms: number): string => new Date(nowMs + ms).toISOString();
  const now = ago(0);
  const journal = journalOf(ago);

  const loops: RuntimeLoop[] = LOOPS.flatMap((spec) => [{ ...runtimeOf(spec, journal, minutesAgo, now, ahead), repo: spec.repo ?? "api" }, ...besideOf(spec, minutesAgo, now)]);
  // A checkout no roster loop owns, with another loop's record in it: the Unattributed section's row.
  loops.push({
    worktree: `/home/demo/worktrees/${SHOWCASE_ID}/spike-loop`,
    repo: "api",
    identity: null,
    loopStatus: "stale",
    worktreeStatus: "stale",
    branch: "spike/try-a-new-router",
    state: {
      version: 1,
      run: "run-zed-03",
      owner: { loop: "zed", pid: null, host: HOST },
      worktree: `/home/demo/worktrees/${SHOWCASE_ID}/spike-loop`,
      branch: "spike/try-a-new-router",
      stage: "stopped",
      iteration: { index: 2, max: null },
      heartbeat: ago(6 * DAY),
      lastEvent: { name: "loop.stopped", at: ago(6 * DAY) },
      stopReason: { kind: "completed", why: "the operator's spike ended", at: ago(6 * DAY) },
    },
    stateProblem: "foreign",
    supervisor: "dead",
    presence: null,
  });

  const leases: LeaseView[] = [];
  const github: { issue: number; title: string; loop: string }[] = [];
  for (const spec of LOOPS) {
    if (spec.issue === undefined || spec.title === undefined || spec.role !== "coder") continue;
    const alive = spec.status === "running" || spec.supervisor === "alive";
    const beat = (spec.heartbeatAgo ?? 0) * MINUTE;
    leases.push({
      issue: spec.issue,
      run: runOf(spec.name),
      loop: spec.name,
      owner: `${spec.name}@${HOST}`,
      host: HOST,
      worktree: worktreeOf(spec.name, spec.repo),
      branch: branchOf(spec),
      claimedAt: minutesAgo(spec.claimedAgo ?? 0),
      heartbeatAt: alive ? now : ago(beat),
      // A dead loop's lease lapses a lease-length after its last beat: expired for the long-dead, still held for the freshly failed.
      expiresAt: alive ? ahead(LEASE_MS) : new Date(nowMs - beat + LEASE_MS).toISOString(),
    });
    github.push({ issue: spec.issue, title: spec.title, loop: spec.name });
  }
  // Two loops on one ticket: ada's live lease and nox's label left behind, which reads contested.
  github.push({ issue: 4101, title: "Export the monthly report as CSV", loop: "nox" });
  // A label with no lease behind it: nobody can say when quin claimed it, or whether it still does.
  github.push({ issue: 4111, title: "Let an admin rename a workspace", loop: "quin" });
  // Two loops that let fay's ticket lapse and left their labels on it: three on one ticket, more than its sheet has buttons for.
  for (const [loop, taken] of [["ivy", 420], ["lux", 300]] as const) {
    const spec = LOOPS.find(({ name }) => name === loop)!;
    leases.push({
      issue: 4106,
      run: runOf(loop),
      loop,
      owner: `${loop}@${HOST}`,
      host: HOST,
      worktree: worktreeOf(loop, spec.repo),
      branch: branchOf(spec),
      claimedAt: minutesAgo(taken),
      heartbeatAt: minutesAgo(taken - 10),
      expiresAt: minutesAgo(taken - 60),
    });
    github.push({ issue: 4106, title: "Move the settings page to tabs", loop });
  }

  const snapshot: RuntimeSnapshot = {
    roster: SHOWCASE_ROSTER,
    loops,
    reconciliation: {
      orphaned: [`/home/demo/worktrees/${SHOWCASE_ID}/nox-loop`],
      prunable: [`/home/demo/worktrees/${SHOWCASE_ID}/rex-loop`, `/home/demo/worktrees/${SHOWCASE_ID}/tmp-bisect`],
    },
    claims: { leases, github },
    frontier: inRepositories({ readAt: minutesAgo(1), view: frontierView(ago, ahead), problem: null, prs: pullStates(ago), pulls: pullRows(ago), pullsProblem: null, tickets: TICKET_FACTS }, REPO_URL, ago),
    ciHealthOf: repositoriesCi(nowMs, ago),
    following: { readAt: now, view: { version: 1, watches: watchesOf(ago, ahead) }, problem: null },
    learnings: learningsOf(),
    tracker: { kind: "github", prefix: "#", link: `${REPO_URL}/issues/{n}` },
    plugins: [...SHOWCASE_PLUGINS],
  };

  const controls: Record<string, ControlStatusRead> = {};
  const history: Record<string, RawHistory> = {};
  const checkouts: Record<string, CheckoutReport> = {};
  const notifications: Record<string, string> = {};
  for (const spec of LOOPS) {
    controls[spec.name] = controlOf(spec, minutesAgo, ahead);
    history[spec.name] = historyOf(spec, minutesAgo);
    checkouts[spec.name] = checkoutOf(spec);
    notifications[spec.name] = feedOf(spec, minutesAgo, ahead);
  }

  return {
    project: { id: SHOWCASE_ID, name: "Kitchen sink", path: `/home/demo/${SHOWCASE_ID}`, addedAt: ago(120 * DAY), source: "github" },
    snapshot,
    controls,
    setup: { project: SHOWCASE_ID, status: "ready", baseBranch: BASE, pr: null },
    sleep: { asleep: false, since: null, why: null, by: null, until: null, problem: null },
    ciStore: ciStoreOf(nowMs, ago, ahead),
    ciWaits: CI_WAITS,
    notifications,
    sentinel: sentinelOf(nowMs, ago),
    reviewer: reviewerOf(nowMs, ago),
    history,
    checkouts,
  };
}

const branchOf = (spec: LoopSpec): string | null =>
  spec.issue === undefined || spec.title === undefined || spec.role !== "coder"
    ? null
    : `${spec.name}/${spec.issue}-${spec.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/g, "")}`;

/* ---------------------------------------------------------------- loops */

/** The stage actors of a loop at work: who ran, who is running, and who fell over, by what the loop is an example of. */
function actorsOf(spec: LoopSpec, minutesAgo: (minutes: number) => string, now: string): ActorView[] {
  if (spec.status !== "running" || spec.doing === undefined) return [];
  const started = minutesAgo(spec.claimedAgo ?? spec.lastEvent[1]);
  const orchestrator: ActorView = { stage: "orchestrator", state: "running", invocation: `inv-${spec.name}-${spec.iteration}`, runner: "claude", model: "claude-opus-5-5", startedAt: started, endedAt: null, lastAction: spec.doing, activityAt: now };
  if (spec.name === "ada") {
    return [
      orchestrator,
      { stage: "mapper", state: "completed", invocation: "inv-ada-7-map", runner: "claude", model: "claude-haiku-5-5", startedAt: minutesAgo(13), endedAt: minutesAgo(11), lastAction: "mapped 14 files under src/reports", activityAt: minutesAgo(11) },
      { stage: "executor", state: "running", invocation: "inv-ada-7-exec", runner: "codex", model: "gpt-5.5-codex", startedAt: minutesAgo(9), endedAt: null, lastAction: "editing src/reports/export.ts", activityAt: now },
    ];
  }
  if (spec.name === "dex") {
    return [
      orchestrator,
      { stage: "executor", state: "completed", invocation: "inv-dex-9-exec", runner: "opencode", model: "opencode-go/kimi-k2", startedAt: minutesAgo(40), endedAt: minutesAgo(18), lastAction: "pushed 3 commits", activityAt: minutesAgo(18) },
      { stage: "review.standards", state: "completed", invocation: "inv-dex-9-std", runner: "claude", model: "claude-sonnet-5-5", startedAt: minutesAgo(4), endedAt: minutesAgo(2), lastAction: "no findings", activityAt: minutesAgo(2) },
      { stage: "review.spec", state: "running", invocation: "inv-dex-9-spec", runner: "claude", model: "claude-sonnet-5-5", startedAt: minutesAgo(4), endedAt: null, lastAction: "checking acceptance criterion 3 of 5", activityAt: now },
      { stage: "review.correctness", state: "degraded", invocation: "inv-dex-9-corr", runner: "codex", model: "gpt-5.5-codex", startedAt: minutesAgo(4), endedAt: minutesAgo(1), lastAction: "timed out after 180s; retried on the fallback model", activityAt: minutesAgo(1) },
    ];
  }
  if (spec.name === "eli") {
    return [
      orchestrator,
      { stage: "executor", state: "failed", invocation: "inv-eli-3-exec", runner: "codex", model: "gpt-5.5-codex", startedAt: minutesAgo(20), endedAt: minutesAgo(7), lastAction: "exited 1: the test gate failed twice", activityAt: minutesAgo(7) },
      { stage: "mapper", state: "unknown", invocation: null, runner: null, model: null, startedAt: null, endedAt: null, lastAction: null, activityAt: null },
    ];
  }
  return [orchestrator];
}

function historyRows(spec: LoopSpec, minutesAgo: (minutes: number) => string): IssueHistoryView[] {
  const rows: IssueHistoryView[] = [];
  if (spec.issue !== undefined && spec.role === "coder") {
    const inPr = spec.pr !== undefined;
    rows.push({
      issue: spec.issue,
      state: spec.status === "failed" ? "failed" : inPr ? "pr" : "active",
      pr: spec.pr ?? null,
      // gus opened a draft: the decision gate stands between it and ready-for-review.
      draft: spec.name === "gus",
      title: spec.title ?? null,
      detail: spec.status === "failed" ? (spec.failureReason ?? null) : inPr ? (spec.doing ?? "waiting on CI") : null,
      block: null,
      at: minutesAgo(spec.claimedAgo ?? 0),
    });
  }
  if (spec.role !== "coder" || spec.iteration < 2) return rows;
  // Every outcome a loop's past can hold, a couple per loop, so the Recent list never reads all-merged.
  const base = 3900 + (spec.name.charCodeAt(0) - 97) * 4;
  const past: IssueHistoryView[] = [
    { issue: base, state: "merged", pr: 6900 + (base - 3900), draft: false, title: "Tidy the date picker's month header", detail: null, block: null, at: minutesAgo((spec.claimedAgo ?? spec.heartbeatAgo ?? 0) + 70) },
    { issue: base + 1, state: "handoff", pr: 6901 + (base - 3900), draft: true, title: "Add the audit_log table", detail: "waits on a person applying migrations/0042_audit_log.sql", block: "migration", at: minutesAgo((spec.claimedAgo ?? spec.heartbeatAgo ?? 0) + 190) },
    { issue: base + 2, state: "blocked", pr: null, draft: false, title: "Sync the billing plan from the provider", detail: "the provider's sandbox key is missing from the secrets manager", block: "other", at: minutesAgo((spec.claimedAgo ?? spec.heartbeatAgo ?? 0) + 330) },
    { issue: base + 3, state: "merged", pr: 6903 + (base - 3900), draft: false, title: "Stop the sidebar flickering on resize", detail: null, block: null, at: minutesAgo((spec.claimedAgo ?? spec.heartbeatAgo ?? 0) + 460) },
  ];
  return [...rows, ...past.slice(0, 1 + (spec.name.charCodeAt(0) % 4))];
}

/** ada's token usage: the one loop whose run and session the ledger attributes, so the usage panel has figures. */
function usageOf(spec: LoopSpec): UsageView | null {
  if (spec.name !== "ada" && spec.name !== "dex") return null;
  const heavy = spec.name === "dex";
  const usage = { input: heavy ? 61_200 : 18_400, output: heavy ? 44_900 : 12_100, cache5m: heavy ? 310_000 : 96_000, cache1h: heavy ? 120_000 : 0, cacheRead: heavy ? 4_820_000 : 1_240_000, inputTotal: heavy ? 5_311_200 : 1_354_400 };
  return {
    session: `sess-${spec.name}-${spec.iteration}`,
    runId: runOf(spec.name),
    iteration: {
      turns: heavy ? 148 : 41,
      elapsedSeconds: (spec.claimedAgo ?? 0) * 60,
      usage,
      models: [
        { model: "claude-opus-5-5", usage: { ...usage, output: Math.round(usage.output * 0.7) } },
        { model: "claude-sonnet-5-5", usage: { input: 2_100, output: Math.round(usage.output * 0.3), cache5m: 0, cache1h: 0, cacheRead: 88_000, inputTotal: 90_100 } },
      ],
    },
    run: { steps: spec.iteration, usage: { input: usage.input * 6, output: usage.output * 6, cache5m: usage.cache5m * 6, cache1h: usage.cache1h * 6, cacheRead: usage.cacheRead * 6, inputTotal: usage.inputTotal * 6 } },
    // dex is close to its window, which is what the context meter turns amber for.
    context: { model: "claude-opus-5-5", tokens: heavy ? 912_000 : 184_000, window: 1_000_000, percent: heavy ? 91.2 : 18.4 },
  };
}

function timelineOf(spec: LoopSpec, minutesAgo: (minutes: number) => string): TimelineActivityView[] {
  if (spec.status !== "running" || spec.role !== "coder" || spec.issue === undefined) return [];
  const run = runOf(spec.name);
  const at = spec.claimedAgo ?? 0;
  const row = (stage: TimelineActivityView["stage"], label: string, agoMinutes: number): TimelineActivityView => ({ stage, label, at: minutesAgo(Math.max(0, agoMinutes)), iteration: spec.iteration, run });
  return [
    row("orchestrator", `claimed #${spec.issue}`, at),
    row("mapper", "mapped the files the ticket names", at - 2),
    row("orchestrator", "wrote the plan: 4 steps", at - 3),
    row("executor", "step 1 of 4: the failing test", at - 5),
    row("executor", "step 2 of 4: the implementation", at - 8),
    row("orchestrator", "ran the test gate: passed", at - 11),
    row("review.standards", "standards review: no findings", at - 12),
    row("review.spec", "spec review: 1 finding, fixed", at - 13),
    row("review.correctness", "correctness review: no findings", at - 13),
    row("orchestrator", `opened PR #${spec.pr ?? spec.issue + 3000}`, at - 14),
  ].filter((entry, index) => index <= PHASES.indexOf(spec.phase ?? "select") * 2 + 1 && entry.at <= minutesAgo(0));
}

/**
 * The agent's supervisor in the project's other repository (#927): it waits its
 * turn while this one works, and is down where this one is. `docs`, whose
 * checkout is gone, has none for anybody.
 */
function besideOf(spec: LoopSpec, minutesAgo: (minutes: number) => string, now: string): RuntimeLoop[] {
  if (HOME_ONLY_ROLES.includes(spec.role) || spec.stateProblem !== undefined || spec.worktreeStatus === "orphaned") return [];
  const repo = spec.repo === "web" ? "api" : "web";
  const worktree = worktreeOf(spec.name, repo === "web" ? repo : undefined);
  const alive = spec.besideDown !== true && (spec.supervisor === "alive" || spec.status === "running");
  const ago = spec.besideDown === true ? 18 : (spec.stop?.ago ?? spec.heartbeatAgo ?? 0);
  return [
    {
      worktree, repo, identity: spec.name, loopStatus: alive ? "running" : spec.besideDown === true ? "stale" : "completed", worktreeStatus: "live", branch: null, stateProblem: null,
      supervisor: alive ? "alive" : "dead", presence: null, repoUrl: repo === "web" ? `${REPO_URL}-web` : REPO_URL,
      state: {
        version: 1, run: `run-${spec.name}-${repo}`, owner: { loop: spec.name, pid: alive ? 4243 : null, host: HOST }, worktree, branch: null,
        stage: alive || spec.besideDown === true ? "gate" : "stopped", iteration: { index: 1, max: null }, heartbeat: alive ? now : minutesAgo(ago), lastEvent: null,
        stopReason: alive || spec.besideDown === true ? null : { kind: "completed", why: "stopped with the agent", at: minutesAgo(ago) },
      },
    },
  ];
}

function runtimeOf(
  spec: LoopSpec,
  journal: JournalEntryView[],
  minutesAgo: (minutes: number) => string,
  now: string,
  ahead: (ms: number) => string,
): RuntimeLoop {
  const worktree = worktreeOf(spec.name, spec.repo);
  const worktreeStatus = spec.worktreeStatus ?? (spec.status === "stale" ? "stale" : "live");
  // No readable record: the loop is known by its worktree alone, and observe has nothing to attribute.
  if (spec.stateProblem !== undefined) {
    return { worktree, identity: spec.name, loopStatus: spec.status, worktreeStatus, branch: null, state: null, stateProblem: spec.stateProblem, supervisor: spec.supervisor ?? "unknown", presence: null, repoUrl: REPO_URL, journal, runnerFailures: null };
  }
  const supervisor = spec.supervisor ?? (spec.status === "running" ? "alive" : "dead");
  const alive = supervisor === "alive";
  const run = runOf(spec.name);
  const branch = branchOf(spec);
  const iteration = { index: spec.iteration, max: spec.maxIterations ?? null };
  const [eventName, eventAgo, eventDetail] = spec.lastEvent;
  const lastEvent = { name: eventName, at: minutesAgo(eventAgo), ...(eventDetail === undefined ? {} : { detail: eventDetail }) };
  const heartbeat = alive ? now : minutesAgo(spec.heartbeatAgo ?? eventAgo);
  const phased = spec.phase !== undefined;
  const working = spec.status === "running" && spec.doing !== undefined;
  const loop: RuntimeLoop = {
    worktree,
    identity: spec.name,
    loopStatus: spec.status,
    worktreeStatus,
    branch,
    state: {
      version: 1,
      run,
      owner: { loop: spec.name, pid: alive ? 4242 : null, host: HOST },
      worktree,
      branch,
      stage: spec.stage ?? "stopped",
      iteration,
      heartbeat,
      lastEvent,
      stopReason: spec.stop === undefined ? null : { kind: spec.stop.kind, why: spec.stop.why, at: minutesAgo(spec.stop.ago), ...(spec.stop.self === undefined ? {} : { self: spec.stop.self }), ...(spec.stop.signal === undefined ? {} : { signal: spec.stop.signal }) },
      session: `sess-${spec.name}-${spec.iteration}`,
      ...(spec.phase === undefined ? {} : { phase: spec.phase }),
      ...(spec.resumedAt === undefined ? {} : { resumedAt: spec.resumedAt }),
      harness: harnessOn(spec.name),
      ...(spec.iteration > 1 ? { lastIterationEndAt: minutesAgo((spec.claimedAgo ?? spec.heartbeatAgo ?? eventAgo) + 3) } : {}),
    },
    stateProblem: null,
    supervisor,
    presence: {
      loop: spec.name,
      run,
      status: spec.status,
      supervisor,
      issue: spec.issue ?? null,
      branch,
      iteration: { ...iteration, index: spec.observedIteration ?? iteration.index },
      observedAt: now,
      issues: historyRows(spec, minutesAgo),
      actors: actorsOf(spec, minutesAgo, now),
      recent: [
        { stage: "orchestrator", label: eventName, at: lastEvent.at, iteration: spec.iteration, run },
        ...(spec.iteration > 1 ? [{ stage: "orchestrator", label: "iteration.started", at: minutesAgo((spec.claimedAgo ?? eventAgo) + 1), iteration: spec.iteration, run }] : []),
      ],
      failureReason: spec.failureReason ?? null,
      step: working ? { stage: "orchestrator", action: phased ? PHASE_LABELS[spec.phase!] : "Work" } : null,
      phase: phased
        ? { index: PHASES.indexOf(spec.phase!) + 1, total: PHASES.length, label: PHASE_LABELS[spec.phase!] }
        : { index: working ? 1 : 0, total: spec.role === "coder" ? PHASES.length : 1, label: working ? "Working" : "Waiting" },
      warning: spec.warning ?? null,
    },
    repoUrl: REPO_URL,
    usage: usageOf(spec),
    journal,
    triage: spec.role === "triager" ? { writesLastHour: 17, maxWrites: 20, units: [] } : null,
    timeline: { exists: true, path: `${worktree}/.ralph/logs/timeline.jsonl`, activities: timelineOf(spec, minutesAgo) },
    runnerFailures: { settled: [] },
  };
  if (spec.name === "ivy") {
    loop.runnerFailures = {
      settled: [
        { at: minutesAgo(37), loop: "ivy", run, iteration: 6, stage: "executor", runner: "claude", model: "claude-opus-5-5", issue: 4108, exitCode: 1, kind: "api-error", summary: "the API answered 529 (overloaded) on three attempts in a row", visibility: "live", evidence: ["API Error: 529 {\"type\":\"overloaded_error\"}", "retry 3 of 3 in 40s", "executor exited 1"], note: "retried on the schedule below" },
        { at: minutesAgo(52), loop: "ivy", run, iteration: 6, stage: "review.correctness", runner: "codex", model: "gpt-5.5-codex", issue: 4108, exitCode: 124, kind: "timeout", summary: "the correctness reviewer hit its 180s stage timeout", visibility: "post-hoc", evidence: ["stage timeout after 180s"], note: null },
      ],
    };
    // Mid-schedule: two attempts made, the third a quarter of an hour off.
    loop.retry = { attempt: 2, of: 5, cause: "api-error", nextAt: ahead(14 * MINUTE), spent: false };
  }
  if (spec.name === "jax") {
    loop.runnerFailures = {
      settled: [
        { at: minutesAgo(310), loop: "jax", run, iteration: 21, stage: "orchestrator", runner: "claude", model: "claude-opus-5-5", issue: null, exitCode: 2, kind: "usage-limit", summary: "the account's weekly limit is spent", visibility: "live", evidence: ["Claude usage limit reached. Your limit will reset in 2 days."], note: null },
      ],
    };
    // The schedule's last attempt has been made: nothing more is tried until a person starts it.
    loop.retry = { attempt: 5, of: 5, cause: "usage-limit", nextAt: null, spent: true };
  }
  return loop;
}

/* -------------------------------------------------------------- controls */

const idle = (spec: LoopSpec): ControlStatusView => ({ ralphRun: runOf(spec.name), loop: spec.name, hold: null, gates: [], stop: null, applied: [], deferrals: [], degraded: null, gateQuestion: null, givenUp: [] });

/** Each loop's control record: nothing held for most, and one example of each thing a record can hold. */
function controlOf(spec: LoopSpec, minutesAgo: (minutes: number) => string, ahead: (ms: number) => string): ControlStatusRead {
  if (spec.stateProblem === "unreadable") return { kind: "unreadable", why: "controls status exited 1: .ralph/control/record.json is not valid JSON (unexpected end of input)" };
  if (spec.stateProblem === "missing") return { kind: "none" };
  const record = idle(spec);
  switch (spec.name) {
    case "fay":
      // Paused by a person at a phase boundary, with two gates armed for later.
      record.hold = { kind: "pause", why: "hold until the design review on Thursday", since: minutesAgo(96), gate: null, phase: "review", after: "verify" };
      record.gates = [
        { phase: "finish", since: minutesAgo(140), why: "look at the PR before it opens" },
        { phase: "review", since: minutesAgo(96), why: null },
      ];
      record.applied = [
        { key: "op-fay-2", command: "pause", outcome: "applied", at: minutesAgo(96), why: "paused after verify" },
        { key: "op-fay-1", command: "arm-gate", outcome: "applied", at: minutesAgo(140), why: "gate armed before finish" },
      ];
      break;
    case "gus": {
      const question = "this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?";
      record.hold = { kind: "approval", why: `decision gate finish: ${question}`, since: minutesAgo(48), gate: "finish", phase: "finish" };
      record.gateQuestion = question;
      record.gates = [{ phase: "finish", since: minutesAgo(200), why: "a person approves anything that removes an endpoint" }];
      break;
    }
    case "dex":
      // An orderly stop asked for and not yet reached: the loop finishes its phase first.
      record.stop = { kind: "completed", confirmation: "pending", why: "stop after this ticket: the host is being patched tonight", at: minutesAgo(3), key: "op-dex-4", iteration: 9, issue: 4104, phase: "review" };
      record.applied = [
        { key: "op-dex-4", command: "stop", outcome: "applied", at: minutesAgo(3), why: "stops at the next boundary" },
        { key: "op-dex-3", command: "resume", outcome: "refused", at: minutesAgo(30), why: "the loop is not held: there is nothing to resume" },
        { key: "op-dex-2", command: "release", outcome: "needs-reconfirmation", at: minutesAgo(75), why: "issued against run run-dex-00, which run-dex-01 replaced" },
        { key: "op-dex-1", command: "pause", outcome: "replayed", at: minutesAgo(80), why: "already applied" },
      ];
      break;
    case "eli":
      // A command the loop has not reached yet, tried several times.
      record.deferrals = [
        { key: "op-eli-2", command: "abandon", since: minutesAgo(5), attempts: 3 },
        { key: "op-eli-1", command: "arm-gate", since: minutesAgo(2), attempts: 1 },
      ];
      break;
    case "senti":
      // The control channel itself is degraded, and a command was given up on.
      record.degraded = { why: "the inbox could not be listed: EACCES on .ralph/control/inbox", at: minutesAgo(26), retryAt: ahead(4 * MINUTE) };
      record.applied = [{ key: "op-senti-1", command: "pause", outcome: "refused", at: minutesAgo(20), why: "the command has been given up after 5 attempts: fix the inbox's permissions and send it again" }];
      record.givenUp = [{ key: "op-senti-1", command: "pause", at: minutesAgo(20), attempts: 5, remedy: "the command has been given up after 5 attempts: fix the inbox's permissions and send it again" }];
      break;
    case "hal":
    case "ivy":
    case "jax":
    case "kai":
      record.stop = { kind: spec.stop!.kind, confirmation: "confirmed", why: spec.stop!.why, at: minutesAgo(spec.stop!.ago), key: null, iteration: spec.iteration, issue: spec.issue ?? null, ...(spec.phase === undefined ? {} : { phase: spec.phase }) };
      break;
    case "lux":
      record.stop = { kind: "interrupted", confirmation: "confirmed", why: spec.stop!.why, at: minutesAgo(64), key: "op-lux-1", iteration: 11, issue: 4109, phase: "implement" };
      break;
    case "moe":
      // A stop sent to a loop nobody can reach: the record cannot confirm it landed.
      record.stop = { kind: "blocked", confirmation: "unreachable", why: "stop it: the host looks hung", at: minutesAgo(40), key: "op-moe-1", iteration: 2, issue: 4110 };
      record.applied = [{ key: "op-moe-1", command: "stop", outcome: "not-for-this-loop", at: minutesAgo(40), why: "no supervisor answered for moe" }];
      break;
  }
  return { kind: "record", record };
}

/** The harness a loop's run started on: `ada` is on an older one, as the harness notice says. */
function harnessOn(loop: string): LoopHarness {
  return loop === "ada"
    ? { version: `v409-${commitOf(409).slice(0, 7)}`, commit: commitOf(409), update: "current" }
    : { version: `v412-${commitOf(412).slice(0, 7)}`, commit: commitOf(412), update: `updated: from v409-${commitOf(409).slice(0, 7)}` };
}

/**
 * A loop's run log: the run it is on or ended with, after one that completed,
 * one that failed, one that was killed with nothing written, and one from
 * before runs recorded a version.
 */
function runsOf(spec: LoopSpec, minutesAgo: (minutes: number) => string): RawHistory["runs"] {
  const start = (generation: number, ago: number, harness: LoopHarness | null) =>
    ({ v: 1, event: "start", run: runOf(spec.name, generation), loop: spec.name, pid: 4242, at: minutesAgo(ago), harness });
  const end = (generation: number, ago: number, kind: string, why: string, iterations: number) =>
    ({ v: 1, event: "end", run: runOf(spec.name, generation), at: minutesAgo(ago), kind, why, iterations });
  const older = { version: `v398-${commitOf(398).slice(0, 7)}`, commit: commitOf(398) };
  // `runtimeOf` names the run in progress as generation 1, so the older ones count up from it.
  const began = Math.max(spec.stop?.ago ?? 0, spec.lastEvent[1], spec.claimedAgo ?? 0) + 200;
  const lines: object[] = [
    start(5, began + 5_000, null),
    end(5, began + 4_000, "completed", "iteration cap (50) reached", 50),
    start(4, began + 3_900, { ...older, update: "unknown: origin/main could not be fetched, tried twice" }),
    end(4, began + 3_000, "failed", "iteration 6 and its recovery ended without a sigil; see .ralph/logs/iter-6.log", 6),
    start(3, began + 2_900, { ...older, update: "held: its uncommitted changes to ralph.sh would be overwritten" }),
    start(2, began + 1_500, { ...older, update: "off: RALPH_HARNESS_AUTO_UPDATE is off" }),
    end(2, began + 5, "interrupted", "stopped by SIGTERM (a shutdown, a reboot or a kill)", 11),
    start(1, began, harnessOn(spec.name)),
    ...(spec.stop === undefined ? [] : [end(1, spec.stop.ago, spec.stop.kind, spec.stop.why, spec.iteration)]),
  ];
  return { state: "read", text: lines.map((line) => `${JSON.stringify(line)}\n`).join("") };
}

/** A loop's audit history: operator commands with every outcome, a Stop now with its checks, and a plugin repair. */
function historyOf(spec: LoopSpec, minutesAgo: (minutes: number) => string): RawHistory {
  const run = runOf(spec.name);
  const file = (key: string, command: string, outcome: string, why: string, agoMinutes: number, reason: string | null, issue: number | null = null, pending = false): RawCommandFile => ({
    stem: key,
    pending,
    modifiedAt: minutesAgo(agoMinutes),
    command: { state: "read", text: JSON.stringify({ command, id: key, issuedAt: minutesAgo(agoMinutes), why: reason, run, issue }) },
    outcome: pending ? { state: "missing" } : { state: "read", text: JSON.stringify({ outcome, why, at: minutesAgo(agoMinutes), key, command }) },
  });
  const signal = (id: string, agoMinutes: number, outcome: string, detail: string, checks: { check: string; ok: boolean; detail: string }[], signals: string[] = ["SIGTERM"]): string[] => [
    ...signals.map((name) => JSON.stringify({ id, at: minutesAgo(agoMinutes), event: "signal", signal: name, run, reason: "it was rewriting a file the migration owns", via: null })),
    JSON.stringify({ id, at: minutesAgo(agoMinutes), event: "outcome", outcome, detail, checks }),
  ];
  const none: RawHistory = { commands: { state: "read", files: [] }, signals: { state: "read", text: "" }, repairs: { state: "read", text: "" }, runs: runsOf(spec, minutesAgo) };
  switch (spec.name) {
    case "fay":
      return { ...none, commands: { state: "read", files: [file("op-fay-1", "arm-gate", "applied", "gate armed before finish", 140, "look at the PR before it opens"), file("op-fay-2", "pause", "applied", "paused after verify", 96, "hold until the design review on Thursday")] } };
    case "dex":
      return {
        ...none,
        commands: {
          state: "read",
          files: [
            file("op-dex-1", "pause", "replayed", "already applied", 80, null),
            file("op-dex-2", "release", "needs-reconfirmation", "issued against run run-dex-00, which run-dex-01 replaced", 75, "wrong ticket", 4099),
            file("op-dex-3", "resume", "refused", "the loop is not held: there is nothing to resume", 30, null),
            file("op-dex-4", "stop", "applied", "stops at the next boundary", 3, "stop after this ticket: the host is being patched tonight"),
            file("op-dex-5", "abandon", "deferred", "", 1, "the ticket was closed as a duplicate", 4104, true),
          ],
        },
        repairs: {
          state: "read",
          text: [
            JSON.stringify({ at: minutesAgo(600), kind: "repair", plugin: "slack", check: "token", action: "re-read the token from the secrets manager", result: "fixed", why: "the token had been rotated", run, via: null }),
            JSON.stringify({ at: minutesAgo(590), kind: "fix-all", plugin: "slack", result: "partial", why: "1 of 2 checks still fails: the channel is archived", run, via: "remote" }),
          ]
            .map((line) => `${line}\n`)
            .join(""),
        },
      };
    case "lux":
      return {
        ...none,
        signals: {
          state: "read",
          text: [
            ...signal("op-lux-0", 66, "refused", "the pid in supervisor.pid is not ralph.sh", [
              { check: "pid-file", ok: true, detail: "supervisor.pid names the loop's supervisor" },
              { check: "alive", ok: true, detail: "the pid is running" },
              { check: "ralph.sh", ok: false, detail: "the pid is a bun process, not ralph.sh" },
            ], []),
            ...signal("op-lux-1", 64, "interrupted", "the supervisor ended on SIGTERM", [
              { check: "pid-file", ok: true, detail: "supervisor.pid names the loop's supervisor" },
              { check: "alive", ok: true, detail: "the pid is running" },
              { check: "ralph.sh", ok: true, detail: "the pid is ralph.sh" },
              { check: "cwd", ok: true, detail: "it runs in the loop's worktree" },
              { check: "group", ok: true, detail: "it leads its own process group" },
            ], ["SIGTERM", "SIGKILL"]),
          ]
            .map((line) => `${line}\n`)
            .join(""),
        },
      };
    case "moe":
      return { ...none, commands: { state: "read", files: [file("op-moe-1", "stop", "not-for-this-loop", "no supervisor answered for moe", 40, "stop it: the host looks hung")] } };
    case "senti":
      return { commands: { state: "read", files: [file("op-senti-1", "pause", "refused", "the command has been given up after 5 attempts", 20, null)] }, signals: { state: "unreadable", why: "EACCES: permission denied, open '.ralph/logs/stop-now.jsonl'" }, repairs: { state: "missing" }, runs: { state: "missing" } };
    default:
      return none;
  }
}

/** What a restart would leave behind: clean for most, and the dirty, unpushed and unreadable cases once each. */
function checkoutOf(spec: LoopSpec): CheckoutReport {
  const worktree = worktreeOf(spec.name, spec.repo);
  const branch = branchOf(spec);
  const claims = spec.issue === undefined || spec.role !== "coder" ? [] : [{ issue: spec.issue, run: runOf(spec.name), loop: spec.name, branch }];
  const clean: CheckoutReport = { worktree, branch, readable: true, dirty: false, changes: [], claims, midTicket: claims.length > 0, unpushed: [] };
  switch (spec.name) {
    case "lux":
      return { ...clean, dirty: true, changes: [" M src/charts/cache.ts", " M src/charts/query.ts", "?? src/charts/cache.test.ts", "D  src/charts/legacy-cache.ts"], unpushed: [`${commitOf(1).slice(0, 7)} Cache chart queries by their parameters`, `${commitOf(2).slice(0, 7)} WIP: invalidate on a new import`] };
    case "ivy":
      return { ...clean, dirty: true, changes: [" M src/notifications/group.ts"], unpushed: [] };
    case "moe":
      // git could not say what is unpushed: the remote was unreachable when the report was taken.
      return { ...clean, unpushed: null };
    case "pia":
      return { ...clean, branch: null, readable: false, claims: [], midTicket: false, unpushed: null };
    default:
      return clean;
  }
}

/* --------------------------------------------------------- notifications */

/** One raised alert, with how each channel took it: the feed's delivery chips come from these. */
interface Raised extends DemoAlert {
  plugins?: string[];
  github?: "eligible" | "unheld";
  /** The channels' answers: a plugin's by name, GitHub's under `github`. */
  answers?: { channel: "plugin" | "github"; name: string; ok: boolean; ran?: boolean; outcome?: string; why?: string; unsent?: string }[];
  unsent?: string;
}

/**
 * A loop's raw notification feed. Between them the loops raise every kind the
 * harness pages, at both priorities, delivered, failed, skipped and never
 * answered. `at` is minutes ago here, unlike the simulated projects' feeds.
 */
function feedOf(spec: LoopSpec, minutesAgo: (minutes: number) => string, ahead: (ms: number) => string): string {
  const run = runOf(spec.name);
  const alert = (at: number, kind: string, subject: string, body: string, priority: "high" | "normal" = "normal", ticket: number | null = spec.issue ?? null, extra: Partial<Raised> = {}): Raised => ({ at, kind, subject, body, priority, ticket, iteration: spec.iteration, ...extra });
  const slack = { plugins: ["slack"], answers: [{ channel: "plugin" as const, name: "slack", ok: true }] };
  const rows: Raised[] = [];
  if (spec.pr !== undefined && spec.issue !== undefined) rows.push(alert(spec.name === "bo" ? 11 : 20, "pr-opened", `PR #${spec.pr} opened`, `PR #${spec.pr} for #${spec.issue}: ${spec.title ?? ""}`, "normal", spec.issue, slack));
  switch (spec.name) {
    case "ada":
      rows.push(
        alert(180, "pr-merged", "PR #7088 merged", "PR #7088 for #4088 landed on main.", "normal", 4088, slack),
        alert(95, "shared-blocker", "main is red", "e2e/report.spec.ts > exports a month fails on main; doc holds regression:e2e/report.spec.ts > exports a month, and every PR waits on it.", "high", null, { plugins: ["slack", "discord", "pagerduty"], answers: [{ channel: "plugin", name: "slack", ok: true }, { channel: "plugin", name: "discord", ok: true }, { channel: "plugin", name: "pagerduty", ok: false, why: "the routing key was rejected (403)" }] }),
        alert(30, "gate-disagreement", "The test gate and CI disagree on #4101", "bun test passes locally and the PR check fails: the gate may not be running what CI runs.", "normal"),
      );
      break;
    case "bo":
      rows.push(
        alert(8, "gate-failure", "CI is red on PR #7102", "web/table.test.ts > keeps the widths after a reload failed; the pr-medic medi takes it.", "high", 4102, { ...slack, github: "eligible", answers: [...slack.answers, { channel: "github", name: "github", ok: true, outcome: "posted" }] }),
        alert(260, "stage-timeout", "The executor timed out on #4096", "the executor ran past its 45 minute stage timeout and was stopped; the iteration was retried.", "normal", 4096),
      );
      break;
    case "cleo":
      rows.push(alert(40, "no-sigil", "An iteration ended without a result", "the session ended with no outcome line; the supervisor treated it as a failed iteration and went on.", "normal", 4103, { plugins: ["slack"] }));
      break;
    case "dex":
      rows.push(
        alert(3, "control-stop", "dex will stop after this ticket", "an operator asked for an orderly stop: stop after this ticket: the host is being patched tonight", "normal"),
        alert(120, "permission-denial", "A command was denied on #4104", "the executor asked to run `rm -rf node_modules`, which its permission rails refuse; it carried on without it.", "normal"),
      );
      break;
    case "eli":
      rows.push(alert(7, "gate-failure", "The test gate failed on #4105", "bun test: 2 failed of 418 (bulk-edit.test.ts); the executor is fixing it.", "high", 4105, { github: "unheld" }));
      break;
    case "ori":
      rows.push(alert(1, "preflight-stalled", "ori's preflight is slow", "bun install has run for 4 minutes; the supervisor keeps waiting.", "normal", null), alert(900, "preflight-broken", "ori could not start", "preflight failed: the worktree's node_modules is missing and bun install exited 1 (ENOSPC).", "high", null, { unsent: "pushes were off when it was raised" }));
      break;
    case "fay":
      rows.push(alert(96, "control-stop", "fay is paused", "an operator paused the loop after verify: hold until the design review on Thursday", "normal"));
      break;
    case "gus":
      rows.push(alert(48, "gate-hold-exhausted", "#4107 waits on your decision", "decision gate finish: this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?", "high", 4107, { ...slack, github: "eligible", answers: [...slack.answers, { channel: "github", name: "github", ok: false, outcome: "capped", why: "the ticket already has 3 comments from this run" }] }));
      break;
    case "hal":
      rows.push(
        alert(205, "frontier-empty", "Nothing left for hal to claim", "every ready ticket is blocked or waits on a person; hal stopped.", "normal", null, slack),
        alert(205, "run-finished", "hal's run ended: blocked", "15 iterations, 11 merged, 2 handed off, 2 blocked.", "normal", null),
        alert(420, "ticket-blocked", "#4094 needs a person", "waits on a person applying migrations/0042_audit_log.sql", "high", 4094, slack),
        alert(700, "migration-applied-stalled", "#4081's migration was applied, and nothing picked it up", "the migration label was removed 6 hours ago and the ticket is still parked.", "high", 4081),
      );
      break;
    case "ivy":
      rows.push(
        alert(37, "backoff-exhausted", "ivy stopped: the API kept answering 529", "three attempts in a row were refused as overloaded; the loop stopped rather than burn the ticket's budget.", "high", 4108, { ...slack, github: "eligible", answers: [...slack.answers, { channel: "github", name: "github", ok: false, outcome: "unavailable", why: "GitHub answered 502" }] }),
        alert(22, "loop-retried", "ivy is being retried (2 of 5)", `the reconciler restarted ivy after an api-error; the next attempt is at ${ahead(14 * MINUTE).slice(11, 16)} UTC.`, "normal", null),
        alert(36, "loop-restarted", "ivy was restarted", "the reconciler found ivy's supervisor gone mid-ticket and started it again.", "normal", null),
      );
      break;
    case "jax":
      rows.push(
        alert(330, "rate-limit", "jax hit a rate limit", "the API answered 429; the loop backed off for 5 minutes.", "normal", null),
        alert(312, "usage-stop", "jax parked on its usage limit", "the weekly limit is spent; the loop waits and checks again every 10 minutes.", "high", null, slack),
        alert(310, "usage-limit-stop", "jax stopped: the usage limit did not come back", "the weekly limit resets in 2 days, past what the loop waits for.", "high", null, slack),
        alert(300, "loop-retry-capped", "jax will not be retried again", "5 of 5 attempts made; start it by hand once the limit resets.", "high", null, { plugins: ["slack"], answers: [{ channel: "plugin", name: "slack", ok: false, ran: false, why: "the plugin is muted between 22:00 and 07:00" }] }),
        alert(301, "backoff-exhausted-shared", "Every loop on this account is out of budget", "jax and two loops of other projects share the spent account.", "high", null),
      );
      break;
    case "kai":
      rows.push(alert(520, "cap-reached", "kai reached its 20 iterations", "the run's iteration cap; start it again for another 20.", "normal", null), alert(520, "run-finished", "kai's run ended: completed", "20 iterations, 17 merged, 3 handed off.", "normal", null, { plugins: ["slack", "webpush"], answers: [...slack.answers, { channel: "plugin", name: "webpush", ok: true, unsent: "no device asked for it" }] }));
      break;
    case "lux":
      rows.push(alert(64, "control-stop", "lux was stopped now", "Stop now from the dashboard: it was rewriting a file the migration owns", "high", 4109), alert(700, "control-blind", "lux is held and cannot read its controls", "the lux loop is held (pause) and every poll of its controls has failed for 612s: error: ENOSPC: no space left on device. It stays held and keeps polling.", "high", null));
      break;
    case "moe":
      rows.push(alert(212, "credential-expiry", "The GitHub token expires in 3 days", "the token moe pushes with expires on Friday; rotate it in the secrets manager.", "high", null), alert(260, "secrets-env", "A secret the config names is missing", "PAYMENTS_SANDBOX_KEY is named in envCheck and the secrets manager has no entry for it.", "high", null));
      break;
    case "medi":
      rows.push(alert(6, "retry-attempt", "medi is on its second fix for PR #7102", "the first fix did not turn the check green: the flake is in the test's setup, not the widths.", "normal", null));
      break;
    case "doc":
      rows.push(
        alert(30, "gate-blind", "doc cannot read Buildkite", "ci-doctor-gate has not been able to read Buildkite since 09:12, over 1h00m: it answered with a server error. The loop keeps waiting and asking.", "high", null, slack),
        alert(95, "ci-incident", "The CI agents are not picking up jobs", "3 builds have waited 20 minutes for an agent; this is infrastructure, not a test.", "high", null, slack),
        alert(60, "gate-broken", "The lint gate is broken on main", "bun run lint exits 127 on a clean checkout of main: oxlint is not installed in the image.", "high", null),
        alert(1300, "loop-restart-capped", "doc was restarted 3 times in an hour", "the reconciler stopped restarting it; look at why it keeps dying.", "high", null),
      );
      break;
    case "tria":
      rows.push(alert(50, "needs-triage", "9 issues are waiting to be triaged", "the intake bucket has grown past its alert threshold of 8.", "normal", null, slack), alert(400, "role-invariant", "tria tried to open a pull request", "a triager writes to the tracker only; the attempt was refused and recorded.", "high", null));
      break;
    case "veri":
      rows.push(alert(170, "verifier-alert", "PR #7086 regressed in production", "#4086: the export now times out for workspaces with more than 10 000 rows; a ticket was filed.", "high", 4086, slack));
      break;
    case "senti":
      rows.push(alert(140, "sentinel-alert", "The sentinel reached today's cap", "50 of 50 tickets filed today; further errors are recorded and not filed until tomorrow (UTC).", "high", null, slack), alert(26, "preflight-denied", "senti's control inbox is unreadable", "EACCES on .ralph/control/inbox: commands sent to senti are not being read.", "high", null));
      break;
  }
  const sorted = rows.slice().sort((left, right) => right.at - left.at);
  return sorted
    .flatMap((row, index) => {
      const id = `${run}:${index + 1}`;
      const at = minutesAgo(row.at);
      return [
        JSON.stringify({ event: "raised", id, at, kind: row.kind, subject: row.subject, body: row.body, priority: row.priority, ticket: row.ticket, run, iteration: row.iteration, plugins: row.plugins ?? [], ...(row.github === undefined ? {} : { github: row.github }), ...(row.unsent === undefined ? {} : { unsent: row.unsent }) }),
        ...(row.answers ?? []).map((answer) => JSON.stringify({ event: "delivery", id, at, channel: answer.channel, name: answer.name, ok: answer.ok, ...(answer.ran === undefined ? {} : { ran: answer.ran }), ...(answer.outcome === undefined ? {} : { outcome: answer.outcome }), ...(answer.why === undefined ? {} : { why: answer.why }), ...(answer.unsent === undefined ? {} : { unsent: answer.unsent }) })),
      ];
    })
    .map((line) => `${line}\n`)
    .join("");
}

/* -------------------------------------------------------------- journal */

/** The project's recent journal: every loop's entries, with every outcome word the roles write. */
function journalOf(ago: (ms: number) => string): JournalEntryView[] {
  const rows: [agoMinutes: number, issue: number, loop: string, title: string, outcome: string][] = [
    [12, 4131, "tria", "Search results ignore the archived filter", "routed (1 ticket)"],
    [25, 4129, "tria", "Rework the whole permissions model", "split into #4141, #4142, #4143"],
    [44, 4127, "tria", "It is slow sometimes", "needs info (asked the reporter)"],
    [58, 4126, "tria", "Rewrite the app in another framework", "gave up"],
    [61, 4125, "tria", "Three reports of the same login loop", "all blocked"],
    [70, 4099, "ada", "Show the row count under the table", "merged"],
    [88, 4124, "senti", "Production error: TypeError reading 'rows' of undefined", "filed"],
    [110, 4098, "cleo", "Let a filter be saved under a name", "merged"],
    [130, 4113, "tria", "Add an 'undo' toast after archiving", "staffed (2 groups over 5 tickets, one of them shared with the import form)"],
    [140, 4114, "tria", "Show who last edited a record", "routed (3 tickets)"],
    [150, 4086, "veri", "Speed up the export for large workspaces", "regressed (ticket filed)"],
    [170, 4100, "veri", "Draw the report's first chart", "verified"],
    [205, 4095, "hal", "Sync the billing plan from the provider", "blocked"],
    [240, 4094, "hal", "Add the audit_log table", "handoff (migration)"],
    [300, 4092, "medi", "Fix CI on PR #7092", "fixed (flake retried)"],
    [340, 4091, "doc", "regression: api/export.test.ts > streams a large file", "reverted #7085"],
    [400, 4090, "clara", "Report: the invoice PDF cuts off the last line", "filed (1 ticket)"],
    [460, 4089, "kai", "Collapse long comments in the activity feed", "merged"],
    [530, 4088, "ada", "Add a 'copy link' button to every row", "merged"],
    [600, 4087, "bo", "Make the empty state explain how to import", "merged"],
  ];
  return rows.map(([minutes, issue, loop, title, outcome]) => ({ name: journalName(NAME_EPOCH_MS - minutes * MINUTE, issue), at: ago(minutes * MINUTE), issue, loop, title, outcome }));
}

/* ------------------------------------------------------------- frontier */

export const TITLES: Readonly<Record<number, string>> = {
  4101: "Export the monthly report as CSV",
  4102: "Remember the table's column widths",
  4103: "Add keyboard shortcuts to the command palette",
  4104: "Validate the import file before the upload starts",
  4105: "Show a diff before a bulk edit is applied",
  4106: "Move the settings page to tabs",
  4107: "Drop the legacy v1 export endpoint",
  4108: "Group notifications by project",
  4109: "Cache the dashboard's chart queries",
  4110: "Retry a failed webhook delivery with backoff",
  4111: "Let an admin rename a workspace",
  4112: "Queue the weekly digest email",
  4113: "Add an 'undo' toast after archiving",
  4114: "Show who last edited a record",
  4115: "Let a report be scheduled monthly",
  4116: "Add totals to the report's footer",
  4117: "Chart the report's totals over time",
  4118: "Email the scheduled report as a PDF",
  4119: "Add the workspace_roles table",
  4120: "Check a role before every write",
  4121: "Show the roles a member holds",
  4122: "Let an owner invite a member with a role",
  4123: "Audit every role change",
  4124: "Production error: TypeError reading 'rows' of undefined",
  4125: "Three reports of the same login loop",
  4127: "It is slow sometimes",
  4128: "Decide the pricing page's copy",
  4130: "Move the uploads bucket to the new region",
  4131: "Search results ignore the archived filter",
  4132: "The avatar upload accepts a 40 MB file",
  4133: "Pasting a table from a spreadsheet loses its header",
  4134: "Dark mode: the chart legend is unreadable",
  4135: "A deleted member still appears in mentions",
  4136: "Sort by 'last edited' is off by a day in UTC+13",
  4137: "Add SSO sign-in with SAML",
  4138: "Flaky: e2e/import.spec.ts > imports 10 000 rows",
  4139: "Bump the image library past the CVE",
  4140: "Reports: the whole feature",
  4144: "Roles and permissions",
  4145: "Reports: scheduling",
  4150: "Sign uploads with the infrastructure team's new key",
  4151: "Render invoices through the shared PDF service",
  4152: "Store when a report was last opened",
  4160: "Store the streaming region per member",
  4161: "Swipe between the report's charts",
  4162: "Keep the import's column mapping",
  4163: "Trim the report's file names",
  4164: "Load the member list in pages",
  4165: "Move the exports to the new queue",
  4166: "Flaky: e2e/search.spec.ts > keeps the filter",
  4167: "Show the plan's renewal date",
  4168: "Replace the date picker",
  4169: "Choose how long the trial lasts",
  4170: "Show the trial's end date",
  4153: "Show the plan's price in the app and the API",
  4094: "Add the audit_log table",
  4095: "Sync the billing plan from the provider",
  4096: "Rate-limit the public search endpoint",
  4097: "Show a member's last sign-in",
  4098: "Let a filter be saved under a name",
  4099: "Show the row count under the table",
  4100: "Draw the report's first chart",
};
const TWO_REPOSITORIES = "more than one repository label: repo:api and repo:web";
/** Blockers in other repositories, as the frontier reads them (#577). */
const FOREIGN_OPEN: FrontierForeignBlocker[] = [{ reference: "example-org/infra#21", state: "open" }];
const FOREIGN_UNREADABLE: FrontierForeignBlocker[] = [
  { reference: "example-org/pdf-service#88", state: "unreadable", reason: "not found or no access" },
];
const ticket = (number: number): { number: number; title: string } => ({ number, title: TITLES[number] ?? `Ticket ${number}` });

/** The parks: one per wake condition, one out of budget and escalated. */
function parksOf(ago: (ms: number) => string, ahead: (ms: number) => string): Record<number, ParkReason> {
  const park = (loop: string, pr: number | null, summary: string, condition: ParkReason["condition"], sinceMinutes: number, remainingMinutes: number, escalatedMinutes: number | null = null): ParkReason => ({
    loop,
    label: `${loop}-blocked`,
    pr,
    summary,
    condition,
    since: ago(sinceMinutes * MINUTE),
    budgetUntil: remainingMinutes >= 0 ? ahead(remainingMinutes * MINUTE) : ago(-remainingMinutes * MINUTE),
    remainingSeconds: Math.max(0, remainingMinutes * 60),
    expired: remainingMinutes < 0,
    escalatedAt: escalatedMinutes === null ? null : ago(escalatedMinutes * MINUTE),
  });
  return {
    4138: park("bo", 7096, "the doctor's fix for the flaky import test to land", { kind: "check", name: "test", on: "main" }, 180, 300),
    4096: park("cleo", 7096, "PR #7096 waits on the `hold` label, until a person takes it off", { kind: "hold-lifted" }, 95, 5_256_000),
    4130: park("hal", null, "the infrastructure ticket in the other tracker", { kind: "reference", ref: "OPS-212" }, 2400, 1900),
    4097: park("kai", 7097, "the deploy step of the release check", { kind: "step", check: "release", step: "deploy-staging" }, 500, -120, 115),
    4152: park("gus", 7152, "PR #7152 waits for PR #7094, whose migration goes first", { kind: "migration-lane" }, 130, 2750),
    4094: park("hal", 7094, "a person applying the migration and removing the label", { kind: "label-removed", label: "needs-migration" }, 420, 1020),
  };
}

function stuckReasonsOf(ago: (ms: number) => string, ahead: (ms: number) => string): StuckReason[] {
  const parks = parksOf(ago, ahead);
  return [
    { ...ticket(4094), kind: "migration", reason: "waits on a person applying migrations/0042_audit_log.sql", pr: 7094, migration: "migrations/0042_audit_log.sql", at: ago(7 * HOUR), park: parks[4094]! },
    { ...ticket(4138), kind: "ci-flake", reason: "parked on a flaky test: e2e/import.spec.ts > imports 10 000 rows", pr: 7096, migration: null, at: ago(3 * HOUR), park: parks[4138]! },
    { ...ticket(4096), kind: "other", reason: "PR #7096 waits on the `hold` label, until a person takes it off", pr: 7096, migration: null, at: ago(95 * MINUTE), park: parks[4096]! },
    { ...ticket(4097), kind: "other", reason: "the staging deploy step never ran", pr: 7097, migration: null, at: ago(500 * MINUTE), park: parks[4097]! },
    { ...ticket(4152), kind: "other", reason: "PR #7152 waits for PR #7094, whose migration goes first", pr: 7152, migration: null, at: ago(130 * MINUTE), park: parks[4152]! },
    { ...ticket(4130), kind: "other", reason: "blocked on the infrastructure team's bucket (OPS-212)", pr: null, migration: null, at: ago(40 * HOUR), park: parks[4130]! },
    { ...ticket(4095), kind: "other", reason: "the provider's sandbox key is missing from the secrets manager", pr: null, migration: null, at: ago(205 * MINUTE), park: null },
    // The two shapes that sat unseen as ordinary red cards (#942): blocked for a person, with the PR open.
    { ...ticket(4160), kind: "migration", reason: "needs-migration: draft PR #7160 ready; apply migrations/0043_streaming_region.sql (additive column) before merging", pr: 7160, migration: "migrations/0043_streaming_region.sql", at: ago(11 * HOUR), park: null },
    { ...ticket(4161), kind: "other", reason: "blocked: draft PR #7161 is code-complete, but nobody has seen it on an emulator or device", pr: 7161, migration: null, at: ago(6 * HOUR), park: null },
    // No park, so the ci-doctor on the roster has it.
    { ...ticket(4166), kind: "ci-flake", reason: "blocked: PR #7166 red on a flaky test (e2e/search.spec.ts), not the diff", pr: 7166, migration: null, at: ago(50 * MINUTE), park: null },
    // A label with no block record behind it: nobody wrote down why.
    { ...ticket(4135), kind: "unknown", reason: null, pr: null, migration: null, at: null, park: null },
  ];
}

/**
 * The tickets whose only claim is an open PR, one per answer to "who acts next"
 * that a PR gives (#942): a block with its PR open, a merge handed to a person,
 * a wait on another PR, a red PR a medic may take, and one nobody has.
 */
const PR_ONLY: readonly { issue: number; pr: number; branch: string; state: PullStatusView["state"]; labels: string[]; waitsOn?: number; draft?: boolean; blocked?: string }[] = [
  { issue: 4160, pr: 7160, branch: "ada/4160-store-the-streaming-region", state: "failing", labels: [], draft: true, blocked: "ada-blocked" },
  { issue: 4161, pr: 7161, branch: "cleo/4161-swipe-between-the-charts", state: "green", labels: [], draft: true, blocked: "cleo-blocked" },
  { issue: 4162, pr: 7162, branch: "dex/4162-keep-the-column-mapping", state: "green", labels: ["dex-done"] },
  { issue: 4163, pr: 7163, branch: "eli/4163-trim-the-file-names", state: "failing", labels: ["waits-on-pr", "merge-rescue"], waitsOn: 7102 },
  { issue: 4164, pr: 7164, branch: "lux/4164-load-the-member-list-in-pages", state: "failing", labels: [] },
  { issue: 4165, pr: 7165, branch: "ada/4165-move-the-exports", state: "failing", labels: [] },
  { issue: 4166, pr: 7166, branch: "bo/4166-flaky-search-spec", state: "failing", labels: [], draft: true, blocked: "bo-blocked" },
  { issue: 4167, pr: 7167, branch: "sam/renewal-date", state: "green", labels: ["hold"] },
];

/**
 * What the issue list adds for the Pipeline's cards: labels that say what a
 * ticket is about, one ticket with more than a card shows, one with a long
 * name, and the operator's own: one they took, one its loop blocked.
 */
const TICKET_FACTS: TicketFactsView[] = [
  { number: 4101, labels: ["ready-for-agent", "ada-wip", "enhancement"], mine: false },
  { number: 4102, labels: ["bug", "ready-for-agent"], mine: false },
  { number: 4107, labels: ["ready-for-agent", "gus-wip", "breaking-change-for-integrators"], mine: false },
  { number: 4116, labels: ["ready-for-agent", "enhancement", "reports", "difficulty:easy", "documentation"], mine: false },
  { number: 4138, labels: ["bo-blocked", "ci-health"], mine: false },
  { number: 4160, labels: ["ready-for-agent", "ada-blocked"], mine: false },
  { number: 4161, labels: ["ready-for-agent", "cleo-blocked", "enhancement"], mine: true },
  { number: 4164, labels: ["bug", "ready-for-agent"], mine: false },
  { number: 4169, labels: [], mine: true },
];

/** The backlog: every bucket filled, and a by-spec tree with nesting, sub-specs and a finished spec. */
function frontierView(ago: (ms: number) => string, ahead: (ms: number) => string): FrontierView {
  const node = (number: number, state: TreeState, over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({ ...ticket(number), state, stuck: null, detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [], ...over });
  const inFlight: FrontierView["inFlight"] = [
    ...LOOPS.filter((spec) => spec.issue !== undefined && spec.role === "coder").map((spec) => ({ ...ticket(spec.issue!), loop: spec.name, claim: `${spec.name}-wip`, queued: spec.name === "cleo" })),
    // A claim label no roster loop owns: a loop that was removed, or another checkout's.
    { ...ticket(4112), loop: null, claim: "zed-wip", queued: false },
    { ...ticket(4168), loop: null, claim: "assigned to sam", queued: false },
    // The operator's own, with a ticket waiting behind it.
    { ...ticket(4169), loop: null, claim: "assigned to operator", queued: false },
    // Claimed by nothing but their open PR: who acts next is read off the PR (`PR_ONLY`).
    ...PR_ONLY.map(({ issue, pr }) => ({ ...ticket(issue), loop: null, claim: `PR #${pr}`, queued: true })),
  ];
  const lone = (root: FrontierTreeNode): FrontierView["tree"][number] => ({ spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [root] });
  return {
    ready: [
      { spec: ticket(4140), staffingGroup: "reports", waiting: 2, tickets: [{ ...ticket(4116), frees: 2, stuck: null }] },
      { spec: ticket(4144), staffingGroup: "roles", waiting: 0, tickets: [{ ...ticket(4119), frees: 4, stuck: null }] },
      { spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket(4113), frees: 0, stuck: null }] },
      { spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket(4114), frees: 1, stuck: null }] },
      { spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket(4139), frees: 0, stuck: null }] },
      // Ready again, and still carrying the label of the loop that gave it up.
      { spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket(4135), frees: 0, stuck: "kai-blocked" }] },
      { spec: null, staffingGroup: "search", waiting: 1, tickets: [{ ...ticket(4131), frees: 0, stuck: null }, { ...ticket(4136), frees: 0, stuck: null }] },
    ],
    occupied: [
      { ...ticket(4117), heldBy: 4116 },
      { ...ticket(4115), heldBy: 4116 },
      { ...ticket(4133), heldBy: 4131 },
    ],
    specs: [
      { ...ticket(4140), children: 6 },
      { ...ticket(4145), children: 2 },
      { ...ticket(4144), children: 5 },
    ],
    inFlight,
    blocked: [
      { ...ticket(4118), blockers: [4115], stuck: null },
      { ...ticket(4120), blockers: [4119], stuck: null },
      { ...ticket(4121), blockers: [4120], stuck: null },
      { ...ticket(4122), blockers: [4120, 4121], stuck: null },
      { ...ticket(4123), blockers: [4120, 4094], stuck: null },
      { ...ticket(4137), blockers: [4144], stuck: null },
      { ...ticket(4170), blockers: [4169], stuck: null },
      { ...ticket(4130), blockers: [], stuck: "hal-blocked" },
      // Held by issues in other repositories (#577): one open, one this host cannot read.
      { ...ticket(4150), blockers: [], foreignBlockers: FOREIGN_OPEN, stuck: null },
      { ...ticket(4151), blockers: [4119], foreignBlockers: FOREIGN_UNREADABLE, stuck: null },
    ],
    // What queued work waits on without being queued itself: a closed-source dependency and a spec.
    gates: [ticket(4094), ticket(4144)],
    stuck: [
      { ...ticket(4094), label: "hal-blocked" },
      { ...ticket(4095), label: "hal-blocked" },
      { ...ticket(4096), label: "cleo-blocked" },
      { ...ticket(4097), label: "kai-blocked" },
      { ...ticket(4130), label: "hal-blocked" },
      { ...ticket(4135), label: "kai-blocked" },
      { ...ticket(4138), label: "bo-blocked" },
      { ...ticket(4152), label: "gus-blocked" },
    ],
    tree: [
      {
        spec: { number: 4140, title: TITLES[4140]!, state: "open", detail: null, stuck: null, blockers: [] },
        under: null,
        subSpecs: [4145],
        total: 6,
        complete: false,
        specStillOpen: true,
        roots: [
          node(4100, "done"),
          node(4101, "in-flight", { detail: "ada-wip" }),
          node(4116, "ready", { frees: 2, children: [node(4117, "occupied", { heldBy: 4116, detail: "held by #4116" })] }),
        ],
      },
      {
        spec: { number: 4145, title: TITLES[4145]!, state: "blocked", detail: null, stuck: null, blockers: [4116] },
        under: 4140,
        subSpecs: [],
        total: 2,
        complete: false,
        specStillOpen: true,
        roots: [node(4115, "occupied", { heldBy: 4116, detail: "held by #4116", children: [node(4118, "blocked")] })],
      },
      {
        spec: { number: 4144, title: TITLES[4144]!, state: "open", detail: null, stuck: null, blockers: [] },
        under: null,
        subSpecs: [],
        total: 5,
        complete: false,
        specStillOpen: true,
        roots: [
          node(4119, "ready", {
            frees: 4,
            children: [
              node(4120, "blocked", { children: [node(4121, "blocked", { children: [node(4122, "blocked", { otherBlockers: [4120] })] }), node(4123, "blocked", { otherBlockers: [4094] })] }),
            ],
          }),
        ],
      },
      // Every child closed and the spec itself still open: it waits on a person closing it.
      {
        spec: { number: 4086, title: "Exports: make them fast", state: "open", detail: null, stuck: null, blockers: [] },
        under: null,
        subSpecs: [],
        total: 3,
        complete: true,
        specStillOpen: true,
        roots: [node(4098, "done"), node(4099, "done")],
      },
      ...LOOPS.filter((spec) => spec.issue !== undefined && spec.role === "coder" && spec.issue !== 4101).map((spec) => lone(node(spec.issue!, "in-flight", { detail: `${spec.name}-wip` }))),
      lone(node(4112, "in-flight", { detail: "zed-wip" })),
      lone(node(4168, "in-flight", { detail: "sam" })),
      lone(node(4169, "in-flight", { detail: "operator", frees: 1, children: [node(4170, "blocked")] })),
      ...PR_ONLY.map(({ issue, pr, blocked }) => lone(node(issue, "in-flight", { detail: `PR #${pr}`, stuck: blocked ?? null }))),
      lone(node(4113, "ready")),
      lone(node(4114, "ready", { frees: 1 })),
      lone(node(4139, "ready")),
      lone(node(4135, "ready", { stuck: "kai-blocked" })),
      lone(node(4131, "ready", { children: [node(4133, "occupied", { heldBy: 4131, detail: "held by #4131" })] })),
      lone(node(4136, "ready")),
      lone(node(4094, "blocked", { stuck: "hal-blocked", frees: 1 })),
      lone(node(4095, "blocked", { stuck: "hal-blocked" })),
      lone(node(4096, "blocked", { stuck: "cleo-blocked" })),
      lone(node(4097, "blocked", { stuck: "kai-blocked" })),
      lone(node(4130, "blocked", { stuck: "hal-blocked" })),
      lone(node(4138, "blocked", { stuck: "bo-blocked" })),
      lone(node(4152, "blocked", { stuck: "gus-blocked" })),
      lone(node(4137, "blocked", { otherBlockers: [4144] })),
      // As the frontier draws them: the tree reads their foreign blockers off the Blocked rows.
      lone(node(4150, "blocked")),
      lone(node(4151, "blocked", { otherBlockers: [4119] })),
      lone(node(4128, "open", { human: "ready-for-human" })),
      lone(node(4127, "open", { human: "needs-info" })),
      lone(node(4111, "open", { human: "held" })),
      lone(node(4132, "open", { human: "untriaged" })),
      lone(node(4134, "open", { human: "untriaged" })),
      // A project with several repositories: the ticket names two, so no loop takes it.
      lone(node(4153, "open", { human: "no-repository", detail: TWO_REPOSITORIES })),
    ],
    stuckReasons: stuckReasonsOf(ago, ahead),
    untriaged: [ticket(4113), ticket(4139), ticket(4136)],
    triage: { staffing: 2, routing: 3, intake: 9, oversize: 1, rescue: 4 },
    human: [
      { ...ticket(4128), reason: "ready-for-human" },
      { ...ticket(4127), reason: "needs-info" },
      { ...ticket(4111), reason: "held" },
      { ...ticket(4132), reason: "untriaged" },
      { ...ticket(4134), reason: "untriaged" },
      { ...ticket(4153), reason: "no-repository", detail: TWO_REPOSITORIES },
    ],
    dropped: [
      {
        ...ticket(4130),
        references: [
          { heading: "Blocked by", reference: "OPS-212", reason: "OPS-212 is on another tracker, which the frontier does not read." },
          { heading: "Blocked by", reference: "example-org/infra#15", reason: "example-org/infra#15 is in another repository." },
        ],
      },
      { ...ticket(4137), references: [{ heading: "Parent", reference: "example-org/roadmap#4", reason: "example-org/roadmap#4 is in another repository." }] },
    ],
  };
}

/** Where each ticket's PR stands: one of every state, a draft among them. */
export function pullStates(ago: (ms: number) => string): PullStatusView[] {
  return [
    { issue: 4102, pr: 7102, state: "failing", draft: false, mergedAt: null, labels: ["merge-rescue", "medi-wip"], branch: "bo/4102-remember-the-table-s-column-widths", waitsOn: null },
    { issue: 4103, pr: 7103, state: "queued", draft: false, mergedAt: null, labels: ["merge-handoff"], branch: "cleo/4103-add-keyboard-shortcuts-to-the-command-pal", waitsOn: null },
    { issue: 4107, pr: 7107, state: "green", draft: true, mergedAt: null, labels: [], branch: "gus/4107-drop-the-legacy-v1-export-endpoint", waitsOn: null },
    { issue: 4094, pr: 7094, state: "open", draft: true, mergedAt: null, labels: [], branch: "hal/4094-add-the-audit-log-table", waitsOn: null },
    { issue: 4152, pr: 7152, state: "open", draft: true, mergedAt: null, labels: [], branch: "gus/4152-store-when-a-report-was-last-opened", waitsOn: null },
    { issue: 4096, pr: 7096, state: "testing", draft: false, mergedAt: null, labels: ["hold"], branch: "cleo/4096-rate-limit-the-public-search-endpoint", waitsOn: null },
    { issue: 4097, pr: 7097, state: "failing", draft: false, mergedAt: null, labels: [], branch: "kai/4097-show-a-member-s-last-sign-in", waitsOn: null },
    { issue: 4138, pr: 7138, state: "testing", draft: false, mergedAt: null, labels: [], branch: "doc/4138-flaky-e2e-import-spec-ts-imports-10-000", waitsOn: null },
    ...PR_ONLY.map(({ issue, pr, branch, state, labels, waitsOn, draft = false }) => ({ issue, pr, state, draft, mergedAt: null, labels, branch, waitsOn: waitsOn === undefined ? null : { pr: waitsOn } })),
    { issue: 4100, pr: 7100, state: "merged", draft: false, mergedAt: ago(56 * HOUR) },
    { issue: 4099, pr: 7099, state: "merged", draft: false, mergedAt: ago(70 * MINUTE) },
    { issue: 4098, pr: 7098, state: "merged", draft: false, mergedAt: ago(110 * MINUTE) },
    { issue: 4093, pr: 7093, state: "merged", draft: false, mergedAt: ago(400 * MINUTE) },
    { issue: 4086, pr: 7086, state: "merged", draft: false, mergedAt: ago(60 * HOUR) },
  ];
}

/** The open pull requests as the side panel lists them: loops' and people's, every review decision. */
export function pullRows(ago: (ms: number) => string): PullRowView[] {
  const row = (number: number, title: string, state: PullRowView["state"], head: string, author: string | null, review: PullRowView["review"], additions: number, deletions: number, closes: number[], updatedMinutes: number | null, draft = false): PullRowView => ({ number, title, state, draft, head, author, review, additions, deletions, closes, updatedAt: updatedMinutes === null ? null : ago(updatedMinutes * MINUTE) });
  return [
    row(7103, TITLES[4103]!, "queued", "cleo/4103-add-keyboard-shortcuts-to-the-command-pal", "example-bot", "approved", 412, 38, [4103], 3),
    row(7102, TITLES[4102]!, "failing", "bo/4102-remember-the-table-s-column-widths", "example-bot", "changes-requested", 96, 12, [4102], 8),
    row(7107, TITLES[4107]!, "green", "gus/4107-drop-the-legacy-v1-export-endpoint", "example-bot", "review-required", 4, 1_280, [4107], 48, true),
    row(7138, "Stabilise the 10 000-row import test", "testing", "doc/4138-flaky-e2e-import-spec-ts-imports-10-000", "example-bot", null, 31, 9, [4138], 15),
    row(7096, TITLES[4096]!, "testing", "cleo/4096-rate-limit-the-public-search-endpoint", "example-bot", "changes-requested", 188, 20, [4096], 95),
    row(7097, TITLES[4097]!, "failing", "kai/4097-show-a-member-s-last-sign-in", "example-bot", "approved", 74, 6, [4097], 500),
    row(7094, TITLES[4094]!, "open", "hal/4094-add-the-audit-log-table", "example-bot", null, 210, 0, [4094, 4123], 420, true),
    row(7152, TITLES[4152]!, "open", "gus/4152-store-when-a-report-was-last-opened", "example-bot", null, 64, 3, [4152], 130, true),
    ...PR_ONLY.map(({ issue, pr, branch, state, draft }, index) => row(pr, TITLES[issue]!, state, branch, "example-bot", null, 40 + index * 13, 5 + index * 3, [issue], 25 + index * 30, draft)),
    row(7150, "Bump the image library past the CVE", "green", "deps/npm/image-lib-0.35.2", "deps-bot", "review-required", 12, 12, [], 1_500),
    row(7149, "Try a new router (spike, do not merge)", "open", "spike/try-a-new-router", "sam", null, 2_940, 1_875, [], 8_600, true),
    row(7151, "Reword the onboarding emails", "green", "kai-copy/onboarding-emails", "noor", "approved", 58, 61, [], null),
  ];
}

/* ------------------------------------------------------------- following */

/** The verifier's watches: every stage of the check-ins, every verdict, every mode. */
function watchesOf(ago: (ms: number) => string, ahead: (ms: number) => string): FollowingWatchView[] {
  // The check-ins the project's verifier rules name (`demoVerifier` in settings-pages.ts), in hours after the deploy.
  const OFFSETS = [1, 6, 24, 48];
  const TOTAL = OFFSETS.length;
  const watch = (pr: number, number: number, mergedMinutes: number, done: number, over: Partial<FollowingWatchView> = {}): FollowingWatchView => {
    const deployedMinutes = mergedMinutes - 4;
    const finished = done === TOTAL;
    const next = finished ? null : OFFSETS[done]!;
    const dueIn = next === null ? 0 : next * 60 - deployedMinutes;
    return {
      pr,
      ticket: number,
      ticketRef: `#${number}`,
      mode: "act",
      round: 1,
      mergedAt: ago(mergedMinutes * MINUTE),
      deployedAt: ago(deployedMinutes * MINUTE),
      deployUrl: `https://${SHOWCASE_ID}-git-main.example.org/deploys/${pr}`,
      openedAt: ago(deployedMinutes * MINUTE),
      state: finished ? "finished" : "in-progress",
      nextCheckIn: next === null ? null : { offsetHours: next, dueAt: dueIn >= 0 ? ahead(dueIn * MINUTE) : ago(-dueIn * MINUTE) },
      checkInsDone: done,
      checkInsTotal: TOTAL,
      verdict: null,
      wouldBe: [],
      notVerifiableLive: [],
      ...over,
    };
  };
  const verdict = (name: string, reason: string, act = true, wouldHaveBeen: string | null = null): FollowingWatchView["verdict"] => ({ verdict: name, reason, act, wouldHaveBeen });
  return [
    // In progress: nothing checked yet, one check-in overdue, and two of three done.
    watch(7099, 4099, 70, 1),
    watch(7098, 4098, 110, 1, { deployUrl: null }),
    watch(7093, 4093, 400, 1, { notVerifiableLive: [{ criterion: "The sort order survives a reload", detail: "needs a signed-in session, which the verifier does not have" }] }),
    watch(7092, 4092, 620, 2, { mode: "observe", wouldBe: [{ verdict: "ticket", reason: "the widths reset on the smallest breakpoint", at: 6 }] }),
    watch(7101, 4089, 30, 0),
    // A second round: the first fix regressed, and its follow-up is being followed again.
    watch(7091, 4091, 900, 2, { round: 2, mode: "report" }),
    // Finished, one per verdict.
    watch(7100, 4100, 56 * 60, 4, { verdict: verdict("verified", "#4100 behaves as its acceptance criteria say in production.") }),
    watch(7086, 4086, 60 * 60, 4, { verdict: verdict("ticket", "the export times out for workspaces with more than 10 000 rows; #4146 was filed.") }),
    watch(7085, 4085, 71 * 60, 4, { verdict: verdict("revert", "every sign-in on the mobile site fails since the deploy; PR #7090 reverts it."), round: 1 }),
    watch(7084, 4084, 80 * 60, 4, { verdict: verdict("needs-human", "the criterion names a number nobody wrote down: 'fast enough for the sales demo'."), notVerifiableLive: [{ criterion: "Fast enough for the sales demo", detail: null }] }),
    watch(7083, 4083, 90 * 60, 4, { verdict: verdict("inconclusive", "the error rate moved, and so did traffic: the two cannot be told apart from four check-ins.") }),
    watch(7082, 4082, 105 * 60, 4, { verdict: verdict("unexercised", "nobody used the bulk edit in production during the watch, so there is nothing to judge.") }),
    // Observe mode: what it would have done, held back.
    watch(7081, 4081, 120 * 60, 4, { mode: "observe", verdict: verdict("verified", "observe mode records the verdict and writes nothing.", false, "revert"), wouldBe: [{ verdict: "revert", reason: "checkout conversions fell by a third after the deploy", at: null }, { verdict: "needs-human", reason: "the drop could be the holiday", at: 24 }] }),
    watch(7080, 4080, 130 * 60, 4, { mode: "report", verdict: verdict("ticket", "report mode: the regression is written up and no ticket is filed.", false) }),
    // A finished watch the store recorded no verdict on: the verifier was stopped before it judged.
    watch(7079, 4079, 150 * 60, 4, { verdict: null }),
  ];
}

/* -------------------------------------------------------------- sentinel */

function sentinelOf(nowMs: number, ago: (ms: number) => string): NonNullable<DemoProjectFacts["sentinel"]> {
  const rules: SentinelRules = { enabled: true, lookbackHours: 24, minEvents: 10, minUsers: 2, maxPerDay: 50, mode: "file" };
  const row = (id: number, title: string, state: SentinelIssueRow["state"], events: number, users: number, observedMinutes: number, updatedMinutes: number, over: Partial<SentinelIssueRow> = {}): SentinelIssueRow => ({
    key: `sentry:${id}`,
    reporter: "sentry",
    id: String(id),
    title,
    permalink: `https://sentry.example.org/issues/${id}`,
    state,
    events,
    users,
    attempts: state === "filed" ? 1 : 0,
    ticket: null,
    ticketNumber: null,
    mode: "file",
    draftTitle: state === "observed" ? null : `Production error: ${title}`,
    observedAt: ago(observedMinutes * MINUTE),
    updatedAt: ago(updatedMinutes * MINUTE),
    cycle: 1,
    regressedAfter: null,
    ...over,
  });
  const issues: SentinelIssueRow[] = [
    row(9131, "RangeError: Invalid time value in formatDate", "observed", 14, 3, 2, 2),
    row(9130, "Unhandled rejection: fetch failed in the digest job", "observed", 220, 1, 9, 9, { permalink: null }),
    row(9129, "TypeError: Cannot read properties of null (reading 'workspace')", "drafted", 61, 22, 14, 11),
    row(9128, "Export worker killed: out of memory", "drafted", 9_840, 412, 30, 26, { mode: "observe", draftTitle: "Production error: the export worker runs out of memory on large workspaces" }),
    row(9127, "TypeError reading 'rows' of undefined", "filed", 88, 19, 95, 88, { ticket: "#4124", ticketNumber: 4124 }),
    row(9126, "Webhook signature mismatch", "filed", 37, 4, 400, 390, { ticket: "#4110", ticketNumber: 4110 }),
    // Fixed once, and back: the second cycle names the closed ticket it came back after.
    row(9120, "Login redirect loop on an expired session", "filed", 1_204, 318, 700, 61, { ticket: "#4125", ticketNumber: 4125, cycle: 2, regressedAfter: "#3977" }),
    row(9119, "Payment webhook: 'No such customer'", "failed", 52, 11, 250, 240, { attempts: 3, draftTitle: "Production error: Payment webhook: 'No such customer'" }),
    row(9118, "CSP violation: inline script blocked", "failed", 4_410, 2_090, 1_300, 1_290, { attempts: 5, permalink: null }),
    row(9117, "Slow query: reports.monthly took 31s", "filed", 19, 6, 1_500, 1_480, { ticket: "#4086", ticketNumber: 4086, cycle: 3, regressedAfter: "#4012" }),
    row(9116, "Image upload: unsupported HEIC", "observed", 3, 1, 1_900, 1_900, { mode: "observe" }),
    row(9115, "Timeout calling the geocoder", "drafted", 71, 30, 2_500, 2_400, { mode: "observe" }),
  ];
  return { rules, issues: { version: 1, issues, today: { day: new Date(nowMs).toISOString().slice(0, 10), filed: 50, alerted: true } } }; // time-format: utc-day key — the sentinel store's day
}

/* -------------------------------------------------------------- reviewer */

function reviewerOf(nowMs: number, ago: (ms: number) => string): NonNullable<DemoProjectFacts["reviewer"]> {
  // The rules the showcase's Reviewer sheet shows, so the two agree.
  const { skipAuthors, skipBranchPrefixes, ...rest } = SHOWCASE_REVIEWER_RULES;
  const rules: ReviewerRules = { ...rest, skipAuthors: [...skipAuthors], skipBranchPrefixes: [...skipBranchPrefixes] };
  const run = (name: string, runner: string, model: string, findings: number, over: Partial<ReviewerRunView> = {}): ReviewerRunView => ({ name, runner, model, ok: true, why: null, findings, ...over });
  const panel = (claude: number, codex: number): ReviewerRunView[] => [run("claude", "claude", "claude-opus-5-5", claude), run("codex", "codex", "gpt-5-codex", codex)];
  // A fake 40-character sha per PR: the panel shortens it.
  const sha = (number: number): string => number.toString(16).padStart(8, "0").repeat(5);
  const row = (number: number, title: string, author: string, state: ReviewerPullRow["state"], updatedMinutes: number, over: Partial<ReviewerPullRow> = {}): ReviewerPullRow => ({
    number,
    title,
    author,
    head: sha(number),
    state,
    skipped: null,
    attempts: state === "seen" ? 0 : 1,
    updatedAt: ago(updatedMinutes * MINUTE),
    mode: state === "seen" ? null : rules.mode,
    posted: null,
    runs: null,
    ...over,
  });
  const posted = (number: number, minutes: number, reviewId: number | null, inline: number, outside: number) => ({ at: ago(minutes * MINUTE), head: sha(number), reviewId, inline, outside });
  const pulls: ReviewerPullRow[] = [
    row(7121, "Retry the export when the worker is killed", "ada", "seen", 1),
    row(7120, "Paginate the audit log", "bo", "reviewing", 4),
    row(7119, "Drop the legacy CSV importer", "cleo", "drafted", 9, { runs: panel(2, 1) }),
    row(7118, "Cache the workspace lookup per request", "ada", "posted", 35, { mode: "comment", posted: posted(7118, 35, 880_412, 3, 1), runs: panel(3, 2) }),
    // Recorded in observe mode, before the reviewer was switched to comment.
    row(7117, "Validate webhook signatures before parsing", "bo", "observed", 80, { mode: "observe", posted: posted(7117, 80, null, 2, 0), runs: panel(1, 1) }),
    row(7116, "Fix typos in the onboarding guide", "dex", "skipped", 130, { skipped: "a docs-only diff" }),
    row(7115, "Move the billing job to the queue", "cleo", "failed", 210, {
      attempts: 3,
      runs: [run("claude", "claude", "claude-opus-5-5", 2), run("codex", "codex", "gpt-5-codex", 0, { ok: false, why: "runner timed out after 900s" })],
    }),
    row(7114, "Bump the lockfile", "deps-bot", "skipped", 400, { skipped: "lockfile-only diff" }),
    row(7113, "Cover the audit log's empty page", "bo", "skipped", 460, { skipped: "a tests-only diff" }),
  ];
  return { rules, pulls: { version: 1, pulls, today: { day: new Date(nowMs).toISOString().slice(0, 10), reviews: 6 } } }; // time-format: utc-day key — the reviewer store's day
}

/* --------------------------------------------------------------- harness */

/** How long the pressed update takes to get the new code, and then each agent to end its iteration, in simulated ms. */
const HARNESS_GETS_MS = 30_000;
const HARNESS_AGENT_MS = 40_000;

/** The agents the update asks, first done first: the ones that only wait, then the ones with work in hand. `fay` is paused, so it is never done. */
const HARNESS_ASKED = ["clara", "senti", "revi", "tria", "doc", "medi", "veri", "ori", "eli", "wes", "dex", "cleo", "bo", "fay"] as const;

/**
 * The harness this project's agents run, a checkout at `path`: three merged
 * changes behind, until the visitor presses Update. Then it has the newest code
 * and its agents reload one by one. `ada` started on a version that cannot, and
 * a second checkout has a change it cannot install, so each state has its
 * example. `press` is the visitor's, with the simulated ms since.
 */
export function showcaseHarnessVersion(nowMs: number, path: string, press: { startedAt: string; passed: number } | null = null): HarnessVersionView {
  const ago = (ms: number): string => new Date(nowMs - ms).toISOString();
  const installed = press !== null && press.passed >= HARNESS_GETS_MS;
  const done = installed ? Math.floor((press.passed - HARNESS_GETS_MS) / HARNESS_AGENT_MS) : 0;
  const askedLoop = (loop: (typeof HARNESS_ASKED)[number], place: number): HarnessLoopView => {
    if (!installed) return { project: SHOWCASE_ID, loop, harness: "current" };
    const { stage, issue } = LOOPS.find(({ name }) => name === loop)!;
    const paused = stage === "paused";
    if (!paused && place < done) return { project: SHOWCASE_ID, loop, harness: "current", asked: true };
    return { project: SHOWCASE_ID, loop, harness: "old", reload: { state: paused ? "paused" : "asked", why: null, ticket: issue ?? null }, asked: true };
  };
  const newest = "dashboard: say how long a claim is held (#861)";
  return {
    readAt: press === null ? ago(3 * MINUTE) : ago(0),
    problem: null,
    loops: "found",
    checkouts: [
      {
        path,
        state: installed ? "current" : "behind",
        reason: null,
        missing: installed
          ? null
          : {
              count: 3,
              oldestAt: ago(2 * DAY),
              subjects: [
                "claims: one lane for the migrations of a project (#853)",
                "gates: read a cancelled build as cancelled, not as red (#846)",
                "dashboard: keep a draft when its sheet is closed (#839)",
              ],
              more: 0,
            },
        update: installed ? null : { command: `git -C ${path} pull --ff-only` },
        loops: [
          { project: SHOWCASE_ID, loop: "ada", harness: "old", reload: { state: "cannot", why: "it started on a version that cannot update itself while it runs", ticket: null } },
          ...HARNESS_ASKED.map(askedLoop),
        ],
      },
      {
        path: `${path}-trial`,
        state: "behind",
        reason: null,
        missing: { count: 1, oldestAt: ago(DAY), subjects: [newest], more: 0 },
        update: { why: "it has commits of its own that are not on origin/main" },
        loops: [],
      },
    ],
    update: press === null ? null : { startedAt: press.startedAt, endedAt: installed ? ago(0) : null, problem: null, failed: [] },
  };
}

/* ------------------------------------------------------------- learnings */

function learningsOf(): LearningsRead {
  const base = "https://github.com/example-org/harness/blob/main";
  return {
    base,
    sources: [
      {
        scope: "project",
        file: `learnings/${SHOWCASE_ID}.md`,
        present: true,
        entries: [
          { slug: "import-test-flakes-on-ci", title: "The 10 000-row import test flakes on CI", date: "2027-01-12", anchor: "the-10-000-row-import-test-flakes-on-ci-2027-01-12", seen: "e2e/import.spec.ts fails about one run in six, always on the upload timeout.", workaround: "Re-run the check once; do not touch the test from a feature branch.", fix: `${REPO_URL}/issues/4138`, change: "Give the upload its own longer timeout in CI.", verify: "20 green runs in a row on main.", seenAgain: ["2027-01-13 on PR #7096", "2027-01-14 on PR #7102", "2027-01-14 on main"], fixPending: false },
          { slug: "migrations-need-a-person", title: "A migration PR must stay a draft until a person applies it", date: "2027-01-09", anchor: "a-migration-pr-must-stay-a-draft-until-a-person-applies-it-2027-01-09", seen: "PR #7061 merged before its migration ran and the deploy 500ed for four minutes.", workaround: "Open the PR as a draft and park the ticket on the needs-migration label.", fix: "no issue yet", change: null, verify: null, seenAgain: [], fixPending: true },
          { slug: null, title: "The staging database is a week behind", date: null, anchor: "the-staging-database-is-a-week-behind", seen: "A verifier check-in read stale rows and called a working export broken.", workaround: null, fix: null, change: null, verify: null, seenAgain: ["2027-01-11"], fixPending: false },
        ],
        fixed: [
          { problem: "bun install ran out of disk in a fresh worktree", fixedBy: "#3990" },
          { problem: "The lint gate ignored .tsx files", fixedBy: "#4002" },
        ],
      },
      {
        scope: "harness",
        file: "learnings/ralph.md",
        present: true,
        entries: [
          { slug: "reviewer-timeouts-on-large-diffs", title: "The correctness reviewer times out on diffs past 2 000 lines", date: "2027-01-10", anchor: "the-correctness-reviewer-times-out-on-diffs-past-2-000-lines-2027-01-10", seen: "Three loops across two projects hit the 180s stage timeout on one large refactor each.", workaround: "Split the ticket, or raise the stage timeout for that one run.", fix: "no issue yet: needs a design for chunked review", change: "Review a large diff file by file.", verify: null, seenAgain: ["2027-01-14 on kitchen-sink #4104"], fixPending: true },
        ],
        fixed: [{ problem: "A parked ticket woke on a check of the wrong name", fixedBy: "#141" }],
      },
    ],
  };
}

/* -------------------------------------------------------------- ci health */

const CI_WAITS: CiWaitsView = {
  day: { ciIterations: 23, ciMinutes: 11.5, queueIterations: 9, queueMinutes: 4 },
  week: { ciIterations: 164, ciMinutes: 9, queueIterations: 61, queueMinutes: 6.5 },
  unreadable: [`/home/demo/worktrees/${SHOWCASE_ID}/pia-loop`],
};

/**
 * The ci-doctor's raw store: a red main, a case of every kind in every state,
 * a parked ticket unparked twice, reverts in each state, the day's retries at
 * their cap, and two weeks of flake metrics for the trend.
 */
function ciStoreOf(nowMs: number, ago: (ms: number) => string, ahead: (ms: number) => string): unknown {
  const FIRST = 88_000;
  // Three days of builds, one every half hour, alternating main and PR branches: the red ones are named below.
  const RED = new Map<number, string>([
    [2, "e2e/import.spec.ts > imports 10 000 rows"],
    [9, "e2e/import.spec.ts > imports 10 000 rows"],
    [14, "web/table.test.ts > keeps the widths after a reload"],
    [21, "e2e/import.spec.ts > imports 10 000 rows"],
    [30, "api/export.test.ts > streams a large file"],
    [33, "web/table.test.ts > keeps the widths after a reload"],
    [40, "e2e/report.spec.ts > exports a month"],
    [44, "e2e/report.spec.ts > exports a month"],
    [47, "e2e/import.spec.ts > imports 10 000 rows"],
  ]);
  const COUNT = 50;
  const builds = Array.from({ length: COUNT }, (_, index) => {
    const finishedAgo = (COUNT - index) * 30 * MINUTE;
    const failed = RED.has(index);
    const onMain = index % 3 === 0 || index === 40 || index === 44;
    const pr = onMain ? null : 7060 + index;
    return {
      number: FIRST + index,
      branch: onMain ? BASE : `ada/${4060 + index}-a-ticket`,
      commit: commitOf(FIRST + index),
      state: failed ? "failed" : "passed",
      source: onMain ? "push" : "webhook",
      createdAt: ago(finishedAgo + 14 * MINUTE),
      startedAt: ago(finishedAgo + (9 + (index % 5)) * MINUTE),
      finishedAt: ago(finishedAgo),
      pr,
      prs: pr === null ? [] : [pr],
      steps: { lint: "passed", test: failed ? "failed" : "passed" },
      tree: null,
      parent: null,
      sincePrevious: null,
      changedFiles: null,
      branchPaths: null,
    };
  });
  const evidenceOf = (test: string): unknown[] =>
    [...RED].filter(([, name]) => name === test).map(([index]) => ({ build: FIRST + index, branch: builds[index]!.branch, commit: commitOf(FIRST + index), kind: "test", line: `FAIL ${test}` }));
  const kase = (kind: string, state: string, cost: [redBuilds: number, mainReds: number, dequeues: number], over: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind,
    state,
    evidence: [],
    cost72h: { redBuilds: cost[0], mainReds: cost[1], dequeues: cost[2] },
    issue: null,
    pr: null,
    fixAttempts: 0,
    unparks: {},
    ...over,
  });
  const lease = (loop: string): unknown => ({ run: runOf(loop), loop, pid: 4242, host: HOST, expiresAt: ahead(LEASE_MS) });
  const day = (back: number): string => new Date(nowMs - back * DAY).toISOString().slice(0, 10); // time-format: utc-day key — the ci-doctor store's days
  const trend = [3, 5, 2, 0, 1, 4, 7, 9, 6, 4, 2, 3, 5, 4];
  return {
    version: 1,
    cursor: ago(0),
    jobsSeen: {},
    failures: [],
    builds,
    cases: {
      "regression:e2e/report.spec.ts > exports a month": kase("regression", "fixing", [0, 2, 3], { evidence: evidenceOf("e2e/report.spec.ts > exports a month"), issue: 4147, pr: 7148, fixAttempts: 2, notified: ago(95 * MINUTE) }),
      "regression:api/export.test.ts > streams a large file": kase("regression", "fixed", [0, 1, 1], { evidence: evidenceOf("api/export.test.ts > streams a large file"), issue: 4091, pr: 7090, fixAttempts: 1, fixedAt: { build: FIRST + 32, at: ago(9 * HOUR) } }),
      "flake:e2e/import.spec.ts > imports 10 000 rows": kase("flake", "filed", [4, 0, 2], { evidence: evidenceOf("e2e/import.spec.ts > imports 10 000 rows"), issue: 4138, pr: 7138, rule: "retry once on the upload timeout", notified: ago(20 * HOUR) }),
      "flake:web/table.test.ts > keeps the widths after a reload": kase("flake", "confirmed", [2, 0, 0], { evidence: evidenceOf("web/table.test.ts > keeps the widths after a reload") }),
      "flake:web/palette.test.ts > opens on the shortcut": kase("flake", "candidate", [1, 0, 0]),
      "flake:api/webhooks.test.ts > retries with backoff": kase("flake", "fixing", [3, 0, 1], { issue: 4110, fixAttempts: 1 }),
      "flake:e2e/billing.spec.ts > upgrades a plan": kase("flake", "handed-off", [6, 0, 4], { issue: 4095, rule: "needs the provider's sandbox key: a person's to fix", fixAttempts: 3 }),
      "flake:web/date-picker.test.ts > crosses a month": kase("flake", "retired", [0, 0, 0], { issue: 3961 }),
      "infra:the CI agents are not picking up jobs": kase("infra", "confirmed", [5, 1, 6], { notified: ago(95 * MINUTE) }),
      "infra:the package registry answered 503": kase("infra", "fixed", [2, 0, 0]),
      "pr-specific:PR #7097 fails its own new test": kase("pr-specific", "handed-off", [3, 0, 0], { pr: 7097, issue: 4097 }),
      "pr-specific:PR #7102 breaks the snapshot it changed": kase("pr-specific", "candidate", [1, 0, 0], { pr: 7102, issue: 4102 }),
      "parked:4138": kase("parked", "fixing", [0, 0, 0], { issue: 4138, rule: "wake when the test check is green on main", unparks: { "the flake's fix landed": [ago(26 * HOUR)], "still red after the fix: parked again": [ago(20 * HOUR)] } }),
      "parked:4096": kase("parked", "confirmed", [0, 0, 0], { issue: 4096, rule: "wake when security-review reports on the PR" }),
      "parked:4097": kase("parked", "handed-off", [0, 0, 0], { issue: 4097, rule: "out of budget: a person's now", unparks: { "the deploy step never ran": [ago(3 * HOUR)] } }),
    },
    main: { state: "red", since: ago(5 * HOUR), build: FIRST + 44 },
    leases: {
      "regression:e2e/report.spec.ts > exports a month": lease("doc"),
      "parked:4138": lease("doc"),
      // A lease that lapsed: nobody holds the case any more, and it must not read as held.
      "flake:api/webhooks.test.ts > retries with backoff": { run: "run-doc-00", loop: "doc", pid: 4100, host: HOST, expiresAt: ago(3 * HOUR) },
    },
    retries: { day: day(0), count: 6, byCase: { "flake:e2e/import.spec.ts > imports 10 000 rows": 4, "flake:web/table.test.ts > keeps the widths after a reload": 2 } },
    reverts: {
      [commitOf(FIRST + 40)]: { case: "regression:e2e/report.spec.ts > exports a month", issue: 4147, pr: 7148, forwardIssue: 4148, state: "open" },
      [commitOf(FIRST + 30)]: { case: "regression:api/export.test.ts > streams a large file", issue: 4091, pr: 7090, forwardIssue: null, state: "merged" },
      [commitOf(FIRST + 5)]: { case: "regression:web/login.test.ts > signs in", issue: 4071, pr: null, forwardIssue: 4072, state: "abandoned" },
    },
    metrics: Object.fromEntries(trend.map((reds, index) => [day(trend.length - 1 - index), { knownFlakeReds: reds, parkedOnFlake: Math.min(4, Math.round(reds / 2)) }])),
    backfill: null,
  };
}

/** What is open in other apps: every state a row's app mark has, tied by the ticket and by its pull request. */
export function showcaseTicketWork(nowMs: number): TicketWorkRow[] {
  const ago = (minutes: number): string => new Date(nowMs - minutes * 60_000).toISOString();
  const t3 = { id: "t3-code", title: "T3 Code", mark: T3_MARK };
  const board = { id: "workbench", title: "Workbench", mark: null };
  return [
    { app: t3, name: "Trial length", state: "working", at: ago(1), issues: [`${REPO_URL}/issues/4169`], pulls: [] },
    { app: t3, name: "Renewal date", state: "waiting", at: ago(130), issues: [], pulls: [`${REPO_URL}/pull/7167`] },
    { app: board, name: "4167-renewal-date", state: "working", at: ago(2), issues: [`${REPO_URL}/issues/4167`], pulls: [] },
    { app: board, name: "4128", state: "waiting", at: null, issues: [`${REPO_URL}/issues/4128`], pulls: [] },
  ];
}
