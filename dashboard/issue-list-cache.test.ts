// @vitest-environment node
/**
 * The open-issue list cache: fresh within the TTL, stale-while-revalidate up
 * to `maxStaleMs`, a degraded read that keeps the last good list, drift that
 * reaches a caller, and an invalidate that never serves or stores the old
 * generation. Deferred loads are settled by hand to pin the ordering.
 */
import { describe, expect, it, vi } from "vitest";

import { createIssueListCache } from "./issue-list-cache";

const TTL = 20_000;
const MAX_STALE = 300_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const clock = { t: 1_000_000 };
  const cache = createIssueListCache<string[]>({ ttlMs: TTL, maxStaleMs: MAX_STALE, now: () => clock.t });
  return { clock, cache };
}

/** Lets settled promise handlers run. */
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve)).then(() => Promise.resolve());

async function settle() {
  for (let i = 0; i < 5; i += 1) await flush();
}

describe("createIssueListCache", () => {
  it("awaits one shared foreground load when the key has no value", async () => {
    const { cache } = setup();
    const d = deferred<string[] | null>();
    const load = vi.fn(() => d.promise);
    const a = cache.get("k", load);
    const b = cache.get("k", load);
    d.resolve(["one"]);
    await expect(a).resolves.toEqual(["one"]);
    await expect(b).resolves.toEqual(["one"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("serves a value younger than the TTL without loading", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["one"]);
    clock.t += TTL - 1;
    const load = vi.fn(async () => ["two"]);
    await expect(cache.get("k", load)).resolves.toEqual(["one"]);
    expect(load).not.toHaveBeenCalled();
  });

  it("keeps keys apart", async () => {
    const { cache } = setup();
    await cache.get("a", async () => ["a"]);
    await expect(cache.get("b", async () => ["b"])).resolves.toEqual(["b"]);
    await expect(cache.get("a", async () => ["x"])).resolves.toEqual(["a"]);
  });

  it("past the TTL, returns the stale value at once and refreshes it in one background load", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["old"]);
    clock.t += TTL;
    const d = deferred<string[] | null>();
    const load = vi.fn(() => d.promise);
    await expect(cache.get("k", load)).resolves.toEqual(["old"]);
    await expect(cache.get("k", load)).resolves.toEqual(["old"]);
    expect(load).toHaveBeenCalledTimes(1);
    d.resolve(["new"]);
    await settle();
    const after = vi.fn(async () => ["newer"]);
    await expect(cache.get("k", after)).resolves.toEqual(["new"]);
    expect(after).not.toHaveBeenCalled();
  });

  it("does not serve a value older than maxStaleMs: the caller awaits a shared load", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["old"]);
    clock.t += MAX_STALE + 1;
    const d = deferred<string[] | null>();
    const load = vi.fn(() => d.promise);
    const a = cache.get("k", load);
    const b = cache.get("k", load);
    d.resolve(["new"]);
    await expect(a).resolves.toEqual(["new"]);
    await expect(b).resolves.toEqual(["new"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("a degraded load keeps the previous value and waits a TTL before trying again", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["good"]);
    clock.t += TTL;
    const degraded = vi.fn(async () => null);
    await expect(cache.get("k", degraded)).resolves.toEqual(["good"]);
    await settle();
    expect(degraded).toHaveBeenCalledTimes(1);
    clock.t += TTL - 1;
    await expect(cache.get("k", degraded)).resolves.toEqual(["good"]);
    expect(degraded).toHaveBeenCalledTimes(1);
  });

  it("never serves a value past maxStaleMs, even within a TTL of a degraded attempt", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["good"]);
    // An outage: the last degraded attempt lands just inside maxStaleMs.
    clock.t += MAX_STALE - 10;
    await expect(cache.get("k", async () => null)).resolves.toEqual(["good"]);
    await settle();
    // Within a TTL of that attempt, but past maxStaleMs of the last good list.
    clock.t += 11;
    const load = vi.fn(async () => null);
    await expect(cache.get("k", load)).resolves.toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("a degraded foreground load returns the previous value while it is within maxStaleMs", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["good"]);
    cache.invalidate();
    clock.t += 1;
    await expect(cache.get("k", async () => null)).resolves.toEqual(["good"]);
  });

  it("a degraded load with no usable previous value returns null and keeps nothing", async () => {
    const { clock, cache } = setup();
    await expect(cache.get("k", async () => null)).resolves.toBeNull();
    const load = vi.fn(async () => ["one"]);
    await expect(cache.get("k", load)).resolves.toEqual(["one"]);
    expect(load).toHaveBeenCalledTimes(1);

    clock.t += MAX_STALE + 1;
    await expect(cache.get("k", async () => null)).resolves.toBeNull();
    const again = vi.fn(async () => ["two"]);
    await expect(cache.get("k", again)).resolves.toEqual(["two"]);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("a foreground rejection reaches the caller and keeps nothing", async () => {
    const { cache } = setup();
    await expect(cache.get("k", async () => Promise.reject(new Error("drift")))).rejects.toThrow("drift");
    const load = vi.fn(async () => ["one"]);
    await expect(cache.get("k", load)).resolves.toEqual(["one"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("a background rejection is handled and drops the value so the next caller sees the error", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["old"]);
    clock.t += TTL;
    const d = deferred<string[] | null>();
    await expect(cache.get("k", () => d.promise)).resolves.toEqual(["old"]);
    d.reject(new Error("drift"));
    await settle();
    await expect(cache.get("k", async () => Promise.reject(new Error("still drift")))).rejects.toThrow("still drift");
  });

  it("a load that throws synchronously rejects and clears its in-flight slot", async () => {
    const { cache } = setup();
    const thrower = () => {
      throw new Error("sync");
    };
    await expect(cache.get("k", thrower)).rejects.toThrow("sync");
    const load = vi.fn(async () => ["one"]);
    await expect(cache.get("k", load)).resolves.toEqual(["one"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("after invalidate, a fresh value is not served: the next get loads in the foreground", async () => {
    const { cache } = setup();
    await cache.get("k", async () => ["old"]);
    cache.invalidate();
    const load = vi.fn(async () => ["new"]);
    await expect(cache.get("k", load)).resolves.toEqual(["new"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("after invalidate, a stale value is not served while revalidating", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["old"]);
    clock.t += TTL;
    cache.invalidate();
    const d = deferred<string[] | null>();
    const got = cache.get("k", () => d.promise);
    d.resolve(["new"]);
    await expect(got).resolves.toEqual(["new"]);
  });

  it("after invalidate, a get does not join the earlier load and the earlier load is not stored", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["old"]);
    clock.t += TTL;
    const before = deferred<string[] | null>();
    await expect(cache.get("k", () => before.promise)).resolves.toEqual(["old"]);
    cache.invalidate();
    const after = deferred<string[] | null>();
    const afterLoad = vi.fn(() => after.promise);
    const got = cache.get("k", afterLoad);
    expect(afterLoad).toHaveBeenCalledTimes(1);
    after.resolve(["after"]);
    await expect(got).resolves.toEqual(["after"]);
    before.resolve(["before"]);
    await settle();
    const next = vi.fn(async () => ["next"]);
    await expect(cache.get("k", next)).resolves.toEqual(["after"]);
    expect(next).not.toHaveBeenCalled();
  });

  it("an earlier load settling after invalidate is not stored even when no later load ran", async () => {
    const { cache } = setup();
    const before = deferred<string[] | null>();
    const first = cache.get("k", () => before.promise);
    cache.invalidate();
    before.resolve(["before"]);
    await expect(first).resolves.toEqual(["before"]);
    const load = vi.fn(async () => ["fresh"]);
    await expect(cache.get("k", load)).resolves.toEqual(["fresh"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("after invalidate, a degraded load falls back to the pre-invalidate value and waits a TTL", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["good"]);
    clock.t += 5_000;
    cache.invalidate();
    const degraded = vi.fn(async () => null);
    await expect(cache.get("k", degraded)).resolves.toEqual(["good"]);
    clock.t += TTL - 1;
    await expect(cache.get("k", degraded)).resolves.toEqual(["good"]);
    expect(degraded).toHaveBeenCalledTimes(1);
  });

  it("says a kept value is failing after a degraded refresh, and stops once a load works", async () => {
    const { clock, cache } = setup();
    await cache.get("k", async () => ["good"]);
    expect(cache.failing("k")).toBe(false);
    clock.t += TTL;
    await cache.get("k", async () => null);
    await settle();
    expect(cache.failing("k")).toBe(true);
    expect(cache.failing("other")).toBe(false);
    clock.t += TTL;
    await cache.get("k", async () => ["better"]);
    await settle();
    expect(cache.failing("k")).toBe(false);
  });

  it("invalidate(key) reloads that key only", async () => {
    const { cache } = setup();
    await cache.get("a", async () => ["a1"]);
    await cache.get("b", async () => ["b1"]);
    cache.invalidate("a");
    const loadA = vi.fn(async () => ["a2"]);
    const loadB = vi.fn(async () => ["b2"]);
    await expect(cache.get("a", loadA)).resolves.toEqual(["a2"]);
    await expect(cache.get("b", loadB)).resolves.toEqual(["b1"]);
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadB).not.toHaveBeenCalled();
  });

  it("invalidate(key) does not store a load of that key already on the wire", async () => {
    const { cache } = setup();
    const d = deferred<string[] | null>();
    const early = cache.get("k", () => d.promise);
    cache.invalidate("k");
    await expect(cache.get("k", async () => ["late"])).resolves.toEqual(["late"]);
    d.resolve(["early"]);
    await expect(early).resolves.toEqual(["early"]);
    await expect(cache.get("k", async () => ["never"])).resolves.toEqual(["late"]);
  });

  describe("with limits for one get", () => {
    const LONGER = { ttlMs: 4 * TTL, maxStaleMs: 2 * MAX_STALE };

    it("serves a value by that get's TTL, and by the cache's own on a get without limits", async () => {
      const { clock, cache } = setup();
      await cache.get("k", async () => ["old"]);
      clock.t += LONGER.ttlMs - 1;
      const load = vi.fn(async () => ["new"]);
      await expect(cache.get("k", load, LONGER)).resolves.toEqual(["old"]);
      expect(load).not.toHaveBeenCalled();
      // The same value at the same moment, past the cache's own TTL.
      await expect(cache.get("k", load)).resolves.toEqual(["old"]);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it("refreshes a value past that get's TTL", async () => {
      const { clock, cache } = setup();
      await cache.get("k", async () => ["old"]);
      clock.t += LONGER.ttlMs;
      const load = vi.fn(async () => ["new"]);
      await expect(cache.get("k", load, LONGER)).resolves.toEqual(["old"]);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it("keeps the last good value through a degraded load up to that get's max stale", async () => {
      const { clock, cache } = setup();
      await cache.get("k", async () => ["good"]);
      clock.t += LONGER.maxStaleMs;
      await expect(cache.get("k", async () => null, LONGER)).resolves.toEqual(["good"]);
      // Settled under the same limits: the degraded load did not drop it.
      await settle();
      expect(cache.failing("k")).toBe(true);
      clock.t += 1;
      await expect(cache.get("k", async () => null, LONGER)).resolves.toBeNull();
    });

    it("does not serve a value past the cache's own max stale on a get without limits", async () => {
      const { clock, cache } = setup();
      await cache.get("k", async () => ["good"]);
      clock.t += MAX_STALE + 1;
      await expect(cache.get("k", async () => ["never"], { ...LONGER, ttlMs: 2 * MAX_STALE })).resolves.toEqual(["good"]);
      await expect(cache.get("k", async () => null)).resolves.toBeNull();
    });

    it("tries a degraded load again after retryMs, and a good one only after ttlMs", async () => {
      const { clock, cache } = setup();
      const limits = { ...LONGER, retryMs: 5_000 };
      await cache.get("k", async () => ["good"], limits);
      clock.t += limits.ttlMs;
      const degraded = vi.fn(async () => null);
      await cache.get("k", degraded, limits);
      await settle();
      clock.t += limits.retryMs - 1;
      await expect(cache.get("k", degraded, limits)).resolves.toEqual(["good"]);
      expect(degraded).toHaveBeenCalledTimes(1);
      clock.t += 1;
      const better = vi.fn(async () => ["better"]);
      await expect(cache.get("k", better, limits)).resolves.toEqual(["good"]);
      expect(better).toHaveBeenCalledTimes(1);
      await settle();
      // Working again: back to the TTL.
      clock.t += limits.ttlMs - 1;
      await expect(cache.get("k", better, limits)).resolves.toEqual(["better"]);
      expect(better).toHaveBeenCalledTimes(1);
    });
  });
});
