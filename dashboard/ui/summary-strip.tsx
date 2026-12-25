/**
 * A page's counters in one row at its top (#992): each is a number and a word
 * that opens a page, goes to a place on this one or filters it. On a phone the
 * row scrolls sideways, spaced so the screen's edge cuts a counter and shows
 * that there are more.
 */
import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/utils";
import { InAppLink } from "./in-app-link";
import { TONE_TEXT, type Tone } from "./shell-parts";
import { nextChoice, shownCounters, stripGap } from "./summary-strip-model";
import { revealInStrip } from "./tab-strip";

export type Counter = {
  id: string;
  count: number;
  /** The word after the number. */
  label: string;
  /** What stands in for the number, after the word: `Retries 6/6`. */
  value?: string;
  tone?: Tone;
} & (
  | { href: string }
  | { onJump: () => void }
  /** `rest` is the counter of the whole list: chosen while no other is, so it draws no way to clear it and the strip does not scroll to it. */
  | { filter: true; rest?: boolean }
);

const isRest = (counter: Counter): boolean => "filter" in counter && counter.rest === true;

export interface SummaryStripProps {
  /** Names the row for a screen reader. */
  label: string;
  counters: readonly Counter[];
  /** The id of the filter that is on. */
  chosen?: string | null;
  /** The filter after a tap; null when the tap cleared it. */
  onChoose?: (id: string | null) => void;
  className?: string;
}

/** Spaces the items for the width there is. Set on the element, since only the laid out row knows its widths. */
function fitGap(list: HTMLElement): void {
  const widths = Array.from(list.children, (item) => item.getBoundingClientRect().width);
  // An item stays visible under the end padding of a scrolling box, so only the start's counts.
  const room = list.clientWidth - Number.parseFloat(getComputedStyle(list).paddingLeft);
  list.style.columnGap = `${stripGap(widths, room)}px`;
}

function CounterItem({ counter, chosen, onTap }: { counter: Counter; chosen: boolean; onTap: (button: HTMLElement) => void }) {
  const look = cn(
    // The ring is inset: the strip scrolls, so it would cut one drawn outside the item.
    "inline-flex h-full cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
    chosen ? "border-foreground bg-accent" : "hover:bg-muted/50",
  );
  const figure = (
    <span className={cn("font-semibold tabular-nums", counter.tone ? TONE_TEXT[counter.tone] : "text-foreground")}>{counter.value ?? counter.count}</span>
  );
  const word = <span className="text-muted-foreground">{counter.label}</span>;
  const content = (
    <>
      {/* Inline inside, so the space between the two is a real one. */}
      <span>{counter.value === undefined ? <>{figure} {word}</> : <>{word} {figure}</>}</span>
      {chosen && !isRest(counter) && <X className="size-3.5 shrink-0" aria-hidden />}
    </>
  );
  if ("href" in counter) {
    return (
      <InAppLink href={counter.href} className={look}>
        {content}
      </InAppLink>
    );
  }
  return (
    <button type="button" aria-pressed={"filter" in counter ? chosen : undefined} onClick={(event) => onTap(event.currentTarget)} className={look}>
      {content}
    </button>
  );
}

export function SummaryStrip({ counters, chosen = null, ...props }: SummaryStripProps) {
  const shown = shownCounters(counters, chosen);
  // A row of its own, so its effects start when there is a list to measure.
  return shown.length === 0 ? null : <StripRow {...props} counters={shown} chosen={chosen} />;
}

function StripRow({ label, counters, chosen, onChoose, className }: SummaryStripProps & { chosen: string | null }) {
  const strip = useRef<HTMLUListElement>(null);
  const items = counters.map((counter) => counter.id).join("\n");

  useLayoutEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const fit = () => fitGap(list);
    fit();
    // Fonts load late, a count gains a digit, the phone turns.
    const observer = new ResizeObserver(fit);
    observer.observe(list);
    for (const item of list.children) observer.observe(item);
    return () => observer.disconnect();
  }, [items]);

  useLayoutEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const reveal = () => {
      // The gap first: it moves the item this looks for.
      fitGap(list);
      const item = list.querySelector<HTMLElement>(":scope > [data-chosen]");
      if (item !== null) revealInStrip(list, item);
    };
    reveal();
    // Turning the phone makes the strip narrower with the same counter chosen.
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
    // The items too: counts that arrive put counters before the chosen one.
  }, [chosen, items]);

  return (
    <ul
      ref={strip}
      aria-label={label}
      data-slot="summary-strip"
      className={cn("flex h-11 w-full min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]", className)}
    >
      {counters.map((counter) => {
        const isChosen = "filter" in counter && counter.id === chosen;
        return (
          <li key={counter.id} data-chosen={isChosen && !isRest(counter) ? "" : undefined} className="flex h-full shrink-0">
            <CounterItem
              counter={counter}
              chosen={isChosen}
              onTap={(button) => {
                if ("onJump" in counter) return counter.onJump();
                // Cleared at zero it leaves the strip, and the focus would go with it.
                if (isChosen && !(counter.count > 0)) {
                  const item = button.closest("li");
                  (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector<HTMLElement>("a, button")?.focus();
                }
                onChoose?.(nextChoice(chosen, counter.id));
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
