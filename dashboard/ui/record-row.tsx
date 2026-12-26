/**
 * The phone form of a table row or a list item (#993): a title, one line of
 * facts under it and a value at the right. A row that opens something is one
 * button or link as wide as the screen, so there is no small target to hit.
 */
import { CheckCheck, CircleCheck, CircleDashed, Info, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";
import { Fragment, type ReactNode, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { InAppLink } from "./in-app-link";
import { barShare, presentFacts, RECORD_LIST_TEXTS, type RecordGroup, type RecordListTexts, shownGroups } from "./record-list-model";

export type RecordTone = "good" | "warn" | "bad" | "info" | "done" | "quiet";

export interface RecordStatus {
  tone: RecordTone;
  label: string;
}

/** A shape of its own for each tone, so the mark reads without telling colours apart. */
const STATUS_LOOK: Record<RecordTone, { icon: LucideIcon; color: string }> = {
  good: { icon: CircleCheck, color: "text-status-good" },
  warn: { icon: TriangleAlert, color: "text-status-warn" },
  bad: { icon: OctagonX, color: "text-status-bad" },
  info: { icon: Info, color: "text-status-info" },
  done: { icon: CheckCheck, color: "text-status-done" },
  quiet: { icon: CircleDashed, color: "text-muted-foreground" },
};

/** The mark alone, where the words beside it already say the status. */
export function StatusIcon({ tone }: { tone: RecordTone }) {
  const { icon: Icon, color } = STATUS_LOOK[tone];
  return <Icon className={cn("size-4 shrink-0", color)} aria-hidden />;
}

export function StatusMark({ status }: { status: RecordStatus }) {
  const { icon: Icon, color } = STATUS_LOOK[status.tone];
  return (
    <span className={cn("inline-flex max-w-full shrink-0 items-center gap-1", color)}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{status.label}</span>
    </span>
  );
}

const FACT_LINES = { 1: "truncate", 2: "line-clamp-2 [overflow-wrap:anywhere]", all: "[overflow-wrap:anywhere]" } as const;

/** Between two facts; the spaces stay outside the hidden dot, so a screen reader does not join the words. */
function Dot() {
  return (
    <>
      {" "}
      <span aria-hidden>·</span>{" "}
    </>
  );
}

function RowBar({ value, label, inControl }: { value: number; label: string; inControl: boolean }) {
  const percent = Math.round(barShare(value) * 100);
  const track = "mt-1.5 block h-[3px] w-full overflow-hidden rounded-full bg-muted";
  const fill = <span className="block h-full rounded-full bg-foreground/60" style={{ width: `${percent}%` }} />;
  // A button's children are presentational: a meter in one is never announced, but its text is.
  // A link is named by its text, so the share goes in the same way.
  if (inControl) {
    return (
      <>
        <span className="sr-only">{`${label} ${percent}%`}</span>
        <span className={track} aria-hidden>
          {fill}
        </span>
      </>
    );
  }
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
      className={track}
    >
      {fill}
    </span>
  );
}

interface RecordRowBase {
  /** Text and inline marks only: the row is a button or a link. */
  title: ReactNode;
  /** The title takes the lines it needs, for a row that opens nothing to show the rest. Two when absent. */
  wholeTitle?: boolean;
  /** The title in medium weight: a record nobody has looked at yet, or a title that is a name. */
  strong?: boolean;
  /** Line two, cut to one line; empty entries are left out. */
  facts?: readonly ReactNode[];
  /** Line two may take two lines before it is cut, for a text that says too little in one; or all it needs, where nothing else shows the rest. */
  factLines?: 1 | 2 | "all";
  /** The first fact is the one cut when line two is too long; those after it stay whole, so keep them short. */
  firstGives?: boolean;
  status?: RecordStatus;
  /** An age or a number, at the right of line one. */
  value?: ReactNode;
  /**
   * Line two as the page lays it out itself, in the place of `status` and
   * `facts`: for one with a value of its own at the right, or a mark that is
   * no tone. Spans only.
   */
  second?: ReactNode;
  leading?: ReactNode;
  /** The nesting level. */
  indent?: number;
  /** How far along the record is, 0 to 1. */
  bar?: { value: number; label: string };
  /** Names the row, so the sheet it opened can give the focus back to it. */
  record?: string;
  className?: string;
}

/**
 * A row does one thing when pressed, so it takes one of these at most. A row
 * whose text may be cut needs one: nothing else shows the rest.
 */
type RecordRowPress =
  /** The whole row is a button that opens a dialog, the detail sheet. */
  | { onOpen?: () => void; href?: undefined }
  /** The whole row is a link to a page of this app. */
  | { href?: string; onOpen?: undefined };

export type RecordRowProps = RecordRowBase & RecordRowPress;

export function RecordRow({ title, wholeTitle = false, strong = false, facts, factLines = 1, firstGives = false, status, value, second, leading, indent = 0, bar, onOpen, href, record, className }: RecordRowProps) {
  const shownFacts = presentFacts(facts);
  const dotted = shownFacts.map((fact, index) => (
    <Fragment key={index}>
      {(index > 0 || status) && <Dot />}
      {fact}
    </Fragment>
  ));
  const look = cn("relative flex min-h-11 w-full min-w-0 items-center px-3 py-2 text-left", className);
  // Spans all the way down: a button may hold nothing else.
  const content = (
    <span
      className="flex min-w-0 flex-1 items-center gap-3"
      // Inside the row's own padding, so a caller that changes that one keeps the steps.
      style={indent > 0 ? { paddingLeft: `${indent}rem` } : undefined}
    >
      {leading != null && leading !== false && <span className="flex shrink-0 items-center">{leading}</span>}
      <span className="block min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-3">
          <span className={cn("min-w-0 flex-1 text-sm leading-5 [overflow-wrap:anywhere]", !wholeTitle && "line-clamp-2", strong && "font-medium")}>{title}</span>
          {value != null && value !== false && (
            <span className="shrink-0 text-xs leading-5 whitespace-nowrap text-muted-foreground tabular-nums">{value}</span>
          )}
        </span>
        {second}
        {second === undefined && (status || shownFacts.length > 0) && (
          <span className="flex min-w-0 items-center gap-1 text-xs leading-5 text-muted-foreground">
            {status && <StatusMark status={status} />}
            {firstGives && dotted.length > 1 ? (
              <span className="flex min-w-0 flex-1 overflow-hidden">
                <span className="min-w-0 truncate">{dotted[0]}</span>
                {/* `pre` keeps the space before the first dot, which a box of its own would drop. */}
                <span className="shrink-0 whitespace-pre">{dotted.slice(1)}</span>
              </span>
            ) : (
              dotted.length > 0 && <span className={cn("min-w-0 flex-1", FACT_LINES[factLines])}>{dotted}</span>
            )}
          </span>
        )}
        {bar && <RowBar value={bar.value} label={bar.label} inControl={onOpen !== undefined || href !== undefined} />}
      </span>
    </span>
  );

  const pressLook = cn(
    // The ring is inset: a row reaches the edge of the screen, which would cut one drawn outside it.
    "cursor-pointer transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
    look,
  );
  if (href !== undefined) {
    return (
      <InAppLink href={href} data-slot="record-row" data-record={record} className={pressLook}>
        {content}
      </InAppLink>
    );
  }
  if (!onOpen) {
    return (
      <div data-slot="record-row" data-record={record} className={look}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-slot="record-row"
      data-record={record}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
        event.currentTarget.focus({ preventScroll: true });
        onOpen();
      }}
      className={pressLook}
    >
      {content}
    </button>
  );
}

