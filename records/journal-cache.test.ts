// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_VERSION,
  LOCK_POLL_MS,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  journalCachePath,
  readJournalCache,
  removeLockIf,
  withJournalCache,
  writeJournalCache,
  type CacheIo,
} from "./journal-cache";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const cachePath = () => {
  const root = mkdtempSync(join(tmpdir(), "journal-cache-")); roots.push(root);
  return journalCachePath(join(root, ".git"), "origin/main", "journal");
};
const COMMIT = "a".repeat(40);
const ENTRIES = [{ name: "20261201T100000Z-1-a.md", body: "one" }, { name: "20261201T110000Z-2-b.md", body: "two", loop: "remo" }];
// A clock that only moves when the reader sleeps: no test really waits.
const fakeIo = (onSleep: (slept: number) => void = () => {}) => {
  let now = Date.now(); let slept = 0;
  const io: CacheIo = { now: () => now, sleep: (ms) => { now += ms; slept += 1; onSleep(slept); } };
  return { io, sleeps: () => slept };
};
const holdLock = (path: string) => {
  const lock = path.replace(/\.json$/, ".lock");
  mkdirSync(join(lock, ".."), { recursive: true }); writeFileSync(lock, ""); return lock;
};

describe("journal cache", () => {
  it("writes a complete read once and serves it at the same commit only", () => {
    const path = cachePath();
    const read = vi.fn(() => ({ entries: ENTRIES, complete: true }));
    expect(withJournalCache(path, COMMIT, read)).toEqual(ENTRIES);
    expect(withJournalCache(path, COMMIT, read)).toEqual(ENTRIES);
    expect(read).toHaveBeenCalledTimes(1);
    expect(readJournalCache(path, "b".repeat(40))).toBeNull();
    expect(existsSync(path.replace(/\.json$/, ".lock"))).toBe(false);
  });

  it("does not cache an incomplete read, but caches an empty journal", () => {
    const path = cachePath();
    expect(withJournalCache(path, COMMIT, () => ({ entries: ENTRIES, complete: false }))).toEqual(ENTRIES);
    expect(existsSync(path)).toBe(false);
    const empty = cachePath();
    expect(withJournalCache(empty, COMMIT, () => ({ entries: [], complete: true }))).toEqual([]);
    expect(readJournalCache(empty, COMMIT)).toEqual([]);
  });

  it("reads at once when the holder lets go without writing", () => {
    const path = cachePath(); const lock = holdLock(path);
    const { io, sleeps } = fakeIo((slept) => { if (slept === 2) unlinkSync(lock); });
    const read = vi.fn(() => ({ entries: ENTRIES, complete: true }));
    expect(withJournalCache(path, COMMIT, read, io)).toEqual(ENTRIES);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sleeps()).toBe(2);
    expect(readJournalCache(path, COMMIT)).toEqual(ENTRIES);
    expect(existsSync(lock)).toBe(false);
  });

  it("reads a malformed file as a miss", () => {
    const path = cachePath();
    writeJournalCache(path, COMMIT, ENTRIES);
    for (const bad of ["{", "null", JSON.stringify({ version: CACHE_VERSION, commit: COMMIT, entries: [{ name: "x", body: 1 }] }), JSON.stringify({ version: CACHE_VERSION, commit: COMMIT, entries: [{ name: "x", body: "y", loop: 2 }] }), JSON.stringify({ version: CACHE_VERSION + 1, commit: COMMIT, entries: ENTRIES }), JSON.stringify({ commit: COMMIT, entries: ENTRIES })]) {
      writeFileSync(path, bad);
      expect(readJournalCache(path, COMMIT)).toBeNull();
    }
  });

  it("waits for a held fresh lock, then reads git itself without caching", () => {
    const path = cachePath(); holdLock(path);
    const { io, sleeps } = fakeIo();
    const read = vi.fn(() => ({ entries: ENTRIES, complete: true }));
    expect(withJournalCache(path, COMMIT, read, io)).toEqual(ENTRIES);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sleeps()).toBe(LOCK_WAIT_MS / LOCK_POLL_MS);
    // The holder still owns the cache; the degraded reader does not write it.
    expect(existsSync(path)).toBe(false);
  });

  it("takes the holder's cache when it appears during the wait", () => {
    const path = cachePath(); holdLock(path);
    const { io } = fakeIo((slept) => { if (slept === 3) writeJournalCache(path, COMMIT, ENTRIES); });
    const read = vi.fn(() => ({ entries: [], complete: true }));
    expect(withJournalCache(path, COMMIT, read, io)).toEqual(ENTRIES);
    expect(read).not.toHaveBeenCalled();
  });

  it("takes over a stale lock", () => {
    const path = cachePath(); const lock = holdLock(path);
    const old = (Date.now() - 2 * LOCK_STALE_MS) / 1000; utimesSync(lock, old, old);
    const { io, sleeps } = fakeIo();
    const read = vi.fn(() => ({ entries: ENTRIES, complete: true }));
    expect(withJournalCache(path, COMMIT, read, io)).toEqual(ENTRIES);
    expect(sleeps()).toBe(0);
    expect(readJournalCache(path, COMMIT)).toEqual(ENTRIES);
    expect(existsSync(lock)).toBe(false);
  });

  it("never deletes a fresh lock that replaced the stale one two readers saw", () => {
    const path = cachePath(); const lock = holdLock(path);
    const old = (Date.now() - 2 * LOCK_STALE_MS) / 1000; utimesSync(lock, old, old);
    const stale = (_body: string, mtimeMs: number) => Date.now() - mtimeMs > LOCK_STALE_MS;
    // Reader A removes the stale lock and takes its own; reader B, which
    // judged the same old lock stale, then tries to remove "it".
    expect(removeLockIf(lock, stale)).toBe("removed");
    writeFileSync(lock, "reader-a");
    expect(removeLockIf(lock, stale)).toBe("kept");
    expect(readFileSync(lock, "utf8")).toBe("reader-a");
    expect(readdirSync(join(lock, "..")).filter((name) => name.endsWith(".aside"))).toEqual([]);
  });

  it("leaves another reader's lock in place when its own was taken over", () => {
    const path = cachePath(); const lock = path.replace(/\.json$/, ".lock");
    const read = vi.fn(() => { writeFileSync(lock, "another-reader"); return { entries: ENTRIES, complete: true }; });
    expect(withJournalCache(path, COMMIT, read)).toEqual(ENTRIES);
    expect(readFileSync(lock, "utf8")).toBe("another-reader");
  });

  it("reports a missing lock as gone", () => {
    const path = cachePath();
    expect(removeLockIf(path.replace(/\.json$/, ".lock"), () => true)).toBe("gone");
  });
});
