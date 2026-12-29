import { afterEach, describe, expect, it } from "vitest";

import { overviewOf } from "../overview";
import type {
  Dashboard,
  DashboardLoop,
  FrontierTreeNode,
  PullCap,
  FrontierView,
  LoopRole,
  ParkReason,
  PullStatusView,
  StuckReason,
  TicketTrailView,
  TrackerLinkView,
} from "../contracts";
import {
  agentLine,
  attention,
  pipeline,
  labelSteps,
  type PipelineRow,
  queueGroups,
  shipBuckets,
  stageHealth,
  type TicketChip,
  projectSummaries,
  projectSummary,
  remember,
  sampleOf,
  segmentPlace,
  segmentWord,
  ticketAsks,
  type Sample,
  timelineAxis,
  tracks,
  chipTrail,
  ticketNow,
  cardLabel,
  cardStatus,
  stoppedTickets,
  ticketWrong,
  TRAIL_STEPS,
} from "./factory-views-model";
import type { NextActor } from "./blocked-model";
import type { ProjectRead } from "./factory-model";
import { setTrackerLinks } from "./issue-link";

const NOW = Date.parse("2026-10-13T14:00:00Z");

/** Every field spelled out, so a field added to `DashboardLoop` fails to compile here rather than reach a view undefined. */
const loop = (name: string, role: LoopRole, over: Partial<DashboardLoop> = {}): DashboardLoop => ({
  loop: name,
  role,
  case: null,
  present: true,
  worktree: `/checkout/${name}`,
  loopStatus: "running",
  worktreeStatus: "live",
  branch: null,
  supervisor: "alive",
  run: null,
  issue: null,
  iteration: null,
  stage: null,
  phase: null,
  resumedAt: null,
  stopReason: null,
  stateProblem: null,
  heartbeat: null,
  lastEvent: null,
  repoUrl: "https://github.com/o/r",
  presence: null,
  issueTitle: null,
  actors: [],
  presenceProblem: null,
  claims: [],
  usage: null,
  journal: null,
  timeline: null,
  runnerFailure: { state: "none", reason: null, current: false },
  triage: null,
  ...over,
});

const idle = { loopStatus: "idle", lastEvent: { name: "frontier-wait", at: "2026-10-13T13:59:00Z" } } as const;
const dead = { supervisor: "dead", loopStatus: "interrupted", stage: "stopped" } as const;

const node = (number: number, state: FrontierTreeNode["state"], over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
  number,
  title: `ticket ${number}`,
  state,
  stuck: null,
  detail: null,
  otherBlockers: [],
  heldBy: null,
  frees: 0,
  human: null,
  children: [],
  ...over,
});

const frontier = (over: Partial<FrontierView> = {}): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
  ...over,
});

const fullDashboard = (loops: DashboardLoop[], view: FrontierView = frontier(), prs: PullStatusView[] = []): Dashboard => ({
  generatedAt: "2026-10-13T14:00:00.000Z",
  loops,
  reconciliation: { orphaned: [], prunable: [] },
  unattributed: [],
  ownership: { issues: [], contested: [], sources: { leases: "ok", github: "ok" } },
  frontier: { readAt: "2026-10-13T14:00:00.000Z", view, problem: null, prs },
  ciHealth: null,
  following: null,
  learnings: null,
});

/**
 * A project's read as the floor holds it (#67): the overview `GET /api/loops`
 * answers, beside the full frontier `GET /api/frontier` answers.
 */
const snapshot = (loops: DashboardLoop[], view: FrontierView = frontier(), prs: PullStatusView[] = []): Omit<ProjectRead, "id"> => {
  const full = fullDashboard(loops, view, prs);
  return { outcome: { state: "read" }, dashboard: overviewOf(full), frontier: full.frontier };
};

const roots = (...nodes: FrontierTreeNode[]): FrontierView["tree"] => [
  { spec: null, under: null, subSpecs: [], total: nodes.length, complete: false, specStillOpen: false, roots: nodes },
];

const inFlight = (number: number, owner: string | null) => ({
  number,
  title: `ticket ${number}`,
  loop: owner,
  claim: owner === null ? "PR #9" : `${owner}-wip`,
  queued: true,
});

describe("an agent's line", () => {
  it("writes out what a busy agent is on and drops a quiet agent's stale ticket", () => {
    expect(agentLine("loggd", loop("ralph", "coder", { issue: 7, issueTitle: "fix it", phase: "review" }), null, NOW)).toMatchObject({
      state: "working",
      issue: 7,
      title: "fix it",
      issueUrl: "https://github.com/o/r/issues/7",
      doing: "review",
    });
    expect(
      agentLine("loggd", loop("rulo", "coder", { issue: 8, lastEvent: { name: "pr-wait", at: "2026-10-13T13:50:00Z" } }), null, NOW),
    ).toMatchObject({ state: "waiting", issue: 8, doing: "PR wait" });
    expect(agentLine("loggd", loop("remo", "coder", { ...idle, issue: 9 }), null, NOW)).toMatchObject({
      state: "idle",
      issue: null,
      doing: "nothing to take",
    });
    expect(agentLine("loggd", loop("rita", "coder", dead), null, NOW)).toMatchObject({ state: "down", doing: "not running" });
  });

  it("says the cap on open pull requests is what a coder with no ticket waits on (#928)", () => {
    const cap = { max: 6, open: 6, pulls: 5, claims: 1 };
    const looking = { ...idle, stage: "gate" } as const;
    const doing = (role: Parameters<typeof loop>[1], over: Parameters<typeof loop>[2], count?: PullCap) => agentLine("loggd", loop("remo", role, over), null, NOW, count).doing;
    expect(doing("coder", looking, cap)).toContain("6 of 6 open");
    expect(doing("coder", looking, { unread: "HTTP 502" })).toContain("not counted");
    for (const said of [doing("coder", looking), doing("coder", looking, { ...cap, open: 5 }), doing("triager", looking, cap)]) expect(said).toBe("nothing to take");
    expect(doing("coder", { issue: 7, phase: "review" }, cap)).toBe("review");
  });
});

