// @vitest-environment node
/**
 * When `ci/pr-wait.ts` changes from waiting on CI to waiting on the merge: only
 * when the commit the session pushed is the one in the queue, never on a stale
 * read of the previous head (#291), nor on a queue signal the previous head
 * left on the pushed one (#423). The reader is injected.
 */
import { describe, expect, it } from "vitest";

import { readSnapshot, wait, type Gh, type Options, type PrSnapshot, type Read } from "./pr-wait";

const snapshot = (over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  state: "OPEN",
  mergedAt: null,
  labels: [],
  head: "abc",
  checks: [],
  ...over,
});

const options = (over: Partial<Options> = {}): Options => ({
  pr: "7",
  mode: "ci",
  repo: null,
  head: null,
  required: [],
  ciTimeoutSeconds: 60,
  queueTimeoutSeconds: 60,
  intervalSeconds: 0,
  gracePolls: 2,
  labels: { queued: "queued", dequeued: "dequeued" },
  ...over,
});

/** A reader that answers from a list, repeating the last answer forever. */
const sequence = (reads: PrSnapshot[]): ((pr: string, repo: string | null) => Read) => {
  let i = 0;
  return () => {
    const next = reads[Math.min(i, reads.length - 1)]!;
    i += 1;
    return { ok: true, snapshot: next };
  };
};

describe("changing mode on a queued read", () => {
  it("does not take the previous head's place in the queue for the pushed commit's", async () => {
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "old", labels: ["queued"] }),
        snapshot({ head: "new", checks: [{ name: "Vercel", state: "pass", url: null }] }),
      ]),
    );
    expect(result.outcome).toBe("green");
    expect(result.mode).toBe("ci");
  });

  it("ends head-mismatch when a stale queued head never catches up", async () => {
    const result = await wait(options({ head: "new" }), sequence([snapshot({ head: "old", labels: ["queued"] })]));
    expect(result.outcome).toBe("head-mismatch");
    expect(result.mode).toBe("ci");
  });

  it("follows the queue when it updates the branch after the pushed commit was seen", async () => {
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", checks: [{ name: "Vercel", state: "pending", url: null }] }),
        snapshot({ head: "queue-update", labels: ["queued"] }),
        snapshot({ head: "queue-update", state: "MERGED", mergedAt: "2026-12-11T00:00:00Z" }),
      ]),
    );
    expect(result.outcome).toBe("merged");
    expect(result.mode).toBe("merge");
  });

  it("still waits for the merge once the pushed commit itself is queued", async () => {
    // Held for the grace polls (2), the queued signal is real, not left over.
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", labels: ["queued"] }),
        snapshot({ head: "new", labels: ["queued"] }),
        snapshot({ head: "new", state: "MERGED", mergedAt: "2026-12-11T00:00:00Z" }),
      ]),
    );
    expect(result.outcome).toBe("merged");
    expect(result.mode).toBe("merge");
  });
});

describe("a queue signal left over from the previous head (#423)", () => {
  const pending = [{ name: "Vercel", state: "pending" as const, url: null }];
  const passed = [{ name: "Vercel", state: "pass" as const, url: null }];

  it("mergify: a `queued` label lingering on the pushed head for a poll does not skip its CI", async () => {
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", labels: ["queued"], checks: pending }),
        snapshot({ head: "new", checks: passed }),
      ]),
    );
    expect(result.outcome).toBe("green");
    expect(result.mode).toBe("ci");
  });

  it("github-queue: a stale inQueue read with the pushed head does not skip its CI", async () => {
    const result = await wait(
      options({ head: "new", method: "github-queue" }),
      sequence([
        snapshot({ head: "new", inQueue: true, checks: pending }),
        snapshot({ head: "new", inQueue: false, checks: passed }),
      ]),
    );
    expect(result.outcome).toBe("green");
    expect(result.mode).toBe("ci");
  });

  it("a real dequeue of the pushed commit is still dequeued", async () => {
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", checks: pending }),
        snapshot({ head: "new", labels: ["queued"], checks: passed }),
        snapshot({ head: "new", checks: passed }),
      ]),
    );
    expect(result.outcome).toBe("dequeued");
    expect(result.mode).toBe("merge");
  });

  it("a queued signal on the pushed head that holds for the grace polls switches to the merge wait", async () => {
    const result = await wait(
      options({ head: "new", gracePolls: 3 }),
      sequence([
        snapshot({ head: "new", labels: ["queued"], checks: pending }),
        snapshot({ head: "new", labels: ["queued"], checks: pending }),
        snapshot({ head: "new", labels: ["queued"], checks: pending }),
        snapshot({ head: "new", state: "MERGED", mergedAt: "2026-12-11T00:00:00Z" }),
      ]),
    );
    expect(result.outcome).toBe("merged");
    expect(result.mode).toBe("merge");
    // Two unconfirmed reads judged as CI, then the merge poll that switched.
    expect(result.polls).toBe(3);
  });

  it("a pushed head already queued with green checks waits for the merge, not a green CI verdict", async () => {
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", labels: ["queued"], checks: passed }),
        snapshot({ head: "new", labels: ["queued"], checks: passed }),
        snapshot({ head: "new", state: "MERGED", mergedAt: "2026-12-11T00:00:00Z" }),
      ]),
    );
    expect(result.outcome).toBe("merged");
    expect(result.mode).toBe("merge");
  });

  it("github-queue: an unread queue is not taken for a read that showed the pushed head out of the queue", async () => {
    const result = await wait(
      options({ head: "new", method: "github-queue" }),
      sequence([
        snapshot({ head: "new", inQueue: false, queueUnread: "merge queue read: HTTP 502", checks: pending }),
        snapshot({ head: "new", inQueue: true, checks: pending }),
        snapshot({ head: "new", inQueue: false, checks: passed }),
      ]),
    );
    expect(result.outcome).toBe("green");
    expect(result.mode).toBe("ci");
  });

  it("github-queue: a pending auto-merge request that survived the push does not switch the CI wait", async () => {
    // The real reader over a fake gh: the queue says not in it, with auto-merge on.
    const gh: Gh = (args) => {
      const joined = args.join(" ");
      if (joined.startsWith("api graphql")) {
        const pull = { isInMergeQueue: false, autoMergeRequest: { enabledAt: "2026-12-11T00:00:00Z" } };
        return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: pull } } }), stderr: "" };
      }
      const check = { __typename: "CheckRun", name: "Vercel", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null };
      const view = { state: "OPEN", mergedAt: null, labels: [], headRefOid: "new", statusCheckRollup: [check] };
      return { status: 0, stdout: JSON.stringify(view), stderr: "" };
    };
    const result = await wait(
      options({ head: "new", method: "github-queue", required: ["Vercel"] }),
      (pr, repo, _gh, method, mode) => readSnapshot(pr, repo, gh, method, mode),
    );
    // Its CI was judged, never the queue.
    expect(result.outcome).toBe("green");
    expect(result.mode).toBe("ci");
  });
});
