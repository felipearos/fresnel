import { describe, expect, it } from "vitest";

import { createFakeTracker } from "../tracker/fake";
import type { IssueComment } from "./triage-marker";
import { opMarker } from "./body";
import { NEEDS_TRIAGE_LABEL, planRequeues, requeueBlockedPass } from "./requeue-blocked";
import { formatTriageMarker, requeueOpId, triageBodyHash, triageGaveUp } from "./triage-marker";

// A triager not named `tria`: the label is derived from the loop's name.
const TRIAGER = "tessa";
const BLOCKED = `${TRIAGER}-blocked`;
const REF = "example-org/acme-api#15";
const OTHER = "example-org/acme-web#3";

const gaveUp = (blockers: string[] = [REF], attempt = 2): IssueComment => ({
  body: `Gave up: waits on another repository.\n\n${formatTriageMarker(
    { attempt, outcome: "gave-up", body: triageBodyHash("a body") },
    { loop: TRIAGER, unit: 7, op: `release-${attempt}`, labels: [BLOCKED], blockers },
  )}`,
});

const requeued = (ticket: number, blockers: string[] = [REF]): IssueComment => ({
  body: `Re-queued for triage.\n\n${opMarker(requeueOpId(ticket, blockers))}`,
});

const seeded = (
  comments: IssueComment[],
  foreign: Record<string, "open" | "closed"> = { [REF]: "closed" },
  labels: string[] = [BLOCKED],
) => {
  const lines: string[] = [];
  const tracker = createFakeTracker({
    labels: [BLOCKED],
    issues: [{ number: 7, labels, comments }],
    foreignIssues: Object.fromEntries(Object.entries(foreign).map(([key, state]) => [key, { state }])),
  });
  return { tracker, lines, log: (line: string) => void lines.push(line) };
};

describe("planRequeues", () => {
  it("takes a ticket whose newest marker names blockers", () => {
    const plan = planRequeues([{ number: 7, comments: [gaveUp()] }]);
    expect(plan.candidates).toEqual([
      expect.objectContaining({ number: 7, blockers: [REF], refs: [{ repo: "example-org/acme-api", number: 15 }], finish: false }),
    ]);
  });

  it("ignores a ticket whose newest marker names none, which a person re-queues", () => {
    expect(planRequeues([{ number: 7, comments: [gaveUp([])] }]).candidates).toEqual([]);
    expect(planRequeues([{ number: 7, comments: [{ body: "no marker" }] }]).candidates).toEqual([]);
  });

  it("finishes, without a comment, a ticket whose re-queue comment follows the marker", () => {
    const plan = planRequeues([{ number: 7, comments: [gaveUp(), requeued(7)] }]);
    expect(plan.candidates).toEqual([expect.objectContaining({ number: 7, finish: true })]);
  });

  it("leaves a ticket given up on again after a re-queue to a person", () => {
    const plan = planRequeues([{ number: 7, comments: [gaveUp(), requeued(7), gaveUp([REF], 3)] }]);
    expect(plan.candidates).toEqual([]);
    expect(plan.skipped).toEqual([{ number: 7, reason: expect.stringContaining("a person decides") }]);
  });
});

