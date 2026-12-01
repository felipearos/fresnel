/**
 * The demo world (#99): one fictional project, `tiny-cli`, worked by one coder
 * loop, `ralph`, simulated from a seed.
 *
 * It answers with RAW FACTS in the shapes the live dashboard's CLIs produce —
 * a `RuntimeSnapshot` and each loop's control read — and never with views: the
 * live pure functions (`aggregateDashboard`, `projectControlView`,
 * `projectHealth`) build those from these facts, so the demo shows exactly
 * what the real page would.
 *
 * Browser-safe on purpose: it imports only `../contracts` (plus erased types),
 * and never reads a clock or `Math.random`. The world is its seed and how much
 * simulated time has passed; every fact is replayed from those two, which is
 * what makes one big step and many small ones land on the same world.
 */
import {
  PHASES,
  type FrontierView,
  type IssueHistoryView,
  type JournalEntryView,
  type Phase,
  type ProjectSetupView,
  type ProjectSleepView,
  type ProjectView,
  type PullStatusView,
  type RuntimeLoop,
  type RuntimeSnapshot,
} from "../contracts";
import type { ControlStatusRead } from "../control-adapter";

/** The seed the demo starts from when nobody picks one. */
export const DEMO_SEED = 1;
/** How many simulated ms pass per real ms by default; the router reads it. */
export const DEMO_SPEED = 10;

/** The whole world: plain, serialisable, and enough to replay every fact. */
export interface DemoWorld {
  readonly seed: number;
  /** Simulated ms since the world was created. */
  readonly elapsedMs: number;
}

export interface DemoProjectFacts {
  project: ProjectView;
  snapshot: RuntimeSnapshot;
  controls: Record<string, ControlStatusRead>;
  /** The project's setup as the onboarding CLI reports it: the demo project is set up. */
  setup: ProjectSetupView;
  /** The project's sleep as the sleep CLI reports it: the demo never sleeps. */
  sleep: ProjectSleepView;
}

const PROJECT_ID = "tiny-cli";
const BASE_BRANCH = "main";
const REPO_URL = "https://github.com/example-org/tiny-cli";
const LOOP = "ralph";
const RUN = `run-${LOOP}-01`;
const WORKTREE = "/home/demo/worktrees/ralph-loop";
const HOST = "demo-host";
const MINUTE = 60_000;

/** Issue numbers start here; PR numbers from `FIRST_PR`, so the two never collide in the demo. */
const FIRST_ISSUE = 101;
const FIRST_PR = 201;
/** Open issues filed before the demo began. */
const INITIAL_BACKLOG = 5;
/** A new issue arrives each time a claim would leave fewer than this many ready. */
const READY_FLOOR = 4;
/** How long a lease reads as held past now: well beyond one phase. */
const LEASE_MS = 25 * MINUTE;
/** How many journal entries the facts carry: the live adapter's window (`JOURNAL_WINDOW` in adapter.ts). */
const JOURNAL_WINDOW = 100;
/** Where journal file names count simulated time from, so a merged ticket's file name never changes. */
const NAME_EPOCH_MS = Date.UTC(2026, 0, 1);
/** How many past outcomes the presence keeps, like observe's own short history. */
const HISTORY_LIMIT = 8;

/** Nominal simulated durations; each is jittered ±20% per ticket. */
const IDLE_MS = 1 * MINUTE;
const PHASE_MS: Record<Phase, number> = {
  select: 2 * MINUTE,
  implement: 8 * MINUTE,
  verify: 4 * MINUTE,
  review: 3 * MINUTE,
  // The finish phase is the PR's CI wait; the merge ends it.
  finish: 5 * MINUTE,
};

const PHASE_LABELS: Record<Phase, string> = {
  select: "Select",
  implement: "Implement",
  verify: "Verify",
  review: "Review",
  finish: "Finish",
};

/** Made-up work on a small CLI. Fictional by house rule 5: no real repo, person or company. */
const TITLES: readonly string[] = [
  "Add a --json flag to `tiny list`",
  "Colour the `tiny status` output when stdout is a TTY",
  "Read defaults from ~/.config/tiny/config.toml",
  "Exit non-zero when `tiny check` finds a problem",
  "Show a hint when a subcommand is misspelt",
  "Add `tiny completion` for bash and zsh",
  "Paginate `tiny list` past 100 rows",
  "Respect NO_COLOR in every subcommand",
  "Add a --quiet flag to `tiny sync`",
  "Print elapsed time with `tiny run --timings`",
  "Sort `tiny list` by name with --sort",
  "Document every flag in `tiny help`",
  "Retry `tiny fetch` once on a dropped connection",
  "Add `tiny version --short`",
  "Warn when the config file has an unknown key",
  "Trim trailing whitespace in `tiny fmt`",
];

