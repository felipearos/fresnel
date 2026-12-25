/**
 * One file in the Code tab of a pull request on a phone (#1018). The desktop's
 * (`FileBlock`) opens every file and keeps each line whole, so a phone had to
 * drag the code sideways behind two columns of numbers. Here a file is a row
 * that opens in place, its lines wrap under their own indent, and one number
 * stands beside each. `Code` keeps the read, its states and which files are
 * open for both; `pull-phone-model.ts` holds how a line is laid out.
 */
import { ChevronRight, MessageSquare } from "lucide-react";
import { memo, useMemo, useRef, type CSSProperties } from "react";
import { flushSync } from "react-dom";

import type { PullThreadView } from "../contracts";
import { cn } from "@/lib/utils";
import { PRESS } from "./phone-parts";
import { ThreadComments } from "./pull-comments-phone";
import { FILE_LOOK, type CodeFileProps } from "./pull-detail";
import { splitPath, threadsByLine, threadSlot, type DiffFile, type DiffLine } from "./pull-detail-model";
import { lineHang, lineNumber, numberDigits, threadsWord } from "./pull-phone-model";
import { scrollToPlace } from "./scroll-to-place";
import { Diffstat } from "./side-panel";

export function FilePhone({ file, threads, folded, toggle }: CodeFileProps) {
  const { placed, loose } = useMemo(() => threadsByLine(threads, file.path), [threads, file.path]);
  const row = useRef<HTMLButtonElement>(null);
  const look = FILE_LOOK[file.status];
  const { dir, name } = splitPath(file.path);
  const count = [...placed.values()].reduce((sum, list) => sum + list.length, 0) + loose.length;

  const press = () => {
    // Drawn at once: only then is it known where the row went.
    flushSync(toggle);
    if (folded || row.current === null) return;
    // Closed from the middle, the file's lines go from above the reader too, who would land in a later file.
    const tabs = row.current.closest("[data-place-scroll]")?.querySelector("[data-place-sticky]");
    if (tabs && row.current.getBoundingClientRect().top < tabs.getBoundingClientRect().bottom) scrollToPlace(row.current);
  };

  return (
    // No `overflow` here: the row would stick to this box and not under the tabs.
    <section data-file={file.path} className="min-w-0">
      <button
        ref={row}
        type="button"
        aria-expanded={!folded}
        onClick={press}
        // `top-11` is the height of the tabs (`PullTabs` in `pull-phone.tsx`).
        // The hover is solid too: the lines pass behind the row.
        className={cn("sticky top-11 z-10 flex min-h-11 w-full items-center gap-3 bg-background px-4 py-2 text-left", PRESS, "hover:bg-muted", !folded && "border-b")}
      >
        <span className="block min-w-0 flex-1">
          <span className="flex items-start gap-2 text-sm leading-5">
            <look.icon className={cn("mt-0.5 size-4 shrink-0", look.tone)} role="img" aria-label={look.word} />{" "}
            {/* The spaces take no room here; they keep a screen reader from joining the words. */}
            <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{name}</span>
          </span>{" "}
          <span className="flex items-baseline gap-2 pl-6 leading-4">
            {dir !== "" && <span className="min-w-0 font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{dir}</span>} <Diffstat pull={file} />
          </span>
        </span>{" "}
        {count > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <MessageSquare className="size-3.5" aria-hidden />
            <span aria-hidden>{count}</span>
            <span className="sr-only">{threadsWord(count)}</span>
          </span>
        )}
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", !folded && "rotate-90")} aria-hidden />
      </button>
      {!folded && <FileBody file={file} placed={placed} loose={loose} />}
    </section>
  );
}

/** What an open file holds. Kept as drawn while another file turns: one can have over a thousand lines. */
const FileBody = memo(function FileBody({ file, placed, loose }: { file: DiffFile; placed: Map<string, PullThreadView[]>; loose: readonly PullThreadView[] }) {
  return (
    <>
      {/* A phone has no hover to say it in, as the desktop does. */}
      {file.from !== null && <p className="px-4 pt-3 pb-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">Renamed from {file.from}</p>}
      {file.binary ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">Binary file, not shown.</p>
      ) : file.hunks.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">{file.status === "renamed" ? "Renamed without changes." : "No textual changes."}</p>
      ) : (
        <div className="font-mono text-[11px] leading-5 [tab-size:2]" style={{ "--digits": `${numberDigits(file)}ch` } as CSSProperties}>
          {file.hunks.map((hunk, hunkIndex) => (
            <div key={hunkIndex}>
              <p className="bg-status-info/10 px-4 py-0.5 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{hunk.header}</p>
              {hunk.lines.map((line, index) => (
                <Line key={index} line={line} placed={placed} />
              ))}
            </div>
          ))}
        </div>
      )}
      {loose.length > 0 && (
        <div className="border-t bg-muted/30">
          <p className="px-4 pt-3 text-xs text-muted-foreground">Comments on lines no longer in the diff</p>
          <Threads threads={loose} />
        </div>
      )}
    </>
  );
});

function Line({ line, placed }: { line: DiffLine; placed: Map<string, PullThreadView[]> }) {
  const { kind, text } = line;
  const number = lineNumber(line);
  // A removed line carries the old file's threads; any other line the new file's.
  const threads = number === null ? undefined : placed.get(threadSlot(kind === "del" ? "left" : "right", number));
  const { lead, hang } = lineHang(text);
  return (
    <>
      <div data-line={kind} className={cn("flex", kind === "add" && "bg-status-good/10", kind === "del" && "bg-status-bad/10")}>
        <span className="box-content w-(--digits) shrink-0 border-r pr-1.5 pl-2 text-right text-muted-foreground/60 tabular-nums select-none">{number}</span>
        <span className={cn("w-4 shrink-0 text-center select-none", kind === "add" ? "text-status-good" : "text-status-bad")}>{kind === "add" ? "+" : kind === "del" ? "-" : ""}</span>
        <span
          className={cn("min-w-0 flex-1 pr-2 whitespace-pre-wrap [overflow-wrap:anywhere]", kind === "note" && "text-muted-foreground italic")}
          style={hang === 0 ? undefined : { paddingLeft: `${hang}ch`, textIndent: `-${hang}ch` }}
        >
          {lead.includes("\t") ? (
            <>
              {/* Tab stops count from the edge of the box, which the hang moves away from the line's start: tabs get a box of their own. */}
              <span className="inline-block indent-0 whitespace-pre">{lead}</span>
              {text.slice(lead.length)}
            </>
          ) : (
            text
          )}
        </span>
      </div>
      {threads && (
        <div className="border-y bg-muted/30 font-sans">
          <Threads threads={threads} />
        </div>
      )}
    </>
  );
}

function Threads({ threads }: { threads: readonly PullThreadView[] }) {
  return (
    <div className="divide-y divide-border">
      {threads.map((thread) => (
        <div key={thread.id} data-line-thread className="py-3">
          <ThreadComments thread={thread} />
        </div>
      ))}
    </div>
  );
}
