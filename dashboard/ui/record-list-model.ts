/**
 * What a record row and its list decide (#993), without drawing it: which
 * items show before "Show all", which facts there are to draw, and how full
 * the bar is. `record-row.tsx` draws the answers.
 */
import type { ReactNode } from "react";

export interface RecordGroup<T> {
  heading?: string;
  items: readonly T[];
}

export interface ShownGroups<T> {
  /** The groups to draw, in order; one with no row to show is left out. */
  groups: RecordGroup<T>[];
  /** Every item of every group, shown or not. */
  total: number;
  /** How many items are not drawn now. */
  hidden: number;
  /** Whether `first` cuts this list at all: the button stays while all is shown, to fold it again. */
  foldable: boolean;
}

/** The words of the list's button. A page can set them, since one is in Spanish. */
export interface RecordListTexts {
  showAll: (total: number) => string;
  showFewer: string;
}

export const RECORD_LIST_TEXTS: RecordListTexts = {
  showAll: (total) => `Show all ${total}`,
  showFewer: "Show fewer",
};

/**
 * The first `first` items across the groups, or every one with `all`. A
 * `first` that is no count (0, negative, NaN) shows all: a list that hides
 * everything would read as an empty one.
 */
export function shownGroups<T>(groups: readonly RecordGroup<T>[], first: number | undefined, all: boolean): ShownGroups<T> {
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const asked = Math.floor(first ?? Number.NaN);
  const limit = Number.isFinite(asked) && asked > 0 ? asked : total;
  const foldable = total > limit;

  let left = all ? total : limit;
  const shown: RecordGroup<T>[] = [];
  for (const group of groups) {
    const items = group.items.slice(0, left);
    left -= items.length;
    if (items.length > 0) shown.push({ ...group, items });
  }
  return { groups: shown, total, hidden: foldable && !all ? total - limit : 0, foldable };
}

/** The facts that draw something. React draws nothing for these empties, but the dot beside one would stay. */
export function presentFacts(facts: readonly ReactNode[] = []): ReactNode[] {
  return facts.filter((fact) => fact !== null && fact !== undefined && typeof fact !== "boolean" && fact !== "");
}

/** How full the bar is, 0 to 1. A share of nothing (0 / 0) is an empty bar. */
export function barShare(value: number): number {
  return Number.isNaN(value) ? 0 : Math.min(1, Math.max(0, value));
}
