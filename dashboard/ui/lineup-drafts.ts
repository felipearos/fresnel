/**
 * Unsaved lineup edits, kept per loop while the Models sheet is closed.
 *
 * The editor lives inside a sheet that unmounts on close, so without this an
 * Esc or a click outside threw the operator's edits away. A draft is kept for
 * this page only (a reload drops it) and only against the file it was made
 * from: `base` is that read's config, and a draft whose base no longer matches
 * what the file holds is dropped rather than replayed over someone else's save.
 */
import { useSyncExternalStore } from "react";

import type { JsonObject } from "../../lineup/contracts";
import { screenProject } from "./screen-project";

export interface LineupDraft {
  /** `JSON.stringify` of the read's config the draft was edited from. */
  base: string;
  config: JsonObject;
  /** Changed cells, as the save bar counts them; at least 1 for a kept draft. */
  changes: number;
}

const drafts = new Map<string, LineupDraft>();

/**
 * Where a loop's draft is kept: loop names repeat across projects, so the
 * project on screen is part of the key, or one project's edits would show on,
 * and be dropped by, another's same-named loop.
 */
export const lineupDraftKey = (loop: string): string => `${screenProject() ?? ""}/${loop}`;
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) listener();
};

export function lineupDraft(key: string): LineupDraft | undefined {
  return drafts.get(key);
}

/** Keep `draft` under `key` (from `lineupDraftKey`), or forget it with `null`. */
export function keepLineupDraft(key: string, draft: LineupDraft | null): void {
  const current = drafts.get(key);
  if (draft === null) {
    if (current === undefined) return;
    drafts.delete(key);
  } else {
    if (current !== undefined && current.base === draft.base && current.changes === draft.changes
      && JSON.stringify(current.config) === JSON.stringify(draft.config)) return;
    drafts.set(key, draft);
  }
  notify();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** How many unsaved changes `loop`, in the project on screen, has waiting; 0 when none. */
export function useLineupDraftCount(loop: string): number {
  const key = lineupDraftKey(loop);
  return useSyncExternalStore(subscribe, () => drafts.get(key)?.changes ?? 0, () => 0);
}

/**
 * The run a saved lineup change is still waiting on, per loop: the
 * orchestrator reads the lineup only when the loop starts, so a save that
 * changed it leaves the run already going on the previous one. The run is
 * named so a restart (a new run) clears it without anyone having to; like a
 * draft it is kept for this page only, since nothing on disk records which
 * lineup a run started with.
 */
const restarts = new Map<string, string>();

/** Remember that `run` of `loop` is on the previous lineup; `null` forgets it. */
export function keepLineupRestart(loop: string, run: string | null): void {
  const key = lineupDraftKey(loop);
  if (run === null ? !restarts.has(key) : restarts.get(key) === run) return;
  if (run === null) restarts.delete(key);
  else restarts.set(key, run);
  notify();
}

/** The run of `loop` a saved lineup change waits on, or null when none does. */
export function useLineupRestart(loop: string): string | null {
  const key = lineupDraftKey(loop);
  return useSyncExternalStore(subscribe, () => restarts.get(key) ?? null, () => null);
}
