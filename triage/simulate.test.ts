import { describe, expect, it } from "vitest";

import type { Census, CensusIssue } from "../frontier/census";
import { frontierOf } from "../frontier/next-tasks";
import { censusOf, type CensusFacts, type IssueFixture } from "../test-support/census";
import type { TriageOp, TriagePlan } from "./plan";
import { orderOps } from "./order";
import { edgeFactsOf, simulate, stepwiseRefusals, substitute, substituteOps } from "./simulate";

const issue = (number: number, body: string, labels: string[] = [], facts: Partial<IssueFixture> = {}): IssueFixture => ({
  number,
  title: `#${number}`,
  body,
  labels,
  assignees: [],
  author: { login: "felipearosr" },
  comments: [],
  ...facts,
});

const openIssueOf = (from: Census, number: number): CensusIssue => from.open.find((row) => row.number === number)!;

/**
 * A spec with two children, each annotated with a staffing group. `changes`
 * overlays the issue with the same number, and adds one the list lacks.
 */
const census = (changes: IssueFixture[] = [], facts: CensusFacts = {}): Census => {
  const issues = new Map(
    [
      issue(100, "A spec.\n", ["spec"]),
      issue(101, "## Parent\n\n#100\n\n## Staffing group\n\ncli\n", ["ready-for-agent"]),
      issue(102, "## Parent\n\n#100\n\n## Staffing group\n\nweb\n", ["ready-for-agent"]),
    ].map((row) => [row.number, row]),
  );
  for (const change of changes) issues.set(change.number, { ...issues.get(change.number), ...change });
  return censusOf([...issues.values()], facts);
};

const plan = (ops: TriageOp[], rest: Partial<TriagePlan> = {}): TriagePlan => ({
  unit: 100,
  loop: "tessa",
  attempt: 1,
  outcome: "routed",
  ops,
  ...rest,
});

const refusalsOf = (result: ReturnType<typeof simulate>): string[] =>
  result.ok ? [] : result.refusals;

describe("substitute", () => {
  it("keeps each foreign blocker on its own issue when a plan closes one before it (#577)", () => {
    const start = census([{ number: 102, foreignBlockers: [{ repo: "example-org/other", number: 7, state: "open" }] }]);
    const next = substituteOps(start, [{ op: "close", opId: "c1", issue: 101, evidence: { kind: "duplicate-of", issue: 102 } }]);
    expect(next.open.map((row) => row.number)).toEqual([100, 102]);
    expect(next.open.map((row) => row.foreignBlockers)).toEqual([[], [{ repo: "example-org/other", number: 7, state: "open" }]]);
    expect(frontierOf(next).frontier.readyTasks.map((t) => t.number)).toEqual([]);
  });

  it("never closes another repository's blocker that shares a closed local number (#577)", () => {
    const start = census([{ number: 102, blockers: [{ number: 101, state: "open", repo: "example-org/other" }] }]);
    const next = substituteOps(start, [{ op: "close", opId: "c1", issue: 101, evidence: { kind: "duplicate-of", issue: 102 } }]);
    expect(openIssueOf(next, 102).foreignBlockers).toEqual([{ number: 101, state: "open", repo: "example-org/other" }]);
    expect(openIssueOf(next, 102).blockers).toEqual([]);
  });

  it("adds and removes labels without mutating the input census", () => {
    const input = census();
    const next = substitute(
      input,
      plan([
        { op: "add-label", opId: "a1", issue: 101, label: "needs-info" },
        { op: "remove-label", opId: "a2", issue: 101, label: "ready-for-agent" },
      ]),
    );
    const changed = openIssueOf(next, 101);
    expect(changed.labels.map((label) => label.name)).toEqual(["needs-info"]);
    expect(openIssueOf(input, 101).labels.map((label) => label.name)).toEqual(["ready-for-agent"]);
  });

  it("applies a set-section to the body the frontier will parse", () => {
    const next = substitute(
      census(),
      plan([{ op: "set-section", opId: "s1", issue: 101, heading: "Staffing group", mode: "replace", body: "api" }]),
    );
    expect(openIssueOf(next, 101).body).toContain("api");
  });

  it("adds a created issue with a number above everything in the census", () => {
    const next = substitute(
      census(),
      plan([{ op: "create-issue", opId: "n1", ref: "child", title: "New", body: "## Parent\n\n#100\n", labels: ["ready-for-agent"] }]),
    );
    const created = next.open.find((row) => row.title === "New")!;
    expect(created.number).toBe(103);
    expect(created.labels.map((label) => label.name)).toEqual(["ready-for-agent"]);
  });

  it("resolves a blockedBy ref to the issue the same plan creates, as an OPEN blocker", () => {
    const next = substitute(
      census(),
      plan([
        { op: "create-issue", opId: "n1", ref: "child", title: "New", body: "## Parent\n\n#100\n" },
        { op: "add-blocker", opId: "b1", issue: 101, blockedBy: "child" },
      ]),
    );
    expect(openIssueOf(next, 101).blockers).toEqual([{ number: 103, state: "open" }]);
  });

  it("moves a closed issue out of the open set and marks it closed wherever it blocked", () => {
    const start = census([{ number: 101, blockers: [{ number: 102, state: "open" }] }]);
    const next = substitute(start, plan([
      { op: "close", opId: "c1", issue: 102, evidence: { kind: "duplicate-of", issue: 101 } },
    ]));
    expect(next.open.map((row) => row.number)).toEqual([100, 101]);
    expect(next.closed.map((row) => row.number)).toEqual([102]);
    expect(openIssueOf(next, 101).blockers).toEqual([{ number: 102, state: "closed" }]);
  });
});

