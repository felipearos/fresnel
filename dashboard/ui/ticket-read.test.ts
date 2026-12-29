/**
 * The contract of the one place that joins a backlog read by ticket number
 * (#1248, #1282): which list wins where two disagree, and when a pull request
 * may be tied to a ticket at all.
 */
import { describe, expect, it } from "vitest";

import type { FrontierTreeGroup, FrontierTreeNode, FrontierView, ParkReason, PullStatusView, StuckReason, TicketTrailView } from "../contracts";
import type { ActorLoop } from "./blocked-model";
import { type TicketContext, type TicketSource, readTickets } from "./ticket-read";

const NOW = Date.parse("2026-12-23T12:00:00Z");

const LOOPS: ActorLoop[] = [
  { loop: "rafa", role: "coder", supervisor: "alive" },
  { loop: "medi", role: "pr-medic", supervisor: "alive" },
];

const GITHUB: TicketContext = { tracker: "github", loops: LOOPS, nowMs: NOW };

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

type Spec = NonNullable<FrontierTreeGroup["spec"]>;

const spec = (number: number, over: Partial<Spec> = {}): Spec => ({
  number,
  title: `spec ${number}`,
  state: "open",
  detail: null,
  stuck: null,
  blockers: [],
  ...over,
});

const group = (heading: Spec | null, ...roots: FrontierTreeNode[]): FrontierTreeGroup => ({
  spec: heading,
  under: null,
  subSpecs: [],
  total: roots.length,
  complete: false,
  specStillOpen: true,
  roots,
});

