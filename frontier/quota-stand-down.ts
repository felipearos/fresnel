/**
 * Whether one loop leaves the frontier unasked on this poll, because little is
 * left of the GitHub quota (#1003).
 *
 * The frontier is the dearest read an idle loop makes, and it repeats it on
 * every poll. While the quota is low, what is left of it is worth more to the
 * loops that already have a pull request or a claim to finish.
 *
 * A stand-down is never longer than an hour: then one poll asks the frontier
 * whatever the quota says, and the hour starts again. A quota that stays low
 * all night must slow a loop down, not stop it.
 *
 * When it started is on disk, because the gate's process ends at every control
 * or secret re-read hand-back: counted in memory, the hour might never be over.
 *
 * Nothing here may stop a loop. A start that cannot be read or written could
 * never be an hour old, so the loop does not stand down on it.
 */
import { readFileSync } from "node:fs";

import { changeLocked, hostStatePath } from "../loop/locked-file";
import { githubQuota, type GithubQuota } from "./github-quota";

export interface StandDownDeps {
  /** The loop's worktree, which no two loops share. */
  root: string;
  env?: NodeJS.ProcessEnv;
  /** Epoch milliseconds. */
  now?: () => number;
  quota?: (deps: { env: NodeJS.ProcessEnv; now: () => number }) => Promise<GithubQuota>;
}

/** When each loop's stand-down started, epoch milliseconds, by its worktree. */
type Starts = Record<string, number>;

const ASK_ANYWAY_MS = 60 * 60_000;
/** A loop that polls renews its start every hour, so a day-old one is a loop that is gone. */
const FORGET_AFTER_MS = 24 * 60 * 60_000;

export function standDownPath(env: NodeJS.ProcessEnv): string {
  return hostStatePath(env, "quota-stand-down.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every entry as it is on disk; a missing file is none yet. Throws on a file that cannot be read or is malformed. */
function readEntries(path: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || value.version !== 1 || !isObject(value.loops)) throw new Error(`${path} is malformed`);
  return value.loops;
}

/** This loop's start, or null when it has none. Throws when that cannot be told. */
function readStart(path: string, root: string): number | null {
  const entries = readEntries(path);
  if (!Object.hasOwn(entries, root)) return null;
  const start = entries[root];
  if (typeof start !== "number") throw new Error(`the start of ${root} in ${path} is malformed`);
  return start;
}

/** Set this loop's start, or remove it with null. A damaged file is replaced, or it would stay damaged. */
async function writeStart(path: string, root: string, start: number | null, now: number): Promise<void> {
  await changeLocked(path, () => {
    let entries: Record<string, unknown> = {};
    try {
      entries = readEntries(path);
    } catch {
      // The other loops lose their start with it, and begin a new hour.
    }
    const loops: Starts = {};
    for (const [other, at] of Object.entries(entries)) {
      if (other !== root && typeof at === "number" && now - at <= FORGET_AFTER_MS) loops[other] = at;
    }
    if (start !== null) loops[root] = start;
    return { store: { version: 1, loops }, result: undefined };
  });
}

/** When the quota resets, if this loop must stand down until then; null when it may ask the frontier. Never rejects. */
export async function standDown({
  root,
  env = process.env,
  now = Date.now,
  quota = githubQuota,
}: StandDownDeps): Promise<string | null> {
  try {
    const { low, resetAt } = await quota({ env, now });
    if (!low) {
      await forgetStandDown({ root, env, now });
      return null;
    }
    const path = standDownPath(env);
    const at = now();
    let start: number | null;
    try {
      start = readStart(path, root);
    } catch {
      // Repaired for the next poll; this one cannot tell how long it has been.
      await writeStart(path, root, at, at);
      return null;
    }
    // A start in the future is from before the clock moved back, and would keep the hour from ever ending.
    const fresh = start === null || start > at;
    if (!fresh && at - start! < ASK_ANYWAY_MS) return resetAt;
    await writeStart(path, root, at, at);
    return fresh ? resetAt : null;
  } catch {
    return null;
  }
}

/** End this loop's stand-down, so the next one gets a whole hour. Never rejects. */
export async function forgetStandDown({
  root,
  env = process.env,
  now = Date.now,
}: Omit<StandDownDeps, "quota">): Promise<void> {
  try {
    const path = standDownPath(env);
    // Asked on every poll, and nearly always there is nothing to forget.
    if (readStart(path, root) !== null) await writeStart(path, root, null, now());
  } catch {
    // A start left behind only makes the next stand-down shorter.
  }
}
