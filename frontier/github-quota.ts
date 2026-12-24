/**
 * Whether little is left of the GitHub GraphQL quota this host's loops share
 * (#1003).
 *
 * Every loop of a host uses one GitHub account, so the quota one of them
 * spends is gone for all of them. The host keeps one record of it and asks
 * GitHub at most once a minute, however many loops want to know.
 *
 * The numbers come from the response headers, not from the body: a read that
 * is refused because the quota is spent has no body to read, and still names
 * what is left and when it resets.
 *
 * GitHub answers one user from two windows in turn, each with its own reset
 * and its own count, so the record holds one entry per reset time. One low
 * window is enough: the next call may be charged to it.
 *
 * Nothing here may stop a loop. Whatever goes wrong, the answer is "not low",
 * which is how the loops behaved before this record existed.
 */
import { readFileSync } from "node:fs";

import { changeLocked, hostStatePath } from "../loop/locked-file";
import { runProbe } from "../loop/probe-run";
import { parseIncluded } from "./github-rate-limit";

export interface GithubQuota {
  low: boolean;
  /** The latest reset among the low windows, ISO UTC; null when not low. */
  resetAt: string | null;
}

export interface QuotaDeps {
  env?: NodeJS.ProcessEnv;
  /** Epoch milliseconds. */
  now?: () => number;
  /** What `gh` printed on stdout, also when it failed. */
  gh?: (args: string[]) => Promise<string>;
}

interface QuotaRecord {
  version: 1;
  /** When a loop last set out to ask, epoch milliseconds, whether or not it got an answer. */
  askedAt: number | null;
  /** Points left, by the window's reset in epoch seconds. */
  windows: Record<string, number>;
}

/** Fewer points than this in a window is low. */
const LOW_POINTS = 1000;
const ASK_EVERY_MS = 60_000;
/** Together the 10 seconds a read may take. */
const GH_TIMEOUT_MS = 8000;
const GH_GRACE_MS = 2000;
/** The last time a Date can hold; a later reset could not be printed. */
const MAX_RESET_SECONDS = 8.64e12;

const QUOTA_ARGS = ["api", "graphql", "--include", "-f", "query={ rateLimit { remaining resetAt } }"];

const NOT_LOW: GithubQuota = { low: false, resetAt: null };

const askGh = async (args: string[]): Promise<string> =>
  (await runProbe("gh", args, { timeoutMs: GH_TIMEOUT_MS, graceMs: GH_GRACE_MS })).stdout;

export function quotaRecordPath(env: NodeJS.ProcessEnv): string {
  return hostStatePath(env, "github-quota.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isReset = (text: string | undefined): text is string =>
  text !== undefined && /^\d+$/.test(text) && Number(text) <= MAX_RESET_SECONDS;

/** The windows not yet reset; a missing or damaged file, or entry, is nothing recorded. */
function readRecord(path: string, now: number): QuotaRecord {
  const record: QuotaRecord = { version: 1, askedAt: null, windows: {} };
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(value) || value.version !== 1) return record;
    if (typeof value.askedAt === "number" && Number.isFinite(value.askedAt)) record.askedAt = value.askedAt;
    if (!isObject(value.windows)) return record;
    for (const [reset, remaining] of Object.entries(value.windows)) {
      if (isReset(reset) && Number(reset) * 1000 > now && typeof remaining === "number") record.windows[reset] = remaining;
    }
  } catch {
    // Nothing recorded yet, or nothing readable: the next write repairs it.
  }
  return record;
}

/** An `askedAt` in the future is from before the clock moved back, and would silence the host until then. */
const askedLately = ({ askedAt }: QuotaRecord, now: number): boolean =>
  askedAt !== null && askedAt <= now && now - askedAt < ASK_EVERY_MS;

function judge({ windows }: QuotaRecord): GithubQuota {
  const resets = Object.entries(windows)
    .filter(([, remaining]) => remaining < LOW_POINTS)
    .map(([reset]) => Number(reset));
  return resets.length === 0 ? NOT_LOW : { low: true, resetAt: new Date(Math.max(...resets) * 1000).toISOString() };
}

/** The window a response was charged to, or null when it does not say. */
function windowOf(stdout: string): { reset: string; remaining: number } | null {
  const { headers } = parseIncluded(stdout);
  const remaining = headers["x-ratelimit-remaining"];
  const reset = headers["x-ratelimit-reset"];
  if (remaining === undefined || !/^\d+$/.test(remaining) || !isReset(reset)) return null;
  return { reset, remaining: Number(remaining) };
}

/** Never rejects. */
export async function githubQuota({ env = process.env, now = Date.now, gh = askGh }: QuotaDeps = {}): Promise<GithubQuota> {
  try {
    const path = quotaRecordPath(env);
    // The usual call: another loop has just asked, so there is nothing to write.
    const known = readRecord(path, now());
    if (askedLately(known, now())) return judge(known);

    // Claimed before asking, not noted after it: loops that poll together would
    // otherwise all ask, and a failing read would be repeated by each of them.
    const claimed = await changeLocked(path, () => {
      const at = now();
      const store = readRecord(path, at);
      if (askedLately(store, at)) return { store, result: false };
      store.askedAt = at;
      return { store, result: true };
    });
    if (!claimed) return judge(readRecord(path, now()));

    // Outside the lock: a slow GitHub must not hold up the other loops.
    const answer = windowOf(await gh(QUOTA_ARGS));
    if (answer === null) return judge(readRecord(path, now()));
    return await changeLocked(path, () => {
      const at = now();
      const store = readRecord(path, at);
      if (Number(answer.reset) * 1000 > at) store.windows[answer.reset] = answer.remaining;
      return { store, result: judge(store) };
    });
  } catch {
    // A record that cannot be written cannot be shared or renewed either, so
    // nobody waits on it, not even for a low window it still shows.
    return NOT_LOW;
  }
}

if (import.meta.main) console.log(JSON.stringify(await githubQuota()));
