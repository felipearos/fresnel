/**
 * The wait before re-opening an `EventSource` the browser gave up on, shared
 * by the change stream (`live-stream.ts`) and the raw log (`output-stream.ts`).
 *
 * A source that got a non-stream answer (a 503, say) is CLOSED for good: the
 * browser never retries it. The page re-opens it itself, backing off, so one
 * bad answer does not leave the tab without a stream for its life.
 */

/** The first wait before re-opening, doubled per failure. */
const REOPEN_FIRST_MS = 5_000;
/** The longest wait the doubling reaches. */
const REOPEN_MAX_MS = 60_000;

/** The backoff's timer; real by default, injected by tests. */
export interface ReopenTimer {
  setTimeout?: ((fn: () => void, ms: number) => unknown) | undefined;
  clearTimeout?: ((handle: unknown) => void) | undefined;
}

export interface ReopenBackoff {
  /** Run `reopen` after the current wait and double the next one; does nothing while one is waiting. */
  schedule(reopen: () => void): void;
  /** Back to the first wait: the stream opened. */
  reset(): void;
  /** Drop the re-open that is waiting, if any. */
  cancel(): void;
}

export function createReopenBackoff({
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearTimer = (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
}: ReopenTimer = {}): ReopenBackoff {
  let timer: unknown = null;
  let waitMs = REOPEN_FIRST_MS;
  return {
    schedule(reopen) {
      if (timer !== null) return;
      const wait = waitMs;
      waitMs = Math.min(waitMs * 2, REOPEN_MAX_MS);
      timer = setTimer(() => {
        timer = null;
        reopen();
      }, wait);
    },
    reset() {
      waitMs = REOPEN_FIRST_MS;
    },
    cancel() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
