/**
 * The search row of a phone's Backlog (#1006): the search box and one Filter
 * button, and under them a chip for each filter that is on. The page holds
 * what is typed and chosen; which filters are on is decided in
 * `backlog-model.ts`.
 */
import { useRef } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { BacklogFilter } from "./backlog-model";
import { FilterSheet, type FilterSheetProps } from "./filter-sheet";
import { SearchBox } from "./pager";

export interface PhoneSearchProps extends Pick<FilterSheetProps, "groups" | "count" | "onClear"> {
  query: string;
  onQuery: (query: string) => void;
  active: readonly BacklogFilter[];
  onRemove: (filter: BacklogFilter["id"]) => void;
}

export function PhoneSearch({ query, onQuery, groups, count, onClear, active, onRemove }: PhoneSearchProps) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={row} data-search-row className="flex items-center gap-2">
        <SearchBox value={query} onChange={onQuery} placeholder="Number or title" label="Search the backlog" className="min-w-0 flex-1 [&_input]:h-11" />
        <FilterSheet id="backlog-filters" groups={groups} count={count} onClear={onClear} className="shrink-0" />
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
                  onRemove(id);
                  // The chip goes with its filter. Not to the search box: that would open the keyboard.
                  row.current?.querySelector<HTMLElement>('[data-slot="filter-button"]')?.focus({ preventScroll: true });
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
