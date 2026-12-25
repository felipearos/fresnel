/**
 * The Labels page on a phone (#1058): the answer in a headline, the missing
 * labels, the rest behind folds, and the sheet a row opens with all there is to
 * know of a label. Under the thumb, a button to every create command at once
 * (#1059). What the words say is decided in `labels-model.ts`.
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, CircleAlert, CircleCheck, CircleHelp, RotateCw, TriangleAlert } from "lucide-react";

import type { LabelsView, ProjectLabelView } from "../contracts";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionBar } from "./bottom-bar";
import { CopyFoot } from "./copy-foot";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold } from "./fold";
import {
  commandsWords,
  createCommand,
  createCommands,
  descriptionOf,
  findLabel,
  headline,
  labelHref,
  labelKey,
  labelsPage,
  labelState,
  loopsByRole,
  neededBy,
  phoneLabels,
  rowFact,
  stopsText,
  swatch,
} from "./labels-model";
import { SkeletonRows } from "./loading";
import { RecordList, RecordRow } from "./record-row";
import type { DetailSheetControl } from "./use-detail-sheet";

/** Here and not in `labels.tsx`, which draws them too: that file imports this one. */
export function Swatch({ color }: { color: string | null }) {
  const fill = swatch(color);
  return (
    <span
      aria-hidden
      className="inline-block size-3 shrink-0 rounded-full border"
      style={fill === null ? undefined : { backgroundColor: fill, borderColor: fill }}
    />
  );
}

export function Presence({ onRepo }: { onRepo: boolean | null }) {
  if (onRepo === true) return <CircleCheck className="size-4 shrink-0 text-status-good" aria-label="on the repository" />;
  if (onRepo === false) return <CircleAlert className="size-4 shrink-0 text-status-bad" aria-label="missing from the repository" />;
  return <CircleHelp className="size-4 shrink-0 text-muted-foreground" aria-label="unknown" />;
}

/** The missing rows stand open above the folds, so fewer of them show at first. */
const FIRST_MISSING = 5;
const FIRST_IN_FOLD = 10;

const NEEDED = "Needed by the loops";

function LabelRows({
  labels,
  first,
  fact,
  leading,
  sheet,
}: {
  labels: readonly ProjectLabelView[];
  first: number;
  fact: (label: ProjectLabelView) => string | null;
  leading: (label: ProjectLabelView) => ReactNode;
  sheet: DetailSheetControl;
}) {
  return (
    <RecordList
      groups={[{ items: labels }]}
      first={first}
      itemKey={(label) => labelKey(label.name)}
      render={(label) => (
        <RecordRow
          className="px-4"
          leading={leading(label)}
          title={<span className="font-mono">{label.name}</span>}
          facts={[fact(label)]}
          {...sheet.row(labelKey(label.name))}
        />
      )}
    />
  );
}

const presence = (label: ProjectLabelView) => <Presence onRepo={label.onRepo} />;
const colour = (label: ProjectLabelView) => <Swatch color={label.color} />;

/** What the commands sheet is opened on: there is one, whatever it lists. */
const ALL_COMMANDS = "all";

/** The page below 768 px. `view` is null while the first read is out. */
export function LabelsOnPhone({
  view,
  stale,
  refreshOff,
  onRefresh,
  sheet,
  commands,
}: {
  view: LabelsView | null;
  /** Why the last refresh failed, or null when it did not. */
  stale: string | null;
  refreshOff: boolean;
  onRefresh: () => void;
  sheet: DetailSheetControl;
  /** The sheet with every create command. */
  commands: DetailSheetControl;
}) {
  const says = view === null ? null : headline(view);
  const missing = view === null ? 0 : labelsPage(view).missing;
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {says === null ? (
              <>
                <Skeleton className="h-6 w-40" />
                <Skeleton className="mt-1 h-5 w-32" />
              </>
            ) : (
              <>
                <h2 className="text-base leading-6 font-semibold">{says.title}</h2>
                {says.line !== null && <p className="text-sm leading-5 text-muted-foreground">{says.line}</p>}
              </>
            )}
          </div>
          <Button size="icon" variant="outline" className="size-11 shrink-0" aria-label="Refresh" disabled={refreshOff} onClick={onRefresh}>
            <RotateCw aria-hidden />
          </Button>
        </div>
        {stale !== null && <StaleLine why={stale} />}
      </div>
      {view === null ? (
        <div data-page-bleed className="border-y">
          {/* The first and last row get back the padding a list inside a card does without. */}
          <SkeletonRows count={5} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
        </div>
      ) : (
        <LabelSections view={view} sheet={sheet} />
      )}
      {missing > 0 && <CommandsBar count={missing} commands={commands} />}
    </div>
  );
}

