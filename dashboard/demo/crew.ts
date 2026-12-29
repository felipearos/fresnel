/**
 * The demo's crew engine (#101, #102): one fictional project per `CrewSpec`,
 * worked by one or more coders, all taking from one open backlog, beside the
 * supporting roles the spec names — a pr-medic, a ci-doctor, a triager, a
 * sentinel and a verifier, each optional. `acme-shop` (`ACME_SHOP`) is one
 * such spec, simulated from the seed beside `tiny-cli` (`world.ts`).
 *
 * Like `world.ts` it answers with RAW facts in the live CLIs' shapes, never
 * views. The world is replayed from t=0 on every call by a forward event
 * simulation that stops at `elapsed`: an event is handled only once its time
 * has come, and every random number is drawn from a stream of its own per
 * entity kind and index (`streamOf`), so no draw depends on how far the world
 * has run — one big step and many small ones land on the same facts.
 *
 * The triager turns untriaged issues into ready ones by itself: live, the
 * triage panel only reads, so the route table has no triage write for a
 * visitor to make.
 *
 * Browser-safe: it imports only `../contracts`, erased types, `./sim` and the
 * rule leaf `loop/sentinel-rules.ts`, whose defaults its sentinel starts from.
 */
import {
  PHASES,
  type FollowingWatchView,
  type FrontierView,
  type IssueHistoryView,
  type JournalEntryView,
  type Phase,
  type PullRowView,
  type PullState,
  type PullStatusView,
  type RosterLoop,
  type RuntimeLoop,
  type RuntimeSnapshot,
  type SentinelIssueRow,
  type SentinelRules,
  type TrackerLinkView,
} from "../contracts";
import { SENTINEL_RULE_DEFAULTS } from "../../loop/sentinel-rules";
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

const DAY_MS = 24 * HOUR;

/**
 * One project the engine simulates (#102): where it lives, how its tracker
 * spells a ticket, the pools its made-up work draws from, and its crew. A
 * supporting role is null where the project has no such loop: then neither
 * the loop nor any of its effects shows.
 */
export interface CrewSpec {
  id: string;
  path: string;
  repoUrl: string;
  baseBranch: string;
  /** How a person reads a ticket number on this project's tracker (`{n}` in `link`). */
  tracker: TrackerLinkView;
  /** Made-up user issue titles, cycled in a shuffled order per cycle. */
  titles: readonly string[];
  /** Fictional production errors the sentinel sees. */
  errors: readonly string[];
  /** The fictional tests a red build names. */
  tests: readonly string[];
  /** The coder loops, in roster order; all take from one open set. */
  coders: readonly string[];
  medic: string | null;
  doctor: string | null;
  triager: string | null;
  sentinel: string | null;
  verifier: string | null;
  /** Filed before the demo began: so many triaged and ready, so many still untriaged (ready too without a triager). */
  initialReady: number;
  initialUntriaged: number;
  /** A user issue arrives with a claim only while fewer than this many are open (ready or untriaged). */
  openBacklogCap: number;
  /** Issue numbers from here, user and sentinel filings sharing the counter; PRs and builds have their own. */
  firstIssue: number;
  firstPr: number;
  firstBuild: number;
  /**
   * The specs the project's user issues are written under: six of every
   * eight issues are children of one, the other two stand alone, so the
   * backlog's By spec view draws a tree rather than one flat list. Absent or
   * empty, every issue stands alone.
   */
  specTitles?: readonly string[];
  /**
   * How often CI goes red: a PR's first run (default one in three) and main
   * after a merge (default one in four). The defaults show every path within
   * minutes on a project that starts at t=0; a project that opens on two weeks
   * of history names calmer ones, or its CI page reads as a factory on fire.
   */
  redRates?: { pr: number; main: number };
  /**
   * Open PRs no loop owns — a dependency bot's, a person's draft — listed in
   * the side panel beside the coders' own, numbered just below `firstPr`.
   * They close no ticket and never merge.
   */
  standingPulls?: readonly StandingPull[];
  /** Checkouts left behind that belong to no loop, by folder name: what the Reconciliation page lists. */
  strays?: { orphaned: readonly string[]; prunable: readonly string[] };
}

/** One PR that is not a loop's: who opened it, where its checks stand, and how long since it moved. */
export interface StandingPull {
  title: string;
  head: string;
  author: string;
  state: PullState;
  review: PullRowView["review"];
  additions: number;
  deletions: number;
  /** Hours since its last push. */
  idleHours: number;
  draft?: boolean;
}

/** Of every `SPEC_BLOCK` user issues in a row, the first `SPEC_CHILDREN` belong to that block's spec. */
const SPEC_BLOCK = 8;
const SPEC_CHILDREN = 6;
/** Spec numbers sit below the project's first issue and wrap after this many, long after the earlier spec closed. */
const SPEC_NUMBERS = 400;

/** The spec a user issue is written under, as its block's index; null for one that stands alone. */
const specGroupOf = (spec: CrewSpec, userIndex: number): number | null =>
  spec.specTitles !== undefined && spec.specTitles.length > 0 && userIndex % SPEC_BLOCK < SPEC_CHILDREN ? Math.floor(userIndex / SPEC_BLOCK) : null;

/** Spec `group`'s ticket: numbered below the project's issues, titled from the pool, which is longer than the specs open at once. */
function specTicketOf(spec: CrewSpec, group: number): { number: number; title: string } {
  const titles = spec.specTitles!;
  const title = titles[group % titles.length]!;
  return {
    number: Math.max(1, spec.firstIssue - 1 - (group % SPEC_NUMBERS)),
    title: `Spec: ${title}`,
  };
}

/** The demo's crew project (#101): a small web shop worked by one coder and the whole supporting crew. */
export const ACME_SHOP: CrewSpec = {
  id: "acme-shop",
  path: "/home/demo/acme-shop",
  repoUrl: "https://github.com/example-org/acme-shop",
  baseBranch: "main",
  tracker: { kind: "github", prefix: "#", link: "https://github.com/example-org/acme-shop/issues/{n}" },
  // Made-up work on a small web shop. Fictional by house rule 5: no real repo, person or company.
  titles: [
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
  ],
  errors: [
    "TypeError in checkout: cannot read 'total' of undefined",
    "Cart badge shows a negative count after a refund",
    "Search API times out on an empty query",
    "Payment callback retried after the order was paid",
    "Product page 500s when a variant has no price",
    "Order history crashes on an order with no items",
  ],
  tests: [
    "web/checkout.test.ts > applies the discount once",
    "web/cart.test.ts > merges a guest cart on sign-in",
    "api/search.test.ts > ranks exact matches first",
  ],
  specTitles: [
    "Checkout that never loses a cart",
    "Search shoppers can trust",
    "Order history and receipts",
    "Stock and delivery promises on every page",
    "Discounts, tax and totals that add up",
    "Wish lists and saved items",
  ],
  strays: { orphaned: [], prunable: ["tmp-bisect"] },
  redRates: { pr: 1 / 8, main: 1 / 30 },
  standingPulls: [
    { title: "Bump the payments SDK to 4.2.1", head: "deps/npm/payments-sdk-4.2.1", author: "deps-bot", state: "green", review: "review-required", additions: 9, deletions: 9, idleHours: 20 },
    { title: "Reword the order confirmation email", head: "noor/confirmation-copy", author: "noor", state: "green", review: "approved", additions: 41, deletions: 37, idleHours: 3 },
  ],
  coders: ["ralph"],
  medic: "medi",
  doctor: "doc",
  triager: "tria",
  sentinel: "senti",
  verifier: "veri",
  initialReady: 6,
  initialUntriaged: 2,
  openBacklogCap: 12,
  firstIssue: 1001,
  // Above every issue number a warmed world can reach: on GitHub a PR and an issue never share one.
  firstPr: 5001,
  firstBuild: 5001,
};

