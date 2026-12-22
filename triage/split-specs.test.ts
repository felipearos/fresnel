import { describe, expect, it } from "vitest";
import type { ProjectIdentity } from "../frontier/relations";
import { ticketsOf } from "../test-support/census";
import { createFakeTracker } from "../tracker/fake";
import type { TrackerClosedIssue, TrackerIssue } from "../tracker/types";
import { HOLD_LABEL, planSplitSpecs, SPEC_DRAINED_LABEL, splitParentOf, splitSpecPass, subIssueReadsFor } from "./split-specs";

// Every case passes its identity and sets no module state: each is the first
// poll of a fresh process, where nothing has said which project is ours (#611).
const OURS: ProjectIdentity = { kind: "github", repository: "acme/widgets" };

const child = (parent: number, slug = "x"): string => `<!-- ralph:triage-op id=create-${parent}-${slug} -->\n\nDo the thing.`;

const openIssue = (number: number, extra: Partial<TrackerIssue> = {}): TrackerIssue => ({
  number,
  title: `Issue ${number}`,
  body: "",
  labels: [],
  assignees: [],
  author: null,
  parent: null,
  blockers: [],
  comments: [],
  ...extra,
});

const closedIssue = (number: number, body: string): TrackerClosedIssue => ({ number, title: `Issue ${number}`, body });

describe("splitParentOf", () => {
  it("reads the marker, never ## Parent (which can name the grandparent)", () => {
    expect(splitParentOf("<!-- ralph:triage-op id=create-4252-x -->\n\n## Parent\n\n#4244\n")).toBe(4252);
  });

  it("reads the Split from line of a triager-created child", () => {
    expect(splitParentOf("<!-- ralph:triage-op id=n1 -->\n\nSplit from #77.\n")).toBe(77);
    expect(splitParentOf("<!-- ralph:triage-op id=n1 -->\nsplit from #78 (oversize)")).toBe(78);
  });

  it("prefers the apply's Split from line to the op id's number", () => {
    // The model named its ops by position; the stamp names the real spec.
    expect(splitParentOf("<!-- ralph:triage-op id=create-1-server -->\n\nSplit from #4300.\n\n## Parent\n\n#4244\n")).toBe(4300);
  });

  it("ignores a Split from line in a body the triager did not create", () => {
    expect(splitParentOf("Split from #77.\n")).toBeNull();
  });

  it("is null for a plain body", () => {
    expect(splitParentOf("## Parent\n\n#4244\n\nJust a ticket.")).toBeNull();
  });

  it("is null for a marker with a non-create op id and no Split from", () => {
    expect(splitParentOf("<!-- ralph:triage-op id=label-4252-spec -->\nbody")).toBeNull();
  });
});

