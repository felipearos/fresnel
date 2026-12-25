/**
 * What the Comments fold of a pull request holds on a phone (#1017): the
 * latest comment, the ones before it behind one tap, then each review thread
 * as a row that opens in place. `pull-phone-model.ts` holds what the rows say
 * and their order; the desktop draws the same as cards (`Conversation`).
 */
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { PullCommentView, PullDetailView, PullThreadView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CommentCard, PartUnread, quotedLines } from "./pull-detail";
import { displayLogin, splitPath } from "./pull-detail-model";
import { firstWords, orderThreads, repliesWord } from "./pull-phone-model";
import { earlierWord, splitComments } from "./ticket-phone-model";

/** The ring is inset: a row reaches the edge of the screen, which would cut one drawn outside it. */
export const PRESS =
  "cursor-pointer transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted";

export function PullComments({ detail }: { detail: PullDetailView }) {
  const { comments, threads, problems } = detail;
  return (
    <>
      {/* With nothing but threads it draws nothing, and its padding must go too. */}
      <div className="space-y-2 px-4 pb-4 empty:hidden">
        {threads === null && <PartUnread what="The review comments" reason={problems.threads} />}
        <Comments comments={comments} alone={threads !== null && threads.length === 0} />
      </div>
      {threads !== null && threads.length > 0 && (
        <ul data-threads className="divide-y divide-border border-t">
          {orderThreads(threads).map((thread) => (
            <ThreadRow key={thread.id} thread={thread} />
          ))}
        </ul>
      )}
    </>
  );
}

/** The latest comment, then the ones before it behind one tap, newest first. `alone`: the fold holds nothing else, so an empty list has to say so. */
function Comments({ comments, alone }: { comments: readonly PullCommentView[]; alone: boolean }) {
  const [open, setOpen] = useState(false);
  const { latest, earlier, markers } = splitComments(comments);
  if (latest === null && alone) return <p className="text-xs text-muted-foreground">{markers > 0 ? "Only the loops' hidden markers." : "No comments yet."}</p>;
  return (
    <>
      {/* By its id, so a newer one starts folded. */}
      {latest !== null && <CommentCard key={latest.id} comment={latest} flat />}
      {earlier.length > 0 && (
        <Button variant="outline" className="h-11 w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
          {earlierWord(earlier.length, open)}
        </Button>
      )}
      {open && earlier.length > 0 && (
        <div className="divide-y divide-border">
          {earlier.map((comment) => (
            <div key={comment.id} className="py-3 first:pt-1">
              <CommentCard comment={comment} flat />
            </div>
          ))}
        </div>
      )}
      {markers > 0 && <p className="text-xs text-muted-foreground">{markers} more from the loops: hidden markers only, nothing to read.</p>}
    </>
  );
}

/** Who opened a thread and with what, in one line; empty when nothing was read of it. */
function openingLine({ outdated, comments: [first] }: PullThreadView): string {
  const parts = outdated ? ["Outdated"] : [];
  if (first !== undefined) {
    const author = first.author === null ? "someone" : displayLogin(first.author.login);
    const words = firstWords(first.body);
    parts.push(words === "" ? author : `${author}: ${words}`);
  }
  return parts.join(" · ");
}

function ThreadRow({ thread }: { thread: PullThreadView }) {
  const [open, setOpen] = useState(false);
  const opening = openingLine(thread);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left", PRESS)}>
        <span className="block min-w-0 flex-1">
          <span className="flex items-baseline gap-2 text-sm leading-5">
            <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
              {splitPath(thread.path).name}
              {thread.line !== null && <span className="font-normal text-muted-foreground tabular-nums">:{thread.line}</span>}
            </span>{" "}
            {/* The spaces take no room here; they keep a screen reader from joining the words. */}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{repliesWord(thread)}</span>
          </span>{" "}
          {opening !== "" && <span className="block truncate text-xs leading-4 text-muted-foreground">{opening}</span>}
        </span>
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      {open && <ThreadBody thread={thread} quote />}
    </li>
  );
}

/** An open thread. Without `quote` it leaves out where it was left, for a place that shows that already. */
export function ThreadBody({ thread, quote }: { thread: PullThreadView; quote: boolean }) {
  const [root, ...replies] = thread.comments;
  const { dir } = splitPath(thread.path);
  const lines = quote && thread.hunk ? quotedLines(thread.hunk) : [];
  return (
    <div className="space-y-3 pt-1 pb-4">
      {quote && dir !== "" && <p className="px-4 font-mono text-[11px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">{dir}</p>}
      {lines.length > 0 && (
        <pre className="border-y font-mono text-[11px] leading-5">
          {lines.map((line, index) => (
            <div
              key={index}
              className={cn(
                "px-4 [overflow-wrap:anywhere] whitespace-pre-wrap",
                line.startsWith("+") && "bg-status-good/10",
                line.startsWith("-") && "bg-status-bad/10",
              )}
            >
              {line || " "}
            </div>
          ))}
        </pre>
      )}
      {root && (
        <div className="space-y-3 px-4">
          <CommentCard comment={root} flat />
          {replies.length > 0 && (
            <div className="space-y-3 border-l-2 pl-3">
              {replies.map((reply) => (
                <CommentCard key={reply.id} comment={reply} flat />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
