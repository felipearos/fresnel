/**
 * The placeholders a page draws where its data will go. A page draws what it
 * knows without a read at once (its intro, its headings, its card frames, its
 * table headers, its buttons, disabled until the read lands) and one of these
 * only in the slots a read fills, so it opens at its own shape rather than as
 * one grey block that the page then replaces. It never shows an empty state or
 * a zero before its read has answered, since that would read as the answer.
 *
 * The shapes stand inside `Loading`, which names the wait to a screen reader. A
 * shape for a screen in a chunk of its own lives outside that chunk, as those of
 * `split-loading.tsx` do.
 */
import type { ReactNode } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** Widths the placeholder lines cycle through, so a list does not read as a ruled block. */
const LINE_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-5/12", "w-7/12"] as const;

/** Announces a read in flight to a screen reader; the shapes inside are decoration. */
export function Loading({
  label = "Loading…",
  className,
  children,
  ...marks
}: { label?: string; className?: string; children: ReactNode } & { [mark: `data-${string}`]: string | boolean | undefined }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}</span>
      {/* The layout classes go here, beside the shapes they space: on the
          status element they would also space the hidden label. A `data-` mark
          says how that box is drawn, so it goes with them. */}
      <div aria-hidden="true" className={className} {...marks}>
        {children}
      </div>
    </div>
  );
}

/** Lines of text still to come: a paragraph, a note, a short description. */
export function SkeletonLines({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <Loading className={cn("space-y-2", className)}>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} className={cn("h-3.5", LINE_WIDTHS[index % LINE_WIDTHS.length])} />
      ))}
    </Loading>
  );
}

/** The rows of a divided list (`<ul className="divide-y">`): a title and a meta line each. */
export function SkeletonRows({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <Loading className={cn("divide-y", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className={cn("h-3.5", LINE_WIDTHS[index % LINE_WIDTHS.length])} />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-5 w-14 shrink-0 rounded-full" />
        </div>
      ))}
    </Loading>
  );
}

/** A table whose header is known before its rows: the real headings, placeholder cells. */
export function SkeletonTable({ columns, rows = 5, className }: { columns: readonly string[]; rows?: number; className?: string }) {
  return (
    <Loading data-page-box className={cn("overflow-x-auto rounded-xl border", className)}>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }, (_, row) => (
            <TableRow key={row} className="hover:bg-transparent">
              {columns.map((column, cell) => (
                <TableCell key={column}>
                  <Skeleton className={cn("h-3.5", cell === 0 ? "w-24" : LINE_WIDTHS[(row + cell) % LINE_WIDTHS.length])} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Loading>
  );
}

/** A card whose title is known before its body: the real title, placeholder rows. */
export function SkeletonCard({ title, rows = 3, className, children }: { title?: ReactNode; rows?: number; className?: string; children?: ReactNode }) {
  return (
    <Card className={cn("gap-4 py-5 shadow-none", className)}>
      <CardHeader className="px-5">
        {title === undefined ? <Skeleton className="h-4 w-32" /> : <CardTitle className="text-sm">{title}</CardTitle>}
      </CardHeader>
      <CardContent className="px-5">{children ?? <SkeletonRows count={rows} />}</CardContent>
    </Card>
  );
}

/** A grid of cards still to come, laid out as the page lays out the real ones. */
export function SkeletonCards({ count = 3, className, cardClassName }: { count?: number; className?: string; cardClassName?: string }) {
  return (
    <Loading className={cn("grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3", className)}>
      {Array.from({ length: count }, (_, index) => (
        <Card key={index} className={cn("gap-4 py-5 shadow-none", cardClassName)}>
          <CardHeader className="px-5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-40" />
          </CardHeader>
          <CardContent className="space-y-2 px-5">
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-2/3" />
          </CardContent>
        </Card>
      ))}
    </Loading>
  );
}

/** A row of headline figures whose labels are known before their values. */
export function SkeletonStats({ labels, className }: { labels: readonly string[]; className?: string }) {
  return (
    <Loading className={cn("flex flex-wrap items-center gap-x-8 gap-y-2", className)}>
      {labels.map((label) => (
        <div key={label} className="flex items-baseline gap-2">
          <Skeleton className="h-6 w-8 self-center" />
          <span className="text-sm text-muted-foreground">{label}</span>
        </div>
      ))}
    </Loading>
  );
}

/** A phone's `SummaryStrip` whose counters are known before their counts: one row, cut at the screen's edge. */
export function SkeletonStrip({ labels, className }: { labels: readonly string[]; className?: string }) {
  return (
    <Loading className={cn("flex h-11 gap-2 overflow-hidden", className)}>
      {labels.map((label) => (
        <div key={label} className="flex h-full shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm whitespace-nowrap">
          <Skeleton className="h-4 w-4" />
          <span className="text-muted-foreground">{label}</span>
        </div>
      ))}
    </Loading>
  );
}

/** A form still to come: a label and a field per row. */
export function SkeletonFields({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <Loading className={cn("space-y-4", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="space-y-2">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
    </Loading>
  );
}
