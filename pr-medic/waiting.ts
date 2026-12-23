/**
 * How a pull request says it waits on another one: the `waits-on-pr` label and
 * the marker comment `case.ts wait` leaves, read the same way by everyone.
 *
 * Not a gate, and it imports none of its readers: the medic's gate, `case.ts`
 * and the hand-off sweep (`claims/merge-handoff.ts`) all ask this module, so a
 * wait cannot stand for one of them and be over for another.
 */
import { WAITS_ON_PR_LABEL } from "../frontier/pull-requests";

export interface Wait {
  /** The marker's text, whole: it identifies one wait. */
  mark: string;
  /** The medic that put the pull request down. */
  loop: string;
  /** The head it was put down at; a push after it ends the wait. */
  head: string;
  /** The pull request it waits for. */
  on: number;
  /** When the comment was written, 0 when that cannot be read. */
  atMs: number;
}

/** `at` makes two waits on the same head and the same pull request two markers. */
export const waitMarker = (loop: string, head: string, on: number, nowMs: number): string =>
  `<!-- pr-medic:wait ${loop} ${head} on=${on} at=${nowMs} -->`;

// The number is bounded so that it always parses to an exact integer.
const WAIT = /<!-- pr-medic:wait (\S+) (\S+) on=([1-9]\d{0,14}) at=\d+ -->/g;

/**
 * The last wait marker in a pull request's comments. Only from comments this
 * login wrote, as the hand-off's markers are read: the repository may be
 * public, and a marker decides who works on the pull request. Never throws.
 */
export function newestWait(comments: unknown): Wait | null {
  if (!Array.isArray(comments)) return null;
  let newest: Wait | null = null;
  for (const comment of comments as ({ body?: unknown; createdAt?: unknown; viewerDidAuthor?: unknown } | null | undefined)[]) {
    if (typeof comment?.body !== "string" || comment.viewerDidAuthor === false) continue;
    const at = typeof comment.createdAt === "string" ? Date.parse(comment.createdAt) : NaN;
    for (const found of comment.body.matchAll(WAIT)) {
      newest = { mark: found[0], loop: found[1] ?? "", head: found[2] ?? "", on: Number(found[3]), atMs: Number.isNaN(at) ? 0 : at };
    }
  }
  return newest;
}

/**
 * The pull request one waits for, or null when it waits for none: the label is
 * off, no marker says which, or the head moved since. Whether that pull
 * request is still open is the caller's to ask.
 */
export function waitOn(labels: readonly string[], wait: Wait | null, head: string): number | null {
  return wait !== null && wait.head === head && labels.includes(WAITS_ON_PR_LABEL) ? wait.on : null;
}
