/**
 * The lineup editor's own rebase rule for the form draft session (#333).
 *
 * The draft is the whole project view of `models.json`, but the operator edits
 * one loop's block (or `default`) at a time. The session's built-in rule keeps
 * an edited draft whole through a newer read, so a block someone else changed
 * meanwhile would ride along at its old value and a save would undo it. Per
 * top-level key instead: a key the draft did not change since `from` takes the
 * newer read's value; a key it changed (or removed) keeps the draft's.
 */
import type { JsonObject } from "../../lineup/contracts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function rebaseLineupDraft(draft: JsonObject, from: JsonObject, to: JsonObject): JsonObject {
  // An unchanged file leaves the draft as it is, edits and key order alike.
  if (same(from, to)) return draft;
  const next: JsonObject = {};
  for (const key of new Set([...Object.keys(to), ...Object.keys(draft), ...Object.keys(from)])) {
    const edited = !same(draft[key], from[key]);
    const value = edited ? draft[key] : to[key];
    if (value !== undefined) next[key] = structuredClone(value);
  }
  return next;
}
