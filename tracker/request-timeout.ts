/**
 * The time limit on one request to a keyed tracker. A connection that is
 * accepted and never answered would otherwise hold a loop for as long as the
 * other end keeps it open, with nobody watching.
 */

export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Run `request` under one limit. `request` passes the signal to `fetch` and
 * reads the body before it resolves, so a body that stalls is under the limit
 * too. At the limit the connection is dropped and `timedOut` makes the error;
 * any other failure is rethrown as it came.
 */
export async function withRequestTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timedOut: (limitSeconds: number) => Error,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await request(signal);
  } catch (error) {
    // The signal, not the error: its name and message differ between Node and Bun.
    if (signal.aborted) throw timedOut(timeoutMs / 1000);
    throw error;
  }
}