describe("simulate", () => {
  it("passes a staffing apply and reports the frontier on both sides", () => {
    const start = census([issue(102, "## Parent\n\n#100\n", ["ready-for-agent"])]);
    const before = frontierOf(start).frontier;
    expect(before.ungroupedTrees.has(100)).toBe(true);

    const result = simulate(
      start,
      plan([{ op: "set-section", opId: "s1", issue: 102, heading: "Staffing group", mode: "replace", body: "web" }]),
    );
    expect(refusalsOf(result)).toEqual([]);
    expect(result.ok && result.after.ungroupedTrees.has(100)).toBe(false);
    // The point of staffing a tree: its siblings stop occluding each other.
    expect(result.ok && result.after.orderedGroups.length).toBeGreaterThan(before.orderedGroups.length);
  });

  it("refuses a plan that writes a staffing group no loop could read", () => {
    // The frontier no longer throws on it — it holds the ticket out instead —
    // but a plan that produces a ticket nobody will ever take is still unsafe.
    const result = simulate(
      census(),
      plan([{ op: "set-section", opId: "s1", issue: 101, heading: "Staffing group", mode: "replace", body: "Web UI" }]),
    );
    expect(refusalsOf(result)[0]).toContain("leaves #101 unreadable to the frontier");
  });

  it("simulates the body the apply will POST, marker and all", () => {
    // A created body reaches GitHub with its op marker. Simulating the unmarked
    // one is how a body the frontier cannot parse passes a simulation.
    const child = "## Parent\n\n#100\n\n## Staffing group\n\ncli\n";
    const next = substitute(
      census(),
      plan([{ op: "create-issue", opId: "n1", ref: "child", title: "New", body: child }]),
    );
    const created = next.open.find((row) => row.title === "New")!;
    expect(created.body.startsWith("<!-- ralph:triage-op id=n1 -->")).toBe(true);
    expect(frontierOf(next)).toHaveProperty("frontier");
  });

  it("keeps a blocker it already records rather than listing it twice", () => {
    const start = census([{ number: 101, blockers: [{ number: 102, state: "open" }] }]);
    const next = substitute(start, plan([{ op: "add-blocker", opId: "b1", issue: 101, blockedBy: 102 }]));
    expect(openIssueOf(next, 101).blockers).toEqual([{ number: 102, state: "open" }]);
  });

  it("drops an open PR whose every closing reference the plan closes", () => {
    const start = census([], {
      openPrs: [
        { number: 300, closingIssuesReferences: [{ number: 102 }] },
        { number: 301, closingIssuesReferences: [{ number: 101 }, { number: 102 }] },
      ],
    });
    const next = substitute(start, plan([
      { op: "close", opId: "c1", issue: 102, evidence: { kind: "duplicate-of", issue: 101 } },
    ]));
    // #300 closed nothing else, so it is no longer a claim on anything; #301
    // still claims #101 and stays.
    expect(next.openPrs.map((pr) => pr.number)).toEqual([301]);
  });

  it("keeps what a PR references after the plan closes everything it closes", () => {
    const start = census([], {
      openPrs: [{ number: 300, closingIssuesReferences: [{ number: 102 }], references: [{ number: 100 }] }],
    });
    const next = substitute(start, plan([
      { op: "close", opId: "c1", issue: 102, evidence: { kind: "duplicate-of", issue: 101 } },
    ]));
    // `Part of #100` still claims #100 and, through it, #100's children.
    expect(next.openPrs).toEqual([{ number: 300, closingIssuesReferences: [], references: [{ number: 100 }] }]);
  });

  it("refuses a plan that leaves a tree it touched partly annotated", () => {
    const result = simulate(
      census(),
      plan([
        { op: "create-issue", opId: "n1", ref: "child", title: "New", body: "## Parent\n\n#100\n", labels: ["ready-for-agent"] },
      ]),
    );
    expect(refusalsOf(result)[0]).toContain("partly annotated");
  });

  it("does not refuse a tree that was already ungrouped and the plan did not touch", () => {
    const start = census([
      issue(200, "Another spec.\n", ["spec"]),
      issue(201, "## Parent\n\n#200\n", ["ready-for-agent"]),
    ]);
    const result = simulate(
      start,
      plan([{ op: "add-label", opId: "a1", issue: 101, label: "needs-info" }]),
    );
    expect(refusalsOf(result)).toEqual([]);
  });

  it("refuses a plan that puts a spec on the frontier as work", () => {
    const start = censusOf([issue(100, "A spec with no children yet.\n", ["spec", "ready-for-agent"])]);
    const before = frontierOf(start).frontier;
    expect(before.containers.has(100)).toBe(true);
    expect(before.readyTasks).toEqual([]);

    const result = simulate(start, plan([{ op: "remove-label", opId: "a1", issue: 100, label: "spec" }]));
    expect(refusalsOf(result)[0]).toContain("puts spec #100 on the frontier as work");
  });

  it("does not refuse a spec that stays a container", () => {
    const result = simulate(
      census(),
      plan([{ op: "add-label", opId: "a1", issue: 100, label: "needs-info" }]),
    );
    expect(refusalsOf(result)).toEqual([]);
  });

  it("does not hold an unrelated plan hostage to a ticket that was already malformed", () => {
    // Before the frontier tolerated one bad ticket, this census could not be
    // read at all and every plan was refused — including the one fixing it.
    const broken = censusOf([issue(1, "## Staffing group\n\nWeb UI\n")]);
    expect(refusalsOf(simulate(broken, plan([{ op: "add-label", opId: "a1", issue: 1, label: "needs-info" }])))).toEqual([]);
    const fix = simulate(
      broken,
      plan([{ op: "set-section", opId: "s1", issue: 1, heading: "Staffing group", mode: "replace", body: "web-ui" }]),
    );
    expect(refusalsOf(fix)).toEqual([]);
    expect(fix.ok && fix.after.malformed).toEqual([]);
  });
});

