// @vitest-environment node
/**
 * A project's kept runtime read: what is reused, what a write makes stale and
 * what the change stream may not join. The adapter's reads are settled by hand
 * and the clock is moved by hand, to pin the ordering.
 */
import { describe, expect, it, vi } from "vitest";

import type { RuntimeSnapshot } from "./contracts";
import { createRuntimeReads } from "./runtime-reads";

const REUSE_MS = 4_000;

/** One adapter read: the snapshot it answers, and the hands that settle it. */
interface Started {
  snapshot: RuntimeSnapshot;
  resolve(): void;
  reject(error: Error): void;
}

/**
 * The module over a scripted adapter. Like the real one, the adapter hands a
 * caller the read already on the wire; `shared: false` starts one per call.
 */
function world({ reuseMs = REUSE_MS, shared = true }: { reuseMs?: number; shared?: boolean } = {}) {
  const started: Started[] = [];
  const clock = { ms: 0 };
  let pending: Promise<RuntimeSnapshot> | null = null;
  const start = (): Promise<RuntimeSnapshot> =>
    new Promise<RuntimeSnapshot>((resolve, reject) => {
      const snapshot: RuntimeSnapshot = { roster: [], loops: [], reconciliation: { orphaned: [], prunable: [] } };
      started.push({ snapshot, resolve: () => resolve(snapshot), reject });
    });
  const read = vi.fn((): Promise<RuntimeSnapshot> => {
    if (!shared) return start();
    pending ??= start().finally(() => {
      pending = null;
    });
    return pending;
  });
  const invalidate = vi.fn();
  const reads = createRuntimeReads({ read, invalidate }, { reuseMs, now: () => clock.ms });
  /** Reads once and settles it, so a snapshot is kept. */
  const keepOne = async (): Promise<RuntimeSnapshot> => {
    const first = reads.read();
    started.at(-1)!.resolve();
    return first;
  };
  return { reads, read, invalidate, started, clock, keepOne };
}

/** Lets every settled promise reach its callers. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("read", () => {
  it("reuses the last read inside the window and reads anew after it", async () => {
    const { reads, started, clock, keepOne } = world();
    const kept = await keepOne();
    clock.ms = REUSE_MS - 1;
    expect(await reads.read()).toBe(kept);
    expect(started).toHaveLength(1);

    clock.ms = REUSE_MS;
    const next = reads.read();
    expect(started).toHaveLength(2);
    started[1]!.resolve();
    expect(await next).toBe(started[1]!.snapshot);
  });

  it("counts the window from when the read started, not from when it settled", async () => {
    const { reads, started, clock } = world();
    const first = reads.read();
    clock.ms = REUSE_MS - 1;
    started[0]!.resolve();
    await first;
    clock.ms = REUSE_MS;
    void reads.read();
    expect(started).toHaveLength(2);
  });

  it("joins a read already on the wire when nothing was written", async () => {
    const { reads, started } = world();
    const both = Promise.all([reads.read(), reads.read()]);
    started[0]!.resolve();
    expect(await both).toEqual([started[0]!.snapshot, started[0]!.snapshot]);
    expect(started).toHaveLength(1);
  });

  it("reads afresh each time with a window of 0", async () => {
    const { reads, started, keepOne } = world({ reuseMs: 0 });
    await keepOne();
    void reads.read();
    expect(started).toHaveLength(2);
  });

  it("does not keep a failed read, and hands its caller the failure", async () => {
    const { reads, started } = world();
    const failed = reads.read();
    started[0]!.reject(new Error("no loop state"));
    await expect(failed).rejects.toThrow("no loop state");
    const next = reads.read();
    expect(started).toHaveLength(2);
    started[1]!.resolve();
    expect(await next).toBe(started[1]!.snapshot);
  });

  it("does not let an older read that settles last replace a newer one", async () => {
    const { reads, started, clock } = world({ shared: false });
    const older = reads.read();
    clock.ms = 10;
    const newer = reads.read();
    started[1]!.resolve();
    await newer;
    started[0]!.resolve();
    await older;
    expect(await reads.read()).toBe(started[1]!.snapshot);
    expect(started).toHaveLength(2);
  });
});

describe("forget", () => {
  it("drops the kept read and the adapter's open-issue list", async () => {
    const { reads, started, invalidate, keepOne } = world();
    await keepOne();
    expect(invalidate).not.toHaveBeenCalled();
    reads.forget();
    expect(invalidate).toHaveBeenCalledTimes(1);
    void reads.read();
    expect(started).toHaveLength(2);
  });

  it("works over an adapter that caches nothing", () => {
    const reads = createRuntimeReads({ read: () => new Promise(() => {}) }, { reuseMs: REUSE_MS });
    expect(() => reads.forget()).not.toThrow();
  });

  it("does not keep a read that was out during the write", async () => {
    const { reads, started } = world();
    const during = reads.read();
    reads.forget();
    started[0]!.resolve();
    // Its own caller asked before the write, so it still gets the answer.
    expect(await during).toBe(started[0]!.snapshot);
    void reads.read();
    expect(started).toHaveLength(2);
  });

  it.each(["resolve", "reject"] as const)("a caller after the write waits out the earlier read (%s) and reads once more", async (how) => {
    const { reads, started } = world();
    const before = reads.read();
    before.catch(() => undefined);
    reads.forget();
    const after = reads.read();
    expect(started).toHaveLength(1);
    started[0]![how](new Error("the earlier read failed"));
    await settle();
    expect(started).toHaveLength(2);
    started[1]!.resolve();
    expect(await after).toBe(started[1]!.snapshot);
    // The second read began after the write, so it is the one kept.
    expect(await reads.read()).toBe(started[1]!.snapshot);
    expect(started).toHaveLength(2);
  });

  it("ends when the adapter keeps handing back the same promise, and never keeps it", async () => {
    const snapshot: RuntimeSnapshot = { roster: [], loops: [], reconciliation: { orphaned: [], prunable: [] } };
    const same = Promise.resolve(snapshot);
    const read = vi.fn(() => same);
    const reads = createRuntimeReads({ read }, { reuseMs: REUSE_MS, now: () => 0 });
    await reads.read();
    reads.forget();
    expect(await reads.read()).toBe(snapshot);
    // The first read, the joined one, and the single retry.
    expect(read).toHaveBeenCalledTimes(3);
    expect(await reads.readAfterChange()).toBe(snapshot);
    expect(read).toHaveBeenCalledTimes(5);
  });
});

describe("readAfterChange", () => {
  it("reads afresh inside the window, and its result is the one reused", async () => {
    const { reads, started, keepOne } = world();
    await keepOne();
    const changed = reads.readAfterChange();
    expect(started).toHaveLength(2);
    started[1]!.resolve();
    expect(await changed).toBe(started[1]!.snapshot);
    expect(await reads.read()).toBe(started[1]!.snapshot);
    expect(started).toHaveLength(2);
  });

  it.each(["resolve", "reject"] as const)("waits out a read already on its way (%s) rather than join it", async (how) => {
    const { reads, read, started } = world();
    const earlier = reads.read();
    earlier.catch(() => undefined);
    const changed = reads.readAfterChange();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    started[0]![how](new Error("the earlier read failed"));
    await settle();
    expect(started).toHaveLength(2);
    started[1]!.resolve();
    expect(await changed).toBe(started[1]!.snapshot);
  });
});