describe("requeueBlockedPass", () => {
  it("re-queues a ticket whose blocker closed: comment naming it, block off, needs-triage on", async () => {
    const { tracker, log } = seeded([gaveUp()]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });

    expect(tracker.writes).toEqual([
      expect.stringMatching(/^comment 7/),
      `label+ 7 ${NEEDS_TRIAGE_LABEL}`,
      `label- 7 ${BLOCKED}`,
    ]);
    const comments = await tracker.comments(7);
    const posted = comments[comments.length - 1]!.body;
    expect(posted.split("\n")[0]).toMatch(/^Re-queued for triage: .*example-org\/acme-api#15/);
    expect(posted).toContain(opMarker(requeueOpId(7, [REF])));
    expect((await tracker.live(7)).labels).toEqual([NEEDS_TRIAGE_LABEL]);
  });

  it("writes nothing when run again after a full re-queue", async () => {
    const { tracker, log } = seeded([gaveUp()]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    const before = tracker.writes.length;
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.writes.length).toBe(before);
  });

  it("completes the labels after a crash between writes, with no second comment", async () => {
    const { tracker, log } = seeded([gaveUp(), requeued(7)]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.writes).toEqual([`label+ 7 ${NEEDS_TRIAGE_LABEL}`, `label- 7 ${BLOCKED}`]);
  });

  it("lifts only the block after a crash between the two label writes", async () => {
    // needs-triage went on first, so the block is still there to list the ticket by.
    const { tracker, log } = seeded([gaveUp(), requeued(7)], { [REF]: "closed" }, [BLOCKED, NEEDS_TRIAGE_LABEL]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.writes).toEqual([`label- 7 ${BLOCKED}`]);
  });

  it("keeps a ticket the triager blocked again after its re-queue blocked", async () => {
    // tracker.ts blocked writes a `blocked:` comment and no triage marker; the
    // re-queue comment is no longer the newest, so this is not a crash to finish.
    const blockedAgain = { body: "blocked: a review stage failed on every route" };
    const { tracker, lines, log } = seeded([gaveUp(), requeued(7), blockedAgain]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.writes).toEqual([]);
    expect(lines.join("\n")).toContain("blocked again after its re-queue");
  });

  it("never loses a ticket when the block removal fails: the next pass finishes it", async () => {
    const { tracker, log } = seeded([gaveUp()]);
    tracker.failNext("removeLabels", new Error("HTTP 502"));
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect((await tracker.live(7)).labels).toEqual([BLOCKED, NEEDS_TRIAGE_LABEL]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect((await tracker.live(7)).labels).toEqual([NEEDS_TRIAGE_LABEL]);
    expect(tracker.writes.filter((write) => write.startsWith("comment"))).toHaveLength(1);
  });

  it.each([
    ["still open", { [REF]: "closed", [OTHER]: "open" } as Record<string, "open" | "closed">],
    ["unreadable", { [REF]: "closed" } as Record<string, "open" | "closed">],
  ])("leaves a ticket alone when one blocker is %s", async (_name, foreign) => {
    const { tracker, lines, log } = seeded([gaveUp([REF, OTHER])], foreign);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.writes).toEqual([]);
    expect(lines.join("\n")).toContain("left #7 blocked");
  });

  it("reads every candidate's blockers in one batched request", async () => {
    const { tracker, log } = seeded([gaveUp()]);
    tracker.put({ number: 8, labels: [BLOCKED], comments: [gaveUp([REF, OTHER])] });
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    expect(tracker.foreignReads()).toBe(1);
  });

  it.each(["withLabel", "comments", "foreignIssueStates", "live", "comment", "removeLabels", "addLabels"] as const)(
    "logs a failing %s and does not throw",
    async (op) => {
      const { tracker, lines, log } = seeded([gaveUp()]);
      tracker.failNext(op, new Error(`${op} exploded`));
      await expect(requeueBlockedPass({ tracker, triager: TRIAGER, log })).resolves.toBeUndefined();
      expect(lines.join("\n")).toContain(`${op} exploded`);
    },
  );

  it("does not throw when the log itself throws", async () => {
    const { tracker } = seeded([gaveUp()]);
    tracker.failNext("withLabel", new Error("down"));
    await expect(
      requeueBlockedPass({
        tracker,
        triager: TRIAGER,
        log: () => {
          throw new Error("log down");
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("skips on a tracker that reads no cross-repo issues", async () => {
    const lines: string[] = [];
    const tracker = createFakeTracker({ kind: "linear", key: "AND", issues: [{ number: 7, labels: [BLOCKED], comments: [gaveUp()] }] });
    await requeueBlockedPass({ tracker, triager: TRIAGER, log: (line) => void lines.push(line) });
    expect(tracker.writes).toEqual([]);
    expect(lines.join("\n")).toContain("pass skipped");
  });
});

describe("the triager's intake after a re-queue", () => {
  it("offers a ticket whose newest marker was an attempt=2 gave-up once a re-queue follows it", () => {
    expect(triageGaveUp([gaveUp()])).toBe(true);
    expect(triageGaveUp([gaveUp(), requeued(7)])).toBe(false);
    // The next plan is attempt 3; giving up again stops it once more.
    expect(triageGaveUp([gaveUp(), requeued(7), gaveUp([REF], 3)])).toBe(true);
  });

  it("leaves the re-queued ticket with what the intake reads: needs-triage, and no give-up standing", async () => {
    const { tracker, log } = seeded([gaveUp()]);
    await requeueBlockedPass({ tracker, triager: TRIAGER, log });
    const issue = tracker.issues.get(7)!;
    expect(issue.labels).toContain(NEEDS_TRIAGE_LABEL);
    expect(triageGaveUp(issue.comments)).toBe(false);
  });
});