/** mulberry32: a tiny seeded PRNG, so the same seed always tells the same story. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** ±20% around `nominal`, whole ms so sums stay exact. */
const jitter = (nominal: number, random: () => number): number => Math.round(nominal * (0.8 + 0.4 * random()));

/**
 * Issue `index`'s title. Titles come in shuffled cycles of the pool, each cycle
 * shuffled from the seed, so a different seed files a different backlog.
 */
function titleOf(seed: number, index: number): string {
  const cycle = Math.floor(index / TITLES.length);
  const random = mulberry32((seed * 7919 + cycle * 104_729) >>> 0);
  const order = TITLES.map((_, position) => position);
  for (let position = order.length - 1; position > 0; position--) {
    const other = Math.floor(random() * (position + 1));
    [order[position], order[other]] = [order[other]!, order[position]!];
  }
  return TITLES[order[index % TITLES.length]!]!;
}

/** One ticket's run through the coder, every boundary in simulated ms. */
interface TicketRun {
  index: number;
  issue: number;
  pr: number;
  title: string;
  claimAt: number;
  /** When each phase starts; the next phase's start (or `mergeAt`) ends it. */
  phaseAt: Record<Phase, number>;
  mergeAt: number;
}

/**
 * Every ticket the coder has claimed by `elapsed`, oldest first, replayed from
 * the seed. One ticket follows the last one's merge, so the schedule never
 * depends on how the caller stepped the clock.
 */
function schedule(seed: number, elapsed: number): TicketRun[] {
  const random = mulberry32(seed);
  const runs: TicketRun[] = [];
  let at = 0;
  for (let index = 0; ; index++) {
    // Draw every duration of the ticket up front, in a fixed order, so the
    // stream of numbers is the same whatever `elapsed` is.
    const idle = jitter(IDLE_MS, random);
    const durations = PHASES.map((phase) => jitter(PHASE_MS[phase], random));
    const claimAt = at + idle;
    if (claimAt > elapsed) return runs;
    const phaseAt = {} as Record<Phase, number>;
    let cursor = claimAt;
    PHASES.forEach((phase, position) => {
      phaseAt[phase] = cursor;
      cursor += durations[position]!;
    });
    runs.push({
      index,
      issue: FIRST_ISSUE + index,
      pr: FIRST_PR + index,
      title: titleOf(seed, index),
      claimAt,
      phaseAt,
      mergeAt: cursor,
    });
    at = cursor;
  }
}

/**
 * When issue `index` was filed. The first few predate the demo; after that one
 * arrives with each claim that would drop the ready backlog under the floor,
 * so the coder never runs dry.
 */
function filedAt(index: number, runs: readonly TicketRun[]): number | null {
  if (index < INITIAL_BACKLOG) return -(INITIAL_BACKLOG - index) * 3 * 60 * MINUTE;
  const trigger = runs[index - READY_FLOOR];
  return trigger === undefined ? null : trigger.claimAt;
}

export function createWorld(seed: number): DemoWorld {
  return { seed: Number.isFinite(seed) ? Math.trunc(seed) : DEMO_SEED, elapsedMs: 0 };
}

/** The world `simMs` later. Pure; a negative or non-finite step is no step, since time never runs back. */
export function advance(world: DemoWorld, simMs: number): DemoWorld {
  const step = Number.isFinite(simMs) && simMs > 0 ? simMs : 0;
  return { seed: world.seed, elapsedMs: world.elapsedMs + step };
}

export function elapsedOf(world: DemoWorld): number {
  return world.elapsedMs;
}

const slugOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

const pad = (value: number): string => String(value).padStart(2, "0");

