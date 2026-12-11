/**
 * The lineup editor's edits to a block's `reviewers` panel, kept out of
 * `lineup.tsx` so they are tested on their own. Every helper is pure: it
 * returns a new list or a new draft and never touches the one it was given.
 *
 * These helpers shape a draft; they do not judge it. A list the operator
 * builds here is refused or accepted by `models.ts --validate` through the
 * preview, so `reviewersOf` keeps what it can read of a malformed list
 * rather than refusing it.
 */
import type { JsonObject } from "../../lineup/contracts";

/**
 * Hand copies of `models/models.ts`'s own: the UI does not import harness
 * TypeScript. `dashboard/contract-parity.test.ts` fences them.
 */
export const REVIEW_AXES = ["correctness", "standards"] as const;
export type ReviewAxis = (typeof REVIEW_AXES)[number];
export const MAX_REVIEWERS = 6;
/** The axes `models.ts` gives an entry that names none. */
export const DEFAULT_AXES: readonly string[] = ["correctness"];
/** The axes an entry runs on, as the resolver reads it. */
export const axesOf = (entry: ReviewerEntry): readonly string[] => entry.axes ?? DEFAULT_AXES;
export const MAX_REVIEWER_FALLBACK = 2;

export interface ReviewerEntry {
  name: string;
  runner: string;
  model: string;
  effort?: string;
  /** Absent means the resolver's default, `DEFAULT_AXES`: left absent so an edit elsewhere never writes it. */
  axes?: string[];
  fallback?: string[];
}

