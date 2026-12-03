/**
 * The open project's unsent settings edits per section, shared between the
 * Settings page that holds the draft and the Settings sidebar that flags the
 * sections they are on. The page sits under the router's outlet and the
 * sidebar beside it, so neither can hand the other a prop.
 *
 * Browser memory only: the draft itself lives in the page, and this is just
 * the count it last reported, cleared when the page unmounts.
 */
import { useSyncExternalStore } from "react";

import type { ProjectSectionId } from "./settings-sections";

export type SectionChanges = Partial<Record<ProjectSectionId, number>>;

const EMPTY: SectionChanges = {};
let current: SectionChanges = EMPTY;
const listeners = new Set<() => void>();

const same = (a: SectionChanges, b: SectionChanges): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<ProjectSectionId>;
  for (const key of keys) if ((a[key] ?? 0) !== (b[key] ?? 0)) return false;
  return true;
};

/** Records the page's counts; a report equal to the last one notifies nobody. */
export function reportSectionChanges(next: SectionChanges): void {
  if (same(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useSectionChanges(): SectionChanges {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => EMPTY,
  );
}
