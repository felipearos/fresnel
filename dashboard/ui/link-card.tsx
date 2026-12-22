/**
 * A card that opens a page wherever it is clicked, without being a link
 * itself (#617): a link around a whole card is named by all of the card's
 * text, and a button or a second link inside it is invalid HTML.
 *
 * The card's one link sits on its name and takes `CARD_LINK`, whose
 * pseudo-element stretches over the card, so a click, a modified click, a
 * middle click and a drag land on a real link. Controls, other links and hover
 * hints are raised above it, since a covered hint would never open. A hint is
 * not a control, though: a click on one is handed to the link, so no part of
 * the card is dead.
 *
 * Nothing between the card and its link may be a containing block of its own
 * (`relative`, a container query), or the link stretches over that instead.
 */
import type { ComponentProps, MouseEvent } from "react";

import { cn } from "@/lib/utils";
import { usePreloadHref } from "./in-app-link";

/** The props of the card's own link. The card preloads the page, so the link does not do it again. */
export const CARD_LINK = {
  "data-card-link": "",
  preload: false,
  className: "outline-none after:absolute after:inset-0 after:z-10 after:content-['']",
} as const;

const RAISED = "[&_:is(a:not([data-card-link]),button,[title],[data-slot=tooltip-trigger])]:relative [&_:is(a:not([data-card-link]),button,[title],[data-slot=tooltip-trigger])]:z-20";

/** Hands a click on a raised hint to the card's link. A control's click, and one from a portal, is its own. */
function forward(event: MouseEvent<HTMLElement>, modifiers: MouseEventInit): void {
  const target = event.target as Element;
  if (event.defaultPrevented || !event.currentTarget.contains(target) || target.closest("a, button") !== null) return;
  // A click on the link itself, not a navigation of ours: the browser and the router then treat it as any other.
  event.currentTarget.querySelector("[data-card-link]")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, view: window, ...modifiers }));
}

/** `href` is the page the card's link opens, read ahead when the pointer or the focus enters the card. */
export function LinkCard({ href, className, ...props }: Omit<ComponentProps<"div">, "onClick" | "onAuxClick" | "onPointerEnter" | "onFocus"> & { href: string }) {
  const preloadHref = usePreloadHref();
  return (
    // The keyboard's way in is the link inside; these handlers only pass a pointer's click on to it.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      {...props}
      data-link-card=""
      className={cn(
        // A card reads as one target, so its text is not selectable, as inside a link.
        "group relative isolate cursor-pointer rounded-xl select-none has-[[data-card-link]:focus-visible]:ring-[3px] has-[[data-card-link]:focus-visible]:ring-ring/50",
        RAISED,
        className,
      )}
      onPointerEnter={() => preloadHref(href)}
      onFocus={() => preloadHref(href)}
      onClick={(event) => forward(event, { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey })}
      onAuxClick={(event) => {
        // A middle click opens a background tab, which is what a click with the platform's modifier does.
        if (event.button === 1) forward(event, { ctrlKey: true, metaKey: true });
      }}
    />
  );
}