function CommandsBar({ count, commands }: { count: number; commands: DetailSheetControl }) {
  const { onOpen, record } = commands.row(ALL_COMMANDS);
  return (
    <ActionBar label="Fix the missing labels">
      <Button type="button" className="h-11 flex-1" aria-haspopup="dialog" data-record={record} onClick={onOpen}>
        {commandsWords(count).button}
      </Button>
    </ActionBar>
  );
}

/** The page's own and not the frame's old-data line: that one cannot say why. */
function StaleLine({ why }: { why: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-xs text-status-warn">
      {/* Without the reason, which the reader has just asked for. */}
      <div role="status">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-2 rounded-sm py-3.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">Last refresh failed. These are the labels from before.</span>
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        </button>
      </div>
      {open && <p className="pl-5.5 [overflow-wrap:anywhere]">{why}</p>}
    </div>
  );
}

/** Instead of the page when its first read failed. */
export function LabelsUnread({ children, busy, onRetry }: { children: ReactNode; busy: boolean; onRetry: () => void }) {
  return (
    <div className="space-y-4">
      {children}
      {/* A height and not a minimum: `phone.css` sets the minimum of every button on this page. */}
      <Button type="button" variant="outline" className="h-11 w-full" disabled={busy} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function LabelSections({ view, sheet }: { view: LabelsView; sheet: DetailSheetControl }) {
  const { missing, unchecked, present, other } = phoneLabels(view);
  const anyNeeded = missing.length + unchecked.length + present.length > 0;
  // By project: another one's folds were left another way.
  const memory = (fold: string) => `${view.project}-labels-${fold}`;
  return (
    // Out to the screen's edges, with a header's text where a row's starts.
    <div data-page-bleed className="divide-y border-y empty:hidden [&_[data-slot=collapsible-trigger]]:px-4">
      {missing.length > 0 && <LabelRows labels={missing} first={FIRST_MISSING} fact={neededBy} leading={presence} sheet={sheet} />}
      {view.problems.length > 0 && (
        <Fold memory={memory("problems")} title="Could not be read" count={view.problems.length} summary={view.problems[0]} tone="warn">
          <ul className="space-y-2 px-4 pb-3 text-xs text-status-warn [overflow-wrap:anywhere]">
            {view.problems.map((problem, index) => (
              <li key={index}>{problem}</li>
            ))}
          </ul>
        </Fold>
      )}
      {unchecked.length > 0 && (
        <Fold memory={memory("unchecked")} title="Not checked" count={unchecked.length} summary={NEEDED}>
          <LabelRows labels={unchecked} first={FIRST_IN_FOLD} fact={rowFact} leading={presence} sheet={sheet} />
        </Fold>
      )}
      {/* A 0 is worth its line when every label is missing, but not when none could be checked. */}
      {anyNeeded && (present.length > 0 || unchecked.length === 0) && (
        <Fold memory={memory("present")} title="On the repository" count={present.length} summary={NEEDED}>
          {present.length === 0 ? (
            <p className="px-4 pb-3 text-sm text-muted-foreground">The repository has none of them.</p>
          ) : (
            <LabelRows labels={present} first={FIRST_IN_FOLD} fact={rowFact} leading={colour} sheet={sheet} />
          )}
        </Fold>
      )}
      {other.length > 0 && (
        <Fold memory={memory("other")} title="Other labels" count={other.length} summary="Needed by no loop">
          <LabelRows labels={other} first={FIRST_IN_FOLD} fact={rowFact} leading={colour} sheet={sheet} />
        </Fold>
      )}
    </div>
  );
}

/** The sheet of the label a row opened. */
export function LabelSheet({ view, sheet }: { view: LabelsView | null; sheet: DetailSheetControl }) {
  const { isOpen, record, close } = sheet;
  const gone = isOpen && view !== null && record !== null && findLabel(view, record) === null;
  // A label deleted on GitHub has nothing left to say or to do here.
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  return (
    <DetailSheet sheet={sheet} find={(key) => (view === null ? undefined : findLabel(view, key))}>
      {(label) => ({
        title: <span className="font-mono">{label.name}</span>,
        body: <LabelBody label={label} repo={view?.repo ?? null} />,
        foot: labelFoot(label, view?.repo ?? null),
      })}
    </DetailSheet>
  );
}

/** Every create command in one sheet, to copy at once or to select. */
export function CommandsSheet({ view, sheet }: { view: LabelsView | null; sheet: DetailSheetControl }) {
  const { isOpen, close } = sheet;
  const lines = view === null ? [] : createCommands(view);
  const done = isOpen && view !== null && lines.length === 0;
  // A refresh found every label: nothing is left to create.
  useEffect(() => {
    if (done) close();
  }, [done, close]);

  return (
    <DetailSheet sheet={sheet} find={() => (view === null ? undefined : lines.length === 0 ? null : lines)}>
      {(commands) => ({
        title: commandsWords(commands.length).title,
        body: (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Run these where you are signed in to GitHub, then refresh.</p>
            {/* Blocks, so a selection by hand has a line for each command too. */}
            <div className="space-y-2 font-mono text-sm leading-5 whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
              {commands.map((command) => (
                <code key={command} className="block font-mono">
                  {command}
                </code>
              ))}
            </div>
          </div>
        ),
        foot: <CopyFoot text={commands.join("\n")} label="Copy all" />,
      })}
    </DetailSheet>
  );
}

function LabelBody({ label, repo }: { label: ProjectLabelView; repo: string | null }) {
  const description = descriptionOf(label);
  const hex = swatch(label.color);
  const fields: { label: string; value: ReactNode }[] = [{ label: "State", value: labelState(label) }];
  const stops = stopsText(label);
  if (stops !== null) fields.push({ label: "What it stops", value: stops });
  if (hex !== null) {
    fields.push({
      label: "Colour",
      value: (
        <span className="flex items-center gap-2">
          <Swatch color={label.color} />
          <span className="font-mono">{hex}</span>
        </span>
      ),
    });
  }
  if (description !== null) fields.push({ label: "Description", value: description });
  fields.push({ label: "Needed by", value: <Users label={label} /> });
  if (label.onRepo === false) {
    // Selectable, and with its spaces kept: this is the way out when the copy is refused.
    fields.push({
      label: "Create command",
      value: <code className="font-mono whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{createCommand(repo, label.name)}</code>,
    });
  }
  return <DetailFields fields={fields} />;
}

function Users({ label }: { label: ProjectLabelView }) {
  if (label.usedBy.length === 0) return "No loop needs this label";
  return (
    <ul className="space-y-1">
      {loopsByRole(label.usedBy).map(({ role, loops }) => (
        <li key={role}>
          <span className="text-muted-foreground">{role}:</span> <span className="font-mono">{loops.join(", ")}</span>
        </li>
      ))}
    </ul>
  );
}

const FOOT_BUTTON = "min-h-11 w-full";

/** A function and not a component: the sheet leaves out its foot only when it is given none. */
function labelFoot(label: ProjectLabelView, repo: string | null): ReactNode {
  if (label.onRepo === false) return <CopyFoot text={createCommand(repo, label.name)} label="Copy command" />;
  const href = labelHref(repo, label.name);
  if (href === null) return null;
  return (
    <Button asChild className={FOOT_BUTTON}>
      <a href={href} target="_blank" rel="noreferrer">
        Open on GitHub
      </a>
    </Button>
  );
}
