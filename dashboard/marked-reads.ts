/**
 * Lists kept for as long as nothing changed on GitHub.
 *
 * A list is read again and again to be told what it said before. The mark
 * (`frontier/backlog-mark.ts`: which issues and pull requests changed last,
 * asked outside the GraphQL quota the host's loops share) says whether that
 * would happen, and then the last answer is used instead.
 *
 * Two bounds keep that honest. Nothing is kept from a mark that is not
 * `settled`, because GitHub's servers may not agree yet on a change seconds
 * old; and nothing is used past `maxAgeMs`, because GitHub does not stamp every
 * change. Without a mark (it could not be asked) every read is made.
 *
 * Pure: no timers, no processes, an injected clock.
 */
export interface ReadMark {
  mark: string;
  settled: boolean;
}

export interface MarkedReads {
  /**
   * The list kept for `key` under this very mark, else `load`'s. The mark must
   * have been asked BEFORE this call: a change in between then only costs a
   * read. `keeps` says whether a list may be kept at all.
   */
  get<T>(key: string, mark: ReadMark | null, load: () => Promise<T | null>, keeps?: (value: T) => boolean): Promise<T | null>;
  /** The list for `key` was read some other way: what is kept here is no longer the last word. */
  drop(key: string): void;
}

export function createMarkedReads(options: { maxAgeMs: number; now: () => number }): MarkedReads {
  const kept = new Map<string, { mark: string; at: number; value: unknown }>();
  return {
    async get<T>(key: string, mark: ReadMark | null, load: () => Promise<T | null>, keeps: (value: T) => boolean = () => true) {
      const at = options.now();
      const hit = kept.get(key);
      if (mark !== null && hit !== undefined && hit.mark === mark.mark && at - hit.at < options.maxAgeMs) return hit.value as T;
      const value = await load();
      if (value !== null && mark?.settled === true && keeps(value)) kept.set(key, { mark: mark.mark, at, value });
      else kept.delete(key);
      return value;
    },
    drop(key) {
      kept.delete(key);
    },
  };
}