describe("stepwiseRefusals — the frontier after every single write", () => {
  /** A split of #100 into one child, written the safe way. */
  const safeSplit = (): TriagePlan =>
    plan([
      {
        op: "create-issue",
        opId: "n1",
        ref: "child-c",
        title: "Third slice",
        body: "## Parent\n\n#100\n\n## Staffing group\n\napi\n\n## Acceptance criteria\n\n- [ ] it works\n",
        labels: ["ready-for-agent", "jav-2"],
      },
      { op: "add-label", opId: "a1", issue: 100, label: "spec" },
      { op: "comment", opId: "c1", issue: 100, body: "Split." },
    ]);

  it("passes a split whose every intermediate state is safe", () => {
    expect(stepwiseRefusals(census(), safeSplit())).toEqual([]);
    expect(refusalsOf(simulate(census(), safeSplit()))).toEqual([]);
  });

  it("refuses a split that offers a child before its tree is annotated", () => {
    const unsafe = plan([
      {
        op: "create-issue",
        opId: "n1",
        ref: "child-c",
        title: "Third slice",
        // No `## Staffing group`: the child is offerable the moment it is
        // created, and its whole tree collapses to the parent-wide domain.
        body: "## Parent\n\n#100\n",
        labels: ["ready-for-agent"],
      },
    ]);
    const refusals = stepwiseRefusals(census(), unsafe);
    expect(refusals.join(" ")).toContain("not yet annotated");
  });

  it("does not refuse over a tree whose only ungrouped child no loop can claim", () => {
    const start = census([issue(103, "## Parent\n\n#100\n", ["needs-info"])]);
    expect(stepwiseRefusals(start, safeSplit())).toEqual([]);
  });

  it("says WHICH write the unsafe state appears after", () => {
    const unsafe = plan([
      { op: "create-issue", opId: "n1", ref: "child-c", title: "T", body: "## Parent\n\n#100\n", labels: ["ready-for-agent"] },
    ]);
    expect(stepwiseRefusals(census(), unsafe)[0]).toMatch(/after \d+ of \d+ writes/);
  });

  it("refuses a split whose children do not name the parent, so the original stays offerable", () => {
    const standalone = censusOf([issue(500, "A ticket too big for one agent.\n", ["ready-for-agent"])]);
    const noParent = {
      unit: 500,
      loop: "tessa" as const,
      attempt: 1,
      outcome: "split" as const,
      ops: [
        // No `## Parent`: nothing makes #500 a container, so the frontier goes
        // on offering it beside the slices that replace it.
        { op: "create-issue" as const, opId: "n1", ref: "child-a", title: "Slice", body: "Do the thing.\n" },
      ],
    };
    expect(stepwiseRefusals(standalone, noParent).join(" ")).toContain("still offer #500");
  });

  /** Standalone #500 beside spec #600, whose one child has no staffing group. */
  const besideCollapsed = (childLabels = ["ready-for-agent"], unitLabels = ["ready-for-agent"], others: IssueFixture[] = []): Census =>
    censusOf([
      issue(500, "A ticket too big for one agent.\n", unitLabels),
      issue(600, "A spec.\n", ["spec"]),
      issue(601, "## Parent\n\n#600\n", childLabels),
      ...others,
    ]);
  const child = (ref: string, parent: number, group?: string): TriageOp => ({
    op: "create-issue",
    opId: `n-${ref}`,
    ref,
    title: `Slice ${ref}`,
    body: `## Parent\n\n#${parent}\n${group === undefined ? "" : `\n## Staffing group\n\n${group}\n`}`,
    labels: ["ready-for-agent"],
  });
  const startOf = (start: Census): { collapsed: number[]; ready: number[] } => {
    const { frontier } = frontierOf(start);
    return {
      collapsed: [...frontier.collapsedTrees.keys()],
      ready: frontier.readyTasks.map((task) => task.number),
    };
  };

  it("does not refuse over an unrelated tree that was collapsed before the plan (#601)", () => {
    const start = besideCollapsed();
    expect(startOf(start).collapsed).toEqual([600]);
    expect(startOf(start).ready).toContain(601);
    const split = plan([child("a", 500, "cli"), child("b", 500, "web")], { unit: 500, outcome: "split" });
    expect(stepwiseRefusals(start, split)).toEqual([]);
    expect(refusalsOf(simulate(start, split))).toEqual([]);
  });

  it("refuses a child added to another collapsed tree, when that child is the one offered", () => {
    // #601 collapses the tree without being queued, so only the new child is on offer.
    const start = besideCollapsed([], ["needs-triage"]);
    expect(startOf(start).collapsed).toEqual([600]);
    expect(startOf(start).ready).not.toContain(601);
    // Grouped or not: a grouped one is offered as if its siblings were known.
    for (const added of [child("a", 600), child("a", 600, "cli")]) {
      const refusals = stepwiseRefusals(start, plan([added], { unit: 500 }));
      expect(refusals.join(" ")).toContain("offer #602, whose tree is not yet annotated");
    }
  });

  it("refuses an ungrouped child added to another collapsed tree, when an older sibling is offered ahead of it", () => {
    const start = besideCollapsed(["ready-for-agent"], ["needs-triage"]);
    expect(startOf(start).collapsed).toEqual([600]);
    const refusals = stepwiseRefusals(start, plan([child("a", 600)], { unit: 500 }));
    expect(refusals.join(" ")).toContain("offer #601, whose tree is not yet annotated");
  });

  it("refuses an existing ungrouped ticket moved into another collapsed tree", () => {
    const start = besideCollapsed(["ready-for-agent"], ["needs-triage"], [issue(700, "Work.\n", ["ready-for-agent"])]);
    const move: TriageOp = { op: "set-section", opId: "s1", issue: 700, heading: "Parent", mode: "replace", body: "#600" };
    const refusals = stepwiseRefusals(start, plan([child("a", 500, "cli"), move], { unit: 500 }));
    expect(refusals.join(" ")).toContain("offer #601, whose tree is not yet annotated");
  });

  it("refuses, at its step, a plan that collapses a tree that was complete", () => {
    expect(startOf(census()).collapsed).toEqual([]);
    const refusals = stepwiseRefusals(census(), plan([child("a", 100)], { unit: 500 }));
    expect(refusals[0]).toMatch(/^after 1 of 2 writes .*whose tree is not yet annotated$/);
  });

  it("refuses when the unit's own tree was already collapsed", () => {
    const start = besideCollapsed();
    expect(startOf(start).collapsed).toEqual([600]);
    const refusals = stepwiseRefusals(start, plan([child("a", 600, "cli")], { unit: 600 }));
    expect(refusals.join(" ")).toContain("offer #601, whose tree is not yet annotated");
  });

  it("has nothing to check for a plan that creates no issues", () => {
    expect(stepwiseRefusals(census(), plan([{ op: "add-label", opId: "a1", issue: 101, label: "needs-info" }]))).toEqual(
      [],
    );
  });
});

