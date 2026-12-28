import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { applySteps, issueNumberOf, restoreBodies, type ApplyContext, type IssueState } from "./apply";
import { parseStaffingGroup } from "../frontier/next-tasks";
import { ghFailed, ghOk, ghUnknown } from "../test-support/gh-run";
import type { GhRun } from "../tracker/command";
import { doneOps, readLedger } from "./ledger";
import { orderOps } from "./order";
import { splitParentOf } from "./split-specs";
import type { TriageOp, TriagePlan } from "./plan";

const scratchRoots: string[] = [];
const ledgerFile = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `ralph-${label}-`));
  scratchRoots.push(dir);
  return join(dir, "triage-apply-100.jsonl");
};
afterAll(() => {
  for (const dir of scratchRoots) rmSync(dir, { recursive: true, force: true });
});

const plan = (ops: TriageOp[]): TriagePlan => ({
  unit: 100,
  loop: "tessa",
  attempt: 1,
  outcome: "routed",
  ops,
});

interface Recorder {
  calls: string[][];
  sleeps: number[];
  answers: (args: string[]) => GhRun;
}

const ok = (stdout = ""): GhRun => ghOk(stdout);

const harness = (
  plan: TriagePlan,
  state: Map<number, IssueState>,
  answers: Recorder["answers"] = () => ok(),
  ledger = ledgerFile("apply"),
): { context: ApplyContext; calls: string[][]; sleeps: number[] } => {
  const calls: string[][] = [];
  const sleeps: number[] = [];
  return {
    calls,
    sleeps,
    context: {
      plan,
      // As `triage-apply.ts` builds them, so the derived edges are in every test.
      steps: orderOps(plan, {
        identity: { kind: "github", repository: "acme/widgets" },
        bodies: new Map([...state].map(([number, issue]) => [number, issue.body])),
        done: new Set(doneOps(readLedger(ledger)).keys()),
      }),
      ledger,
      spacingMs: 1500,
      state,
      io: {
        gh: async (args) => {
          calls.push(args);
          return answers(args);
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        now: () => "2026-09-30T00:00:00Z",
      },
    },
  };
};

const stateOf = (labels: string[] = [], body = "## What to build\n\nthings\n"): Map<number, IssueState> =>
  new Map([[100, { body, labels: new Set(labels) }]]);

describe("applySteps — pacing", () => {
  it("spaces the writes by the configured gap, and does not sleep before the first", async () => {
    const { context, sleeps } = harness(
      plan([
        { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
        { op: "comment", opId: "c1", issue: 100, body: "asked" },
      ]),
      stateOf(),
    );
    const report = await applySteps(context);
    expect(report.outcome).toBe("applied");
    expect(sleeps).toEqual([1500]);
  });
});

describe("applySteps — rate limits", () => {
  it("stops at once on a 403 secondary limit and reports rateLimited", async () => {
    const { context, calls } = harness(
      plan([
        { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
        { op: "add-label", opId: "a2", issue: 100, label: "duplicate" },
      ]),
      stateOf(),
      (args) =>
        args.includes("duplicate")
          ? ghFailed("HTTP 403: You have exceeded a secondary rate limit")
          : ok(),
    );
    const report = await applySteps(context);
    expect(report.outcome).toBe("rate-limited");
    expect(report.rateLimit?.kind).toBe("secondary");
    expect(report.problem).toContain("stopped at a2");
    expect(report.performed).toBe(1);
    // Nothing after the refused write was attempted.
    expect(calls.filter((call) => call[0] === "issue")).toHaveLength(2);
  });

  it("reports an ordinary failure as failed, not as a rate limit", async () => {
    const { context } = harness(
      plan([{ op: "add-label", opId: "a1", issue: 100, label: "needs-info" }]),
      stateOf(),
      () => ghFailed("HTTP 404: Not Found"),
    );
    const report = await applySteps(context);
    expect(report.outcome).toBe("failed");
    expect(report.rateLimit).toBeNull();
  });
});

describe("applySteps — idempotency", () => {
  it("makes zero writes when every op is already in the ledger", async () => {
    const ledger = ledgerFile("apply-rerun");
    const ops: TriageOp[] = [
      { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
      { op: "comment", opId: "c1", issue: 100, body: "asked" },
    ];
    const first = harness(plan(ops), stateOf(), () => ok(), ledger);
    await applySteps(first.context);
    expect(first.calls.filter((call) => call[0] === "issue" && call[1] !== "view")).not.toHaveLength(0);

    const again = harness(plan(ops), stateOf(), () => ok(), ledger);
    const report = await applySteps(again.context);
    expect(again.calls).toEqual([]);
    expect(report.performed).toBe(0);
    expect(report.skipped).toBe(2);
  });

  it("resumes after a kill at the k-th write and reaches the same state", async () => {
    const ledger = ledgerFile("apply-resume");
    const ops: TriageOp[] = [
      { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
      { op: "add-label", opId: "a2", issue: 100, label: "duplicate" },
      { op: "comment", opId: "c1", issue: 100, body: "asked" },
    ];
    const killed = harness(
      plan(ops),
      stateOf(),
      (args) => (args.includes("duplicate") ? ghFailed("HTTP 500") : ok()),
      ledger,
    );
    await applySteps(killed.context);
    expect(readLedger(ledger).map((line) => line.opId)).toEqual(["a1"]);

    const resumed = harness(plan(ops), stateOf(["needs-info"]), () => ok(), ledger);
    const report = await applySteps(resumed.context);
    expect(report.outcome).toBe("applied");
    // a1 is skipped by the ledger; a2 and the comment are the only writes left.
    expect(resumed.calls.map((call) => call.slice(0, 2))).toEqual([
      ["issue", "edit"],
      ["issue", "view"],
      ["issue", "comment"],
    ]);
  });

  it("does not repost a comment GitHub already carries with that op id", async () => {
    const { context, calls } = harness(
      plan([{ op: "comment", opId: "c1", issue: 100, body: "asked" }]),
      stateOf(),
      (args) => (args[1] === "view" ? ok("earlier text <!-- ralph:triage-op id=c1 -->") : ok()),
    );
    const report = await applySteps(context);
    expect(report.skipped).toBe(1);
    expect(calls.some((call) => call[1] === "comment")).toBe(false);
  });

  it("skips a label the issue already carries and a removal of one it does not", async () => {
    const { context, calls } = harness(
      plan([
        { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
        { op: "remove-label", opId: "a2", issue: 100, label: "duplicate" },
      ]),
      stateOf(["needs-info"]),
    );
    const report = await applySteps(context);
    expect(calls).toEqual([]);
    expect(report.skipped).toBe(2);
  });

  it("skips a section edit on a CRLF body, which GitHub's editor produces", async () => {
    const body = "## Staffing group\r\n\r\ncli\r\n";
    const { context, calls } = harness(
      plan([{ op: "set-section", opId: "s1", issue: 100, heading: "Staffing group", mode: "replace", body: "cli" }]),
      stateOf([], body),
    );
    await applySteps(context);
    expect(calls).toEqual([]);
  });

  it("skips a section edit whose result is the body already there", async () => {
    const body = "## Staffing group\n\ncli\n";
    const { context, calls } = harness(
      plan([{ op: "set-section", opId: "s1", issue: 100, heading: "Staffing group", mode: "replace", body: "cli" }]),
      stateOf([], body),
    );
    await applySteps(context);
    expect(calls).toEqual([]);
  });

  it("does not re-close an issue GitHub already has closed, with no ledger to say so", async () => {
    const { context, calls } = harness(
      plan([
        {
          op: "close",
          opId: "x1",
          issue: 100,
          evidence: { kind: "done-in", pr: 9, criteria: [{ criterion: "AC 1", cite: "a.ts" }] },
        },
      ]),
      stateOf(),
      (args) => (args[1] === "view" ? ok("CLOSED\n") : ok()),
    );
    const report = await applySteps(context);
    expect(report.skipped).toBe(1);
    expect(calls.some((call) => call[1] === "close")).toBe(false);
  });

  it("does not re-add a dependency GitHub already records, with no ledger to say so", async () => {
    const { context, calls } = harness(
      plan([{ op: "add-blocker", opId: "b1", issue: 100, blockedBy: 77 }]),
      stateOf(),
      (args) => (args[0] === "api" ? ok("[77]") : ok()),
    );
    const report = await applySteps(context);
    expect(report.skipped).toBe(1);
    expect(calls.some((call) => call.includes("--method"))).toBe(false);
  });

  it("posts a new dependency with -F so gh sends issue_id as a number", async () => {
    const { context, calls } = harness(
      plan([{ op: "add-blocker", opId: "b1", issue: 100, blockedBy: 77 }]),
      stateOf(),
      (args) => {
        if (args[0] !== "api" || args.includes("--method")) return ok();
        return args[1]?.includes("/dependencies/blocked_by") ? ok("[]") : ok("6320906609\n");
      },
    );
    const report = await applySteps(context);
    expect(report.outcome).toBe("applied");
    expect(report.performed).toBe(1);
    const post = calls.find((call) => call.includes("--method"))!;
    expect(post).toEqual([
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/issues/100/dependencies/blocked_by",
      "-F",
      "issue_id=6320906609",
    ]);
    // `-f` would send the id as a string, and GitHub refuses that with a 422.
    expect(post).not.toContain("-f");
  });

  it("resolves an add-blocker's ref to the issue a create-issue op made in the same apply", async () => {
    const { context, calls } = harness(
      plan([
        { op: "create-issue", opId: "n1", ref: "child", title: "First slice", body: "## Parent\n\n#100\n" },
        { op: "add-blocker", opId: "b1", issue: 100, blockedBy: "child" },
      ]),
      stateOf(),
      (args) => {
        if (args[1] === "list") return ok("[]");
        if (args[1] === "create") return ok("https://github.com/o/r/issues/412\n");
        if (args[0] !== "api" || args.includes("--method")) return ok();
        if (args[1]?.includes("/dependencies/blocked_by")) return ok("[]");
        return args[1] === "repos/{owner}/{repo}/issues/412" ? ok("9000412\n") : ok("wrong-issue\n");
      },
    );
    const report = await applySteps(context);
    expect(report.created.get("child")).toBe(412);
    expect(calls.findIndex((call) => call[1] === "create")).toBeLessThan(
      calls.findIndex((call) => call.includes("--method")),
    );
    const post = calls.find((call) => call.includes("--method"))!;
    expect(post).toContain("repos/{owner}/{repo}/issues/100/dependencies/blocked_by");
    expect(post.slice(-2)).toEqual(["-F", "issue_id=9000412"]);
  });

  it.each([
    ["the ticket's repository label", ["Repo:Web", "spec"], ["repo:api", "repo:web"], ["jav-2", "repo:web"]],
    ["none when the ticket has none", ["spec"], ["repo:api", "repo:web"], ["jav-2"]],
    ["none when the ticket has two", ["repo:api", "repo:web"], ["repo:api", "repo:web"], ["jav-2"]],
    ["nothing more in a project of one repository", ["repo:web"], undefined, ["jav-2"]],
  ])("opens a split's child with %s (#922)", async (_name, onParent, repoLabels, expected) => {
    const { context, calls } = harness(
      plan([{ op: "create-issue", opId: "n1", ref: "child", title: "First slice", body: "## Parent\n\n#100\n", labels: ["jav-2"] }]),
      stateOf(onParent),
      (args) => (args[1] === "list" ? ok("[]") : ok("https://github.com/o/r/issues/412\n")),
    );
    await applySteps({ ...context, ...(repoLabels === undefined ? {} : { repoLabels }) });
    const created = calls.find((call) => call[1] === "create")!;
    expect(created.filter((_, at) => created[at - 1] === "--label")).toEqual(expected);
  });

  it("reuses an issue an earlier run created rather than creating a second", async () => {
    const { context, calls } = harness(
      plan([{ op: "create-issue", opId: "n1", ref: "child", title: "First slice", body: "## Parent\n\n#100\n" }]),
      stateOf(),
      (args) =>
        args[1] === "list" ? ok('[{"number":412,"body":"x <!-- ralph:triage-op id=n1 -->"}]') : ok(),
    );
    const report = await applySteps(context);
    expect(calls.some((call) => call[1] === "create")).toBe(false);
    expect(report.created.get("child")).toBe(412);
  });
});

describe("applySteps — writes", () => {
  it("creates an issue, records its number, and resolves a deferred ready label against it", async () => {
    const { context, calls } = harness(
      plan([
        {
          op: "create-issue",
          opId: "n1",
          ref: "child",
          title: "First slice",
          body: "## Parent\n\n#100\n",
          labels: ["ready-for-agent", "jav-2"],
        },
      ]),
      stateOf(),
      (args) =>
        args[1] === "list" ? ok("[]") : args[1] === "create" ? ok("https://github.com/o/r/issues/412\n") : ok(),
    );
    const report = await applySteps(context);
    expect(report.created.get("child")).toBe(412);

    const create = calls.find((call) => call[1] === "create")!;
    expect(create).toContain("--label");
    expect(create).toContain("jav-2");
    expect(create).not.toContain("ready-for-agent");
    const promote = calls.find((call) => call[1] === "edit" && call.includes("ready-for-agent"))!;
    expect(promote).toEqual(["issue", "edit", "412", "--add-label", "ready-for-agent"]);
  });

  it("posts a created body with its marker at the TOP, where no section holds it", async () => {
    const { context, calls } = harness(
      plan([
        {
          op: "create-issue",
          opId: "n1",
          ref: "child",
          title: "First slice",
          body: "## Parent\n\n#100\n\n## Staffing group\n\ncli\n",
        },
      ]),
      stateOf(),
      (args) => (args[1] === "list" ? ok("[]") : ok("https://github.com/o/r/issues/412\n")),
    );
    await applySteps(context);
    const create = calls.find((call) => call[1] === "create")!;
    const body = create[create.indexOf("--body") + 1]!;
    expect(body.startsWith("<!-- ralph:triage-op id=n1 -->")).toBe(true);
    expect(parseStaffingGroup(body)).toBe("cli");
  });

  it("stamps a split child with the spec it was split from, under the marker", async () => {
    // The unit differs from the demoted issue: the spec is the add-label's target.
    const state = stateOf();
    const { context, calls } = harness(
      {
        ...plan([
          { op: "add-label", opId: "s1", issue: 100, label: "spec" },
          { op: "create-issue", opId: "store", ref: "child", title: "Store", body: "## Parent\n\n#50\n" },
        ]),
        unit: 120,
        outcome: "split",
      },
      state,
      (args) => (args[1] === "list" ? ok("[]") : ok("https://github.com/o/r/issues/412\n")),
    );
    await applySteps(context);
    const create = calls.find((call) => call[1] === "create")!;
    const body = create[create.indexOf("--body") + 1]!;
    expect(body).toBe("<!-- ralph:triage-op id=store -->\n\nSplit from #100.\n\n## Parent\n\n#50\n");
    // `## Parent` names #50; the closer must still find the spec.
    expect(splitParentOf(body)).toBe(100);
    expect(state.get(412)?.body).toBe(body);
  });

  it("does not stamp a Split from line when the plan is not a split", async () => {
    const { context, calls } = harness(
      plan([{ op: "create-issue", opId: "n1", ref: "child", title: "First slice", body: "## Parent\n\n#100\n" }]),
      stateOf(),
      (args) => (args[1] === "list" ? ok("[]") : ok("https://github.com/o/r/issues/412\n")),
    );
    await applySteps(context);
    const create = calls.find((call) => call[1] === "create")!;
    expect(create[create.indexOf("--body") + 1]).not.toMatch(/split from/i);
  });

  it("marks a comment with its op id so a rerun can find it", async () => {
    const { context, calls } = harness(
      plan([{ op: "comment", opId: "c1", issue: 100, body: "asked" }]),
      stateOf(),
    );
    await applySteps(context);
    const comment = calls.find((call) => call[1] === "comment")!;
    expect(comment[4]).toBe("asked\n\n<!-- ralph:triage-op id=c1 -->");
  });

  it("closes a duplicate as not planned, labelled, and a done-in as completed", async () => {
    const duplicate = harness(
      plan([{ op: "close", opId: "x1", issue: 100, evidence: { kind: "duplicate-of", issue: 7 } }]),
      stateOf(),
    );
    await applySteps(duplicate.context);
    expect(duplicate.calls[0]).toEqual(["issue", "view", "100", "--json", "state", "--jq", ".state"]);
    expect(duplicate.calls[1]).toEqual(["issue", "edit", "100", "--add-label", "duplicate"]);
    expect(duplicate.calls[2]).toEqual(["issue", "close", "100", "--reason", "not planned"]);

    const done = harness(
      plan([
        {
          op: "close",
          opId: "x1",
          issue: 100,
          evidence: { kind: "done-in", pr: 9, criteria: [{ criterion: "AC 1", cite: "a.ts" }] },
        },
      ]),
      stateOf(),
    );
    await applySteps(done.context);
    expect(done.calls[1]).toEqual(["issue", "close", "100"]);
  });

  it("keeps a before-image of every body it edits, once per issue", async () => {
    const body = "## What to build\n\nthings\n";
    const { context } = harness(
      plan([
        { op: "set-section", opId: "s1", issue: 100, heading: "Staffing group", mode: "replace", body: "cli" },
        { op: "set-section", opId: "s2", issue: 100, heading: "Parent", mode: "replace", body: "#4" },
      ]),
      stateOf([], body),
    );
    const report = await applySteps(context);
    expect([...report.beforeImages]).toEqual([[100, body]]);
  });
});

describe("applySteps — a write this side ended (#1253)", () => {
  const NOW = "2026-09-30T00:00:00Z";
  const TIMED_OUT = "gh issue write failed: timed out after 2 minutes; if it was a write, it may have landed";
  const THROTTLED = ghFailed("HTTP 403: You have exceeded a secondary rate limit");
  const isWrite = (args: string[]): boolean =>
    args.includes("--method") || ["create", "comment", "edit", "close"].includes(args[1]!);

  /** GitHub whose every write matching `stops` is ended by this side; `before` and `after` answer the reads around it. */
  const stopping = (
    ops: TriageOp[],
    state: Map<number, IssueState>,
    stops: (args: string[]) => boolean,
    before: (args: string[]) => GhRun,
    after: (args: string[]) => GhRun,
  ) => {
    let stopped = false;
    const made = harness(plan(ops), state, (args) => {
      if (!isWrite(args)) return stopped ? after(args) : before(args);
      if (!stops(args)) return ok();
      stopped = true;
      return ghUnknown(TIMED_OUT);
    });
    return { ...made, sent: () => made.calls.filter((args) => isWrite(args) && stops(args)) };
  };

  const create: TriageOp = { op: "create-issue", opId: "n1", ref: "child", title: "First slice", body: "## Parent\n\n#100\n" };
  const comment: TriageOp = { op: "comment", opId: "c1", issue: 100, body: "asked" };
  const row = (createdAt: string): string =>
    JSON.stringify([{ number: 412, body: "<!-- ralph:triage-op id=n1 -->\n\n## Parent", createdAt }]);
  const cases: [string, TriageOp, GhRun, GhRun, GhRun][] = [
    ["create-issue", create, ok("[]"), ok(row(NOW)), ok(row("2026-09-01T00:00:00Z"))],
    ["comment", comment, ok(), ok("asked\n\n<!-- ralph:triage-op id=c1 -->"), ok("another comment")],
  ];

  it.each(cases)("counts a %s that landed as made, sent once", async (_, op, before, landed) => {
    const { context, sent } = stopping([op], stateOf(), () => true, () => before, () => landed);
    const report = await applySteps(context);
    expect(report).toMatchObject({ outcome: "applied", performed: 1, problem: null });
    expect(sent()).toHaveLength(1);
    expect(readLedger(context.ledger)[0]).toMatchObject({ opId: op.opId, op: op.op, result: "applied" });
    if (op.op === "create-issue") {
      expect(report.created.get("child")).toBe(412);
      expect(readLedger(context.ledger)[0]).toMatchObject({ issue: 412 });
    }
  });

  it.each(cases)("fails a %s that is not there with the doubt, sent once", async (_, op, before, _landed, missing) => {
    const { context, sent } = stopping([op], stateOf(), () => true, () => before, () => missing);
    const report = await applySteps(context);
    expect(report).toMatchObject({ outcome: "failed", rateLimit: null });
    expect(report.problem).toBe(`stopped at ${op.opId}: ${TIMED_OUT}; looked again and did not find it`);
    expect(sent()).toHaveLength(1);
    expect(readLedger(context.ledger)).toEqual([]);
  });

  it.each(cases)("fails a %s whose look is throttled, and not as a rate limit", async (_, op, before) => {
    const { context, sent } = stopping([op], stateOf(), () => true, () => before, () => THROTTLED);
    const report = await applySteps(context);
    expect(report).toMatchObject({ outcome: "failed", rateLimit: null });
    expect(report.problem).toBe(`stopped at ${op.opId}: ${TIMED_OUT}; it could not be read back`);
    expect(sent()).toHaveLength(1);
  });

  it("finds, on the next run, a create whose look failed and which the search index does not have yet", async () => {
    const first = stopping([create], stateOf(), () => true, () => ok("[]"), () => THROTTLED);
    expect((await applySteps(first.context)).outcome).toBe("failed");

    const again = harness(plan([create]), stateOf(), (args) => (args.includes("--search") ? ok("[]") : args[1] === "list" ? ok(row(NOW)) : ok()));
    const report = await applySteps(again.context);
    expect(report.outcome).toBe("applied");
    expect(report.created.get("child")).toBe(412);
    expect(again.calls.some((args) => args[1] === "create")).toBe(false);
  });

  it("looks for a new issue in the plain list, since the search index lags", async () => {
    const { context, calls } = stopping([create], stateOf(), () => true, () => ok("[]"), () => ok(row(NOW)));
    await applySteps(context);
    expect(calls.at(-1)).toEqual(["issue", "list", "--state", "all", "--limit", "30", "--json", "number,body,createdAt"]);
  });

  const done = { kind: "done-in" as const, pr: 9, criteria: [{ criterion: "AC 1", cite: "a.ts" }] };
  const closeDuplicate: TriageOp = { op: "close", opId: "x1", issue: 100, evidence: { kind: "duplicate-of", issue: 7 } };
  const edge = JSON.stringify([{ number: 77, id: 9000077 }]);
  const edgesThen = (list: string) => (args: string[]): GhRun =>
    args[0] !== "api" ? ok() : args[1]!.includes("/dependencies/") ? ok(list) : ok("9000077\n");

  it.each<{
    name: string;
    op: TriageOp;
    labels?: string[];
    body?: string;
    stops?: (args: string[]) => boolean;
    before?: (args: string[]) => GhRun;
    landed: (args: string[]) => GhRun;
    missing: (args: string[]) => GhRun;
  }>([
    {
      name: "add-label",
      op: { op: "add-label", opId: "a1", issue: 100, label: "needs-info" },
      landed: () => ok("spec\nNeeds-Info\n"),
      missing: () => ok("spec\n"),
    },
    {
      name: "remove-label",
      op: { op: "remove-label", opId: "a1", issue: 100, label: "spec" },
      labels: ["spec"],
      landed: () => ok(),
      missing: () => ok("spec\n"),
    },
    {
      name: "unblock",
      op: { op: "unblock", opId: "a1", issue: 100, label: "rafa-blocked" },
      labels: ["rafa-blocked"],
      landed: () => ok("ready-for-agent\n"),
      missing: () => ok("ready-for-agent\nrafa-blocked\n"),
    },
    {
      name: "set-section",
      op: { op: "set-section", opId: "s1", issue: 100, heading: "Staffing group", mode: "replace", body: "cli" },
      body: "",
      landed: () => ok("## Staffing group\r\n\r\ncli\r\n\n"),
      missing: () => ok("\n"),
    },
    {
      name: "add-blocker",
      op: { op: "add-blocker", opId: "b1", issue: 100, blockedBy: 77 },
      before: edgesThen("[]"),
      landed: edgesThen(edge),
      missing: edgesThen("[]"),
    },
    {
      name: "unlink-blocker",
      op: { op: "set-section", opId: "s1", issue: 100, heading: "Blocked by", mode: "replace", body: "None" },
      body: "## Blocked by\n\n- #77\n",
      stops: (args) => args.includes("DELETE"),
      before: edgesThen(edge),
      landed: edgesThen("[]"),
      missing: edgesThen(edge),
    },
    {
      name: "close",
      op: { op: "close", opId: "x1", issue: 100, evidence: done },
      before: () => ok("OPEN\n"),
      landed: () => ok("CLOSED\n"),
      missing: () => ok("OPEN\n"),
    },
    {
      name: "a duplicate's label",
      op: closeDuplicate,
      stops: (args) => args.includes("--add-label"),
      before: () => ok("OPEN\n"),
      landed: () => ok("duplicate\n"),
      missing: () => ok("spec\n"),
    },
  ])("asks for the state after a stopped $name, and never sends it again", async (row) => {
    const { op, labels, body, stops = () => true, before = () => ok(), landed, missing } = row;
    // The state the plan removes a blocker from must know that blocker is open.
    const state = () => stateOf(labels, body).set(77, { body: "", labels: new Set() });

    const there = stopping([op], state(), stops, before, landed);
    expect(await applySteps(there.context)).toMatchObject({ outcome: "applied", problem: null });
    expect(there.sent()).toHaveLength(1);

    const gone = stopping([op], state(), stops, before, missing);
    const report = await applySteps(gone.context);
    expect(report).toMatchObject({ outcome: "failed", rateLimit: null });
    expect(report.problem).toContain("looked again and did not find it");
    expect(gone.sent()).toHaveLength(1);
  });

  it.each([
    ["without --comment when an earlier run left the comment", "why <!-- ralph:triage-op id=x1 -->", []],
    ["with its comment when it is not there", "", ["--comment", "why\n\n<!-- ralph:triage-op id=x1 -->"]],
  ])("closes %s", async (_, comments, expected) => {
    const { context, calls } = harness(
      plan([{ op: "close", opId: "x1", issue: 100, evidence: done, comment: "why" }]),
      stateOf(),
      (args) => (args[4] === "comments" ? ok(comments) : args[4] === "state" ? ok("OPEN\n") : ok()),
    );
    expect((await applySteps(context)).outcome).toBe("applied");
    expect(calls.at(-1)).toEqual(["issue", "close", "100", ...expected]);
  });
});

describe("restoreBodies", () => {
  it("puts every changed body back, paced, and reports what would not restore", async () => {
    const calls: string[][] = [];
    const sleeps: number[] = [];
    const result = await restoreBodies(new Map([[100, "old one"], [101, "old two"]]), {
      spacingMs: 1500,
      io: {
        gh: async (args) => {
          calls.push(args);
          return args[2] === "101" ? ghFailed("HTTP 500") : ok();
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        now: () => "2026-09-30T00:00:00Z",
      },
    });
    expect(result).toEqual({ restored: [100], failed: [101] });
    expect(calls[0]).toEqual(["issue", "edit", "100", "--body", "old one"]);
    expect(sleeps).toEqual([1500]);
  });

  it.each([
    ["restored when the body is back", "old one\r\n", { restored: [100], failed: [] }],
    ["failed when it is not", "new one", { restored: [], failed: [100] }],
  ])("counts a stopped edit as %s, sent once (#1253)", async (_, live, expected) => {
    const { context, calls } = harness(plan([]), stateOf(), (args) => (args[1] === "edit" ? ghUnknown("timed out") : ok(live)));
    expect(await restoreBodies(new Map([[100, "old one"]]), context)).toEqual(expected);
    expect(calls.map((args) => args[1])).toEqual(["edit", "view"]);
  });
});

describe("issueNumberOf", () => {
  it("reads the number off the URL gh prints, and nothing else", () => {
    expect(issueNumberOf("https://github.com/o/r/issues/412\n")).toBe(412);
    expect(issueNumberOf("something went wrong")).toBeNull();
  });
});

describe("applySteps — unblock", () => {
  it("removes the coder's block label, after the comment that explains it", async () => {
    const { context, calls } = harness(
      plan([
        { op: "unblock", opId: "u1", issue: 100, label: "rafa-blocked" },
        { op: "comment", opId: "c1", issue: 100, body: "unblocked: rescue count for rafa reset" },
      ]),
      stateOf(["ready-for-agent", "rafa-blocked"]),
      (args) => ok(args[1] === "comment" ? "https://github.com/o/r/issues/100#issuecomment-1" : ""),
    );
    const report = await applySteps(context);

    expect(report.outcome).toBe("applied");
    // The lookup before the comment is `alreadyCommented`'s; the two WRITES are
    // what the order matters for.
    const writes = calls.filter((args) => args[1] === "comment" || args[1] === "edit");
    expect(writes.map((args) => args[1])).toEqual(["comment", "edit"]);
    expect(writes[1]).toEqual(["issue", "edit", "100", "--remove-label", "rafa-blocked"]);
    expect(context.state.get(100)!.labels.has("rafa-blocked")).toBe(false);
  });

  it("skips an unblock whose label is already gone, and writes nothing", async () => {
    const { context, calls } = harness(
      plan([{ op: "unblock", opId: "u1", issue: 100, label: "rafa-blocked" }]),
      stateOf(["ready-for-agent"]),
    );
    const report = await applySteps(context);

    expect(calls).toEqual([]);
    expect(report.skipped).toBe(1);
    expect(readLedger(context.ledger)[0]).toMatchObject({ op: "unblock", result: "skipped" });
  });

  it("records the unblock in the ledger under its own op name, so a replay skips it", async () => {
    const ledger = ledgerFile("unblock-replay");
    const ops: TriageOp[] = [{ op: "unblock", opId: "u1", issue: 100, label: "rafa-blocked" }];
    const first = harness(plan(ops), stateOf(["rafa-blocked"]), () => ok(), ledger);
    await applySteps(first.context);
    expect(readLedger(ledger)[0]).toMatchObject({ op: "unblock", result: "applied" });

    const again = harness(plan(ops), stateOf(["rafa-blocked"]), () => ok(), ledger);
    const report = await applySteps(again.context);
    expect(again.calls).toEqual([]);
    expect(report.performed).toBe(0);
  });
});

/**
 * GitHub as far as the derived edges need it: what a write leaves behind is
 * what the next read, and the next run's census, sees.
 */
class FakeGitHub {
  readonly issues = new Map<number, IssueState>();
  readonly edges = new Map<number, { number: number; id: number }[]>();
  readonly calls: string[][] = [];
  /** Answers a call in GitHub's place; undefined lets it through. */
  intercept: (args: string[]) => GhRun | undefined = () => undefined;
  private next = 412;

  static readonly idOf = (number: number): number => 9_000_000 + number;

  constructor(bodies: Record<number, string>, edges: Record<number, number[]> = {}) {
    for (const [number, body] of Object.entries(bodies)) {
      this.issues.set(Number(number), { body, labels: new Set() });
    }
    for (const [issue, blockers] of Object.entries(edges)) {
      this.edges.set(Number(issue), blockers.map((number) => ({ number, id: FakeGitHub.idOf(number) })));
    }
  }

  /** A fresh census read, sharing nothing with the fake's own state. */
  census(): Map<number, IssueState> {
    return new Map([...this.issues].map(([n, { body, labels }]) => [n, { body, labels: new Set(labels) }]));
  }

  async run(ops: TriageOp[], ledger = ledgerFile("edges")) {
    const from = this.calls.length;
    const { context } = harness(plan(ops), this.census(), (args) => this.answer(args), ledger);
    const report = await applySteps(context);
    return { report, calls: this.calls.slice(from), ledger };
  }

  blockersOf(issue: number): number[] {
    return (this.edges.get(issue) ?? []).map((edge) => edge.number);
  }

  private answer(args: string[]): GhRun {
    this.calls.push(args);
    return this.intercept(args) ?? (args[0] === "api" ? this.api(args) : this.issue(args));
  }

  private issue(args: string[]): GhRun {
    const value = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    switch (args[1]) {
      case "list": {
        const rows = [...this.issues].map(([number, { body }]) => ({ number, body, createdAt: "2026-09-30T00:00:00Z" }));
        const search = value("--search");
        if (search === undefined) return ok(JSON.stringify(rows));
        const id = /id=(\S+)"/.exec(search)![1];
        return ok(JSON.stringify(rows.filter((row) => row.body.includes(`ralph:triage-op id=${id} `))));
      }
      case "create": {
        const number = this.next++;
        const labels = args.flatMap((arg, at) => (args[at - 1] === "--label" ? [arg] : []));
        this.issues.set(number, { body: value("--body")!, labels: new Set(labels) });
        return ok(`https://github.com/o/r/issues/${number}\n`);
      }
      case "edit": {
        const issue = this.issues.get(Number(args[2]))!;
        if (args.includes("--body")) issue.body = value("--body")!;
        if (args.includes("--add-label")) issue.labels.add(value("--add-label")!);
        return ok();
      }
      default:
        throw new Error(`unexpected gh ${args.join(" ")}`);
    }
  }

  private api(args: string[]): GhRun {
    const path = args.find((arg) => arg.startsWith("repos/"))!;
    const [, number, dependencies, id] = /issues\/(\d+)(\/dependencies\/blocked_by)?(?:\/(\d+))?(?:\?.*)?$/.exec(path)!;
    const issue = Number(number);
    if (dependencies === undefined) return ok(`${FakeGitHub.idOf(issue)}\n`);
    const edges = this.edges.get(issue) ?? [];
    if (args.includes("POST")) {
      const added = Number(args.at(-1)!.replace("issue_id=", ""));
      if (edges.some((edge) => edge.id === added)) return refused(422);
      this.edges.set(issue, [...edges, { number: added - FakeGitHub.idOf(0), id: added }]);
      return ok();
    }
    if (args.includes("DELETE")) {
      if (!edges.some((edge) => edge.id === Number(id))) return refused(404);
      this.edges.set(issue, edges.filter((edge) => edge.id !== Number(id)));
      return ok();
    }
    return ok(JSON.stringify(args.at(-1) === "[.[].number]" ? edges.map((edge) => edge.number) : edges));
  }
}

const refused = (status: number): GhRun => ghFailed(`gh: refused (HTTP ${status})`);

const isPost = (args: string[]): boolean => args.includes("POST");
const isDelete = (args: string[]): boolean => args.includes("DELETE");
const isEdgeWrite = (args: string[]): boolean => isPost(args) || isDelete(args);
const isBodyEdit = (args: string[]): boolean => args[1] === "edit" && args.includes("--body");
const isListRead = (args: string[]): boolean =>
  args[0] === "api" && !isEdgeWrite(args) && args[1]!.includes("/dependencies/blocked_by");
const isIdRead = (args: string[]): boolean => args[0] === "api" && !isEdgeWrite(args) && !isListRead(args);

/** Fails the first call that matches, like a process or a network dying there once. */
const failOnce = (matches: (args: string[]) => boolean): FakeGitHub["intercept"] => {
  let failed = false;
  return (args) => {
    if (failed || !matches(args)) return undefined;
    failed = true;
    return refused(500);
  };
};

const postTo = (issue: number, blocker: number): string[] => [
  "api",
  "--method",
  "POST",
  `repos/{owner}/{repo}/issues/${issue}/dependencies/blocked_by`,
  "-F",
  `issue_id=${FakeGitHub.idOf(blocker)}`,
];
const deleteFrom = (issue: number, blocker: number): string[] => [
  "api",
  "--method",
  "DELETE",
  `repos/{owner}/{repo}/issues/${issue}/dependencies/blocked_by/${FakeGitHub.idOf(blocker)}`,
];

const blockedBy = (body: string): string => `## What to build\n\nthings\n\n## Blocked by\n\n${body}\n`;
const sectionOp = (body: string): TriageOp => ({
  op: "set-section",
  opId: "s1",
  issue: 100,
  heading: "Blocked by",
  mode: "replace",
  body,
});
const childOp = (blockers: string): TriageOp => ({
  op: "create-issue",
  opId: "n1",
  ref: "child",
  title: "First slice",
  body: blockedBy(blockers),
  labels: ["ready-for-agent"],
});

describe("applySteps — derived blocker edges", () => {
  it("links a created child before it becomes ready", async () => {
    const github = new FakeGitHub({ 77: "" });
    const { report, calls } = await github.run([childOp("- #77")]);
    expect(report.outcome).toBe("applied");
    const post = calls.findIndex(isPost);
    expect(calls[post]).toEqual(postTo(412, 77));
    const ready = calls.findIndex((args) => args.includes("--add-label"));
    expect(calls[ready]).toEqual(["issue", "edit", "412", "--add-label", "ready-for-agent"]);
    expect(post).toBeLessThan(ready);
  });

  it("links what a rewritten section names, after the body edit", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    const { calls } = await github.run([sectionOp("- #77")]);
    expect(calls.filter(isPost)).toEqual([postTo(100, 77)]);
    expect(calls.findIndex(isBodyEdit)).toBeLessThan(calls.findIndex(isPost));
  });

  it("reads a full page of edges, so one past the default 30 is not posted again", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" }, { 100: [77] });
    const { calls } = await github.run([sectionOp("- #77")]);
    expect(calls.filter(isListRead).map((args) => args[1])).toEqual([
      "repos/{owner}/{repo}/issues/100/dependencies/blocked_by?per_page=100",
    ]);
  });

  it("does not post a link GitHub already has", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" }, { 100: [77] });
    const { report, calls } = await github.run([sectionOp("- #77")]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isEdgeWrite)).toEqual([]);
  });

  it("removes a dropped blocker by its REST id before the body edit, and no edge the section did not name", async () => {
    const github = new FakeGitHub({ 12: "", 30: "", 77: "", 100: blockedBy("- #12") }, { 100: [12, 30] });
    const { report, calls } = await github.run([sectionOp("- #77")]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isDelete)).toEqual([deleteFrom(100, 12)]);
    expect(calls.findIndex(isDelete)).toBeLessThan(calls.findIndex(isBodyEdit));
    expect(github.blockersOf(100)).toEqual([30, 77]);
  });

  it("leaves an edge the plan itself asks for", async () => {
    const github = new FakeGitHub({ 12: "", 100: blockedBy("- #12") }, { 100: [12] });
    const { report, calls } = await github.run([
      sectionOp("None"),
      { op: "add-blocker", opId: "b1", issue: 100, blockedBy: 12 },
    ]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isEdgeWrite)).toEqual([]);
    expect(github.blockersOf(100)).toEqual([12]);
  });

  it("skips the removal of an edge GitHub does not have", async () => {
    const github = new FakeGitHub({ 12: "", 100: blockedBy("- #12") });
    const { report, calls, ledger } = await github.run([sectionOp("None")]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isEdgeWrite)).toEqual([]);
    expect(calls.filter(isIdRead)).toEqual([]);
    expect(readLedger(ledger)[0]).toMatchObject({ op: "unlink-blocker", result: "skipped" });
  });

  it("leaves another repository's issue that shares the dropped number", async () => {
    const github = new FakeGitHub({ 12: "", 100: blockedBy("- #12") });
    github.edges.set(100, [{ number: 12, id: 555 }]);
    const { report, calls } = await github.run([sectionOp("None")]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isEdgeWrite)).toEqual([]);
    expect(github.blockersOf(100)).toEqual([12]);
  });

  it("posts once when the plan also asks for the same edge", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    const { report, calls } = await github.run([
      sectionOp("- #77"),
      { op: "add-blocker", opId: "b1", issue: 100, blockedBy: 77 },
    ]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isPost)).toEqual([postTo(100, 77)]);
  });

  // The census holds open issues only, so a closed issue and a pull request
  // are both simply absent from it.
  it.each([
    ["None, with a reference in its reason", "None - #77 is only related"],
    ["a closed issue or a pull request", "- #5"],
    ["the ticket itself", "- #100"],
  ])("makes no dependency call for %s", async (_, section) => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    const { report, calls } = await github.run([sectionOp(section)]);
    expect(report.outcome).toBe("applied");
    expect(calls.filter(isBodyEdit)).toHaveLength(1);
    expect(calls.filter((args) => args[0] === "api")).toEqual([]);
  });
});

