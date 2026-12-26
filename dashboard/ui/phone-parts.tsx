/**
 * What a ticket and a pull request on a phone draw alike (#1015, #1016): a
 * titled part, a number that opens its ticket, the comments with the newest in
 * reach, and the one notice that stands where the full read is missing. And
 * `WarnLines`, for any page whose read came with problems (#1044).
 */
import { CircleAlert, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { PullVerdict } from "../contracts";
import { cn } from "@/lib/utils";
import { NoticeWords } from "./page-frame";
import { earlierWord, splitComments } from "./ticket-phone-model";

/** A row that is pressed. The ring is inset: a row reaches the edge of the screen, which would cut one drawn outside it. */
export const PRESS =
  "cursor-pointer transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted";

/** On Markdown: its code and its tables wrap, so nothing in a comment is dragged sideways. */
export const WRAPS = "[&_pre]:[overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap [&_:is(th,td)]:[overflow-wrap:anywhere] [&_:is(th,td)]:whitespace-normal";

/** A number in a line of text that opens its ticket. Its underline says so: there is no hover here. */
export function NumberButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-sm text-left underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      {children}
    </button>
  );
}

export function Part({ title, flush = false, children }: { title: string; /** Its rows bring their own padding. */ flush?: boolean; children: ReactNode }) {
  return (
    <section className={cn("border-t pt-2.5", flush ? "pb-0" : "px-4 pb-3")}>
      <h3 className={cn("text-xs font-medium text-muted-foreground", flush ? "px-4" : "pb-1.5")}>{title}</h3>
      {children}
    </section>
  );
}

/** What went wrong with a read, over the rows it still brought: an amber line each, which a tap opens in full. */
export function WarnLines({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null;
  return (
    <ul data-warn-lines className="text-xs text-status-warn">
      {lines.map((line, index) => (
        <li key={`${index}:${line}`} className="flex min-h-8 items-center gap-2">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          <NoticeWords>{line}</NoticeWords>
        </li>
      ))}
    </ul>
  );
}

/** The latest comment, then the ones before it behind one tap, newest first. */
export function CommentList<T extends { body: string; verdict?: PullVerdict | null }>({
  comments,
  keyOf,
  draw,
  alone = true,
}: {
  /** Oldest first. */
  comments: readonly T[];
  /** What tells one from another, so a new comment starts folded and takes no other's fold. `place` counts from the oldest. */
  keyOf: (comment: T, place: number) => string | number;
  draw: (comment: T) => ReactNode;
  /** Nothing else stands beside it, so an empty list has to say so. */
  alone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { latest, earlier, markers } = splitComments(comments);
  if (latest === null && alone) return <p className="text-xs text-muted-foreground">{markers > 0 ? "Only the loops' hidden markers." : "No comments yet."}</p>;
  if (latest === null && markers === 0) return null;
  return (
    <div className="space-y-2">
      {latest !== null && <div key={keyOf(latest, earlier.length)}>{draw(latest)}</div>}
      {earlier.length > 0 && (
        <Button variant="outline" className="h-11 w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
          {earlierWord(earlier.length, open)}
        </Button>
      )}
      {open && earlier.length > 0 && (
        <div className="divide-y divide-border">
          {earlier.map((comment, index) => (
            <div key={keyOf(comment, earlier.length - 1 - index)} className="py-3 first:pt-1">
              {draw(comment)}
            </div>
          ))}
        </div>
      )}
      {markers > 0 && <p className="text-xs text-muted-foreground">{markers} more from the loops: hidden markers only, nothing to read.</p>}
    </div>
  );
}

/** Instead of the full read: why it is missing, and what to do. `message` null is the hosted dashboard, where nothing failed. */
export function UnreadNotice({
  what,
  parts,
  message,
  where,
  retry,
  busy,
}: {
  /** What could not be read, to start a sentence. */
  what: string;
  /** What the full read would have brought. */
  parts: string;
  message: string | null;
  /** The site that has it too; null with no address there. */
  where: string | null;
  retry: () => void;
  busy: boolean;
}) {
  if (message === null) {
    return (
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        {parts} are on the machine's own dashboard{where === null ? "." : `, and on ${where}.`}
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2 border-t px-4 py-2 text-xs">
      <CircleAlert className="size-3.5 shrink-0 text-status-warn" aria-hidden />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {what} could not be read in full: {message}
      </p>
      <Button variant="outline" className="h-11 shrink-0" onClick={retry} disabled={busy}>
        {busy ? "Trying…" : "Try again"}
      </Button>
    </div>
  );
}
