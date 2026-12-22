/**
 * A card that opens a page wherever it is clicked, without being a link
 * itself (#617): a link around a whole card is named by all of the card's
 * text, and a button or a second link inside it is invalid HTML.
 *
 * The card's one link sits on its name and takes `CARD_LINK`, whose
 * pseudo-element stretches over the card, so a click, a modified click, a
 * middle click and a drag land on a real link. Controls, other links, hover
 * hints and the loop's face are raised above it, since a covered one never sees
 * the pointer. A hint or a face is not a control, though: a click on one is
 * handed to the link, so no part of the card is dead.
 *
 * Nothing between the card and its link may be a containing block of its own
 * (`relative`, a container query), or the link stretches over that instead.
 */
import { useRef, type ComponentProps, type MouseEvent } from "react";

import { cn } from "@/lib/utils";
import { usePreloadHref } from "./in-app-link";

/** The props of the card's own link. The card preloads the page, so the link does not do it again. */
export const CARD_LINK = {
  "data-card-link": "",
  preload: false,
  className: "outline-none after:absolute after:inset-0 after:z-10 after:content-['']",
} as const;

const RAISED =
  "[&_:is(a:not([data-card-link]),button,[title],[data-slot=tooltip-trigger],[data-slot=blobatar])]:relative [&_:is(a:not([data-card-link]),button,[title],[data-slot=tooltip-trigger],[data-slot=blobatar])]:z-20";

/** How long the pointer rests on a card before its page is read ahead: the router's own delay for a link, so a sweep across the grid reads nothing. */
const PRELOAD_DELAY_MS = 50;

/** Whether the pointer is on a part of the card that is neither its link nor a control. */
const onHint = (event: MouseEvent<HTMLElement>): boolean => {
  const target = event.target as Element;
  // A portal's events bubble through the React tree too, and are not the card's.
  return event.currentTarget.contains(target) && target.closest("a, button") === null;
};

/** Hands a click on a raised hint to the card's link. */
function forward(event: MouseEvent<HTMLElement>, modifiers: MouseEventInit): void {
  if (event.defaultPrevented || !onHint(event)) return;
  // A click on the link itself, not a navigation of ours: the browser and the router then treat it as any other.
  event.currentTarget.querySelector("[data-card-link]")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, view: window, ...modifiers }));
}

/** `href` is the page the card's link opens, read ahead when the pointer rests on the card or the focus enters it. */
export function LinkCard({ href, className, ...props }: Omit<ComponentProps<"div">, "onClick" | "onAuxClick" | "onMouseDown" | "onPointerEnter" | "onPointerLeave" | "onFocus"> & { href: string }) {
  const preloadHref = usePreloadHref();
  const resting = useRef<number | undefined>(undefined);
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the keyboard's way in is the link inside; these only pass a pointer's click on to it
    <div
      {...props}
      data-link-card=""
      className={cn(
        // A card reads as one target, so its text is not selectable, as inside a link.
        "group relative isolate cursor-pointer rounded-xl select-none has-[[data-card-link]:focus-visible]:ring-[3px] has-[[data-card-link]:focus-visible]:ring-ring/50",
        RAISED,
        className,
      )}
      onPointerEnter={() => {
        window.clearTimeout(resting.current);
        resting.current = window.setTimeout(() => preloadHref(href), PRELOAD_DELAY_MS);
      }}
      onPointerLeave={() => window.clearTimeout(resting.current)}
      onFocus={() => preloadHref(href)}
      onClick={(event) => forward(event, { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey })}
      onMouseDown={(event) => {
        // Off a link, a middle press starts autoscroll on Windows.
        if (event.button === 1 && onHint(event)) event.preventDefault();
      }}
      onAuxClick={(event) => {
        // A middle click opens a background tab, which is what a click with the platform's modifier does.
        if (event.button === 1) forward(event, { ctrlKey: true, metaKey: true });
      }}
    />
  );
}