describe("planSplitSpecs", () => {
  const spec = (number: number, labels: string[] = ["spec"]): TrackerIssue => openIssue(number, { labels });

  it("closes a spec whose recorded children are all closed", () => {
    const plan = planSplitSpecs({ identity: OURS, openCut: false, open: [spec(10)], closed: [closedIssue(12, child(10)), closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([{ number: 10, children: [11, 12] }]);
    expect(plan.reopen).toEqual([]);
  });

  it("keeps a spec with one open child", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10), openIssue(12, { body: child(10) })],
      closed: [closedIssue(11, child(10))],
      drainedClosed: new Set(),
    });
    expect(plan.close).toEqual([]);
  });

  it("never closes a spec with no children at all", () => {
    // No split marker, no closed issue naming it under ## Parent, no sub-issues.
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10)],
      closed: [closedIssue(11, "## Parent\n\n#99"), closedIssue(12, "Just a ticket.")],
      drainedClosed: new Set(),
      subIssues: new Map([[10, []]]),
    });
    expect(plan.close).toEqual([]);
  });

  it("closes a spec whose only children are closed issues naming it under ## Parent", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10)],
      closed: [closedIssue(11, "## Parent\n\n#10"), closedIssue(12, "## Parent\n\n#10\n")],
      drainedClosed: new Set(),
    });
    expect(plan.close).toEqual([{ number: 10, children: [11, 12] }]);
  });

  it("closes a spec whose only children are closed native sub-issues, and lists them for the re-check", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10)],
      closed: [],
      drainedClosed: new Set(),
      subIssues: new Map([[10, [{ number: 14, state: "closed" as const }, { number: 13, state: "closed" as const }]]]),
    });
    expect(plan.close).toEqual([{ number: 10, children: [13, 14] }]);
  });

  it("counts a child once when it is a sub-issue, a ## Parent child and a split child at once", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10)],
      closed: [closedIssue(11, `${child(10)}\n\n## Parent\n\n#10`)],
      drainedClosed: new Set(),
      subIssues: new Map([[10, [{ number: 11, state: "closed" as const }]]]),
    });
    expect(plan.close).toEqual([{ number: 10, children: [11] }]);
  });

  it("keeps a spec with an open native sub-issue", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10)],
      closed: [closedIssue(11, "## Parent\n\n#10")],
      drainedClosed: new Set(),
      subIssues: new Map([[10, [{ number: 11, state: "closed" as const }, { number: 12, state: "open" as const }]]]),
    });
    expect(plan.close).toEqual([]);
  });

  it("keeps a spec with an open ## Parent child", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10), openIssue(12, { body: "## Parent\n\n#10" })],
      closed: [closedIssue(11, "## Parent\n\n#10")],
      drainedClosed: new Set(),
    });
    expect(plan.close).toEqual([]);
  });

  it("neither closes nor reopens a spec whose sub-issues could not be read", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [spec(10), openIssue(22, { body: "## Parent\n\n#20" })],
      closed: [closedIssue(11, child(10)), closedIssue(20, "")],
      drainedClosed: new Set([20]),
      subIssues: new Map([
        [10, null],
        [20, null],
      ]),
    });
    expect(plan.close).toEqual([]);
    expect(plan.reopen).toEqual([]);
  });

  it("leaves a held spec, a claimed spec, a blocked spec and a non-spec alone", () => {
    const closed = [20, 30, 40, 50, 60].map((parent) => closedIssue(parent + 1, child(parent)));
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [
        spec(20, ["spec", HOLD_LABEL]),
        spec(30, ["spec", "rosa-wip"]),
        spec(40, ["spec", "runa-blocked"]),
        spec(50, ["ready"]),
        openIssue(60, { labels: ["spec"], assignees: ["acme-dev"] }),
      ],
      closed,
      drainedClosed: new Set(),
    });
    expect(plan.close).toEqual([]);
  });

  it("keeps a spec an open issue names under ## Parent, beside its closed split children", () => {
    const handAdded = openIssue(13, { body: "## Parent\n\n#10\n\nA slice a person added." });
    const plan = planSplitSpecs({ identity: OURS, openCut: false, open: [spec(10), handAdded], closed: [closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([]);
  });

  it("leaves alone an open spec a person reopened with spec-drained still on", () => {
    const plan = planSplitSpecs({ identity: OURS, openCut: false, open: [spec(10, ["spec", SPEC_DRAINED_LABEL])], closed: [closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([]);
  });

  it("reopens a drained spec when a ## Parent child is open", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [openIssue(12, { body: "## Parent\n\n#10" })],
      closed: [closedIssue(10, ""), closedIssue(11, "## Parent\n\n#10")],
      drainedClosed: new Set([10]),
    });
    expect(plan.reopen).toEqual([{ number: 10, children: [12] }]);
  });

  it("reopens a drained spec when a native sub-issue is open", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [],
      closed: [closedIssue(10, "")],
      drainedClosed: new Set([10]),
      subIssues: new Map([[10, [{ number: 11, state: "closed" as const }, { number: 12, state: "open" as const }]]]),
    });
    expect(plan.reopen).toEqual([{ number: 10, children: [12] }]);
  });

  it("reopens a drained spec when a child is open", () => {
    const plan = planSplitSpecs({
      identity: OURS,
      openCut: false,
      open: [openIssue(12, { body: child(10) })],
      closed: [closedIssue(10, ""), closedIssue(11, child(10))],
      drainedClosed: new Set([10]),
    });
    expect(plan.reopen).toEqual([{ number: 10, children: [12] }]);
  });
});