describe("the projects", () => {
  it("puts the busiest live project first and folds the ones with nothing running", () => {
    const { live, dormant } = projectSummaries(
      [
        { id: "quiet", ...snapshot([loop("ralph", "coder", idle)]) },
        { id: "busy", ...snapshot([loop("ralph", "coder", { issue: 1 }), loop("rita", "coder", dead)], frontier({ inFlight: [inFlight(1, "ralph")], tree: roots(node(1, "in-flight"), node(2, "ready")) })) },
        { id: "gone", ...snapshot([loop("ralph", "coder", dead)]) },
        { id: "slow", outcome: { state: "loading" }, dashboard: null, frontier: null },
        { id: "refused", outcome: { state: "failed", message: "HTTP 500" }, dashboard: null, frontier: null },
      ],
      NOW,
    );
    expect(live.map((project) => project.id)).toEqual(["busy", "quiet", "refused", "slow"]);
    expect(live.map((project) => project.outcome)).toEqual([
      { state: "read" },
      { state: "read" },
      { state: "failed", message: "HTTP 500" },
      { state: "loading" },
    ]);
    expect(dormant.map((project) => project.id)).toEqual(["gone"]);
    expect(live[0]).toMatchObject({ busy: 1, states: { working: 1, down: 1 }, tickets: { working: 1, queued: 1 } });
    expect(live[0]!.agents.map((agent) => agent.loop)).toEqual(["ralph", "rita"]);
  });
});

describe("the attention inbox", () => {
  it("asks for the operator on a blocked agent, and counts the tickets that wait on a person by project and reason", () => {
    const reads = [
        {
          id: "loggd",
          ...snapshot(
            [
              loop("ralph", "coder", { issue: 1, lastEvent: { name: "phase", at: "2026-10-13T13:58:00Z" } }),
              loop("rafa", "coder", { issue: 2, lastEvent: { name: "phase", at: "2026-10-13T13:59:00Z" } }),
              loop("rulo", "coder", { loopStatus: "blocked", stopReason: { kind: "blocked", why: "tests red", at: "2026-10-13T13:00:00Z" } }),
              loop("tria", "triager", idle),
              loop("rita", "coder", dead),
            ],
            frontier({
              human: [
                { number: 5, title: "ticket 5", reason: "needs-info" },
                { number: 6, title: "ticket 6", reason: "held" },
              ],
              tree: roots(
                node(7, "blocked", { stuck: "ralph-blocked" }),
                node(8, "done", { stuck: "ralph-blocked" }),
                node(4, "open", { stuck: "rafa-blocked" }),
              ),
            }),
          ),
        },
    ];
    const groups = attention(reads, NOW);
    expect(groups["needs-you"].map((item) => [item.loop, item.why])).toEqual([["rulo", "tests red"]]);
    // A held ticket asks nothing; a closed one is not stuck any more.
    expect(ticketAsks(reads, NOW).map((ask) => [ask.why, ask.tickets.map((ticket) => [ticket.number, ticket.detail]), ask.href])).toEqual([
      ["waits on its reporter", [[5, null]], "/p/loggd/backlog"],
      ["stuck on a blocked label", [[4, "no block reason found"], [7, "no block reason found"]], "/p/loggd/backlog"],
    ]);
    // The freshest moving agent first.
    expect(groups.moving.map((item) => item.loop)).toEqual(["rafa", "ralph"]);
    expect(groups.idle.map((item) => item.loop)).toEqual(["tria"]);
    expect(groups.down.map((item) => item.loop)).toEqual(["rita"]);
  });
});

describe("a ticket's link and number, whichever project the page opened last (#1364)", () => {
  const linear: TrackerLinkView = { kind: "linear", prefix: "ACM-", link: "https://linear.app/acme/issue/ACM-{n}" };
  const github: TrackerLinkView = { kind: "github", prefix: "#", link: "https://github.com/o/r/issues/{n}" };
  afterEach(() => setTrackerLinks(null));

  it.each<[string, TrackerLinkView | undefined, TrackerLinkView, string, string]>([
    ["GitHub after Linear", github, linear, "#", "https://github.com/o/r/issues/"],
    ["no tracker named after Linear", undefined, linear, "#", "https://github.com/o/r/issues/"],
    ["Linear after GitHub", linear, github, "ACM-", "https://linear.app/acme/issue/ACM-"],
  ])("%s", (_, own, last, prefix, page) => {
    setTrackerLinks(last);
    const read = snapshot([loop("ralph", "coder", { issue: 7, issueTitle: "fix it" })], frontier({ tree: roots(node(5, "open", { human: "needs-info" })) }));
    const { tracker: _none, ...rest } = read.dashboard!;
    const reads: ProjectRead[] = [{ id: "acme", ...read, dashboard: own === undefined ? rest : { ...rest, tracker: own } }];
    const line = { issue: 7, issueRef: `${prefix}7`, issueUrl: `${page}7`, hover: { ticket: `${prefix}7 fix it` } };
    expect(agentLine("acme", read.dashboard!.loops[0]!, own, NOW)).toMatchObject(line);
    expect(projectSummary(reads[0]!, NOW).agents).toMatchObject([line]);
    expect(ticketAsks(reads, NOW).flatMap((ask) => ask.tickets)).toMatchObject([{ number: 5, ref: `${prefix}5`, url: `${page}5` }]);
  });
});

describe("ticket asks on a parked ticket", () => {
  const park = (over: Partial<ParkReason> = {}): ParkReason => ({
    loop: "ralph",
    label: "ralph-blocked",
    pr: null,
    summary: "#700 to land",
    condition: { kind: "reference", ref: "#700" },
    since: "2026-10-13T13:00:00Z",
    budgetUntil: "2026-10-13T16:00:00Z",
    remainingSeconds: 7200,
    expired: false,
    escalatedAt: null,
    ...over,
  });
  const reason = (number: number, parked: ParkReason | null): StuckReason => ({
    number,
    title: `ticket ${number}`,
    kind: "migration",
    reason: null,
    pr: null,
    migration: null,
    at: null,
    park: parked,
  });

  it("asks nothing for a live park, and asks under its own reason for a spent one", () => {
    const reads = [
      {
        id: "loggd",
        ...snapshot(
          [loop("ralph", "coder", idle)],
          frontier({
            tree: roots(
              node(1, "blocked", { stuck: "ralph-blocked" }),
              node(2, "blocked", { stuck: "ralph-blocked" }),
              node(3, "blocked", { stuck: "ralph-blocked" }),
              node(4, "blocked", { stuck: "ralph-blocked" }),
              node(5, "blocked", { stuck: "ralph-blocked" }),
            ),
            stuckReasons: [
              reason(1, park()),
              reason(2, park({ expired: true, budgetUntil: "2026-10-13T13:30:00Z", remainingSeconds: 0 })),
              reason(3, park({ expired: true, escalatedAt: "2026-10-13T13:40:00Z", budgetUntil: "2026-10-13T13:30:00Z" })),
              // The view still says live, but the page's clock is past its budget.
              reason(4, park({ budgetUntil: "2026-10-13T13:59:00Z", condition: { kind: "label-removed", label: "needs-design" } })),
              reason(5, null),
            ],
          }),
        ),
      },
    ];
    expect(ticketAsks(reads, NOW).map((ask) => [ask.why, ask.tickets.map((ticket) => [ticket.number, ticket.detail])])).toEqual([
      ["needs a migration", [[5, "no block reason found"]]],
      [
        "park ran out",
        [
          [2, "park ran out: #700 to land never held"],
          [3, "park ran out: #700 to land never held · escalated"],
          [4, "park ran out: label needs-design removed never held"],
        ],
      ],
    ]);
  });
});

