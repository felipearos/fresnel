/**
 * What a page's filter sheet decides (#994), without drawing it: how many
 * filters are on, and which choices a group shows. `filter-sheet.tsx` draws
 * the answers.
 */

export interface FilterChoice {
  /** Never empty: "" is how the toggle group says that nothing is chosen. */
  value: string;
  label: string;
  /** How many results it has. */
  count?: number;
}

export type FilterGroup = {
  id: string;
  label: string;
  choices: readonly FilterChoice[];
} & (
  | {
      kind: "one";
      value: string;
      /** The choice that filters nothing, such as "all". */
      rest: string;
      onChange: (value: string) => void;
    }
  /** None chosen filters nothing. */
  | { kind: "many"; value: readonly string[]; onChange: (value: string[]) => void }
  /** Orders the results, never filters them. */
  | { kind: "sort"; value: string; onChange: (value: string) => void }
);

/** The words of the button and its sheet. A page can set them, since one is in Spanish. */
export interface FilterSheetTexts {
  /** The button. */
  filter: string;
  /** What a screen reader says after the button's word. */
  active: (count: number) => string;
  title: string;
  show: (count: number) => string;
  /** Instead of Show, when nothing matches. */
  none: string;
  clear: string;
}

export const FILTER_SHEET_TEXTS: FilterSheetTexts = {
  filter: "Filter",
  active: (count) => `${count} active`,
  title: "Filters",
  show: (count) => `Show ${count}`,
  none: "No results",
  clear: "Clear",
};

/** How many groups filter. Two choices of one group are one filter. */
export function activeFilters(groups: readonly FilterGroup[]): number {
  return groups.filter((group) => {
    if (group.kind === "one") return group.value !== group.rest;
    return group.kind === "many" && group.value.length > 0;
  }).length;
}

/** The chosen values of a group, of any kind. */
export function chosenOf(group: FilterGroup): readonly string[] {
  return group.kind === "many" ? group.value : [group.value];
}

/**
 * The choices to draw. A chosen value the page's data no longer has gets one at
 * the end: it still filters, and without a choice it could not be taken off.
 */
export function choicesOf(group: FilterGroup): FilterChoice[] {
  const known = new Set(group.choices.map(({ value }) => value));
  const missing = [...new Set(chosenOf(group))].filter((value) => !known.has(value));
  return [...group.choices, ...missing.map((value) => ({ value, label: value }))];
}
