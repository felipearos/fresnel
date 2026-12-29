/**
 * What a page's detail sheet has on show at this moment, and how it leaves
 * (#1278). It reads the live history and not the last render, so an answer
 * that comes late, in a closure of an old render, still asks about now.
 */
import { sheetCovered, sheetEntry, stepsOut, type SheetEntry } from "./detail-sheet-model";

/** The live history, not the last render's. */
export interface SheetHistory {
  state: () => unknown;
  go: (delta: number) => void;
}

export interface SheetHold {
  /** Whether the sheet has `record` on show: in any view, in the first (`null`) or in a named one. For no record: whether it shows nothing. */
  isOn: (record: string | null, view?: string | null) => boolean;
  /** Closes the sheet from any view and keeps `then` for when it is gone. False, with `then` dropped, when it is not closing. */
  leave: (then?: () => void) => boolean;
  /** One step: the second view, and then the sheet. */
  back: () => void;
  /** The present opening shows `record` from now on; its entry follows later. */
  swapped: (record: string) => void;
  /** This sheet's entry in the live history. */
  entry: () => SheetEntry | null;
  /** A step back was asked for and has not landed. */
  moving: () => boolean;
  /** The entry changed: no step is on its way any more. */
  landed: () => void;
  /** The sheet is on the screen. */
  drew: () => void;
  /** The sheet is away, and the page has its scroll and focus back. */
  gone: () => void;
  /** Whether the page is there. */
  mounted: (alive: boolean) => void;
}

/** One for each mounted page and sheet. */
export function sheetHold(id: string, history: SheetHistory): SheetHold {
  let alive = true;
  let drawn = false;
  let swap: { record: string; opening: number } | null = null;
  /** The step back on its way: the entry it leaves, and whether it leaves the sheet too. */
  let asked: { from: SheetEntry; out: boolean } | null = null;
  let after: (() => void) | null = null;

  const entry = () => {
    const found = sheetEntry(history.state());
    return found?.sheet === id ? found : null;
  };
  /** Back lands a moment after it is asked for. The history knows that it did before the page has drawn it. */
  const onItsWay = () => {
    const at = entry();
    return asked !== null && at?.opening === asked.from.opening && at.view === asked.from.view ? asked : null;
  };
  /** Under a ticket the step back would close the ticket instead. */
  const held = () => !alive || sheetCovered(history.state());
  const step = (from: SheetEntry, steps: number) => {
    asked = { from, out: steps >= stepsOut(from) };
    history.go(-steps);
  };

  return {
    isOn(record, view) {
      if (!alive) return false;
      const at = entry();
      const way = onItsWay();
      if (at === null || way?.out === true) return record === null;
      // Under a second view the entry beneath may still name the record from before the swap.
      const shown = swap?.opening === at.opening ? swap.record : at.record;
      if (record !== shown) return false;
      return view === undefined || view === (way === null ? at.view : null);
    },
    leave(then) {
      if (held()) return false;
      const at = entry();
      const way = onItsWay();
      if (at === null ? !drawn : way?.out === false) return false;
      if (at === null || way !== null) {
        // Closing already: another step would leave the page.
        after = then ?? after;
        return true;
      }
      after = then ?? null;
      step(at, stepsOut(at));
      return true;
    },
    back() {
      const at = entry();
      if (held() || at === null || onItsWay() !== null) return;
      after = null;
      step(at, 1);
    },
    swapped(record) {
      const at = entry();
      if (at !== null) swap = { record, opening: at.opening };
    },
    entry,
    moving: () => onItsWay() !== null,
    landed() {
      asked = null;
      // The page forgets a swap with its opening too: Back onto that opening shows what its entry names.
      if (entry()?.opening !== swap?.opening) swap = null;
    },
    drew() {
      drawn = true;
      // Open and not closing, so what waits was kept by an opening before this one.
      if (entry() !== null && onItsWay()?.out !== true) after = null;
    },
    gone() {
      drawn = false;
      const then = after;
      after = null;
      if (alive) then?.();
    },
    mounted(there) {
      alive = there;
    },
  };
}
