/**
 * The closed-issue census, read incrementally (#115).
 *
 * The full read (`gh issue list --state closed --limit 1000`) takes ~9 s on a
 * big repo and every frontier read makes it. The closed set changes slowly,
 * so a cache of the last full answer plus "what changed since" gives the same
 * list for one cheap read. Any doubt about the cache — missing, torn,
 * another repo's, a delta that may be truncated, a delta that failed, a timestamp from the
 * future, a reopen that would leave a full census short — falls
 * back to the full read, which is exactly what ran before (house rule 1: the
 * cache can only make the read faster, never wrong or stuck).
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { commonStatePath } from "../claims/claim-lease";
import type { TrackerClosedIssue } from "./types";

/** Raw text in and out; `load` is null when nothing is stored, and may throw. */
export interface ClosedCensusStore {
  load(): string | null;
  save(text: string): void;
}

/** One issue the delta read returns: any state, so a reopened one can leave the cache. */
export interface ClosedCensusDeltaIssue extends TrackerClosedIssue {
  /** "open" or "closed" from REST ("OPEN"/"CLOSED" from gh's own lists); compared case-insensitively. */
  state: string;
}

interface CensusCache {
  version: 1;
  scope: string;
  syncedAt: string;
  /** When the last full read ran; past `FULL_REFRESH_MS` the next read is full again. */
  fullAt: string;
  issues: TrackerClosedIssue[];
}

/**
 * Look back this far before the last sync. GitHub stamps `updated_at` on its
 * clock and the host stamps `syncedAt` on its own,
 * and the host clock and GitHub's disagree a little; re-reading a few minutes
 * twice costs nothing, missing a close would hide it until the next full read.
 */
const DELTA_MARGIN_MS = 10 * 60 * 1000;

/**
 * A full read at least this often. A delta can only add what it returns,
 * so anything it cannot see (an issue transferred or deleted, a change the
 * index never surfaced) is bounded to a few hours rather than kept for ever.
 */
const FULL_REFRESH_MS = 6 * 60 * 60 * 1000;

/** The cache file, in git's common dir: one per project, shared by every worktree and loop. */
export function closedCensusPath(gitDir = process.cwd()): string {
  return commonStatePath("ralph-closed-census.json", gitDir);
}

export function fileClosedCensusStore(path: string): ClosedCensusStore {
  return {
    load() {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    save(text) {
      // Write a unique sibling, then rename over: loops on one host sync at
      // the same moments, and a reader must see one whole file or the other.
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        writeFileSync(temp, text);
        renameSync(temp, path);
      } catch (error) {
        try {
          unlinkSync(temp);
        } catch {}
        throw error;
      }
    },
  };
}

/** `YYYY-MM-DDTHH:MM:SSZ`, the form GitHub's `since` parameters document. */
function sinceTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isIssue(value: unknown): value is TrackerClosedIssue {
  const issue = value as TrackerClosedIssue | null;
  return (
    typeof issue === "object" &&
    issue !== null &&
    typeof issue.number === "number" &&
    typeof issue.title === "string" &&
    typeof issue.body === "string"
  );
}

/** The cache for this scope, or null on anything short of a well-formed match. */
function readCache(store: ClosedCensusStore, scope: string): CensusCache | null {
  try {
    const text = store.load();
    if (text === null) return null;
    const cache = JSON.parse(text) as Partial<CensusCache> | null;
    if (typeof cache !== "object" || cache === null) return null;
    if (cache.version !== 1 || cache.scope !== scope) return null;
    if (typeof cache.syncedAt !== "string" || Number.isNaN(Date.parse(cache.syncedAt))) return null;
    if (typeof cache.fullAt !== "string" || Number.isNaN(Date.parse(cache.fullAt))) return null;
    if (!Array.isArray(cache.issues) || !cache.issues.every(isIssue)) return null;
    return cache as CensusCache;
  } catch {
    return null;
  }
}

