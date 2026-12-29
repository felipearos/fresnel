/**
 * Taking a row off a settings draft from the row's own sheet (#1280): a gate or
 * a setup step. The row goes once the sheet is away, or the sheet would say on
 * its way out that the row left the list.
 */
import { useEffect, useRef } from "react";

import type { DetailSheetControl } from "./use-detail-sheet";
import { useOwed } from "./use-owed";

interface RowRemoval {
  sheet: DetailSheetControl;
  /** The ids of the draft's rows, in order (`useDraftRowIds`). */
  ids: readonly string[];
  /** Takes the row at `index` off the draft. */
  drop: (index: number) => void;
  /** The box of the row that adds one, which gets the focus: the removed row had it. */
  add: string;
}

/** Closes the sheet and removes the row with this id. */
export function useRowRemoval({ sheet, ids, drop, add }: RowRemoval): (id: string) => void {
  const { isOpen, record, isOn, leave } = sheet;
  const { owe, pay } = useOwed();
  /** The rows as they are when the sheet is away, not as they were at the tap. */
  const rows = useRef({ ids, drop });
  useEffect(() => {
    rows.current = { ids, drop };
  });
  useEffect(() => {
    // Opened again while it slid out: the row goes now.
    if (isOpen) pay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, record]);

  return (id) => {
    // A second tap while it slides out: what is owed twice is done the first time at once, under the sheet.
    if (!isOn(record)) return;
    const remove = () => {
      const at = rows.current.ids.indexOf(id);
      if (at !== -1) rows.current.drop(at);
    };
    const closing = leave(() => {
      pay();
      if (rows.current.ids.includes(id)) document.querySelector<HTMLElement>(`${add} button`)?.focus({ preventScroll: true });
    });
    if (closing) owe(remove);
    else remove();
  };
}
