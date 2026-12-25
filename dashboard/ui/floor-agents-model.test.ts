import { describe, expect, it } from "vitest";

import type { Dashboard, DashboardLoop, FrontierTreeNode, FrontierView, LoopRole, PullStatusView } from "../contracts";
import { overviewOf } from "../overview";
import { factoryFloor, type ProjectRead } from "./factory-model";
import { type AgentGroup, agentGroups, agentWord, type Grouping, GROUPINGS, isGrouping, PHONE_VIEWS, phoneView, WIDE_VIEWS, wideView } from "./floor-agents-model";

const NOW = Date.parse("2026-10-13T14:00:00Z");

/** Every field spelled out, so a field added to `DashboardLoop` fails to compile here rather than reach a rule undefined. */
const loop = (name: string, over: Partial<DashboardLoop> = {}, role: LoopRole = "coder"): DashboardLoop => ({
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

const stopped = (name: string, at: string | null): DashboardLoop =>
  loop(name, { loopStatus: "failed", lastEvent: at === null ? null : { name: "gate", at } });
const working = (name: string, at: string): DashboardLoop => loop(name, { lastEvent: { name: "phase", at } });
const waiting = (name: string, at = "2026-10-13T13:50:00Z"): DashboardLoop => loop(name, { lastEvent: { name: "pr-wait", at } });
const idle = (name: string): DashboardLoop => loop(name, { loopStatus: "idle" });
const paused = (name: string): DashboardLoop => loop(name, { stage: "paused" });
const down = (name: string): DashboardLoop => loop(name, { supervisor: "dead", stage: "stopped" });

const node = (number: number, over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
  number,
  title: `ticket ${number}`,
  state: "open",
  stuck: null,
  detail: null,
  otherBlockers: [],
  heldBy: null,
  frees: 0,
  human: null,
  children: [],
  ...over,
});

const frontier = (nodes: FrontierTreeNode[], human: FrontierView["human"]): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [{ spec: null, under: null, subSpecs: [], total: nodes.length, complete: false, specStillOpen: false, roots: nodes }],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human,
  dropped: [],
});

interface Floor {
  nodes?: FrontierTreeNode[];
  human?: FrontierView["human"];
  prs?: PullStatusView[];
}

const read = (id: string, loops: DashboardLoop[], { nodes = [], human = [], prs = [] }: Floor = {}): ProjectRead => {
  const full: Dashboard = {
    generatedAt: "2026-10-13T14:00:00.000Z",
    loops,
    reconciliation: { orphaned: [], prunable: [] },
    unattributed: [],
    ownership: { issues: [], contested: [], sources: { leases: "ok", github: "ok" } },
    frontier: { readAt: "2026-10-13T14:00:00.000Z", view: frontier(nodes, human), problem: null, prs },
    ciHealth: null,
    following: null,
    learnings: null,
  };
  return { id, outcome: { state: "read" }, dashboard: overviewOf(full), frontier: full.frontier };
};

const failed = (id: string): ProjectRead => ({ id, outcome: { state: "failed", message: "HTTP 502" }, dashboard: null, frontier: null });
const loading = (id: string): ProjectRead => ({ id, outcome: { state: "loading" }, dashboard: null, frontier: null });

const rows = (groups: readonly AgentGroup[]) => groups.map(({ id, agents }) => [id, agents.map((agent) => `${agent.project}/${agent.loop}`)]);
const by = (reads: readonly ProjectRead[], grouping: Grouping) => agentGroups(reads, grouping, NOW);

/** One agent in every state, over projects that were read, are still loading, failed, have no agents or are dormant. */
const everything = (): ProjectRead[] => [
  read("dormant", [down("old")]),
  read("empty", []),
  failed("broken"),
  read("loggd", [
    idle("ralph"),
    paused("rafa"),
    waiting("remo"),
    working("rulo", "2026-10-13T13:59:00Z"),
    loop("medi", { loopStatus: "idle" }, "pr-medic"),
  ]),
  loading("slow"),
  read("acme", [stopped("zoe", "2026-10-13T12:00:00Z"), down("ana"), loop("tria", {}, "triager")]),
];

