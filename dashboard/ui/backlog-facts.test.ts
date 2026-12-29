import { afterEach, describe, expect, it } from "vitest";

import type { FrontierTreeGroup, FrontierTreeNode, FrontierView, ParkReason, PullStatusView, StuckReason } from "../contracts";
import { closedFacts, ticketFacts } from "./backlog-facts";
import { type BacklogLoop, HUMAN_TITLE, inRepository } from "./backlog-model";
import { setRepositories } from "./repositories";
import { readTickets, type TicketContext } from "./ticket-read";

const NOW = Date.parse("2026-10-13T14:00:00Z");
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const view = (patch: Partial<FrontierView>): FrontierView => ({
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
  ...patch,
});

const node = (number: number, over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
  number,
  title: `#${number}`,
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

const group = (spec: Partial<NonNullable<FrontierTreeGroup["spec"]>> | null, roots: FrontierTreeNode[]): FrontierTreeGroup => ({
  spec: spec === null ? null : { number: 10, title: "The spec", state: "open", detail: null, stuck: null, blockers: [], ...spec },
  under: null,
  subSpecs: [],
  total: roots.length,
  complete: false,
  specStillOpen: false,
  roots,
});

const stuck = (number: number, over: Partial<StuckReason> = {}): StuckReason => ({
  number,
  title: `#${number}`,
  kind: "other",
  reason: "blocked: red twice",
  pr: null,
  migration: null,
  at: null,
  park: null,
  ...over,
});

const park = (over: Partial<ParkReason> = {}): ParkReason => ({
  loop: "rita",
  label: "rita-blocked",
  pr: null,
  summary: "check test green on the PR",
  condition: { kind: "check", name: "test", on: "pr" },
  since: minutesAgo(30),
  budgetUntil: minutesAgo(-45),
  remainingSeconds: 45 * 60,
  expired: false,
  escalatedAt: null,
  ...over,
});

const pull = (issue: number, pr: number, over: Partial<PullStatusView> = {}): PullStatusView => ({ issue, pr, state: "testing", draft: false, mergedAt: null, ...over });

interface Known {
  loops?: readonly BacklogLoop[];
  prs?: PullStatusView[] | null;
  tracker?: TicketContext["tracker"];
}

const factsOf = (issue: number, patch: Partial<FrontierView>, { loops = [], prs = null, tracker = "github" }: Known = {}) =>
  ticketFacts(issue, { tickets: readTickets({ view: view(patch), prs }, { tracker, loops, nowMs: NOW }), loops, nowMs: NOW });

describe("ticketFacts", () => {
  it("is null for a ticket the read does not have, and for a closed one", () => {
    expect(factsOf(1, {})).toBeNull();
    expect(factsOf(1, { tree: [group(null, [node(1, { state: "done" })])] })).toBeNull();
  });

  it("says nothing it does not know", () => {
    expect(factsOf(1, { tree: [group(null, [node(1, { title: "Quiet" })])] })).toEqual({
      number: 1,
      title: "Quiet",
      repo: undefined,
      actor: null,
      state: "open",
      why: null,
      reason: null,
      stuckFor: null,
      park: null,
      migration: null,
      pull: null,
      claim: null,
      blockers: [],
      foreignBlockers: [],
      heldBy: null,
      frees: 0,
      spec: null,
      dropped: [],
    });
  });

  it("gives the long why of a ticket that waits on a person, unless a block outranks it", () => {
    const human: FrontierView["human"] = [{ number: 1, title: "#1", reason: "needs-info" }];
    expect(factsOf(1, { human })?.why).toBe(HUMAN_TITLE["needs-info"]);
    expect(factsOf(1, { human, stuckReasons: [stuck(1)] })?.why).toBeNull();
  });

  it("gives the block's reason only when the actor's line leaves it out", () => {
    expect(factsOf(1, { stuckReasons: [stuck(1)] })?.reason).toBeNull();
    const waits = factsOf(1, { stuckReasons: [stuck(1, { park: park() })] });
    expect(waits?.actor?.who).toBe("wait");
    expect(waits?.reason).toBe("red twice");
    expect(factsOf(1, { stuckReasons: [stuck(1, { reason: null, park: park() })] })?.reason).toBeNull();
  });

  it("gives the block's age, its park with the time left, and its migration", () => {
    const facts = factsOf(1, { stuckReasons: [stuck(1, { kind: "migration", at: minutesAgo(90), migration: "0042_add_index.sql", park: park() })] });
    expect(facts).toMatchObject({
      stuckFor: "1h 30m",
      park: "parked: waiting for check test green on the PR · 45m left",
      migration: "0042_add_index.sql",
    });
  });

  it("says who holds a claimed ticket", () => {
    const rita: BacklogLoop = { loop: "rita", role: "coder", supervisor: "alive", claims: [], issue: 1, phase: "verify", lastEvent: null };
    const inFlight = [{ number: 1, title: "#1", loop: "rita", claim: "rita-wip", queued: true }];
    expect(factsOf(1, { inFlight }, { loops: [rita] })?.claim).toBe("rita is working it\nclaimed at an unknown time\nphase: verify");
  });

  it("gives what the tree knows of a ticket: its spec, what it frees and who holds its group", () => {
    const tree = [group({}, [node(1, { state: "occupied", heldBy: 2, frees: 4, repo: "web" }), node(2)])];
    expect(factsOf(1, { tree })).toMatchObject({ spec: { number: 10, title: "The spec" }, frees: 4, heldBy: 2, repo: "web", blockers: [] });
    expect(factsOf(10, { tree })).toMatchObject({ title: "The spec", spec: null });
  });

  it("gives what holds it, here and in another repository, and the references the frontier dropped", () => {
    const foreignBlockers = [{ reference: "example-org/infra#15", state: "open" as const }];
    const references = [{ heading: "Parent", reference: "OPS-12", reason: "not a ticket of ACME" }];
    const patch: Partial<FrontierView> = {
      blocked: [{ number: 1, title: "#1", blockers: [9, 2], foreignBlockers, stuck: null }],
      dropped: [{ number: 1, title: "#1", references }],
    };
    expect(factsOf(1, patch)).toMatchObject({ blockers: [2, 9], foreignBlockers, dropped: references });
  });

  it("still knows, over the whole backlog, a blocker that the cut to one repository hides", () => {
    const whole = view({
      tree: [group(null, [node(1, { title: "The API", repo: "api" }), node(3, { state: "done", repo: "api" }), node(2, { state: "blocked", repo: "web", otherBlockers: [1, 3] })])],
    });
    const context: TicketContext = { tracker: "github", loops: [], nowMs: NOW };
    expect(readTickets({ view: inRepository(whole, "web") }, context).open.map((ticket) => ticket.number)).toEqual([2]);
    const from = { tickets: readTickets({ view: whole }, context), loops: [], nowMs: NOW };
    // #3 has closed, which the cut no longer says.
    expect(ticketFacts(2, from)?.blockers).toEqual([1]);
    expect(ticketFacts(1, from)).toMatchObject({ title: "The API", repo: "api" });
  });
});

describe("a ticket's pull request", () => {
  afterEach(() => setRepositories(null));

  it("is the one that closes it", () => {
    const closing = pull(1, 50);
    expect(factsOf(1, { tree: [group(null, [node(1)])] }, { prs: [pull(2, 51), closing] })?.pull).toEqual({ pr: 50, standing: closing });
  });

  it("is only the one its block names on another tracker, whose tickets no PR closes", () => {
    const linear: Known = { prs: [pull(1, 50)], tracker: "linear" };
    expect(factsOf(1, { tree: [group(null, [node(1)])] }, linear)?.pull).toBeNull();
    expect(factsOf(1, { stuckReasons: [stuck(1, { pr: 50 })] }, linear)?.pull).toEqual({ pr: 50, standing: linear.prs![0] });
  });

  it("is the one its block names first, even one that closes another ticket", () => {
    const named = pull(2, 60);
    expect(factsOf(1, { stuckReasons: [stuck(1, { pr: 60 })] }, { prs: [pull(1, 50), named] })?.pull).toEqual({ pr: 60, standing: named });
  });

  it("is the one a park names, first when a person has to take a label off it", () => {
    const hold = park({ pr: 70, condition: { kind: "hold-lifted" } });
    const prOf = (over: Partial<StuckReason>) => factsOf(1, { stuckReasons: [stuck(1, over)] })?.pull?.pr;
    expect(prOf({ park: hold })).toBe(70);
    expect(prOf({ park: hold, pr: 60 })).toBe(70);
    expect(prOf({ park: park({ pr: 70 }), pr: 60 })).toBe(60);
    expect(prOf({ park: park({ pr: 70 }) })).toBe(70);
  });

  it("is still named when nobody knows where it stands", () => {
    const patch = { stuckReasons: [stuck(1, { pr: 60 })] };
    expect(factsOf(1, patch)?.pull).toEqual({ pr: 60, standing: null });
    expect(factsOf(1, patch, { prs: [pull(1, 50)] })?.pull).toEqual({ pr: 60, standing: null });
  });

  it("is looked up in the ticket's own repository when two have a PR of that number", () => {
    setRepositories(["api", "web"].map((key) => ({ key, slug: `example-org/${key}`, home: key === "api", url: null })));
    const home = pull(3, 60);
    const away = pull(4, 60, { repo: "web" });
    const stuckReasons = [stuck(1, { pr: 60, repo: "api" }), stuck(2, { pr: 60, repo: "web" })];
    expect(factsOf(1, { stuckReasons }, { prs: [away, home] })?.pull).toEqual({ pr: 60, standing: home });
    expect(factsOf(2, { stuckReasons }, { prs: [home, away] })?.pull).toEqual({ pr: 60, repo: "web", standing: away });
  });
});

describe("closedFacts", () => {
  const closed = (issue: number, tree: FrontierTreeGroup[], prs: PullStatusView[] | null = null) =>
    closedFacts(issue, readTickets({ view: view({ tree }), prs }, { tracker: "github", loops: [], nowMs: NOW }));

  it("says where a closed ticket was and which PR closed it, and nothing of who acts", () => {
    const merged = pull(1, 7, { state: "merged" });
    expect(closed(1, [group({}, [node(1, { state: "done", title: "Shipped", repo: "web" })])], [merged])).toMatchObject({
      number: 1,
      title: "Shipped",
      repo: "web",
      state: "done",
      actor: null,
      pull: { pr: 7, standing: merged },
      spec: { number: 10, title: "The spec" },
    });
  });

  it("knows a spec that has closed by its missing state", () => {
    expect(closed(10, [group({ state: null }, [])])).toMatchObject({ title: "The spec", state: "done", pull: null, spec: null });
  });

  it("does not say that a spec has closed when the read only has its number", () => {
    expect(closed(10, [group({ state: null, title: null }, [node(1)])])).toMatchObject({ number: 10, title: "", state: null });
  });

  it("is null for an open one, and for one the tree does not have", () => {
    expect(closed(1, [group({}, [node(1)])])).toBeNull();
    expect(closed(10, [group({ state: "open" }, [])])).toBeNull();
    expect(closed(99, [])).toBeNull();
  });
});
