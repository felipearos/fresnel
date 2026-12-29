/**
 * Paging and text filtering for the dashboard's long lists: the Usage page's
 * task table, the CI page's flakes, the backlog's finished specs. Pure, so
 * the clamping and the matching are pinned in node rather than in a `.tsx`
 * no test compiles.
 */

/** One page of a list, and where it sits in the whole. */
export interface Page<T> {
  rows: T[];
  /** The page drawn, 0-based, clamped into range. */
  page: number;
  /** How many pages there are; 1 for an empty list, so "page 1 of 1" still reads. */
  pages: number;
  /** 1-based position of the first row drawn; 0 when there is none. */
  from: number;
  /** 1-based position of the last row drawn; 0 when there is none. */
  to: number;
  total: number;
}

/**
 * The rows of page `page` at `size` rows a page. A page past the end clamps
 * to the last one, so a filter that shrinks the list never strands the
 * reader on an empty page.
 */
export function paginate<T>(items: readonly T[], page: number, size: number): Page<T> {
  return paginateSlice(items, 0, items.length, page, size);
}

/** `paginate` over the part of a list that was read: `items` starts at `offset` of the `total` there are. */
export function paginateSlice<T>(items: readonly T[], offset: number, total: number, page: number, size: number): Page<T> {
  const per = Math.max(1, Math.floor(size));
  const pages = Math.max(1, Math.ceil(total / per));
  const at = Math.min(Math.max(0, Math.floor(page)), pages - 1);
  const start = at * per;
  const rows = start < offset ? [] : items.slice(start - offset, start - offset + per);
  return {
    rows,
    page: at,
    pages,
    from: rows.length === 0 ? 0 : start + 1,
    to: start + rows.length,
    total,
  };
}

/** The page an item at `index` sits on, at `size` rows a page. */
export const pageOf = (index: number, size: number): number => Math.max(0, Math.floor(index / Math.max(1, size)));

export { matchesQuery } from "../alert-filter";
