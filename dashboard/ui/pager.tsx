/**
 * The controls a long list draws: a search box and a pager. Every decision is
 * in `pager-model.ts`; this file only draws.
 */
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { Page } from "./pager-model";

/**
 * One height, radius and type size for every control in a filter bar, so the
 * chips, dropdowns and search box line up wherever a list draws them.
 */
const CONTROL = "h-[34px] rounded-lg text-sm";

/** On a phone the chips are 32px for a thumb, and their frame adds 6: the other controls match it. */
const PHONE_HEIGHT = "max-md:h-[38px]";

/** A compact search box with a clear button. */
export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-full sm:w-56", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value !== "") {
            event.stopPropagation();
            onChange("");
          }
        }}
        placeholder={placeholder}
        aria-label={label}
        // Under 16px an iPhone zooms the page in when the field takes focus.
        className={cn(CONTROL, PHONE_HEIGHT, "pr-7 pl-8 max-md:pr-9 max-md:text-base md:text-sm [&::-webkit-search-cancel-button]:hidden")}
      />
      {value !== "" && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground max-md:right-0.5 max-md:grid max-md:size-8 max-md:place-items-center"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

/** A row of segmented filter chips, each with its count. */
export function FilterChips<V extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: V; label: string; count?: number }[];
  value: V;
  onChange: (value: V) => void;
  label: string;
}) {
  return (
    <div className={cn(CONTROL, "inline-flex items-center gap-0.5 border p-0.5 max-md:h-auto max-md:flex-wrap")} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-full rounded-md px-2.5 text-sm transition-colors max-md:h-8 max-md:whitespace-nowrap",
            value === option.value ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
          {option.count !== undefined && <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** "21–30 of 439" and the previous and next buttons; nothing when everything fits on one page. */
export function Pager<T>({
  page,
  onPage,
  noun,
  className,
}: {
  page: Page<T>;
  onPage: (page: number) => void;
  noun: string;
  className?: string;
}) {
  if (page.pages <= 1) return null;
  return (
    <nav aria-label={`${noun} pages`} className={cn("flex items-center justify-end gap-2 text-xs text-muted-foreground", className)}>
      <span className="tabular-nums">
        {page.from}–{page.to} of {page.total} {noun}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 max-md:size-8"
        aria-label="Previous page"
        disabled={page.page === 0}
        onClick={() => onPage(page.page - 1)}
      >
        <ChevronLeft className="size-3.5" />
      </Button>
      <span className="tabular-nums">
        {page.page + 1} / {page.pages}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 max-md:size-8"
        aria-label="Next page"
        disabled={page.page >= page.pages - 1}
        onClick={() => onPage(page.page + 1)}
      >
        <ChevronRight className="size-3.5" />
      </Button>
    </nav>
  );
}

const EVERY = "__every__";

/** A dropdown over one field's values, with "every" on top and each value's count. */
export function FacetSelect({
  label,
  every,
  value,
  options,
  onChange,
}: {
  label: string;
  every: string;
  value: string | null;
  options: { value: string; count?: number }[];
  onChange: (value: string | null) => void;
}) {
  return (
    <Select value={value ?? EVERY} onValueChange={(next) => onChange(next === EVERY ? null : next)}>
      <SelectTrigger size="sm" className={cn(CONTROL, "w-auto min-w-28 data-[size=sm]:h-[34px] max-md:data-[size=sm]:h-[38px]")} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={EVERY} className="text-sm">
          {every}
        </SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="text-sm">
            {option.value}
            {option.count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{option.count}</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
