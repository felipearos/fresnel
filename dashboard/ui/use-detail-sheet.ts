/**
 * The state of a page's detail sheet (#993), kept in the history entry
 * (`detail-sheet-model.ts`), and the steps through it. `detail-sheet.tsx`
 * draws it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { openStep, rowMark, sheetCovered, sheetEntry, sheetState, stepsOut, viewStep, type SheetEntry, type SheetStep } from "./detail-sheet-model";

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
  const now = useCallback(() => {
    const found = sheetEntry(router.history.location.state);
    return found?.sheet === id ? found : null;
  }, [router, id]);

  /** Back lands a moment after it is asked for, and a second press before then would leave the page. */
  const leaving = useRef(false);
  useEffect(() => {
    leaving.current = false;
  }, [entry]);

  useEffect(() => {
    if (entry !== null && entry.opening === shown.opening && shown.record !== null && entry.record !== shown.record) {
      step(openStep(entry, id, shown.record, entry.opening));
    }
  }, [entry, shown, id, step]);

  const open = useCallback(
    (record: string) => {
      const at = now();
      if (at === null) step(openStep(null, id, record, Date.now()));
      else setShown((last) => ({ ...last, record }));
    },
    [now, step, id],
  );
  const show = useCallback(
    (view: string) => {
      // After what `open` pushed in the same turn: the router's history joins two
      // pushes of one turn into one entry, and Close would then go back too far.
      queueMicrotask(() => {
        const at = now();
        if (at !== null && !leaving.current) step(viewStep(at, view));
      });
    },
    [now, step],
  );
  const leave = useCallback(
    (steps: (entry: SheetEntry) => number) => {
      const at = now();
      // Under a ticket (an action that ended late): the step back would close the ticket instead.
      if (at === null || leaving.current || sheetCovered(router.history.location.state)) return;
      leaving.current = true;
      router.history.go(-steps(at));
    },
    [now, router],
  );
  const back = useCallback(() => leave(() => 1), [leave]);
  const close = useCallback(() => leave(stepsOut), [leave]);
  const row = useCallback((record: string) => ({ onOpen: () => open(record), record: rowMark(id, record) }), [open, id]);

  return { id, isOpen: entry !== null && !waits, record: shown.record, view: entry?.view ?? null, open, show, back, close, row };
}
