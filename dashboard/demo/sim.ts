/**
 * What the demo's projects (#99, #101) share: the seeded randomness, the
 * simulated-time maths and the builders of the raw facts every loop carries.
 *
 * Browser-safe like the rest of the demo: it imports only `../contracts` and
 * erased types, and never reads a clock or `Math.random`.
 */
import type {
  ActorView,
  IssueHistoryView,
  JournalEntryView,
  LoopStateView,
  Phase,
  PresenceView,
  RuntimeLoop,
} from "../contracts";
import type { ControlStatusRead } from "../control-adapter";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const HOST = "demo-host";
/** How long a lease reads as held past now: well beyond one phase. */
export const LEASE_MS = 25 * MINUTE;
/** How many journal entries the facts carry: the live adapter's window (`JOURNAL_WINDOW` in adapter.ts). */
export const JOURNAL_WINDOW = 100;
/** Where journal file names count simulated time from, so a merged ticket's file name never changes. */
export const NAME_EPOCH_MS = Date.UTC(2026, 0, 1);
/** How many past outcomes the presence keeps, like observe's own short history. */
export const HISTORY_LIMIT = 8;

/** Nominal simulated durations; each is jittered ±20% per ticket. */
export const IDLE_MS = 1 * MINUTE;
export const PHASE_MS: Record<Phase, number> = {
  select: 2 * MINUTE,
  implement: 8 * MINUTE,
  verify: 4 * MINUTE,
  review: 3 * MINUTE,
  // The finish phase is the PR's CI wait; the merge ends it.
  finish: 5 * MINUTE,
};

export const PHASE_LABELS: Record<Phase, string> = {
  select: "Select",
  implement: "Implement",
  verify: "Verify",
  review: "Review",
  finish: "Finish",
};

/** mulberry32: a tiny seeded PRNG, so the same seed always tells the same story. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A stream of its own for one entity: `kind` names the entity kind (coder
 * tickets, triage, sentinel, ci) and `index` the entity, so what one draws
 * never shifts another's numbers, however far the world has run.
 */
export function streamOf(seed: number, kind: number, index: number): () => number {
  let hash = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  hash = Math.imul(hash ^ (kind + 0x27d4eb2f), 0xc2b2ae35) >>> 0;
  hash = Math.imul(hash ^ (index + 0x165667b1), 0x85ebca6b) >>> 0;
  return mulberry32((hash ^ (hash >>> 16)) >>> 0);
}

/** ±20% around `nominal`, whole ms so sums stay exact. */
export const jitter = (nominal: number, random: () => number): number => Math.round(nominal * (0.8 + 0.4 * random()));

export const slugOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

const pad = (value: number): string => String(value).padStart(2, "0");

/** A journal file name the way loops write them: dated, then the issue, so names sort newest last. */
export function journalName(atMs: number, issue: number): string {
  const date = new Date(atMs);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${issue}.md`;
}

/**
 * The stamp of a simulated instant at real time `nowMs`: `nowMs - (elapsed -
 * simMs)`, so an event's age reads in simulated time while the clock stays the
 * caller's.
 */
export const stamperOf =
  (elapsed: number, nowMs: number) =>
  (simMs: number): string =>
    new Date(nowMs - (elapsed - simMs)).toISOString();

/** A loop's control record with nothing held, stopped or deferred. */
export const idleControls = (loop: string, run: string): ControlStatusRead => ({
  kind: "record",
  record: {
    ralphRun: run,
    loop,
    hold: null,
    gates: [],
    stop: null,
    applied: [],
    deferrals: [],
    degraded: null,
    gateQuestion: null,
    givenUp: [],
  },
});

/** The orchestrator actor of a loop at work, last seen doing `lastAction` now. */
export const orchestratorActor = (args: { invocation: string; startedAt: string; lastAction: string; now: string }): ActorView => ({
  stage: "orchestrator",
  state: "running",
  invocation: args.invocation,
  runner: "claude",
  model: "claude-opus-5-5",
  startedAt: args.startedAt,
  endedAt: null,
  lastAction: args.lastAction,
  activityAt: args.now,
});

/** Everything that differs between one running loop's facts and another's. */
export interface LoopArgs {
  name: string;
  run: string;
  worktree: string;
  repoUrl: string;
  /** Now, as a stamp: the heartbeat and the observation time. */
  now: string;
  branch: string | null;
  stage: LoopStateView["stage"];
  iteration: { index: number; max: null };
  lastEvent: { name: string; at: string; detail?: string };
  phase: Phase | null;
  lastIterationEndAt: string | null;
  issue: number | null;
  history: IssueHistoryView[];
  actors: PresenceView["actors"];
  step: PresenceView["step"];
  phaseView: PresenceView["phase"];
  journal: JournalEntryView[];
  triage: RuntimeLoop["triage"];
}

/** One running loop, its supervisor alive and its heartbeat now, as the live adapter reads it. */
export function runningLoop(args: LoopArgs): RuntimeLoop {
  const { name, run, worktree, branch, iteration, lastEvent, now } = args;
  return {
    worktree,
    identity: name,
    loopStatus: "running",
    worktreeStatus: "live",
    branch,
    state: {
      version: 1,
      run,
      owner: { loop: name, pid: 4242, host: HOST },
      worktree,
      branch,
      stage: args.stage,
      iteration,
      // Now, so the aggregate's liveness reads the supervisor as alive.
      heartbeat: now,
      lastEvent,
      stopReason: null,
      ...(args.phase === null ? {} : { phase: args.phase }),
      ...(args.lastIterationEndAt === null ? {} : { lastIterationEndAt: args.lastIterationEndAt }),
    },
    stateProblem: null,
    supervisor: "alive",
    presence: {
      loop: name,
      run,
      status: "running",
      supervisor: "alive",
      issue: args.issue,
      branch,
      iteration,
      observedAt: now,
      issues: args.history,
      actors: args.actors,
      recent: [{ stage: "orchestrator", label: lastEvent.name, at: lastEvent.at, iteration: iteration.index, run }],
      failureReason: null,
      step: args.step,
      phase: args.phaseView,
      warning: null,
    },
    repoUrl: args.repoUrl,
    journal: args.journal,
    triage: args.triage,
    runnerFailures: { settled: [] },
  };
}

/** One alert as `.ralph/logs/notifications.jsonl` records it, before its id is numbered. */
export interface DemoAlert {
  at: number;
  kind: string;
  subject: string;
  body: string;
  priority: "high" | "normal";
  ticket: number | null;
  iteration: number;
}

/**
 * A loop's raw notification feed: one `raised` line per alert, oldest first,
 * each id `<run>:<occurrence>` so it is unique in the loop and never changes as
 * the world runs on (a later alert only ever appends).
 *
 * `keep` holds only the newest alerts (#102): a busy coder raises thousands
 * over a long visit, and every poll would parse them all. The ids are counted
 * over every alert before the cut, so a kept line's id never changes.
 */
export function notificationText(
  run: string,
  alerts: readonly DemoAlert[],
  stamp: (simMs: number) => string,
  keep: number = Infinity,
): string {
  const sorted = alerts.slice().sort((left, right) => left.at - right.at);
  const first = Math.max(0, sorted.length - keep);
  return sorted
    .slice(first)
    .map(
      (alert, index) =>
        `${JSON.stringify({
          event: "raised",
          id: `${run}:${first + index + 1}`,
          at: stamp(alert.at),
          kind: alert.kind,
          subject: alert.subject,
          body: alert.body,
          priority: alert.priority,
          ticket: alert.ticket,
          run,
          iteration: alert.iteration,
          plugins: [],
        })}\n`,
    )
    .join("");
}