/**
 * An operator's roster edit on a crew project, at simulated ms `at` (#104).
 * What the project had finished before `at` stays as it was: an added coder
 * draws from a stream of its own, and a removed one only gives back the ticket
 * it held.
 */
export interface RosterChange {
  at: number;
  name: string;
  change: "add" | "remove";
}

/** The supporting roles' names the project has, in roster order. */
const supportOf = (spec: CrewSpec): string[] =>
  [spec.medic, spec.doctor, spec.triager, spec.sentinel, spec.verifier].filter((name): name is string => name !== null);

/** The roster as the project config would list it: the coders on it now, then each supporting role the project has. */
function rosterOf(spec: CrewSpec, coders: readonly string[]): RosterLoop[] {
  const roles: [string | null, RosterLoop["role"]][] = [
    [spec.medic, "pr-medic"],
    [spec.doctor, "ci-doctor"],
    [spec.triager, "triager"],
    [spec.sentinel, "sentinel"],
    [spec.verifier, "verifier"],
  ];
  return [
    ...coders.map((name): RosterLoop => ({ name, role: "coder" })),
    ...roles.filter(([name]) => name !== null).map(([name, role]): RosterLoop => ({ name: name!, role })),
  ];
}

const runOf = (loop: string): string => `run-${loop}-01`;
const worktreeOf = (spec: CrewSpec, loop: string): string => `/home/demo/worktrees/${spec.id}/${loop}-loop`;

/** The triager's cap per plan, as the dashboard's environment would read it. */
const TRIAGE_MAX_WRITES = 20;
/** The verifier's check-ins, in hours after the deploy; the last one judges. */
const CHECK_INS = [1, 4, 12] as const;
const DEPLOY_MS = 4 * MINUTE;
/** How long a push build on the base branch runs. */
const MAIN_BUILD_MS = 2 * MINUTE;
/** How long the verifier's presence reads busy at a check-in. */
const CHECK_IN_MS = 1 * MINUTE;
/** How long the sentinel takes from seeing an error to drafting, and to filing, the ticket. */
const DRAFT_MS = 2 * MINUTE;
const FILE_MS = 3 * MINUTE;
/** The sentinel's daily cap: above the ~36 sightings a simulated day brings. */
const SENTINEL_MAX_PER_DAY = 50;
/**
 * The caps on lists that would otherwise grow every poll without end: a visit
 * lives up to 240 simulated hours, and on the busy project that is thousands
 * of merges, hundreds of sightings and hundreds of red PR runs. Each list
 * keeps its newest entries; every in-progress watch stays besides the cap.
 */
export const FINISHED_WATCHES_KEPT = 100;
export const SENTINEL_ROWS_KEPT = 60;
/** A case's evidence: a flake's red PR runs, a regression's main reds. */
export const FLAKE_EVIDENCE_KEPT = 20;
/** Each loop's newest notifications, and the frontier's newest merged PRs. */
export const NOTIFICATIONS_KEPT = 200;
export const MERGED_PRS_KEPT = 200;

/** The separate random streams, one per entity kind; each entity draws from its own index. */
const STREAM = { coder: 1, triage: 2, sentinel: 3, ci: 4, titles: 5, pulls: 6 } as const;
/**
 * The first coder draws from `STREAM.coder`, as the one-coder project always
 * did; every further coder from a kind of its own past the shared ones, so
 * what one coder draws never shifts another's tickets.
 */
const coderStream = (position: number): number => (position === 0 ? STREAM.coder : 100 + position);

/** User issue `index`'s title: shuffled cycles of the pool, each cycle shuffled from the seed. */
function titleOf(titles: readonly string[], seed: number, index: number): string {
  const cycle = Math.floor(index / titles.length);
  const random = streamOf(seed, STREAM.titles, cycle);
  const order = titles.map((_, position) => position);
  for (let position = order.length - 1; position > 0; position--) {
    const other = Math.floor(random() * (position + 1));
    [order[position], order[other]] = [order[other]!, order[position]!];
  }
  return titles[order[index % titles.length]!]!;
}

interface Issue {
  number: number;
  title: string;
  filedAt: number;
  /** When it became ready; null while untriaged. A triage unit sets it to the unit's end. */
  readyAt: number | null;
  /** The spec it is written under (`specGroupOf`); null for one that stands alone. */
  group: number | null;
}

interface TriageUnit {
  issue: Issue;
  startAt: number;
  endAt: number;
}

interface Ticket {
  /** The claim order across every coder: the PR number and the main-red draw follow it. */
  seq: number;
  coder: string;
  /** The coder's position: a name removed and added again is a new coder with a new one. */
  position: number;
  /** The coder's own count of tickets before this one. */
  index: number;
  issue: Issue;
  pr: number;
  claimAt: number;
  phaseAt: Record<Phase, number>;
  /** The PR opens as the finish phase starts. */
  prOpenAt: number;
  red: boolean;
  /** On the red path: when CI fails, and when the fixer (the medic, or the coder without one) picks it up and pushes its fix. */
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
  ticket: Ticket;
  redAt: number;
  fixAt: number;
  test: string;
}

/** A coder's ticket `index`'s draws, all of them up front and in a fixed order, whichever path it takes. */
function ticketDraws(spec: CrewSpec, seed: number, position: number, index: number) {
  const random = streamOf(seed, coderStream(position), index);
  const idle = jitter(IDLE_MS, random);
  const durations = PHASES.map((phase) => jitter(PHASE_MS[phase], random));
  const redDraw = random();
  return {
    idle,
    durations,
    // The first coder's first ticket always goes red, so the fix shows early.
    red: (position === 0 && index === 0) || redDraw < (spec.redRates?.pr ?? 1 / 3),
    greenTesting: jitter(4 * MINUTE, random),
    redTesting: jitter(3 * MINUTE, random),
    mediDelay: jitter(1 * MINUTE, random),
    mediWork: jitter(4 * MINUTE, random),
    retest: jitter(3 * MINUTE, random),
    green: jitter(1 * MINUTE, random),
    test: spec.tests[Math.floor(random() * spec.tests.length)]!,
  };
}

interface Simulation {
  units: TriageUnit[];
  /** Every claim, in claim order, less those a coder's removal dropped. */
  tickets: Ticket[];
  /** The claims a coder's removal dropped, with when: their PR builds that had started keep their build numbers. */
  dropped: { ticket: Ticket; at: number }[];
  /** The coders on the roster at `elapsed`, in roster order: the spec's, then those added since. */
  coders: { name: string; position: number; joinedAt: number }[];
  sightings: Sighting[];
  incidents: Incident[];
  /** Each ticket's main red, by its `seq`: the one it caused. */
  incidentOf: Map<number, Incident>;
  /** A merge that landed while another's regression was still open, by its `seq`: its main build fails on that one. */
  heldBy: Map<number, Incident>;
  /** The open issues at `elapsed`: claimable (ready, maybe only once triage ends) and untriaged. */
  ready: Issue[];
  untriaged: Issue[];
}

/** Ready-set order: earliest ready first, the lower number on a tie. */
const readyBefore = (left: Issue, right: Issue): boolean =>
  left.readyAt! < right.readyAt! || (left.readyAt === right.readyAt && left.number < right.number);