describe("splitSpecPass", () => {
  const seeded = () =>
    createFakeTracker({
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: child(10, "a") },
        { number: 12, state: "closed", body: "<!-- ralph:triage-op id=other -->\nSplit from #10.\n" },
        { number: 20, labels: ["spec", HOLD_LABEL] },
        { number: 21, state: "closed", body: child(20) },
        { number: 30, labels: ["spec"] },
        { number: 31, state: "closed", body: child(30) },
        { number: 32, body: child(30) },
      ],
    });

  it("closes a drained spec as completed with a comment and the spec-drained label", async () => {
    const tracker = seeded();
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });

    const closed = await tracker.issue(10);
    expect(closed.state).toBe("closed");
    expect(closed.closedAs).toBe("completed");
    expect(closed.labels).toContain(SPEC_DRAINED_LABEL);
    const body = closed.comments.at(-1)!.body;
    expect(body).toContain("- #11");
    expect(body).toContain("- #12");
    expect(body).toContain("<!-- ralph:split-spec closed -->");

    expect((await tracker.issue(20)).state).toBe("open");
    expect((await tracker.issue(30)).state).toBe("open");
    expect(lines.some((line) => line.startsWith("split-specs: closed #10"))).toBe(true);
  });

  it("does not comment again when an earlier pass commented but failed to close", async () => {
    const tracker = seeded();
    const done = tracker.done.bind(tracker);
    tracker.done = async () => {
      throw new Error("close refused");
    };
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    tracker.done = done;
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });

    const spec = await tracker.issue(10);
    expect(spec.state).toBe("closed");
    expect(spec.comments.filter((comment) => comment.body.includes("<!-- ralph:split-spec closed -->"))).toHaveLength(1);
  });

  it("closes nothing when the spec-drained label cannot be created", async () => {
    const tracker = seeded();
    tracker.ensureLabels = async (labels) => ({ created: [], missing: [...labels] });
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });
    expect((await tracker.issue(10)).state).toBe("open");
    expect(lines.some((line) => line.includes("could not create label"))).toBe(true);
  });

  it("does not close a spec assigned between planning and writing", async () => {
    const tracker = seeded();
    const live = tracker.live.bind(tracker);
    tracker.live = async (number) => (number === 10 ? { ...(await live(number)), assignees: ["acme-dev"] } : live(number));
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    expect((await tracker.issue(10)).state).toBe("open");
  });

  it("reads the closed census from the reader it is given", async () => {
    const tracker = seeded();
    tracker.closedIssues = async () => {
      throw new Error("the full read must not run");
    };
    const census = await seeded().closedIssues();
    await splitSpecPass({ tracker, identity: OURS, log: () => {}, closedIssues: async () => census });
    expect((await tracker.issue(10)).state).toBe("closed");
  });

  it("does not close a spec when a child reopened between planning and writing", async () => {
    const tracker = seeded();
    const live = tracker.live.bind(tracker);
    // The census saw #11 closed; the re-read right before writing sees it open.
    tracker.live = async (number) => (number === 11 ? { ...(await live(number)), state: "open" } : live(number));
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });

    expect((await tracker.issue(10)).state).toBe("open");
    expect(tracker.writes.filter((write) => / 10\b/.test(write))).toEqual([]);
    expect(lines.some((line) => line.includes("skipped #10"))).toBe(true);
  });

  it("reopens a drained spec whose child reopened, and removes the label", async () => {
    const tracker = createFakeTracker({
      labels: ["spec", SPEC_DRAINED_LABEL],
      issues: [
        { number: 10, state: "closed", labels: ["spec", SPEC_DRAINED_LABEL] },
        { number: 11, state: "closed", body: child(10) },
        { number: 12, body: child(10) },
      ],
    });
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });

    const spec = await tracker.issue(10);
    expect(spec.state).toBe("open");
    expect(spec.labels).not.toContain(SPEC_DRAINED_LABEL);
    expect(spec.comments.at(-1)!.body).toContain("- #12");
    expect(spec.comments.at(-1)!.body).toContain("<!-- ralph:split-spec reopened -->");
    expect(lines.some((line) => line.startsWith("split-specs: reopened #10"))).toBe(true);
  });

  it("finishes a reopen whose label removal failed, and leaves a person's reopen alone", async () => {
    const tracker = createFakeTracker({
      labels: ["spec", SPEC_DRAINED_LABEL],
      issues: [
        { number: 10, state: "closed", labels: ["spec", SPEC_DRAINED_LABEL] },
        { number: 11, state: "closed", body: child(10) },
        { number: 12, body: child(10) },
        // Reopened by a person after this pass closed it: our close is the newest marker.
        { number: 40, labels: ["spec", SPEC_DRAINED_LABEL] },
        { number: 41, state: "closed", body: child(40) },
      ],
    });
    await tracker.comment(40, "closes\n\n<!-- ralph:split-spec closed -->");
    const removeLabels = tracker.removeLabels.bind(tracker);
    tracker.removeLabels = async () => {
      throw new Error("502");
    };
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(10)).labels).toContain(SPEC_DRAINED_LABEL);

    tracker.removeLabels = removeLabels;
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    const spec = await tracker.issue(10);
    expect(spec.labels).not.toContain(SPEC_DRAINED_LABEL);
    expect(spec.comments.filter((comment) => comment.body.includes("<!-- ralph:split-spec reopened -->"))).toHaveLength(1);

    const person = await tracker.issue(40);
    expect(person.state).toBe("open");
    expect(person.labels).toContain(SPEC_DRAINED_LABEL);
  });

  it("logs and resolves when a tracker read throws", async () => {
    const tracker = seeded();
    tracker.failNext("closedIssues", new Error("boom"));
    const lines: string[] = [];
    await expect(splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) })).resolves.toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^split-specs: .*boom/);
    expect(tracker.writes).toEqual([]);
  });

  it("goes on to the next spec when one write throws", async () => {
    const tracker = createFakeTracker({
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: child(10) },
        { number: 40, labels: ["spec"] },
        { number: 41, state: "closed", body: child(40) },
      ],
    });
    tracker.failNext("comment", new Error("write refused"));
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });

    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(40)).state).toBe("closed");
    expect(lines.some((line) => line.includes("failed to close #10"))).toBe(true);
  });
});