describe("ticket asks across projects", () => {
  const spent: ParkReason = {
    loop: "ralph",
    label: "ralph-blocked",
    pr: null,
    summary: "#700 to land",
    condition: { kind: "reference", ref: "#700" },
    since: "2026-10-13T13:00:00Z",
    budgetUntil: "2026-10-13T13:30:00Z",
    remainingSeconds: 0,
    expired: true,
    escalatedAt: null,
  };
  const block = (number: number, reason: string, over: Partial<StuckReason> = {}): StuckReason => ({
    number,
    title: `ticket ${number}`,
    kind: "other",
    reason,
    pr: null,
    migration: null,
    at: null,
    park: null,
    ...over,
  });
  // Listed against the order the asks come in, and each group's numbers too.
  const project = (id: string): ProjectRead => ({
    id,
    ...snapshot(
      [loop("ralph", "coder", idle)],
      frontier({
        human: [
          { number: 1, title: "ticket 1", reason: "untriaged" },
          { number: 2, title: "ticket 2", reason: "held" },
          { number: 3, title: "ticket 3", reason: "needs-info" },
          { number: 4, title: "ticket 4", reason: "ready-for-human" },
        ],
        stuckReasons: [
          block(5, "blocked: waits for #700", { park: spent }),
          block(9, "blocked: PR #90 red twice"),
          block(8, "blocked: pick one", { park: { ...spent, condition: { kind: "label-removed", label: "ralph-blocked" }, expired: false, budgetUntil: "2026-10-13T16:00:00Z" } }),
          block(10, "needs-migration: apply it by hand", { kind: "migration", migration: "migrations/7.sql" }),
        ],
        tree: roots(node(6, "in-flight")),
      }),
      [{ issue: 6, pr: 60, state: "green", draft: false, mergedAt: null, labels: ["hold"], branch: "ralph/6-x", waitsOn: null }],
    ),
  });

  it("asks project by project, what only a person can clear first, each ticket with its reason", () => {
    const one = [
      ["triaged for a person", [[4, null]]],
      ["waits on its reporter", [[3, null]]],
      ["needs a migration", [[10, "needs-migration: apply it by hand · migrations/7.sql"]]],
      [
        "stuck on a blocked label",
        [
          [8, "decide, then take `ralph-blocked` off: blocked: pick one"],
          [9, "blocked: PR #90 red twice"],
        ],
      ],
      ["a pull request needs a person", [[6, "`hold` is on PR #60"]]],
      ["park ran out", [[5, "park ran out: #700 to land never held · blocked: waits for #700"]]],
      // The held one, #2, asks nothing.
      ["untriaged, and no triager runs", [[1, null]]],
    ];
    const asks = ticketAsks([project("acme"), project("other")], NOW);
    expect(asks.map((ask) => [ask.project, ask.why, ask.tickets.map((ticket) => [ticket.number, ticket.detail])])).toEqual([
      ...one.map((ask) => ["acme", ...ask]),
      ...one.map((ask) => ["other", ...ask]),
    ]);
  });

  it("asks nothing until a project's two reads are in", () => {
    const read = project("acme");
    expect(ticketAsks([{ ...read, dashboard: null }], NOW)).toEqual([]);
    expect(ticketAsks([{ ...read, frontier: null }], NOW)).toEqual([]);
    expect(ticketAsks([{ ...read, frontier: { ...read.frontier!, view: null } }], NOW)).toEqual([]);
  });
});

