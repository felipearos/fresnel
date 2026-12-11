import { describe, expect, it } from "vitest";
import { createFakeTracker } from "../tracker/fake";
import type { TrackerClosedIssue, TrackerIssue } from "../tracker/types";
import { HOLD_LABEL, planSplitSpecs, SPEC_DRAINED_LABEL, splitParentOf, splitSpecPass } from "./split-specs";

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
    const plan = planSplitSpecs({ open: [spec(10)], closed: [closedIssue(12, child(10)), closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([{ number: 10, children: [11, 12] }]);
    expect(plan.reopen).toEqual([]);
  });

  it("keeps a spec with one open child", () => {
    const plan = planSplitSpecs({
      open: [spec(10), openIssue(12, { body: child(10) })],
      closed: [closedIssue(11, child(10))],
      drainedClosed: new Set(),
    });
    expect(plan.close).toEqual([]);
  });

  it("never closes a hand-written spec with no recorded children", () => {
    const plan = planSplitSpecs({ open: [spec(10)], closed: [closedIssue(11, "## Parent\n\n#10")], drainedClosed: new Set() });
    expect(plan.close).toEqual([]);
  });

  it("leaves a held spec, a claimed spec, a blocked spec and a non-spec alone", () => {
    const closed = [20, 30, 40, 50, 60].map((parent) => closedIssue(parent + 1, child(parent)));
    const plan = planSplitSpecs({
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

  it("keeps a spec an open issue names under ## Parent, though it is no recorded child", () => {
    const handAdded = openIssue(13, { body: "## Parent\n\n#10\n\nA slice a person added." });
    const plan = planSplitSpecs({ open: [spec(10), handAdded], closed: [closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([]);
  });

  it("leaves alone an open spec a person reopened with spec-drained still on", () => {
    const plan = planSplitSpecs({ open: [spec(10, ["spec", SPEC_DRAINED_LABEL])], closed: [closedIssue(11, child(10))], drainedClosed: new Set() });
    expect(plan.close).toEqual([]);
  });

  it("reopens a drained spec when a child is open", () => {
    const plan = planSplitSpecs({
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
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });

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
    await splitSpecPass({ tracker, log: () => {} });
    tracker.done = done;
    await splitSpecPass({ tracker, log: () => {} });

    const spec = await tracker.issue(10);
    expect(spec.state).toBe("closed");
    expect(spec.comments.filter((comment) => comment.body.includes("<!-- ralph:split-spec closed -->"))).toHaveLength(1);
  });

  it("closes nothing when the spec-drained label cannot be created", async () => {
    const tracker = seeded();
    tracker.ensureLabels = async (labels) => ({ created: [], missing: [...labels] });
    const lines: string[] = [];
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });
    expect((await tracker.issue(10)).state).toBe("open");
    expect(lines.some((line) => line.includes("could not create label"))).toBe(true);
  });

  it("does not close a spec assigned between planning and writing", async () => {
    const tracker = seeded();
    const live = tracker.live.bind(tracker);
    tracker.live = async (number) => (number === 10 ? { ...(await live(number)), assignees: ["acme-dev"] } : live(number));
    await splitSpecPass({ tracker, log: () => {} });
    expect((await tracker.issue(10)).state).toBe("open");
  });

  it("reads the closed census from the reader it is given", async () => {
    const tracker = seeded();
    tracker.closedIssues = async () => {
      throw new Error("the full read must not run");
    };
    const census = await seeded().closedIssues();
    await splitSpecPass({ tracker, log: () => {}, closedIssues: async () => census });
    expect((await tracker.issue(10)).state).toBe("closed");
  });

  it("does not close a spec when a child reopened between planning and writing", async () => {
    const tracker = seeded();
    const live = tracker.live.bind(tracker);
    // The census saw #11 closed; the re-read right before writing sees it open.
    tracker.live = async (number) => (number === 11 ? { ...(await live(number)), state: "open" } : live(number));
    const lines: string[] = [];
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });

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
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });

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
    await splitSpecPass({ tracker, log: () => {} });
    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(10)).labels).toContain(SPEC_DRAINED_LABEL);

    tracker.removeLabels = removeLabels;
    await splitSpecPass({ tracker, log: () => {} });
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
    await expect(splitSpecPass({ tracker, log: (line) => lines.push(line) })).resolves.toBeUndefined();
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
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });

    expect((await tracker.issue(10)).state).toBe("open");
    expect((await tracker.issue(40)).state).toBe("closed");
    expect(lines.some((line) => line.includes("failed to close #10"))).toBe(true);
  });
});