/** A journal file name the way loops write them: dated, then the issue, so names sort newest last. */
function journalName(atMs: number, issue: number): string {
  const date = new Date(atMs);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${issue}.md`;
}

/**
 * The project as the dashboard's adapter would read it at real time `nowMs`.
 * Every timestamp is stamped `nowMs - (elapsed - eventSimMs)`, so an event's
 * age reads in simulated time while the clock stays the caller's.
 */
export function factsOf(world: DemoWorld, nowMs: number): DemoProjectFacts[] {
  const elapsed = world.elapsedMs;
  const stamp = (simMs: number): string => new Date(nowMs - (elapsed - simMs)).toISOString();
  const now = stamp(elapsed);
  const runs = schedule(world.seed, elapsed);
  const last = runs.at(-1);
  // The ticket in hand: claimed and not yet merged. Between tickets there is none.
  const active = last !== undefined && last.mergeAt > elapsed ? last : null;
  const merged = runs.filter((run) => run.mergeAt <= elapsed);
  const phase: Phase | null =
    active === null ? null : ([...PHASES].reverse().find((name) => active.phaseAt[name] <= elapsed) ?? "select");

  const history: IssueHistoryView[] = [
    ...(active === null
      ? []
      : [
          {
            issue: active.issue,
            // The PR opens as the finish phase starts and waits there on CI.
            state: phase === "finish" ? ("pr" as const) : ("active" as const),
            pr: phase === "finish" ? active.pr : null,
            draft: false,
            title: active.title,
            detail: phase === "finish" ? "waiting on CI" : null,
            block: null,
            at: stamp(phase === "finish" ? active.phaseAt.finish : active.claimAt),
          },
        ]),
    ...merged
      .slice()
      .reverse()
      .map((run): IssueHistoryView => ({
        issue: run.issue,
        state: "merged",
        pr: run.pr,
        draft: false,
        title: run.title,
        detail: null,
        block: null,
        at: stamp(run.mergeAt),
      })),
  ].slice(0, HISTORY_LIMIT);

  // The newest entries only, as the live adapter reads no more than its window of journal files.
  const journal: JournalEntryView[] = merged.slice(-JOURNAL_WINDOW).map((run) => {
    const at = stamp(run.mergeAt);
    // Named from simulated time on a fixed epoch, not from the drifting stamp:
    // a live journal file keeps its name, and the page keys rows by it.
    return { name: journalName(NAME_EPOCH_MS + run.mergeAt, run.issue), at, issue: run.issue, loop: LOOP, title: run.title, outcome: "merged" };
  });

  const lastEvent =
    active === null
      ? last === undefined
        ? { name: "loop.started", at: stamp(0) }
        : { name: "pr.merged", at: stamp(last.mergeAt), detail: `PR #${last.pr}` }
      : phase === "finish"
        ? { name: "pr.opened", at: stamp(active.phaseAt.finish), detail: `PR #${active.pr}` }
        : { name: "phase.started", at: stamp(active.phaseAt[phase!]), detail: phase! };

  const branch = active === null ? null : `${LOOP}/${active.issue}-${slugOf(active.title)}`;
  const iteration = { index: runs.length === 0 ? 1 : active === null ? runs.length + 1 : runs.length, max: null };

  const loop: RuntimeLoop = {
    worktree: WORKTREE,
    identity: LOOP,
    loopStatus: "running",
    worktreeStatus: "live",
    branch,
    state: {
      version: 1,
      run: RUN,
      owner: { loop: LOOP, pid: 4242, host: HOST },
      worktree: WORKTREE,
      branch,
      // Between tickets the supervisor sits at its gate, choosing the next one.
      stage: active === null ? "gate" : "iteration",
      iteration,
      // Now, so the aggregate's liveness reads the supervisor as alive.
      heartbeat: now,
      lastEvent,
      stopReason: null,
      ...(phase === null ? {} : { phase }),
      ...(merged.length === 0 ? {} : { lastIterationEndAt: stamp(merged.at(-1)!.mergeAt) }),
    },
    stateProblem: null,
    supervisor: "alive",
    presence: {
      loop: LOOP,
      run: RUN,
      status: "running",
      supervisor: "alive",
      issue: active?.issue ?? null,
      branch,
      iteration,
      observedAt: now,
      issues: history,
      actors:
        active === null
          ? []
          : [
              {
                stage: "orchestrator",
                state: "running",
                invocation: `inv-${active.issue}`,
                runner: "claude",
                model: "claude-opus-5-5",
                startedAt: stamp(active.claimAt),
                endedAt: null,
                lastAction: phase === "finish" ? "waiting on CI" : `${PHASE_LABELS[phase!].toLowerCase()} #${active.issue}`,
                activityAt: now,
              },
            ],
      recent: [{ stage: "orchestrator", label: lastEvent.name, at: lastEvent.at, iteration: iteration.index, run: RUN }],
      failureReason: null,
      step: active === null ? null : { stage: "orchestrator", action: PHASE_LABELS[phase!] },
      phase:
        phase === null
          ? { index: 0, total: PHASES.length, label: "Waiting" }
          : { index: PHASES.indexOf(phase) + 1, total: PHASES.length, label: PHASE_LABELS[phase] },
      warning: null,
    },
    repoUrl: REPO_URL,
    journal,
    triage: null,
    runnerFailures: { settled: [] },
  };

  const snapshot: RuntimeSnapshot = {
    roster: [{ name: LOOP, role: "coder" }],
    loops: [loop],
    reconciliation: { orphaned: [], prunable: [] },
    // A lease and a label for the claim, so both sources agree and it reads ok.
    claims: {
      leases:
        active === null
          ? []
          : [
              {
                issue: active.issue,
                run: RUN,
                loop: LOOP,
                owner: `${LOOP}@${HOST}`,
                host: HOST,
                worktree: WORKTREE,
                branch,
                claimedAt: stamp(active.claimAt),
                heartbeatAt: now,
                expiresAt: stamp(elapsed + LEASE_MS),
              },
            ],
      github: active === null ? [] : [{ issue: active.issue, title: active.title, loop: LOOP }],
    },
    frontier: { readAt: now, view: frontierView(world.seed, runs, active), problem: null, prs: pullsOf(merged, active, phase, stamp) },
    tracker: { kind: "github", prefix: "#", link: `${REPO_URL}/issues/{n}` },
    plugins: [],
  };

  const controls: Record<string, ControlStatusRead> = {
    [LOOP]: {
      kind: "record",
      record: {
        ralphRun: RUN,
        loop: LOOP,
        hold: null,
        gates: [],
        stop: null,
        applied: [],
        deferrals: [],
        degraded: null,
        gateQuestion: null,
        givenUp: [],
      },
    },
  };

  const project: ProjectView = { id: PROJECT_ID, path: "/home/demo/tiny-cli", addedAt: stamp(0), source: "local" };
  const setup: ProjectSetupView = { project: PROJECT_ID, status: "ready", baseBranch: BASE_BRANCH, pr: null };
  const sleep: ProjectSleepView = { asleep: false, since: null, why: null, by: null, problem: null };
  return [{ project, snapshot, controls, setup, sleep }];
}