describe("the pipeline", () => {
  it("stages each ticket and puts its agent on it, with the rest on the bench", () => {
    const prs: PullStatusView[] = [
      { issue: 2, pr: 20, state: "testing", draft: false, mergedAt: null },
      { issue: 9, pr: 90, state: "merged", draft: false, mergedAt: "2026-10-13T10:00:00Z" },
      { issue: 8, pr: 80, state: "merged", draft: false, mergedAt: "2026-10-10T10:00:00Z" },
    ];
    const [row] = pipeline(
      [
        {
          id: "loggd",
          ...snapshot(
            [
              loop("ralph", "coder", { issue: 1 }),
              loop("rulo", "coder", { issue: 2, lastEvent: { name: "pr-wait", at: "2026-10-13T13:50:00Z" } }),
              loop("medi", "pr-medic", { issue: 30, issueTitle: "tend PR" }),
              loop("tria", "triager", idle),
            ],
            frontier({
              inFlight: [inFlight(1, "ralph"), inFlight(2, "rulo")],
              tree: roots(node(1, "in-flight"), node(2, "in-flight"), node(3, "blocked"), node(4, "ready"), node(9, "done")),
            }),
            prs,
          ),
        },
        { id: "empty", ...snapshot([loop("ralph", "coder", dead)]) },
      ],
      NOW,
    );
    expect(row!.columns.queued.map((chip) => [chip.number, chip.held])).toEqual([
      [4, null],
      [3, "blocked behind another ticket"],
    ]);
    expect(row!.columns.coding.map((chip) => [chip.number, chip.agent?.loop])).toEqual([
      [1, "ralph"],
      [30, "medi"],
    ]);
    expect(row!.columns.review).toMatchObject([{ number: 2, agent: { loop: "rulo", state: "waiting" }, pr: { number: 20, state: "testing" } }]);
    expect(row!.columns.shipped).toMatchObject([{ number: 9, title: "ticket 9", pr: { number: 90, url: "https://github.com/o/r/pull/90" } }]);
    expect(row!.bench.map((agent) => agent.loop)).toEqual(["tria"]);
    expect(row!.columns.queued.map((chip) => chip.heldKind)).toEqual([null, "blocked"]);
    expect(row!.columns.shipped[0]!.shippedAt).toBe("2026-10-13T10:00:00Z");
    expect(row!.columns.coding[0]!.act).toMatchObject({ who: "loop", name: "ralph", running: true, line: "works on it" });
    expect(row!.columns.queued.map((chip) => chip.act)).toEqual([null, null]);
    expect(row!.columns.shipped[0]!.act).toBeNull();
  });

  describe("a pull request that closes a number", () => {
    const prs: PullStatusView[] = [
      { issue: 12, pr: 120, state: "testing", draft: false, mergedAt: null },
      { issue: 13, pr: 130, state: "failing", draft: false, mergedAt: null },
      { issue: 30, pr: 300, state: "testing", draft: false, mergedAt: null },
      { issue: 9, pr: 90, state: "merged", draft: false, mergedAt: "2026-10-13T10:00:00Z" },
    ];
    const rowOn = (tracker: TrackerLinkView | undefined): PipelineRow => {
      const read = snapshot(
        [loop("ralph", "coder", { issue: 12 }), loop("medi", "pr-medic", { issue: 30, issueTitle: "tend PR" })],
        frontier({
          inFlight: [inFlight(12, "ralph")],
          tree: roots(node(12, "in-flight"), node(13, "ready"), node(9, "done")),
        }),
        prs,
      );
      const dashboard = tracker === undefined ? read.dashboard! : { ...read.dashboard!, tracker };
      // The server ties PR #120's waits to ticket 12 by the same number.
      const trails: TicketTrailView[] = [
        {
          issue: 12,
          claimedAt: "2026-10-13T09:00:00Z",
          iterations: [{ loop: "ralph", iteration: 1, startedAt: "2026-10-13T09:00:00Z", endedAt: null, outcome: null }],
          waits: [{ pr: 120, mode: "ci", outcome: "red", seconds: 600, failed: ["test"], failedUrl: null, endedAt: "2026-10-13T10:00:00Z" }],
          bounces: 1,
        },
      ];
      return pipeline([{ id: "acme", ...read, dashboard, frontier: { ...read.frontier!, trails } }], NOW)[0]!;
    };
    const cards = (chips: readonly TicketChip[]) => chips.map((chip) => [chip.number, chip.pr?.number ?? null]);

    // Its numbers are GitHub's, so ACM-12 is not what PR #120 closes (#1281).
    const linear: TrackerLinkView = { kind: "linear", prefix: "ACM-", link: null };
    it("leaves a Linear project's claimed ticket in coding, with no PR", () => {
      expect(cards(rowOn(linear).columns.coding)).toContainEqual([12, null]);
    });
    it("puts no PR on a Linear project's queued ticket", () => {
      expect(cards(rowOn(linear).columns.queued)).toEqual([[13, null]]);
    });
    it("leaves a Linear ticket outside the tree in coding", () => {
      expect(cards(rowOn(linear).columns.coding)).toContainEqual([30, null]);
      expect(rowOn(linear).columns.review).toEqual([]);
    });
    it("ships nothing on a Linear project", () => {
      expect(rowOn(linear).columns.shipped).toEqual([]);
    });

    it("keeps a Linear ticket's iterations and drops the CI waits of that PR", () => {
      const claimed = rowOn(linear).columns.coding.find((chip) => chip.number === 12)!;
      expect(claimed.trail).toMatchObject({ iterations: 1, bounces: null, ciMs: 0 });
      expect(claimed.trail!.steps.map((step) => step.kind)).toEqual(["iteration"]);
      expect(ticketWrong(claimed, NOW)).toBeNull();
    });
    it("counts that PR's CI waits on GitHub", () => {
      const inReview = rowOn(undefined).columns.review.find((chip) => chip.number === 12)!;
      expect(inReview.trail).toMatchObject({ iterations: 1, bounces: 1, ciMs: 600_000 });
    });

    it.each<[string, TrackerLinkView | undefined]>([
      ["on GitHub", { kind: "github", prefix: "#", link: null }],
      ["with no tracker named", undefined],
    ])("counts for its ticket %s", (_, tracker) => {
      const { columns } = rowOn(tracker);
      expect(columns.coding).toEqual([]);
      expect(cards(columns.review)).toEqual([
        [12, 120],
        [30, 300],
      ]);
      expect(cards(columns.queued)).toEqual([[13, 130]]);
      expect(cards(columns.shipped)).toEqual([[9, 90]]);
    });
  });

  it.each<[string, Partial<StuckReason>, Partial<PullStatusView>, string]>([
    [
      "a migration",
      { kind: "migration", reason: "needs-migration: apply it by hand", migration: "migrations/7.sql" },
      { state: "failing" },
      "needs-migration: apply it by hand · migrations/7.sql",
    ],
    ["a draft nobody has seen", { reason: "blocked: nobody has seen it on a device" }, { state: "green", draft: true }, "blocked: nobody has seen it on a device"],
  ])("keeps a ticket blocked on %s in review with its PR, and says it is the operator's and why", (_what, reason, standing, line) => {
    const read = snapshot(
      [loop("ralph", "coder", idle)],
      frontier({
        inFlight: [{ ...inFlight(10, null), claim: "PR #110" }],
        stuckReasons: [{ number: 10, title: "ticket 10", kind: "other", reason: null, pr: 110, migration: null, at: null, park: null, ...reason }],
        tree: roots(node(10, "in-flight", { stuck: "ralph-blocked" })),
      }),
      [{ issue: 10, pr: 110, state: "failing", draft: false, mergedAt: null, labels: [], branch: "ralph/10-x", waitsOn: null, ...standing }],
    );
    const [row] = pipeline([{ id: "acme", ...read }], NOW);
    expect(row!.columns.review).toMatchObject([
      { number: 10, pr: { number: 110, state: standing.state }, held: null, heldKind: null, act: { who: "you", name: "You", running: null, because: "block", line } },
    ]);
  });

  it("names no blocker for a ticket outside the loops' queue", () => {
    const tree = roots({ ...node(1, "ready"), children: [{ ...node(2, "blocked"), otherBlockers: [71] }] });
    const [row] = pipeline([{ id: "acme", ...snapshot([loop("ralph", "coder", idle)], frontier({ tree })) }], NOW);
    const chip = row!.columns.queued.find((entry) => entry.number === 2)!;
    expect(chip.behind).toBeNull();
    expect(cardStatus(chip, NOW).text).toBe("Blocked behind another ticket");
  });

  it("names a shipped spec by its pull request, not by the spec's title", () => {
    const [group] = roots(node(1, "ready"));
    const spec = { number: 9, title: "a spec", state: "done" as const, detail: null, stuck: null, blockers: [] };
    const prs: PullStatusView[] = [{ issue: 9, pr: 90, state: "merged", draft: false, mergedAt: "2026-10-13T10:00:00Z" }];
    const [row] = pipeline([{ id: "acme", ...snapshot([loop("ralph", "coder", idle)], frontier({ tree: [{ ...group!, spec }] }), prs) }], NOW);
    expect(row!.columns.shipped.map((chip) => [chip.number, chip.title])).toEqual([[9, "PR #90"]]);
  });

  it("leaves out a project with no tickets and nothing running", () => {
    expect(pipeline([{ id: "gone", ...snapshot([loop("ralph", "coder", dead)]) }], NOW)).toEqual([]);
  });
});

