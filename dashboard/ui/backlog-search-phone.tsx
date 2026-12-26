/**
 * The search row of a phone's Backlog (#1006): the search box and one Filter
 * button, and under them a chip for each filter that is on. The page holds
 * what is typed and chosen; which filters are on is decided in
 * `backlog-model.ts`.
 */
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { activeBacklogFilters, EVERY_REPO, repoWord, SHOW_LABEL, TREE_SHOWS, type TreeShow } from "./backlog-model";
import { FilterSheet } from "./filter-sheet";
import type { FilterGroup } from "./filter-sheet-model";
import { SearchBox } from "./pager";

export type BacklogMode = "tree" | "buckets";

export interface PhoneSearchProps {
  query: string;
  onQuery: (query: string) => void;
  /** The repositories to choose from; none in a project of one. */
  repos: readonly string[];
  repo: string;
  onRepo: (repo: string) => void;
  show: TreeShow;
  onShow: (show: TreeShow) => void;
  /** How many results By spec has under one choice of Show. */
  showCount: (show: TreeShow) => number;
  mode: BacklogMode;
  onMode: (mode: BacklogMode) => void;
  /** How many results By state has. */
  stateCount: number;
  onClear: () => void;
}

/** For a button that goes with the filter it takes off. Not to the search box: that would open the keyboard. */
export const focusFilterButton = (): void =>
  document.querySelector<HTMLElement>('[data-search-row] [data-slot="filter-button"]')?.focus({ preventScroll: true });

export function PhoneSearch({ query, onQuery, repos, repo, onRepo, show, onShow, showCount, mode, onMode, stateCount, onClear }: PhoneSearchProps) {
  const groups: FilterGroup[] = [];
  if (repos.length > 0) {
    const choices = repos.map((value) => ({ value, label: repoWord(value) }));
    groups.push({ id: "repo", label: "Repository", kind: "one", rest: EVERY_REPO, value: repo, choices, onChange: onRepo });
  }
  if (mode === "tree") {
    const choices = TREE_SHOWS.map((value) => ({ value, label: SHOW_LABEL[value], count: showCount(value) }));
    groups.push({ id: "show", label: "Show", kind: "one", rest: "open", value: show, choices, onChange: (value) => onShow(value as TreeShow) });
  }
  groups.push({
    id: "group",
    label: "Group by",
    kind: "sort",
    value: mode,
    choices: [
      { value: "tree", label: "Spec" },
      { value: "buckets", label: "State" },
    ],
    onChange: (value) => onMode(value as BacklogMode),
  });
  const active = activeBacklogFilters({ repo, show, mode });
  return (
    <>
      <div data-search-row className="flex items-center gap-2">
        <SearchBox value={query} onChange={onQuery} placeholder="Number or title" label="Search the backlog" className="min-w-0 flex-1 [&_input]:h-11" />
        <FilterSheet id="backlog-filters" groups={groups} count={mode === "tree" ? showCount(show) : stateCount} onClear={onClear} className="shrink-0" />
      </div>
      {active.length > 0 && (
        <ul aria-label="Active filters" className="flex flex-wrap gap-2">
          {active.map(({ id, label }) => (
            <li key={id} className="min-w-0">
              <Button
                type="button"
                variant="outline"
                aria-label={`Remove filter: ${label}`}
                className="h-11 max-w-full gap-1.5 px-3 font-normal"
                onClick={() => {
                  if (id === "repo") onRepo(EVERY_REPO);
                  else onShow("open");
                  focusFilterButton();
                }}
              >
                <span className="truncate">{label}</span>
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The place of the row while the backlog is read: there is nothing to search yet. */
export function PhoneSearchLoading() {
  return (
    <div aria-hidden className="flex gap-2">
      <Skeleton className="h-11 flex-1" />
      <Skeleton className="h-11 w-20 shrink-0" />
    </div>
  );
}
