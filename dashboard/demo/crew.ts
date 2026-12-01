/**
 * The demo's second project (#101): `acme-shop`, a fictional web shop worked
 * by the whole crew — a coder, a pr-medic, a ci-doctor, a triager, a sentinel
 * and a verifier — simulated from the seed beside `tiny-cli` (`world.ts`).
 *
 * Like `world.ts` it answers with RAW facts in the live CLIs' shapes, never
 * views. The world is replayed from t=0 on every call by a forward event
 * simulation that stops at `elapsed`: an event is handled only once its time
 * has come, and every random number is drawn from a stream of its own per
 * entity kind and index (`streamOf`), so no draw depends on how far the world
 * has run — one big step and many small ones land on the same facts.
 *
 * Browser-safe: it imports only `../contracts`, erased types and `./sim`.
 */
import {
  PHASES,
  SENTINEL_RULE_DEFAULTS,
  type FollowingWatchView,
  type FrontierView,
  type IssueHistoryView,
  type JournalEntryView,
  type Phase,
  type PullState,
  type PullStatusView,
  type RosterLoop,
  type RuntimeLoop,
  type RuntimeSnapshot,
  type SentinelIssueRow,
  type SentinelRules,
} from "../contracts";
import type { DemoProjectFacts } from "./world";
import {
  HISTORY_LIMIT,
  HOST,
  HOUR,
  IDLE_MS,
  JOURNAL_WINDOW,
  LEASE_MS,
  MINUTE,
  NAME_EPOCH_MS,
  PHASE_LABELS,
  PHASE_MS,
  idleControls,
  jitter,
  journalName,
  notificationText,
  orchestratorActor,
  runningLoop,
  slugOf,
  stamperOf,
  streamOf,
  type DemoAlert,
} from "./sim";

const PROJECT_ID = "acme-shop";
const BASE_BRANCH = "main";
const REPO_URL = "https://github.com/example-org/acme-shop";
const DAY_MS = 24 * HOUR;

const ROSTER: readonly RosterLoop[] = [
  { name: "ralph", role: "coder" },
  { name: "medi", role: "pr-medic" },
  { name: "doc", role: "ci-doctor" },
  { name: "tria", role: "triager" },
  { name: "senti", role: "sentinel" },
  { name: "veri", role: "verifier" },
];
const CODER = "ralph";
const MEDIC = "medi";
const DOCTOR = "doc";
const TRIAGER = "tria";
const SENTINEL = "senti";
const VERIFIER = "veri";

const runOf = (loop: string): string => `run-${loop}-01`;
const worktreeOf = (loop: string): string => `/home/demo/worktrees/acme-shop/${loop}-loop`;

/** Issue numbers from here, user and sentinel filings sharing the counter; PRs and builds have their own. */
const FIRST_ISSUE = 1001;
const FIRST_PR = 2001;
const FIRST_BUILD = 5001;
/** Filed before the demo began: so many triaged and ready, so many still untriaged. */
const INITIAL_READY = 6;
const INITIAL_UNTRIAGED = 2;
/** A user issue arrives with a claim only while fewer than this many are open (ready or untriaged). */
const OPEN_BACKLOG_CAP = 12;
/** The triager's cap per plan, as the dashboard's environment would read it. */
const TRIAGE_MAX_WRITES = 20;
/** The verifier's check-ins, in hours after the deploy; the last one judges. */
const CHECK_INS = [1, 4, 12] as const;
const DEPLOY_MS = 4 * MINUTE;
/** How long the verifier's presence reads busy at a check-in. */
const CHECK_IN_MS = 1 * MINUTE;
/** How long the sentinel takes from seeing an error to drafting, and to filing, the ticket. */
const DRAFT_MS = 2 * MINUTE;
const FILE_MS = 3 * MINUTE;
/** The sentinel's daily cap: above the ~36 sightings a simulated day brings. */
const SENTINEL_MAX_PER_DAY = 50;

/** The separate random streams, one per entity kind; each entity draws from its own index. */
const STREAM = { coder: 1, triage: 2, sentinel: 3, ci: 4, titles: 5 } as const;

/** Made-up work on a small web shop. Fictional by house rule 5: no real repo, person or company. */
const TITLES: readonly string[] = [
  "Keep the cart when a shopper signs in at checkout",
  "Show the shipping cost before the payment step",
  "Search matches product names without accents",
  "Remember the last delivery address at checkout",
  "Add a 'sort by price' option to search results",
  "Show stock left when fewer than five remain",
  "Let a shopper remove a discount code from the cart",
  "Email a receipt once an order is paid",
  "Page the order history past 50 orders",
  "Warn when a cart item went out of stock",
  "Keep search filters when going back from a product",
  "Round tax per line, not per order, at checkout",
  "Add a wish list button to product pages",
  "Show the delivery estimate on the cart page",
  "Accept postcodes with a space in checkout",
  "Lazy-load product images on the search page",
];

/** Fictional production errors the sentinel sees in the shop's error reporter. */
const ERRORS: readonly string[] = [
  "TypeError in checkout: cannot read 'total' of undefined",
  "Cart badge shows a negative count after a refund",
  "Search API times out on an empty query",
  "Payment callback retried after the order was paid",
  "Product page 500s when a variant has no price",
  "Order history crashes on an order with no items",
];

