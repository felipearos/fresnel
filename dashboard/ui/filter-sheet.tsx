/**
 * One Filter button for all of a page's filters (#994): it says how many are
 * on, and opens them in the bottom sheet. A pick applies at once; the page
 * holds what is chosen (`filter-sheet-model.ts`).
 */
import { useId } from "react";
import { Circle, CircleCheck, ListFilter, Square, SquareCheck, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { DetailSheet, type DetailSheetTexts } from "./detail-sheet";
import { activeFilters, choicesOf, chosenOf, FILTER_SHEET_TEXTS, type FilterGroup, type FilterSheetTexts } from "./filter-sheet-model";
import { useDetailSheet } from "./use-detail-sheet";

export interface FilterSheetProps {
  /** Tells this sheet apart from another one of the same page. */
  id: string;
  groups: readonly FilterGroup[];
  /** How many results the filters leave now. */
  count: number;
  /** One call for all groups: a page that keeps its filters in one object would lose all but the last of several. Absent, there is nothing to clear: the sheet only sorts. */
  onClear?: () => void;
  /** The button's mark, for a sheet that does not filter. */
  icon?: LucideIcon;
  texts?: Partial<FilterSheetTexts & DetailSheetTexts>;
  /** After the sheet is gone, when the page's scroll has been put back: the moment to move it. */
  onClosed?: () => void;
  className?: string;
}

function GroupChoices({ group }: { group: FilterGroup }) {
  const label = useId();
  const chosen = chosenOf(group);
  const [On, Off] = group.kind === "many" ? [SquareCheck, Square] : [CircleCheck, Circle];
  const chips = choicesOf(group).map(({ value, label: words, count }) => {
    const Icon = chosen.includes(value) ? On : Off;
    return (
      <ToggleGroupItem
        key={value}
        value={value}
        data-slot="filter-choice"
        className="h-auto min-h-11 max-w-full shrink gap-2 px-3 py-2 text-left whitespace-normal data-[state=on]:border-foreground data-[state=on]:bg-accent"
      >
        {/* Always there, so a pick never moves the chips after it. */}
        <Icon aria-hidden />
        {/* Inline inside, so the space between the two is a real one. */}
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {words}
          {count !== undefined && (
            <>
              {" "}
              <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
            </>
          )}
        </span>
      </ToggleGroupItem>
    );
  });
  const look = { "aria-labelledby": label, variant: "outline", spacing: 2, className: "w-full flex-wrap gap-2" } as const;
  return (
    <div className="space-y-2">
      <div id={label} className="text-sm font-medium [overflow-wrap:anywhere]">
        {group.label}
      </div>
      {group.kind === "many" ? (
        <ToggleGroup {...look} type="multiple" value={[...group.value]} onValueChange={group.onChange}>
          {chips}
        </ToggleGroup>
      ) : (
        // "" is the chosen one tapped again: one is always chosen, so it stays.
        <ToggleGroup {...look} type="single" value={group.value} onValueChange={(value) => value !== "" && group.onChange(value)}>
          {chips}
        </ToggleGroup>
      )}
    </div>
  );
}

export function FilterSheet({ id, groups, count, onClear, icon: Icon = ListFilter, texts, onClosed, className }: FilterSheetProps) {
  const words = { ...FILTER_SHEET_TEXTS, ...texts };
  const sheet = useDetailSheet(id);
  const { onOpen, record } = sheet.row("filters");
  const active = activeFilters(groups);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-slot="filter-button"
        data-record={record}
        aria-haspopup="dialog"
        aria-label={active > 0 ? `${words.filter}, ${words.active(active)}` : words.filter}
        onClick={onOpen}
        // A height, not a least one: `phone.css` sets a lower least height on many pages, and outranks this.
        className={cn("h-11", className)}
      >
        <Icon aria-hidden />
        {words.filter}
        {active > 0 && (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground tabular-nums">{active}</span>
        )}
      </Button>
      <DetailSheet sheet={sheet} find={() => groups} texts={texts} onClosed={onClosed}>
        {(shown) => ({
          title: words.title,
          body: (
            <div className="space-y-5">
              {shown.map((group) => (
                <GroupChoices key={group.id} group={group} />
              ))}
            </div>
          ),
          foot: (
            <>
              {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
              <div role="status" className="flex min-h-11 min-w-0 flex-1 items-center justify-center text-center text-sm text-muted-foreground">
                {count > 0 ? (
                  <Button type="button" className="min-h-11 w-full" onClick={sheet.close}>
                    {words.show(count)}
                  </Button>
                ) : (
                  words.none
                )}
              </div>
              {/* Never disabled: its own tap would disable it, and the focus would be lost. */}
              {onClear !== undefined && (
                <Button type="button" variant="outline" className="min-h-11" onClick={onClear}>
                  {words.clear}
                </Button>
              )}
            </>
          ),
        })}
      </DetailSheet>
    </>
  );
}
