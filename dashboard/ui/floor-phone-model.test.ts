import { describe, expect, it } from "vitest";

import type { Dashboard, DashboardLoop, FrontierTreeNode, FrontierView, LoopRole, PullStatusView } from "../contracts";
import { overviewOf } from "../overview";
import type { ProjectRead, ReadOutcome } from "./factory-model";
import { askRank, projectSummary, type TicketAsk } from "./factory-views-model";
import { askTitle, floorCounts, isAsleep, needsRows, nothingLine, phoneNotes, projectFacts, projectStatus, ticketsPending } from "./floor-phone-model";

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
const waiting = (name: string): DashboardLoop => loop(name, { lastEvent: { name: "pr-wait", at: "2026-10-13T13:50:00Z" } });
const idle = (name: string): DashboardLoop => loop(name, { loopStatus: "idle" });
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
const stuck = (number: number) => node(number, { state: "blocked", stuck: "ralph-blocked" });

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

const needsInfo = (number: number): FrontierView["human"][number] => ({ number, title: `ticket ${number}`, reason: "needs-info" });
const merged = (issue: number): PullStatusView => ({ issue, pr: issue * 10, state: "merged", draft: false, mergedAt: "2026-10-13T10:00:00Z" });

const summary = (loops: DashboardLoop[], floor?: Floor) => projectSummary(read("loggd", loops, floor), NOW);

describe("the rows of Needs you", () => {
  const names = (reads: readonly ProjectRead[]) =>
    needsRows(reads, NOW).map((row) => (row.kind === "agent" ? `${row.item.project}/${row.item.loop}` : `${row.ask.project}: ${row.ask.why}`));

  it("lists the longest stopped agent first, whatever its project, and an unknown time last", () => {
    const reads = [
      read("loggd", [stopped("ralph", "2026-10-13T13:00:00Z"), stopped("bad", "not a time"), stopped("rulo", "2026-10-13T09:00:00Z"), loop("rafa")]),
      read("acme", [stopped("zoe", null), stopped("ana", null), stopped("remo", "2026-10-13T11:00:00Z")]),
    ];
    expect(names(reads)).toEqual(["loggd/rulo", "acme/remo", "loggd/ralph", "acme/ana", "acme/zoe", "loggd/bad"]);
  });

  it("breaks a tie by project, then loop", () => {
    const at = "2026-10-13T13:00:00Z";
    expect(names([read("loggd", [stopped("b", at), stopped("a", at)]), read("acme", [stopped("c", at)])])).toEqual(["acme/c", "loggd/a", "loggd/b"]);
  });

  it("lists the asks after the agents, by reason across projects, in the order of the reads within one", () => {
    const reads = [
      read("loggd", [idle("ralph")], { nodes: [stuck(1)] }),
      read("acme", [stopped("remo", null)], { nodes: [stuck(2)], human: [needsInfo(3)] }),
    ];
    expect(names(reads)).toEqual([
      "acme/remo",
      "acme: waits on its reporter",
      "loggd: stuck on a blocked label",
      "acme: stuck on a blocked label",
    ]);
  });

  it("gives every row a key of its own and leaves the reads as they were", () => {
    const reads = [read("loggd", [stopped("b", null), stopped("a", null)], { nodes: [stuck(1)] })];
    const before = structuredClone(reads);
    const keys = needsRows(reads, NOW).map((row) => row.key);
    expect(new Set(keys).size).toBe(3);
    expect(reads).toEqual(before);
  });
});

describe("an ask's title", () => {
  // In the order they are asked in: a reason reworded or added at its source fails here, not on the page.
  const titles: [why: string, one: string, many: string][] = [
    ["triaged for a person", "1 ticket triaged for a person", "5 tickets triaged for a person"],
    ["waits on its reporter", "1 ticket waits on its reporter", "5 tickets wait on their reporters"],
    [
      "does not say which repository builds it",
      "1 ticket does not say which repository builds it",
      "5 tickets do not say which repository builds them",
    ],
    ["needs a migration", "1 ticket needs a migration", "5 tickets need a migration"],
    ["stuck on a blocked label", "1 ticket stuck on a blocked label", "5 tickets stuck on a blocked label"],
    ["assigned to you", "1 ticket assigned to you", "5 tickets assigned to you"],
    ["a pull request needs a person", "1 ticket has a pull request that needs a person", "5 tickets have pull requests that need a person"],
    ["park ran out", "1 ticket whose park ran out", "5 tickets whose park ran out"],
    ["untriaged, and no triager runs", "1 ticket untriaged, and no triager runs", "5 tickets untriaged, and no triager runs"],
  ];
  const tickets = (count: number): TicketAsk["tickets"] =>
    Array.from({ length: count }, (_, index) => ({ number: index + 1, ref: `#${index + 1}`, title: "", url: null, detail: null }));

  it.each(titles)("%s", (why, one, many) => {
    expect(askTitle({ why, tickets: tickets(1) })).toBe(one);
    expect(askTitle({ why, tickets: tickets(5) })).toBe(many);
  });

  it("covers the reasons as they are ranked", () => {
    expect(titles.map(([why]) => askRank(why))).toEqual(titles.map((_, index) => index));
  });
});

