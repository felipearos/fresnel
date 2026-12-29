import { afterEach, describe, expect, it } from "vitest";

import { overviewOf } from "../overview";
import type {
  Dashboard,
  DashboardLoop,
  FrontierTreeNode,
  FrontierView,
  LoopRole,
  PullStatusView,
  TrackerLinkView,
} from "../contracts";
import { agentState, factoryFloor, type ProjectRead } from "./factory-model";
import { setTrackerLinks } from "./issue-link";

const NOW = Date.parse("2026-10-13T14:00:00Z");

/** Every field spelled out, so a field added to `DashboardLoop` fails to compile here rather than reach the floor undefined. */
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

const fullDashboard = (loops: DashboardLoop[], view: FrontierView, prs: PullStatusView[] = []): Dashboard => ({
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
const snapshot = (loops: DashboardLoop[], view: FrontierView, prs: PullStatusView[] = []): Omit<ProjectRead, "id"> => {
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

describe("the factory floor", () => {
  it("lanes a coder's tickets by what is happening to them", () => {
    const floor = factoryFloor(
      [
        {
          id: "loggd",
          ...snapshot(
            [
              loop("ralph", "coder", { issue: 1 }),
              loop("rafa", "coder", { supervisor: "dead" }),
              loop("remo", "coder", { loopStatus: "idle", issue: 9 }),
            ],
            frontier({
              inFlight: [inFlight(1, "ralph"), inFlight(2, "rafa")],
              tree: roots(
                node(1, "in-flight"),
                node(2, "in-flight"),
                node(3, "ready"),
                node(4, "blocked", { stuck: "ralph-blocked" }),
                node(5, "open", { human: "ready-for-human" }),
                node(6, "blocked"),
                node(7, "done"),
              ),
            }),
          ),
        },
      ],
      NOW,
    );
    expect(floor.lanes.map((lane) => lane.role)).toEqual(["coder"]);
    expect(floor.lanes[0]!.cells.map((cell) => [cell.number, cell.state])).toEqual([
      [1, "working"],
      [2, "waiting"],
      [3, "queued"],
      [4, "waiting"],
      [5, "waiting"],
      [6, "queued"],
    ]);
    // remo is live but between tickets: its stale issue number does not make it running.
    expect(floor.lanes[0]).toMatchObject({ agents: 3, running: 1 });
    expect(floor).toMatchObject({ tasks: 6, active: 1, shipped: 0 });
  });

  const RUNS = loop("ralph", "coder", { issue: 1 });
  const BETWEEN = loop("remo", "coder", { loopStatus: "idle" });
  const DOWN = loop("rafa", "coder", { supervisor: "dead" });
  const laneOf = (view: Partial<FrontierView>, prs: PullStatusView[] = []) =>
    factoryFloor([{ id: "acme", ...snapshot([RUNS, BETWEEN, DOWN], frontier(view), prs) }], NOW).lanes[0]!.cells;

  it.each<[string, FrontierTreeNode, string | null | undefined, string, string]>([
    ["its loop works it", node(1, "in-flight"), "ralph", "working", "ralph is working it"],
    ["its loop works it, whatever its label says", node(1, "in-flight", { stuck: "ralph-blocked" }), "ralph", "working", "ralph is working it"],
    ["its loop is between iterations", node(1, "in-flight"), "remo", "waiting", "claimed by remo, which is between iterations"],
    ["its loop is down", node(1, "in-flight"), "rafa", "waiting", "claimed by rafa, whose loop is not running"],
    ["no loop holds it", node(1, "in-flight", { detail: "PR #9" }), null, "waiting", "claimed by PR #9"],
    ["nobody says who holds it", node(1, "in-flight"), null, "waiting", "claimed by someone"],
    ["it is stuck", node(1, "in-flight", { stuck: "remo-blocked", human: "needs-info" }), "remo", "waiting", "stuck (remo-blocked)"],
    ["it is on a person", node(1, "open", { human: "needs-info" }), undefined, "waiting", "waits on you"],
    ["it is blocked", node(1, "blocked"), undefined, "queued", "blocked behind another ticket"],
    ["its group is taken", node(1, "occupied"), undefined, "queued", "waits behind a pick"],
    ["nobody took it", node(1, "ready"), undefined, "queued", "not started"],
  ])("says why a ticket is where it is when %s", (_when, ticket, owner, state, why) => {
    const cells = laneOf({ tree: roots(ticket), inFlight: owner === undefined ? [] : [inFlight(1, owner)] });
    expect(cells.map((cell) => [cell.number, cell.state, cell.why])).toEqual([[1, state, why]]);
  });

  it("draws no cell for a spec that heads a group, nor for a ticket only a flat list names", () => {
    const spec = { number: 30, title: "a spec", state: "open" as const, detail: null, stuck: "ralph-blocked", blockers: [] };
    const cells = laneOf({
      tree: [{ ...roots(node(1, "ready", { children: [node(2, "blocked")] }))[0]!, spec }],
      inFlight: [inFlight(5, "ralph")],
      human: [{ number: 6, title: "ticket 6", reason: "needs-info" }],
    });
    expect(cells.map((cell) => cell.number)).toEqual([1, 2]);
  });

  it("ships no ticket the tree still has open, and names one it does not have by its PR", () => {
    const merged = (issue: number): PullStatusView => ({ issue, pr: issue * 10, state: "merged", draft: false, mergedAt: "2026-10-13T09:00:00Z" });
    const cells = laneOf({ tree: roots(node(7, "ready")) }, [merged(7), merged(8)]);
    expect(cells.map((cell) => [cell.number, cell.state, cell.title, cell.why])).toEqual([
      [7, "queued", "ticket 7", "not started"],
      [8, "shipped", "PR #80", "merged in PR #80"],
    ]);
  });

  it("names a shipped spec by its pull request, as the pipeline does", () => {
    const spec = { number: 30, title: "a spec", state: "done" as const, detail: null, stuck: null, blockers: [] };
    const merged: PullStatusView = { issue: 30, pr: 300, state: "merged", draft: false, mergedAt: "2026-10-13T09:00:00Z" };
    const cells = laneOf({ tree: [{ ...roots(node(1, "ready"))[0]!, spec }] }, [merged]);
    expect(cells.map((cell) => [cell.number, cell.title])).toEqual([[1, "ticket 1"], [30, "PR #300"]]);
  });

  it("ships a PR merged in the last day and drops an older one", () => {
    const prs: PullStatusView[] = [
      { issue: 7, pr: 70, state: "merged", draft: false, mergedAt: "2026-10-13T09:00:00Z" },
      { issue: 8, pr: 80, state: "merged", draft: false, mergedAt: "2026-10-11T09:00:00Z" },
    ];
    const floor = factoryFloor(
      [{ id: "loggd", ...snapshot([loop("ralph", "coder")], frontier({ tree: roots(node(7, "done")) }), prs) }],
      NOW,
    );
    expect(floor.lanes[0]!.cells).toMatchObject([
      { number: 7, state: "shipped", title: "ticket 7", url: "https://github.com/o/r/pull/70" },
    ]);
    expect(floor.shipped).toBe(1);
  });

  it.each<[string, TrackerLinkView | undefined, number[]]>([
    // A PR closes GitHub numbers: ACM-7 is not what PR #70 merged (#1281).
    ["ships nothing from a merged PR on Linear", { kind: "linear", prefix: "ACM-", link: null }, []],
    ["ships a merged PR's ticket on GitHub", { kind: "github", prefix: "#", link: null }, [7]],
    ["ships a merged PR's ticket with no tracker named", undefined, [7]],
  ])("%s", (_, tracker, shipped) => {
    const read = snapshot([loop("ralph", "coder")], frontier({ tree: roots(node(7, "done")) }), [
      { issue: 7, pr: 70, state: "merged", draft: false, mergedAt: "2026-10-13T09:00:00Z" },
    ]);
    const dashboard = tracker === undefined ? read.dashboard! : { ...read.dashboard!, tracker };
    const floor = factoryFloor([{ id: "acme", ...read, dashboard }], NOW);
    expect(floor.lanes[0]!.cells.map((cell) => cell.number)).toEqual(shipped);
    expect(floor.shipped).toBe(shipped.length);
  });

  it("links a coder lane's ticket on its own project's tracker", () => {
    const read = snapshot([loop("ralph", "coder")], frontier({ tree: roots(node(7, "ready")) }), []);
    const tracker: TrackerLinkView = { kind: "linear", prefix: "ACM-", link: "https://linear.app/acme/issue/ACM-{n}" };
    const floor = factoryFloor([{ id: "acme", ...read, dashboard: { ...read.dashboard!, tracker } }], NOW);
    expect(floor.lanes[0]!.cells.map((cell) => cell.url)).toEqual(["https://linear.app/acme/issue/ACM-7"]);
  });

  describe("what an agent holds, on its own project's tracker whichever project the page opened last (#1364)", () => {
    const linear: TrackerLinkView = { kind: "linear", prefix: "ACM-", link: "https://linear.app/acme/issue/ACM-{n}" };
    const github: TrackerLinkView = { kind: "github", prefix: "#", link: "https://github.com/o/r/issues/{n}" };
    afterEach(() => setTrackerLinks(null));

    it.each<[string, TrackerLinkView | undefined, TrackerLinkView | null, string, string]>([
      ["a GitHub ticket after a Linear project", github, linear, "https://github.com/o/r/issues/", "#"],
      ["a ticket with no tracker named after a Linear project", undefined, linear, "https://github.com/o/r/issues/", "#"],
      ["a Linear ticket after a GitHub project", linear, github, "https://linear.app/acme/issue/ACM-", "ACM-"],
      ["a Linear ticket before any project", linear, null, "https://linear.app/acme/issue/ACM-", "ACM-"],
    ])("%s", (_, own, last, page, prefix) => {
      setTrackerLinks(last);
      const read = snapshot(
        [
          loop("tria", "triager", { issue: 40, issueTitle: "triage me" }),
          loop("doc", "ci-doctor", { case: { key: "red-main", kind: "ci", subject: "main is red", issue: 41 } as unknown as DashboardLoop["case"] }),
        ],
        frontier(),
      );
      const { tracker: _none, ...rest } = read.dashboard!;
      const { lanes } = factoryFloor([{ id: "acme", ...read, dashboard: own === undefined ? rest : { ...rest, tracker: own } }], NOW);
      expect(lanes.map((lane) => lane.cells.map((cell) => cell.url))).toEqual([[`${page}40`], [`${page}41`]]);
      const [cell] = lanes[0]!.agentCells;
      expect(cell!.hover.ticket).toBe(`${prefix}40 triage me`);
      expect(cell!.lines).toContain(`${prefix}40 triage me`);
    });
  });

  it("gives the other agent types their own lanes, across projects", () => {
    const floor = factoryFloor(
      [
        {
          id: "loggd",
          ...snapshot(
            [loop("tria", "triager", { issue: 40, issueTitle: "triage me" }), loop("doc", "ci-doctor")],
            frontier({ triage: { staffing: 0, routing: 0, intake: 2, oversize: 0, rescue: 0 } }),
          ),
        },
        {
          id: "factory",
          ...snapshot([loop("medic", "pr-medic", { issue: 12 })], frontier()),
        },
        { id: "down", outcome: { state: "failed", message: "HTTP 500" }, dashboard: null, frontier: null },
      ],
      NOW,
    );
    expect(floor.lanes.map((lane) => [lane.role, lane.cells.map((cell) => `${cell.project}:${cell.state}`)])).toEqual([
      ["triager", ["loggd:working", "loggd:queued", "loggd:queued"]],
      ["pr-medic", ["factory:working"]],
      ["ci-doctor", []],
    ]);
  });

  it("is empty with no agents and no work", () => {
    expect(factoryFloor([{ id: "loggd", outcome: { state: "loading" }, dashboard: null, frontier: null }], NOW)).toEqual({
      lanes: [],
      tasks: 0,
      active: 0,
      shipped: 0,
      agents: 0,
    });
  });
});

describe("an agent's state", () => {
  it("reads working, waiting, idle, paused, blocked and down from the loop record", () => {
    expect(agentState(loop("a", "coder"))).toBe("working");
    expect(
      agentState(loop("a", "coder", { lastEvent: { name: "pr-wait", at: "2026-10-13T13:00:00Z", detail: "PR #1 ci" } })),
    ).toBe("waiting");
    expect(agentState(loop("a", "coder", { loopStatus: "idle", issue: 9 }))).toBe("idle");
    expect(agentState(loop("a", "coder", { stage: "paused", loopStatus: "idle" }))).toBe("paused");
    expect(agentState(loop("a", "coder", { loopStatus: "blocked" }))).toBe("blocked");
    expect(agentState(loop("a", "coder", { loopStatus: "failed" }))).toBe("blocked");
    expect(agentState(loop("a", "coder", { supervisor: "dead" }))).toBe("down");
    expect(agentState(loop("a", "coder", { loopStatus: "stale" }))).toBe("down");
  });

  it("puts one square per agent in its lane, across projects, linking to the loop page", () => {
    const floor = factoryFloor(
      [
        { id: "loggd", ...snapshot([loop("ralph", "coder"), loop("doc", "ci-doctor", { loopStatus: "idle" })], frontier()) },
        { id: "factory", ...snapshot([loop("rafa", "coder", { supervisor: "dead" })], frontier()) },
      ],
      NOW,
    );
    expect(floor.agents).toBe(3);
    expect(floor.lanes.map((lane) => [lane.role, lane.agentCells.map((agent) => `${agent.loop}:${agent.state}`)])).toEqual([
      ["coder", ["ralph:working", "rafa:down"]],
      ["ci-doctor", ["doc:idle"]],
    ]);
    expect(floor.lanes[0]!.agentCells[1]!.href).toBe("/p/factory/loops/rafa");
  });
});
