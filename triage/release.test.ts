import { describe, expect, it } from "vitest";

import { FakeThrottle, createFakeTracker, type FakeIssue, type FakeTracker, type FakeTrackerOptions } from "../tracker/fake";
import type { GhCall } from "../tracker/command";
import { createTracker } from "../tracker/index";
import { TrackerUnavailableError } from "../tracker/types";
import type { TriagePlan } from "./plan";
import { releaseUnit, type ReleaseUnitOptions } from "./release";

const UNIT = 12;
const LOOP = "tessa";
const WIP = "tessa-wip";
const MATE = 13;
const OTHERS_MATE = 14;

const PLAN: TriagePlan = { unit: UNIT, loop: LOOP, attempt: 2, outcome: "routed", ops: [] };

/** Written out in full, hash included: a comment built by the code under test would agree with any change to it. */
const NULL_LEAD_COMMENT =
  "<!-- ralph:triage attempt=2 outcome=routed body=fa8242e99f48 loop=tessa unit=12 op=release-2 labels=spec,ready-for-agent -->\n" +
  "<!-- ralph:triage-op id=release-2 -->";

const SHAPES: [string, FakeTrackerOptions, (n: number) => string][] = [
  ["GitHub", {}, (n) => `#${n}`],
  ["Linear", { kind: "linear", key: "ACME" }, (n) => `ACME-${n}`],
];

function trackerOf(shape: FakeTrackerOptions, unit: Partial<FakeIssue> = {}): FakeTracker {
  return createFakeTracker({
    ...shape,
    issues: [
      { number: UNIT, body: "the body", labels: ["spec", "ready-for-agent", WIP], ...unit },
      { number: MATE, labels: ["spec", WIP] },
      { number: OTHERS_MATE, labels: ["spec", "rafa-wip"] },
    ],
  });
}

function optionsOf(tracker: FakeTracker, overrides: Partial<ReleaseUnitOptions> = {}) {
  const released: number[] = [];
  const options: ReleaseUnitOptions = {
    mates: [MATE, OTHERS_MATE],
    lead: null,
    releaseLeases: (unit) => {
      released.push(unit);
      // Into the tracker's own list, so one list holds the order of all three steps.
      tracker.writes.push(`leases ${unit}`);
      return { ok: true, stderr: "" };
    },
    spacing: { ms: 0, sleep: async () => {}, owed: false },
    ...overrides,
  };
  return { options, released };
}

const labelsOf = (tracker: FakeTracker, number: number): string[] => tracker.issues.get(number)!.labels;
const commentsOf = (tracker: FakeTracker): string[] => tracker.issues.get(UNIT)!.comments.map((comment) => comment.body);

/** `issue(number)` throws `error` on its `nth` call for that ticket, and answers every other one. */
function failRead(tracker: FakeTracker, number: number, nth: number, error: Error): void {
  const read = tracker.issue.bind(tracker);
  let calls = 0;
  tracker.issue = async (asked) => {
    if (asked === number && ++calls === nth) throw error;
    return read(asked);
  };
}

