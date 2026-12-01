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

export interface LineupDraft {
  /** `JSON.stringify` of the read's config the draft was edited from. */
  base: string;
  config: JsonObject;
  /** Changed cells, as the save bar counts them; at least 1 for a kept draft. */
  changes: number;
}

const drafts = new Map<string, LineupDraft>();
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) listener();
};

export function lineupDraft(loop: string): LineupDraft | undefined {
  return drafts.get(loop);
}

/** Keep `draft` for `loop`, or forget it with `null`. */
export function keepLineupDraft(loop: string, draft: LineupDraft | null): void {
  const current = drafts.get(loop);
  if (draft === null) {
    if (current === undefined) return;
    drafts.delete(loop);
  } else {
    if (current !== undefined && current.base === draft.base && current.changes === draft.changes
      && JSON.stringify(current.config) === JSON.stringify(draft.config)) return;
    drafts.set(loop, draft);
  }
  notify();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** How many unsaved changes `loop` has waiting, 0 when none. */
export function useLineupDraftCount(loop: string): number {
  return useSyncExternalStore(subscribe, () => drafts.get(loop)?.changes ?? 0, () => 0);
}
