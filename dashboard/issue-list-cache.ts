/**
 * Stale-while-revalidate cache for the dashboard's open-issue list.
 *
 * The warm `/loops` read spent ~0.8 s on the open-issue list (`gh issue list`
 * / `tracker.ts list --json`) on every 5 s poll. Labels move slowly, so a read
 * younger than `ttlMs` is served from memory, and an older one (up to
 * `maxStaleMs`) is served at once while a single background load refreshes it.
 * A degraded read (null: the CLI could not run) keeps the last good list
 * rather than blanking the labels during an outage, and `failing` says so, so
 * the caller can still report the problem; a rejected read (contract drift) is
 * never hidden: it reaches a caller.
 *
 * Pure: no timers, no processes, an injected clock. It deliberately does not
 * share `createTtlCache` in `cli-read.ts`, whose semantics differ.
 */

export interface IssueListLimits {
  /** How long a read is served without asking again. */
  ttlMs: number;
  /** The oldest successful value ever served. */
  maxStaleMs: number;
  /** How long after a degraded read it is tried again; `ttlMs` when absent. */
  retryMs?: number;
}

export interface IssueListCacheOptions extends IssueListLimits {
  now: () => number;
}

export interface IssueListCache<T> {
  /**
   * `load` resolves the list, or null when the CLI could not run (degraded); a
   * rejection is drift. `limits` stand in for the cache's own for this get and
   * the load it starts: how often a list is worth a read changes with the
   * quota left (#1074). `refresh` is true when the kept value has only grown
   * old, so the load may first ask whether the list moved at all; false for a
   * first read and after `invalidate`, when it must be read.
   */
  get(key: string, load: (refresh: boolean) => Promise<T | null>, limits?: IssueListLimits): Promise<T | null>;
  /**
   * Labels may have moved: the next get reads afresh, for one key (a root
   * whose leases moved) or, with none, every key (an operator's write). A load
   * already on the wire is neither shared nor stored.
   */
  invalidate(key?: string): void;
  /**
   * Whether the value `get` last served for this key is a kept list whose
   * latest refresh came back degraded: served, but the problem still stands.
   */
  failing(key: string): boolean;
}

interface Entry<T> {
  value: T;
  /** When the last successful load settled. */
  okAt: number;
  /** When the last attempt settled, success or null. */
  checkedAt: number;
  /** The generation it was confirmed in; an older one is only a null fallback. */
  generation: string;
  /** The latest attempt came back degraded and this is the kept list. */
  failing: boolean;
}

interface Pending<T> {
  generation: string;
  promise: Promise<T | null>;
}

export function createIssueListCache<T>(options: IssueListCacheOptions): IssueListCache<T> {
  const entries = new Map<string, Entry<T>>();
  const inFlight = new Map<string, Pending<T>>();
  // Bumped by invalidate(): a load started before it must not be stored, and
  // a value confirmed before it must not be served as fresh or stale. A key's
  // own counter moves for invalidate(key), the shared one for invalidate().
  let shared = 0;
  const keyGenerations = new Map<string, number>();
  const generationOf = (key: string): string => `${shared}:${keyGenerations.get(key) ?? 0}`;

  const withinMaxStale = (entry: Entry<T>, at: number, limits: IssueListLimits): boolean => at - entry.okAt <= limits.maxStaleMs;

  const start = (key: string, load: (refresh: boolean) => Promise<T | null>, limits: IssueListLimits, refresh: boolean): Pending<T> => {
    const startedIn = generationOf(key);
    const release = () => {
      if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
    };
    // Wrapped so a load that throws synchronously still rejects this promise
    // and clears its in-flight slot, rather than escaping get().
    const promise: Promise<T | null> = (async () => load(refresh))().then(
      (value) => {
        release();
        const at = options.now();
        const current = startedIn === generationOf(key);
        if (value !== null) {
          if (current) entries.set(key, { value, okAt: at, checkedAt: at, generation: startedIn, failing: false });
          return value;
        }
        const previous = entries.get(key);
        if (previous !== undefined && withinMaxStale(previous, at, limits)) {
          // An outage keeps the last good list, and waits `retryMs` before trying
          // again instead of respawning the CLI on every poll.
          if (current) {
            previous.checkedAt = at;
            previous.generation = startedIn;
            previous.failing = true;
          }
          return previous.value;
        }
        if (current) entries.delete(key);
        return null;
      },
      (error: unknown) => {
        release();
        // Drift: drop the value so the next get loads in the foreground and
        // its caller sees the error, rather than serving stale forever.
        if (startedIn === generationOf(key)) entries.delete(key);
        throw error;
      },
    );
    const pending = { generation: startedIn, promise };
    inFlight.set(key, pending);
    return pending;
  };

  const joinable = (key: string): Pending<T> | undefined => {
    const pending = inFlight.get(key);
    return pending !== undefined && pending.generation === generationOf(key) ? pending : undefined;
  };

  return {
    get(key, load, limits = options) {
      const at = options.now();
      const entry = entries.get(key);
      if (entry !== undefined && entry.generation === generationOf(key)) {
        // Capped by maxStaleMs too: a degraded attempt moves `checkedAt` but
        // not `okAt`, and must not stretch an outage's list one TTL past it.
        const servedFor = entry.failing ? (limits.retryMs ?? limits.ttlMs) : limits.ttlMs;
        if (at - entry.checkedAt < servedFor && withinMaxStale(entry, at, limits)) return Promise.resolve(entry.value);
        if (withinMaxStale(entry, at, limits)) {
          if (joinable(key) === undefined) {
            // Nobody awaits a background load, so its rejection is handled
            // here; the error handler above already dropped the value.
            start(key, load, limits, true).promise.catch(() => undefined);
          }
          return Promise.resolve(entry.value);
        }
      }
      const refresh = entry !== undefined && entry.generation === generationOf(key);
      return (joinable(key) ?? start(key, load, limits, refresh)).promise;
    },
    invalidate(key) {
      if (key === undefined) shared += 1;
      else keyGenerations.set(key, (keyGenerations.get(key) ?? 0) + 1);
    },
    failing(key) {
      const entry = entries.get(key);
      return entry !== undefined && entry.generation === generationOf(key) && entry.failing;
    },
  };
}
