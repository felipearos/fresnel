/**
 * A steady id for each row of a settings draft on a phone: the gates (#1041)
 * and the worktree setup steps (#1042). Pure; the phone's pages key their
 * rows and their open sheet by it.
 */
export type DraftRows = readonly { name: string }[];

/**
 * An id per row of the draft, which has none of its own: a name changes with
 * every letter typed, and an open sheet must stay on its row. Each pass
 * claims ids of the last list, the surest match first, over every row before
 * the next pass: a row being renamed must not take the id of the row whose
 * name it equals for a moment.
 */
export function draftRowIds(last: { rows: DraftRows; ids: readonly string[] } | null, rows: DraftRows): string[] {
  const lastRows = last?.rows ?? [];
  const lastIds = last?.ids ?? [];
  const claimed = new Set<number>();
  const ids: (string | undefined)[] = rows.map(() => undefined);
  const pass = (match: (row: DraftRows[number], index: number) => number): void => {
    rows.forEach((row, index) => {
      if (ids[index] !== undefined) return;
      const from = match(row, index);
      if (from < 0 || from >= lastRows.length || claimed.has(from)) return;
      claimed.add(from);
      ids[index] = lastIds[from];
    });
  };
  // A move keeps the object, and nothing else tells two rows with no name yet apart.
  pass((row) => lastRows.findIndex((lastRow, from) => lastRow === row && !claimed.has(from)));
  pass(({ name }, index) => (lastRows[index]?.name === name ? index : -1));
  pass(({ name }) => lastRows.findIndex((lastRow, from) => lastRow.name === name && !claimed.has(from)));
  // A rename. In a shorter list the unclaimed id is the removed row's, and goes with it.
  if (rows.length >= lastRows.length) pass((_, index) => index);

  const taken = new Set(lastIds);
  return ids.map((id, index) => {
    if (id !== undefined) return id;
    const base = rows[index]?.name.trim() || `row-${index}`;
    let fresh = base;
    for (let n = 2; taken.has(fresh); n += 1) fresh = `${base}~${n}`;
    taken.add(fresh);
    return fresh;
  });
}
