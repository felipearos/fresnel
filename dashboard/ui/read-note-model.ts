/**
 * The line a panel draws above data it keeps after a failed read (#619): old
 * data must not pass for current. React-free, so its wording is tested
 * without a DOM.
 */
import type { Read } from "./query-reads";

/**
 * Null when there is nothing to add: the read is fine, or it failed with
 * nothing to keep and the panel shows the error alone. `kept`: the panel still
 * draws the answer of another filter or page, whose age this read cannot say.
 */
export function readNote(read: Read<unknown>, time: (at: Date) => string, kept = false): string | null {
  if (read.state !== "error") return null;
  if (read.data === null) {
    return kept ? `This filter or page could not be loaded: ${read.message}. Showing the last answer.` : null;
  }
  // A remote snapshot is as old as the machine's push, not as our fetch of it: the header stamp's rule.
  const from = read.snapshotAt ?? read.at;
  return `Stale${from === undefined ? "" : ` since ${time(from)}`}; the latest read failed: ${read.message}`;
}
