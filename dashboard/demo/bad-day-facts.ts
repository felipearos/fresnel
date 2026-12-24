/**
 * The demo's bad-day project (#103), `legacy-portal`, as RAW FACTS: the replay
 * of `bad-day.ts` turned into the shapes the live dashboard's CLIs produce — a
 * `RuntimeSnapshot`, each loop's control read, its command history and its
 * checkout — exactly as `tinyFacts` (world.ts) and `crewFacts` (crew.ts) do for
 * the other projects. The live pure functions build every view from these.
 *
 * Browser-safe: it imports only `../contracts`, erased types and the demo's own
 * pure modules, and never reads a clock or `Math.random`. Every simulated time
 * is stamped with `stamperOf(elapsed, nowMs)`, so ages read in simulated time.
 */
import {
  PHASES,
  type CheckoutReport,
  type FrontierView,
  type IssueHistoryView,
  type JournalEntryView,
  type LeaseView,
  type LoopStatus,
  type ProjectSetupView,
  type ProjectSleepView,
  type ProjectView,
  type PullStatusView,
  type RuntimeLoop,
  type RuntimeSnapshot,
} from "../contracts";
import type { ControlStatusRead, ControlStatusView, RecordedCommand } from "../control-adapter";
import type { RawCommandFile, RawHistory } from "../records";
import {
  BAD_DAY_ID,
  BAD_DAY_LOOPS,
  MAIN_RED_SINCE,
  replayBadDay,
  type BadDayReplay,
  type CommandAnswer,
  type DemoCommand,
  type LoopState,
  type MergedTicket,
} from "./bad-day";
import {
  HISTORY_LIMIT,
  HOST,
  HOUR,
  JOURNAL_WINDOW,
  LEASE_MS,
  MINUTE,
  NAME_EPOCH_MS,
  PHASE_LABELS,
  PHASE_MS,
  journalName,
  notificationText,
  orchestratorActor,
  runningLoop,
  stamperOf,
  type DemoAlert,
} from "./sim";
import type { DemoProjectFacts } from "./world";

export interface BadDayFacts {
  facts: DemoProjectFacts;
  /** Each roster loop's raw operator history, as `records.ts`'s `historyView` reads it. */
  history: Record<string, RawHistory>;
  /** Each roster loop's checkout, as `GET /api/loops/<loop>/checkout` answers. */
  checkouts: Record<string, CheckoutReport>;
  /** The replay's answers, passed through. */
  answers: CommandAnswer[];
}

const BASE_BRANCH = "main";
const REPO_URL = `https://github.com/example-org/${BAD_DAY_ID}`;
const DAY_MS = 24 * HOUR;
/** How many merged PRs the frontier's PR read carries, like a bounded `gh pr list`. */
const PR_LIMIT = 200;
/** How many alerts each loop's feed keeps (#102). */
const FEED_KEEP = 200;
/** The red main's failing test. Fictional by house rule 5. */
const RED_TEST = "e2e/bookings.spec.ts > books a slot";
/** ci-doctor build numbers start here: the last green main build. */
const FIRST_BUILD = 4100;
/** How long a main build runs before it reports. */
const MAIN_BUILD_MS = 10 * MINUTE;
/** How many of the regression's builds its case keeps as evidence. */
const EVIDENCE_KEPT = 5;

const worktreeOf = (loop: string): string => `/home/demo/worktrees/${loop}-loop`;
const commitOf = (number: number): string => ((Math.imul(number, 2_654_435_761) >>> 0).toString(16).padStart(8, "0") + "badd4y").repeat(3).slice(0, 40);

/** The record's outcomes a `RecordedCommand` may carry; anything else is not recorded. */
const RECORDED_OUTCOMES: readonly RecordedCommand["outcome"][] = ["applied", "refused", "replayed", "needs-reconfirmation", "not-for-this-loop"];
const isRecordedOutcome = (outcome: string): outcome is RecordedCommand["outcome"] =>
  (RECORDED_OUTCOMES as readonly string[]).includes(outcome);