describe("subIssueReadsFor", () => {
  it("asks only about the open specs that could close and the drained ones that could reopen", () => {
    const reads = subIssueReadsFor({
      identity: OURS,
      openCut: false,
      open: [
        openIssue(10, { labels: ["spec"] }),
        openIssue(20, { labels: ["spec", HOLD_LABEL] }),
        openIssue(30, { labels: ["spec"], assignees: ["acme-dev"] }),
        openIssue(40, { labels: ["spec"] }),
        openIssue(41, { body: "## Parent\n\n#40" }),
        openIssue(50, { labels: ["ready-for-agent"] }),
      ],
      closed: [],
      drainedClosed: new Set([60]),
    });
    expect(reads).toEqual([10, 60]);
  });
});

describe("splitSpecPass with native sub-issues", () => {
  it("closes a spec whose sub-issues are all closed, re-reading each one before the write", async () => {
    const tracker = createFakeTracker({
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"], subIssues: [11, 12] },
        { number: 11, state: "closed" },
        { number: 12, state: "closed" },
      ],
    });
    const lives: number[] = [];
    const live = tracker.live.bind(tracker);
    tracker.live = async (number) => {
      lives.push(number);
      return live(number);
    };
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    const spec = await tracker.issue(10);
    expect(spec.state).toBe("closed");
    expect(spec.labels).toContain(SPEC_DRAINED_LABEL);
    expect(lives).toEqual(expect.arrayContaining([11, 12]));
  });

  it("reopens a drained spec whose sub-issue is open again", async () => {
    const tracker = createFakeTracker({
      labels: ["spec", SPEC_DRAINED_LABEL],
      issues: [
        { number: 10, labels: ["spec", SPEC_DRAINED_LABEL], state: "closed", subIssues: [11] },
        { number: 11 },
      ],
    });
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    const spec = await tracker.issue(10);
    expect(spec.state).toBe("open");
    expect(spec.labels).not.toContain(SPEC_DRAINED_LABEL);
  });

  it("logs a spec whose sub-issues read as unknown, and leaves it as it is", async () => {
    const tracker = createFakeTracker({
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: child(10) },
      ],
    });
    tracker.subIssues = async (numbers) => new Map(numbers.map((number) => [number, null]));
    const lines: string[] = [];
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });
    expect((await tracker.issue(10)).state).toBe("open");
    expect(lines).toContain("split-specs: sub-issues unknown for #10; left as they are this pass");
  });

  it("does not throw when the sub-issue read fails, and neither closes nor reopens", async () => {
    const tracker = createFakeTracker({
      labels: ["spec", SPEC_DRAINED_LABEL],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: child(10) },
        { number: 20, labels: ["spec", SPEC_DRAINED_LABEL], state: "closed", subIssues: [21] },
        { number: 21 },
      ],
    });
    tracker.failNext("subIssues", new Error("sub-issues unreadable"));
    const lines: string[] = [];
    await expect(splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) })).resolves.toBeUndefined();
    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(20)).state).toBe("closed");
    expect(lines.join("\n")).toMatch(/sub-issue read failed.*sub-issues unreadable/);
  });
});