const view = (over: Partial<FrontierView> = {}): FrontierView => ({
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

const block = (number: number, title = `ticket ${number}`): StuckReason => ({
  number,
  title,
  kind: "other",
  reason: "blocked: the design is not agreed",
  pr: null,
  migration: null,
  at: null,
  park: null,
});

const pull = (issue: number, over: Partial<PullStatusView> = {}): PullStatusView => ({
  issue,
  pr: issue + 100,
  state: "green",
  draft: false,
  mergedAt: null,
  labels: [],
  branch: `rafa/${issue}-x`,
  waitsOn: null,
  ...over,
});

const ITERATION = { loop: "rafa", iteration: 3, startedAt: "2026-12-23T10:00:00Z", endedAt: null, outcome: null };
const WAIT = {
  pr: 101,
  mode: "ci" as const,
  outcome: "red",
  endedAt: "2026-12-23T11:00:00Z",
  seconds: 600,
  failed: ["test"],
  failedUrl: null,
};

const trail = (issue: number): TicketTrailView => ({
  issue,
  claimedAt: "2026-12-23T10:00:00Z",
  iterations: [ITERATION],
  waits: [WAIT],
  bounces: 1,
});

const read = (over: Partial<FrontierView>, rest: Omit<TicketSource, "view"> = {}) => readTickets({ view: view(over), ...rest }, GITHUB);

describe("readTickets, where the lists disagree", () => {
  it("gives a ticket every list names once, as the tree has it", () => {
    const tickets = read({
      tree: [group(null, node(1, "ready", { title: "from the tree", stuck: "rafa-blocked", human: "needs-info" }))],
      inFlight: [{ number: 1, title: "from inFlight", loop: "rafa", claim: "rafa-wip", queued: true }],
      blocked: [{ number: 1, title: "from blocked", blockers: [9], stuck: "medi-blocked" }],
      stuck: [{ number: 1, title: "from stuck", label: "medi-blocked" }],
      human: [{ number: 1, title: "from human", reason: "held" }],
      stuckReasons: [block(1, "from stuckReasons")],
    });
    expect(tickets.open).toHaveLength(1);
    expect(tickets.get(1)).toMatchObject({
      number: 1,
      title: "from the tree",
      state: "ready",
      place: "ticket",
      stuck: "rafa-blocked",
      human: "needs-info",
      claim: { loop: "rafa", claim: "rafa-wip" },
      reason: { reason: "blocked: the design is not agreed" },
    });
  });

  it.each<[string, Partial<FrontierView>, string]>([
    ["inFlight", { inFlight: [{ number: 1, title: "alone", loop: "rafa", claim: "rafa-wip", queued: true }] }, "in-flight"],
    ["blocked", { blocked: [{ number: 1, title: "alone", blockers: [9], stuck: null }] }, "blocked"],
    ["stuck", { stuck: [{ number: 1, title: "alone", label: "rafa-blocked" }] }, "open"],
    ["human", { human: [{ number: 1, title: "alone", reason: "needs-info" }] }, "open"],
    ["stuckReasons", { stuckReasons: [block(1, "alone")] }, "open"],
  ])("makes an open ticket of one only %s names", (_list, over, state) => {
    const { open } = read(over);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ number: 1, title: "alone", place: "outside", state, spec: null });
  });

  it("takes the detail from the tree only for a ticket with no repository", () => {
    const tickets = read({
      tree: [
        group(
          null,
          node(1, "open", { human: "no-repository", detail: "the tree: two repo labels" }),
          node(2, "open", { human: "needs-info", detail: "the tree: who holds it" }),
          node(3, "in-flight", { detail: "the tree: rafa-wip" }),
        ),
      ],
      human: [
        { number: 1, title: "ticket 1", reason: "no-repository", detail: "the list: no repo label" },
        { number: 2, title: "ticket 2", reason: "needs-info", detail: "the list: a question" },
      ],
    });
    expect(tickets.get(1)?.detail).toBe("the tree: two repo labels");
    expect(tickets.get(2)?.detail).toBe("the list: a question");
    expect(tickets.get(3)?.detail).toBeNull();
  });

  it("keeps the tree's own detail apart, for a spec too, and none outside the tree", () => {
    const tickets = read({
      tree: [group(spec(30, { detail: "PR #130" }), node(1, "occupied", { detail: "held by #2" }), node(2, "ready"))],
      inFlight: [{ number: 3, title: "ticket 3", loop: "rafa", claim: "rafa-wip", queued: true }],
      blocked: [{ number: 4, title: "ticket 4", blockers: [1], stuck: null }],
    });
    expect([30, 1, 2, 3, 4].map((number) => tickets.get(number)?.treeDetail)).toEqual(["PR #130", "held by #2", null, null, null]);
    expect(tickets.get(1)?.detail).toBeNull();
    expect([3, 4].map((number) => tickets.get(number)?.otherBlockers)).toEqual([[], []]);
  });

  it("titles a spec whose heading has no title from inFlight", () => {
    const tickets = read({
      tree: [group(spec(30, { title: null }), node(1, "ready"))],
      inFlight: [{ number: 30, title: "the spec's title", loop: null, claim: "PR #130", queued: false }],
    });
    expect(tickets.get(30)).toMatchObject({ title: "the spec's title", place: "spec", state: "open" });
  });

  it("gathers the blockers from the blocked list, the node and the spec", () => {
    const tickets = read({
      tree: [
        group(
          spec(30, { state: "blocked", blockers: [73] }),
          node(1, "blocked", { otherBlockers: [71] }),
          node(2, "blocked", { otherBlockers: [72] }),
          node(3, "blocked", { otherBlockers: [74] }),
        ),
      ],
      blocked: [
        { number: 1, title: "ticket 1", blockers: [70, 71], stuck: null },
      ],
    });
    expect(tickets.get(1)?.blockers).toEqual([70, 71]);
    expect(tickets.get(2)?.blockers).toEqual([72]);
    expect(tickets.get(3)?.blockers).toEqual([74]);
    expect(tickets.get(30)?.blockers).toEqual([73]);
    // Only the list's own: the queue does not hold the other three.
    expect([1, 2, 3, 30].map((number) => tickets.get(number)?.queueBlockers)).toEqual([[70, 71], [], [], []]);
    // Only the tree's own.
    expect([1, 2, 3, 30].map((number) => tickets.get(number)?.otherBlockers)).toEqual([[71], [72], [74], [73]]);
  });

  it("counts the ticket one is drawn under as a blocker, but not the holder of its group, nor a closed one", () => {
    const tickets = read({
      tree: [
        group(
          null,
          node(10, "ready", { children: [node(12, "blocked", { otherBlockers: [71, 5] }), node(13, "occupied", { heldBy: 10 })] }),
          node(5, "done"),
        ),
      ],
    });
    expect(tickets.get(12)?.blockers).toEqual([10, 71]);
    // As the tree says it: without the ticket above, and nothing dropped.
    expect(tickets.get(12)?.otherBlockers).toEqual([71, 5]);
    expect(tickets.get(13)?.blockers).toEqual([]);
  });

  it("gives the blockers of all three once each and in order, without the holder of the group", () => {
    const tickets = read({
      tree: [
        group(
          spec(30, { state: "blocked", blockers: [8, 4] }),
          node(7, "ready", { children: [node(1, "blocked", { otherBlockers: [9, 3] }), node(2, "occupied", { heldBy: 7, otherBlockers: [4] })] }),
        ),
      ],
      blocked: [{ number: 1, title: "ticket 1", blockers: [9, 7, 2], stuck: null }],
    });
    expect([1, 2, 30].map((number) => tickets.get(number)?.blockers)).toEqual([[2, 3, 7, 9], [4], [4, 8]]);
  });

  it("leaves out a closed blocker wherever it is named, one the tree closes only later too", () => {
    const tickets = read({
      tree: [
        group(spec(30), node(7, "done", { children: [node(1, "blocked", { otherBlockers: [3, 4, 20, 21] })] }), node(3, "done")),
        group(spec(20, { state: "done" })),
        group(spec(21, { state: null })),
      ],
      blocked: [{ number: 1, title: "ticket 1", blockers: [3, 7], stuck: null }],
    });
    expect(tickets.get(1)?.blockers).toEqual([4]);
  });

  it("takes the first label and repository of two flat lists that differ", () => {
    const tickets = read({
      inFlight: [{ number: 1, title: "ticket 1", repo: "api", loop: null, claim: "PR #101", queued: true }],
      blocked: [{ number: 1, title: "ticket 1", repo: "web", blockers: [], stuck: "rafa-blocked" }],
      stuck: [{ number: 1, title: "ticket 1", label: "medi-blocked" }],
    });
    expect(tickets.get(1)).toMatchObject({ repo: "api", stuck: "rafa-blocked" });
  });

  const HEADING = group(spec(30, { blockers: [73], detail: "as a heading" }), node(1, "ready"));
  const AS_TICKET = group(spec(40), node(30, "in-flight", { otherBlockers: [71], detail: "as a ticket" }));
  it.each<[string, FrontierTreeGroup[]]>([
    ["heading first", [HEADING, AS_TICKET]],
    ["ticket first", [AS_TICKET, HEADING]],
  ])("reads a number that is both a heading and a ticket as a ticket, %s", (_order, tree) => {
    const tickets = read({ tree });
    expect(tickets.open.filter((ticket) => ticket.number === 30)).toHaveLength(1);
    expect(tickets.get(30)).toMatchObject({ place: "ticket", state: "in-flight", blockers: [71, 73], spec: { number: 40, title: "spec 40" } });
    expect(tickets.get(30)).toMatchObject({ otherBlockers: [71], treeDetail: "as a ticket" });
  });

  it("gives a ticket the tree repeats once, as the tree has it first", () => {
    const tickets = read({
      tree: [
        group(
          null,
          node(1, "blocked", { otherBlockers: [71], detail: "first" }),
          node(2, "ready", { children: [node(1, "ready", { otherBlockers: [72], detail: "second" })] }),
        ),
      ],
    });
    expect(tickets.open.map((ticket) => ticket.number)).toEqual([1, 2]);
    expect(tickets.get(1)).toMatchObject({ state: "blocked", otherBlockers: [71], treeDetail: "first" });
  });

  it("names the group's spec on every ticket under it, nested ones too", () => {
    const tickets = read({
      tree: [group(spec(30), node(1, "ready", { children: [node(2, "blocked", { children: [node(3, "blocked")] })] })), group(null, node(4, "ready"))],
    });
    expect(tickets.get(1)?.spec).toEqual({ number: 30, title: "spec 30" });
    expect(tickets.get(2)?.spec).toEqual({ number: 30, title: "spec 30" });
    expect(tickets.get(3)?.spec).toEqual({ number: 30, title: "spec 30" });
    expect(tickets.get(4)?.spec).toBeNull();
    expect(tickets.get(30)?.spec).toBeNull();
  });

  it("keeps a ticket the tree has closed closed, whatever else names it", () => {
    const tickets = read({
      tree: [group(spec(30), node(1, "done", { title: "landed", repo: "web", children: [node(2, "ready")] }))],
      inFlight: [{ number: 1, title: "stale", loop: "rafa", claim: "rafa-wip", queued: true }],
      stuck: [{ number: 1, title: "stale", label: "rafa-blocked" }],
      human: [{ number: 1, title: "stale", reason: "needs-info" }],
      stuckReasons: [block(1, "stale")],
    });
    expect(tickets.open.map((ticket) => ticket.number)).toEqual([30, 2]);
    expect(tickets.get(1)).toBeUndefined();
    expect(tickets.closed(1)).toEqual({ number: 1, title: "landed", repo: "web", spec: { number: 30, title: "spec 30" }, place: "ticket" });
    expect(tickets.get(2)?.state).toBe("ready");
    expect(tickets.closed(2)).toBeUndefined();
  });

  it("finds a closed ticket nested under an open one, and no open or unknown number", () => {
    const tickets = read({ tree: [group(spec(30), node(2, "ready", { children: [node(3, "done", { title: "Shipped" })] }))] });
    expect(tickets.closed(3)).toMatchObject({ title: "Shipped", place: "ticket" });
    expect([2, 30, 99].map((number) => tickets.closed(number))).toEqual([undefined, undefined, undefined]);
  });

  // The frontier says a spec is closed by a title with no state.
  it.each(["done", null] as const)("gives a closed spec (state %s) as closed, and its open tickets as open", (state) => {
    const tickets = read({ tree: [group(spec(30, { state }), node(1, "ready"))] });
    expect(tickets.closed(30)).toEqual({ number: 30, title: "spec 30", spec: null, place: "spec" });
    expect(tickets.open.map((ticket) => ticket.number)).toEqual([1]);
    expect(tickets.unread.has(30)).toBe(false);
  });

  it("makes no ticket of a spec that was not read", () => {
    const tickets = read({ tree: [group(spec(30, { state: null, title: null }), node(1, "ready"))] });
    expect(tickets.open.map((ticket) => ticket.number)).toEqual([1]);
    expect(tickets.get(30)).toBeUndefined();
    expect(tickets.closed(30)).toBeUndefined();
    expect([...tickets.unread]).toEqual([30]);
  });
});