/** What the supervisor reports a stopped loop as, by how it stopped. */
const STOPPED_STATUS: Record<NonNullable<LoopState["stop"]>["kind"], LoopStatus> = {
  failed: "failed",
  blocked: "blocked",
  completed: "completed",
  interrupted: "interrupted",
};

/** `legacy-portal`'s facts at real time `nowMs`, `elapsed` simulated ms into a world of `seed`, with `commands` applied. */
export function badDayFacts(seed: number, elapsed: number, commands: readonly DemoCommand[], nowMs: number): BadDayFacts {
  const replay = replayBadDay(seed, elapsed, commands);
  const until = replay.elapsed;
  const stamp = stamperOf(until, nowMs);
  const now = stamp(until);

  const journal = journalOf(replay, stamp);
  const loops = replay.loops.map((loop) => runtimeOf(loop, replay, journal, stamp, now));

  const leases: LeaseView[] = replay.loops.flatMap((loop) => {
    const alive = loop.supervisor === "alive";
    // A dead loop's heartbeat stopped when it did, so its lease reads expired a lease-length later.
    const lastBeat = loop.stop?.at ?? loop.lastEventAt;
    const held: LeaseView[] =
      loop.ticket === null
        ? []
        : [
            {
              issue: loop.ticket.issue,
              run: loop.ticket.run,
              loop: loop.name,
              owner: `${loop.name}@${HOST}`,
              host: HOST,
              worktree: worktreeOf(loop.name),
              branch: loop.ticket.branch,
              claimedAt: stamp(loop.ticket.claimedAt),
              heartbeatAt: alive ? now : stamp(lastBeat),
              expiresAt: alive ? stamp(until + LEASE_MS) : stamp(lastBeat + LEASE_MS),
            },
          ];
    const stale: LeaseView[] = loop.staleLeases.map((lease) => ({
      issue: lease.issue,
      run: lease.run,
      loop: loop.name,
      owner: `${loop.name}@${HOST}`,
      host: HOST,
      worktree: worktreeOf(loop.name),
      branch: null,
      claimedAt: stamp(lease.claimedAt),
      heartbeatAt: stamp(lease.expiresAt - LEASE_MS),
      expiresAt: stamp(lease.expiresAt),
    }));
    return [...held, ...stale];
  });
  // The `<loop>-wip` label is still on a stale lease's issue: that is what keeps
  // its expired lease visible. A handoff carries `<loop>-blocked`, not a claim.
  const github = replay.loops.flatMap((loop) => [
    ...(loop.ticket === null ? [] : [{ issue: loop.ticket.issue, title: loop.ticket.title, loop: loop.name }]),
    ...loop.staleLeases.map((lease) => ({ issue: lease.issue, title: lease.title, loop: loop.name })),
  ]);

  const snapshot: RuntimeSnapshot = {
    roster: BAD_DAY_LOOPS.map((name) => ({ name, role: "coder" as const })),
    loops,
    reconciliation: { orphaned: [], prunable: [] },
    claims: { leases, github },
    frontier: { readAt: now, view: frontierView(replay), problem: null, prs: pullsOf(replay, stamp) },
    tracker: { kind: "github", prefix: "#", link: `${REPO_URL}/issues/{n}` },
    plugins: [],
  };

  const controls: Record<string, ControlStatusRead> = {};
  const history: Record<string, RawHistory> = {};
  const checkouts: Record<string, CheckoutReport> = {};
  const notifications: Record<string, string> = {};
  const firstAnswers = new Map<string, CommandAnswer>();
  for (const answer of replay.answers) if (!firstAnswers.has(answer.key)) firstAnswers.set(answer.key, answer);
  const start = replayBadDay(seed, 0, []);
  for (const loop of replay.loops) {
    controls[loop.name] = { kind: "record", record: controlRecordOf(loop, stamp) };
    history[loop.name] = historyOf(loop, commands, firstAnswers, stamp);
    checkouts[loop.name] = {
      worktree: worktreeOf(loop.name),
      branch: loop.ticket?.branch ?? null,
      readable: true,
      dirty: false,
      changes: [],
      claims: [
        ...(loop.ticket === null ? [] : [{ issue: loop.ticket.issue, run: loop.ticket.run, loop: loop.name, branch: loop.ticket.branch }]),
        ...loop.staleLeases.map((lease) => ({ issue: lease.issue, run: lease.run, loop: loop.name, branch: null })),
      ],
      midTicket: loop.ticket !== null,
      unpushed: [],
    };
    notifications[loop.name] = notificationText(loop.run, alertsOf(loop, replay, start, until), stamp, FEED_KEEP);
  }

  const project: ProjectView = { id: BAD_DAY_ID, path: `/home/demo/${BAD_DAY_ID}`, addedAt: stamp(-30 * DAY_MS), source: "local" };
  const setup: ProjectSetupView = { project: BAD_DAY_ID, status: "ready", baseBranch: BASE_BRANCH, pr: null };
  const sleep: ProjectSleepView = { asleep: false, since: null, why: null, by: null, until: null, problem: null };
  return {
    facts: { project, snapshot, controls, setup, sleep, ciStore: ciStoreOf(until, stamp, nowMs), notifications, sentinel: null, reviewer: null },
    history,
    checkouts,
    answers: replay.answers,
  };
}