export interface RecordListProps<T> {
  groups: readonly RecordGroup<T>[];
  render: (item: T) => ReactNode;
  itemKey: (item: T) => string;
  /** How many items show before the button, across the groups; all of them when absent. */
  first?: number;
  texts?: Partial<RecordListTexts>;
  /** Whether all of it shows, for a page that opens the list from elsewhere; the list keeps its own when absent. */
  all?: boolean;
  /** Called with what the button asks for. */
  onAll?: (all: boolean) => void;
}

export function RecordList<T>({ groups, render, itemKey, first, texts, all: given, onAll }: RecordListProps<T>) {
  const [own, setOwn] = useState(false);
  const all = given ?? own;
  const id = useId();
  const shown = shownGroups(groups, first, all);
  const words = { ...RECORD_LIST_TEXTS, ...texts };

  return (
    <div data-slot="record-list" className="min-w-0">
      {shown.groups.map((group, index) => {
        const headingId = group.heading ? (group.id ?? `${id}-${index}`) : undefined;
        return (
          <Fragment key={index}>
            {group.heading && (
              <p id={headingId} className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground outline-none">
                {group.heading}
              </p>
            )}
            <ul aria-labelledby={headingId} className="divide-y divide-border">
              {group.items.map((item) => (
                <li key={itemKey(item)}>{render(item)}</li>
              ))}
            </ul>
          </Fragment>
        );
      })}
      {shown.foldable && (
        <Button
          type="button"
          variant="link"
          aria-expanded={all}
          onClick={() => {
            setOwn(!all);
            onAll?.(!all);
          }}
          className="h-auto min-h-11 w-full whitespace-normal"
        >
          {all ? words.showFewer : words.showAll(shown.total)}
        </Button>
      )}
    </div>
  );
}