describe("readTickets, a ticket outside the tree", () => {
  const listed = { number: 1, title: "ticket 1" };
  const IN_FLIGHT: Partial<FrontierView> = { inFlight: [{ ...listed, loop: "rafa", claim: "rafa-wip", queued: true }] };
  const BLOCKED: Partial<FrontierView> = { blocked: [{ ...listed, blockers: [9], stuck: null }] };
  const OCCUPIED: Partial<FrontierView> = { occupied: [{ ...listed, heldBy: 2 }] };
  const READY: Partial<FrontierView> = {
    ready: [{ spec: null, staffingGroup: null, waiting: 0, tickets: [{ ...listed, frees: 3, stuck: "rafa-blocked" }] }],
  };
  const GATE: Partial<FrontierView> = { gates: [listed] };

  it.each<[string, Partial<FrontierView>]>([
    ["in-flight", { ...IN_FLIGHT, ...BLOCKED, ...OCCUPIED, ...READY, ...GATE }],
    ["blocked", { ...BLOCKED, ...OCCUPIED, ...READY, ...GATE }],
    ["occupied", { ...OCCUPIED, ...READY, ...GATE }],
    ["ready", { ...READY, ...GATE }],
    ["open", GATE],
  ])("is %s before what the lists after that one say", (state, over) => {
    expect(read(over).open.map((ticket) => ticket.state)).toEqual([state]);
  });

  it("has its state from the tree once the tree has it, a spec too", () => {
    const lists = { ...IN_FLIGHT, ...BLOCKED, ...READY };
    expect(read({ ...lists, tree: [group(null, node(1, "occupied"))] }).get(1)?.state).toBe("occupied");
    expect(read({ ...lists, tree: [group(spec(1, { state: "blocked" }))] }).get(1)?.state).toBe("blocked");
  });

  it("has what it frees and its block's label from the ready list", () => {
    expect(read(READY).get(1)).toMatchObject({ frees: 3, stuck: "rafa-blocked" });
    // The tree's own count wins.
    expect(read({ ...READY, tree: [group(null, node(1, "ready", { frees: 5 }))] }).get(1)?.frees).toBe(5);
  });

  it("is open when only the queue's lists, the gates or the specs name it, after the others", () => {
    const { open } = read({
      specs: [{ number: 5, title: "ticket 5", children: 2 }],
      gates: [{ number: 4, title: "ticket 4" }],
      ready: [{ spec: null, staffingGroup: null, waiting: 0, tickets: [{ number: 3, title: "ticket 3", frees: 0, stuck: null }] }],
      occupied: [{ number: 2, title: "ticket 2", heldBy: 7 }],
      stuckReasons: [block(6)],
      tree: [group(null, node(7, "ready"))],
    });
    expect(open.map((ticket) => [ticket.number, ticket.place])).toEqual([
      [7, "ticket"],
      [6, "outside"],
      [2, "outside"],
      [3, "outside"],
      [4, "outside"],
      [5, "outside"],
    ]);
  });
});