/** The project's journal: the newest merges of every loop, plus a blocked entry per handoff. */
function journalOf(replay: BadDayReplay, stamp: (simMs: number) => string): JournalEntryView[] {
  const entries = [
    ...replay.handoffs.map((handoff) => ({ simAt: handoff.at, issue: handoff.issue, loop: handoff.loop, title: handoff.title, outcome: "blocked" })),
    ...replay.merged.map((ticket) => ({ simAt: ticket.mergedAt, issue: ticket.issue, loop: ticket.loop, title: ticket.title, outcome: "merged" })),
  ].sort((left, right) => left.simAt - right.simAt);
  // Named from simulated time on a fixed epoch, not the drifting stamp, so a file keeps its name.
  return entries.slice(-JOURNAL_WINDOW).map((entry) => ({
    name: journalName(NAME_EPOCH_MS + entry.simAt, entry.issue),
    at: stamp(entry.simAt),
    issue: entry.issue,
    loop: entry.loop,
    title: entry.title,
    outcome: entry.outcome,
  }));
}

/** One loop as the live adapter reads it: built as a running loop, then set to what it really is. */
function runtimeOf(
  loop: LoopState,
  replay: BadDayReplay,
  journal: JournalEntryView[],
  stamp: (simMs: number) => string,
  now: string,
): RuntimeLoop {
  const ticket = loop.ticket;
  const alive = loop.supervisor === "alive";
  const held = alive && loop.hold !== null;
  const working = alive && !held && ticket !== null;
  const merged = replay.merged.filter((entry) => entry.loop === loop.name);
  const inFinish = ticket !== null && ticket.phase === "finish" && ticket.nextPhase === null && ticket.pr !== null;

  const past: IssueHistoryView[] = [
    ...replay.handoffs
      .filter((handoff) => handoff.loop === loop.name)
      .map((handoff): IssueHistoryView & { simAt: number } => ({
        issue: handoff.issue,
        state: "handoff",
        pr: handoff.pr,
        draft: false,
        title: handoff.title,
        detail: handoff.reason,
        block: "other",
        at: stamp(handoff.at),
        simAt: handoff.at,
      })),
    ...merged.map((entry): IssueHistoryView & { simAt: number } => ({
      issue: entry.issue,
      state: "merged",
      pr: entry.pr,
      draft: false,
      title: entry.title,
      detail: null,
      block: null,
      at: stamp(entry.mergedAt),
      simAt: entry.mergedAt,
    })),
  ]
    .sort((left, right) => right.simAt - left.simAt)
    .map(({ simAt: _simAt, ...entry }) => entry);
  const issues: IssueHistoryView[] = [
    ...(ticket === null
      ? []
      : [
          {
            issue: ticket.issue,
            state: inFinish ? ("pr" as const) : ("active" as const),
            pr: inFinish ? ticket.pr : null,
            draft: false,
            title: ticket.title,
            detail: inFinish ? "waiting on CI" : null,
            block: null,
            at: stamp(inFinish ? ticket.phaseStartedAt : ticket.claimedAt),
          },
        ]),
    ...past,
  ].slice(0, HISTORY_LIMIT);

  const hold = loop.hold;
  const lastEvent =
    held && hold !== null
      ? { name: "held", at: stamp(hold.since), detail: hold.gate === null ? "paused" : `decision gate ${hold.gate}` }
      : { name: loop.lastEventName, at: stamp(loop.lastEventAt), ...(loop.lastEventDetail === "" ? {} : { detail: loop.lastEventDetail }) };
  const phase = ticket?.phase ?? null;
  const lastMerge = merged.at(-1);

  const base = runningLoop({
    name: loop.name,
    run: loop.run,
    worktree: worktreeOf(loop.name),
    repoUrl: REPO_URL,
    now,
    branch: ticket?.branch ?? null,
    stage: held ? "paused" : ticket === null ? "gate" : "iteration",
    iteration: { index: loop.iteration, max: null },
    lastEvent,
    phase,
    lastIterationEndAt: lastMerge === undefined ? null : stamp(lastMerge.mergedAt),
    issue: ticket?.issue ?? null,
    history: issues,
    actors:
      working && ticket !== null
        ? [
            orchestratorActor({
              invocation: `inv-${ticket.issue}`,
              startedAt: stamp(ticket.claimedAt),
              lastAction: inFinish ? "waiting on CI" : `${PHASE_LABELS[ticket.phase].toLowerCase()} #${ticket.issue}`,
              now,
            }),
          ]
        : [],
    step: working && ticket !== null ? { stage: "orchestrator", action: PHASE_LABELS[ticket.phase] } : null,
    phaseView:
      phase === null
        ? { index: 0, total: PHASES.length, label: "Waiting" }
        : { index: PHASES.indexOf(phase) + 1, total: PHASES.length, label: PHASE_LABELS[phase] },
    journal,
    triage: null,
  });

  if (alive) {
    if (!held) return base;
    return { ...base, loopStatus: "blocked", presence: { ...base.presence!, status: "blocked" } };
  }

  // Dead: the heartbeat stopped when the loop did, so the aggregate reads the supervisor gone.
  // A stop still "pending" belongs to a live loop, so a dead one's stop is always confirmed.
  const stop = loop.stop;
  const loopStatus: LoopStatus = stop === null ? "idle" : STOPPED_STATUS[stop.kind];
  return {
    ...base,
    loopStatus,
    supervisor: "dead",
    state: {
      ...base.state!,
      stage: "stopped",
      heartbeat: stamp(stop?.at ?? loop.lastEventAt),
      stopReason:
        stop === null
          ? null
          : { kind: stop.kind, why: stop.why, at: stamp(stop.at), self: false, ...(stop.kind === "interrupted" ? { signal: "SIGTERM" } : {}) },
    },
    presence: { ...base.presence!, status: loopStatus, supervisor: "dead" },
  };
}

