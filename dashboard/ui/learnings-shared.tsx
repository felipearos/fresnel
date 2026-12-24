/** What the learnings list (`learnings.tsx`) and its phone form (`learnings-phone.tsx`) both use. */
import type { LearningFiledView } from "../contracts";
import { plainNotice, type CommandError, type Result } from "./command-model";
import { readAnswer, settleWrite } from "./form-draft-session";
import { filingOutcome, inlinePieces, type FilingOutcome } from "./learnings-model";

export const FILE_ROUTE = "/api/learnings/file";

export const LINK = "text-status-info underline-offset-2 hover:underline";

/** An entry's text with its `code` and **bold** drawn, never as injected HTML. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {inlinePieces(text).map((piece, index) =>
        piece.kind === "code" ? (
          <code key={index} className="rounded-sm bg-muted/60 px-1 font-mono text-[0.85em]">
            {piece.text}
          </code>
        ) : piece.kind === "bold" ? (
          <strong key={index} className="font-semibold">
            {piece.text}
          </strong>
        ) : (
          <span key={index}>{piece.text}</span>
        ),
      )}
    </>
  );
}

/**
 * What a File ticket came to, or null for a cancelled one. The shared settle
 * step (#336): the learnings read is refreshed whatever the answer (a refused
 * filing may still have landed); an empty answer is a problem.
 */
export function settleFiling(result: Result<LearningFiledView | null, CommandError>, refresh: () => void): FilingOutcome | null {
  const settled = settleWrite(result, readAnswer<LearningFiledView>, refresh);
  if (settled === null) return null;
  return settled.ok ? filingOutcome(settled.answer) : { kind: "problem", text: plainNotice(settled.error) };
}
