/**
 * The way out of a sheet whose rows are links to other pages: the header's
 * projects (`project-sheet.tsx`), the Settings sections
 * (`settings-menu-phone.tsx`). An open sheet is an entry or two of the
 * history, so it closes first and the page opens after; and a page with
 * unsent changes is asked about before it is left.
 */
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";

import { LeaveDialog } from "./bottom-bar";
import { isPlainClick } from "./in-app-link";
import { draftHeld } from "./unsaved-text";
import type { DetailSheetControl } from "./use-detail-sheet";

/** A tap on a row that this page handles; `keeps` when the unsent changes survive the move. */
export type SheetPick = (event: MouseEvent<HTMLAnchorElement>, href: string, keeps?: boolean) => void;

export interface SheetLeave {
  pick: SheetPick;
  /** The question about unsent changes, to be drawn beside the sheet: inside, it would go with it. */
  question: ReactNode;
}

export function useSheetLeave(sheet: DetailSheetControl): SheetLeave {
  const router = useRouter();
  /** A page opened over the sheet's entries would have Back return to an open sheet. */
  const leaveFor = (href: string): void => {
    const go = (): void => {
      router.history.push(href);
      window.scrollTo(0, 0);
    };
    // Still in it: a Back pressed just before landed first, and the tap is let go.
    if (!sheet.leave(go) && sheet.isOn(null)) go();
  };

  /** Where a tap that would lose the unsent changes leads, and the view of the sheet it was on. */
  const [asking, setAsking] = useState<{ href: string; view: string | null } | null>(null);
  /** The row of that tap, which gets the focus back on Stay. */
  const asked = useRef<HTMLElement | null>(null);

  const pick: SheetPick = (event, href, keeps = false) => {
    // A new tab or window is the browser's, and leaves this page as it is.
    if (!isPlainClick(event)) return;
    event.preventDefault();
    if (keeps || !draftHeld()) {
      leaveFor(href);
      return;
    }
    asked.current = event.currentTarget;
    setAsking({ href, view: sheet.view });
  };

  // The phone's Back takes a step in the sheet under the question, which is a Stay: left up, it would ask over another page.
  if (asking !== null && (!sheet.isOpen || sheet.view !== asking.view)) setAsking(null);

  return {
    pick,
    question: (
      <LeaveDialog
        href={asking?.href ?? null}
        onStay={() => setAsking(null)}
        onLeave={(event) => {
          if (asking === null || !isPlainClick(event)) return;
          event.preventDefault();
          // The sheet closes too, and gives the focus to what opened it.
          asked.current = null;
          setAsking(null);
          leaveFor(asking.href);
        }}
        onClosed={() => asked.current?.focus({ preventScroll: true })}
      />
    ),
  };
}