/** Replays the project from t=0 to `elapsed`: every event whose time has come, in time order. */
/** One serial loop's busy spans, in time order and never overlapping. */
export type Busy = { startAt: number; endAt: number }[];

/**
 * Books `length` ms of a serial loop's time at the earliest start at or after
 * `at` that fits between the spans already booked, and returns that start.
 * A span once booked never moves, so a later booking (a PR that went red after
 * claims made later) can fill a gap but never rewrites what already happened.
 */
export function book(busy: Busy, at: number, length: number): number {
  // The spans' ends rise with their starts: find the first that ends after `at`.
  let low = 0;
  let high = busy.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (busy[middle]!.endAt <= at) low = middle + 1;
    else high = middle;
  }
  let start = at;
  let index = low;
  for (; index < busy.length; index++) {
    const span = busy[index]!;
    if (span.startAt >= start + length) break;
    start = Math.max(start, span.endAt);
  }
  busy.splice(index, 0, { startAt: start, endAt: start + length });
  return start;
}

function simulate(spec: CrewSpec, seed: number, elapsed: number, changes: readonly RosterChange[]): Simulation {
  // The open issues live in sets of their own, so a claim never scans every
  // issue ever filed: over 240 simulated hours several coders file thousands.
  const ready: Issue[] = [];
  const untriaged: Issue[] = [];
  const insertReady = (issue: Issue): void => {
    let low = 0;
    let high = ready.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (readyBefore(ready[middle]!, issue)) low = middle + 1;
      else high = middle;
    }
    ready.splice(low, 0, issue);
  };
  let filedCount = 0;
  let userIssues = 0;
  const file = (at: number, title: string, group: number | null = null): Issue => ({ number: spec.firstIssue + filedCount++, title, filedAt: at, readyAt: null, group });
  // Without a triager nobody routes an issue, so every user issue is filed ready.
  const fileUser = (at: number, readyNow: boolean): void => {
    const group = specGroupOf(spec, userIssues);
    const issue = file(at, titleOf(spec.titles, seed, userIssues++), group);
    if (readyNow || spec.triager === null) {
      issue.readyAt = at;
      insertReady(issue);
    } else {
      untriaged.push(issue);
    }
  };

  // Filed before t=0, oldest first: the ready ones, then the untriaged.
  const initial = spec.initialReady + spec.initialUntriaged;
  for (let index = 0; index < initial; index++) fileUser(-(initial - index) * 90 * MINUTE, index < spec.initialReady);

  // The sentinel's sightings do not depend on anything else, so they are known up front.
  const sightings: Sighting[] = [];
  for (let index = 0, at = 0; spec.sentinel !== null; index++) {
    const random = streamOf(seed, STREAM.sentinel, index);
    at += jitter(index === 0 ? 12 * MINUTE : 40 * MINUTE, random);
    if (at > elapsed) break;
    sightings.push({
      index,
      observedAt: at,
      title: spec.errors[Math.floor(random() * spec.errors.length)]!,
      events: 10 + Math.floor(random() * 90),
      users: 2 + Math.floor(random() * 20),
      issue: null,
    });
  }

  const units: TriageUnit[] = [];
  const tickets: Ticket[] = [];
  let triageFreeAt = 0;
  // The one medic fixes one red PR at a time; a coder without one fixes its own, which is serial already.
  const medicBusy: Busy = [];
  interface Coder {
    name: string;
    position: number;
    freeAt: number;
    taken: number;
    draws: ReturnType<typeof ticketDraws>;
    /** Its newest claim, which a removal drops if it is still in flight. */
    last: Ticket | null;
    /** When it joined: 0 for the spec's own coders, the start's time for one added since. */
    joinedAt: number;
  }
  const coderOf = (name: string, position: number, freeAt: number): Coder => ({ name, position, freeAt, taken: 0, draws: ticketDraws(spec, seed, position, 0), last: null, joinedAt: freeAt });
  // Only the coders on the roster: a removed one leaves this list and claims nothing more.
  let coders: Coder[] = spec.coders.map((name, position) => coderOf(name, position, 0));
  let nextSighting = 0;
  // The roster edits whose time has come, in time order (a stable sort keeps the operator's order on a tie).
  const edits = changes.filter((change) => change.at <= elapsed).sort((left, right) => left.at - right.at);
  let nextEdit = 0;
  const support = new Set(supportOf(spec));
  let added = 0;
  // The claim count, not `tickets.length`: a dropped claim's PR number is spent, never handed out again.
  let claims = 0;
  const dropped = new Map<Ticket, number>();

  for (;;) {
    const sentinelAt = nextSighting < sightings.length ? sightings[nextSighting]!.observedAt + FILE_MS : Infinity;
    let triageAt = Infinity;
    if (untriaged.length > 0) {
      const delay = jitter(1 * MINUTE, streamOf(seed, STREAM.triage, units.length));
      triageAt = Math.max(untriaged[0]!.filedAt, triageFreeAt) + delay;
    }
    // A coder wants a ticket an idle minute after its last merge, and waits at
    // the gate until one is ready; the earliest wanting coder picks first, a
    // tie going to the coder listed first.
    const earliestReady = ready.length > 0 ? ready[0]!.readyAt! : Infinity;
    let coder: (typeof coders)[number] | null = null;
    let coderAt = Infinity;
    for (const candidate of coders) {
      const want = Math.max(candidate.freeAt + candidate.draws.idle, earliestReady);
      if (want < coderAt) {
        coderAt = want;
        coder = candidate;
      }
    }
    const editAt = nextEdit < edits.length ? edits[nextEdit]!.at : Infinity;
    const at = Math.min(editAt, sentinelAt, triageAt, coderAt);
    if (!(at <= elapsed)) break;

    // An edit goes first on a tie: a coder removed at `at` claims nothing at
    // `at`, and one added at `at` still waits its idle draw before its first.
    if (editAt === at) {
      const edit = edits[nextEdit++]!;
      const current = coders.find((entry) => entry.name === edit.name);
      if (edit.change === "add") {
        // A name already on the roster stays as it is; a returning one is a new coder, drawing from a stream no one else used.
        if (current === undefined && !support.has(edit.name)) coders.push(coderOf(edit.name, spec.coders.length + added++, at));
      } else if (current !== undefined) {
        coders = coders.filter((entry) => entry !== current);
        const held = current.last;
        if (held !== null && held.mergeAt > at) {
          // The ticket in flight goes as if never claimed: its issue is ready again now, for another coder.
          dropped.set(held, at);
          if (held.red && spec.medic !== null) {
            const span = medicBusy.findIndex((entry) => entry.startAt === held.mediStartAt && entry.endAt === held.mediEndAt);
            if (span !== -1) medicBusy.splice(span, 1);
          }
          held.issue.readyAt = at;
          insertReady(held.issue);
        }
      }
    } else if (sentinelAt === at) {
      const sighting = sightings[nextSighting++]!;
      // The sentinel files a diagnosed ticket: ready as it lands.
      const issue = file(at, `Production error: ${sighting.title}`);
      issue.readyAt = at;
      insertReady(issue);
      sighting.issue = issue;
    } else if (triageAt === at) {
      const random = streamOf(seed, STREAM.triage, units.length);
      random(); // the delay, drawn above
      const issue = untriaged.shift()!;
      const endAt = at + jitter(2 * MINUTE, random);
      issue.readyAt = endAt;
      insertReady(issue);
      units.push({ issue, startAt: at, endAt });
      triageFreeAt = endAt;
    } else {
      // The head of the ready set is the earliest-ready unclaimed issue; taking
      // it out of the set is what keeps a second coder from ever claiming it.
      const pick = ready.shift()!;
      const { draws } = coder!;
      const phaseAt = {} as Record<Phase, number>;
      let cursor = at;
      PHASES.forEach((phase, position) => {
        phaseAt[phase] = cursor;
        // The finish phase lasts as long as the PR's CI, below.
        if (phase !== "finish") cursor += draws.durations[position]!;
      });
      const prOpenAt = phaseAt.finish;
      const failAt = prOpenAt + draws.redTesting;
      const mediStartAt = draws.red && spec.medic !== null ? book(medicBusy, failAt + draws.mediDelay, draws.mediWork) : failAt + draws.mediDelay;
      const mediEndAt = mediStartAt + draws.mediWork;
      const greenAt = draws.red ? mediEndAt + draws.retest : prOpenAt + draws.greenTesting;
      const mergeAt = greenAt + draws.green;
      const seq = claims++;
      const ticket: Ticket = { seq, coder: coder!.name, position: coder!.position, index: coder!.taken, issue: pick, pr: spec.firstPr + seq, claimAt: at, phaseAt, prOpenAt, red: draws.red, failAt, mediStartAt, mediEndAt, greenAt, mergeAt, test: draws.test };
      tickets.push(ticket);
      coder!.last = ticket;
      coder!.freeAt = mergeAt;
      coder!.taken += 1;
      coder!.draws = ticketDraws(spec, seed, coder!.position, coder!.taken);
      // A new user issue arrives with a claim while the open backlog is short,
      // so it never runs dry; the cap keeps the sentinel's filings on top of
      // it from growing the backlog without end over a long visit.
      if (ready.length + untriaged.length < spec.openBacklogCap) fileUser(at, false);
    }
  }

  // One pass at the end, not a splice per removal: over a long visit there are thousands of tickets.
  const kept = dropped.size === 0 ? tickets : tickets.filter((ticket) => !dropped.has(ticket));

  // After a merge main goes red now and then: the third merge always, so it shows early. Only a ci-doctor's project watches main.
  // Walked in MERGE order, not claim order: with several coders the two
  // differ, and a merge only ever lands after every earlier one, so an
  // incident's index and whether a merge is held never change as time runs on.
  const incidents: Incident[] = [];
  const incidentOf = new Map<number, Incident>();
  const heldBy = new Map<number, Incident>();
  if (spec.doctor !== null) {
    const merges = kept.filter((ticket) => ticket.mergeAt <= elapsed).sort((left, right) => left.mergeAt - right.mergeAt || left.seq - right.seq);
    merges.forEach((ticket, position) => {
      const open = incidents.at(-1);
      // While main is red, a merge cannot break it again: its main build
      // fails on the open regression if it finishes before the fix, and
      // passes after it. Only once the fix is in may a merge start a new
      // incident, so two never overlap, nor overwrite one case's state.
      if (open !== undefined && ticket.mergeAt < open.fixAt) {
        // A held build fails no earlier than the regression's own red, so main never reads red before it does.
        if (Math.max(ticket.mergeAt + MAIN_BUILD_MS, open.redAt) < open.fixAt) heldBy.set(ticket.seq, open);
        return;
      }
      const random = streamOf(seed, STREAM.ci, ticket.seq);
      const redDraw = random();
      const redAt = ticket.mergeAt + jitter(MAIN_BUILD_MS, random);
      const fixAt = redAt + jitter(10 * MINUTE, random);
      const test = spec.tests[Math.floor(random() * spec.tests.length)]!;
      if (position === 2 || redDraw < (spec.redRates?.main ?? 1 / 4)) {
        const incident = { index: incidents.length, ticket, redAt, fixAt, test };
        incidents.push(incident);
        incidentOf.set(ticket.seq, incident);
      }
    });
  }

  return {
    units,
    tickets: kept,
    dropped: [...dropped].map(([ticket, at]) => ({ ticket, at })),
    coders: coders.map(({ name, position, joinedAt }) => ({ name, position, joinedAt })),
    sightings,
    incidents,
    incidentOf,
    heldBy,
    ready,
    untriaged,
  };
}