describe("applySteps — derived edges across a crash", () => {
  const scenarios: [string, TriageOp, number][] = [
    ["create-issue", childOp("- #77"), 412],
    ["set-section", sectionOp("- #77"), 100],
  ];
  for (const [name, op, issue] of scenarios) {
    for (const keeps of [true, false]) {
      const ledgerKind = keeps ? "the same ledger" : "a fresh ledger";

      it(`posts the link a crash left out, once: ${name}, ${ledgerKind}`, async () => {
        const github = new FakeGitHub({ 77: "", 100: "" });
        github.intercept = failOnce(isPost);
        const crashed = await github.run([op]);
        expect(crashed.report.outcome).toBe("failed");
        expect(github.blockersOf(issue)).toEqual([]);

        const ledger = keeps ? crashed.ledger : undefined;
        const rerun = await github.run([op], ledger);
        expect(rerun.report.outcome).toBe("applied");
        expect(rerun.calls.filter(isPost)).toEqual([postTo(issue, 77)]);
        expect(github.blockersOf(issue)).toEqual([77]);

        for (const path of [rerun.ledger, undefined]) {
          const finished = await github.run([op], path);
          expect(finished.report.outcome).toBe("applied");
          expect(finished.calls.filter(isEdgeWrite)).toEqual([]);
        }
        expect(github.calls.filter((args) => args[1] === "create")).toHaveLength(name === "create-issue" ? 1 : 0);
      });
    }
  }

  it.each([
    ["the same ledger", true],
    ["a fresh ledger", false],
  ])("finishes after a crash between the removal and the body edit, with %s", async (_, keeps) => {
    const github = new FakeGitHub({ 12: "", 77: "", 100: blockedBy("- #12") }, { 100: [12] });
    github.intercept = failOnce(isBodyEdit);
    const ops = [sectionOp("- #77")];
    const crashed = await github.run(ops);
    expect(crashed.report.outcome).toBe("failed");
    expect(github.blockersOf(100)).toEqual([]);

    const rerun = await github.run(ops, keeps ? crashed.ledger : undefined);
    expect(rerun.report.outcome).toBe("applied");
    expect(rerun.calls.filter(isEdgeWrite)).toEqual([postTo(100, 77)]);
    expect(github.issues.get(100)!.body).toContain("- #77");

    for (const path of [rerun.ledger, undefined]) {
      const finished = await github.run(ops, path);
      expect(finished.report.outcome).toBe("applied");
      expect(finished.calls.filter(isEdgeWrite)).toEqual([]);
    }
  });

  it("posts nothing when a created child turns out to name its own number", async () => {
    const github = new FakeGitHub({ 100: "" });
    const first = await github.run([childOp("- #412")]);
    expect(first.report.created.get("child")).toBe(412);
    for (const ledger of [first.ledger, undefined]) {
      const rerun = await github.run([childOp("- #412")], ledger);
      expect(rerun.report.outcome).toBe("applied");
      expect(rerun.calls.filter((args) => args[0] === "api")).toEqual([]);
    }
  });
});

