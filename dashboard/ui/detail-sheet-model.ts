/**
 * What the detail sheet decides (#993), without drawing it: which history
 * entry each step leaves, and how much of the screen a keyboard takes.
 *
 * The history entry holds the open sheet, its record and its second view, so
 * the phone's Back undoes one step at a time and never leaves the page first.
 * It is state, not address: a link to a page does not open somebody's sheet.
 */

const SHEET_STATE = "detailSheet";
/** Beside it in the entry of a ticket that lies over the sheet. */
const COVERED = "detailSheetCovered";

/** What a history entry says is open. */
export interface SheetEntry {
  /** Which sheet of the page. */
  sheet: string;
  record: string;
  /** The second view over the first; null while the first shows. */
  view: string | null;
  /**
   * Which opening of the sheet this is, the same through its swaps and views.
   * Back can jump over several entries, onto an earlier opening of the same
   * sheet: that is another record, not a swap.
   */
  opening: number;
}

export interface SheetStep {
  entry: SheetEntry;
  /** Rewrites the entry the page is on, instead of adding one for Back to undo. */
  replace: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The entry's sheet; null for none, and for a state an older version of the page wrote in another shape. */
export function sheetEntry(state: unknown): SheetEntry | null {
  const found = isRecord(state) ? state[SHEET_STATE] : null;
  if (!isRecord(found)) return null;
  const { sheet, record, view, opening } = found;
  if (typeof sheet !== "string" || typeof record !== "string") return null;
  if (view !== null && typeof view !== "string") return null;
  return typeof opening === "number" ? { sheet, record, view, opening } : null;
}

/** The part of a history state that holds `entry`. */
export const sheetState = (entry: SheetEntry): Record<string, unknown> => ({ [SHEET_STATE]: entry });

/** The sheet's part of `state`, for an entry that must leave it open; `covered` when a ticket lies over it there. */
export function keptSheetState(state: unknown, covered: boolean): Record<string, unknown> {
  const entry = sheetEntry(state);
  return entry === null ? {} : { ...sheetState(entry), ...(covered && { [COVERED]: true }) };
}

/** Whether a ticket lies over the entry's sheet. */
export const sheetCovered = (state: unknown): boolean => isRecord(state) && state[COVERED] === true;

/** How many entries back the page without the sheet is. */
export const stepsOut = (entry: SheetEntry): number => (entry.view === null ? 1 : 2);

/** Opens `record`, or puts it in the place of the one the sheet already shows. */
export function openStep(now: SheetEntry | null, sheet: string, record: string, opening: number): SheetStep {
  if (now?.sheet === sheet) return { entry: { ...now, record }, replace: true };
  return { entry: { sheet, record, view: null, opening }, replace: false };
}

/** Shows a second view. From another second view it takes its place: there are never three. */
export function viewStep(now: SheetEntry, view: string): SheetStep {
  return { entry: { ...now, view }, replace: now.view !== null };
}

/** The mark a row carries so the sheet it opened can give the focus back to it. */
export const rowMark = (sheet: string, record: string): string => `${sheet}:${record}`;

export interface Keyboard {
  /** From the bottom of the page's frame to the top of the keyboard. */
  bottom: number;
  /** What is left to see above it. */
  room: number;
}

/** Below this it is a browser bar coming or going, which the page's own units already follow. */
export const LEAST_KEYBOARD = 100;

/**
 * The keyboard, read off the visual viewport: a phone draws it over the page
 * and leaves the page's height as it was, so a foot at the bottom is under it.
 * A page zoomed in with two fingers shows less of itself too, and has none.
 */
export function keyboardOver(frame: number, seen: { height: number; offsetTop: number; scale: number }): Keyboard | null {
  if (seen.scale > 1.01) return null;
  const bottom = Math.round(frame - seen.height - seen.offsetTop);
  // The whole of it: a page the phone has moved up hides part of the keyboard's height behind `offsetTop`.
  if (frame - seen.height < LEAST_KEYBOARD) return null;
  return { bottom: Math.max(0, bottom), room: Math.round(seen.height) };
}
