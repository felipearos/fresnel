/**
 * The Timeline tab of a pull request on a phone (#1018). The desktop's
 * (`Timeline`) starts at the oldest event and draws every comment as a card,
 * so what happened last was many screens down. This one starts at the newest,
 * and folds a run of commits and a long comment to what says enough.
 * `pull-phone-model.ts` holds which rows there are and what is cut; the words
 * of an event are the desktop's own (`EventWords`).
 */
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import type { PullDetailView, PullEventView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PRESS } from "./phone-parts";
import { eventLook, EventWords, Markdown, Marker, PartUnread, When } from "./pull-detail";
import { displayLogin, visibleText } from "./pull-detail-model";
import { excerptOf, FIRST_EVENTS, timelineRows } from "./pull-phone-model";
import { Quiet, useNow } from "./side-panel";

export function TimelinePhone({ detail: { timeline, problems } }: { detail: PullDetailView }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  const rows = useMemo(() => timelineRows(timeline ?? [], all), [timeline, all]);
  if (timeline === null) {
    return (
      <div className="p-4">
        <PartUnread what="The timeline" reason={problems.timeline} />
      </div>
    );
  }
  if (timeline.length === 0) return <Quiet>Nothing has happened yet.</Quiet>;
  return (
    <>
      <ol className="relative px-4 py-2 text-xs leading-5 text-muted-foreground">
        <span className="absolute top-6 bottom-6 left-[1.6rem] w-px bg-border" aria-hidden />
        {rows.map(({ key, events }) => (
          <li key={key} className="relative flex gap-3">
            {events.length > 1 ? <CommitRun events={events} now={now} /> : <EventRow event={events[0]!} now={now} />}
          </li>
        ))}
      </ol>
      {timeline.length > FIRST_EVENTS && (
        <Button variant="outline" className="mx-4 mb-4 h-11 w-[calc(100%-2rem)]" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${timeline.length}`}
        </Button>
      )}
    </>
  );
}

/** A commit's short id. The padding gives a thumb more room and takes none in the line. */
function Sha({ event: { ref, url } }: { event: PullEventView }) {
  if (ref === null) return null;
  if (url === null) return <span className="shrink-0 font-mono text-[11px]">{ref}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="-mx-1 shrink-0 px-1 py-2 font-mono text-[11px] underline underline-offset-2">
      {ref}
    </a>
  );
}

/** Two or more commits in a row, newest first: one line that opens in place. */
function CommitRun({ events, now }: { events: PullEventView[]; now: number }) {
  const [open, setOpen] = useState(false);
  const authors = [...new Set(events.flatMap(({ actor }) => (actor === null ? [] : [displayLogin(actor.login)])))];
  return (
    <>
      <Marker {...eventLook(events[0]!)} className="mt-3" />
      <div className="min-w-0 flex-1">
        {/* Pressed as far as the edge of the screen, and clear of the rail on its left. */}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("-mr-4 -ml-2 flex min-h-11 w-[calc(100%+1.5rem)] items-start py-3 pr-4 pl-2 text-left", PRESS)}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="font-medium text-foreground">{authors.join(", ") || "someone"}</span> added {events.length} commits
          </span>{" "}
          {/* The space takes no room here; it keeps a screen reader from joining the words. */}
          <When at={events[0]!.at} now={now} />
          <ChevronRight className={cn("mt-0.5 ml-1 size-4 shrink-0 transition-transform", open && "rotate-90")} aria-hidden />
        </button>
        {open && (
          <ul className="space-y-2 pb-3">
            {events.map((event, index) => (
              // From the oldest, so that a commit keeps its key when a newer one arrives.
              <li key={events.length - index} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 text-foreground [overflow-wrap:anywhere]">{event.text}</span>
                <Sha event={event} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function EventRow({ event, now }: { event: PullEventView; now: number }) {
  const body = (event.kind === "commented" || event.kind === "reviewed") && event.text !== null && visibleText(event.text) !== "" ? event.text : null;
  return (
    <>
      <Marker {...eventLook(event)} className="mt-1.5" />
      <div className="min-w-0 flex-1 py-1.5">
        <p className="flex items-start">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {event.kind === "committed" ? (
              <>
                <span className="font-medium text-foreground">{event.actor ? displayLogin(event.actor.login) : "someone"}</span> committed <span className="text-foreground">{event.text}</span> <Sha event={event} />
              </>
            ) : (
              <EventWords event={event} wholeLabel />
            )}
          </span>{" "}
          <When at={event.at} now={now} />
        </p>
        {body !== null && <EventBody body={body} />}
      </div>
    </>
  );
}

/** What a comment or a review says: whole when short, else its first three lines until it is opened. */
function EventBody({ body }: { body: string }) {
  const [open, setOpen] = useState(false);
  const excerpt = useMemo(() => excerptOf(body), [body]);
  return (
    <div className="text-foreground">
      {excerpt !== null && !open ? (
        <p className="line-clamp-3 text-[13px] [overflow-wrap:anywhere]">{excerpt}</p>
      ) : (
        // Code wraps: nothing here is dragged sideways.
        <Markdown className="[&_pre]:[overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap">{body}</Markdown>
      )}
      {excerpt !== null && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("-mb-1.5 -ml-2 flex h-11 items-center rounded-md px-2 text-xs font-medium text-muted-foreground", PRESS)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
