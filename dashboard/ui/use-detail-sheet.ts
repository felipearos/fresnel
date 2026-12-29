/**
 * The state of a page's detail sheet (#993), kept in the history entry
 * (`detail-sheet-model.ts`), and the steps through it. `detail-sheet.tsx`
 * draws it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { openStep, rowMark, sheetCovered, sheetEntry, sheetState, viewStep, type SheetStep } from "./detail-sheet-model";
import { sheetHold } from "./sheet-hold";

export interface DetailSheetControl {
  /** Which sheet of the page this is. */
  id: string;
  isOpen: boolean;
  /** The record it shows, or showed last while it slides out; null before the first. */
  record: string | null;
  /** The second view in front; null for the first. */
  view: string | null;
  /** Opens the sheet on a record, or puts the record in the place of the one it shows. */
  open: (record: string) => void;
  /** Shows a second view over the first; right after `open`, the sheet opens on it. */
  show: (view: string) => void;
  /** What the phone's Back does: one step, the second view and then the sheet. */
  back: () => void;
  /** Leaves the sheet from any view; nothing while a ticket lies over it. */
  close: () => void;
  /**
   * Whether the sheet has `record` on show now: in any view, or with `view` in
   * the first (`null`) or a named one. `isOn(null)`: the page is there and the
   * sheet shows nothing. For an answer that comes late: it is true to the
   * moment from any closure, and false for everything once the page is gone.
   * Under a ticket the sheet still has its record; once told to close, it has none.
   */
  isOn: (record: string | null, view?: string | null) => boolean;
  /**
   * `close`, and `then` once the sheet is gone and the page has its scroll and
   * focus back. Returns whether the sheet is closing: on false (a ticket lies
   * over it, it is not open, it is on its way to the first view, the page is
   * gone) `then` is dropped, and it is dropped too when the sheet opens again
   * first. So `then` is for moving on the page or focusing something, never
   * for work that must happen: a page keeps its answer before it leaves.
   */
  leave: (then?: () => void) => boolean;
  /** For `DetailSheet` alone, which calls it when the sheet is away and the focus is back on the page. */
  gone: () => void;
  /** What a `RecordRow` that opens `record` takes. */
  row: (record: string) => { onOpen: () => void; record: string };
}

/** Whether any detail sheet is open, the header's included: what floats at the page's foot makes way for it. */
export function useAnySheetOpen(): boolean {
  return useRouterState({ select: (at) => sheetEntry(at.location.state) !== null });
}

/** `id` tells this sheet apart from another one of the same page. */
export function useDetailSheet(id: string): DetailSheetControl {
  const router = useRouter();
  const state: unknown = useRouterState({ select: (at) => at.location.state });
  const covered = sheetCovered(state);
  const entry = useMemo(() => {
    const found = sheetEntry(state);
    return found?.sheet === id ? found : null;
  }, [state, id]);

  /**
   * The record on show. The entry names it when the sheet opens; from then on
   * a swap changes it here, and the entry under a second view follows when
   * Back lands on it, or the record from before the swap would come back.
   */
  // From the entry at once: a page that comes back to an open sheet starts its own state from the record.
  const [shown, setShown] = useState<{ record: string | null; opening: number | null }>(() => ({ record: entry?.record ?? null, opening: entry?.opening ?? null }));
  if ((entry?.opening ?? null) !== shown.opening) setShown({ record: entry?.record ?? shown.record, opening: entry?.opening ?? null });

  /** A page reloaded with a ticket over the sheet: drawn now, the sheet would lie over the ticket. */
  const [waits, setWaits] = useState(() => entry !== null && covered);
  if (waits && !covered) setWaits(false);

  const step = useCallback(
    ({ entry: next, replace }: SheetStep) => {
      const options = {
        href: router.history.location.href,
        replace,
        // The page under the sheet stays where it was read.
        resetScroll: false,
        hashScrollIntoView: false,
        state: (now: object) => (replace ? { ...now, ...sheetState(next) } : sheetState(next)),
      };
      // A built string is no typed route, as in `usePanelAddress`.
      void router.navigate(options as unknown as Parameters<typeof router.navigate>[0]);
    },
    [router],
  );
  /** Off the history itself: a second tap comes before the page has drawn the first. */
  const hold = useMemo(() => sheetHold(id, { state: () => router.history.location.state, go: (delta) => router.history.go(delta) }), [router, id]);

  const isOpen = entry !== null && !waits;
  // Layout effects: they come before the effects of what the page draws, and one of those may ask for a step.
  useLayoutEffect(() => {
    hold.mounted(true);
    return () => hold.mounted(false);
  }, [hold]);
  // Before `landed`: it asks whether the sheet was told to close before it was drawn.
  const opening = entry?.opening;
  useLayoutEffect(() => {
    if (isOpen) hold.drew();
  }, [hold, isOpen, opening]);
  useLayoutEffect(() => {
    hold.landed();
  }, [hold, entry]);

  useEffect(() => {
    // An entry rewritten while a step leaves it would read as that step landing.
    if (hold.moving()) return;
    if (entry !== null && entry.opening === shown.opening && shown.record !== null && entry.record !== shown.record) {
      step(openStep(entry, id, shown.record, entry.opening));
    }
  }, [entry, shown, id, step, hold]);

  const open = useCallback(
    (record: string) => {
      if (hold.entry() === null) {
        step(openStep(null, id, record, Date.now()));
        return;
      }
      hold.swapped(record);
      setShown((last) => ({ ...last, record }));
    },
    [hold, step, id],
  );
  const show = useCallback(
    (view: string) => {
      // After what `open` pushed in the same turn: the router's history joins two
      // pushes of one turn into one entry, and Close would then go back too far.
      queueMicrotask(() => {
        const at = hold.entry();
        if (at !== null && !hold.moving()) step(viewStep(at, view));
      });
    },
    [hold, step],
  );
  const close = useCallback(() => {
    hold.leave();
  }, [hold]);
  const row = useCallback((record: string) => ({ onOpen: () => open(record), record: rowMark(id, record) }), [open, id]);

  return { id, isOpen, record: shown.record, view: entry?.view ?? null, open, show, back: hold.back, close, isOn: hold.isOn, leave: hold.leave, gone: hold.gone, row };
}
