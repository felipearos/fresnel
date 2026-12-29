/**
 * The three lists of what waits for the operator (the Backlog's For you, the
 * factory's Needs you, the side panel's Needs you) over one project holding
 * every kind of ticket, so a list that grows a rule of its own fails here (#942).
 */
import { describe, expect, it } from "vitest";

import type { DashboardLoop, FrontierTreeNode, FrontierView, LoopRole, ParkReason, PullStatusView, StuckReason, TrackerLinkView } from "../contracts";
import { filterTree, forYouRows, matchCount, treeNumbers } from "./backlog-model";
import { yours } from "./blocked-model";
import type { ProjectRead } from "./factory-model";
import { pipeline, projectActors, ticketAsks } from "./factory-views-model";
import { ticketRows } from "./side-panel-model";
import { readTickets } from "./ticket-read";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

const loop = (name: string, role: LoopRole): DashboardLoop => ({
  loop: name,
  role,
  case: null,
  present: true,
  worktree: `/checkout/${name}`,
  loopStatus: "idle",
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
  repoUrl: "https://github.com/example-org/acme-app",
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
});
const LOOPS = [loop("rafa", "coder"), loop("medi", "pr-medic"), loop("cido", "ci-doctor")];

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

const park = (condition: ParkReason["condition"], over: Partial<ParkReason> = {}): ParkReason => ({
  loop: "rafa",
  label: "rafa-blocked",
  pr: null,
  summary: "",
  condition,
  since: at(-60),
  budgetUntil: at(60),
  remainingSeconds: 3600,
  expired: false,
  escalatedAt: null,
  ...over,
});

