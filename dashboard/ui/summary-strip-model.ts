/**
 * What a page's summary strip decides (#992), without drawing it: which
 * counters it shows, what a tap chooses, and how far apart they stand. The
 * strip is one row that scrolls sideways, so its spacing has to show that
 * there is more past the screen's edge.
 */

/** The space between two items, in px. */
export const STRIP_GAP = 8;
/** The widest that space may grow. */
export const STRIP_GAP_MAX = 24;
/** How much of the cut item has to show, and to hide, to read as cut. More is no better. */
export const STRIP_CUT = 16;

/**
 * The counters with something to count, in the page's order. The chosen one
 * stays even at zero: without it the filter could not be cleared.
 */
export function shownCounters<T extends { id: string; count: number }>(counters: readonly T[], chosen?: string | null): T[] {
  return counters.filter((counter) => counter.count > 0 || counter.id === chosen);
}

/** The filter after a tap: tapping the chosen counter clears it. */
export function nextChoice(chosen: string | null, tapped: string): string | null {
  return tapped === chosen ? null : tapped;
}

/** How well the edge at `room` cuts an item, 0 when it falls between two. */
function cutAt(widths: readonly number[], room: number, gap: number): number {
  let left = 0;
  for (const width of widths) {
    const right = left + width;
    if (left < room && room < right) return Math.min(room - left, right - room, STRIP_CUT);
    left = right + gap;
  }
  return 0;
}

/**
 * The gap with which the screen's edge cuts an item, when there is more than
 * fits: an edge that falls between two items looks like the end of the row.
 * The smallest gap that cuts best wins, and no cut at all leaves the base gap.
 */
export function stripGap(widths: readonly number[], room: number): number {
  if (widths.length === 0 || !(room > 0)) return STRIP_GAP;
  const total = widths.reduce((sum, width) => sum + width, STRIP_GAP * (widths.length - 1));
  if (total <= room) return STRIP_GAP;

  let best = STRIP_GAP;
  let bestCut = cutAt(widths, room, best);
  for (let gap = STRIP_GAP + 1; gap <= STRIP_GAP_MAX; gap++) {
    const cut = cutAt(widths, room, gap);
    if (cut > bestCut) {
      best = gap;
      bestCut = cut;
    }
  }
  return best;
}
