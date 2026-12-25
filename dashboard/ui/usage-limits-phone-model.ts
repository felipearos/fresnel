/**
 * The Limits section of the Usage page on a phone (#1034), decided here so the
 * components only draw: which providers are shown and which are folded away,
 * the one window that explains a row's state, and the words of both lines.
 * Pure, over the rows `limitRows` makes.
 */
import type { LimitRow, LimitWindow, Tone } from "./usage-limits-model";

/** A neutral window has reset since its reading, or carries an old one forward: it says nothing about now. */
const isCurrent = (window: LimitWindow): boolean => window.percent !== null && window.tone !== "neutral";

/** The window with the highest percent, the first on a tie; null when none has a percent. */
function highest(windows: LimitWindow[]): LimitWindow | null {
  let top: LimitWindow | null = null;
  for (const window of windows) {
    if (window.percent !== null && (top === null || window.percent > (top.percent ?? -1))) top = window;
  }
  return top;
}

/** When a window resets, for comparing; an unknown time sorts before every known one. */
function resetMs(window: LimitWindow): number {
  const ms = window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt);
  return Number.isNaN(ms) ? -Infinity : ms;
}

/**
 * The window that explains the row's state, in the order `rowState` words it:
 * a spent window, the one a loop was refused by, one past 90%, a pace that runs dry before the reset, then
 * the highest current percent (which is also the window past 75%).
 */
export function explainingWindow(row: LimitRow): LimitWindow | null {
  const current = row.windows.filter(isCurrent);
  const spent = current.filter((window) => (window.percent ?? 0) >= 100);
  // With two windows spent, work starts again only when the later one resets.
  if (spent.length > 0) return spent.reduce((last, window) => (resetMs(window) > resetMs(last) ? window : last));
  // Before any percentage: that window may have reset since, or its figure be older than the refusal,
  // and the highest of the others would promise the wrong time.
  if (row.refusedBy !== null) return row.refusedBy;
  const top = highest(current);
  if (top !== null && (top.percent ?? 0) >= 90) return top;
  // The first, not the highest: `rowState` counts its "Runs out … before reset" from this one.
  const runningOut = row.windows.find((window) => window.paceTone === "warn");
  return runningOut ?? top ?? highest(row.windows);
}

/**
 * The rows a phone shows, and the ones behind the fold. Every provider in
 * trouble is shown, the worst first; with none, the one closest to its limit,
 * so the section never opens empty.
 */
export function limitsShown(rows: LimitRow[]): { shown: LimitRow[]; rest: LimitRow[] } {
  const explainingPercent = (row: LimitRow): number => explainingWindow(row)?.percent ?? -1;
  // `sort` is stable, so a tie keeps the given order.
  const inTone = (tone: Tone): LimitRow[] =>
    rows.filter((row) => row.state.tone === tone).sort((a, b) => explainingPercent(b) - explainingPercent(a));
  let shown = [...inTone("bad"), ...inTone("warn")];
  if (shown.length === 0) {
    // Only current figures compete: a 97% that has reset since is not close to any limit.
    const currentPercent = (row: LimitRow): number => highest(row.windows.filter(isCurrent))?.percent ?? -1;
    shown = [...rows].sort((a, b) => currentPercent(b) - currentPercent(a)).slice(0, 1);
  }
  return { shown, rest: rows.filter((row) => !shown.includes(row)) };
}

/** Line two of a row: `Rate limited · Session (5h), resets in 25m`. */
export function limitFacts(row: LimitRow): string {
  const window = explainingWindow(row);
  if (window === null) return row.state.text;
  const facts = `${row.state.text} · ${window.label}`;
  // "Runs out 2d 6h before reset, resets in …" would say the reset twice.
  if (window.reset === null || /\breset\b/i.test(row.state.text)) return facts;
  return `${facts}, ${window.reset.charAt(0).toLowerCase()}${window.reset.slice(1)}`;
}

/** The fold's title: `5 more providers`. */
export function foldTitle(count: number): string {
  return `${count} more provider${count === 1 ? "" : "s"}`;
}

/** What the fold hides: `2 read problems · 1 within limits · 2 no current reading`. */
export function foldSummary(rows: LimitRow[]): string {
  // A failed read counts first: the figures beside it may be healthy but old.
  const failed = rows.filter((row) => row.readFailed).length;
  const within = rows.filter((row) => !row.readFailed && row.state.tone === "good").length;
  const unread = rows.length - failed - within;
  const parts: string[] = [];
  if (failed > 0) parts.push(`${failed} read problem${failed === 1 ? "" : "s"}`);
  if (within > 0) parts.push(`${within} within limits`);
  if (unread > 0) parts.push(`${unread} no current reading`);
  return parts.join(" · ");
}

/** `2 projects' logs not read`; null when every project's were. */
export function unreadLine(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? "1 project's logs not read" : `${count} projects' logs not read`;
}