describe("a project's status", () => {
  const fine: ReadOutcome = { state: "read" };
  const bad: ReadOutcome = { state: "failed", message: "HTTP 502" };
  const awake = { asleep: false, old: false, tickets: fine };
  const both = { asleep: true, old: true, tickets: bad };

  it("says the first that applies", () => {
    expect(projectStatus(projectSummary(failed("loggd"), NOW), both)).toEqual({ tone: "warn", label: "Not read" });
    expect(projectStatus(projectSummary(loading("loggd"), NOW), both)).toEqual({ tone: "quiet", label: "Reading…" });
    expect(projectStatus(summary([stopped("a", null), stopped("b", null), loop("c")]), both)).toEqual({ tone: "bad", label: "2 stopped" });
    expect(projectStatus(summary([loop("a")]), both)).toEqual({ tone: "info", label: "Asleep" });
    expect(projectStatus(summary([loop("a")]), { ...both, asleep: false })).toEqual({ tone: "warn", label: "Tickets not read" });
    expect(projectStatus(summary([loop("a")]), { ...awake, old: true })).toEqual({ tone: "warn", label: "Old read" });
    expect(projectStatus(summary([loop("a"), idle("b")]), awake)).toEqual({ tone: "good", label: "Working" });
    expect(projectStatus(summary([waiting("a")]), awake)).toEqual({ tone: "good", label: "Working" });
    expect(projectStatus(summary([idle("a"), down("b")]), awake)).toEqual({ tone: "quiet", label: "Idle" });
    expect(projectStatus(summary([down("a"), down("b")]), awake)).toEqual({ tone: "quiet", label: "Not running" });
  });

  it("is asleep until the wake time, and not when awake or unread", () => {
    const until = (at: string | null) => ({ since: "2026-10-13T10:00:00Z", why: null, until: at });
    expect(isAsleep(until(null), NOW)).toBe(true);
    expect(isAsleep(until("2026-10-13T14:00:01Z"), NOW)).toBe(true);
    expect(isAsleep(until("2026-10-13T14:00:00Z"), NOW)).toBe(false);
    expect(isAsleep(null, NOW)).toBe(false);
    expect(isAsleep(undefined, NOW)).toBe(false);
  });
});

describe("a project's facts", () => {
  it("counts the agents mid-iteration, and leaves out a queue or a day's merges of zero", () => {
    expect(projectFacts(summary([loop("a"), waiting("b"), idle("c")], { nodes: [node(1), node(2)], prs: [merged(9)] }))).toEqual([
      "2 of 3 working",
      "2 queued",
      "1 shipped",
    ]);
    expect(projectFacts(summary([idle("a")]))).toEqual(["0 of 1 working"]);
  });

  it("says a read project has no agents, and nothing of one never read", () => {
    expect(projectFacts(summary([]))).toEqual(["No agents"]);
    expect(projectFacts(projectSummary(failed("loggd"), NOW))).toEqual([]);
    expect(projectFacts(projectSummary(loading("loggd"), NOW))).toEqual([]);
  });
});

describe("the floor's counts", () => {
  it("sums every project, and counts tickets rather than asks", () => {
    const reads = [
      read("loggd", [stopped("a", null), loop("b"), waiting("c"), idle("d"), down("e")], { nodes: [stuck(1), stuck(2), node(3)], prs: [merged(9)] }),
      read("acme", [loop("f"), loop("g")], { nodes: [stuck(4), node(5)], human: [needsInfo(6)], prs: [merged(8)] }),
      failed("blog"),
    ];
    expect(floorCounts(reads, NOW)).toEqual({ stopped: 1, tickets: 4, working: 3, waiting: 1, idle: 1, queued: 2, shipped: 2 });
  });
});

describe("tickets that were not read", () => {
  const without = (id: string, tickets: ReadOutcome): ProjectRead => ({ ...read(id, [loop("a")]), frontier: null, tickets });
  const bad: ReadOutcome = { state: "failed", message: "the quota is spent" };

  it("never read as nothing waiting", () => {
    expect(nothingLine([read("loggd", []), read("acme", [])])).toBe("Nothing is waiting on you.");
    expect(nothingLine([read("loggd", []), without("acme", bad)])).toBe("Nothing is waiting on you on the projects that were read.");
    expect(nothingLine([without("acme", { state: "loading" })])).toBe("Reading every project…");
    expect(nothingLine([failed("loggd"), without("acme", bad)])).toBe("No project could be read.");
  });

  it("keep the list's length from being a count until they answer", () => {
    expect(ticketsPending([read("loggd", []), without("acme", { state: "loading" })])).toBe(true);
    expect(ticketsPending([read("loggd", []), without("acme", bad)])).toBe(false);
  });

  it("are named with the reason, and not as an earlier read", () => {
    expect(phoneNotes([without("acme", bad)], ["acme"])).toEqual({ line: "1 project not read", notes: ["The tickets of acme could not be read: the quota is spent"] });
  });
});

describe("the line over the notes", () => {
  it("counts each project once, and says nothing for none", () => {
    const reads = [read("loggd", []), failed("acme"), loading("blog")];
    expect(phoneNotes([read("loggd", [])], [])).toBeNull();
    expect(phoneNotes(reads, [])?.line).toBe("1 project not read");
    expect(phoneNotes(reads, ["acme"])?.line).toBe("1 project not read");
    expect(phoneNotes(reads, ["acme", "loggd"])).toEqual({
      line: "2 projects not read",
      notes: ["Not read: loggd. Anything this page shows of it is from an earlier read.", "acme could not be read: HTTP 502"],
    });
  });
});