describe("readTickets, what holds a ticket", () => {
  const claimed = (number: number, loop: string | null) => ({ number, title: `ticket ${number}`, loop, claim: loop === null ? "PR #9" : `${loop}-wip`, queued: true });

  it("runs only while the supervisor of the loop that claims it is alive", () => {
    const source: TicketSource = { view: view({ inFlight: [claimed(1, "rafa"), claimed(2, "rita"), claimed(3, null)], gates: [{ number: 4, title: "ticket 4" }] }) };
    const loops: ActorLoop[] = [...LOOPS, { loop: "rita", role: "coder", supervisor: "dead" }];
    const running = (context: Partial<TicketContext>) => readTickets(source, { ...GITHUB, ...context }).open.map((ticket) => [ticket.number, ticket.running]);
    expect(running({ loops })).toEqual([[1, true], [2, false], [3, false], [4, false]]);
    expect(running({ loops: null })).toEqual([[1, false], [2, false], [3, false], [4, false]]);
  });

  it("is held by the ticket the tree names, else the one the occupied list does", () => {
    const tickets = read({
      tree: [group(null, node(1, "occupied", { heldBy: 7 }), node(3, "ready"))],
      occupied: [
        { number: 1, title: "ticket 1", heldBy: 8 },
        { number: 2, title: "ticket 2", heldBy: 9 },
      ],
    });
    expect([1, 2, 3].map((number) => tickets.get(number)?.heldBy)).toEqual([7, 9, null]);
  });

  it("waits on the open and the unreadable ones in another repository, from the blocked list or else the tree", () => {
    const open = { reference: "example-org/infra#15", state: "open" } as const;
    const closed = { reference: "example-org/infra#16", state: "closed" } as const;
    const unreadable = { reference: "example-org/private#9", state: "unreadable", reason: "read failed" } as const;
    const tree = [group(null, node(1, "blocked", { foreignBlockers: [closed, unreadable] }))];
    const holding = (over: Partial<FrontierView>) => read(over).get(1)?.foreignBlockers;
    const row = { number: 1, title: "ticket 1", blockers: [], stuck: null };
    expect(holding({ tree, blocked: [{ ...row, foreignBlockers: [open, closed, unreadable] }] })).toEqual([open, unreadable]);
    expect(holding({ tree, blocked: [{ ...row, foreignBlockers: [open] }] })).toEqual([open]);
    expect(holding({ tree })).toEqual([unreadable]);
    expect(holding({ tree, blocked: [{ ...row, foreignBlockers: [] }] })).toEqual([unreadable]);
    expect(holding({ tree, blocked: [row] })).toEqual([unreadable]);
    expect(holding({ blocked: [{ ...row, foreignBlockers: [closed] }] })).toEqual([]);
    expect(holding({ blocked: [row] })).toEqual([]);
  });

  it("carries the references the frontier dropped, which make no ticket by themselves", () => {
    const references = [
      { heading: "Blocked by", reference: "example-org/archive#165", reason: "not an issue of acme/widgets" },
      { heading: "Parent", reference: "OPS-12", reason: "not a ticket of ACME" },
    ];
    const tree = [group(null, node(1, "ready"), node(2, "ready"))];
    const tickets = read({ tree, dropped: [{ number: 1, title: "ticket 1", references }, { number: 8, title: "ticket 8", references }] });
    expect(tickets.get(1)?.dropped).toEqual(references);
    expect(tickets.get(2)?.dropped).toEqual([]);
    expect(tickets.open.map((ticket) => ticket.number)).toEqual([1, 2]);
  });

  it("reads a view an older host stored, without the fields it did not know", () => {
    expect(read({ tree: [group(null, node(1, "ready"))], dropped: undefined }).get(1)?.dropped).toEqual([]);
    expect(readTickets({ view: {} as unknown as FrontierView }, GITHUB).open).toEqual([]);
  });
});