/** The fictional tests a red build names: what a flake or a regression on main is about. */
const TESTS: readonly string[] = [
  "web/checkout.test.ts > applies the discount once",
  "web/cart.test.ts > merges a guest cart on sign-in",
  "api/search.test.ts > ranks exact matches first",
];

/** User issue `index`'s title: shuffled cycles of the pool, each cycle shuffled from the seed. */
function titleOf(seed: number, index: number): string {
  const cycle = Math.floor(index / TITLES.length);
  const random = streamOf(seed, STREAM.titles, cycle);
  const order = TITLES.map((_, position) => position);
  for (let position = order.length - 1; position > 0; position--) {
    const other = Math.floor(random() * (position + 1));
    [order[position], order[other]] = [order[other]!, order[position]!];
  }
  return TITLES[order[index % TITLES.length]!]!;
}

interface Issue {
  number: number;
  title: string;
  filedAt: number;
  /** When it became ready; null while untriaged. A triage unit sets it to the unit's end. */
  readyAt: number | null;
  claimed: boolean;
}

interface TriageUnit {
  issue: Issue;
  startAt: number;
  endAt: number;
}

interface Ticket {
  index: number;
  issue: Issue;
  pr: number;
  claimAt: number;
  phaseAt: Record<Phase, number>;
  /** The PR opens as the finish phase starts. */
  prOpenAt: number;
  red: boolean;
  /** On the red path: when CI fails, and when the medic picks it up and pushes its fix. */
  failAt: number;
  mediStartAt: number;
  mediEndAt: number;
  greenAt: number;
  mergeAt: number;
  /** The test a red PR run names. */
  test: string;
}

interface Sighting {
  index: number;
  observedAt: number;
  title: string;
  events: number;
  users: number;
  /** The ticket it filed, once its filing time has come. */
  issue: Issue | null;
}

interface Incident {
  index: number;
  mergeAt: number;
  redAt: number;
  fixAt: number;
  test: string;
}

/** Ticket `index`'s draws, all of them up front and in a fixed order, whichever path it takes. */
function ticketDraws(seed: number, index: number) {
  const random = streamOf(seed, STREAM.coder, index);
  const idle = jitter(IDLE_MS, random);
  const durations = PHASES.map((phase) => jitter(PHASE_MS[phase], random));
  const redDraw = random();
  return {
    idle,
    durations,
    // The first ticket always goes red, so the medic shows early.
    red: index === 0 || redDraw < 1 / 3,
    greenTesting: jitter(4 * MINUTE, random),
    redTesting: jitter(3 * MINUTE, random),
    mediDelay: jitter(1 * MINUTE, random),
    mediWork: jitter(4 * MINUTE, random),
    retest: jitter(3 * MINUTE, random),
    green: jitter(1 * MINUTE, random),
    test: TESTS[Math.floor(random() * TESTS.length)]!,
  };
}

interface Simulation {
  issues: Issue[];
  units: TriageUnit[];
  tickets: Ticket[];
  sightings: Sighting[];
  incidents: Incident[];
}