describe("the pipeline's expanded view", () => {
  const card = (number: number, over: Partial<TicketChip> = {}): TicketChip => ({
    key: `acme:${number}`,
    number,
    title: `ticket ${number}`,
    url: null,
    agent: null,
    pr: null,
    held: null,
    heldKind: null,
    shippedAt: null,
    trail: null,
    act: null,
    labels: [],
    frees: 0,
    behind: null,
    aside: false,
    ...over,
  });
  const trail = (over: Partial<NonNullable<TicketChip["trail"]>>): NonNullable<TicketChip["trail"]> => ({
    iterations: 0,
    bounces: null,
    claimedAt: null,
    ms: null,
    ciMs: 0,
    queueMs: 0,
    failedBuild: null,
    steps: [],
    earlier: 0,
    all: [],
    ...over,
  });

  it("splits the queue into what is next and what waits, a person's first", () => {
    const groups = queueGroups([
      card(1),
      card(2, { held: "blocked behind another ticket", heldKind: "blocked" }),
      card(3, { held: "triaged for a person", heldKind: "human" }),
      card(4),
    ]);
    expect(groups.ready.map((chip) => chip.number)).toEqual([1, 4]);
    expect(groups.held.map((group) => [group.kind, group.chips.map((chip) => chip.number)])).toEqual([
      ["human", [3]],
      ["blocked", [2]],
    ]);
  });

  it("sums each stage's health across projects", () => {
    const row = (id: string, columns: Partial<PipelineRow["columns"]>): PipelineRow => ({
      id,
      bench: [],
      columns: { queued: [], coding: [], review: [], shipped: [], ...columns },
    });
    const health = stageHealth([
      row("a", {
        queued: [card(1), card(2, { held: "stuck", heldKind: "stuck" })],
        coding: [card(3, { trail: trail({ iterations: 2, ms: 600_000 }) }), card(4, { trail: trail({ iterations: 1, ms: 60_000 }) })],
        review: [card(5, { pr: { number: 50, state: "failing", url: null, known: true }, trail: trail({ ciMs: 120_000, bounces: 1 }) })],
      }),
      row("b", {
        review: [card(6, { pr: { number: 60, state: "green", url: null, known: true } })],
        shipped: [card(7, { shippedAt: "2026-10-13T12:00:00Z" }), card(8, { shippedAt: "2026-10-13T13:00:00Z" })],
      }),
    ]);
    expect(health.queued).toEqual({ count: 2, ready: 1, held: 1 });
    expect(health.coding).toEqual({ count: 2, oldestMs: 600_000, iterations: 3 });
    expect(health.review).toEqual({ count: 2, failing: 1, bounces: 1, ciMs: 120_000 });
    expect(health.shipped.count).toBe(2);
    expect(health.shipped.lastAt).toBe("2026-10-13T13:00:00Z");
  });

  it("buckets the day's merges, oldest slice first, and drops what falls outside", () => {
    const buckets = shipBuckets(
      [
        card(1, { shippedAt: "2026-10-13T13:30:00Z" }),
        card(2, { shippedAt: "2026-10-13T13:59:00Z" }),
        card(3, { shippedAt: "2026-10-12T15:00:00Z" }),
        card(4, { shippedAt: "2026-10-11T10:00:00Z" }),
        card(5),
      ],
      NOW,
    );
    expect(buckets).toHaveLength(12);
    expect(buckets[11]).toBe(2);
    expect(buckets[0]).toBe(1);
    expect(buckets.reduce((sum, count) => sum + count, 0)).toBe(3);
  });
});

describe("a ticket's label edits", () => {
  const at = (minute: number) => `2026-12-15T04:${String(minute).padStart(2, "0")}:00Z`;
  it("reads the loops' labels as their moves, a block with its claim as one", () => {
    const steps = labelSteps([
      { label: "rita-wip", action: "removed", actor: null, at: at(23) },
      { label: "needs-triage", action: "added", actor: null, at: at(1) },
      { label: "tria-wip", action: "added", actor: null, at: at(2) },
      { label: "needs-triage", action: "removed", actor: null, at: at(10) },
      { label: "ready-for-agent", action: "added", actor: null, at: at(10) },
      { label: "tria-wip", action: "removed", actor: null, at: at(11) },
      { label: "rita-wip", action: "added", actor: null, at: at(15) },
      { label: "rita-blocked", action: "added", actor: null, at: at(23) },
      { label: "needs-design", action: "added", actor: null, at: at(30) },
    ]);
    expect(steps.map((step) => [step.label, step.tone])).toEqual([
      ["needs triage", "muted"],
      ["tria claimed it", "muted"],
      ["ready for an agent", "good"],
      ["tria handed it on", "muted"],
      ["rita claimed it", "muted"],
      ["rita blocked it", "bad"],
      ["+ needs-design", "muted"],
    ]);
  });
});