describe("readTickets, the pull requests", () => {
  const SOURCE: TicketSource = {
    view: view({ tree: [group(null, node(1, "in-flight"))] }),
    prs: [pull(1, { labels: ["hold"] }), pull(1, { pr: 99, state: "merged" }), pull(5, { state: "merged", mergedAt: "2026-12-23T09:00:00Z" })],
    trails: [trail(1)],
  };

  it("ties the open one to its ticket on GitHub, where it decides who acts", () => {
    const tickets = readTickets(SOURCE, GITHUB);
    const ticket = tickets.get(1);
    expect(ticket?.pull).toMatchObject({ issue: 1, pr: 101, state: "green" });
    expect(ticket?.actor).toMatchObject({ who: "you", because: "pull", line: "`hold` is on PR #101" });
    expect(ticket?.trail).toEqual({ issue: 1, claimedAt: "2026-12-23T10:00:00Z", iterations: [ITERATION], waits: [WAIT], bounces: 1 });
    expect(tickets.tied(1).pull?.pr).toBe(101);
    expect(tickets.merged.map(({ issue, pr }) => ({ issue, pr }))).toEqual([
      { issue: 1, pr: 99 },
      { issue: 5, pr: 105 },
    ]);
    expect(ticket?.landed?.pr).toBe(99);
  });

  it.each<[string, Partial<TicketContext>]>([
    ["on Linear", { tracker: "linear" }],
    ["on Jira", { tracker: "jira" }],
    ["while the tracker is not known", { tracker: null }],
    ["while the roster is not known", { loops: null }],
  ])("ties none %s, and keeps the ticket's own iterations", (_when, context) => {
    const tickets = readTickets(SOURCE, { ...GITHUB, ...context });
    const ticket = tickets.get(1);
    const iterationsOnly = { issue: 1, claimedAt: "2026-12-23T10:00:00Z", iterations: [ITERATION], waits: [], bounces: null };
    expect(ticket?.pull).toBeNull();
    expect(ticket?.landed).toBeNull();
    expect(ticket?.actor).toBeNull();
    expect(ticket?.trail).toEqual(iterationsOnly);
    expect(tickets.tied(1)).toEqual({ pull: null, landed: null, trail: iterationsOnly, labels: [] });
    expect(tickets.merged).toEqual([]);
  });

  it("still says which loop claims a ticket while the roster is not known", () => {
    const source: TicketSource = { view: view({ inFlight: [{ number: 1, title: "ticket 1", loop: "rafa", claim: "rafa-wip", queued: true }] }) };
    expect(readTickets(source, { ...GITHUB, loops: null }).get(1)?.actor).toEqual({
      who: "loop",
      name: "rafa-wip",
      running: null,
      line: "works on it",
      because: "claim",
    });
  });

  it("gives the pull request back once the tracker and the roster are known", () => {
    expect(readTickets(SOURCE, { tracker: null, loops: null, nowMs: NOW }).get(1)?.pull).toBeNull();
    // The first read must not have changed the source it was given.
    const ticket = readTickets(SOURCE, GITHUB).get(1);
    expect(ticket?.pull?.pr).toBe(101);
    expect(ticket?.trail?.bounces).toBe(1);
    expect(ticket?.trail?.waits).toEqual([WAIT]);
  });

  it("ties a merged one to an open ticket only as landed", () => {
    const tickets = read({ tree: [group(null, node(1, "ready"))] }, { prs: [pull(1, { state: "merged" })] });
    expect(tickets.get(1)?.pull).toBeNull();
    expect(tickets.get(1)?.landed?.pr).toBe(101);
    expect(tickets.tied(1)).toMatchObject({ pull: null, landed: { pr: 101 } });
    expect(tickets.merged.map((merged) => merged.pr)).toEqual([101]);
  });

  const OPEN = pull(1, { pr: 201, state: "testing" });
  const MERGED = pull(1, { pr: 200, state: "merged" });
  it.each<[string, PullStatusView[]]>([
    ["open first", [OPEN, MERGED]],
    ["merged first", [MERGED, OPEN]],
  ])("ties the open one over a merged one, %s", (_order, prs) => {
    const tickets = read({ tree: [group(null, node(1, "in-flight"))] }, { prs });
    expect(tickets.get(1)?.pull).toMatchObject({ pr: 201, state: "testing" });
    expect(tickets.get(1)?.landed?.pr).toBe(200);
    expect(tickets.merged.map((merged) => merged.pr)).toEqual([200]);
  });

  it.each<[string, boolean, Omit<TicketSource, "view">, Partial<TicketContext>]>([
    ["on GitHub, once they are read", true, { prs: [] }, {}],
    ["while they are not read", false, { prs: null }, {}],
    ["on another tracker", false, { prs: [] }, { tracker: "linear" }],
    ["while the tracker is not known", false, { prs: [] }, { tracker: null }],
    ["while the roster is not known", false, { prs: [] }, { loops: null }],
  ])("knows whether a ticket has none %s: %s", (_when, known, rest, context) => {
    expect(readTickets({ view: view(), ...rest }, { ...GITHUB, ...context }).pullsKnown).toBe(known);
  });

  it.each(["github", "linear"] as const)("finds one by its own number and repository on %s", (tracker) => {
    const home = pull(3, { pr: 12 });
    const away = pull(4, { pr: 12, repo: "web" });
    const { standing } = readTickets({ view: view(), prs: [away, home] }, { ...GITHUB, tracker });
    expect(standing(12, undefined)).toBe(home);
    expect(standing(12, "web")).toBe(away);
    expect(standing(12, "api")).toBeNull();
    expect(standing(3, undefined)).toBeNull();
    expect(readTickets({ view: view(), prs: null }, { ...GITHUB, tracker }).standing(12, undefined)).toBeNull();
  });

  it("ties the first of two merged ones, as a list of the merged ones shows it", () => {
    const prs = [pull(1, { pr: 40, state: "merged" }), pull(1, { pr: 7, state: "merged", repo: "web" })];
    const tickets = readTickets({ view: view(), prs }, GITHUB);
    expect(tickets.tied(1).landed?.pr).toBe(40);
    expect(tickets.merged.map(({ pr }) => pr)).toEqual([40, 7]);
  });

  it("keeps apart two pull requests with one number, each in its own repository", () => {
    const tickets = read(
      { tree: [group(null, node(1, "in-flight", { repo: "api" }), node(2, "in-flight", { repo: "web" }))] },
      { prs: [pull(1, { pr: 12, repo: "api", state: "green" }), pull(2, { pr: 12, repo: "web", state: "failing" })] },
    );
    expect(tickets.get(1)).toMatchObject({ repo: "api", pull: { issue: 1, pr: 12, repo: "api", state: "green" } });
    expect(tickets.get(2)).toMatchObject({ repo: "web", pull: { issue: 2, pr: 12, repo: "web", state: "failing" } });
  });
});