describe("the agents by state", () => {
  it("lists the states in order, with only Stopped and Working open", () => {
    expect(by(everything(), "state").map(({ id, key, title, startsOpen, summary }) => [id, key, title, startsOpen, summary])).toEqual([
      ["state:stopped", "stopped", "Stopped", true, null],
      ["state:working", "working", "Working", true, null],
      ["state:waiting", "waiting", "Waiting on CI or merge", false, null],
      ["state:idle", "idle", "Idle", false, null],
      ["state:down", "down", "Down", false, null],
    ]);
  });

  it("leaves out a state no agent is in", () => {
    expect(rows(by([read("loggd", [idle("ralph")]), loading("slow")], "state"))).toEqual([["state:idle", ["loggd/ralph"]]]);
    expect(by([], "state")).toEqual([]);
  });

  it("puts the longest stopped first and an unreadable time last", () => {
    const reads = [
      read("loggd", [stopped("a", null), stopped("b", "2026-10-13T13:00:00Z")]),
      read("acme", [stopped("c", "not a time"), stopped("d", "2026-10-13T09:00:00Z")]),
    ];
    expect(rows(by(reads, "state"))).toEqual([["state:stopped", ["acme/d", "loggd/b", "acme/c", "loggd/a"]]]);
  });

  it("puts the freshest first among the working and the waiting", () => {
    const early = "2026-10-13T13:00:00Z";
    const late = "2026-10-13T13:55:00Z";
    const reads = [
      read("acme", [working("a", early), loop("b"), waiting("c", early)]),
      read("loggd", [working("d", late), waiting("e", late)]),
    ];
    expect(rows(by(reads, "state"))).toEqual([
      ["state:working", ["loggd/d", "acme/a", "acme/b"]],
      ["state:waiting", ["loggd/e", "acme/c"]],
    ]);
  });

  it("lists the idle, the paused among them, and the down by project, then loop", () => {
    const reads = [read("loggd", [paused("a"), idle("b"), down("z")]), read("acme", [idle("y"), paused("x"), down("w")])];
    const groups = by(reads, "state");
    expect(rows(groups)).toEqual([
      ["state:idle", ["acme/x", "acme/y", "loggd/a", "loggd/b"]],
      ["state:down", ["acme/w", "loggd/z"]],
    ]);
    expect(groups[0]!.agents.map(agentWord)).toEqual(["Paused", "Idle", "Paused", "Idle"]);
  });
});

describe("the agents by project", () => {
  it("has every project, the live before the dormant, open only where an agent stopped", () => {
    const groups = by(everything(), "project");
    expect(groups.map(({ id, key, title, summary, startsOpen }) => [id, key, title, summary, startsOpen])).toEqual([
      ["project:acme", "acme", null, "1 of 3 working", true],
      ["project:loggd", "loggd", null, "2 of 5 working", false],
      ["project:broken", "broken", null, "Could not be read", false],
      ["project:slow", "slow", null, "Reading…", false],
      ["project:dormant", "dormant", null, "0 of 1 working", false],
      ["project:empty", "empty", null, "No agents", false],
    ]);
    expect(groups.map(({ outcome }) => outcome)).toEqual([
      { state: "read" },
      { state: "read" },
      { state: "failed", message: "HTTP 502" },
      { state: "loading" },
      { state: "read" },
      { state: "read" },
    ]);
  });

  it("lists a project's agents by what they need", () => {
    const reads = [read("loggd", [down("a"), idle("b"), paused("c"), waiting("d"), loop("f"), loop("e"), stopped("g", null)])];
    expect(rows(by(reads, "project"))).toEqual([["project:loggd", ["g", "e", "f", "d", "c", "b", "a"].map((name) => `loggd/${name}`)]]);
  });
});

