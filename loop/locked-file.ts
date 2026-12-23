/**
 * One small JSON record for the whole host, changed by processes that do not
 * know about each other: where it is kept, and the lock a change is made under.
 */
import { closeSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Beside the runner usage-limit marks, which are per host for the same reason. */
export function hostStatePath(env: NodeJS.ProcessEnv, name: string): string {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "ralph", name);
}

const LOCK_TRIES = 100;
const LOCK_STALE_MS = 30_000;

/**
 * Replace the file with what `change` returns, under a lock file. `change`
 * reads the file itself, so that it sees what the last writer left. Throws when
 * the file cannot be written.
 */
export async function changeLocked<T>(path: string, change: () => { store: unknown; result: T }): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  for (let attempt = 0; ; attempt++) {
    let fd: number;
    try {
      fd = openSync(lock, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= LOCK_TRIES) throw error;
      try {
        // Held for milliseconds, so an old one is a process that died in it.
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch {
        // Released in between.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    try {
      const { store, result } = change();
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
      renameSync(temp, path);
      return result;
    } finally {
      closeSync(fd);
      try {
        unlinkSync(lock);
      } catch {
        // Broken as stale by another process.
      }
    }
  }
}
