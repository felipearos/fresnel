// @vitest-environment node
/**
 * When `ci/pr-wait.ts` changes from waiting on CI to waiting on the merge: only
 * when the commit the session pushed is the one in the queue, never on a stale
 * read of the previous head (#291). The reader is injected.
 */
import { describe, expect, it } from "vitest";

import { wait, type Options, type PrSnapshot, type Read } from "./pr-wait";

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
    const result = await wait(
      options({ head: "new" }),
      sequence([
        snapshot({ head: "new", labels: ["queued"] }),
        snapshot({ head: "new", state: "MERGED", mergedAt: "2026-12-11T00:00:00Z" }),
      ]),
    );
    expect(result.outcome).toBe("merged");
    expect(result.mode).toBe("merge");
  });
});