describe("the timeline", () => {
  const read = (over: Partial<DashboardLoop>) => [{ id: "loggd", ...snapshot([loop("ralph", "coder", over)]) }];

  it("keeps only the busy agents in a sample, and only the window's samples", () => {
    expect(sampleOf(read(idle), NOW).agents).toEqual({});
    expect(sampleOf(read({ issue: 1, phase: "implement" }), NOW).agents).toEqual({
      "loggd:ralph": { state: "working", phase: "implement", issue: 1 },
    });
    const old: Sample = { at: NOW - 3 * 3_600_000, agents: {} };
    const recent: Sample = { at: NOW - 60_000, agents: {} };
    expect(remember([old, recent], { at: NOW, agents: {} }, 2 * 3_600_000).map((sample) => sample.at)).toEqual([NOW - 60_000, NOW]);
  });

  it("draws a bar per stretch of one phase, and ends one at a gap rather than bridging it", () => {
    const at = (minutes: number) => NOW - minutes * 60_000;
    const working = (phase: "implement" | "review") => ({ "loggd:ralph": { state: "working" as const, phase, issue: 1 } });
    const history: Sample[] = [
      { at: at(30), agents: working("implement") },
      { at: at(29), agents: working("implement") },
      { at: at(28), agents: working("review") },
      // The page was closed for twenty minutes.
      { at: at(8), agents: working("review") },
      { at: at(7), agents: {} },
      { at: at(1), agents: working("review") },
    ];
    const [track] = tracks(history, NOW, 2 * 60_000);
    expect(track).toMatchObject({ project: "loggd", loop: "ralph", href: "/p/loggd/loops/ralph" });
    expect(track!.segments.map((segment) => [segment.phase, (NOW - segment.from) / 60_000, (NOW - segment.to) / 60_000])).toEqual([
      ["implement", 30, 28],
      ["review", 28, 26],
      ["review", 8, 7],
      ["review", 1, 0],
    ]);
  });

  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const seen = (at: number): Sample => ({ at, agents: {} });

  it("spans ten minutes on a fresh page, in five ticks that end now", () => {
    const fresh = {
      firstMs: NOW,
      fromMs: NOW - 10 * MINUTE,
      ticks: [10, 7.5, 5, 2.5, 0].map((minutes) => NOW - minutes * MINUTE),
    };
    expect(timelineAxis([seen(NOW)], NOW, 2 * HOUR)).toEqual(fresh);
    expect(timelineAxis([], NOW, 2 * HOUR)).toEqual(fresh);
  });

  it("starts where the page started watching, and is cut at the window", () => {
    expect(timelineAxis([seen(NOW - HOUR), seen(NOW)], NOW, 2 * HOUR)).toMatchObject({ firstMs: NOW - HOUR, fromMs: NOW - HOUR });
    expect(timelineAxis([seen(NOW - 3 * HOUR), seen(NOW)], NOW, 2 * HOUR)).toMatchObject({ firstMs: NOW - 3 * HOUR, fromMs: NOW - 2 * HOUR });
  });

  it("places a segment in percent of the axis", () => {
    const place = (from: number, to: number) => segmentPlace({ from: NOW - from * MINUTE, to: NOW - to * MINUTE }, NOW - 100 * MINUTE, NOW);
    expect(place(75, 25)).toEqual({ left: 25, width: 50 });
    // Begun before the axis: only the part on it is drawn.
    expect(place(150, 60)).toEqual({ left: 0, width: 40 });
    // Seen by one poll.
    expect(place(50, 50)).toEqual({ left: 50, width: 0.4 });
  });

  it("calls a working segment by its phase, and any other by its state", () => {
    expect(segmentWord({ state: "working", phase: "review" })).toBe("review");
    expect(segmentWord({ state: "working", phase: null })).toBe("working");
    expect(segmentWord({ state: "paused", phase: "review" })).toBe("paused");
  });
});

describe("a chip's trail", () => {
  const NOW_MS = Date.parse("2026-12-03T16:00:00.000Z");
  const red = (endedAt: string) => ({ pr: 90, mode: "ci" as const, outcome: "red", endedAt, seconds: 300, failed: ["buildkite/acme"], failedUrl: "https://ci.example/builds/1" });

  it("counts iterations and bounces, totals the waits, and lists both in the order they started", () => {
    const trail = chipTrail(
      {
        issue: 42,
        claimedAt: "2026-12-03T13:00:00.000Z",
        iterations: [
          { loop: "remo", iteration: 1, startedAt: "2026-12-03T13:00:00.000Z", endedAt: "2026-12-03T14:00:00.000Z", outcome: "RETRY_LATER" },
          { loop: "remo", iteration: 2, startedAt: "2026-12-03T15:00:00.000Z", endedAt: null, outcome: null },
        ],
        waits: [red("2026-12-03T13:40:00.000Z"), { ...red("2026-12-03T15:30:00.000Z"), mode: "merge", outcome: "merged", failed: [], failedUrl: null }],
        bounces: 1,
      },
      NOW_MS,
    );
    expect(trail).toMatchObject({ iterations: 2, bounces: 1, ms: 3 * 3_600_000, ciMs: 300_000, queueMs: 300_000, earlier: 0 });
    // The only CI wait went red, so its build is one right click away.
    expect(trail.failedBuild).toBe("https://ci.example/builds/1");
    expect(trail.steps.map((step) => [step.kind, step.n, step.label, step.tone, step.live])).toEqual([
      ["iteration", 1, "remo · retry later", "bad", false],
      ["ci", null, "CI red · buildkite/acme", "bad", false],
      ["iteration", 2, "remo", "muted", true],
      ["merge", null, "merge queue merged", "good", false],
    ]);
    expect(trail.steps[2]!.ms).toBe(3_600_000);
    // The card's piece of the red wait names what failed and where.
    expect(trail.steps[1]).toMatchObject({ ended: "red", failed: ["buildkite/acme"], url: "https://ci.example/builds/1" });
    expect(trail.steps[0]).toMatchObject({ ended: "retry later", failed: [], url: null });
  });

  it("draws only the newest unended iteration as running", () => {
    const start = (at: string) => ({ loop: "ralph", iteration: 1, startedAt: at, endedAt: null, outcome: null });
    const trail = chipTrail(
      { issue: 7, claimedAt: null, iterations: [start("2026-12-03T12:00:00.000Z"), start("2026-12-03T14:00:00.000Z")], waits: [], bounces: 0 },
      NOW_MS,
    );
    expect(trail.steps.map((step) => [step.label, step.live, step.ms])).toEqual([
      ["ralph · no end recorded", false, 2 * 3_600_000],
      ["ralph", true, 2 * 3_600_000],
    ]);
  });

  it("keeps the newest steps and says how many came before", () => {
    const waits = Array.from({ length: TRAIL_STEPS + 3 }, (_, index) => red(new Date(Date.parse("2026-12-03T10:00:00.000Z") + index * 600_000).toISOString()));
    const trail = chipTrail({ issue: 42, claimedAt: null, iterations: [], waits, bounces: waits.length }, NOW_MS);
    expect(trail.steps).toHaveLength(TRAIL_STEPS);
    expect(trail.earlier).toBe(3);
    expect(chipTrail({ issue: 42, claimedAt: null, iterations: [], waits: [...waits, { ...waits[0]!, outcome: "green", endedAt: "2026-12-03T15:59:00.000Z", failedUrl: null }], bounces: 0 }, NOW_MS).failedBuild).toBeNull();
    // No claim on record: the time on the ticket runs from the first step.
    expect(trail.ms).toBe(NOW_MS - (Date.parse("2026-12-03T10:00:00.000Z") - 300_000));
  });

  it("rides the in-flight chips, not the queued or shipped ones", () => {
    const view = frontier({ inFlight: [inFlight(42, null)], tree: roots(node(42, "in-flight"), node(43, "ready")) });
    const full = fullDashboard([], view);
    full.frontier = { ...full.frontier!, trails: [{ issue: 42, claimedAt: null, iterations: [], waits: [red("2026-12-03T15:00:00.000Z")], bounces: 1 }] };
    const [row] = pipeline([{ id: "acme", outcome: { state: "read" }, dashboard: overviewOf(full), frontier: full.frontier }], NOW_MS);
    expect(row!.columns.coding[0]!.trail).toMatchObject({ bounces: 1 });
    expect(row!.columns.queued[0]!.trail).toBeNull();
    // The overview never carries the trails: only the floor's full frontier read does.
    expect(overviewOf(full).frontier).not.toHaveProperty("trails");
  });
});

