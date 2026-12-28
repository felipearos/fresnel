/**
 * A project's runtime read, kept for a few seconds (#66, #1273).
 *
 * The page asks `/api/loops` and then `/api/controls` back to back, and each
 * read runs every loop's status, so the last successful read answers the next
 * request while it is young enough. The rules around that:
 *
 * - a read that began before a write is never served to a caller after it;
 * - an older read that settles late does not replace a newer one;
 * - a failed read is never kept;
 * - the change stream never joins a read that began before the file event it
 *   answers.
 *
 * No timers and no processes: the adapter does the reading. The kept snapshot
 * is shared across callers, who must never write into it.
 */
import type { RalphAdapter } from "./adapter";
import type { RuntimeSnapshot } from "./contracts";

export interface RuntimeReadsOptions {
  /** How long a successful read is reused, from when it started; `0` reads afresh each time. */
  reuseMs: number;
  /**
   * A monotonic clock, in milliseconds. Never the clock the pages are drawn
   * from: tests freeze that one, and a frozen clock would never let a kept
   * read expire.
   */
  now?: () => number;
}

export interface RuntimeReads {
  /** The kept read while it is young enough, else a new one. */
  read(): Promise<RuntimeSnapshot>;
  /** Waits out a read already on its way, then reads afresh: for a caller that answers a change. */
  readAfterChange(): Promise<RuntimeSnapshot>;
  /** Something was written, or is about to be: nothing read before now is served again. */
  forget(): void;
}

export function createRuntimeReads(
  adapter: Pick<RalphAdapter, "read" | "invalidate">,
  { reuseMs, now = () => performance.now() }: RuntimeReadsOptions,
): RuntimeReads {
  // The adapter read on the wire, if any. The adapter shares one read between
  // overlapping callers, so `readAfterChange` must not join one that began
  // before the change it answers: it would see the old state.
  let reading: Promise<RuntimeSnapshot> | null = null;
  // The last successful read and when it started. `generation` moves on every
  // write, so a read that began before one cannot be kept after it.
  let kept: { runtime: RuntimeSnapshot; startedMs: number } | null = null;
  let generation = 0;
  // When, and in which generation, each adapter read began. The adapter hands
  // an overlapping caller the read already on the wire, so a caller's own
  // start says nothing: a read that began before a write, joined after it,
  // must still carry the write's old generation and its real start, or it
  // would be kept as fresh.
  const origins = new WeakMap<Promise<RuntimeSnapshot>, { startedMs: number; generation: number }>();

  const readFresh = (rejoin = true): Promise<RuntimeSnapshot> => {
    const pending = adapter.read();
    let origin = origins.get(pending);
    if (rejoin && origin !== undefined && origin.generation !== generation) {
      // The read on the wire began before a write: its claims may show the
      // labels the write just moved. Wait it out and read once more, rather
      // than hand a post-write caller the pre-write answer. Once only, so an
      // adapter that keeps handing back the same promise cannot spin.
      const again = (): Promise<RuntimeSnapshot> => readFresh(false);
      return pending.then(again, again);
    }
    if (origin === undefined) {
      origin = { startedMs: now(), generation };
      origins.set(pending, origin);
    }
    const { startedMs, generation: startedIn } = origin;
    reading = pending;
    void pending.then(
      (runtime) => {
        if (reading === pending) reading = null;
        // An older read settling late must not replace a newer kept one.
        if (reuseMs > 0 && startedIn === generation && (kept === null || kept.startedMs <= startedMs)) {
          kept = { runtime, startedMs };
        }
      },
      () => {
        if (reading === pending) reading = null;
      },
    );
    return pending;
  };

  return {
    read() {
      if (kept !== null && now() - kept.startedMs < reuseMs) return Promise.resolve(kept.runtime);
      return readFresh();
    },
    async readAfterChange() {
      while (reading !== null) {
        try {
          await reading;
        } catch {
          // The earlier caller reports its own failure.
        }
      }
      // Past the reuse window: the result is what the next `read` reuses.
      return readFresh();
    },
    forget() {
      kept = null;
      generation += 1;
      // The adapter keeps the open-issue list for a TTL; a write may have just
      // moved a label, so it must be read afresh, not served stale.
      adapter.invalidate?.();
    },
  };
}
