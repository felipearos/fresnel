/**
 * The line a panel draws above data it keeps after a failed read (#619): old
 * data must not pass for current. React-free, so its wording is tested
 * without a DOM.
 */
import type { Read } from "./query-reads";

/**
 * Null when there is nothing to add: the read is fine, or it failed with
 * nothing to keep and the panel shows the error alone. `last`: the read whose
 * answer the panel still draws while `read`, a new filter or page, has none of
 * its own. Its line stays until `read` settles, since nothing has answered yet.
 */
export function readNote(read: Read<unknown>, time: (at: Date) => string, last: Read<unknown> | null = null): string | null {
  if (read.state === "loading") return last === null ? null : readNote(last, time);
  if (read.state === "ready") return null;
  if (read.data === null) {
    return last === null ? null : `This filter or page could not be loaded: ${read.message}. Showing the last answer.`;
  }
  // When the page last read it well, not a remote snapshot's push time: the
  // bridge pushes only what changed, so a quiet feed's push may be days older
  // than a good read. Except when the machine itself can no longer read it
  // (#622): the page's reads prove nothing then, and `at` is the push time. It
  // is when the data last changed, not when it went stale, so it is not "since".
  const age = read.at === undefined ? "Stale" : read.pushed ? `Data from ${time(read.at)}` : `Stale since ${time(read.at)}`;
  return `${age}; the latest read failed: ${read.message}`;
}