/**
 * Where each ticket's PR stands, as the live adapter reads it beside the
 * frontier: the PR in hand while it waits on CI, and every merged one with
 * when it landed. Without it the backlog cannot mark a shipped ticket merged.
 */
function pullsOf(
  merged: readonly TicketRun[],
  active: TicketRun | null,
  phase: Phase | null,
  stamp: (simMs: number) => string,
): PullStatusView[] {
  return [
    ...(active !== null && phase === "finish"
      ? [{ issue: active.issue, pr: active.pr, state: "testing" as const, draft: false, mergedAt: null }]
      : []),
    ...merged.map((run) => ({ issue: run.issue, pr: run.pr, state: "merged" as const, draft: false, mergedAt: stamp(run.mergeAt) })),
  ];
}

/** The backlog as `frontier/next-tasks.ts` would draw it: every open, unclaimed issue ready, the claim in flight. */
function frontierView(seed: number, runs: readonly TicketRun[], active: TicketRun | null): FrontierView {
  const ready: { number: number; title: string }[] = [];
  // Every issue filed so far that no ticket has claimed yet.
  for (let index = runs.length; ; index++) {
    if (filedAt(index, runs) === null) break;
    ready.push({ number: FIRST_ISSUE + index, title: titleOf(seed, index) });
  }
  const done = runs.filter((run) => run !== active);
  return {
    ready: ready.map((ticket) => ({
      spec: null,
      staffingGroup: null,
      waiting: 0,
      tickets: [{ ...ticket, frees: 0, stuck: null }],
    })),
    occupied: [],
    specs: [],
    inFlight:
      active === null ? [] : [{ number: active.issue, title: active.title, loop: LOOP, claim: `${LOOP}-wip`, queued: false }],
    blocked: [],
    gates: [],
    stuck: [],
    tree: [
      ...(active === null ? [] : [{ number: active.issue, title: active.title, state: "in-flight" as const, detail: `${LOOP}-wip` }]),
      ...ready.map((ticket) => ({ ...ticket, state: "ready" as const, detail: null })),
      ...done.slice(-3).map((run) => ({ number: run.issue, title: run.title, state: "done" as const, detail: null })),
    ].map((node) => ({
      spec: null,
      under: null,
      subSpecs: [],
      total: 1,
      complete: false,
      specStillOpen: false,
      roots: [{ ...node, stuck: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [] }],
    })),
    stuckReasons: [],
    untriaged: [],
    triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
    human: [],
    dropped: [],
  };
}
