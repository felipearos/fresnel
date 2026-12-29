/**
 * The loops' control records, each read again only when it can have changed.
 *
 * `controls status --json` starts one process per loop to print one small
 * file, and every health read and every `/api/controls` asks it for every
 * loop, though the record of an idle loop sits still for hours. So the answer
 * is kept while everything the CLI's answer is made of is unchanged:
 *
 *   - the control record and the older name it had (`readControlState` in
 *     `loop/controls.ts` reads those two files and nothing else: no clock, no
 *     process table, no inbox, no git);
 *   - the checkout itself, since the CLI fails in one that is gone;
 *   - the CLI: its script, and the directory that holds the modules it narrows
 *     the record with, which any git update of the harness moves.
 *
 * A new input of `controls status --json` must join that stamp (`stampOf`):
 * one left out would serve an old answer until it expires.
 *
 * The answer must be the one the CLI would give now, so in doubt it is asked:
 *
 *   - an unreadable answer is never kept, nor is anything read while a stat
 *     fails for another reason than a missing file;
 *   - an answer read within {@link SETTLED_MS} of the file's last change is
 *     shared with the callers that arrive during the read and then dropped: a
 *     second write in the same clock tick could carry the same stamp;
 *   - every answer expires after {@link CONTROL_STATUS_TTL_MS}, for an input
 *     nobody listed here.
 *
 * Commands do not come through here: dispatch and Stop now read the record
 * through their own adapter, uncached.
 */
import { statSync } from "node:fs";
import { dirname, join } from "node:path";

import { CONTROL_SURFACE, type ControlStatusRead } from "./control-adapter";
import { perLoopReads, type PerLoopCache } from "./per-loop-cache";

/** The longest an unmoved record is served before its CLI is asked again. */
export const CONTROL_STATUS_TTL_MS = 30 * 60_000;

/** How long a file must have been still before a read of it is kept: past the coarsest file clock in use. */
export const SETTLED_MS = 2_000;

/** What `controls status` reads in a loop's checkout, newest name first. */
const RECORDS = [
  join(".ralph", "logs", "controls.json"),
  // Spelled out because the dashboard imports no ralph module; `plugins/plugin-boundary.test.ts` allows this one line.
  join(".ralph", "logs", "orca-controls.json"),
];

interface Stamp {
  text: string;
  /** When the newest of the files last changed, by its own filesystem's clock. */
  changedMs: number;
}

/**
 * The stamp of every input of one checkout's answer, or null when it cannot be
 * taken. The change time is in it, not only the modification time: a copy that
 * keeps the old `mtime` still moves the `ctime`.
 */
function stampOf(worktree: string, script: string): Stamp | null {
  try {
    const root = statSync(worktree);
    if (!root.isDirectory()) return null;
    const parts = [`${root.dev}:${root.ino}:${root.mode}`];
    let changedMs = 0;
    for (const path of [...RECORDS.map((record) => join(worktree, record)), script, dirname(script)]) {
      const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
      if (stat === undefined) {
        parts.push("absent");
        continue;
      }
      parts.push(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`);
      changedMs = Math.max(changedMs, Number(stat.ctimeMs));
    }
    return { text: parts.join("|"), changedMs };
  } catch {
    return null;
  }
}

/** `read`, asked again only for a loop whose record can have changed. One per server. */
export function createControlStatusCache({
  cliDir,
  read,
  now = () => Date.now(),
}: {
  /** The harness checkout whose CLI `read` runs. */
  cliDir: string;
  read: (worktree: string) => Promise<ControlStatusRead>;
  now?: () => number;
}): (worktree: string) => Promise<ControlStatusRead> {
  const script = join(cliDir, CONTROL_SURFACE.controlStatus.script);
  const cache: PerLoopCache<ControlStatusRead> = new Map();
  const cached = perLoopReads(now);
  return async (worktree) => {
    const stamp = stampOf(worktree, script);
    if (stamp === null) return read(worktree);
    const at = now();
    // A clock that stepped back makes the file look newer than now: not settled.
    const settled = at - stamp.changedMs >= SETTLED_MS;
    const answer = await cached(
      cache,
      worktree,
      stamp.text,
      () => {
        // A loop that left the roster is not asked for again: drop what it left.
        for (const [key, entry] of cache) if (at - entry.at >= CONTROL_STATUS_TTL_MS) cache.delete(key);
        return read(worktree);
      },
      CONTROL_STATUS_TTL_MS,
      (status) => settled && status.kind !== "unreadable",
    );
    return answer ?? read(worktree);
  };
}
