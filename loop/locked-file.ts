/**
 * The one way to change a JSON record that processes share without knowing
 * about each other: where the host's own records are kept, the lock a change is
 * made under, and the write that replaces the record whole.
 *
 * A lock is a file beside the record, held for the milliseconds a change
 * takes. Its age alone says that its holder died: a process id would not, since
 * a command in a sandbox has ids of its own and a live holder would look dead.
 *
 * `dashboard/projects.ts` keeps a copy of the lock's rules, since it may not
 * import this: `projects/project-list-lock.test.ts` holds the two together.
 */
import { randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Beside the runner usage-limit marks, which are per host for the same reason. */
export function hostStatePath(env: NodeJS.ProcessEnv, name: string): string {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "ralph", name);
}

/** Not a parameter: processes that disagreed on it would break each other's locks. */
const STALE_MS = 10_000;
/** Made from the stale limit, so a dead holder's lock is always broken before a waiter gives up. */
const WAIT_MS = 2 * STALE_MS;
const POLL_MS = 20;

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/** Make the lock file with this token in it. False when there is one already; any other failure is thrown. */
function take(lock: string, token: string): boolean {
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    if (errno(error) === "EEXIST") return false;
    throw error;
  }
  try {
    writeFileSync(fd, token);
  } catch (error) {
    // A full disk makes the file and then refuses the token: left there, it
    // would read as a lock to everybody else.
    rmSync(lock, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * Clear a lock whose holder died; true when it is gone. Moved, not deleted, and
 * then looked at: another waiter may have cleared it and taken its own since
 * this one was judged stale, and that one is put back. The time is compared as
 * well as the token, because processes on older code leave the file empty.
 */
function breakStale(lock: string, mine: string): boolean {
  const moved = `${lock}.${mine}`;
  try {
    const token = readFileSync(lock, "utf8");
    const { mtimeMs } = statSync(lock);
    if (Date.now() - mtimeMs <= STALE_MS) return false;
    renameSync(lock, moved);
    const same = readFileSync(moved, "utf8") === token && statSync(moved).mtimeMs === mtimeMs;
    if (!same) linkSync(moved, lock);
    return same;
  } catch (error) {
    // Released, or cleared by another waiter: wait for the next turn. Anything
    // else (a folder that became read-only) no wait would cure.
    if (errno(error) !== "ENOENT" && errno(error) !== "EEXIST") throw error;
    return false;
  } finally {
    rmSync(moved, { force: true });
  }
}

function release(lock: string, mine: string): void {
  try {
    if (readFileSync(lock, "utf8") === mine) rmSync(lock);
  } catch {
    // Broken as stale: it is another process's now, or nobody's.
  }
}

/** Ask for the lock until it is taken, yielding the milliseconds to wait before each new try. */
function* acquire(lock: string, mine: string, waitMs: number): Generator<number, void> {
  const deadline = performance.now() + Math.min(waitMs, WAIT_MS);
  while (!take(lock, mine)) {
    if (breakStale(lock, mine)) continue;
    if (performance.now() >= deadline) throw new Error(`${lock} is held by another process; try again`);
    yield POLL_MS;
  }
}

/**
 * Run `critical` while no other process holds `lock`, the path of the lock file
 * itself; its folder must exist. Throws when the lock is still held after the
 * wait, and at once when the lock file cannot be made for any other reason.
 *
 * `critical` must take milliseconds: after 10 seconds its lock is another
 * process's to break. A caller with a time budget may ask for a shorter wait
 * with `waitMs`, never a longer one.
 */
export async function withFileLock<T>(
  lock: string,
  critical: () => T | Promise<T>,
  { waitMs = WAIT_MS }: { waitMs?: number } = {},
): Promise<T> {
  const mine = randomUUID();
  for (const ms of acquire(lock, mine, waitMs)) await new Promise((resolve) => setTimeout(resolve, ms));
  try {
    return await critical();
  } finally {
    release(lock, mine);
  }
}

/** `withFileLock` for a caller that cannot await. It blocks its whole process while it waits. */
export function withFileLockSync<T>(lock: string, critical: () => T): T {
  const mine = randomUUID();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (const ms of acquire(lock, mine, WAIT_MS)) Atomics.wait(cell, 0, 0, ms);
  try {
    return critical();
  } finally {
    release(lock, mine);
  }
}

/**
 * Replace the record whole: a reader sees the old one or the new one, never
 * half of it. The partial file is named by the process, so one that a killed
 * writer left is written over some day and not one more file each time.
 */
export function writeRecord(path: string, value: unknown): void {
  const partial = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(partial, path);
  } catch (error) {
    try {
      rmSync(partial, { force: true });
    } catch {
      // What the caller needs is why the record was not written.
    }
    throw error;
  }
}

/**
 * Replace the file with what `change` returns, under its lock. `change` reads
 * the file itself, so that it sees what the last writer left. Throws when the
 * file cannot be written.
 */
export async function changeLocked<T>(path: string, change: () => { store: unknown; result: T }): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  return withFileLock(`${path}.lock`, () => {
    const { store, result } = change();
    writeRecord(path, store);
    return result;
  });
}
