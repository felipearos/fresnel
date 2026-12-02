/**
 * Who wrote a journal entry, in the two places it is recorded: the
 * `Loop: **<loop>**` signature in the entry, and the subject of the commit
 * that published it. The writer (`records/publish-journal.ts`) and the reader
 * (`loop/observe.ts`) share these so the two can never drift apart. The dashboard
 * keeps its own copy (`dashboard/adapter.ts`): it may not import ralph
 * TypeScript.
 */

/** A loop's signature in the entry body; group 1 is the loop. */
export const JOURNAL_SIGNATURE = /\bLoop:\s*\*\*([a-z][a-z0-9]*)\*\*/i;

/** The subject of the commit that publishes one entry. */
export function commitSubject(loop: string, displayName: string, issue: string): string {
  return `chore(${loop}): journal ${displayName.toLowerCase()} #${issue}`;
}

/** The loop a `commitSubject` names, or null for any other commit. */
export function subjectLoop(subject: string): string | null {
  return /^chore\(([a-z][a-z0-9]*)\): journal /.exec(subject)?.[1] ?? null;
}
