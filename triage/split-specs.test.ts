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

  it("falls back to a Split from line", () => {
    expect(splitParentOf("Some text\nSplit from #77.\n")).toBe(77);
    expect(splitParentOf("split from #78")).toBe(78);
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

  it("does not close a spec when a child reopened between planning and writing", async () => {
    const tracker = seeded();
    const live = tracker.live.bind(tracker);
    // The census saw #11 closed; the re-read right before writing sees it open.
    tracker.live = async (number) => (number === 11 ? { ...(await live(number)), state: "open" } : live(number));
    const lines: string[] = [];
    await splitSpecPass({ tracker, log: (line) => lines.push(line) });

    expect((await tracker.issue(10)).state).toBe("open");
    expect(tracker.writes.filter((write) => write.includes(" 10"))).toEqual([]);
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