/** The PR's CI state at `at`, or null before it opens. */
function pullStateAt(ticket: Ticket, at: number): PullState | null {
  if (at < ticket.prOpenAt) return null;
  if (at >= ticket.mergeAt) return "merged";
  if (at >= ticket.greenAt) return "green";
  if (ticket.red && at >= ticket.failAt && at < ticket.mediEndAt) return "failing";
  return "testing";
}

const utcDay = (iso: string): string => iso.slice(0, 10); // time-format: utc-day key — simulated data keyed by UTC day, never shown
/** When the verifier finishes a merge's check-in at `hours` after its deploy: the minute of work the loop shows, then its result. */

/**
 * When the one verifier starts each merge's check-ins: each is due `hours`
 * after the deploy, and waits while the verifier is still on another. Booked
 * in merge order, so a merge's check-ins never move as later merges land.
 */
function checkInStarts(merged: readonly Ticket[]): Map<Ticket, number[]> {
  const busy: Busy = [];
  return new Map(merged.map((ticket) => [ticket, CHECK_INS.map((hours) => book(busy, ticket.mergeAt + DEPLOY_MS + hours * HOUR, CHECK_IN_MS))]));
}
const branchOf = (ticket: Ticket): string => `${ticket.coder}/${ticket.issue.number}-${slugOf(ticket.issue.title)}`;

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
  /** The incident this main build fixes, so the case can name its build. */
  fixes: Incident | null;
  /** A dropped claim's build: it holds its number, so later builds keep theirs, but is never shown. */
  cancelled?: true;
  /**
   * The tie-break between builds that started in the same millisecond. A dropped claim's builds are
   * pushed after the retained ones, so list order alone would renumber a tie when a coder is removed;
   * this order is the one the claims had before any removal (seed, PR builds by claim, main builds).
   */
  order: number;
}

/**
 * Numbers the builds started so far in start order: a later build only ever starts later, so a number
 * never moves. A tie in start time falls to `order`, never to list position, which a coder's removal changes.
 */
export function numberBuilds<T extends { startedAt: number; order: number }>(specs: readonly T[], elapsed: number, firstBuild: number): (T & { number: number })[] {
  const started = specs.filter((spec) => spec.startedAt <= elapsed).sort((left, right) => left.startedAt - right.startedAt || left.order - right.order);
  return started.map((spec, position) => ({ ...spec, number: firstBuild + position }));
}

