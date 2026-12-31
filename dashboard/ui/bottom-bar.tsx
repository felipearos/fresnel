/**
 * What stays under the thumb on a phone (#991): the bar that goes between the
 * main pages and, above it, the one place for a page's own actions.
 *
 * The dock measures itself into `--dock`, and `phone.css` keeps that much free
 * at the end of the page, under the toasts and the corner notes.
 * So a page that puts an `ActionBar` in it has nothing else to do.
 *
 * All of it is for a phone, under 768px. Wider, nothing here draws.
 */
import type { LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { badgeCount, keyboardOpen } from "./bottom-bar-model";
import { InAppLink, isPlainClick } from "./in-app-link";
import { draftHeld } from "./unsaved-text";

/** One place of the bar: a page it opens, or something it does, such as opening a sheet. */
export type BarPlace = {
  id: string;
  label: string;
  icon: LucideIcon;
  current: boolean;
  /** Current, but on a page behind this place: a tap goes to the place's own page. */
  behind?: boolean;
  /** A number over the icon, or a dot, amber unless its tone is bad; `says` is what a screen reader hears of it. Zero draws nothing. */
  mark?: { count: number; says: string } | { dot: boolean; tone?: "bad"; says: string };
} & (
  | { href: string }
  /** `expanded` only for one that opens a sheet: whether it is open. */
  | { onTap: () => void; expanded?: boolean }
);

interface Dock {
  /** Where a page's action bar is drawn; null before the dock is. */
  actions: HTMLElement | null;
  /** Where a page's own places are drawn. */
  places: HTMLElement | null;
  /** Says that a page has places of its own; the answer takes it back. */
  take: () => () => void;
}

/** Null outside a dock: what a page gives there is drawn nowhere. */
const DockContext = createContext<Dock | null>(null);

/** A field that brings up a phone's keyboard. */
function isTyped(element: Element | null): boolean {
  if (element instanceof HTMLInputElement) {
    return !["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].includes(element.type);
  }
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable);
}

/** Whether the phone's keyboard is open. */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const tallest = { width: 0, height: 0 };
    const read = (): void => {
      const { innerWidth: width, innerHeight: frame, visualViewport: seen } = window;
      // A phone that is turned starts over.
      if (tallest.width !== width) Object.assign(tallest, { width, height: 0 });
      tallest.height = Math.max(tallest.height, frame);
      setOpen(keyboardOpen({ typing: isTyped(document.activeElement), frame, tallest: tallest.height, seen }));
    };
    read();
    const { visualViewport } = window;
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", read);
    window.addEventListener("resize", read);
    visualViewport?.addEventListener("resize", read);
    return () => {
      document.removeEventListener("focusin", read);
      document.removeEventListener("focusout", read);
      window.removeEventListener("resize", read);
      visualViewport?.removeEventListener("resize", read);
    };
  }, []);
  return open;
}

/**
 * Draws the dock beside `children`, the frame with the page in it. `places`
 * are the bar's unless the page gives others; null for a page that has no bar
 * until it does.
 */