describe.each(SHAPES)("releaseUnit on a %s-shaped tracker", (_shape, shape, ref) => {
  it("takes this loop's claim off the unit and its mates, releases the leases once, then leaves the marker", async () => {
    const tracker = trackerOf(shape);
    const { options, released } = optionsOf(tracker);

    const result = await releaseUnit(tracker, PLAN, options);

    expect(result).toEqual({ writes: 3, skipped: 0, problems: [], marker: { state: "posted", body: "the body" } });
    expect(tracker.writes).toEqual([`label- ${UNIT} ${WIP}`, `label- ${MATE} ${WIP}`, `leases ${UNIT}`, `comment ${UNIT}`]);
    expect(released).toEqual([UNIT]);
    expect(labelsOf(tracker, UNIT)).toEqual(["spec", "ready-for-agent"]);
    expect(labelsOf(tracker, MATE)).toEqual(["spec"]);
    // Another loop's claim is never this release's to take.
    expect(labelsOf(tracker, OTHERS_MATE)).toEqual(["spec", "rafa-wip"]);
    expect(commentsOf(tracker)).toEqual([NULL_LEAD_COMMENT]);
  });

  it("writes nothing more when it is run again", async () => {
    const tracker = trackerOf(shape);
    await releaseUnit(tracker, PLAN, optionsOf(tracker).options);
    tracker.writes.length = 0;

    const again = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(again).toEqual({ writes: 0, skipped: 1, problems: [], marker: { state: "present" } });
    expect(tracker.writes).toEqual([`leases ${UNIT}`]);
    expect(commentsOf(tracker)).toHaveLength(1);
  });

  it("leaves a marker of its own beside another attempt's", async () => {
    const tracker = trackerOf(shape);
    await releaseUnit(tracker, { ...PLAN, attempt: 1 }, optionsOf(tracker).options);

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(result.marker.state).toBe("posted");
    expect(commentsOf(tracker)).toHaveLength(2);
  });

  it("handles the unit once when it is listed among its mates", async () => {
    const tracker = trackerOf(shape);
    // A removal that fails leaves the label on, so a second visit would show as a second problem.
    tracker.removeLabels = async () => {
      throw new Error("label gone");
    };

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker, { mates: [UNIT] }).options);

    expect(result.problems).toEqual([`could not remove ${WIP} from ${ref(UNIT)}: label gone`]);
  });

  it("counts a claim that is already gone as neither a write nor a problem", async () => {
    const tracker = trackerOf(shape, { labels: ["spec", "ready-for-agent"] });

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker, { mates: [] }).options);

    expect(result).toMatchObject({ writes: 1, problems: [] });
    expect(tracker.writes).toEqual([`leases ${UNIT}`, `comment ${UNIT}`]);
  });

  it("reports a claim label it could not remove, and does the rest", async () => {
    const tracker = trackerOf(shape);
    tracker.failNext("removeLabels", new Error("label gone"));

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(result).toMatchObject({ writes: 2, marker: { state: "posted" } });
    expect(result.problems).toEqual([`could not remove ${WIP} from ${ref(UNIT)}: label gone`]);
    expect(tracker.writes).toEqual([`label- ${MATE} ${WIP}`, `leases ${UNIT}`, `comment ${UNIT}`]);
  });

  it("reports a mate that does not exist, and does the rest", async () => {
    const tracker = trackerOf(shape);

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker, { mates: [99, MATE] }).options);

    expect(result.problems).toEqual([expect.stringContaining(`could not remove ${WIP} from ${ref(99)}: `)]);
    expect(tracker.writes).toEqual([`label- ${UNIT} ${WIP}`, `label- ${MATE} ${WIP}`, `leases ${UNIT}`, `comment ${UNIT}`]);
  });

  // A rerun finds the mates by their leases, which are gone by then.
  it.each([
    ["the unit", UNIT],
    ["a mate", MATE],
  ])("still takes the claim off %s when the read before it fails once", async (_name, number) => {
    const tracker = trackerOf(shape);
    failRead(tracker, number, 1, new Error("HTTP 502"));

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(result).toMatchObject({ problems: [], marker: { state: "posted" } });
    expect(labelsOf(tracker, number)).not.toContain(WIP);
  });

  it.each<[string, ReleaseUnitOptions["releaseLeases"], string]>([
    ["fails", () => ({ ok: false, stderr: "the lease store was locked\n" }), "the lease store was locked"],
    ["fails without saying why", () => ({ ok: false, stderr: "" }), "claim-lease.ts failed"],
    [
      "throws",
      () => {
        throw new Error("spawn bun ENOENT");
      },
      "spawn bun ENOENT",
    ],
  ])("reports a lease release that %s, and still leaves the marker", async (_name, releaseLeases, reason) => {
    const tracker = trackerOf(shape);

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker, { releaseLeases }).options);

    expect(result.problems).toEqual([`could not release the leases of ${ref(UNIT)}'s unit: ${reason}`]);
    expect(result.marker.state).toBe("posted");
    expect(commentsOf(tracker)).toEqual([NULL_LEAD_COMMENT]);
  });

  it.each([
    ["refused", new Error("boom")],
    ["throttled", new FakeThrottle({ kind: "secondary", retryAfterSeconds: 60 })],
  ])("hands back the error of a marker comment that was %s, after the labels and the leases", async (_name, error) => {
    const tracker = trackerOf(shape);
    tracker.failNext("comment", error);

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(result).toEqual({ writes: 2, skipped: 0, problems: [], marker: { state: "failed", error } });
    expect(tracker.writes).toEqual([`label- ${UNIT} ${WIP}`, `label- ${MATE} ${WIP}`, `leases ${UNIT}`]);
  });

  it("leaves no marker when the body cannot be read for the hash", async () => {
    const tracker = trackerOf(shape);
    const error = new Error("read timed out");
    failRead(tracker, UNIT, 2, error);

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker).options);

    expect(result).toEqual({ writes: 2, skipped: 0, problems: [], marker: { state: "failed", error } });
    expect(commentsOf(tracker)).toEqual([]);
  });

  it("records the body and the labels as they are when the marker is written", async () => {
    const tracker = trackerOf(shape, { body: "an older body", labels: ["spec", WIP] });
    const releaseLeases = () => {
      tracker.put({ ...tracker.issues.get(UNIT)!, body: "the body", labels: ["spec", "ready-for-agent"] });
      return { ok: true, stderr: "" };
    };

    const result = await releaseUnit(tracker, PLAN, optionsOf(tracker, { releaseLeases }).options);

    expect(result.marker).toEqual({ state: "posted", body: "the body" });
    expect(commentsOf(tracker)).toEqual([NULL_LEAD_COMMENT]);
  });
});

