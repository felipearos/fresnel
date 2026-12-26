/**
 * The loading shapes of screens split into chunks of their own (#119): the
 * Agents page's Add agent row and the Models sheet's lineup editor.
 *
 * They live here, not in the chunk they stand in for, because the page draws
 * them while that chunk is still on its way: a static import of `agents.tsx`
 * or `lineup.tsx` to reach them would pull the whole screen back into the
 * first load (`remote/vercel-config.test.ts`). The lineup editor draws the
 * same shape while its own read is out, so the sheet does not change shape
 * between the two waits.
 */
import { Plus, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePhone } from "@/hooks/use-mobile";
import { LocalOnlyNote } from "./command";
import { Loading } from "./loading";

/**
 * `AgentsAdmin` before its chunk lands: the Add agent button where it will
 * be, disabled until it can open its dialog. The pending agents' cards are
 * left out: most projects have none, so a placeholder for them would only
 * draw a block that then goes away.
 */
export function AgentsAdminLoading() {
  return (
    <section className="space-y-3" aria-label="Add and set up agents" aria-busy="true">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="flex items-center gap-2 max-md:w-full max-md:flex-col max-md:items-stretch">
          <LocalOnlyNote route="/api/agents" />
          <Button size="sm" className="max-md:h-11" disabled>
            <Plus className="size-3.5" />
            Add agent
          </Button>
        </span>
      </div>
    </section>
  );
}

/** Widths for the stage names, so the rows do not read as a ruled block. */
const NAME_WIDTHS = ["w-24", "w-32", "w-20", "w-28", "w-24"] as const;

/**
 * The lineup editor before its read answers: the "where it lives" strip, the
 * stage table's own heads, a row per stage with its three cells, and the
 * footer's Discard and Save, disabled. Which stages a loop has is the read's,
 * so the rows are placeholders; five is what a coder's lineup shows.
 */
export function LineupLoading() {
  const phone = usePhone();
  if (phone) return <PhoneLineupLoading />;
  return (
    <Loading label="Loading the lineup…">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border px-3 py-2.5">
          <Skeleton className="h-3.5 w-64 max-w-full" />
          <Skeleton className="h-3.5 w-40" />
        </div>

        <div className="border">
          <div className="hidden grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_6.5rem] gap-x-2 border-b py-2 pr-2.5 pl-3 text-xs font-semibold text-muted-foreground sm:grid">
            <span>Stage</span>
            <span className="px-2">Harness</span>
            <span className="px-2">Model</span>
            <span className="px-2">Effort</span>
          </div>
          {NAME_WIDTHS.map((width, index) => (
            <div
              key={index}
              className="grid grid-cols-1 items-center gap-x-2 gap-y-1.5 border-b border-border/50 py-2 pr-2.5 pl-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_6.5rem]"
            >
              <div className="min-w-0 space-y-1.5 py-0.5">
                <Skeleton className={`h-3.5 ${width}`} />
                <Skeleton className="h-3 w-40 max-w-full" />
              </div>
              <Skeleton className="h-8" />
              <Skeleton className="h-8" />
              <Skeleton className="h-8" />
            </div>
          ))}
        </div>

        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t bg-background px-4 py-3 sm:flex-nowrap">
          <div className="min-w-0 basis-full space-y-1.5 sm:basis-auto sm:flex-1">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-72 max-w-full" />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" disabled>
              <RotateCcw />
              Discard
            </Button>
            <Button size="sm" disabled>
              Save lineup
            </Button>
          </div>
        </div>
      </div>
    </Loading>
  );
}

/**
 * The same on a phone: a line for whose lineup it is, a coder's two groups of
 * three closed rows, and the bar's one line over its buttons. Its own status
 * element, not `Loading`: every box down to the bar has to be as tall as the
 * sheet, or the bar would start under the rows and then drop to the foot.
 */
function PhoneLineupLoading() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="flex flex-1 flex-col">
      <span className="sr-only">Loading the lineup…</span>
      <div aria-hidden="true" className="flex flex-1 flex-col gap-3">
        <div className="flex h-8 flex-col justify-center gap-1.5">
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-1/3" />
        </div>
        <div className="border">
          {["w-14", "w-24"].map((heading) => (
            <div key={heading}>
              <div className="px-3 pt-2 pb-0.5">
                <Skeleton className={`my-0.5 h-3 ${heading}`} />
              </div>
              {NAME_WIDTHS.slice(0, 3).map((width) => (
                <div key={width} className="flex h-12 flex-col justify-center gap-1.5 border-b border-border/50 px-3 last:border-b-0">
                  <Skeleton className={`h-3.5 ${width}`} />
                  <Skeleton className="h-3 w-40" />
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="sticky bottom-0 -mx-4 mt-auto -mb-4 border-t bg-background px-4 pt-1 pb-3">
          <div className="flex h-8 items-center">
            <Skeleton className="h-3.5 w-32" />
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" className="h-9 flex-1" disabled>
              <RotateCcw />
              Discard
            </Button>
            <Button size="sm" className="h-9 flex-1" disabled>
              Save lineup
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
