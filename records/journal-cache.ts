/**
 * The observer's on-disk journal cache (#116). The dashboard runs one
 * `observe.ts --json` PROCESS per worktree, so an in-memory memo never helps:
 * each of them used to run the journal's `ls-tree`, `cat-file --batch` and
 * publisher `git log` again. The journal at one commit never changes, so the
 * first reader to see a commit writes what it read under the repository's
 * common git directory, keyed on that commit, and every other reader of the
 * same commit reads that file instead.
 *
 * The cache is an optimisation, never a failure path: every cache read, write,
 * mkdir and lock error reads as a miss, and a reader that finds another one
 * mid-read waits a bounded ~3 s, then reads git itself (house rule 1).
 */
import { createHash } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

/** One cached journal entry; the shape of `observe.ts`'s `JournalEntry`. */
export interface CachedJournalEntry {
  name: string;
  body: string;
  loop?: string;
}

/** What a git read produced, and whether it is whole enough to cache. */
export interface JournalRead {
  entries: CachedJournalEntry[];
  complete: boolean;
}

/** The clock and the synchronous sleep, injectable so a test never really waits. */
export interface CacheIo {
  now(): number;
  sleep(ms: number): void;
}

// Atomics.wait blocks without spinning; the observer's callers are synchronous.
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));
export const systemIo: CacheIo = {
  now: () => Date.now(),
  sleep: (ms) => { Atomics.wait(SLEEPER, 0, 0, ms); },
};

export const LOCK_WAIT_MS = 3_000;
export const LOCK_POLL_MS = 25;
// Above the holder's worst case (three git reads of 10 s each), so a slow but
// live holder is never taken for a dead one.
export const LOCK_STALE_MS = 45_000;
// Bumped whenever observe.ts changes what it derives from the journal, so a
// deploy never serves the old reading until the next journal commit.
export const CACHE_VERSION = 1;

/**
 * `<common-dir>/ralph-journal-cache/<sha256(common-dir, ref, dir)>.json`.
 * Keyed on the common dir, never a worktree path: a project-side journal
 * (`journal.branch`) is read from each worktree of the project, and all of
 * them must find one cache.
 */
export function journalCachePath(commonDir: string, ref: string, dir: string): string {
  const hash = createHash("sha256").update(`${commonDir}\0${ref}\0${dir}`).digest("hex");
  return join(commonDir, "ralph-journal-cache", `${hash}.json`);
}

/** The cached entries at `commit`, or null for a missing, malformed or other-commit file. */
export function readJournalCache(path: string, commit: string): CachedJournalEntry[] | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value !== "object" || value === null) return null;
    const { commit: cached, entries } = value as { commit?: unknown; entries?: unknown };
    if (cached !== commit || !Array.isArray(entries) || (value as { version?: unknown }).version !== CACHE_VERSION) return null;
    const result: CachedJournalEntry[] = [];
    for (const entry of entries as unknown[]) {
      if (typeof entry !== "object" || entry === null) return null;
      const { name, body, loop } = entry as { name?: unknown; body?: unknown; loop?: unknown };
      if (typeof name !== "string" || typeof body !== "string") return null;
      if (loop !== undefined && typeof loop !== "string") return null;
      result.push(loop === undefined ? { name, body } : { name, body, loop });
    }
    return result;
  } catch {
    return null;
  }
}

/** Write atomically (temp file in the same directory, then rename); errors are swallowed. */
export function writeJournalCache(path: string, commit: string, entries: readonly CachedJournalEntry[]): void {
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, JSON.stringify({ version: CACHE_VERSION, commit, entries }));
    renameSync(temp, path);
  } catch {
    try { unlinkSync(temp); } catch { /* never written */ }
  }
}

type Lock = "taken" | "held" | "unavailable";

/** A token unique to one acquisition, written into the lock it took. */
const lockToken = (): string => `${process.pid}.${Math.random().toString(36).slice(2)}`;