describe("readTickets, the rest of a ticket", () => {
  it("carries the labels, and says a ticket is the operator's own", () => {
    const tickets = read(
      { tree: [group(null, node(1, "ready"), node(2, "ready"), node(3, "ready"))] },
      {
        tickets: [
          { number: 1, labels: ["bug", "ui"], mine: true },
          { number: 2, labels: ["docs"], mine: false },
        ],
      },
    );
    expect(tickets.get(1)?.labels).toEqual(["bug", "ui"]);
    expect(tickets.get(1)?.actor).toMatchObject({ who: "you", because: "assigned" });
    expect(tickets.get(2)?.labels).toEqual(["docs"]);
    expect(tickets.get(2)?.actor).toBeNull();
    expect(tickets.get(3)?.labels).toEqual([]);
    expect(tickets.get(3)?.actor).toBeNull();
  });

  it("says how many tickets the tree has waiting on it, and 0 outside the tree", () => {
    const tickets = read({
      tree: [group(null, node(1, "ready", { frees: 4 }))],
      human: [{ number: 2, title: "ticket 2", reason: "needs-info" }],
    });
    expect(tickets.get(1)?.frees).toBe(4);
    expect(tickets.get(2)?.frees).toBe(0);
  });

  it("ties what it knows to a number the backlog does not hold", () => {
    const tickets = read({}, { prs: [pull(8)], trails: [trail(8)], tickets: [{ number: 8, labels: ["bug"], mine: false }] });
    expect(tickets.get(8)).toBeUndefined();
    const tied = tickets.tied(8);
    expect(tied.pull).toMatchObject({ issue: 8, pr: 108 });
    expect(tied.trail).toMatchObject({ issue: 8, iterations: [ITERATION], bounces: 1 });
    expect(tied.labels).toEqual(["bug"]);
    expect(tickets.tied(9)).toEqual({ pull: null, landed: null, trail: null, labels: [] });
  });

  it("holds no ticket while the read is not in", () => {
    const tickets = readTickets(null, GITHUB);
    expect(tickets.open).toEqual([]);
    expect(tickets.get(1)).toBeUndefined();
    expect(tickets.closed(1)).toBeUndefined();
    expect(tickets.merged).toEqual([]);
    expect(tickets.tied(1)).toEqual({ pull: null, landed: null, trail: null, labels: [] });
  });

  it("holds no ticket without a view, and still ties the pull requests", () => {
    const tickets = readTickets({ view: null, prs: [pull(1)] }, GITHUB);
    expect(tickets.open).toEqual([]);
    expect(tickets.get(1)).toBeUndefined();
    expect(tickets.tied(1).pull?.pr).toBe(101);
  });
});