/** Replays the project from t=0 to `elapsed`: every event whose time has come, in time order. */
function simulate(seed: number, elapsed: number): Simulation {
  const issues: Issue[] = [];
  let userIssues = 0;
  const file = (at: number, title: string, readyAt: number | null): Issue => {
    const issue: Issue = { number: FIRST_ISSUE + issues.length, title, filedAt: at, readyAt, claimed: false };
    issues.push(issue);
    return issue;
  };
  const fileUser = (at: number, ready: boolean): Issue => file(at, titleOf(seed, userIssues++), ready ? at : null);

  // Filed before t=0, oldest first: the ready ones, then the untriaged.
  const initial = INITIAL_READY + INITIAL_UNTRIAGED;
  for (let index = 0; index < initial; index++) fileUser(-(initial - index) * 90 * MINUTE, index < INITIAL_READY);
  const untriaged: Issue[] = issues.filter((issue) => issue.readyAt === null);

  // The sentinel's sightings do not depend on anything else, so they are known up front.
  const sightings: Sighting[] = [];
  for (let index = 0, at = 0; ; index++) {
    const random = streamOf(seed, STREAM.sentinel, index);
    at += jitter(index === 0 ? 12 * MINUTE : 40 * MINUTE, random);
    if (at > elapsed) break;
    sightings.push({
      index,
      observedAt: at,
      title: ERRORS[Math.floor(random() * ERRORS.length)]!,
      events: 10 + Math.floor(random() * 90),
      users: 2 + Math.floor(random() * 20),
      issue: null,
    });
  }

  const units: TriageUnit[] = [];
  const tickets: Ticket[] = [];
  let triageFreeAt = 0;
  let coderFreeAt = 0;
  let draws = ticketDraws(seed, 0);
  let nextSighting = 0;

  for (;;) {
    const sentinelAt = nextSighting < sightings.length ? sightings[nextSighting]!.observedAt + FILE_MS : Infinity;
    let triageAt = Infinity;
    if (untriaged.length > 0) {
      const delay = jitter(1 * MINUTE, streamOf(seed, STREAM.triage, units.length));
      triageAt = Math.max(untriaged[0]!.filedAt, triageFreeAt) + delay;
    }
    // The coder wants a ticket an idle minute after its last merge, and waits at the gate until one is ready.
    let earliestReady = Infinity;
    for (const issue of issues) {
      if (!issue.claimed && issue.readyAt !== null && issue.readyAt < earliestReady) earliestReady = issue.readyAt;
    }
    const coderAt = Math.max(coderFreeAt + draws.idle, earliestReady);
    const at = Math.min(sentinelAt, triageAt, coderAt);
    if (!(at <= elapsed)) break;

    if (sentinelAt === at) {
      const sighting = sightings[nextSighting++]!;
      // The sentinel files a diagnosed ticket: ready as it lands.
      sighting.issue = file(at, `Production error: ${sighting.title}`, at);
    } else if (triageAt === at) {
      const random = streamOf(seed, STREAM.triage, units.length);
      random(); // the delay, drawn above
      const issue = untriaged.shift()!;
      const endAt = at + jitter(2 * MINUTE, random);
      issue.readyAt = endAt;
      units.push({ issue, startAt: at, endAt });
      triageFreeAt = endAt;
    } else {
      let pick: Issue | null = null;
      for (const issue of issues) {
        if (issue.claimed || issue.readyAt === null || issue.readyAt > at) continue;
        if (pick === null || issue.readyAt < pick.readyAt! || (issue.readyAt === pick.readyAt && issue.number < pick.number)) pick = issue;
      }
      pick!.claimed = true;
      const index = tickets.length;
      const phaseAt = {} as Record<Phase, number>;
      let cursor = at;
      PHASES.forEach((phase, position) => {
        phaseAt[phase] = cursor;
        // The finish phase lasts as long as the PR's CI, below.
        if (phase !== "finish") cursor += draws.durations[position]!;
      });
      const prOpenAt = phaseAt.finish;
      const failAt = prOpenAt + draws.redTesting;
      const mediStartAt = failAt + draws.mediDelay;
      const mediEndAt = mediStartAt + draws.mediWork;
      const greenAt = draws.red ? mediEndAt + draws.retest : prOpenAt + draws.greenTesting;
      const mergeAt = greenAt + draws.green;
      tickets.push({ index, issue: pick!, pr: FIRST_PR + index, claimAt: at, phaseAt, prOpenAt, red: draws.red, failAt, mediStartAt, mediEndAt, greenAt, mergeAt, test: draws.test });
      coderFreeAt = mergeAt;
      draws = ticketDraws(seed, index + 1);
      // A new user issue arrives with a claim while the open backlog is short,
      // so it never runs dry; the cap keeps the sentinel's filings on top of
      // it from growing the backlog without end over a long visit.
      if (issues.filter((issue) => !issue.claimed).length < OPEN_BACKLOG_CAP) untriaged.push(fileUser(at, false));
    }
  }

  // After a merge main goes red now and then: the third merge always, so it shows early.
  const incidents: Incident[] = [];
  tickets.forEach((ticket, index) => {
    if (ticket.mergeAt > elapsed) return;
    const random = streamOf(seed, STREAM.ci, index);
    const redDraw = random();
    const redAt = ticket.mergeAt + jitter(2 * MINUTE, random);
    const fixAt = redAt + jitter(10 * MINUTE, random);
    const test = TESTS[Math.floor(random() * TESTS.length)]!;
    if (index === 2 || redDraw < 1 / 4) incidents.push({ index: incidents.length, mergeAt: ticket.mergeAt, redAt, fixAt, test });
  });

  return { issues, units, tickets, sightings, incidents };
}

/** The PR's CI state at `at`, or null before it opens. */
function pullStateAt(ticket: Ticket, at: number): PullState | null {
  if (at < ticket.prOpenAt) return null;
  if (at >= ticket.mergeAt) return "merged";
  if (at >= ticket.greenAt) return "green";
  if (ticket.red && at >= ticket.failAt && at < ticket.mediEndAt) return "failing";
  return "testing";
}

const utcDay = (iso: string): string => iso.slice(0, 10);
/** When the verifier finishes a merge's check-in at `hours` after its deploy: the minute of work the loop shows, then its result. */
const checkInEnd = (ticket: Ticket, hours: number): number => ticket.mergeAt + DEPLOY_MS + hours * HOUR + CHECK_IN_MS;

/** The live Following view's order (`verifier/following.ts`): in progress first, soonest check-in on top; then finished, newest first. */
function compareWatches(a: FollowingWatchView, b: FollowingWatchView): number {
  if (a.state !== b.state) return a.state === "in-progress" ? -1 : 1;
  if (a.state === "in-progress") {
    const dueA = a.nextCheckIn?.dueAt ?? "\uffff";
    const dueB = b.nextCheckIn?.dueAt ?? "\uffff";
    if (dueA !== dueB) return dueA < dueB ? -1 : 1;
  } else if (a.openedAt !== b.openedAt) {
    return a.openedAt > b.openedAt ? -1 : 1;
  }
  return a.pr - b.pr;
}

const commitOf = (number: number): string => ((Math.imul(number, 2_654_435_761) >>> 0).toString(16).padStart(8, "0") + "c0ffee").repeat(3).slice(0, 40);

/** One raw build record of the ci-doctor's store, as `ci-doctor/store.ts`'s `BuildRecord` spells it. */
interface BuildSpec {
  startedAt: number;
  finishedAt: number;
  passed: boolean;
  branch: string;
  pr: number | null;
  /** The red PR run's flake test, or the main red's regression test. */
  test: string | null;
  incident: Incident | null;
}