describe("where a ticket stands and what went wrong", () => {
  const NOW_MS = Date.parse("2026-12-03T16:00:00.000Z");
  const HOUR = 3_600_000;
  const at = (hoursAgo: number) => new Date(NOW_MS - hoursAgo * HOUR).toISOString();
  const wait = (mode: "ci" | "merge", outcome: string, endedHoursAgo: number, seconds: number, failed: string[] = []) => ({
    pr: 90,
    mode,
    outcome,
    endedAt: at(endedHoursAgo),
    seconds,
    failed,
    failedUrl: failed.length > 0 ? "https://ci.example/builds/7" : null,
  });
  const card = (
    pr: TicketChip["pr"],
    agent: TicketChip["agent"],
    iterations: { startedAt: string; endedAt: string | null; outcome: string | null }[],
    waits: ReturnType<typeof wait>[],
  ) => ({
    pr,
    agent,
    trail: chipTrail(
      { issue: 42, claimedAt: iterations[0]?.startedAt ?? null, iterations: iterations.map((it, i) => ({ loop: "remo", iteration: i + 1, ...it })), waits, bounces: waits.filter((w) => w.outcome === "red").length },
      NOW_MS,
    ),
  });
  const remo = { loop: "remo", state: "working" as const, href: "/p/acme/loops/remo" };
  const pr = (state: NonNullable<TicketChip["pr"]>["state"]) => ({ number: 90, state, url: null, known: true });

  it("says where the PR stands from the PR itself, since a wait is only recorded once it ends", () => {
    expect(ticketNow(null)).toEqual({ text: "No PR yet", tone: "muted" });
    expect(ticketNow(pr("queued"))).toEqual({ text: "In the merge queue", tone: "info" });
    expect(ticketNow(pr("failing")).tone).toBe("bad");
  });

  it("says nothing went wrong on a first try with a clean CI run", () => {
    const chip = card(pr("queued"), remo, [{ startedAt: at(1), endedAt: null, outcome: null }], [wait("ci", "green", 0.25, 600)]);
    expect(ticketWrong(chip, NOW_MS)).toBeNull();
  });

  it("names CI reds and the checks that failed", () => {
    const once = card(pr("queued"), remo, [{ startedAt: at(1), endedAt: null, outcome: null }], [wait("ci", "red", 0.5, 600, ["buildkite/acme"])]);
    expect(ticketWrong(once, NOW_MS)).toEqual({ text: "CI red once (buildkite/acme)", tone: "bad" });
    const twice = card(
      pr("testing"),
      remo,
      [{ startedAt: at(1.5), endedAt: null, outcome: null }],
      [wait("ci", "red", 1, 600, ["buildkite/acme"]), wait("ci", "red", 0.5, 600, ["buildkite/acme", "lint"])],
    );
    expect(ticketWrong(twice, NOW_MS)?.text).toBe("CI red 2x (buildkite/acme, lint)");
  });

  it("says how long a merge-queue timeout sat", () => {
    const chip = card(
      pr("queued"),
      remo,
      [{ startedAt: at(2.5), endedAt: null, outcome: null }],
      [wait("ci", "green", 2, 600), wait("merge", "timed out", 1, 3600), wait("merge", "dequeued", 0.5, 600)],
    );
    expect(ticketWrong(chip, NOW_MS)).toEqual({ text: "Queue timed out after 1h, dequeued", tone: "warn" });
  });

  it("says for how long a failing PR has had no agent", () => {
    const chip = card(pr("failing"), null, [{ startedAt: at(16.5), endedAt: at(16), outcome: "DONE" }], []);
    expect(ticketWrong(chip, NOW_MS)).toEqual({ text: "No agent on it for 16h", tone: "bad" });
  });

  it("counts tries that ended unfinished when CI is not what sent them back", () => {
    const chip = card(
      pr("testing"),
      remo,
      [
        { startedAt: at(2), endedAt: at(1.5), outcome: "RETRY_LATER" },
        { startedAt: at(1), endedAt: null, outcome: null },
      ],
      [],
    );
    expect(ticketWrong(chip, NOW_MS)).toEqual({ text: "1 try ended unfinished", tone: "warn" });
  });
});