const block = (number: number, reason: string | null, over: Partial<StuckReason> = {}): StuckReason => ({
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

const pull = (issue: number, over: Partial<PullStatusView> = {}): PullStatusView => ({
  issue,
  pr: issue + 100,
  state: "failing",
  draft: false,
  mergedAt: null,
  labels: [],
  branch: `rafa/${issue}-x`,
  waitsOn: null,
  ...over,
});

const MIGRATION = "needs-migration: PR #110 adds a column, apply it by hand";
const UNSEEN = "blocked: draft PR #111 is code-complete, but nobody has seen it on an emulator or device";

const HUMAN = [
  { number: 1, title: "ticket 1", reason: "ready-for-human" as const },
  { number: 2, title: "ticket 2", reason: "needs-info" as const },
  { number: 3, title: "ticket 3", reason: "untriaged" as const },
  { number: 4, title: "ticket 4", reason: "held" as const },
];

const REASONS: StuckReason[] = [
  block(10, MIGRATION, { kind: "migration", pr: 110, migration: "migrations/7.sql" }),
  block(11, UNSEEN, { pr: 111 }),
  block(12, "blocked: waits for #700", { park: park({ kind: "reference", ref: "#700" }, { expired: true, budgetUntil: at(-5) }) }),
  block(13, "blocked: waits for #700", { park: park({ kind: "reference", ref: "#700" }, { summary: "#700 to land" }) }),
  block(14, "blocked: the design is not agreed", { park: park({ kind: "hold-lifted" }, { pr: 114 }) }),
  block(15, "blocked: pick one of two shapes", { park: park({ kind: "label-removed", label: "rafa-blocked" }) }),
  block(16, "blocked: flaky test", { kind: "ci-flake" }),
  // In no tree, claim or label list: only its record names it.
  block(17, "blocked: PR #117 red twice"),
];

/** Tickets with a block nobody but its PR claims, or whose PR alone decides. */
const BY_PULL = [10, 11, 20, 21, 22, 23];
const STUCK = [10, 11, 12, 13, 14, 15, 16];

const PRS: PullStatusView[] = [
  pull(10),
  pull(11, { state: "green", draft: true }),
  pull(20, { labels: ["hold"] }),
  pull(21, { state: "green", labels: ["rafa-done"] }),
  pull(22, { labels: ["waits-on-pr"], waitsOn: { pr: 90 } }),
  pull(23, { labels: ["merge-rescue", "medi-wip"] }),
];

const VIEW: FrontierView = {
  ready: [],
  occupied: [],
  specs: [],
  inFlight: BY_PULL.map((number) => ({ number, title: `ticket ${number}`, loop: null, claim: `PR #${number + 100}`, queued: true })),
  blocked: [],
  gates: [],
  stuck: STUCK.map((number) => ({ number, title: `ticket ${number}`, label: "rafa-blocked" })),
  tree: [
    {
      spec: { number: 30, title: "a stuck spec", state: "open", detail: null, stuck: "rafa-blocked", blockers: [] },
      under: null,
      subSpecs: [],
      total: 0,
      complete: false,
      specStillOpen: true,
      roots: [
        ...HUMAN.map(({ number, reason }) => node(number, "open", { human: reason })),
        ...STUCK.map((number) => node(number, BY_PULL.includes(number) ? "in-flight" : "open", { stuck: "rafa-blocked" })),
        ...[20, 21, 22, 23].map((number) => node(number, "in-flight")),
        node(40, "ready"),
      ],
    },
  ],
  stuckReasons: REASONS,
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: HUMAN,
  dropped: [],
};

const project = (id: string, tracker?: TrackerLinkView): ProjectRead => ({
  id,
  outcome: { state: "read" },
  dashboard: { loops: LOOPS, tracker } as unknown as ProjectRead["dashboard"],
  frontier: { readAt: at(0), view: VIEW, problem: null, prs: PRS },
});

const sorted = (numbers: number[]): number[] => [...numbers].sort((a, b) => a - b);
const asked = (reads: ProjectRead[]): number[] => sorted(ticketAsks(reads, NOW).flatMap((ask) => ask.tickets.map((ticket) => ticket.number)));
const forYou = (read: ProjectRead): number[] => sorted(forYouRows(projectActors(read, NOW).values()).map((row) => row.number));
const panel = (tracker: TrackerLinkView["kind"] = "github") => ticketRows(readTickets({ view: VIEW, prs: PRS }, { tracker, loops: LOOPS, nowMs: NOW }));
const needsYou = (tracker?: TrackerLinkView["kind"]): number[] => sorted(panel(tracker).filter((row) => row.group === "needs-you").map((row) => row.number));

const HELD = 4;
const YOURS = [1, 2, 3, HELD, 10, 11, 12, 14, 15, 17, 20, 21, 30];

describe("the three lists of what waits for the operator", () => {
  it("hold the same tickets, a held one apart", () => {
    const read = project("acme");
    expect(forYou(read)).toEqual(YOURS);
    expect(needsYou()).toEqual(YOURS);
    expect(asked([read])).toEqual(YOURS.filter((number) => number !== HELD));
  });

  it("hold what only a person can end, and nothing another agent or a probe has", () => {
    const lists = [forYou(project("acme")), needsYou(), asked([project("acme")])];
    for (const list of lists) {
      // The two parks a person ends, and the PR handed to a person to merge.
      expect(list).toEqual(expect.arrayContaining([14, 15, 21]));
      // The live reference park, the flake, the PR behind another and the medic's.
      expect(list.filter((number) => [13, 16, 22, 23].includes(number))).toEqual([]);
    }
  });

  it("are what the Backlog's tree draws and counts on its For you filter", () => {
    const mine = new Set(yours(projectActors(project("acme"), NOW).values()).map((ticket) => ticket.number));
    // The tree has no row for a ticket only its block record names.
    const drawn = YOURS.filter((number) => number !== 17);
    expect(sorted([...treeNumbers(filterTree(VIEW.tree, "", "you", mine))])).toEqual(drawn);
    expect(matchCount(VIEW.tree, "", "you", mine)).toBe(drawn.length);
  });

  it("asks across projects, each ticket with its reason", () => {
    const asks = ticketAsks([project("acme"), project("other")], NOW);
    const one = [
      ["triaged for a person", [[1, null]]],
      ["waits on its reporter", [[2, null]]],
      ["needs a migration", [[10, `${MIGRATION} · migrations/7.sql`]]],
      [
        "stuck on a blocked label",
        [
          [11, UNSEEN],
          [14, "take `hold` off PR #114: blocked: the design is not agreed"],
          [15, "decide, then take `rafa-blocked` off: blocked: pick one of two shapes"],
          [17, "blocked: PR #117 red twice"],
          [30, "no block reason found"],
        ],
      ],
      [
        "a pull request needs a person",
        [
          [20, "`hold` is on PR #120"],
          [21, "PR #121 was handed to a person to merge"],
        ],
      ],
      ["park ran out", [[12, "park ran out: #700 to land never held · blocked: waits for #700"]]],
      ["untriaged, and no triager runs", [[3, null]]],
    ];
    const said = (id: string) => asks.filter((ask) => ask.project === id).map((ask) => [ask.why, ask.tickets.map((ticket) => [ticket.number, ticket.detail])]);
    expect(said("acme")).toEqual(one);
    expect(said("other")).toEqual(one);
  });

  it("asks nothing about a pull request where the tickets are not GitHub's", () => {
    const linear = project("acme", { kind: "linear" } as TrackerLinkView);
    const without = YOURS.filter((number) => number !== 20 && number !== 21);
    expect(forYou(linear)).toEqual(without);
    expect(needsYou("linear")).toEqual(without);
    expect(asked([linear])).toEqual(without.filter((number) => number !== HELD));
    expect(asked([project("acme", { kind: "github" } as TrackerLinkView)])).toContain(20);
  });

  it("is empty until a project's two reads are in", () => {
    const read = project("acme");
    expect(projectActors({ ...read, dashboard: null }, NOW).size).toBe(0);
    expect(projectActors({ ...read, frontier: null }, NOW).size).toBe(0);
    expect(projectActors({ ...read, frontier: { ...read.frontier!, view: null } }, NOW).size).toBe(0);
  });
});

describe("a blocked ticket with an open pull request", () => {
  it.each([
    [10, "failing", `${MIGRATION} · migrations/7.sql`],
    [11, "green", UNSEEN],
  ])("#%i stays in review with its PR, and says it is the operator's and why", (number, state, line) => {
    const act = { who: "you", name: "You", running: null, because: "block", line };
    const chip = pipeline([project("acme")], NOW)[0]!.columns.review.find((entry) => entry.number === number);
    expect(chip).toMatchObject({ pr: { number: number + 100, state }, held: null, heldKind: null, act });
    expect(forYouRows(projectActors(project("acme"), NOW).values()).find((row) => row.number === number)?.actor).toEqual(act);
    expect(panel().find((row) => row.number === number)).toMatchObject({ state: "in-flight", pull: { pr: number + 100 }, act });
  });
});