/** The raw ci-health store (version 1) the ci-doctor `doc` keeps, as `foldCiHealth` reads it. */
function ciStoreOf(sim: Simulation, elapsed: number, stamp: (simMs: number) => string, nowMs: number): unknown {
  const specs: BuildSpec[] = [
    { startedAt: -30 * MINUTE, finishedAt: -20 * MINUTE, passed: true, branch: BASE_BRANCH, pr: null, test: null, incident: null },
  ];
  for (const ticket of sim.tickets) {
    const branch = `${CODER}/${ticket.issue.number}-${slugOf(ticket.issue.title)}`;
    if (ticket.red) {
      specs.push({ startedAt: ticket.prOpenAt, finishedAt: ticket.failAt, passed: false, branch, pr: ticket.pr, test: ticket.test, incident: null });
      specs.push({ startedAt: ticket.mediEndAt, finishedAt: ticket.greenAt, passed: true, branch, pr: ticket.pr, test: null, incident: null });
    } else {
      specs.push({ startedAt: ticket.prOpenAt, finishedAt: ticket.greenAt, passed: true, branch, pr: ticket.pr, test: null, incident: null });
    }
  }
  for (const ticket of sim.tickets) {
    if (ticket.mergeAt > elapsed) continue;
    const incident = sim.incidents.find((entry) => entry.mergeAt === ticket.mergeAt) ?? null;
    const finishedAt = incident?.redAt ?? ticket.mergeAt + 2 * MINUTE;
    specs.push({ startedAt: ticket.mergeAt, finishedAt, passed: incident === null, branch: BASE_BRANCH, pr: null, test: incident?.test ?? null, incident });
    if (incident !== null) {
      specs.push({ startedAt: incident.fixAt - 2 * MINUTE, finishedAt: incident.fixAt, passed: true, branch: BASE_BRANCH, pr: null, test: null, incident: null });
    }
  }
  // Numbered in start order among the builds started so far: a later build only ever starts later, so a number never moves.
  const started = specs.filter((spec) => spec.startedAt <= elapsed).sort((left, right) => left.startedAt - right.startedAt);
  const numbered = started.map((spec, position) => ({ ...spec, number: FIRST_BUILD + position }));
  const finished = numbered.filter((spec) => spec.finishedAt <= elapsed).sort((left, right) => left.finishedAt - right.finishedAt || left.number - right.number);

  const builds = finished
    .filter((spec) => spec.finishedAt > elapsed - 3 * DAY_MS)
    .map((spec) => ({
      number: spec.number,
      branch: spec.branch,
      commit: commitOf(spec.number),
      state: spec.passed ? "passed" : "failed",
      source: spec.pr === null ? "push" : "webhook",
      createdAt: stamp(spec.startedAt),
      startedAt: stamp(spec.startedAt),
      finishedAt: stamp(spec.finishedAt),
      pr: spec.pr,
      prs: spec.pr === null ? [] : [spec.pr],
      steps: { test: spec.passed ? "passed" : "failed" },
      tree: null,
      parent: null,
      sincePrevious: null,
      changedFiles: null,
      branchPaths: null,
    }));

  const cases: Record<string, Record<string, unknown>> = {};
  const leases: Record<string, unknown> = {};
  const metrics: Record<string, { knownFlakeReds: number; parkedOnFlake: number }> = {};
  let main = { state: "green", since: stamp(-20 * MINUTE), build: FIRST_BUILD };
  for (const spec of finished) {
    const evidence = { build: spec.number, branch: spec.branch, commit: commitOf(spec.number), kind: "test", line: `FAIL ${spec.test}` };
    const recent = spec.finishedAt > elapsed - 3 * DAY_MS;
    if (spec.branch !== BASE_BRANCH) {
      if (spec.passed) continue;
      // Every red PR run counts toward its test's flake case: a candidate at the first red, confirmed at the second.
      const key = `flake:${spec.test}`;
      const kase = (cases[key] ??= { kind: "flake", state: "candidate", evidence: [], cost72h: { redBuilds: 0, mainReds: 0, dequeues: 0 }, issue: null, pr: null, fixAttempts: 0, unparks: {} });
      (kase.evidence as unknown[]).push(evidence);
      if ((kase.evidence as unknown[]).length >= 2) kase.state = "confirmed";
      if (recent) (kase.cost72h as { redBuilds: number }).redBuilds += 1;
      const day = utcDay(stamp(spec.finishedAt));
      (metrics[day] ??= { knownFlakeReds: 0, parkedOnFlake: 0 }).knownFlakeReds += 1;
      continue;
    }
    if (spec.passed) {
      main = main.state === "green" ? { ...main, build: spec.number } : { state: "green", since: stamp(spec.finishedAt), build: spec.number };
      continue;
    }
    main = { state: "red", since: stamp(spec.finishedAt), build: spec.number };
    const incident = spec.incident!;
    const key = `regression:${incident.test}`;
    const fixed = incident.fixAt <= elapsed;
    const prior = cases[key];
    const cost = { redBuilds: 0, mainReds: (prior?.cost72h as { mainReds: number } | undefined)?.mainReds ?? 0, dequeues: 0 };
    if (recent) cost.mainReds += 1;
    cases[key] = {
      kind: "regression",
      state: fixed ? "fixed" : "fixing",
      evidence: [...((prior?.evidence as unknown[] | undefined) ?? []), evidence],
      cost72h: cost,
      issue: null,
      pr: null,
      fixAttempts: 1,
      unparks: {},
      ...(fixed ? { fixedAt: { build: spec.number + 1, at: stamp(incident.fixAt) } } : {}),
    };
    // The doctor holds the case under a lease while main is red; the lease goes with the fix.
    if (!fixed) leases[key] = { run: runOf(DOCTOR), loop: DOCTOR, pid: 4242, host: HOST, expiresAt: stamp(elapsed + LEASE_MS) };
    else delete leases[key];
  }

  return {
    version: 1,
    cursor: stamp(elapsed),
    jobsSeen: {},
    failures: [],
    builds,
    cases,
    main,
    leases,
    retries: { day: utcDay(new Date(nowMs).toISOString()), count: 0, byCase: {} },
    reverts: {},
    metrics,
    backfill: null,
  };
}