describe("substitute — unblock", () => {
  it("takes the block label off the census, so the frontier sees the rescued ticket", () => {
    const input = censusOf([issue(101, "## What to build\n\nA thing.\n", ["ready-for-agent", "rafa-blocked"])]);
    const next = substitute(
      input,
      plan([{ op: "unblock", opId: "u1", issue: 101, label: "rafa-blocked" }], { unit: 101 }),
    );

    expect(openIssueOf(next, 101).labels.map((label) => label.name)).toEqual(["ready-for-agent"]);
    expect(frontierOf(next).frontier.readyTasks.map((task) => task.number)).toEqual([101]);
    // The input census is the caller's; substitution never writes through it.
    expect(openIssueOf(input, 101).labels.map((label) => label.name)).toEqual(["ready-for-agent", "rafa-blocked"]);
  });
});

describe("a cut open-issue census", () => {
  it("holds a ticket behind an unseen older blocker, before and after an op, as the frontier does", () => {
    const start = censusOf(
      [issue(600, "## Blocked by\n\n- #3\n", ["ready-for-agent"]), issue(601, "Other.\n", ["ready-for-agent"])],
      { openCut: true },
    );
    expect(frontierOf(start).frontier.readyTasks.map((t) => t.number)).not.toContain(600);
    const next = substitute(start, plan([{ op: "set-section", opId: "s1", issue: 601, heading: "Staffing group", mode: "replace", body: "web" }]));
    expect(next.openCut).toBe(true);
  });
});