describe("readTickets, who acts next", () => {
  const VIEW = view({
    tree: [group(null, node(1, "in-flight"), node(2, "ready"), node(3, "open", { human: "needs-info" }), node(4, "ready"))],
    inFlight: [{ number: 5, title: "ticket 5", loop: "rafa", claim: "rafa-wip", queued: true }],
  });

  it.each<[string, PullStatusView[] | null, string | null]>([
    ["with its pull request", [pull(1, { labels: ["hold"] })], "pull"],
    ["and reads null pull requests as none", null, null],
  ])("says it of every ticket, %s", (_what, prs, first) => {
    const { open } = readTickets({ view: VIEW, prs, tickets: [{ number: 2, labels: [], mine: true }] }, GITHUB);
    expect(open.map(({ number, actor }) => [number, actor?.because ?? null])).toEqual([
      [1, first],
      [2, "assigned"],
      [3, "human"],
      [4, null],
      [5, "claim"],
    ]);
  });

  const parked = (condition: ParkReason["condition"], over: Partial<ParkReason> = {}): ParkReason => ({
    loop: "rafa",
    label: "rafa-blocked",
    pr: null,
    summary: "",
    condition,
    since: "2026-12-23T11:00:00Z",
    budgetUntil: "2026-12-23T13:00:00Z",
    remainingSeconds: 3600,
    expired: false,
    escalatedAt: null,
    ...over,
  });
  const blockedBy = (over: Partial<StuckReason>): Partial<FrontierView> => ({
    tree: [group(null, node(1, "open", { stuck: "rafa-blocked" }))],
    stuckReasons: [{ ...block(1), ...over }],
  });
  const onPerson = (reason: FrontierView["human"][number]["reason"]): Partial<FrontierView> => ({ human: [{ number: 1, title: "ticket 1", reason }] });
  /** In flight only because its pull request is open. */
  const BY_PULL: Partial<FrontierView> = {
    tree: [group(null, node(1, "in-flight"))],
    inFlight: [{ number: 1, title: "ticket 1", loop: null, claim: "PR #101", queued: true }],
  };
  const REFERENCE: ParkReason["condition"] = { kind: "reference", ref: "#700" };
  const DESIGN = "blocked: the design is not agreed";

  // What each list has to bring to `whoActs`; its own rows are in `blocked-model.test.ts`.
  // The last column is Linear's, where a pull request's numbers are not these tickets.
  it.each<[string, Partial<FrontierView>, PullStatusView[], string | null, string | null]>([
    ["a live reference park", blockedBy({ park: parked(REFERENCE) }), [], "wait: waits for #700 to land", "wait: waits for #700 to land"],
    [
      "a park past its budget by the page's clock",
      blockedBy({ park: parked(REFERENCE, { budgetUntil: "2026-12-23T11:59:00Z" }) }),
      [],
      `you: park ran out: #700 to land never held · ${DESIGN}`,
      `you: park ran out: #700 to land never held · ${DESIGN}`,
    ],
    ["a park until `hold` is off", blockedBy({ park: parked({ kind: "hold-lifted" }, { pr: 114 }) }), [], `you: take \`hold\` off PR #114: ${DESIGN}`, `you: take \`hold\` off PR #114: ${DESIGN}`],
    [
      "a park until its label is off",
      blockedBy({ park: parked({ kind: "label-removed", label: "rafa-blocked" }) }),
      [],
      `you: decide, then take \`rafa-blocked\` off: ${DESIGN}`,
      `you: decide, then take \`rafa-blocked\` off: ${DESIGN}`,
    ],
    ["a flake", blockedBy({ kind: "ci-flake" }), [], "doctor: flaky test", "doctor: flaky test"],
    [
      "a migration, whatever its pull request says",
      { ...BY_PULL, ...blockedBy({ kind: "migration", reason: "needs-migration: apply it by hand", migration: "migrations/7.sql" }) },
      [pull(1, { state: "failing", labels: ["medi-wip"] })],
      "you: needs-migration: apply it by hand · migrations/7.sql",
      "you: needs-migration: apply it by hand · migrations/7.sql",
    ],
    ["a stuck spec", { tree: [group(spec(1, { stuck: "rafa-blocked" }))] }, [], "you: no block reason found", "you: no block reason found"],
    ["a label only the stuck list names", { stuck: [{ number: 1, title: "ticket 1", label: "rafa-blocked" }] }, [], "you: no block reason found", "you: no block reason found"],
    ["a ticket only its block record names", { stuckReasons: [block(1)] }, [], `you: ${DESIGN}`, `you: ${DESIGN}`],
    ["a ticket for a person", onPerson("ready-for-human"), [], "you: triaged for a person", "you: triaged for a person"],
    ["a ticket that waits on its reporter", onPerson("needs-info"), [], "you: waits on its reporter", "you: waits on its reporter"],
    ["an untriaged ticket", onPerson("untriaged"), [], "you: untriaged, and no triager runs", "you: untriaged, and no triager runs"],
    ["a held ticket", onPerson("held"), [], "you: held out of scope", "you: held out of scope"],
    ["a pull request on hold", BY_PULL, [pull(1, { labels: ["hold"] })], "you: `hold` is on PR #101", null],
    ["a pull request its coder is done with", BY_PULL, [pull(1, { labels: ["rafa-done"] })], "you: PR #101 was handed to a person to merge", null],
    ["a pull request behind another", BY_PULL, [pull(1, { state: "failing", labels: ["waits-on-pr"], waitsOn: { pr: 90 } })], "wait: waits on PR #90", null],
    ["a rescue a medic has", BY_PULL, [pull(1, { state: "failing", labels: ["merge-rescue", "medi-wip"] })], "medic: works on PR #101", null],
  ])("reads %s", (_what, over, prs, github, linear) => {
    const loops: ActorLoop[] = [...LOOPS, { loop: "cido", role: "ci-doctor", supervisor: "alive" }];
    const said = (tracker: "github" | "linear"): string | null => {
      const actor = readTickets({ view: view(over), prs }, { tracker, loops, nowMs: NOW }).get(1)?.actor ?? null;
      return actor === null ? null : `${actor.who}: ${actor.line}`;
    };
    expect(said("github")).toBe(github);
    expect(said("linear")).toBe(linear);
  });
});
