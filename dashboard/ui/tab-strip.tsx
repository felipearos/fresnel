/**
 * A page's row of view tabs. On a phone it stays one row that scrolls
 * sideways, with the chosen tab in view: wrapped, its second row landed on the
 * card below (#864). Above the phone breakpoint it wraps as it always did.
 *
 * The `default` variant, a filled bar, never wraps: it scrolls wherever it does
 * not fit, from its first tab, and looks like a plain `TabsList` where it does.
 */
import { useEffect, useRef, type ComponentProps } from "react";

import { TabsList } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const LOOK = {
  // The bottom padding is room for the chosen tab's underline, which a scrolling box would cut.
  line: "h-auto flex-wrap justify-start gap-1 p-0 max-md:w-full max-md:flex-nowrap max-md:overflow-x-auto max-md:pb-1.5 max-md:[scrollbar-width:none]",
  // From the start, not centred: what a centred row spills on the left cannot be scrolled to.
  // Nothing moves up or down: the tabs' unseen underlines pass the bottom edge.
  default: "max-w-full shrink-0 justify-start overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none]",
} as const;

/** Brings `item` into the sight of the strip it is in: the strip alone, not `scrollIntoView`, which would move the page too. */
export function revealInStrip(strip: HTMLElement, item: HTMLElement): void {
  const box = strip.getBoundingClientRect();
  const { left, right } = item.getBoundingClientRect();
  if (left < box.left) strip.scrollLeft -= box.left - left;
  else if (right > box.right) strip.scrollLeft += right - box.right;
}

export function TabStrip({
  chosen,
  variant = "line",
  className,
  ...props
}: Omit<ComponentProps<typeof TabsList>, "variant" | "ref"> & {
  variant?: keyof typeof LOOK;
  /** The open tab's value: a change brings that tab into view. */
  chosen: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const reveal = () => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (tab !== null) revealInStrip(list, tab);
    };
    reveal();
    // Turning the phone makes the strip narrower with the same tab chosen.
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    // A label that grows, like a count, pushes the chosen tab along in a strip that stays as wide.
    for (const tab of list.children) observer.observe(tab);
    return () => observer.disconnect();
  }, [chosen]);
  return (
    <TabsList
      ref={strip}
      variant={variant}
      className={cn(LOOK[variant], className)}
      {...props}
    />
  );
}
