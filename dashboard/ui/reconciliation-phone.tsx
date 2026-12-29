/**
 * The Reconciliation page on a phone (#1067): what is left over in groups, all
 * open, and the sheet a row opens with the whole path and what to do about it.
 * Nothing is removed from here: the action bar and a prunable entry's sheet lead
 * to the Clean up panel of the project's Worktrees settings. The list has the
 * entries of every repository of the project, so a sheet's link names its path.
 * What the words say is decided in `reconciliation-model.ts`.
 */
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionBar } from "./bottom-bar";
import { CopyFoot } from "./copy-foot";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { InAppLink } from "./in-app-link";
import { SkeletonRows } from "./loading";
import { Toned } from "./loop-parts";
import {
  countLine,
  findLeftover,
  prunableCount,
  rowFact,
  whatToDo,
  type Leftover,
  type LeftoverGroup,
  type ReconciliationView,
} from "./reconciliation-model";
import { RecordList, RecordRow } from "./record-row";
import { Dot, TONE_TEXT, toneOf } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";
import { cleanUpHref } from "./worktree-cleanup-model";

/** Every group is open, so each shows few rows at first. */
const FIRST_IN_GROUP = 5;

/** The page below 768 px. `groups` is null while the first read is out. */
export function ReconciliationOnPhone({
  project,
  groups,
  sheet,
}: {
  project: string;
  groups: readonly LeftoverGroup[] | null;
  sheet: DetailSheetControl;
}) {
  if (groups === null) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-5 w-52" />
        <div data-page-bleed className="border-y">
          {/* The first and last row get back the padding a list inside a card does without. */}
          <SkeletonRows count={3} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
        </div>
      </div>
    );
  }
  const prunable = prunableCount(groups);
  return (
    <div className="space-y-5">
      <p className="text-sm">{countLine(groups.reduce((sum, group) => sum + group.entries.length, 0))}</p>
      {groups.map((group) => (
        <Group key={group.kind} group={group} sheet={sheet} />
      ))}
      {prunable > 0 && (
        <ActionBar label="Clean up">
          <Button asChild className="h-11 flex-1">
            <InAppLink href={cleanUpHref(project)}>Clean up {prunable} in Settings</InAppLink>
          </Button>
        </ActionBar>
      )}
    </div>
  );
}

function Group({ group: { kind, line, entries }, sheet }: { group: LeftoverGroup; sheet: DetailSheetControl }) {
  const headingId = `reconciliation-${kind}`;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="flex items-center gap-1.5 text-sm font-medium">
        <State word={kind} />{" "}
        <span className="font-normal text-muted-foreground tabular-nums">{entries.length}</span>
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">{line}</p>
      <div data-page-bleed className="mt-2 border-y">
        <RecordList
          groups={[{ items: entries }]}
          first={FIRST_IN_GROUP}
          itemKey={(entry) => entry.key}
          render={(entry) => (
            <RecordRow
              className="px-4"
              leading={<Dot tone={toneOf(entry.kind)} />}
              title={<span className="font-mono">{entry.name}</span>}
              facts={[rowFact(entry)]}
              {...sheet.row(entry.key)}
            />
          )}
        />
      </div>
    </section>
  );
}

/** The sheet of the entry a row opened; one that was cleaned up has nothing left to say or to do here. `view` is null while the first read is out. */
export function LeftoverSheet({ project, view, sheet }: { project: string; view: ReconciliationView | null; sheet: DetailSheetControl }) {
  return (
    <DetailSheet sheet={sheet} find={(key) => (view === null ? undefined : findLeftover(view, key))} whenGone="close">
      {(entry) => ({
        title: <span className="font-mono">{entry.name}</span>,
        body: <LeftoverBody entry={entry} />,
        foot: <CopyFoot text={entry.path} label="Copy path" main={entry.kind === "prunable" ? <CleanUpLink project={project} path={entry.path} /> : undefined} />,
      })}
    </DetailSheet>
  );
}

/** As wide as its words and then some: half of a 360 px row is too narrow for them. */
const CleanUpLink = ({ project, path }: { project: string; path: string }) => (
  <Button asChild className="h-11 flex-auto">
    <InAppLink href={cleanUpHref(project, path)}>Clean up in Settings</InAppLink>
  </Button>
);

function LeftoverBody({ entry }: { entry: Leftover }) {
  const fields: { label: string; value: ReactNode }[] = [
    { label: "State", value: <State word={entry.kind} /> },
    // Selectable, and with its spaces kept: this is the way out when the copy is refused.
    { label: "Path", value: <span className="font-mono whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{entry.path}</span> },
  ];
  if (entry.kind === "unattributed") {
    fields.push({ label: "Record", value: entry.reason }, { label: "Loop status", value: <State word={entry.loopStatus} /> });
  }
  fields.push({ label: "What to do", value: whatToDo(entry.kind) });
  return <DetailFields fields={fields} />;
}

const State = ({ word }: { word: string }) => (
  <span className={TONE_TEXT[toneOf(word)]}>
    <Toned word={word} />
  </span>
);
