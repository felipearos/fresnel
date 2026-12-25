/**
 * The timeline of All projects on a phone (#1027): how the last hours went, in
 * a fold under the list of agents, with one short line per agent. A line opens
 * a sheet with the times a bar this small cannot say. The page's own polls are
 * all it knows: nothing on the server records phase history, so it starts
 * where this browser started watching.
 */
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { duration } from "./backlog-model";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { type Sample, segmentPlace, segmentWord, timelineAxis, type Track, tracks } from "./factory-views-model";
import { AgentFace, LOADING_LABEL, NOTHING_WATCHED, plural, segmentLook, TimelineKey, TimelineNote } from "./factory-views";
import { useShowAll } from "./floor-agents";
import { useProjectName } from "./floor-phone";
import { Fold } from "./fold";
import { InAppLink } from "./in-app-link";
import { Loading } from "./loading";
import { RecordList, RecordRow } from "./record-row";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** How many agents show before the button. */
const TRACKS_FIRST = 8;

/** A line and the clock under the list share these, so a mark stands under the bars it dates. */
const LINE = "flex w-full items-center gap-3 px-4";
const NAME = "w-[8.5rem] shrink-0";

/** Agent names repeat across projects, so an agent is never named without its own. */
function TrackName({ track }: { track: Track }) {
  const nameOf = useProjectName();
  return (
    <>
      <span className="font-medium">{track.loop}</span> <span className="text-muted-foreground">· {nameOf(track.project)}</span>
    </>
  );
}

function TrackLine({ track, fromMs, toMs, onOpen, record }: { track: Track; fromMs: number; toMs: number; onOpen: () => void; record: string }) {
  return (
    <button
      type="button"
      data-record={record}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
        event.currentTarget.focus({ preventScroll: true });
        onOpen();
      }}
      className={cn(
        LINE,
        // The ring is inset: a line reaches the edge of the screen, which would cut one drawn outside it.
        "relative h-8 cursor-pointer text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
      )}
    >
      {/* Spans all the way down: a button may hold nothing else. */}
      <span className={cn("flex items-center gap-1.5", NAME)}>
        <AgentFace project={track.project} loop={track.loop} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm leading-5">
          <TrackName track={track} />
        </span>
      </span>
      {/* The bar is only colours, so a screen reader hears how much the sheet holds instead. */}
      <span className="sr-only">, {track.segments.length === 1 ? "1 stretch" : `${track.segments.length} stretches`}</span>
      <span aria-hidden className="relative block h-4 min-w-0 flex-1 overflow-hidden rounded bg-muted/60">
        {track.segments.map((segment) => {
          const { left, width } = segmentPlace(segment, fromMs, toMs);
          return <span key={segment.from} className={cn("absolute inset-y-0 rounded-sm", segmentLook(segment))} style={{ left: `${left}%`, width: `${width}%` }} />;
        })}
      </span>
    </button>
  );
}

/** The clock under the bars. Five marks, as on a desktop, do not fit in a phone's column. */
function Clock({ ticks }: { ticks: readonly number[] }) {
  const tf = useTimeFormat();
  const [first, middle] = [ticks[0], ticks[(ticks.length - 1) / 2]];
  return (
    <div className={LINE}>
      <span className={NAME} />
      {/* Three equal columns, so the middle mark is in the middle whatever the others' widths. */}
      <div className="grid min-w-0 flex-1 grid-cols-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        <span>{first !== undefined && tf.time(first)}</span>
        <span className="text-center">{middle !== undefined && tf.time(middle)}</span>
        <span className="text-right">now</span>
      </div>
    </div>
  );
}

/** Every stretch of one agent, the newest first: what the desktop says on hover. */
function TrackDetail({ track }: { track: Track }) {
  const tf = useTimeFormat();
  const newest = useMemo(() => [...track.segments].reverse(), [track]);
  return (
    <RecordList
      groups={[{ items: newest }]}
      itemKey={(segment) => String(segment.from)}
      render={(segment) => (
        <RecordRow
          className="px-0"
          title={
            <>
              <span aria-hidden className={cn("mr-1.5 inline-block size-2 rounded-full align-middle", segmentLook(segment))} />
              {segmentWord(segment)}
              {segment.issue !== null && ` #${segment.issue}`}
            </>
          }
          facts={[`${tf.time(segment.from)} – ${tf.time(segment.to)}`]}
          value={
            <>
              <span className="sr-only">lasted </span>
              {duration(Math.max(segment.to - segment.from, 0))}
            </>
          }
        />
      )}
    />
  );
}

function trackSheet(track: Track): SheetRecord {
  return {
    title: <TrackName track={track} />,
    body: <TrackDetail track={track} />,
    foot: (
      <Button asChild>
        <InAppLink href={track.href}>Open the loop</InAppLink>
      </Button>
    ),
  };
}

function HistoryLoading() {
  return (
    <Loading label={LOADING_LABEL}>
      {[0, 1, 2].map((line) => (
        <div key={line} className={cn(LINE, "h-8")}>
          <Skeleton className={cn("h-3.5", NAME)} />
          <Skeleton className="h-4 flex-1" />
        </div>
      ))}
    </Loading>
  );
}

export interface PhoneHistoryProps {
  history: readonly Sample[];
  nowMs: number;
  windowMs: number;
  maxGapMs: number;
  /** No project has answered yet: an empty history is not yet "no agent has been mid-iteration". */
  loading: boolean;
}

export function PhoneHistory({ history, nowMs, windowMs, maxGapMs, loading }: PhoneHistoryProps) {
  const tf = useTimeFormat();
  const records = useDetailSheet("floor-history");
  const [showAll, setShowAll] = useShowAll("history");
  // The kept history can be yesterday's until the first read answers, and a time without its day would mislead.
  const seen = useMemo(() => history.filter(({ at }) => at >= nowMs - windowMs), [history, nowMs, windowMs]);
  const all = useMemo(() => tracks(seen, nowMs, maxGapMs), [seen, nowMs, maxGapMs]);
  const { firstMs, fromMs, ticks } = timelineAxis(seen, nowMs, windowMs);
  return (
    <>
      <div data-page-bleed data-floor-history className="border-y">
        <Fold
          memory="floor-history"
          level={3}
          title={`Last ${plural(Math.round(windowMs / 3_600_000), "hour")}`}
          {...(seen.length === 0 ? {} : { summary: `Seen since ${tf.time(firstMs)}` })}
          startsOpen={false}
          className="[&_h3>button]:px-4"
        >
          <div className="space-y-3 pb-4">
            {all.length > 0 ? (
              <div className="space-y-1">
                <RecordList
                  groups={[{ items: all }]}
                  itemKey={(track) => track.key}
                  first={TRACKS_FIRST}
                  all={showAll}
                  onAll={setShowAll}
                  render={(track) => <TrackLine track={track} fromMs={fromMs} toMs={nowMs} {...records.row(track.key)} />}
                />
                <Clock ticks={ticks} />
              </div>
            ) : loading ? (
              <HistoryLoading />
            ) : (
              <p className="px-4 text-xs leading-5 text-muted-foreground">{NOTHING_WATCHED}</p>
            )}
            <div className="space-y-2 px-4">
              {all.length > 0 && <TimelineKey />}
              <TimelineNote firstMs={firstMs} windowMs={windowMs} />
            </div>
          </div>
        </Fold>
      </div>
      {/* Outside the fold, whose content leaves the page when it closes. */}
      <DetailSheet sheet={records} find={(key) => all.find((track) => track.key === key) ?? (loading && all.length === 0 ? undefined : null)}>
        {trackSheet}
      </DetailSheet>
    </>
  );
}
