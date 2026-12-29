/**
 * Where a phone's keyboard is, for a sheet that has something at its foot. Some
 * phones draw the keyboard over the page and leave its size alone, so what is
 * fixed to the bottom of the screen is under it. The detail sheet takes the
 * keyboard itself (`useKeyboard`); the chat and the Models sheet, which open from
 * the side, take the place it leaves them (`useSideSheetPlace`).
 */
import { type CSSProperties, useEffect, useState } from "react";

import { type Keyboard, keyboardOver } from "./detail-sheet-model";

/** Follows the keyboard while `active`. */
export function useKeyboard(active: boolean): Keyboard | null {
  const [keyboard, setKeyboard] = useState<Keyboard | null>(null);
  useEffect(() => {
    const seen = window.visualViewport;
    if (!active || seen === null) return;
    const read = (): void => {
      const next = keyboardOver(window.innerHeight, seen);
      setKeyboard((last) => (last?.bottom === next?.bottom && last?.room === next?.room ? last : next));
    };
    read();
    seen.addEventListener("resize", read);
    seen.addEventListener("scroll", read);
    return () => {
      seen.removeEventListener("resize", read);
      seen.removeEventListener("scroll", read);
      setKeyboard(null);
    };
  }, [active]);
  return keyboard;
}

/** The inline place of an open sheet of the side while a keyboard is over it: all of the room above the keyboard. */
export function useSideSheetPlace(active: boolean): CSSProperties | undefined {
  const keyboard = useKeyboard(active);
  // A phone scrolls the field into view before the sheet has made room for the keyboard.
  useEffect(() => {
    const field = document.activeElement;
    if (keyboard !== null && field instanceof HTMLElement && field.closest('[data-slot="sheet-content"]') !== null) field.scrollIntoView({ block: "nearest" });
  }, [keyboard]);
  if (keyboard === null) return undefined;
  // The keyboard is over the home bar, so there is nothing to keep clear of.
  return { top: "auto", bottom: keyboard.bottom, height: keyboard.room, "--safe-bottom": "0px" } as CSSProperties;
}