describe("releaseUnit: a tracker that is not connected", () => {
  const gone = new TrackerUnavailableError("no credential", "not-connected");

  it.each<[string, (tracker: FakeTracker) => void, string[]]>([
    ["the first read", (tracker) => tracker.failNext("issue", gone), []],
    ["the label removal", (tracker) => tracker.failNext("removeLabels", gone), []],
    [
      "the read before the marker",
      (tracker) => failRead(tracker, UNIT, 2, gone),
      [`label- ${UNIT} ${WIP}`, `label- ${MATE} ${WIP}`, `leases ${UNIT}`],
    ],
    [
      "the marker comment",
      (tracker) => tracker.failNext("comment", gone),
      [`label- ${UNIT} ${WIP}`, `label- ${MATE} ${WIP}`, `leases ${UNIT}`],
    ],
  ])("propagates at once from %s", async (_name, arrange, writes) => {
    const tracker = trackerOf({});
    arrange(tracker);

    await expect(releaseUnit(tracker, PLAN, optionsOf(tracker).options)).rejects.toBe(gone);
    expect(tracker.writes).toEqual(writes);
  });
});

describe("releaseUnit: the comment, byte for byte", () => {
  it.each<[string, Partial<TriagePlan>, string | null, string]>([
    ["with no lead", {}, null, NULL_LEAD_COMMENT],
    [
      "with a lead",
      {},
      "Triage: a sentence for a person.",
      "Triage: a sentence for a person.\n\n" +
        "<!-- ralph:triage attempt=2 outcome=routed body=fa8242e99f48 loop=tessa unit=12 op=release-2 labels=spec,ready-for-agent -->\n" +
        "<!-- ralph:triage-op id=release-2 -->",
    ],
    [
      "with blockers",
      { outcome: "gave-up", blockers: ["example-org/acme-api#15"] },
      null,
      "<!-- ralph:triage attempt=2 outcome=gave-up body=fa8242e99f48 loop=tessa unit=12 op=release-2 labels=spec,ready-for-agent blockers=example-org%2Facme-api%2315 -->\n" +
        "<!-- ralph:triage-op id=release-2 -->",
    ],
  ])("%s", async (_name, extra, lead, expected) => {
    const tracker = trackerOf({});

    await releaseUnit(tracker, { ...PLAN, ...extra }, optionsOf(tracker, { lead }).options);

    expect(commentsOf(tracker)).toEqual([expected]);
  });
});