/** The loop's control record, as `controls status --json` prints it. */
function controlRecordOf(loop: LoopState, stamp: (simMs: number) => string): ControlStatusView {
  const hold = loop.hold;
  const stop = loop.stop;
  const prefix = hold?.gate === null || hold === null ? null : `decision gate ${hold.gate}: `;
  return {
    ralphRun: loop.run,
    loop: loop.name,
    hold:
      hold === null
        ? null
        : {
            kind: hold.kind,
            why: hold.why,
            since: stamp(hold.since),
            gate: hold.gate,
            ...(hold.phase === undefined ? {} : { phase: hold.phase }),
            ...(hold.after === undefined ? {} : { after: hold.after }),
          },
    gates: loop.gates.map((gate) => ({ phase: gate.phase, since: stamp(gate.since), why: gate.why })),
    stop:
      stop === null
        ? null
        : {
            kind: stop.kind,
            confirmation: stop.confirmation,
            why: stop.why,
            at: stamp(stop.at),
            key: stop.key,
            iteration: stop.iteration,
            issue: stop.issue,
            ...(stop.phase === undefined ? {} : { phase: stop.phase }),
          },
    applied: loop.applied.flatMap((entry) =>
      isRecordedOutcome(entry.outcome) ? [{ key: entry.key, command: entry.command, outcome: entry.outcome, at: stamp(entry.at), why: entry.why }] : [],
    ),
    deferrals: [],
    degraded: null,
    gateQuestion: hold?.kind === "approval" && prefix !== null && hold.why.startsWith(prefix) ? hold.why.slice(prefix.length) : null,
    givenUp: [],
  };
}

