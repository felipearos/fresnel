/**
 * The Labels page on a phone (#1058): the missing labels first, since each one
 * stops a loop, the rest behind folds, and the sheet a row opens with all there
 * is to know of a label. What the words say is decided in `labels-model.ts`.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Check, CircleAlert, CircleCheck, CircleHelp, RotateCw } from "lucide-react";

import type { LabelsView, ProjectLabelView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { copyText } from "./copy-text";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold } from "./fold";
import { Quiet } from "./label";
import {
  createCommand,
  findLabel,
  labelHref,
  labelKey,
  labelState,
  loopsByRole,
  neededBy,
  phoneLabels,
  rowFact,
  stopsText,
  swatch,
  type LabelsPage,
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

/** The page below 768 px. `view` and `page` are null while the first read is out. */
export function LabelsOnPhone({
  view,
  page,
  staleLine,
  refreshOff,
  onRefresh,
  sheet,
}: {
  view: LabelsView | null;
  page: LabelsPage | null;
  staleLine: ReactNode;
  refreshOff: boolean;
  onRefresh: () => void;
  sheet: DetailSheetControl;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        {/* It wraps on the narrowest screens, so Refresh is never pushed off the edge. */}
        <h2 className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm font-medium">
          {NEEDED}{" "}
          {page === null ? (
            <Skeleton className="h-5 w-6" />
          ) : (
            <Badge variant="secondary" className="tabular-nums">
              {page.needed.length}
            </Badge>
          )}{" "}
          {page !== null && page.missing > 0 && (
            <Badge variant="outline" className="text-status-bad tabular-nums">
              {page.missing} missing
            </Badge>
          )}
        </h2>
        {/* A height and not a minimum: `phone.css` sets the minimum of every button on this page. */}
        <Button size="sm" variant="outline" className="h-11 shrink-0" disabled={refreshOff} onClick={onRefresh}>
          <RotateCw className="size-3.5" />
          Refresh
        </Button>
      </div>
      {staleLine}
      {view === null || page === null ? (
        <div data-page-bleed className="border-y">
          {/* The first and last row get back the padding a list inside a card does without. */}
          <SkeletonRows count={5} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
        </div>
      ) : (
        <>
          {page.needed.length === 0 && <Quiet>No loop's labels could be read.</Quiet>}
          <LabelSections view={view} anyNeeded={page.needed.length > 0} sheet={sheet} />
        </>
      )}
    </div>
  );
}

function LabelSections({ view, anyNeeded, sheet }: { view: LabelsView; anyNeeded: boolean; sheet: DetailSheetControl }) {
  const { missing, unchecked, present, other } = phoneLabels(view);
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

function LabelBody({ label, repo }: { label: ProjectLabelView; repo: string | null }) {
  const stops = stopsText(label);
  const hex = swatch(label.color);
  const fields: { label: string; value: ReactNode }[] = [{ label: "State", value: labelState(label) }];
  if (stops !== null) fields.push({ label: "Stops", value: stops });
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
  // GitHub hands back an empty description for a label that has none.
  if (label.description !== null && label.description.trim() !== "") fields.push({ label: "Description", value: label.description });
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
  if (label.onRepo === false) return <CopyCommand command={createCommand(repo, label.name)} />;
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

const COPIED_MS = 2000;

function CopyCommand({ command }: { command: string }) {
  const [tries, setTries] = useState(0);
  const [copied, setCopied] = useState<boolean | null>(null);
  // Only the good news goes by itself: a refusal asks for something, so it stays to be read.
  useEffect(() => {
    if (copied !== true) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied, tries]);

  const copy = () => {
    setCopied(null);
    setTries((count) => count + 1);
    void copyText(command).then(setCopied);
  };

  return (
    <div className="w-full min-w-0">
      {/* Always there, so what comes into it is announced. */}
      <div role="status" className={cn("text-xs", copied !== null && "mb-2", copied === true ? "text-status-good" : "text-status-bad")}>
        {copied !== null && (
          // A new element for each try: the same words in the old one would not be spoken again.
          <p key={tries}>
            {copied && <Check aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />}
            {copied ? "Copied" : "Copy failed. Select the text instead."}
          </p>
        )}
      </div>
      <Button type="button" className={FOOT_BUTTON} onClick={copy}>
        Copy command
      </Button>
    </div>
  );
}
