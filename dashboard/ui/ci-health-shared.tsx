/** What the CI health page draws the same way on a phone (`ci-health-phone.tsx`) and on a wider screen (`ci-health.tsx`): the cost figures and the words around the 14-day chart. */
import type { CiHealthView } from "../contracts";
import { cn } from "@/lib/utils";
import { anyWaits, trendState, waitCell, waitTone, type CiTrendBar, type CiTrendView } from "./ci-health-model";
import { Quiet } from "./label";
import { Tip } from "./tip";

/** The colour of a figure: a neutral one is the page's text, where `TONE_TEXT` of `shell-parts.tsx` mutes it. */
export const FIGURE_TONE = {
  good: "text-status-good",
  bad: "text-status-bad",
  warn: "text-status-warn",
  neutral: "text-foreground",
} as const;

/** A legend entry: the series' own swatch, then its name. */
const LegendSwatch = ({ tone, children }: { tone: string; children: string }) => (
  <span className="flex items-center gap-1.5">
    <span className={cn("size-[9px] rounded-[3px]", tone)} aria-hidden="true" />
    {children}
  </span>
);

/** One of the header's figures: the number large, what it counts under it. */
const TrendFigure = ({ label, value, tone }: { label: string; value: number; tone: string }) => (
  <div className="text-right">
    <p className={cn("text-lg font-semibold leading-tight tabular-nums", tone)}>{value}</p>
    <p className="text-[10px] text-muted-foreground">{label}</p>
  </div>
);

/** One wait cell: the day's median large, the week's under it. */
const Wait = ({
  title,
  day,
  week,
}: {
  title: string;
  day: { minutes: number | null; iterations: number };
  week: { minutes: number | null; iterations: number };
}) => {
  const cell = waitCell(day, week);
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs text-muted-foreground">{title}</p>
      <Tip content={cell.title}>
        <p className="flex items-baseline gap-1.5">
          {cell.figure !== null && (
            <span className={cn("text-2xl font-semibold tabular-nums tracking-tight", FIGURE_TONE[waitTone(day.minutes)])}>
              {cell.figure}
            </span>
          )}
          <span className="text-xs text-muted-foreground">{cell.unit}</span>
        </p>
      </Tip>
      <p className="text-xs tabular-nums text-muted-foreground">{cell.week}</p>
    </div>
  );
};

/** What flakes and waits cost, each figure with the sentence that says what it is, then the worktrees that could not be read. */
export function CostBody({ health }: { health: CiHealthView }) {
  return (
    <>
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-3">
        {/* The figure and what it IS, in one breath. It is reds × median
            BUILD time, because nothing persists a per-job duration, so it
            over-states a flake in a short job inside a long build; printing
            the number without that sentence would read as measured. */}
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground">CI time lost · 24h</p>
          {health.lostTime.reds === 0 ? (
            // The good case, and it must not read as instrumentation
            // failure: there is no estimate because there is nothing to
            // estimate.
            <Quiet>No known-flake reds in the last 24 hours.</Quiet>
          ) : health.lostTime.minutes === null ? (
            <Quiet>
              {health.lostTime.reds} known-flake reds in 24 h, but no red build in the window could be timed, so
              there is no estimate.
            </Quiet>
          ) : (
            <>
              <p className="flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold tabular-nums tracking-tight">
                  {health.lostTime.minutes}
                </span>
                <span className="text-xs text-muted-foreground">min</span>
              </p>
              <p className="text-xs text-muted-foreground">
                estimated lost to {health.lostTime.reds} known-flake reds in 24 h · from the median build time (
                {health.lostTime.medianBuildMinutes} min), not job time
              </p>
            </>
          )}
        </div>

        {/* What an iteration spends WAITING, which is the other half of
            what a flake costs: the estimate beside it is CI's time, these
            are the loops'. Computed from the coders' own wait logs, so a
            project whose loops have opened no PR has nothing here and
            that is not a fault. */}
        {anyWaits(health.waits) ? (
          <>
            <Wait
              title="Loops waiting on CI"
              day={{ minutes: health.waits.day.ciMinutes, iterations: health.waits.day.ciIterations }}
              week={{ minutes: health.waits.week.ciMinutes, iterations: health.waits.week.ciIterations }}
            />
            <Wait
              title="Waiting on the queue"
              day={{ minutes: health.waits.day.queueMinutes, iterations: health.waits.day.queueIterations }}
              week={{ minutes: health.waits.week.queueMinutes, iterations: health.waits.week.queueIterations }}
            />
          </>
        ) : (
          <div className="sm:col-span-2">
            <Quiet>No iteration has waited on CI or on the queue in the last 7 days.</Quiet>
          </div>
        )}
      </div>
      {/* The unreadable list is named rather than swallowed — "no waits"
          and "nobody looked" are different answers and only one of them
          is good news. */}
      {health.waits.unreadable.length > 0 && (
        <Quiet>
          {health.waits.unreadable.length} worktree
          {health.waits.unreadable.length === 1 ? "" : "s"} could not be read, so these medians are
          incomplete: {health.waits.unreadable.join(", ")}
        </Quiet>
      )}
    </>
  );
}

/** The chart's legend and its three figures. */
export function TrendHead({ trend }: { trend: CiTrendView }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <LegendSwatch tone="bg-status-bad/70">Known-flake reds</LegendSwatch>
        <LegendSwatch tone="bg-status-warn/70">Tickets parked on a flake</LegendSwatch>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <TrendFigure label="Reds · 14 d" value={trend.reds} tone="text-status-bad" />
        <TrendFigure label="Parked · worst day" value={trend.parkedPeak} tone="text-status-warn" />
        <TrendFigure label="Reds · today" value={trend.todayReds} tone="text-foreground" />
      </div>
    </div>
  );
}

/** The plot's lines, each at its value's own height on the shared scale. */
export function Gridlines({ trend }: { trend: CiTrendView }) {
  return trend.ticks.map((tick) => (
    <div
      key={tick}
      aria-hidden="true"
      className={cn("absolute inset-x-0 border-t border-border", tick === 0 ? "border-solid" : "border-dashed")}
      style={{ bottom: `${(tick / trend.peak) * 100}%` }}
    />
  ));
}

/** A day's two bars, in the legend's colours. */
export function DayBars({ bar }: { bar: CiTrendBar }) {
  return (
    <>
      <div className="w-1/2 rounded-t-sm bg-status-bad/70" style={{ height: `${bar.redHeight}%` }} />
      <div className="w-1/2 rounded-t-sm bg-status-warn/70" style={{ height: `${bar.parkedHeight}%` }} />
    </>
  );
}

/** The sentence in the chart's place; nothing when there is a chart to draw. */
export function TrendEmpty({ trend }: { trend: CiTrendView }) {
  const state = trendState(trend);
  if (state === "unrecorded") return <Quiet>The doctor has recorded no days here yet.</Quiet>;
  if (state === "quiet") return <Quiet>No known-flake reds and no parked tickets in the last 14 days.</Quiet>;
  return null;
}