describe("releaseUnit: the wait between writes", () => {
  /** The sleeps and the writes in one list, so a wait on the wrong side of a write shows. */
  async function timelineOf(owed: boolean, arrange: (tracker: FakeTracker) => void = () => {}): Promise<string[]> {
    const tracker = trackerOf({});
    arrange(tracker);
    const sleep = async (ms: number) => void tracker.writes.push(`sleep ${ms}`);
    await releaseUnit(tracker, PLAN, optionsOf(tracker, { spacing: { ms: 250, sleep, owed } }).options);
    return tracker.writes;
  }

  const AFTER_THE_FIRST = ["sleep 250", `label- ${MATE} ${WIP}`, `leases ${UNIT}`, "sleep 250", `comment ${UNIT}`];

  it("does not wait before the first write when none is owed", async () => {
    expect(await timelineOf(false)).toEqual([`label- ${UNIT} ${WIP}`, ...AFTER_THE_FIRST]);
  });

  it("waits before the first write too when one is owed", async () => {
    expect(await timelineOf(true)).toEqual(["sleep 250", `label- ${UNIT} ${WIP}`, ...AFTER_THE_FIRST]);
  });

  it("waits after an attempt that failed", async () => {
    const failed = (tracker: FakeTracker) => tracker.failNext("removeLabels", new Error("boom"));
    expect(await timelineOf(false, failed)).toEqual(AFTER_THE_FIRST);
  });
});

describe("releaseUnit over the GitHub adapter", () => {
  const REPO = "example-org/acme-app";

  /** A GitHub that keeps what is written, and the argv of every write. */
  function statefulGh() {
    const issues = new Map([
      [UNIT, { labels: ["spec", "ready-for-agent", WIP], comments: [] as { body: string; createdAt: string }[] }],
      [MATE, { labels: ["spec", WIP], comments: [] }],
    ]);
    const writes: string[][] = [];
    const gh: GhCall = async (args) => {
      const number = Number(args[2]);
      const issue = issues.get(number)!;
      if (args[1] === "view") {
        return JSON.stringify({
          number,
          title: "A ticket",
          body: "the body",
          state: "OPEN",
          labels: issue.labels.map((name) => ({ name })),
          assignees: [],
          author: { login: "your-github-login" },
          url: `https://github.com/${REPO}/issues/${number}`,
          closedAt: null,
          stateReason: null,
          comments: issue.comments,
        });
      }
      writes.push(args);
      const written = args.at(-1)!;
      if (args[1] === "edit") issue.labels = issue.labels.filter((label) => label !== written);
      else issue.comments.push({ body: written, createdAt: "2026-01-01T00:00:00Z" });
      return "";
    };
    return { gh, writes };
  }

  it("sends these commands, pinned to the repository, and none on a rerun", async () => {
    const { gh, writes } = statefulGh();
    const tracker = createTracker(
      { repo: REPO, owner: "your-github-login", tracker: { kind: "github" } },
      { projectId: "acme-app", github: { gh, read: gh } },
    );
    const options: ReleaseUnitOptions = {
      mates: [MATE],
      lead: null,
      releaseLeases: () => ({ ok: true, stderr: "" }),
      spacing: { ms: 0, sleep: async () => {}, owed: true },
    };

    expect(await releaseUnit(tracker, PLAN, options)).toMatchObject({ writes: 3, problems: [], marker: { state: "posted" } });
    expect(writes).toEqual([
      ["issue", "edit", "12", "--repo", REPO, "--remove-label", WIP],
      ["issue", "edit", "13", "--repo", REPO, "--remove-label", WIP],
      ["issue", "comment", "12", "--repo", REPO, "--body", NULL_LEAD_COMMENT],
    ]);

    writes.length = 0;
    expect(await releaseUnit(tracker, PLAN, options)).toEqual({ writes: 0, skipped: 1, problems: [], marker: { state: "present" } });
    expect(writes).toEqual([]);
  });
});