/**
 * The loop's raw operator history: a settled command file per command the
 * replay answered (stop-now aside), and the Stop now audit for each stop-now,
 * whose signal and outcome lines share the command's key so they fold into one.
 */
function historyOf(
  loop: LoopState,
  commands: readonly DemoCommand[],
  firstAnswers: ReadonlyMap<string, CommandAnswer>,
  stamp: (simMs: number) => string,
): RawHistory {
  const files: RawCommandFile[] = [];
  const signals: string[] = [];
  const seen = new Set<string>();
  for (const command of commands) {
    if (command.loop !== loop.name || seen.has(command.key)) continue;
    const answer = firstAnswers.get(command.key);
    // Not issued yet by `elapsed`: the loop has no record of it.
    if (answer === undefined) continue;
    seen.add(command.key);
    const at = stamp(answer.at);
    if (command.action === "stop-now") {
      signals.push(JSON.stringify({ id: command.key, at, event: "signal", signal: "SIGTERM", run: loop.run, reason: command.why, via: null }));
      signals.push(JSON.stringify({ id: command.key, at, event: "outcome", outcome: answer.outcome, detail: answer.why, checks: [] }));
      continue;
    }
    files.push({
      stem: command.key,
      pending: false,
      modifiedAt: at,
      command: {
        state: "read",
        text: JSON.stringify({ command: command.action, id: command.key, issuedAt: at, why: command.why, run: loop.run, issue: command.issue }),
      },
      outcome: { state: "read", text: JSON.stringify({ outcome: answer.outcome, why: answer.why, at, key: command.key }) },
    });
  }
  return {
    commands: { state: "read", files },
    signals: { state: "read", text: signals.map((line) => `${line}\n`).join("") },
    repairs: { state: "read", text: "" },
    runs: { state: "missing" },
  };
}

