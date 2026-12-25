/**
 * What a fold decides (#992), without drawing it: a section closed to one
 * line, which opens by itself when something new in it needs the operator.
 * It opens once for each such thing, so a fold the operator closed stays
 * closed over what they have already seen.
 */

/** The one line a closed panel says on how it stands, so a phone need not open it to know. */
export interface FoldLine {
  summary: string;
  /** Absent when there is no trouble, so a calm line draws like any other. */
  tone?: "warn";
  /** A read behind the panel failed, so the fold opens by itself: what it says may be wrong. */
  failed: boolean;
}

export interface FoldState {
  open: boolean;
  /** Whether the operator has turned it, now or on an earlier visit. */
  touched: boolean;
  /** The ids known already; null until the first read. */
  seen: readonly string[] | null;
}

/** What the page says of the fold at each read. */
export interface FoldPage {
  startsOpen?: boolean;
  /** The ids of what needs the operator; undefined while the data is unread. */
  needs?: readonly string[];
}

/** What the browser keeps of a fold: all of it, so what arrives while the page is away still counts as new. */
export type FoldMemory = FoldState;

export function firstFold(memory: FoldMemory | null, page: FoldPage): FoldState {
  if (memory) return settleFold(memory, page);
  return { open: page.startsOpen ?? false, touched: false, seen: page.needs ?? null };
}

/**
 * The fold after a new read. It is called while rendering, so it returns the
 * same object when nothing changes. It never closes a fold: only the operator
 * does.
 */
export function settleFold(state: FoldState, page: FoldPage): FoldState {
  let { open, seen } = state;
  if (!state.touched && page.startsOpen) open = true;
  if (page.needs) {
    if (seen === null) {
      seen = page.needs;
    } else {
      const known = new Set(seen);
      const added = page.needs.filter((id) => !known.has(id));
      if (added.length > 0) {
        open = true;
        // Ids that went away stay, so a read that blips does not reopen the fold.
        seen = [...seen, ...added];
      }
    }
  }
  return open === state.open && seen === state.seen ? state : { ...state, open, seen };
}

/** The fold as the operator turned it, with all it holds now taken as seen, beside what was. */
export function turnFold(state: FoldState, open: boolean, page: FoldPage): FoldState {
  return { ...settleFold(state, page), open, touched: true };
}

/** Where the browser keeps a fold's memory. */
export function foldKey(key: string): string {
  return `ralph.fold.${key}`;
}

export function writeFold(state: FoldState): string {
  const { open, touched, seen } = state;
  return JSON.stringify({ open, touched, seen });
}

/** The memory in `text`, or null for anything that is not one: the fold then starts as new. */
export function readFold(text: string | null): FoldMemory | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { open, touched, seen } = value as { open?: unknown; touched?: unknown; seen?: unknown };
  if (typeof open !== "boolean" || typeof touched !== "boolean") return null;
  if (seen === null) return { open, touched, seen };
  if (!Array.isArray(seen) || !seen.every((id) => typeof id === "string")) return null;
  return { open, touched, seen };
}
