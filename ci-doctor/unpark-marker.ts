/**
 * The marker an unpark leaves on its ticket, and how it is read back.
 *
 * Apart from `ci-doctor/unpark.ts`, which writes it, because the gate reads it
 * too (`parkedFrom`), and `unpark.ts` imports the gate.
 */
import { createHash } from "node:crypto";

import type { IssueComment } from "../claims/block-reason";

/**
 * The searchable half of an unpark marker: the diagnosis as a hash.
 *
 * A case key is `flake:src/a.test.ts > flaps` — quotes, spaces, `>`, `/` — so
 * it cannot go in an HTML comment attribute unescaped and cannot be searched
 * for. `caseToken` in `case-issue.ts:81-83` makes the same trade for the same
 * reason, at the same 16 hex characters, which is the width GitHub's search
 * matches exactly.
 */
export const diagnosisToken = (diagnosis: string): string =>
  createHash("sha256").update(diagnosis).digest("hex").slice(0, 16);

/** `<!-- ci-doctor unpark ticket=1557 diagnosis=0f1e… -->` — the durable record that this unpark happened. */
export const unparkMarker = (ticket: number, diagnosis: string): string =>
  `<!-- ci-doctor unpark ticket=${ticket} diagnosis=${diagnosisToken(diagnosis)} -->`;

const MARKER = /<!--\s*ci-doctor unpark ticket=(\d+) diagnosis=([0-9a-f]{16})\s*-->/g;

/**
 * Each diagnosis this ticket has been unparked for, and the index of the
 * newest comment that records it.
 *
 * The index, not the timestamp. `gh issue view --json comments` lists oldest
 * first, so position alone answers the one question that needs an ordering —
 * has the coder parked this ticket AGAIN since the unpark? — without trusting
 * a `createdAt` that may be absent, and without a clock.
 *
 * Keyed on the ticket number as well as the hash, because a comment may quote
 * another ticket's marker — a hand-off note, a mirrored block — and a quoted
 * marker must not spend this ticket's budget.
 */
export function markerIndex(ticket: number, comments: readonly IssueComment[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const [at, comment] of comments.entries()) {
    for (const found of comment.body.matchAll(MARKER)) {
      if (Number(found[1]) === ticket) seen.set(found[2]!, at);
    }
  }
  return seen;
}