/** The loop's alerts up to `until`: the red main, its handoffs, its failure at the start, and its PRs. */
function alertsOf(loop: LoopState, replay: BadDayReplay, start: BadDayReplay, until: number): DemoAlert[] {
  const alerts: DemoAlert[] = [];
  // rex, first in the roster, is the one that saw main go red.
  if (loop.name === BAD_DAY_LOOPS[0]) {
    alerts.push({
      at: MAIN_RED_SINCE + 10 * MINUTE,
      kind: "shared-blocker",
      subject: `main red: ${RED_TEST}`,
      body: `${BASE_BRANCH} has failed ${RED_TEST} on every build since it went red; every PR inherits it.`,
      priority: "high",
      ticket: null,
      iteration: 0,
    });
  }
  for (const handoff of replay.handoffs.filter((entry) => entry.loop === loop.name)) {
    alerts.push({ at: handoff.at, kind: "ticket-blocked", subject: `#${handoff.issue} needs a person`, body: handoff.reason, priority: "high", ticket: handoff.issue, iteration: 0 });
  }
  // The failure the day began with, from the starting world, so a later retry never takes it back out of the feed.
  const failed = start.loops.find((entry) => entry.name === loop.name)?.stop;
  if (failed?.kind === "failed") {
    alerts.push({ at: failed.at, kind: "loop-failed", subject: `${loop.name} stopped: failed`, body: failed.why, priority: "high", ticket: failed.issue, iteration: failed.iteration ?? 0 });
  }
  for (const ticket of replay.merged.filter((entry) => entry.loop === loop.name)) alerts.push(...prAlerts(ticket));
  return alerts.filter((alert) => alert.at <= until);
}

function prAlerts(ticket: MergedTicket): DemoAlert[] {
  // The PR opens as finish starts; the merge ends finish, a nominal finish earlier at the latest.
  const openedAt = Math.max(ticket.claimedAt, ticket.mergedAt - PHASE_MS.finish);
  return [
    { at: openedAt, kind: "pr-opened", subject: `PR #${ticket.pr} opened`, body: `PR #${ticket.pr} for #${ticket.issue}: ${ticket.title}`, priority: "normal", ticket: ticket.issue, iteration: ticket.iteration },
    { at: ticket.mergedAt, kind: "pr-merged", subject: `PR #${ticket.pr} merged`, body: `PR #${ticket.pr} for #${ticket.issue} landed on ${BASE_BRANCH}.`, priority: "normal", ticket: ticket.issue, iteration: ticket.iteration },
  ];
}

/** Where each ticket's PR stands: the one waiting on CI, each handoff's red one, and the merged ones. */
function pullsOf(replay: BadDayReplay, stamp: (simMs: number) => string): PullStatusView[] {
  return [
    ...replay.loops.flatMap((loop) =>
      loop.ticket !== null && loop.ticket.phase === "finish" && loop.ticket.pr !== null
        ? [{ issue: loop.ticket.issue, pr: loop.ticket.pr, state: "testing" as const, draft: false, mergedAt: null }]
        : [],
    ),
    ...replay.handoffs.map((handoff) => ({ issue: handoff.issue, pr: handoff.pr, state: "failing" as const, draft: false, mergedAt: null })),
    ...replay.merged
      .slice(-PR_LIMIT)
      .map((ticket) => ({ issue: ticket.issue, pr: ticket.pr, state: "merged" as const, draft: false, mergedAt: stamp(ticket.mergedAt) })),
  ];
}

/** The backlog as `frontier/next-tasks.ts` would draw it: ready, the claims in flight (stale ones too), the handoffs stuck. */
function frontierView(replay: BadDayReplay): FrontierView {
  const inFlight = replay.loops.flatMap((loop) => [
    ...(loop.ticket === null ? [] : [{ number: loop.ticket.issue, title: loop.ticket.title, loop: loop.name, claim: `${loop.name}-wip`, queued: false }]),
    ...loop.staleLeases.map((lease) => ({ number: lease.issue, title: lease.title, loop: loop.name, claim: `${loop.name}-wip`, queued: false })),
  ]);
  const ready = replay.ready.map((ticket) => ({ number: ticket.issue, title: ticket.title }));
  return {
    ready: ready.map((ticket) => ({ spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket, frees: 0, stuck: null }] })),
    occupied: [],
    specs: [],
    inFlight,
    blocked: [],
    gates: [],
    stuck: replay.handoffs.map((handoff) => ({ number: handoff.issue, title: handoff.title, label: handoff.label })),
    tree: [
      ...inFlight.map((ticket) => ({ number: ticket.number, title: ticket.title, state: "in-flight" as const, detail: ticket.claim, stuck: null })),
      ...ready.map((ticket) => ({ ...ticket, state: "ready" as const, detail: null, stuck: null })),
      ...replay.merged.slice(-3).map((ticket) => ({ number: ticket.issue, title: ticket.title, state: "done" as const, detail: null, stuck: null })),
      ...replay.handoffs.map((handoff) => ({ number: handoff.issue, title: handoff.title, state: "blocked" as const, detail: null, stuck: handoff.label })),
    ].map((node) => ({
      spec: null,
      under: null,
      subSpecs: [],
      total: 1,
      complete: false,
      specStillOpen: false,
      roots: [{ ...node, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [] }],
    })),
    stuckReasons: replay.handoffs.map((handoff) => ({
      number: handoff.issue,
      title: handoff.title,
      kind: "other" as const,
      reason: handoff.reason,
      pr: handoff.pr,
      migration: null,
      at: null,
      park: null,
    })),
    untriaged: [],
    triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
    human: [],
    dropped: [],
  };
}