const takeLock = (lock: string, token: string): Lock => {
  try {
    mkdirSync(dirname(lock), { recursive: true });
    const fd = openSync(lock, "wx");
    try { writeSync(fd, token); } finally { closeSync(fd); }
    return "taken";
  } catch (error) {
    return (error as { code?: unknown }).code === "EEXIST" ? "held" : "unavailable";
  }
};

/**
 * Remove `lock` only if `owned` says the file found there is the one to
 * remove. Checking a path and then unlinking it is a race: between the two,
 * another reader may have replaced the lock with its own, and the unlink
 * would delete that one. So the file is first renamed aside (atomic: we now
 * hold exactly one inode), judged there, and linked back when it is not ours
 * to remove (link never clobbers a lock taken meanwhile). "gone" means no
 * lock was there; "kept" means one was, and it was put back.
 */
export function removeLockIf(lock: string, owned: (body: string, mtimeMs: number) => boolean): "removed" | "kept" | "gone" {
  const aside = `${lock}.${lockToken()}.aside`;
  try {
    renameSync(lock, aside);
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? "gone" : "kept";
  }
  let remove = false;
  try { remove = owned(readFileSync(aside, "utf8"), statSync(aside).mtimeMs); } catch { /* unreadable: put it back */ }
  if (!remove) {
    // EEXIST: a reader took the lock while ours was aside; both read git once.
    try { linkSync(aside, lock); } catch { /* bounded: a duplicate read */ }
  }
  try { unlinkSync(aside); } catch { /* already gone */ }
  return remove ? "removed" : "kept";
}

/**
 * The journal at `commit`: from the cache when a reader already wrote it,
 * else from `read`, written for the next reader when the read was complete.
 * Only one reader per commit reads git; the others wait for its file at most
 * `LOCK_WAIT_MS` (less when the holder lets go without writing), then read
 * git themselves. A lock older than `LOCK_STALE_MS` belonged to a reader that died
 * mid-read: it is removed and taken over. Errors from `read` propagate.
 */
export function withJournalCache(
  path: string,
  commit: string,
  read: () => JournalRead,
  io: CacheIo = systemIo,
): CachedJournalEntry[] {
  const hit = readJournalCache(path, commit);
  if (hit) return hit;
  const lock = path.replace(/\.json$/, ".lock");
  const token = lockToken();
  let state = takeLock(lock, token);
  if (state === "held") {
    // Judge staleness on the file we moved aside, never on the path: two
    // readers that both saw one stale lock must not delete each other's.
    const stale = removeLockIf(lock, (_body, mtimeMs) => io.now() - mtimeMs > LOCK_STALE_MS);
    if (stale === "gone") {
      // The holder finished between our open and the check: its file may be there.
      const done = readJournalCache(path, commit);
      if (done) return done;
    }
    if (stale !== "kept") state = takeLock(lock, token);
  }
  const holdAndRead = (): CachedJournalEntry[] => {
    try {
      // Another reader may have written it between our miss and our lock.
      const again = readJournalCache(path, commit);
      if (again) return again;
      const result = read();
      if (result.complete) writeJournalCache(path, commit, result.entries);
      return result.entries;
    } finally {
      // Release only our own lock: a reader that took ours over as stale owns the path now.
      removeLockIf(lock, (body) => body === token);
    }
  };
  if (state === "taken") return holdAndRead();
  if (state === "held") {
    const start = io.now();
    while (io.now() - start < LOCK_WAIT_MS) {
      io.sleep(LOCK_POLL_MS);
      const waited = readJournalCache(path, commit);
      if (waited) return waited;
      // The holder let go without writing (its read was incomplete or
      // failed): read now rather than sit out the rest of the wait.
      const next = takeLock(lock, token);
      if (next === "taken") return holdAndRead();
      if (next === "unavailable") break;
    }
  }
  // Held too long, or no lock to be had at all: degrade to reading git.
  return read().entries;
}
