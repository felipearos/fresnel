/**
 * One read per loop, kept while a stamp of the files behind it is unchanged.
 *
 * The rule the runtime adapter's per-loop reads (usage, timeline, runner
 * failures, presence), its per-project journal and learnings, and the loops'
 * control records (`control-status-cache.ts`) share. The caller takes the stamp
 * BEFORE it asks, so a file that moves during the read makes the next caller
 * read again. Pure: no file, no process, an injected clock.
 */
import { resolve } from "node:path";

/** The reads kept, by resolved path. The promise is stored, so callers that arrive together share one read. */
export type PerLoopCache<T> = Map<string, { stamp: string; value: Promise<T | null>; at: number; ttlMs: number | undefined }>;

/** The cached read on one clock. */
export function perLoopReads(now: () => number) {
  /**
   * `ttlMs`, when given, also expires an entry that old on the injected
   * clock; a clock that stepped back expires it too. As a function it reads
   * the bound (undefined: none) off the value once that arrives; until then
   * the read in flight is shared. `keep`, when given,
   * drops a read it refuses once it arrives, as a null read is dropped.
   */
  return <T>(
    cache: PerLoopCache<T>,
    path: string,
    stamp: string,
    read: () => Promise<T | null>,
    ttlMs?: number | ((value: T) => number | undefined),
    keep: (value: T) => boolean = () => true,
  ): Promise<T | null> => {
    const key = resolve(path);
    const cached = cache.get(key);
    const at = now();
    if (
      cached !== undefined &&
      cached.stamp === stamp &&
      (cached.ttlMs === undefined || (at >= cached.at && at - cached.at < cached.ttlMs))
    ) {
      return cached.value;
    }
    const value = read();
    const entry = { stamp, value, at, ttlMs: typeof ttlMs === "function" ? undefined : ttlMs };
    cache.set(key, entry);
    const forget = (): void => {
      if (cache.get(key) === entry) cache.delete(key);
    };
    value.then((result) => {
      if (result === null || !keep(result)) forget();
      else if (typeof ttlMs === "function") entry.ttlMs = ttlMs(result);
    }, forget);
    return value;
  };
}