/**
 * The ci-doctor's raw store, shaped as `crew.ts`'s `ciStoreOf` writes it: a
 * green main build, then a red one at `MAIN_RED_SINCE` and every hour since,
 * all failing one test. Nothing turns it green, so `foldCiHealth` reads main
 * red since the first red build, on the newest.
 */
function ciStoreOf(elapsed: number, stamp: (simMs: number) => string, nowMs: number): unknown {
  const green = { number: FIRST_BUILD, startedAt: MAIN_RED_SINCE - 30 * MINUTE - MAIN_BUILD_MS, finishedAt: MAIN_RED_SINCE - 30 * MINUTE, passed: true };
  const reds: (typeof green)[] = [];
  for (let index = 0; MAIN_RED_SINCE + index * HOUR <= elapsed; index++) {
    const finishedAt = MAIN_RED_SINCE + index * HOUR;
    reds.push({ number: FIRST_BUILD + 1 + index, startedAt: finishedAt - MAIN_BUILD_MS, finishedAt, passed: false });
  }
  const recent = [green, ...reds].filter((spec) => spec.finishedAt > elapsed - 3 * DAY_MS);
  const builds = recent.map((spec) => ({
    number: spec.number,
    branch: BASE_BRANCH,
    commit: commitOf(spec.number),
    state: spec.passed ? "passed" : "failed",
    source: "push",
    createdAt: stamp(spec.startedAt),
    startedAt: stamp(spec.startedAt),
    finishedAt: stamp(spec.finishedAt),
    pr: null,
    prs: [],
    steps: { test: spec.passed ? "passed" : "failed" },
    tree: null,
    parent: null,
    sincePrevious: null,
    changedFiles: null,
    branchPaths: null,
  }));
  const newest = reds.at(-1)!;
  const evidence = reds.slice(-EVIDENCE_KEPT).map((spec) => ({ build: spec.number, branch: BASE_BRANCH, commit: commitOf(spec.number), kind: "test", line: `FAIL ${RED_TEST}` }));
  return {
    version: 1,
    cursor: stamp(elapsed),
    jobsSeen: {},
    failures: [],
    builds,
    cases: {
      [`regression:${RED_TEST}`]: {
        kind: "regression",
        state: "fixing",
        evidence,
        cost72h: { redBuilds: 0, mainReds: reds.filter((spec) => spec.finishedAt > elapsed - 3 * DAY_MS).length, dequeues: 0 },
        issue: null,
        pr: null,
        fixAttempts: 1,
        unparks: {},
      },
    },
    main: { state: "red", since: stamp(MAIN_RED_SINCE), build: newest.number },
    leases: {},
    retries: { day: new Date(nowMs).toISOString().slice(0, 10), count: 0, byCase: {} }, // time-format: utc-day key — the retry ledger's UTC day key
    reverts: {},
    metrics: {},
    backfill: null,
  };
}
