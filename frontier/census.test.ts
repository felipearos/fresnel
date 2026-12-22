import { describe, expect, it } from "vitest";

import type { ClaimLease } from "../claims/claim-lease";
import { createFakeTracker } from "../tracker/fake";
import { orderOps } from "../triage/order";
import type { TriageOp, TriagePlan } from "../triage/plan";
import { edgeFactsOf, simulate, stepwiseRefusals, substitute } from "../triage/simulate";
import { censusOf, NO_HOST_CLAIMS } from "../test-support/census";
import { censusIssue, type Census, type HostClaims } from "./census";
import { frontierOf, readGithubCensus, readKeyedCensus } from "./next-tasks";

const READY = ["ready-for-agent"];
const branch = { branch: "rafa/2-work", tipMs: Date.now() - 3_600_000 };

/** One ticket free, one held by a branch, one behind a foreign blocker, one behind an issue past the cut. */
const backlog = (): Census =>
  censusOf(
    [
      { number: 11, labels: READY },
      { number: 12, labels: READY, branch },
      { number: 13, labels: READY, foreignBlockers: [{ repo: "example-org/other", number: 11, state: "open" }] },
      { number: 14, labels: READY, body: "## Blocked by\n\n- #3\n" },
      { number: 15, labels: READY, body: "## Blocked by\n\n- example-org/other#9\n" },
    ],
    {
      identity: { kind: "github", repository: "acme/widgets" },
      foreignStates: new Map([["example-org/other#9", { state: "open" }]]),
      openCut: true,
    },
  );

const plan = (ops: TriageOp[] = [], unit = 11): TriagePlan => ({ unit, loop: "tessa", attempt: 1, outcome: "routed", ops });
const numbers = (tickets: readonly { number: number }[]): number[] => tickets.map((ticket) => ticket.number);

describe("one census, one frontier (#612)", () => {
  it("gives the loops, the plan apply and the simulation of an empty plan the same frontier", () => {
    const census = backlog();
    // The loops and the apply both ask `frontierOf`; the simulation asks it of the substituted census.
    const { frontier } = frontierOf(census);
    const simulation = simulate(census, plan());
    expect(simulation.ok).toBe(true);
    expect(simulation.before).toEqual(frontier);
    expect(simulation.after).toEqual(frontier);
    expect(substitute(census, plan())).toEqual(census);

    // And it is the frontier each fact calls for, not three equal wrong ones.
    expect(numbers(frontier.readyTasks)).toEqual([11]);
    expect(numbers(frontier.inFlight)).toEqual([12]);
    expect(numbers(frontier.blocked).sort((a, b) => a - b)).toEqual([13, 14, 15]);
  });

  it("does not offer a ticket held by a branch claim at any step of a simulated plan", () => {
    const census = backlog();
    const label = plan([{ op: "add-label", opId: "a1", issue: 12, label: "difficulty:easy" }], 12);
    const result = simulate(census, label);
    expect(result.ok && numbers(result.after.readyTasks)).toEqual([11]);

    // A split creates its children in several writes. Unclaimed, the unit is
    // on offer in between; the branch claim is what holds it.
    const split = plan([{ op: "create-issue", opId: "c1", ref: "child", title: "Child", body: "Part.\n" }], 12);
    expect(orderOps(split, edgeFactsOf(census, new Set())).length).toBeGreaterThan(0);
    expect(stepwiseRefusals(census, split).join("\n")).not.toContain("still offer #12");
    const unclaimed = { ...census, open: census.open.map((issue) => ({ ...issue, branch: null })) };
    expect(stepwiseRefusals(unclaimed, split).join("\n")).toContain("still offer #12");
  });
});

describe("censusIssue", () => {
  it("moves a REST-read blocker in another repository to the foreign blockers (#577)", () => {
    const issue = censusIssue(
      { number: 1, title: "a", body: "", labels: [] },
      { blockers: [{ number: 2, state: "open" }, { number: 2, state: "closed", repo: "example-org/other" }] },
    );
    expect(issue.blockers).toEqual([{ number: 2, state: "open" }]);
    expect(issue.foreignBlockers).toEqual([{ number: 2, state: "closed", repo: "example-org/other" }]);
  });
});

describe("the readers put this host's claims on their issues", () => {
  const lease = { version: 1, issue: 3, loop: "rafa" } as ClaimLease;
  const asked: number[][] = [];
  const claims: HostClaims = {
    branches: async (open) => {
      asked.push([...open].sort((a, b) => a - b));
      return new Map([[2, branch]]);
    },
    leases: () => ({ "3": lease, "99": lease }),
  };
  const claimsOf = (census: Census) => census.open.map(({ number, branch: held, lease: leased }) => ({ number, held, leased }));
  const expected = [
    { number: 3, held: null, leased: lease },
    { number: 2, held: branch, leased: null },
  ];

  it("on GitHub", async () => {
    const node = (number: number) => ({
      number, title: `#${number}`, body: "", author: null,
      labels: { nodes: [] }, assignees: { nodes: [] }, comments: { nodes: [] }, blockedBy: { totalCount: 0, nodes: [] },
    });
    const page = { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(3), node(2)] } } } };
    const census = await readGithubCensus(
      { kind: "github", repository: "acme/widgets" },
      { gh: async (args) => (args[0] === "api" ? JSON.stringify(page) : "[]"), nativeBlockers: async () => [], claims },
    );
    expect(claimsOf(census)).toEqual(expected);
    expect(asked.at(-1)).toEqual([2, 3]);
  });

  it("on a keyed tracker, which also says when its read was cut", async () => {
    const issues = [{ number: 1 }, { number: 2 }, { number: 3, labels: READY, body: "## Blocked by\n\n- AND-1\n" }];
    const read = (openLimit?: number, host = claims): Promise<Census> =>
      readKeyedCensus(
        { kind: "keyed", key: "AND" },
        createFakeTracker({ kind: "linear", key: "AND", issues, ...(openLimit === undefined ? {} : { openLimit }) }),
        { gh: async () => "[]", claims: host },
      );
    const cut = await read(2);
    expect(claimsOf(cut)).toEqual(expected);
    expect(cut.openCut).toBe(true);
    // AND-1 fell past the cut: it may still be open, so it gates.
    expect(frontierOf(await read(2, NO_HOST_CLAIMS)).tickets.get(3)!.openBlockers).toEqual([1]);
    expect((await read()).openCut).toBe(false);
  });

  it("does not take an open pull request for the keyed ticket that shares its number", () => {
    const census = censusOf([{ number: 900, labels: READY, body: "## Blocked by\n\n- AND-180\n" }], {
      identity: { kind: "keyed", key: "AND" },
      openPrs: [{ number: 180, closingIssuesReferences: [] }],
      openCut: true,
    });
    expect(frontierOf(census).tickets.get(900)!.openBlockers).toEqual([180]);
  });
});