export interface SyncClosedIssuesOptions {
  store: ClosedCensusStore;
  /** What the cache belongs to (the pinned repo, or `GH_REPO` unpinned); another scope's cache is a miss. */
  scope: string;
  /** Today's full read, newest first. */
  full: () => Promise<TrackerClosedIssue[]>;
  /** Issues of any state updated at or after `sinceIso`. */
  delta: (sinceIso: string) => Promise<ClosedCensusDeltaIssue[]>;
  /** The census bound; a delta this long may be truncated. */
  limit: number;
  now?: () => number;
  warn?: (message: string) => void;
}

/** The closed issues, from the cache plus what changed since it when it can, else in full. */
export async function syncClosedIssues(options: SyncClosedIssuesOptions): Promise<TrackerClosedIssue[]> {
  const { store, scope, limit } = options;
  const now = options.now ?? Date.now;
  const warn = options.warn ?? ((message: string) => console.error(message));
  // Stamped before any read: whatever changes while the read runs is then
  // inside the next delta's window rather than behind it.
  const startedAt = now();

  const save = (issues: TrackerClosedIssue[], fullAt: string): void => {
    const cache: CensusCache = { version: 1, scope, syncedAt: new Date(startedAt).toISOString(), fullAt, issues };
    try {
      store.save(JSON.stringify(cache));
    } catch (error) {
      warn(`closed-census: could not save the cache: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const fullRead = async (): Promise<TrackerClosedIssue[]> => {
    const issues = await options.full();
    save(issues, new Date(startedAt).toISOString());
    return issues;
  };

  const cache = readCache(store, scope);
  if (cache === null || startedAt - Date.parse(cache.fullAt) >= FULL_REFRESH_MS) return fullRead();
  // A stamp from the future (the host clock was ahead, then corrected) would
  // put the delta's window after changes it must see, and hold off the
  // full-read ceiling by as much: no cache is better than that one.
  if (Date.parse(cache.syncedAt) > startedAt || Date.parse(cache.fullAt) > startedAt) return fullRead();

  let changed: ClosedCensusDeltaIssue[];
  try {
    changed = await options.delta(sinceTime(Date.parse(cache.syncedAt) - DELTA_MARGIN_MS));
  } catch {
    return fullRead();
  }
  // At the bound the delta is past what one cheap read is for; a full read is.
  // A reply that is not a list of issues with a state is no answer either.
  if (!Array.isArray(changed) || changed.length >= limit) return fullRead();
  // A state other than open or closed is no answer either: read as "not
  // closed", it would drop a cached close the delta never said reopened.
  const known = (state: unknown): boolean =>
    typeof state === "string" && (state.toUpperCase() === "CLOSED" || state.toUpperCase() === "OPEN");
  if (!changed.every((issue) => isIssue(issue) && known(issue.state))) return fullRead();

  const merged = new Map(cache.issues.map((issue) => [issue.number, issue]));
  for (const issue of changed) {
    if (issue.state.toUpperCase() === "CLOSED") {
      merged.set(issue.number, { number: issue.number, title: issue.title, body: issue.body });
    } else {
      merged.delete(issue.number);
    }
  }
  // A census at the bound that a reopen shrank is missing the next-oldest
  // closed issue, which only the full read knows; without it an old child
  // falls out early and its spec could look childless.
  if (cache.issues.length >= limit && merged.size < limit) return fullRead();
  // Likewise an old issue closing below the oldest one a full census holds:
  // whether it belongs in the newest `limit` is the full read's to say, and
  // a reopen in the same window would otherwise trade it for a real child.
  if (cache.issues.length >= limit) {
    const oldest = Math.min(...cache.issues.map((issue) => issue.number));
    const closedBelow = changed.some((issue) => issue.state.toUpperCase() === "CLOSED" && issue.number < oldest);
    if (closedBelow) return fullRead();
  }
  // Newest first and cut to the bound, so the oldest fall out as they do in the full read.
  const issues = [...merged.values()].sort((a, b) => b.number - a.number).slice(0, limit);
  save(issues, cache.fullAt);
  return issues;
}