export function PhoneDock({ places, children }: { places: readonly BarPlace[] | null; children: ReactNode }) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [own, setOwn] = useState<HTMLElement | null>(null);
  const [taken, setTaken] = useState(0);
  const dock = useMemo<Dock>(
    () => ({
      actions,
      places: own,
      take: () => {
        setTaken((count) => count + 1);
        return () => setTaken((count) => count - 1);
      },
    }),
    [actions, own],
  );
  const keyboard = useKeyboardOpen();

  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = body.current!;
    const root = document.documentElement.style;
    const measure = (): void => root.setProperty("--dock", `${element.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.removeProperty("--dock");
    };
  }, []);

  return (
    <DockContext.Provider value={dock}>
      {children}
      <div data-phone-dock className="fixed inset-x-0 bottom-0 z-20 md:hidden">
        <div ref={body}>
          <div ref={setActions} />
          {/* The keyboard has the thumb, and the page needs the room. */}
          <div ref={setOwn} hidden={keyboard}>
            {taken === 0 && places !== null && <Bar places={places} />}
          </div>
        </div>
      </div>
    </DockContext.Provider>
  );
}

function Bar({ places, label = "Main pages" }: { places: readonly BarPlace[]; label?: string }) {
  const [leaving, setLeaving] = useState<string | null>(null);
  return (
    <>
      <nav data-bottom-bar aria-label={label} className="grid h-14 auto-cols-fr grid-flow-col border-t">
        {places.map((place) => (
          <Place key={place.id} place={place} onLeave={setLeaving} />
        ))}
      </nav>
      {/* The bar is right under a save bar, and a tap that lands low would lose what is in it. */}
      <LeaveDialog href={leaving} onStay={() => setLeaving(null)} onLeave={() => setLeaving(null)} />
    </>
  );
}

/** Asks before a link that would lose the page's unsent changes is followed: `href`, or null while there is nothing to ask. */
export function LeaveDialog({
  href,
  onStay,
  onLeave,
  onClosed,
}: {
  href: string | null;
  onStay: () => void;
  /** Runs before the link is followed, and can claim the click with `preventDefault`. */
  onLeave: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** After it is gone, the moment to put the focus somewhere. */
  onClosed?: () => void;
}) {
  return (
    <Dialog open={href !== null} onOpenChange={(open) => !open && onStay()}>
      <DialogContent onCloseAutoFocus={onClosed}>
        <DialogHeader>
          <DialogTitle>Leave without sending your changes?</DialogTitle>
          <DialogDescription>What you changed on this page has not been sent. Leaving discards it.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Stay</Button>
          </DialogClose>
          <Button asChild variant="destructive">
            <InAppLink href={href ?? ""} onClick={onLeave}>
              Leave
            </InAppLink>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** `onLeave` is told the address of a tap that would lose the page's unsent changes, instead of following it. */
function Place({ place, onLeave }: { place: BarPlace; onLeave: (href: string) => void }) {
  const { icon: Icon, label, current, mark } = place;
  const marked = mark !== undefined && ("dot" in mark ? mark.dot : mark.count > 0);
  const className = cn(
    "relative flex min-w-0 flex-col items-center justify-center gap-0.5 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    current ? "text-foreground" : "text-muted-foreground",
  );
  const inside = (
    <>
      {/* Not by colour alone. */}
      {current && <span aria-hidden className="absolute inset-x-4 top-0 h-0.5 rounded-b-full bg-foreground" />}
      <span className="relative">
        <Icon aria-hidden className="size-5" />
        {marked &&
          ("dot" in mark ? (
            <span data-bar-dot aria-hidden className={cn("absolute -top-0.5 -right-1 size-2.5 rounded-full border-2 border-background", mark.tone === "bad" ? "bg-status-bad" : "bg-status-warn")} />
          ) : (
            <span
              data-bar-count
              aria-hidden
              className="absolute -top-1.5 left-2.5 min-w-4 rounded-full bg-status-info px-1 text-center text-[10px] leading-4 font-semibold text-background tabular-nums"
            >
              {badgeCount(mark.count)}
            </span>
          ))}
      </span>
      <span>{label}</span>
      {marked && <span className="sr-only">, {mark.says}</span>}
    </>
  );
  if ("href" in place) {
    return (
      <InAppLink
        href={place.href}
        // "true" on a page behind it: the link leads to another one.
        aria-current={current ? (place.behind === true ? "true" : "page") : undefined}
        className={className}
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          if (current && place.behind !== true) {
            event.preventDefault();
            window.scrollTo(0, 0);
          } else if (draftHeld()) {
            event.preventDefault();
            onLeave(place.href);
          }
        }}
      >
        {inside}
      </InAppLink>
    );
  }
  return (
    <button type="button" aria-haspopup={place.expanded === undefined ? undefined : "dialog"} aria-expanded={place.expanded} aria-current={current ? "true" : undefined} className={className} onClick={place.onTap}>
      {inside}
    </button>
  );
}

/** Gives the bar other places for as long as it is mounted: a page draws it anywhere in its tree. */
export function BarPlaces({ places, label }: { places: readonly BarPlace[]; label?: string }) {
  const dock = useContext(DockContext);
  const take = dock?.take;
  useLayoutEffect(() => take?.(), [take]);
  return dock?.places ? createPortal(<Bar places={places} label={label} />, dock.places) : null;
}

/**
 * A page's own actions, above the bottom bar and always in sight. One at a
 * time, and on a phone only: a page draws its wider form itself.
 */
export function ActionBar({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  const dock = useContext(DockContext);
  if (!dock?.actions) return null;
  return createPortal(
    <div role="group" aria-label={label} data-action-bar className={cn("flex min-w-0 flex-wrap items-center gap-2 border-t px-4 py-2", className)}>
      {children}
    </div>,
    dock.actions,
  );
}