/** What one non-coder loop is doing at `elapsed`: busy with something, or idle at its gate. */
interface Work {
  /** Units started so far, the current one included. */
  started: number;
  current: { issue: number | null; startAt: number; lastAction: string } | null;
  /** When the last finished unit ended, if any did. */
  lastEndAt: number | null;
}

/** The crew project's facts at real time `nowMs`, `elapsed` simulated ms into a world of `seed`. */
export function crewFacts(seed: number, elapsed: number, nowMs: number): DemoProjectFacts {
  const stamp = stamperOf(elapsed, nowMs);
  const now = stamp(elapsed);
  const sim = simulate(seed, elapsed);
  const { tickets, units, sightings, incidents } = sim;
  const filed = sim.issues.filter((issue) => issue.filedAt <= elapsed);

  const lastTicket = tickets.at(-1);
  const active = lastTicket !== undefined && lastTicket.mergeAt > elapsed ? lastTicket : null;
  const merged = tickets.filter((ticket) => ticket.mergeAt <= elapsed);
  const phase: Phase | null =
    active === null ? null : ([...PHASES].reverse().find((name) => active.phaseAt[name] <= elapsed) ?? "select");
  const activeState = active === null ? null : pullStateAt(active, elapsed);
  const ciRed = activeState === "failing";

  /* ------------------------------------------------------------ journal */
  const entries: { at: number; issue: number; loop: string; title: string; outcome: string }[] = [
    ...merged.map((ticket) => ({ at: ticket.mergeAt, issue: ticket.issue.number, loop: CODER, title: ticket.issue.title, outcome: "merged" })),
    ...units
      .filter((unit) => unit.endAt <= elapsed)
      .map((unit) => ({ at: unit.endAt, issue: unit.issue.number, loop: TRIAGER, title: unit.issue.title, outcome: "routed (1 ticket)" })),
    ...sightings
      .filter((sighting) => sighting.issue !== null)
      .map((sighting) => ({ at: sighting.issue!.filedAt, issue: sighting.issue!.number, loop: SENTINEL, title: sighting.issue!.title, outcome: "filed" })),
    ...merged
      .filter((ticket) => checkInEnd(ticket, CHECK_INS.at(-1)!) <= elapsed)
      .map((ticket) => ({ at: checkInEnd(ticket, CHECK_INS.at(-1)!), issue: ticket.issue.number, loop: VERIFIER, title: ticket.issue.title, outcome: "verified" })),
  ];
  const journal: JournalEntryView[] = entries
    .sort((left, right) => left.at - right.at || (left.loop < right.loop ? -1 : left.loop > right.loop ? 1 : 0))
    .slice(-JOURNAL_WINDOW)
    .map((entry) => ({
      name: journalName(NAME_EPOCH_MS + entry.at, entry.issue),
      at: stamp(entry.at),
      issue: entry.issue,
      loop: entry.loop,
      title: entry.title,
      outcome: entry.outcome,
    }));

  /* -------------------------------------------------------------- coder */
  const coderDetail = ciRed ? `CI is red on PR #${active!.pr}; the pr-medic ${MEDIC} has it` : "waiting on CI";
  const coderHistory: IssueHistoryView[] = [
    ...(active === null
      ? []
      : [
          {
            issue: active.issue.number,
            state: phase === "finish" ? ("pr" as const) : ("active" as const),
            pr: phase === "finish" ? active.pr : null,
            draft: false,
            title: active.issue.title,
            detail: phase === "finish" ? coderDetail : null,
            block: null,
            at: stamp(phase === "finish" ? active.prOpenAt : active.claimAt),
          },
        ]),
    ...merged
      .slice(-HISTORY_LIMIT)
      .reverse()
      .map((ticket): IssueHistoryView => ({
        issue: ticket.issue.number,
        state: "merged",
        pr: ticket.pr,
        draft: false,
        title: ticket.issue.title,
        detail: null,
        block: null,
        at: stamp(ticket.mergeAt),
      })),
  ].slice(0, HISTORY_LIMIT);
  const coderEvent =
    active === null
      ? lastTicket === undefined
        ? { name: "loop.started", at: stamp(0) }
        : { name: "pr.merged", at: stamp(lastTicket.mergeAt), detail: `PR #${lastTicket.pr}` }
      : phase === "finish"
        ? { name: "pr.opened", at: stamp(active.prOpenAt), detail: `PR #${active.pr}` }
        : { name: "phase.started", at: stamp(active.phaseAt[phase!]), detail: phase! };
  const coderBranch = active === null ? null : `${CODER}/${active.issue.number}-${slugOf(active.issue.title)}`;
  const coder = runningLoop({
    name: CODER,
    run: runOf(CODER),
    worktree: worktreeOf(CODER),
    repoUrl: REPO_URL,
    now,
    branch: coderBranch,
    stage: active === null ? "gate" : "iteration",
    iteration: { index: tickets.length === 0 ? 1 : active === null ? tickets.length + 1 : tickets.length, max: null },
    lastEvent: coderEvent,
    phase,
    lastIterationEndAt: merged.length === 0 ? null : stamp(merged.at(-1)!.mergeAt),
    issue: active?.issue.number ?? null,
    history: coderHistory,
    actors:
      active === null
        ? []
        : [
            orchestratorActor({
              invocation: `inv-${active.issue.number}`,
              startedAt: stamp(active.claimAt),
              lastAction: phase === "finish" ? coderDetail : `${PHASE_LABELS[phase!].toLowerCase()} #${active.issue.number}`,
              now,
            }),
          ],
    step: active === null ? null : { stage: "orchestrator", action: PHASE_LABELS[phase!] },
    phaseView:
      phase === null
        ? { index: 0, total: PHASES.length, label: "Waiting" }
        : { index: PHASES.indexOf(phase) + 1, total: PHASES.length, label: PHASE_LABELS[phase] },
    journal,
    triage: null,
  });

  /* ------------------------------------------------------------- the crew */
  const medicFixes = tickets.filter((ticket) => ticket.red && ticket.mediStartAt <= elapsed);
  const medicWork: Work = workOf(
    medicFixes.map((ticket) => ({ startAt: ticket.mediStartAt, endAt: ticket.mediEndAt, issue: ticket.issue.number, lastAction: `fixing CI on PR #${ticket.pr}` })),
    elapsed,
  );
  const triageWork = workOf(
    units.map((unit) => ({ startAt: unit.startAt, endAt: unit.endAt, issue: unit.issue.number, lastAction: `triaging #${unit.issue.number}` })),
    elapsed,
  );
  const doctorWork = workOf(
    incidents
      .filter((incident) => incident.redAt <= elapsed)
      .map((incident) => ({ startAt: incident.redAt, endAt: incident.fixAt, issue: null, lastAction: `watching ${BASE_BRANCH}: holding regression:${incident.test}` })),
    elapsed,
  );
  const sentinelWork = workOf(
    sightings.map((sighting) => ({ startAt: sighting.observedAt, endAt: sighting.observedAt + FILE_MS, issue: null, lastAction: `drafting a ticket for "${sighting.title}"` })),
    elapsed,
  );
  const checkIns = merged
    .flatMap((ticket) =>
      CHECK_INS.map((hours) => {
        const at = ticket.mergeAt + DEPLOY_MS + hours * HOUR;
        return { startAt: at, endAt: at + CHECK_IN_MS, issue: ticket.issue.number, lastAction: `${hours}h check-in on PR #${ticket.pr}` };
      }),
    )
    .filter((checkIn) => checkIn.startAt <= elapsed)
    .sort((left, right) => left.startAt - right.startAt);
  const verifierWork = workOf(checkIns, elapsed);

  const crewLoop = (name: string, work: Work, triage: RuntimeLoop["triage"]): RuntimeLoop => {
    const current = work.current;
    const iteration = { index: Math.max(1, current === null ? work.started + 1 : work.started), max: null };
    return runningLoop({
      name,
      run: runOf(name),
      worktree: worktreeOf(name),
      repoUrl: REPO_URL,
      now,
      branch: null,
      stage: current === null ? "gate" : "iteration",
      iteration,
      lastEvent:
        current !== null
          ? { name: "iteration.started", at: stamp(current.startAt) }
          : work.lastEndAt !== null
            ? { name: "iteration.ended", at: stamp(work.lastEndAt) }
            : { name: "loop.started", at: stamp(0) },
      phase: null,
      lastIterationEndAt: work.lastEndAt === null ? null : stamp(work.lastEndAt),
      issue: current?.issue ?? null,
      history: [],
      actors:
        current === null
          ? []
          : [orchestratorActor({ invocation: `inv-${name}-${work.started}`, startedAt: stamp(current.startAt), lastAction: current.lastAction, now })],
      step: current === null ? null : { stage: "orchestrator", action: "Work" },
      phaseView: current === null ? { index: 0, total: 1, label: "Waiting" } : { index: 1, total: 1, label: "Working" },
      journal,
      triage,
    });
  };
  const triage = {
    writesLastHour: units.filter((unit) => unit.endAt <= elapsed && unit.endAt > elapsed - HOUR).length,
    maxWrites: TRIAGE_MAX_WRITES,
    units: [],
  };
  const loops: RuntimeLoop[] = [
    coder,
    crewLoop(MEDIC, medicWork, null),
    crewLoop(DOCTOR, doctorWork, null),
    crewLoop(TRIAGER, triageWork, triage),
    crewLoop(SENTINEL, sentinelWork, null),
    crewLoop(VERIFIER, verifierWork, null),
  ];

  /* ------------------------------------------------------------ verifier */
  const watches: FollowingWatchView[] = merged
    // A watch opens once the merge has deployed: before that there is no deploy to follow.
    // Every watch stays, finished or not: the live store keeps them, so the demo does too.
    .filter((ticket) => ticket.mergeAt + DEPLOY_MS <= elapsed)
    .map((ticket): FollowingWatchView => {
      const deployAt = ticket.mergeAt + DEPLOY_MS;
      // A check-in counts once its minute of work ends, as the verifier loop above shows it running until then.
      const done = CHECK_INS.filter((hours) => checkInEnd(ticket, hours) <= elapsed).length;
      const finished = done === CHECK_INS.length;
      const next = finished ? null : CHECK_INS[done]!;
      return {
        pr: ticket.pr,
        ticket: ticket.issue.number,
        ticketRef: `#${ticket.issue.number}`,
        mode: "observe",
        round: 1,
        mergedAt: stamp(ticket.mergeAt),
        deployedAt: stamp(deployAt),
        deployUrl: null,
        openedAt: stamp(deployAt),
        state: finished ? "finished" : "in-progress",
        nextCheckIn: next === null ? null : { offsetHours: next, dueAt: stamp(deployAt + next * HOUR) },
        checkInsDone: done,
        checkInsTotal: CHECK_INS.length,
        verdict: finished
          ? { verdict: "ok", reason: `#${ticket.issue.number} behaves as its acceptance criteria say in production.`, act: false, wouldHaveBeen: null }
          : null,
        wouldBe: [],
        notVerifiableLive: [],
      };
    })
    .sort(compareWatches);

  /* ------------------------------------------------------------ sentinel */
  const today = utcDay(new Date(nowMs).toISOString());
  const rows: SentinelIssueRow[] = sightings
    .slice()
    .reverse()
    .map((sighting) => {
      const state = sighting.issue !== null ? "filed" : sighting.observedAt + DRAFT_MS <= elapsed ? "drafted" : "observed";
      const updated = state === "filed" ? sighting.observedAt + FILE_MS : state === "drafted" ? sighting.observedAt + DRAFT_MS : sighting.observedAt;
      const id = String(4100 + sighting.index);
      return {
        key: `sentry:${id}`,
        reporter: "sentry",
        id,
        title: sighting.title,
        permalink: null,
        state,
        events: sighting.events,
        users: sighting.users,
        attempts: state === "filed" ? 1 : 0,
        ticket: sighting.issue === null ? null : `#${sighting.issue.number}`,
        ticketNumber: sighting.issue?.number ?? null,
        mode: "file",
        draftTitle: state === "observed" ? null : `Production error: ${sighting.title}`,
        observedAt: stamp(sighting.observedAt),
        updatedAt: stamp(updated),
        cycle: 1,
        regressedAfter: null,
      };
    });
  // A daily cap above what a demo day files (a sighting every ~40 minutes):
  // the simulation files every sighting, and a cap it never enforced would
  // read "6 of 5 filed today" an hour into a visit.
  const rules: SentinelRules = { ...SENTINEL_RULE_DEFAULTS, enabled: true, mode: "file", maxPerDay: SENTINEL_MAX_PER_DAY };
  const sentinel = {
    rules,
    issues: {
      version: 1 as const,
      issues: rows,
      today: { day: today, filed: rows.filter((row) => row.state === "filed" && utcDay(row.updatedAt) === today).length, alerted: false },
    },
  };

  /* ------------------------------------------------------- notifications */
  const coderAlerts: DemoAlert[] = tickets.flatMap((ticket) => {
    const about = { ticket: ticket.issue.number, iteration: ticket.index + 1 };
    return [
      ...(ticket.prOpenAt <= elapsed
        ? [{ at: ticket.prOpenAt, kind: "pr-opened", subject: `PR #${ticket.pr} opened`, body: `PR #${ticket.pr} for #${ticket.issue.number}: ${ticket.issue.title}`, priority: "normal" as const, ...about }]
        : []),
      ...(ticket.red && ticket.failAt <= elapsed
        ? [{ at: ticket.failAt, kind: "gate-failure", subject: `CI is red on PR #${ticket.pr}`, body: `${ticket.test} failed; the pr-medic ${MEDIC} takes it.`, priority: "high" as const, ...about }]
        : []),
      ...(ticket.mergeAt <= elapsed
        ? [{ at: ticket.mergeAt, kind: "pr-merged", subject: `PR #${ticket.pr} merged`, body: `PR #${ticket.pr} for #${ticket.issue.number} landed on ${BASE_BRANCH}.`, priority: "normal" as const, ...about }]
        : []),
    ];
  });
  // A red main is one cause every PR waits on, which the live harness pages
  // as `shared-blocker` (not `ci-incident`, its infrastructure-incident kind).
  // The sentinel raises no alert per filing: its `sentinel-alert` is the
  // daily-cap page, and the demo's cap is never reached.
  const blockerAlerts: DemoAlert[] = incidents
    .filter((incident) => incident.redAt <= elapsed)
    .map((incident) => ({
      at: incident.redAt,
      kind: "shared-blocker",
      subject: `${BASE_BRANCH} is red`,
      body: `${incident.test} fails on ${BASE_BRANCH}; ${DOCTOR} holds regression:${incident.test}, and every PR waits on it.`,
      priority: "high",
      ticket: null,
      iteration: incident.index + 1,
    }));
  const notifications: Record<string, string> = {
    [CODER]: notificationText(runOf(CODER), [...coderAlerts, ...blockerAlerts], stamp),
    [MEDIC]: "",
    [DOCTOR]: "",
    [TRIAGER]: "",
    [SENTINEL]: "",
    [VERIFIER]: "",
  };

  /* ------------------------------------------------------------ snapshot */
  const prs: PullStatusView[] = [
    ...(active !== null && activeState !== null
      ? [{ issue: active.issue.number, pr: active.pr, state: activeState, draft: false, mergedAt: null }]
      : []),
    ...merged.map((ticket) => ({ issue: ticket.issue.number, pr: ticket.pr, state: "merged" as const, draft: false, mergedAt: stamp(ticket.mergeAt) })),
  ];
  const snapshot: RuntimeSnapshot = {
    roster: ROSTER,
    loops,
    reconciliation: { orphaned: [], prunable: [] },
    claims: {
      leases:
        active === null
          ? []
          : [
              {
                issue: active.issue.number,
                run: runOf(CODER),
                loop: CODER,
                owner: `${CODER}@${HOST}`,
                host: HOST,
                worktree: worktreeOf(CODER),
                branch: coderBranch,
                claimedAt: stamp(active.claimAt),
                heartbeatAt: now,
                expiresAt: stamp(elapsed + LEASE_MS),
              },
            ],
      github: active === null ? [] : [{ issue: active.issue.number, title: active.issue.title, loop: CODER }],
    },
    frontier: { readAt: now, view: frontierView(filed, active, merged, elapsed), problem: null, prs },
    following: { readAt: now, view: { version: 1, watches }, problem: null },
    tracker: { kind: "github", prefix: "#", link: `${REPO_URL}/issues/{n}` },
    plugins: [],
  };

  return {
    project: { id: PROJECT_ID, path: "/home/demo/acme-shop", addedAt: stamp(0), source: "local" },
    snapshot,
    controls: Object.fromEntries(ROSTER.map(({ name }) => [name, idleControls(name, runOf(name))])),
    setup: { project: PROJECT_ID, status: "ready", baseBranch: BASE_BRANCH, pr: null },
    sleep: { asleep: false, since: null, why: null, by: null, problem: null },
    ciStore: ciStoreOf(sim, elapsed, stamp, nowMs),
    notifications,
    sentinel,
  };
}