describe("the derived native edges (#567)", () => {
  const section = (body: string, number = 500): TriageOp => ({
    op: "set-section",
    opId: "s1",
    issue: number,
    heading: "Blocked by",
    mode: "replace",
    body,
  });
  const blocked = (labels: string[], blockers = [12]): Census =>
    censusOf([
      issue(500, "## Blocked by\n\n- #12\n", labels, { blockers }),
      issue(12, "Work.\n"),
      issue(13, "Work.\n"),
    ]);
  const nativesOf = (from: Census, number: number): number[] =>
    openIssueOf(from, number).blockers.map((ref) => ref.number);

  it("shows the links and the removals in the substituted census", () => {
    const next = substitute(
      blocked([]),
      plan([section("- #13"), { op: "create-issue", opId: "n1", ref: "child", title: "New", body: "## Blocked by\n\n- #12\n" }]),
    );
    expect(nativesOf(next, 500)).toEqual([13]);
    expect(nativesOf(next, 501)).toEqual([12]);
  });

  it("derives no removal for a section the ledger says is applied", () => {
    expect(nativesOf(substitute(blocked([]), plan([section("None")]), new Set(["s1"])), 500)).toEqual([12]);
  });

  const unspec = plan([section("None"), { op: "remove-label", opId: "r1", issue: 500, label: "spec" }], { unit: 500 });

  it("refuses a plan whose removal puts a container on READY NOW", () => {
    expect(refusalsOf(simulate(blocked(["spec", "ready-for-agent"]), unspec)).join(" ")).toContain("puts spec #500");
  });

  it("still counts a native edge the old section never named", () => {
    expect(refusalsOf(simulate(blocked(["spec", "ready-for-agent"], [12, 13]), unspec))).toEqual([]);
  });

  it("never offers a ticket repointed from a split unit to its child, whatever write it stops after", () => {
    // #500 waits on #12, which is split. Its section goes to None and the
    // child is added by ref, because the section cannot name it yet.
    const start = blocked(["ready-for-agent"]);
    const repoint = plan(
      [
        { op: "create-issue", opId: "n1", ref: "child", title: "Slice", body: "## Parent\n\n#12\n" },
        section("None"),
        { op: "add-blocker", opId: "b1", issue: 500, blockedBy: "child" },
      ],
      { unit: 12, outcome: "split" },
    );
    const steps = orderOps(repoint, edgeFactsOf(start, new Set())).map((step) => step.op);
    expect(steps.map((op) => op.op)).toEqual(["create-issue", "unlink-blocker", "add-blocker", "set-section"]);
    for (let taken = 0; taken <= steps.length; taken += 1) {
      const after = frontierOf(substituteOps(start, steps.slice(0, taken))).frontier;
      expect(after.readyTasks.map((task) => task.number)).not.toContain(500);
    }
  });

  it("refuses a split whose removal offers the unit between two writes", () => {
    const split = plan(
      [section("None"), { op: "create-issue", opId: "n1", ref: "child", title: "Slice", body: "Do the thing.\n" }],
      { unit: 500, outcome: "split" },
    );
    expect(stepwiseRefusals(blocked(["ready-for-agent"]), split).join(" ")).toContain("still offer #500");
    expect(stepwiseRefusals(blocked(["ready-for-agent"], [12, 13]), split)).toEqual([]);
  });
});