describe("splitSpecPass over an open read cut at its bound (#612)", () => {
  /** Two specs whose visible children are all closed; #5 is the oldest open issue, so a cut read misses it. */
  const drainable = (openLimit?: number) =>
    createFakeTracker({
      ...(openLimit === undefined ? {} : { openLimit }),
      labels: ["spec"],
      issues: [
        { number: 5 },
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: child(10) },
        { number: 40, labels: ["spec"] },
        { number: 41, state: "closed", body: child(40) },
      ],
    });
  /** Runs one pass, and says what it logged and which specs' sub-issues it asked for. */
  const pass = async (tracker: ReturnType<typeof createFakeTracker>): Promise<{ lines: string[]; asked: number[] }> => {
    const lines: string[] = [];
    const asked: number[] = [];
    const subIssues = tracker.subIssues!.bind(tracker);
    tracker.subIssues = async (numbers) => {
      asked.push(...numbers);
      return subIssues(numbers);
    };
    await splitSpecPass({ tracker, identity: OURS, log: (line) => lines.push(line) });
    return { lines, asked };
  };

  it("closes no spec, asks for no open spec's sub-issues, and says why once", async () => {
    const tracker = drainable(2);
    const { lines, asked } = await pass(tracker);
    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(40)).state).toBe("open");
    expect(tracker.writes).toEqual([]);
    expect(asked).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^split-specs: closing no spec this pass: the open-issue read hit its bound after 2 issues/);
  });

  it("closes the same specs when the read is whole", async () => {
    const tracker = drainable();
    const { lines, asked } = await pass(tracker);
    expect((await tracker.issue(10)).state).toBe("closed");
    expect((await tracker.issue(40)).state).toBe("closed");
    expect(asked).toEqual([10, 40]);
    expect(lines.join("\n")).not.toContain("closing no spec");
  });

  it("still reopens a drained spec with a visible open child", async () => {
    const tracker = createFakeTracker({
      openLimit: 1,
      labels: ["spec", SPEC_DRAINED_LABEL],
      issues: [
        { number: 5 },
        { number: 10, state: "closed", labels: ["spec", SPEC_DRAINED_LABEL] },
        { number: 11, state: "closed", body: child(10) },
        { number: 12, body: child(10) },
      ],
    });
    await pass(tracker);
    const spec = await tracker.issue(10);
    expect(spec.state).toBe("open");
    expect(spec.labels).not.toContain(SPEC_DRAINED_LABEL);
  });
});

describe("splitSpecPass reads parents the way the frontier does (#611)", () => {
  const KEYED: ProjectIdentity = { kind: "keyed", key: "ACME" };
  const stateOf = async (tracker: ReturnType<typeof createFakeTracker>, number: number) => (await tracker.issue(number)).state;

  it.each([
    ["other/repo#12", "open"],
    ["acme/widgets#12", "closed"],
  ])("with a closed child of %s, leaves spec #12 %s", async (parent, state) => {
    const tracker = createFakeTracker({
      labels: ["spec"],
      issues: [
        { number: 12, labels: ["spec"] },
        { number: 13, state: "closed", body: `## Parent\n\n${parent}\n` },
      ],
    });
    await splitSpecPass({ tracker, identity: OURS, log: () => {} });
    expect(await stateOf(tracker, 12)).toBe(state);
  });

  it.each([
    ["closed", "closed"],
    ["open", "open"],
  ] as const)("on a keyed tracker, with the last child %s, leaves the spec %s", async (last, state) => {
    const tracker = createFakeTracker({
      kind: "linear",
      key: "ACME",
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: "## Parent\n\nACME-10\n" },
        { number: 12, state: last, body: "## Parent\n\nACME-10\n" },
      ],
    });
    await splitSpecPass({ tracker, identity: KEYED, log: () => {} });
    expect(await stateOf(tracker, 10)).toBe(state);
  });

  it("takes the ## Parent text over the tracker's link, as the frontier does", async () => {
    const tracker = createFakeTracker({
      kind: "linear",
      key: "ACME",
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: "## Parent\n\nACME-10\n" },
        { number: 20, labels: ["spec"] },
        { number: 21, state: "closed", body: "## Parent\n\nACME-20\n" },
        { number: 30, body: "## Parent\n\nACME-10\n", parent: 20 },
      ],
    });
    // Read before the pass, which closes spec 20.
    const issues = (await tracker.openIssues()).issues.map(({ number, title, body, parent }) => ({ number, title, body, parent }));
    expect(ticketsOf(issues, { identity: KEYED }).get(30)?.parent).toBe(10);

    await splitSpecPass({ tracker, identity: KEYED, log: () => {} });
    expect(await stateOf(tracker, 10)).toBe("open");
    expect(await stateOf(tracker, 20)).toBe("closed");
  });

  it("keeps a spec open on an open child's link alone", async () => {
    const tracker = createFakeTracker({
      kind: "linear",
      key: "ACME",
      labels: ["spec"],
      issues: [
        { number: 10, labels: ["spec"] },
        { number: 11, state: "closed", body: "## Parent\n\nACME-10\n" },
        { number: 12, parent: 10 },
      ],
    });
    await splitSpecPass({ tracker, identity: KEYED, log: () => {} });
    expect(await stateOf(tracker, 10)).toBe("open");
  });
});
