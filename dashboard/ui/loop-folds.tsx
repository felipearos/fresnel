/**
 * A loop's sections as closed rows (#1008): the phone form of its page, under
 * what the loop is doing now. `loop-folds-model.ts` decides what each row and
 * counter says, and the page hands over the bodies; a closed row mounts none.
 */
import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { Fold, type FoldHandle, useFold } from "./fold";
import { type FoldSummary, LOOP_FOLDS, loopFoldMemory, type LoopFoldId, type StripFacts, stripCounters } from "./loop-folds-model";
import { Loading } from "./loading";
import { SummaryStrip } from "./summary-strip";

export interface LoopFoldRow extends FoldSummary {
  body: ReactNode;
}

/** The lines that hold whatever the loop's row says. */
export const RAW_LOG_LINE = "the iteration log, streamed while open";
export const NOTIFICATIONS_LINE = "alerts this loop raised";
/** Said by a row whose read is still out. */
export const READING_LINE = "Reading…";

interface LoopFoldListProps {
  project: string;
  loop: string;
  /** A section that is missing or null has no row. */
  rows: Partial<Record<LoopFoldId, LoopFoldRow | null>>;
  folds?: Record<LoopFoldId, FoldHandle>;
}

function LoopFoldList({ project, loop, rows, folds }: LoopFoldListProps) {
  return (
    <div className="divide-y border-y">
      {LOOP_FOLDS.map(({ id, title }) => {
        const row = rows[id];
        if (!row) return null;
        return (
          <Fold
            key={id}
            fold={folds?.[id]}
            memory={loopFoldMemory(project, loop, id)}
            title={title}
            summary={row.summary}
            tone={row.tone}
            startsOpen={row.startsOpen}
          >
            <div className="space-y-4 pb-4">{row.body}</div>
          </Fold>
        );
      })}
    </div>
  );
}

/** The strip of counters and the rows its taps open. */
export function LoopFolds({ facts, ...list }: Omit<LoopFoldListProps, "folds"> & { facts: StripFacts }) {
  const folds: Record<LoopFoldId, FoldHandle> = {
    activity: useFold(),
    issues: useFold(),
    repositories: useFold(),
    plugins: useFold(),
    notifications: useFold(),
    "raw-log": useFold(),
    cost: useFold(),
    runs: useFold(),
    control: useFold(),
    run: useFold(),
  };
  return (
    <>
      <SummaryStrip
        label={`${list.loop} in numbers`}
        counters={stripCounters(facts).map(({ fold, ...counter }) => ({ ...counter, onJump: () => folds[fold].reveal() }))}
      />
      <LoopFoldList {...list} folds={folds} />
    </>
  );
}

/** The same rows before the loop's row is read, remembered under the same keys, so one left open is open when it lands. */
export function LoopFoldsLoading({ project, loop, bodies }: { project: string; loop: string; bodies: Record<LoopFoldId, ReactNode> }) {
  const reading = (id: LoopFoldId): LoopFoldRow => ({ summary: READING_LINE, body: bodies[id] });
  return (
    <>
      <Loading>
        <Skeleton className="h-11 w-full" />
      </Loading>
      <LoopFoldList
        project={project}
        loop={loop}
        rows={{
          activity: reading("activity"),
          issues: reading("issues"),
          repositories: reading("repositories"),
          plugins: reading("plugins"),
          notifications: { summary: NOTIFICATIONS_LINE, body: bodies.notifications },
          "raw-log": { summary: RAW_LOG_LINE, body: bodies["raw-log"] },
          cost: reading("cost"),
          runs: reading("runs"),
          control: reading("control"),
          run: reading("run"),
        }}
      />
    </>
  );
}