describe("a ticket card's one line", () => {
  const NOW_MS = Date.parse("2026-12-03T16:00:00.000Z");
  type Card = Parameters<typeof cardStatus>[0];
  const card = (over: Partial<TicketChip> = {}): Card => ({
    agent: null,
    pr: null,
    held: null,
    heldKind: null,
    shippedAt: null,
    trail: null,
    act: null,
    labels: [],
    frees: 0,
    behind: null,
    aside: false,
    ...over,
  });
  const pr = (state: NonNullable<TicketChip["pr"]>["state"], known = true) => ({ number: 90, state, url: null, known });
  const act = (who: NextActor["who"], name: string, over: Partial<NextActor> = {}): NextActor => ({ who, name, running: null, line: "why", because: "claim", ...over });
  const you = (because: NextActor["because"]) => act("you", "You", { because });
  const agent = (state: NonNullable<TicketChip["agent"]>["state"]) => ({ loop: "remo", state, href: "/p/acme/loops/remo" });
  const trail = (endedHoursAgo: number) => {
    const at = (hours: number) => new Date(NOW_MS - hours * 3_600_000).toISOString();
    return chipTrail(
      { issue: 42, claimedAt: at(endedHoursAgo + 1), iterations: [{ loop: "remo", iteration: 1, startedAt: at(endedHoursAgo + 1), endedAt: at(endedHoursAgo), outcome: "DONE" }], waits: [], bounces: 0 },
      NOW_MS,
    );
  };

  it.each<[string, Card, string, string, "you" | "nobody" | null]>([
    ["a blocked ticket of the operator's, though its PR is green", card({ act: you("block"), pr: pr("green") }), "Blocked, needs you", "bad", "you"],
    ["one that holds others up", card({ act: you("block"), frees: 3 }), "Blocked, needs you, holds up 3", "bad", "you"],
    ["assigned to the operator", card({ act: you("assigned") }), "Assigned to you", "warn", "you"],
    ["assigned to the operator, and in the way", card({ act: you("assigned"), frees: 2 }), "Assigned to you, holds up 2", "bad", "you"],
    ["triaged for a person", card({ act: you("human") }), "Needs you", "warn", "you"],
    ["put aside by the operator", card({ act: you("human"), aside: true, frees: 2 }), "Put aside", "muted", null],
    ["a PR handed to the operator", card({ act: you("pull"), pr: pr("green") }), "PR needs you", "bad", "you"],
    ["a red PR nobody has", card({ act: act("nobody", "Nobody"), pr: pr("failing") }), "Checks failing, nobody on it", "bad", "nobody"],
    ["a red PR its loop takes next", card({ act: act("nobody", "Nobody", { next: "remo" }), pr: pr("failing") }), "Checks failing, remo is next", "warn", null],
    ["a red PR waiting for a medic", card({ act: act("medic", "A medic"), pr: pr("failing") }), "Checks failing, waits for a medic", "warn", null],
    ["a red PR a medic has", card({ act: act("medic", "medi", { running: true }), pr: pr("failing") }), "Checks failing, medi is on it", "warn", null],
    ["a red PR a stopped medic has", card({ act: act("medic", "medi", { running: false }), pr: pr("failing") }), "Checks failing, medi stopped on it", "bad", "nobody"],
    ["a loop at work", card({ act: act("loop", "remo", { running: true }), agent: agent("working") }), "remo is working", "info", null],
    ["a loop waiting on CI", card({ act: act("loop", "remo", { running: true }), agent: agent("waiting"), pr: pr("testing") }), "Checks running", "muted", null],
    ["a loop halted for the operator", card({ act: act("loop", "remo", { running: true }), agent: agent("blocked") }), "remo waits for you", "bad", "you"],
    ["a loop that stopped", card({ act: act("loop", "remo", { running: false }), agent: agent("down") }), "remo stopped on it", "bad", "nobody"],
    ["another person's", card({ act: act("person", "sam") }), "sam has it", "muted", null],
    ["a live park", card({ act: act("wait", "Waiting", { line: "waits for PR #70 to land" }) }), "Waits for PR #70 to land", "muted", null],
    ["behind a ticket of the operator's", card({ held: "blocked behind another ticket", heldKind: "blocked", behind: { number: 7, yours: true } }), "Waits for #7, which is yours", "muted", null],
    ["behind an issue elsewhere", card({ held: "blocked behind another ticket", heldKind: "blocked" }), "Blocked behind another ticket", "muted", null],
    ["next in the queue", card(), "Ready", "muted", null],
    ["green and left alone", card({ pr: pr("green"), trail: trail(8) }), "Checks green, nobody on it", "bad", "nobody"],
    ["green a moment ago", card({ pr: pr("green"), trail: trail(0.5) }), "Checks green", "good", null],
    // Never "nobody" from a read that failed: a medic may be on it.
    ["green and left alone, its labels unknown", card({ pr: pr("green", false), trail: trail(8) }), "Checks green", "good", null],
  ])("%s", (_name, chip, text, tone, needs) => {
    expect(cardStatus(chip, NOW_MS)).toEqual({ text, tone, needs });
  });

  it("shows the first label that says what a ticket is about, and none that repeats the card", () => {
    expect(cardLabel(["ready-for-agent", "remo-wip", "bug", "enhancement"])).toBe("bug");
    expect(cardLabel(["ready-for-agent", "remo-blocked", "hold", "repo:web"])).toBeNull();
    expect(cardLabel([])).toBeNull();
  });

  it("lists what stays stopped above the table, the ones in others' way first", () => {
    const loops = [loop("remo", "coder", idle)];
    const view = frontier({
      inFlight: [
        { ...inFlight(5, null), claim: "assigned to octocat" },
        { ...inFlight(6, null), claim: "PR #60" },
        { ...inFlight(7, null), claim: "assigned to octocat" },
      ],
      stuck: [{ number: 3, title: "ticket 3", label: "remo-blocked" }],
      human: [
        { number: 10, title: "ticket 10", reason: "ready-for-human" },
        { number: 11, title: "ticket 11", reason: "ready-for-human" },
      ],
      blocked: [{ number: 8, title: "ticket 8", blockers: [7], stuck: null }],
      tree: roots(node(3, "blocked", { stuck: "remo-blocked" }), node(5, "in-flight"), node(6, "in-flight"), node(7, "in-flight", { frees: 1, children: [node(8, "blocked")] }), node(9, "ready"), node(10, "open", { human: "ready-for-human" }), node(11, "open", { human: "ready-for-human" })),
    });
    const full = fullDashboard(loops, view);
    const mine = (number: number) => ({ number, labels: ["bug"], mine: true });
    full.frontier = {
      ...full.frontier!,
      prs: [{ issue: 6, pr: 60, state: "failing", draft: true, mergedAt: null, labels: [], branch: "remo/6-x" }],
      // 10 was triaged for the operator, who then put it on hold; 11 is as it was triaged.
      tickets: [mine(5), mine(7), { number: 10, labels: ["ready-for-human", "hold"], mine: false }],
    };
    const rows = pipeline([{ id: "acme", outcome: { state: "read" }, dashboard: overviewOf(full), frontier: full.frontier }], NOW_MS);
    const { you, nobody } = stoppedTickets(rows, NOW_MS);
    expect(you.map(({ project, chip }) => [project, chip.number])).toEqual([["acme", 7], ["acme", 3], ["acme", 5], ["acme", 11]]);
    expect(rows[0]!.columns.queued.find((chip) => chip.number === 10)).toMatchObject({ aside: true });
    expect(nobody.map(({ chip }) => chip.number)).toEqual([6]);
    expect(rows[0]!.columns.queued.find((chip) => chip.number === 8)!.behind).toEqual({ number: 7, yours: true });
  });
});
