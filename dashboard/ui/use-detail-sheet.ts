/**
 * The state of a page's detail sheet (#993), kept in the history entry
 * (`detail-sheet-model.ts`), and the steps through it. `detail-sheet.tsx`
 * draws it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { openStep, rowMark, sheetEntry, sheetState, viewStep, type SheetStep } from "./detail-sheet-model";
import { addressTab } from "./panel-address";
import { committedSearch } from "./route-tree";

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
  /** Shows a second view over the first. */
  show: (view: string) => void;
  /** What the phone's Back does: one step, the second view and then the sheet. */
  back: () => void;
  /** Leaves the sheet from any view. */
  close: () => void;
  /** What a `RecordRow` that opens `record` takes. */
  row: (record: string) => { onOpen: () => void; record: string };
}

/** `id` tells this sheet apart from another one of the same page. */
export function useDetailSheet(id: string): DetailSheetControl {
  const router = useRouter();
  const state: unknown = useRouterState({ select: (at) => at.location.state });
  const ticketOver = useRouterState({ select: (at) => addressTab(committedSearch(at)) !== null });
  const entry = useMemo(() => {
    const found = sheetEntry(state);
    return found?.sheet === id ? found : null;
  }, [state, id]);

  /**
   * The record on show. The entry names it when the sheet opens; from then on
   * a swap changes it here, and the entry under a second view follows when
   * Back lands on it, or the record from before the swap would come back.
   */
  const [shown, setShown] = useState<{ record: string | null; isOpen: boolean }>({ record: null, isOpen: false });
  if ((entry !== null) !== shown.isOpen) setShown({ record: entry?.record ?? shown.record, isOpen: entry !== null });

  /** A page reloaded with a ticket over the sheet: drawn now, the sheet would lie over the ticket. */
  const [waits, setWaits] = useState(() => entry !== null && ticketOver);
  if (waits && !ticketOver) setWaits(false);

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
    if (entry !== null && shown.isOpen && shown.record !== null && entry.record !== shown.record) step(openStep(entry, id, shown.record));
  }, [entry, shown, id, step]);

  const open = useCallback(
    (record: string) => {
      const at = now();
      if (at === null) step(openStep(null, id, record));
      else setShown({ record, isOpen: true });
    },
    [now, step, id],
  );
  const show = useCallback(
    (view: string) => {
      const at = now();
      if (at !== null && !leaving.current) step(viewStep(at, view));
    },
    [now, step],
  );
  const leave = useCallback(
    (steps: (depth: number) => number) => {
      const at = now();
      if (at === null || leaving.current) return;
      leaving.current = true;
      router.history.go(-steps(at.depth));
    },
    [now, router],
  );
  const back = useCallback(() => leave(() => 1), [leave]);
  const close = useCallback(() => leave((depth) => depth), [leave]);
  const row = useCallback((record: string) => ({ onOpen: () => open(record), record: rowMark(id, record) }), [open, id]);

  return { id, isOpen: entry !== null && !waits, record: shown.record, view: entry?.view ?? null, open, show, back, close, row };
}