export interface ReviewerPatch {
  name?: string;
  runner?: string;
  model?: string;
  /** null removes the key. */
  effort?: string | null;
  axes?: string[];
  /** null or an empty list removes the key. */
  fallback?: string[] | null;
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** An entry in the file's key order, absent optional keys left out. */
function ordered(entry: ReviewerEntry): ReviewerEntry {
  return {
    name: entry.name,
    runner: entry.runner,
    model: entry.model,
    ...(entry.effort !== undefined ? { effort: entry.effort } : {}),
    ...(entry.axes !== undefined ? { axes: [...entry.axes] } : {}),
    ...(entry.fallback !== undefined ? { fallback: [...entry.fallback] } : {}),
  };
}

/**
 * The block's panel as typed entries; null when the block names none. A
 * non-object entry is dropped and a non-string field reads as empty: the
 * validator, not this reader, says what is wrong with the list.
 */
export function reviewersOf(block: JsonObject): ReviewerEntry[] | null {
  if (!("reviewers" in block)) return null;
  const node = block.reviewers;
  if (!Array.isArray(node)) return [];
  return node.filter(isObject).map((raw) => {
    const entry: ReviewerEntry = {
      name: typeof raw.name === "string" ? raw.name : "",
      runner: typeof raw.runner === "string" ? raw.runner : "",
      model: typeof raw.model === "string" ? raw.model : "",
    };
    // An absent `axes` stays absent: the resolver reads it as correctness, and an empty list would be refused.
    if (raw.axes !== undefined) entry.axes = strings(raw.axes);
    if (typeof raw.effort === "string") entry.effort = raw.effort;
    if (Array.isArray(raw.fallback)) entry.fallback = strings(raw.fallback);
    return ordered(entry);
  });
}

/**
 * A new draft with `blockKey`'s `reviewers` set, or removed when `entries` is
 * null. Every other block and key is left as it was, in its place.
 *
 * A named loop with no block yet gets one created from `default`, complete,
 * the way `lineup.tsx`'s `ensureLoopBlock` creates one before a stage edit, so
 * a partial block is never written: over `stages` when given (the runtime's
 * list), else every key of `default` but its own panel. Removing the panel of
 * a loop with no block changes nothing.
 */
export function withReviewers(
  draft: JsonObject,
  blockKey: string,
  entries: readonly ReviewerEntry[] | null,
  stages?: readonly string[],
): JsonObject {
  const existing = draft[blockKey];
  if (!isObject(existing) && entries === null) return draft;
  let block: JsonObject;
  if (isObject(existing)) {
    block = { ...existing };
  } else if (blockKey === "default") {
    block = {};
  } else {
    const base = isObject(draft.default) ? draft.default : {};
    block = stages ? {} : clone(base);
    delete block.reviewers;
    for (const stage of stages ?? []) {
      // As `ensureLoopBlock`: each runtime stage `default` names, dotted ones (`review.spec`) nested.
      const parts = stage.split(".");
      let source: unknown = base;
      for (const part of parts) source = isObject(source) ? source[part] : undefined;
      if (!isObject(source)) continue;
      const leaf = parts.pop() ?? stage;
      let node = block;
      for (const part of parts) node = isObject(node[part]) ? node[part] : (node[part] = {});
      node[leaf] = clone(source);
    }
  }
  if (entries === null) delete block.reviewers;
  else block.reviewers = entries.map(ordered);
  return { ...draft, [blockKey]: block };
}

/** A new reviewer at the end of the list, named so no other entry shares it. */
export function addReviewer(entries: readonly ReviewerEntry[]): ReviewerEntry[] {
  const taken = new Set(entries.map((entry) => entry.name));
  let n = entries.length + 1;
  while (taken.has(`reviewer-${n}`)) n++;
  return [
    ...entries.map(ordered),
    { name: `reviewer-${n}`, runner: "claude", model: "claude-opus-5-5", effort: "high", axes: ["correctness"] },
  ];
}

export function removeReviewer(entries: readonly ReviewerEntry[], index: number): ReviewerEntry[] {
  return entries.filter((_, at) => at !== index).map(ordered);
}

/** The list with entry `index` moved by `delta`, clamped to the ends. */
export function moveReviewer(entries: readonly ReviewerEntry[], index: number, delta: number): ReviewerEntry[] {
  const next = entries.map(ordered);
  if (index < 0 || index >= next.length) return next;
  const target = Math.max(0, Math.min(next.length - 1, index + delta));
  next.splice(target, 0, ...next.splice(index, 1));
  return next;
}

export function updateReviewer(entries: readonly ReviewerEntry[], index: number, patch: ReviewerPatch): ReviewerEntry[] {
  return entries.map((entry, at) => {
    if (at !== index) return ordered(entry);
    const next: ReviewerEntry = { ...entry, ...(entry.axes !== undefined ? { axes: [...entry.axes] } : {}) };
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.runner !== undefined) next.runner = patch.runner;
    if (patch.model !== undefined) next.model = patch.model;
    if (patch.effort !== undefined) {
      if (patch.effort === null) delete next.effort;
      else next.effort = patch.effort;
    }
    if (patch.axes !== undefined) next.axes = [...patch.axes];
    if (patch.fallback !== undefined) {
      if (patch.fallback === null || patch.fallback.length === 0) delete next.fallback;
      else next.fallback = [...patch.fallback];
    }
    return ordered(next);
  });
}

/**
 * Whether a resolver problem is about a `reviewers` panel rather than a stage
 * row: `models.ts --validate` names the key (`'reviewers'`, `'reviewers'[1].name`)
 * in every problem it finds in one, so the editor shows it beside the panel.
 */
export const isReviewersProblem = (problem: string): boolean => problem.includes("'reviewers");

/**
 * How many blocks' panels the draft changed from the file: one per block,
 * whatever the edit, so the save bar counts a panel edit as one change the
 * way it counts a stage cell. A block that is not an object reads as no panel.
 */
export function changedPanels(draft: JsonObject, base: JsonObject): number {
  const panel = (config: JsonObject, key: string): string => {
    const block = config[key];
    return JSON.stringify(isObject(block) ? reviewersOf(block) : null);
  };
  const keys = new Set([...Object.keys(draft), ...Object.keys(base)]);
  return [...keys].filter((key) => panel(draft, key) !== panel(base, key)).length;
}

/**
 * A fallback list as typed: comma- or line-separated ids, trimmed, empties
 * dropped. Not cut to `MAX_REVIEWER_FALLBACK`: a longer list is the
 * validator's to refuse, in words, rather than this parser's to lose.
 */
export const parseFallback = (text: string): string[] =>
  text.split(/[,\n]/).map((id) => id.trim()).filter((id) => id !== "");
