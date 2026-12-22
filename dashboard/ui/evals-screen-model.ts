/**
 * What each Evals screen shows for its read (#643): "nothing here" is a claim
 * only an answered read can make, so the five screens decide it here instead
 * of each reading an absent list as an empty one. React-free, so every state
 * is tested without a DOM.
 */
import type { Read } from "./query-reads";

/** `stale`: the latest read failed and the view is an earlier one's; `readNote` words the line that says so. */
export type EvalsScreen<V> =
  | { show: "loading"; view: null; stale: false }
  | { show: "failed"; view: null; stale: false; message: string }
  | { show: "problem"; view: V; stale: boolean; problem: string }
  | { show: "pending" | "empty" | "rows"; view: V; stale: boolean };

/** `pending` is on the Suggestions view only: its first run is still reading, so no rows says nothing yet. */
export function evalsScreen<V extends { problem: string | null; pending?: boolean }>(read: Read<V>, rows: (view: V) => number): EvalsScreen<V> {
  if (read.state === "loading") return { show: "loading", view: null, stale: false };
  if (read.state === "error" && read.data === null) return { show: "failed", view: null, stale: false, message: read.message };
  const view = read.data as V;
  const stale = read.state === "error";
  if (view.problem !== null) return { show: "problem", view, stale, problem: view.problem };
  if (view.pending === true) return { show: "pending", view, stale };
  return { show: rows(view) === 0 ? "empty" : "rows", view, stale };
}
