/**
 * What the Comments fold of a pull request holds on a phone (#1017): the
 * latest comment, the ones before it behind one tap, then each review thread
 * as a row that opens in place. `pull-phone-model.ts` holds what the rows say
 * and their order; the desktop draws the same as cards (`Conversation`).
 */
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { PullDetailView, PullThreadView } from "../contracts";
import { cn } from "@/lib/utils";
import { firstWords } from "./first-words";
import { CommentList, PRESS } from "./phone-parts";
import { CommentCard, PartUnread, quotedLines } from "./pull-detail";
import { displayLogin, splitPath } from "./pull-detail-model";
import { orderThreads, repliesWord } from "./pull-phone-model";

export function PullComments({ detail }: { detail: PullDetailView }) {
  const { comments, threads, problems } = detail;
  return (
    <>
      {/* With nothing but threads it draws nothing, and its padding must go too. */}
      <div className="space-y-2 px-4 pb-4 empty:hidden">
        {threads === null && <PartUnread what="The review comments" reason={problems.threads} />}
        <CommentList comments={comments} keyOf={(comment) => comment.id} draw={(comment) => <CommentCard comment={comment} flat />} alone={threads !== null && threads.length === 0} />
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
      {open && <ThreadBody thread={thread} />}
    </li>
  );
}

/** An open thread. Code in its comments wraps as the quoted lines do: nothing here is dragged sideways. */
function ThreadBody({ thread }: { thread: PullThreadView }) {
  const { dir } = splitPath(thread.path);
  const lines = thread.hunk ? quotedLines(thread.hunk) : [];
  return (
    <div className="space-y-3 pt-1 pb-4">
      {dir !== "" && <p className="px-4 font-mono text-[11px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">{dir}</p>}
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
      <ThreadComments thread={thread} />
    </div>
  );
}

/** What was said in a thread, its replies set in. The Code tab draws it too, between the lines (`pull-code-phone.tsx`). */
export function ThreadComments({ thread }: { thread: PullThreadView }) {
  const [root, ...replies] = thread.comments;
  if (root === undefined) return null;
  return (
    <div className="space-y-3 px-4 [&_pre]:[overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap">
      <CommentCard comment={root} flat />
      {replies.length > 0 && (
        <div className="space-y-3 border-l-2 pl-3">
          {replies.map((reply) => (
            <CommentCard key={reply.id} comment={reply} flat />
          ))}
        </div>
      )}
    </div>
  );
}