describe("the agents by role", () => {
  it("lists the roles in lane order, open only where an agent stopped", () => {
    expect(by(everything(), "role").map(({ id, key, title, startsOpen }) => [id, key, title, startsOpen])).toEqual([
      ["role:triager", "triager", null, false],
      ["role:coder", "coder", null, true],
      ["role:pr-medic", "pr-medic", null, false],
    ]);
  });

  it("sums up the lane, with a zero left out but for the agents working", () => {
    const nodes = [node(1), node(2), node(3, { state: "in-flight" })];
    const busy = read("loggd", [loop("ralph"), idle("rafa"), loop("medi", { loopStatus: "idle" }, "pr-medic")], { nodes });
    busy.frontier!.view!.inFlight = [{ number: 3, loop: "ralph" }] as FrontierView["inFlight"];
    expect(by([busy], "role").map(({ summary }) => summary)).toEqual(["1 of 2 working · 2 queued · 1 in work", "0 of 1 working"]);
  });

  it("counts a paused agent as its row does, not as working, and does not open for it", () => {
    const [group] = by([read("loggd", [paused("a"), loop("b")])], "role");
    expect([group!.summary, group!.startsOpen]).toEqual(["1 of 2 working", false]);
  });

  it("leaves out a lane that has tasks but no agent", () => {
    const reads = [read("loggd", [loop("medi", {}, "pr-medic")], { nodes: [node(1)] })];
    expect(factoryFloor(reads, NOW).lanes.map(({ role }) => role)).toEqual(["coder", "pr-medic"]);
    expect(rows(by(reads, "role"))).toEqual([["role:pr-medic", ["loggd/medi"]]]);
  });

  it("lists a role's agents by what they need across projects, a tie by project", () => {
    const reads = [read("loggd", [idle("a"), loop("ralph"), stopped("z", null)]), read("acme", [loop("ralph"), down("b")])];
    expect(rows(by(reads, "role"))).toEqual([["role:coder", ["loggd/z", "acme/ralph", "loggd/ralph", "loggd/a", "acme/b"]]]);
  });
});

describe("every grouping", () => {
  it("holds each agent of the lanes once", () => {
    const lanes = factoryFloor(everything(), NOW).lanes.flatMap((lane) => lane.agentCells.map(({ key }) => key)).sort();
    expect(lanes).toHaveLength(9);
    for (const [grouping] of GROUPINGS) {
      expect(by(everything(), grouping).flatMap(({ agents }) => agents.map(({ key }) => key)).sort(), grouping).toEqual(lanes);
    }
  });

  it("leaves the reads as they were", () => {
    const reads = everything();
    const before = structuredClone(reads);
    for (const [grouping] of GROUPINGS) by(reads, grouping);
    expect(reads).toEqual(before);
  });

  it("is known by its id", () => {
    expect(GROUPINGS).toEqual([["state", "State"], ["project", "Project"], ["role", "Role"]]);
    expect(["state", "project", "role", "State", "", "toString"].map(isGrouping)).toEqual([true, true, true, false, false, false]);
  });
});

describe("an agent's word", () => {
  it("says each state in one word", () => {
    expect((["blocked", "working", "waiting", "idle", "paused", "down"] as const).map((state) => agentWord({ state }))).toEqual([
      "Stopped",
      "Working",
      "Waiting",
      "Idle",
      "Paused",
      "Down",
    ]);
  });
});

describe("the phone's view", () => {
  it("offers four, in order", () => {
    expect(PHONE_VIEWS).toEqual([["overview", "Overview"], ["agents", "Agents"], ["pipeline", "Pipeline"], ["timeline", "Timeline"]]);
  });

  it.each([
    ["overview", "overview"],
    ["inbox", "overview"],
    ["agents", "agents"],
    ["matrix", "agents"],
    ["lanes", "agents"],
    ["pipeline", "pipeline"],
    ["timeline", "timeline"],
    ["", "overview"],
    ["Agents", "overview"],
    ["constructor", "overview"],
  ])("opens %j as %s", (remembered, view) => {
    expect(phoneView(remembered)).toBe(view);
  });
});

describe("the desktop's view", () => {
  it("finds its own again, whatever a phone made of it", () => {
    for (const [id] of WIDE_VIEWS) expect(wideView(id)).toBe(id);
  });

  it.each([
    ["agents", "matrix"],
    ["", "overview"],
    ["constructor", "overview"],
  ])("opens %j as %s", (remembered, view) => {
    expect(wideView(remembered)).toBe(view);
  });
});
