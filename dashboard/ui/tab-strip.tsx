/**
 * A page's row of view tabs. On a phone it stays one row that scrolls
 * sideways, with the chosen tab in view: wrapped, its second row landed on the
 * card below (#864). Above the phone breakpoint it wraps as it always did.
 */
import { useEffect, useRef, type ComponentProps } from "react";

import { TabsList } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export function TabStrip({
  chosen,
  className,
  ...props
}: Omit<ComponentProps<typeof TabsList>, "variant" | "ref"> & {
  /** The open tab's value: a change brings that tab into view. */
  chosen: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const reveal = () => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (tab === null) return;
      // The strip alone, not `scrollIntoView`: that one would move the page too.
      const box = list.getBoundingClientRect();
      const { left, right } = tab.getBoundingClientRect();
      if (left < box.left) list.scrollLeft -= box.left - left;
      else if (right > box.right) list.scrollLeft += right - box.right;
    };
    reveal();
    // Turning the phone makes the strip narrower with the same tab chosen.
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [chosen]);
  return (
    <TabsList
      ref={strip}
      variant="line"
      className={cn(
        "h-auto flex-wrap justify-start gap-1 p-0",
        // The bottom padding is room for the chosen tab's underline, which a scrolling box would cut.
        "max-md:w-full max-md:flex-nowrap max-md:overflow-x-auto max-md:pb-1.5 max-md:[scrollbar-width:none]",
        className,
      )}
      {...props}
    />
  );
}
