/**
 * What a page tells the frame around it (#990), without React: the prose the
 * header's help button shows, and the data that is still on the screen after
 * its read failed. The frame's pieces are `page-frame.tsx`.
 */
import type { Read } from "./query-reads";

/** What the parts of a page have said, by who said it, in the order they first spoke. */
export interface Notes<T> {
  /** `null` takes back what `key` said. */
  say(key: string, value: T | null): void;
  /** The same array until something changes, as `useSyncExternalStore` needs. */
  all(): readonly T[];
  subscribe(listener: () => void): () => void;
}

export function createNotes<T>(same: (a: T, b: T) => boolean = Object.is): Notes<T> {
  const said = new Map<string, T>();
  const listeners = new Set<() => void>();
  let all: readonly T[] = [];
  return {
    say(key, value) {
      const before = said.get(key);
      if (value === null ? before === undefined : before !== undefined && same(before, value)) return;
      if (value === null) said.delete(key);
      else said.set(key, value);
      all = [...said.values()];
      for (const listener of listeners) listener();
    },
    all: () => all,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Data still drawn after a failed read; `at` is when it was read, null when nobody can say. */
export interface OldData {
  at: Date | null;
}

export const sameOldData = (a: OldData, b: OldData): boolean => a.at?.getTime() === b.at?.getTime();

/** The old data a read leaves on the screen: null while it is good, loading, or failed with nothing to show. */
export function oldDataOf(read: Read<unknown>): OldData | null {
  return read.state === "error" && read.data !== null ? { at: read.at ?? null } : null;
}

/**
 * The same for a panel that keeps `last`, the answer of another filter or
 * page, while `read` has none of its own: that data is old once `read` has
 * failed, however good the read it came from was.
 */
export function oldDataBehind(read: Read<unknown>, last: Read<unknown> | null): OldData | null {
  const own = oldDataOf(read);
  if (own !== null || last === null || read.state === "ready") return own;
  if (read.state === "error" && last.state === "ready") return { at: last.at };
  return oldDataOf(last);
}

/** The oldest of them, the one the line names; one of unknown age only when no other has a time. */
export function oldest(list: readonly (OldData | null)[]): OldData | null {
  let found: OldData | null = null;
  for (const entry of list) {
    if (entry === null) continue;
    if (found === null || found.at === null || (entry.at !== null && entry.at < found.at)) found = entry;
  }
  return found;
}

/** How the frame writes a moment: `TimeFormat` in the shell, Chile's clock on the intake. */
export interface FrameClock {
  date(at: Date): string;
  time(at: Date): string;
  dayTime(at: Date): string;
}

/** "10:42", or with its day when that is not today: a page left open overnight shows yesterday's data. */
export function oldDataTime(old: OldData, now: Date, clock: FrameClock): string | null {
  if (old.at === null) return null;
  return clock.date(old.at) === clock.date(now) ? clock.time(old.at) : clock.dayTime(old.at);
}

/** The line's words; a page in another language brings its own. */
export const oldDataWords = (time: string | null): string =>
  time === null ? "Old data, the last read failed" : `Data from ${time}, the last read failed`;