/** Where a loop of serial units stands at `elapsed`: units in time order, each from `startAt` to `endAt`. */
function workOf(
  units: readonly { startAt: number; endAt: number; issue: number | null; lastAction: string }[],
  elapsed: number,
): Work {
  const started = units.filter((unit) => unit.startAt <= elapsed);
  const current = started.find((unit) => unit.endAt > elapsed) ?? null;
  const ended = started.filter((unit) => unit.endAt <= elapsed);
  return {
    started: started.length,
    current: current === null ? null : { issue: current.issue, startAt: current.startAt, lastAction: current.lastAction },
    lastEndAt: ended.length === 0 ? null : Math.max(...ended.map((unit) => unit.endAt)),
  };
}

/** The backlog as `frontier/next-tasks.ts` would draw it with a triager on the roster. */
function frontierView(filed: readonly Issue[], active: Ticket | null, merged: readonly Ticket[], elapsed: number): FrontierView {
  const open = filed.filter((issue) => !issue.claimed);
  const ready = open
    .filter((issue) => issue.readyAt !== null && issue.readyAt <= elapsed)
    .sort((left, right) => left.readyAt! - right.readyAt! || left.number - right.number)
    .map((issue) => ({ number: issue.number, title: issue.title }));
  const untriaged = open
    .filter((issue) => issue.readyAt === null || issue.readyAt > elapsed)
    .map((issue) => ({ number: issue.number, title: issue.title }));
  return {
    ready: ready.map((ticket) => ({ spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...ticket, frees: 0, stuck: null }] })),
    occupied: [],
    specs: [],
    inFlight:
      active === null ? [] : [{ number: active.issue.number, title: active.issue.title, loop: CODER, claim: `${CODER}-wip`, queued: false }],
    blocked: [],
    gates: [],
    stuck: [],
    tree: [
      ...(active === null ? [] : [{ number: active.issue.number, title: active.issue.title, state: "in-flight" as const, detail: `${CODER}-wip`, human: null }]),
      ...ready.map((ticket) => ({ ...ticket, state: "ready" as const, detail: null, human: null })),
      ...untriaged.map((ticket) => ({ ...ticket, state: "open" as const, detail: null, human: "untriaged" as const })),
      ...merged.slice(-3).map((ticket) => ({ number: ticket.issue.number, title: ticket.issue.title, state: "done" as const, detail: null, human: null })),
    ].map((node) => ({
      spec: null,
      under: null,
      subSpecs: [],
      total: 1,
      complete: false,
      specStillOpen: false,
      roots: [{ ...node, stuck: null, otherBlockers: [], heldBy: null, frees: 0, children: [] }],
    })),
    stuckReasons: [],
    untriaged,
    triage: { staffing: 0, routing: 0, intake: untriaged.length, oversize: 0, rescue: 0 },
    human: untriaged.map((ticket) => ({ ...ticket, reason: "untriaged" as const })),
    dropped: [],
  };
}