/** The raw ci-health store (version 1) the project's ci-doctor keeps, as `foldCiHealth` reads it. */
function ciStoreOf(project: CrewSpec, doctor: string, sim: Simulation, elapsed: number, stamp: (simMs: number) => string, nowMs: number): unknown {
  const base = project.baseBranch;
  const specs: BuildSpec[] = [
    { startedAt: -30 * MINUTE, finishedAt: -20 * MINUTE, passed: true, branch: base, pr: null, test: null, incident: null, fixes: null, order: -1 },
  ];
  // A claim's first PR build, then its second; every main build sorts after every PR build, in push order.
  const prOrder = (ticket: Ticket, phase: 0 | 1): number => ticket.seq * 2 + phase;
  const MAIN_ORDER = Number.MAX_SAFE_INTEGER / 2;
  for (const ticket of sim.tickets) {
    const branch = branchOf(ticket);
    if (ticket.red) {
      specs.push({ startedAt: ticket.prOpenAt, finishedAt: ticket.failAt, passed: false, branch, pr: ticket.pr, test: ticket.test, incident: null, fixes: null, order: prOrder(ticket, 0) });
      specs.push({ startedAt: ticket.mediEndAt, finishedAt: ticket.greenAt, passed: true, branch, pr: ticket.pr, test: null, incident: null, fixes: null, order: prOrder(ticket, 1) });
    } else {
      specs.push({ startedAt: ticket.prOpenAt, finishedAt: ticket.greenAt, passed: true, branch, pr: ticket.pr, test: null, incident: null, fixes: null, order: prOrder(ticket, 0) });
    }
  }
  // A dropped claim's PR builds that started before the drop keep their numbers; they are counted, never listed.
  for (const { ticket, at } of sim.dropped) {
    const branch = branchOf(ticket);
    if (ticket.prOpenAt <= at) specs.push({ startedAt: ticket.prOpenAt, finishedAt: Infinity, passed: false, branch, pr: ticket.pr, test: null, incident: null, fixes: null, cancelled: true, order: prOrder(ticket, 0) });
    if (ticket.red && ticket.mediEndAt <= at) specs.push({ startedAt: ticket.mediEndAt, finishedAt: Infinity, passed: false, branch, pr: ticket.pr, test: null, incident: null, fixes: null, cancelled: true, order: prOrder(ticket, 1) });
  }
  let mainOrder = MAIN_ORDER;
  for (const ticket of sim.tickets) {
    if (ticket.mergeAt > elapsed) continue;
    const caused = sim.incidentOf.get(ticket.seq) ?? null;
    const incident = caused ?? sim.heldBy.get(ticket.seq) ?? null;
    const held = sim.heldBy.get(ticket.seq);
    const finishedAt = caused?.redAt ?? (held === undefined ? ticket.mergeAt + MAIN_BUILD_MS : Math.max(ticket.mergeAt + MAIN_BUILD_MS, held.redAt));
    specs.push({ startedAt: ticket.mergeAt, finishedAt, passed: incident === null, branch: base, pr: null, test: incident?.test ?? null, incident, fixes: null, order: mainOrder++ });
    if (caused !== null) {
      specs.push({ startedAt: caused.fixAt - MAIN_BUILD_MS, finishedAt: caused.fixAt, passed: true, branch: base, pr: null, test: null, incident: null, fixes: caused, order: mainOrder++ });
    }
  }
  const numbered = numberBuilds(specs, elapsed, project.firstBuild);
  const fixBuild = new Map<Incident, number>(numbered.filter((spec) => spec.fixes !== null).map((spec) => [spec.fixes!, spec.number]));
  const finished = numbered.filter((spec) => spec.cancelled !== true && spec.finishedAt <= elapsed).sort((left, right) => left.finishedAt - right.finishedAt || left.number - right.number);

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
  let main = { state: "green", since: stamp(-20 * MINUTE), build: project.firstBuild };
  for (const spec of finished) {
    const evidence = { build: spec.number, branch: spec.branch, commit: commitOf(spec.number), kind: "test", line: `FAIL ${spec.test}` };
    const recent = spec.finishedAt > elapsed - 3 * DAY_MS;
    if (spec.branch !== base) {
      if (spec.passed) continue;
      // Every red PR run counts toward its test's flake case: a candidate at the first red, confirmed at the second.
      const key = `flake:${spec.test}`;
      const kase = (cases[key] ??= { kind: "flake", state: "candidate", evidence: [], cost72h: { redBuilds: 0, mainReds: 0, dequeues: 0 }, issue: null, pr: null, fixAttempts: 0, unparks: {} });
      (kase.evidence as unknown[]).push(evidence);
      if ((kase.evidence as unknown[]).length >= 2) kase.state = "confirmed";
      // Only the newest runs: the state above already counted the older ones.
      if ((kase.evidence as unknown[]).length > FLAKE_EVIDENCE_KEPT) (kase.evidence as unknown[]).shift();
      if (recent) (kase.cost72h as { redBuilds: number }).redBuilds += 1;
      const day = utcDay(stamp(spec.finishedAt));
      (metrics[day] ??= { knownFlakeReds: 0, parkedOnFlake: 0 }).knownFlakeReds += 1;
      continue;
    }
    if (spec.passed) {
      // Once main is red only the fix turns it green: a merge from just before
      // the breaking one can still finish green after the red, and that says
      // nothing about the regression.
      if (main.state === "red" && spec.fixes === null) continue;
      main = main.state === "green" ? { ...main, build: spec.number } : { state: "green", since: stamp(spec.finishedAt), build: spec.number };
      continue;
    }
    // A merge held on the open regression fails again: main stays red since the first red, on the newest build.
    main = main.state === "red" ? { ...main, build: spec.number } : { state: "red", since: stamp(spec.finishedAt), build: spec.number };
    const incident = spec.incident!;
    const key = `regression:${incident.test}`;
    const fixed = incident.fixAt <= elapsed;
    const prior = cases[key];
    const cost = { redBuilds: 0, mainReds: (prior?.cost72h as { mainReds: number } | undefined)?.mainReds ?? 0, dequeues: 0 };
    if (recent) cost.mainReds += 1;
    cases[key] = {
      kind: "regression",
      state: fixed ? "fixed" : "fixing",
      evidence: [...((prior?.evidence as unknown[] | undefined) ?? []), evidence].slice(-FLAKE_EVIDENCE_KEPT),
      cost72h: cost,
      issue: null,
      pr: null,
      fixAttempts: 1,
      unparks: {},
      // The fix's own build: with several coders PR builds start in between, so it is not simply the next number.
      ...(fixed ? { fixedAt: { build: fixBuild.get(incident)!, at: stamp(incident.fixAt) } } : {}),
    };
    // The doctor holds the case under a lease while main is red; the lease goes with the fix.
    if (!fixed) leases[key] = { run: runOf(doctor), loop: doctor, pid: 4242, host: HOST, expiresAt: stamp(elapsed + LEASE_MS) };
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

/**
 * The seed a project's streams draw from: the world's, salted with the
 * project's id. Every stream is keyed by kind and index alone, so without the
 * salt each project's first coder (and its sentinel) would draw the same
 * numbers and move in step with every other project's.
 */
function projectSeed(spec: CrewSpec, seed: number): number {
  let hash = seed >>> 0;
  for (let position = 0; position < spec.id.length; position++) hash = Math.imul(hash ^ spec.id.charCodeAt(position), 16_777_619) >>> 0;
  return hash;
}

/**
 * The project's facts at real time `nowMs`, `elapsed` simulated ms into a
 * world of `seed`, with the operator's roster `changes` applied as their
 * times come (#104); without any, the spec's crew as it always was.
 */
export function crewFacts(spec: CrewSpec, seed: number, elapsed: number, nowMs: number, changes: readonly RosterChange[] = []): DemoProjectFacts {
  const stamp = stamperOf(elapsed, nowMs);
  const now = stamp(elapsed);
  const sim = simulate(spec, projectSeed(spec, seed), elapsed, changes);
  const { tickets, units, sightings, incidents } = sim;
  const roster = rosterOf(spec, sim.coders.map((coder) => coder.name));
  const base = spec.baseBranch;
  /** A ticket as a person reads it on the project's tracker: `#12`, `POC-12`. PRs stay `#n`: they are GitHub's everywhere. */
  const ref = (number: number): string => `${spec.tracker.prefix}${number}`;

  // In merge order: with several coders, claim order is not merge order.
  const merged = tickets.filter((ticket) => ticket.mergeAt <= elapsed).sort((left, right) => left.mergeAt - right.mergeAt || left.seq - right.seq);
  const checkIns = checkInStarts(merged);
  /** When the verifier finishes a merge's check-in number `index`: the minute of work its loop shows, then the result. */
  const checkInEnd = (ticket: Ticket, index: number): number => checkIns.get(ticket)![index]! + CHECK_IN_MS;
  const lastCheckIn = CHECK_INS.length - 1;
  // By position, not name: every coder that ever claimed, a removed one and a name added back included.
  const byCoder = new Map<number, Ticket[]>();
  for (const ticket of tickets) {
    const own = byCoder.get(ticket.position);
    if (own === undefined) byCoder.set(ticket.position, [ticket]);
    else own.push(ticket);
  }
  const ticketsOf = (position: number): Ticket[] => byCoder.get(position) ?? [];

  /* ------------------------------------------------------------ journal */
  const entries: { at: number; issue: number; loop: string; title: string; outcome: string }[] = [
    ...merged.map((ticket) => ({ at: ticket.mergeAt, issue: ticket.issue.number, loop: ticket.coder, title: ticket.issue.title, outcome: "merged" })),
    ...(spec.triager === null
      ? []
      : units
          .filter((unit) => unit.endAt <= elapsed)
          .map((unit) => ({ at: unit.endAt, issue: unit.issue.number, loop: spec.triager!, title: unit.issue.title, outcome: "routed (1 ticket)" }))),
    ...(spec.sentinel === null
      ? []
      : sightings
          .filter((sighting) => sighting.issue !== null)
          .map((sighting) => ({ at: sighting.issue!.filedAt, issue: sighting.issue!.number, loop: spec.sentinel!, title: sighting.issue!.title, outcome: "filed" }))),
    ...(spec.verifier === null
      ? []
      : merged
          .filter((ticket) => checkInEnd(ticket, lastCheckIn) <= elapsed)
          .map((ticket) => ({ at: checkInEnd(ticket, lastCheckIn), issue: ticket.issue.number, loop: spec.verifier!, title: ticket.issue.title, outcome: "verified" }))),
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

  /* ------------------------------------------------------------- coders */
  const fixerOf = (coder: string): string => (spec.medic === null ? `${coder} is fixing it` : `the pr-medic ${spec.medic} has it`);
  interface CoderState {
    name: string;
    active: Ticket | null;
    phase: Phase | null;
    activeState: PullState | null;
    branch: string | null;
  }
  const coderStates: CoderState[] = [];
  const coderLoops: RuntimeLoop[] = sim.coders.map(({ name, position, joinedAt }) => {
    const own = ticketsOf(position);
    const lastTicket = own.at(-1);
    const active = lastTicket !== undefined && lastTicket.mergeAt > elapsed ? lastTicket : null;
    const ownMerged = active === null ? own : own.slice(0, -1);
    const phase: Phase | null =
      active === null ? null : ([...PHASES].reverse().find((entry) => active.phaseAt[entry] <= elapsed) ?? "select");
    const activeState = active === null ? null : pullStateAt(active, elapsed);
    const detail = activeState === "failing" ? `CI is red on PR #${active!.pr}; ${fixerOf(name)}` : "waiting on CI";
    const branch = active === null ? null : branchOf(active);
    coderStates.push({ name, active, phase, activeState, branch });
    const history: IssueHistoryView[] = [
      ...(active === null
        ? []
        : [
            {
              issue: active.issue.number,
              state: phase === "finish" ? ("pr" as const) : ("active" as const),
              pr: phase === "finish" ? active.pr : null,
              draft: false,
              title: active.issue.title,
              detail: phase === "finish" ? detail : null,
              block: null,
              at: stamp(phase === "finish" ? active.prOpenAt : active.claimAt),
            },
          ]),
      ...ownMerged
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
    const lastEvent =
      active === null
        ? lastTicket === undefined
          ? { name: "loop.started", at: stamp(joinedAt) }
          : { name: "pr.merged", at: stamp(lastTicket.mergeAt), detail: `PR #${lastTicket.pr}` }
        : phase === "finish"
          ? { name: "pr.opened", at: stamp(active.prOpenAt), detail: `PR #${active.pr}` }
          : { name: "phase.started", at: stamp(active.phaseAt[phase!]), detail: phase! };
    return runningLoop({
      name,
      run: runOf(name),
      worktree: worktreeOf(spec, name),
      repoUrl: spec.repoUrl,
      now,
      branch,
      stage: active === null ? "gate" : "iteration",
      iteration: { index: own.length === 0 ? 1 : active === null ? own.length + 1 : own.length, max: null },
      lastEvent,
      phase,
      lastIterationEndAt: ownMerged.length === 0 ? null : stamp(ownMerged.at(-1)!.mergeAt),
      issue: active?.issue.number ?? null,
      history,
      actors:
        active === null
          ? []
          : [
              orchestratorActor({
                invocation: `inv-${active.issue.number}`,
                startedAt: stamp(active.claimAt),
                lastAction: phase === "finish" ? detail : `${PHASE_LABELS[phase!].toLowerCase()} ${ref(active.issue.number)}`,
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
  });
  const actives = coderStates.filter((state) => state.active !== null);

  /* ------------------------------------------------------------- the crew */
  const crewLoop = (name: string, work: Work, triage: RuntimeLoop["triage"]): RuntimeLoop => {
    const current = work.current;
    const iteration = { index: Math.max(1, current === null ? work.started + 1 : work.started), max: null };
    return runningLoop({
      name,
      run: runOf(name),
      worktree: worktreeOf(spec, name),
      repoUrl: spec.repoUrl,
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
  const loops: RuntimeLoop[] = [...coderLoops];
  if (spec.medic !== null) {
    const fixes = tickets.filter((ticket) => ticket.red && ticket.mediStartAt <= elapsed).sort((left, right) => left.mediStartAt - right.mediStartAt);
    loops.push(
      crewLoop(
        spec.medic,
        workOf(fixes.map((ticket) => ({ startAt: ticket.mediStartAt, endAt: ticket.mediEndAt, issue: ticket.issue.number, lastAction: `fixing CI on PR #${ticket.pr}` })), elapsed),
        null,
      ),
    );
  }
  if (spec.doctor !== null) {
    const work = workOf(
      incidents
        .filter((incident) => incident.redAt <= elapsed)
        .map((incident) => ({ startAt: incident.redAt, endAt: incident.fixAt, issue: null, lastAction: `watching ${base}: holding regression:${incident.test}` })),
      elapsed,
    );
    loops.push(crewLoop(spec.doctor, work, null));
  }
  if (spec.triager !== null) {
    const work = workOf(
      units.map((unit) => ({ startAt: unit.startAt, endAt: unit.endAt, issue: unit.issue.number, lastAction: `triaging ${ref(unit.issue.number)}` })),
      elapsed,
    );
    const triage = {
      writesLastHour: units.filter((unit) => unit.endAt <= elapsed && unit.endAt > elapsed - HOUR).length,
      maxWrites: TRIAGE_MAX_WRITES,
      units: [],
    };
    loops.push(crewLoop(spec.triager, work, triage));
  }
  if (spec.sentinel !== null) {
    const work = workOf(
      sightings.map((sighting) => ({ startAt: sighting.observedAt, endAt: sighting.observedAt + FILE_MS, issue: null, lastAction: `drafting a ticket for "${sighting.title}"` })),
      elapsed,
    );
    loops.push(crewLoop(spec.sentinel, work, null));
  }
  if (spec.verifier !== null) {
    const work = merged
      .flatMap((ticket) =>
        CHECK_INS.map((hours, index) => {
          const at = checkIns.get(ticket)![index]!;
          return { startAt: at, endAt: at + CHECK_IN_MS, issue: ticket.issue.number, lastAction: `${hours}h check-in on PR #${ticket.pr}` };
        }),
      )
      .filter((checkIn) => checkIn.startAt <= elapsed)
      .sort((left, right) => left.startAt - right.startAt);
    loops.push(crewLoop(spec.verifier, workOf(work, elapsed), null));
  }

  /* ------------------------------------------------------------ verifier */
  const allWatches: FollowingWatchView[] = merged
    // A watch opens once the merge has deployed: before that there is no deploy to follow.
    // Finished watches stay as the live store keeps them, up to FINISHED_WATCHES_KEPT below.
    .filter((ticket) => spec.verifier !== null && ticket.mergeAt + DEPLOY_MS <= elapsed)
    .map((ticket): FollowingWatchView => {
      const deployAt = ticket.mergeAt + DEPLOY_MS;
      // A check-in counts once its minute of work ends, as the verifier loop above shows it running until then.
      const done = CHECK_INS.filter((_, index) => checkInEnd(ticket, index) <= elapsed).length;
      const finished = done === CHECK_INS.length;
      const next = finished ? null : CHECK_INS[done]!;
      return {
        pr: ticket.pr,
        ticket: ticket.issue.number,
        ticketRef: ref(ticket.issue.number),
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
          ? { verdict: "ok", reason: `${ref(ticket.issue.number)} behaves as its acceptance criteria say in production.`, act: false, wouldHaveBeen: null }
          : null,
        wouldBe: [],
        notVerifiableLive: [],
      };
    })
    .sort(compareWatches);
  // In-progress watches sort first and finished ones newest first, so this keeps every watch in progress and the newest finished.
  const inProgress = allWatches.filter((watch) => watch.state === "in-progress").length;
  const watches = allWatches.slice(0, inProgress + FINISHED_WATCHES_KEPT);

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
        ticket: sighting.issue === null ? null : ref(sighting.issue.number),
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
  const sentinel =
    spec.sentinel === null
      ? null
      : {
          rules,
          issues: {
            version: 1 as const,
            // The newest rows only; today's count reads every row, so a cap never undercounts it.
            issues: rows.slice(0, SENTINEL_ROWS_KEPT),
            today: { day: today, filed: rows.filter((row) => row.state === "filed" && utcDay(row.updatedAt) === today).length, alerted: false },
          },
        };

  /* ------------------------------------------------------- notifications */
  // A red main is one cause every PR waits on, which the live harness pages
  // as `shared-blocker` (not `ci-incident`, its infrastructure-incident kind),
  // to every coder. The sentinel raises no alert per filing: its
  // `sentinel-alert` is the daily-cap page, and the demo's cap is never reached.
  const blockerAlerts: DemoAlert[] = incidents
    .filter((incident) => incident.redAt <= elapsed)
    .map((incident) => ({
      at: incident.redAt,
      kind: "shared-blocker",
      subject: `${base} is red`,
      body: `${incident.test} fails on ${base}; ${spec.doctor} holds regression:${incident.test}, and every PR waits on it.`,
      priority: "high",
      ticket: null,
      iteration: incident.index + 1,
    }));
  const notifications: Record<string, string> = Object.fromEntries(roster.map(({ name }) => [name, ""]));
  for (const { name, position } of sim.coders) {
    const alerts: DemoAlert[] = ticketsOf(position).flatMap((ticket) => {
      const about = { ticket: ticket.issue.number, iteration: ticket.index + 1 };
      return [
        ...(ticket.prOpenAt <= elapsed
          ? [{ at: ticket.prOpenAt, kind: "pr-opened", subject: `PR #${ticket.pr} opened`, body: `PR #${ticket.pr} for ${ref(ticket.issue.number)}: ${ticket.issue.title}`, priority: "normal" as const, ...about }]
          : []),
        ...(ticket.red && ticket.failAt <= elapsed
          ? [{ at: ticket.failAt, kind: "gate-failure", subject: `CI is red on PR #${ticket.pr}`, body: spec.medic === null ? `${ticket.test} failed; ${name} fixes it.` : `${ticket.test} failed; the pr-medic ${spec.medic} takes it.`, priority: "high" as const, ...about }]
          : []),
        ...(ticket.mergeAt <= elapsed
          ? [{ at: ticket.mergeAt, kind: "pr-merged", subject: `PR #${ticket.pr} merged`, body: `PR #${ticket.pr} for ${ref(ticket.issue.number)} landed on ${base}.`, priority: "normal" as const, ...about }]
          : []),
      ];
    });
    notifications[name] = notificationText(runOf(name), [...alerts, ...blockerAlerts], stamp, NOTIFICATIONS_KEPT);
  }

  /* ------------------------------------------------------------ snapshot */
  const prs: PullStatusView[] = [
    ...actives
      .filter((state) => state.activeState !== null)
      .map((state) => ({ issue: state.active!.issue.number, pr: state.active!.pr, state: state.activeState!, draft: false, mergedAt: null })),
    // The newest merges only: the backlog marks a shipped ticket merged from them, and it draws no more than the last few done.
    ...merged.slice(-MERGED_PRS_KEPT).map((ticket) => ({ issue: ticket.issue.number, pr: ticket.pr, state: "merged" as const, draft: false, mergedAt: stamp(ticket.mergeAt) })),
  ];
  // The open PRs as the side panel lists them: each coder's PR in hand, newest first.
  const pulls: PullRowView[] = actives
    .filter((state) => state.activeState !== null)
    .map((state) => {
      const ticket = state.active!;
      // A made-up diffstat, fixed per PR: drawn from the PR's number so it never changes between reads.
      const draw = streamOf(seed, STREAM.pulls, ticket.pr);
      const additions = 12 + Math.floor(draw() * 380);
      const deletions = Math.floor(draw() * additions * 0.6);
      return {
        number: ticket.pr,
        title: ticket.issue.title,
        state: state.activeState!,
        draft: false,
        head: branchOf(ticket),
        author: "example-bot",
        review: state.activeState === "green" || state.activeState === "queued" ? ("approved" as const) : null,
        additions,
        deletions,
        closes: [ticket.issue.number],
        updatedAt: stamp(Math.min(elapsed, Math.max(ticket.prOpenAt, ticket.red && ticket.mediEndAt <= elapsed ? ticket.mediEndAt : ticket.prOpenAt))),
      };
    })
    .sort((left, right) => right.number - left.number);
  // After the loops' own, which are the newest: the PRs that were open before any of them.
  pulls.push(
    ...(spec.standingPulls ?? []).map((pull, index) => ({
      number: Math.max(1, spec.firstPr - 1 - index),
      title: pull.title,
      state: pull.state,
      draft: pull.draft ?? false,
      head: pull.head,
      author: pull.author,
      review: pull.review,
      additions: pull.additions,
      deletions: pull.deletions,
      closes: [],
      updatedAt: stamp(elapsed - pull.idleHours * HOUR),
    })),
  );
  const snapshot: RuntimeSnapshot = {
    roster,
    loops,
    reconciliation: {
      orphaned: (spec.strays?.orphaned ?? []).map((folder) => `/home/demo/worktrees/${spec.id}/${folder}`),
      prunable: (spec.strays?.prunable ?? []).map((folder) => `/home/demo/worktrees/${spec.id}/${folder}`),
    },
    claims: {
      leases: actives.map((state) => ({
        issue: state.active!.issue.number,
        run: runOf(state.name),
        loop: state.name,
        owner: `${state.name}@${HOST}`,
        host: HOST,
        worktree: worktreeOf(spec, state.name),
        branch: state.branch,
        claimedAt: stamp(state.active!.claimAt),
        heartbeatAt: now,
        expiresAt: stamp(elapsed + LEASE_MS),
      })),
      github: actives.map((state) => ({ issue: state.active!.issue.number, title: state.active!.issue.title, loop: state.name })),
    },
    frontier: { readAt: now, view: frontierView(spec, sim, actives, merged, elapsed), problem: null, prs, pulls, pullsProblem: null },
    ...(spec.verifier === null ? {} : { following: { readAt: now, view: { version: 1 as const, watches }, problem: null } }),
    tracker: spec.tracker,
    plugins: [],
  };

  return {
    project: { id: spec.id, path: spec.path, addedAt: stamp(0), source: "local" },
    snapshot,
    controls: Object.fromEntries(roster.map(({ name }) => [name, idleControls(name, runOf(name))])),
    setup: { project: spec.id, status: "ready", baseBranch: base, pr: null },
    sleep: { asleep: false, since: null, why: null, by: null, until: null, problem: null },
    ciStore: spec.doctor === null ? null : ciStoreOf(spec, spec.doctor, sim, elapsed, stamp, nowMs),
    ...(spec.doctor === null ? {} : { ciWaits: ciWaitsOf(sim, elapsed) }),
    notifications,
    sentinel,
    reviewer: null,
  };
}

/** Where a loop of serial units stands at `elapsed`: units in time order, each from `startAt` to `endAt`. */
function workOf(
  units: readonly { startAt: number; endAt: number; issue: number | null; lastAction: string }[],
  elapsed: number,
): Work {
  const started = units.filter((unit) => unit.startAt <= elapsed);
  const current = started.find((unit) => unit.endAt > elapsed) ?? null;
  // A loop, not `Math.max(...)`: over a long visit there are thousands of units.
  let lastEndAt: number | null = null;
  for (const unit of started) if (unit.endAt <= elapsed && (lastEndAt === null || unit.endAt > lastEndAt)) lastEndAt = unit.endAt;
  return {
    started: started.length,
    current: current === null ? null : { issue: current.issue, startAt: current.startAt, lastAction: current.lastAction },
    lastEndAt,
  };
}

/** The median of `values`, to one decimal; null when there are none. */
function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  const value = sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return Math.round(value * 10) / 10;
}

/**
 * What the coders' iterations waited on CI and on the queue, as the live read
 * folds it from their logs: a ticket waited from its PR's opening to green on
 * CI, then from green to its merge on the queue.
 */
function ciWaitsOf(sim: Simulation, elapsed: number): NonNullable<DemoProjectFacts["ciWaits"]> {
  const window = (length: number) => {
    const within = (at: number): boolean => at <= elapsed && at > elapsed - length;
    // Each wait counts in the window it ended in: CI's at green, whether or not the PR has merged yet; the queue's at the merge.
    const ci = sim.tickets.filter((ticket) => within(ticket.greenAt)).map((ticket) => (ticket.greenAt - ticket.prOpenAt) / MINUTE);
    const queue = sim.tickets
      .filter((ticket) => within(ticket.mergeAt))
      .map((ticket) => (ticket.mergeAt - ticket.greenAt) / MINUTE)
      .filter((minutes) => minutes > 0);
    return { ciIterations: ci.length, ciMinutes: median(ci), queueIterations: queue.length, queueMinutes: median(queue) };
  };
  return { day: window(DAY_MS), week: window(7 * DAY_MS), unreadable: [] };
}

/** The backlog as `frontier/next-tasks.ts` would draw it: the open sets under their specs, every coder's ticket in flight, the last merges. */
function frontierView(
  spec: CrewSpec,
  sim: Simulation,
  actives: readonly { name: string; active: Ticket | null }[],
  merged: readonly Ticket[],
  elapsed: number,
): FrontierView {
  // An issue whose triage unit is still running is not ready yet.
  const readyIssues = sim.ready.filter((issue) => issue.readyAt! <= elapsed);
  const untriagedIssues = [...sim.ready.filter((issue) => issue.readyAt! > elapsed), ...sim.untriaged].sort((left, right) => left.number - right.number);
  const untriaged = untriagedIssues.map((issue) => ({ number: issue.number, title: issue.title }));
  const inFlight = actives.map((state) => ({ name: state.name, issue: state.active!.issue }));

  type Node = FrontierView["tree"][number]["roots"][number];
  const nodeOf = (issue: Issue, state: Node["state"], detail: string | null, human: Node["human"]): Node => ({
    number: issue.number,
    title: issue.title,
    state,
    detail,
    human,
    stuck: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    children: [],
  });
  // Every open ticket, with the spec it is written under.
  const open: { group: number | null; node: Node }[] = [
    ...inFlight.map(({ name, issue }) => ({ group: issue.group, node: nodeOf(issue, "in-flight", `${name}-wip`, null) })),
    ...readyIssues.map((issue) => ({ group: issue.group, node: nodeOf(issue, "ready", null, null) })),
    ...untriagedIssues.map((issue) => ({ group: issue.group, node: nodeOf(issue, "open", null, "untriaged") })),
  ];
  // A spec is open while one of its tickets is; its shipped tickets are drawn done beside them.
  const openGroups = [...new Set(open.map((entry) => entry.group).filter((group): group is number => group !== null))].sort((left, right) => left - right);
  const doneOf = new Map<number, Node[]>(openGroups.map((group) => [group, []]));
  for (const ticket of merged) {
    const group = ticket.issue.group;
    if (group !== null) doneOf.get(group)?.push(nodeOf(ticket.issue, "done", null, null));
  }
  const specTickets = new Map(openGroups.map((group) => [group, specTicketOf(spec, group)]));
  const specGroups: FrontierView["tree"] = openGroups.map((group) => {
    const roots = [...doneOf.get(group)!, ...open.filter((entry) => entry.group === group).map((entry) => entry.node)].sort((left, right) => left.number - right.number);
    return {
      spec: { ...specTickets.get(group)!, state: "open" as const, detail: null, stuck: null, blockers: [] },
      under: null,
      subSpecs: [],
      total: roots.length,
      complete: false,
      specStillOpen: true,
      roots,
    };
  });
  const standalone: Node[] = [
    ...open.filter((entry) => entry.group === null).map((entry) => entry.node),
    ...merged
      .filter((ticket) => ticket.issue.group === null)
      .slice(-3)
      .map((ticket) => nodeOf(ticket.issue, "done", null, null)),
  ];
  const specOf = (issue: Issue): FrontierView["ready"][number]["spec"] => (issue.group === null ? null : specTickets.get(issue.group)!);
  return {
    ready: readyIssues.map((issue) => ({ spec: specOf(issue), staffingGroup: null, waiting: 0, tickets: [{ number: issue.number, title: issue.title, frees: 0, stuck: null }] })),
    occupied: [],
    specs: openGroups.map((group) => ({ ...specTickets.get(group)!, children: doneOf.get(group)!.length + open.filter((entry) => entry.group === group).length })),
    inFlight: inFlight.map(({ name, issue }) => ({ number: issue.number, title: issue.title, loop: name, claim: `${name}-wip`, queued: false })),
    blocked: [],
    gates: [],
    stuck: [],
    tree: [
      ...specGroups,
      ...standalone.map((node) => ({ spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [node] })),
    ],
    stuckReasons: [],
    untriaged,
    triage: { staffing: 0, routing: 0, intake: untriaged.length, oversize: 0, rescue: 0 },
    human: untriaged.map((ticket) => ({ ...ticket, reason: "untriaged" as const })),
    dropped: [],
  };
}