describe("applySteps — dependency failures", () => {
  const swap = (): FakeGitHub => new FakeGitHub({ 12: "", 77: "", 100: blockedBy("- #12") }, { 100: [12] });

  it.each([404, 410])("applies without the derived edges when the dependency list answers %i", async (status) => {
    const github = swap();
    github.intercept = (args) => (isListRead(args) ? refused(status) : undefined);
    const { report, calls, ledger } = await github.run([sectionOp("- #77")]);
    expect(report.outcome).toBe("applied");
    expect(github.issues.get(100)!.body).toContain("- #77");
    expect(calls.filter(isEdgeWrite)).toEqual([]);
    expect(readLedger(ledger).map(({ op, result }) => [op, result])).toEqual([
      ["unlink-blocker", "skipped"],
      ["set-section", "applied"],
      ["link-blocker", "skipped"],
    ]);
  });

  it("still fails an add-blocker the plan asked for on that 404", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    github.intercept = (args) => (isListRead(args) ? refused(404) : undefined);
    const { report } = await github.run([{ op: "add-blocker", opId: "b1", issue: 100, blockedBy: 77 }]);
    expect(report.outcome).toBe("failed");
    expect(report.problem).toBe("stopped at b1: gh: refused (HTTP 404)");
  });

  it("stops a link on a 500 from the dependency list", async () => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    github.intercept = failOnce(isListRead);
    const { report, calls } = await github.run([sectionOp("- #77")]);
    expect(report.outcome).toBe("failed");
    expect(calls.filter(isPost)).toEqual([]);
  });

  it.each<[string, (args: string[]) => boolean, GhRun]>([
    ["a 500 from the dependency list", isListRead, refused(500)],
    ["a dependency list that is not JSON", isListRead, ok("<html>")],
    ["an empty dependency answer", isListRead, ok()],
    ["a 404 from the id read", isIdRead, refused(404)],
    ["an id that is not one", isIdRead, ok("null\n")],
    ["a 404 from the DELETE", isDelete, refused(404)],
  ])("stops a removal before the body edit on %s", async (_, matches, answer) => {
    const github = swap();
    github.intercept = (args) => (matches(args) ? answer : undefined);
    const { report, calls } = await github.run([sectionOp("None")]);
    expect(report.outcome).toBe("failed");
    expect(calls.filter(isBodyEdit)).toEqual([]);
    expect(github.blockersOf(100)).toEqual([12]);
  });

  it.each([
    ["id read", isIdRead],
    ["POST", isPost],
  ])("stops a link on a 404 from the %s", async (_, matches) => {
    const github = new FakeGitHub({ 77: "", 100: "" });
    github.intercept = (args) => (matches(args) ? refused(404) : undefined);
    const { report } = await github.run([sectionOp("- #77")]);
    expect(report.outcome).toBe("failed");
  });

  it("reports a rate limit on a derived read as rate-limited", async () => {
    const github = swap();
    github.intercept = (args) =>
      isListRead(args)
        ? ghFailed("HTTP 403: You have exceeded a secondary rate limit")
        : undefined;
    const { report, calls } = await github.run([sectionOp("None")]);
    expect(report.outcome).toBe("rate-limited");
    expect(calls.filter(isBodyEdit)).toEqual([]);
  });
});
