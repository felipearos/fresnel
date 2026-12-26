/**
 * The ids of a settings draft's rows (#1041, #1042), kept from one draft to
 * the next. `draft-row-ids.ts` decides them.
 */
import { useState } from "react";

import { draftRowIds, type DraftRows } from "./draft-row-ids";

/** `rows` is null while the draft is still being read. */
export function useDraftRowIds(rows: DraftRows | null): { ids: string[]; idsOf: (next: DraftRows) => string[] } {
  const [last, setLast] = useState<{ rows: DraftRows; ids: string[] } | null>(null);
  let held = last;
  // Not while the draft is still being read: an empty list would lose the ids.
  if (rows !== null && rows !== last?.rows) {
    held = { rows, ids: draftRowIds(last, rows) };
    setLast(held);
  }
  return { ids: held?.ids ?? [], idsOf: (next) => draftRowIds(held, next) };
}
