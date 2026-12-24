/**
 * The learnings panel (#201): what the loops already know, for this project
 * and for Ralph itself — which entries keep biting, and whether anybody is
 * fixing them.
 *
 * Kept quiet on purpose: one line per entry (title, sightings, ticket), the
 * only colour a count that keeps recurring. An entry opens in place to its
 * Workaround, the line an operator came for; the rest of its fields sit behind
 * "details". The one write is File ticket — in the row's last column, or
 * "File now" inside an entry already queued — which asks the harness to
 * file the entry now (`POST /api/learnings/file`); the files themselves are
 * only ever edited by the journal publisher. Every decision is in
 * `learnings-model.ts`; this file only draws. On a phone the entries are rows
 * that open in a sheet (`learnings-phone.tsx`).
 */
import { useState } from "react";
import { Check, ChevronRight, Hourglass } from "lucide-react";

import type { Dashboard } from "../contracts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Quiet } from "./label";
import { Loading } from "./loading";
import {
  fileNow,
  fixCell,
  learningsPanel,
  learningsSummary,
  listedFixed,
  listedItems,
  nothingLearned,
  type FixIcon,
  type LearningItem,
  type LearningsFilter,
  type LearningsPanelView,
} from "./learnings-model";
import { LearningSheet, PhoneEntries, useFilings, type Filings } from "./learnings-phone";
import { Inline, LINK } from "./learnings-shared";
import { Tip } from "./tip";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";

/** One entry's File ticket, shared by the row's cell and the open entry's "File now". */
function filingOf(item: LearningItem, filings: Filings) {
  const state = filings.of(item.key);
  const pending = state?.kind === "filing";
  return {
    canFile: !filings.lock.disabled,
    pending,
    /** While one is on its way, still what the one before it came to: Retry stays in its place. */
    filed: pending ? state.before : state,
    file: () => filings.file(item),
  };
}

const FIX_ICONS: Record<FixIcon, typeof Check> = { filed: Check, queued: Hourglass };

function FixIconMark({ icon }: { icon: FixIcon | undefined }) {
  if (icon === undefined) return null;
  const Icon = FIX_ICONS[icon];
  return <Icon aria-hidden="true" className="size-3.5 shrink-0" />;
}

/**
 * The row's last column, outside the expand trigger so it can hold a link or
 * a button: the ticket, File ticket where the harness can file (not the
 * remote page), then what the filing did, in the same place.
 */
function FixColumn({ item, filing }: { item: LearningItem; filing: ReturnType<typeof filingOf> }) {
  const { filed, pending, file } = filing;
  const cell = fixCell(item, filed, filing.canFile);
  const button = "rounded-md border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-60";
  switch (cell.kind) {
    case "link":
      return (
        <a
          href={cell.href}
          target="_blank"
          rel="noreferrer"
          className={cn(LINK, "inline-flex items-center gap-1 text-xs", cell.tone === "good" && "text-status-good")}
        >
          <FixIconMark icon={cell.icon} />
          {cell.text}
        </a>
      );
    case "text":
      return (
        <Tip content={cell.title}>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <FixIconMark icon={cell.icon} />
            {cell.text}
          </span>
        </Tip>
      );
    case "file":
      return (
        <Tip content={cell.title}>
          <button type="button" className={button} disabled={pending} onClick={() => void file()}>
            {pending ? "Filing…" : "File ticket"}
          </button>
        </Tip>
      );
    case "retry":
      return (
        <Tip content={cell.title}>
          <button
            type="button"
            className="text-xs text-status-bad underline-offset-2 hover:underline disabled:opacity-60"
            aria-label={`${cell.text}: ${cell.title}`}
            disabled={pending}
            onClick={() => void file()}
          >
            {pending ? "Filing…" : cell.text}
          </button>
        </Tip>
      );
    case "empty":
      return null;
  }
}

function Entry({ item, filings }: { item: LearningItem; filings: Filings }) {
  const [details, setDetails] = useState(false);
  const filing = filingOf(item, filings);
  const { filed } = filing;
  const more = [
    ["Seen", item.seen],
    ["Fix", item.fixText],
    ["Change", item.change],
    ["Verify", item.verify],
  ].filter((field): field is [string, string] => field[1] !== null);
  return (
    <Collapsible className="group border-t">
      <div className="flex items-center gap-3">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-baseline gap-3 py-2 text-left">
          <ChevronRight className="size-3.5 shrink-0 self-center text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          <span className="min-w-0 flex-1 truncate text-sm group-data-[state=open]:font-medium group-data-[state=open]:whitespace-normal">
            <Inline text={item.title} />
          </span>
          <Tip content={item.lastSeen === null ? undefined : `last seen ${item.lastSeen}`}>
            <span className={cn("w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground", item.hot && "font-semibold text-status-bad")}>
              {item.seenCount > 1 ? `×${item.seenCount}` : ""}
            </span>
          </Tip>
        </CollapsibleTrigger>
        <span className="flex min-w-16 shrink-0 justify-end">
          <FixColumn item={item} filing={filing} />
        </span>
      </div>
      <CollapsibleContent className="pb-3 pl-6.5 text-sm">
        {item.workaround !== null && (
          <p className="mb-1.5">
            <Inline text={item.workaround} />
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {item.date !== null && <span>{item.date}</span>}
          {more.length > 0 && (
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setDetails((open) => !open)}>
              {details ? "hide details" : "details"}
            </button>
          )}
          {item.href !== null && (
            <a href={item.href} target="_blank" rel="noreferrer" className={LINK}>
              Open in GitHub ↗
            </a>
          )}
          {fileNow(item, filed, filing.canFile) && (
            <button type="button" className={cn(LINK, "disabled:opacity-60")} disabled={filing.pending} onClick={() => void filing.file()}>
              {filing.pending ? "Filing…" : "File now"}
            </button>
          )}
        </div>
        {filed?.kind === "problem" && <p className="mt-1.5 text-xs text-status-bad">Not filed: {filed.text}</p>}
        {details && (
          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
            {more.map(([label, text]) => (
              <p key={label}>
                <span className="font-medium text-foreground">{label}:</span> <Inline text={text} />
              </p>
            ))}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

const TABS: { value: LearningsFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "project", label: "Project" },
  { value: "harness", label: "Harness" },
];

interface BodyProps {
  panel: LearningsPanelView;
  filter: LearningsFilter;
  sheet: DetailSheetControl;
  filings: Filings;
}

function Body({ panel, filter, sheet, filings }: BodyProps) {
  const items = listedItems(panel, filter);
  const fixed = listedFixed(panel, filter);
  return (
    <>
      {items.length > 0 && (
        <>
          <div className="max-md:hidden">
            {items.map((item) => (
              <Entry key={item.key} item={item} filings={filings} />
            ))}
          </div>
          {/* By filter: another tab starts again at its first few. */}
          <PhoneEntries key={filter} items={items} sheet={sheet} filings={filings} />
        </>
      )}
      {fixed.length > 0 && (
        <Collapsible className="group border-t pt-2">
          <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
            {fixed.length} fixed
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 divide-y text-sm">
              {fixed.map((row, index) => (
                <li key={`${row.scope}:${index}`} className="flex gap-3 py-1.5">
                  <span className="min-w-0 flex-1">
                    <Inline text={row.problem} />
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{row.fixedBy}</span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}

/** Widths the placeholder titles cycle through, so the list does not read as a ruled block. */
const TITLE_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-5/12", "w-7/12"] as const;

/**
 * The learnings page before the full dashboard answers: the card and its
 * title draw at once, and placeholder entries sit where the list goes, each
 * shaped as `Entry` draws one (a chevron, a title, the fix column).
 */
export function LearningsLoading() {
  return (
    <Card className="gap-3 py-5 shadow-none">
      <CardHeader className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 max-md:contents">
        <CardTitle className="text-sm max-md:sr-only">Learnings</CardTitle>
      </CardHeader>
      <CardContent className="px-5">
        <Loading label="Loading learnings…">
          {TITLE_WIDTHS.map((width) => (
            <div key={width} className="flex items-center gap-3 border-t py-2.5">
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50" />
              <Skeleton className={cn("h-3.5", width)} />
              <Skeleton className="ml-auto h-3.5 w-14 shrink-0" />
            </div>
          ))}
        </Loading>
      </CardContent>
    </Card>
  );
}

export function LearningsPanel({ data, refresh }: { data: Dashboard; refresh: () => void }) {
  const [filter, setFilter] = useState<LearningsFilter>("all");
  const panel = learningsPanel(data);
  const sheet = useDetailSheet("learnings");
  const filings = useFilings(refresh);
  // The sheet stands beside the card, not in it: a refresh that brings no panel must not close it or lose a filing.
  return (
    <>
      {panel !== null && <PanelCard panel={panel} filter={filter} setFilter={setFilter} sheet={sheet} filings={filings} />}
      <LearningSheet panel={panel} sheet={sheet} filings={filings} />
    </>
  );
}

function PanelCard({ panel, filter, setFilter, sheet, filings }: BodyProps & { setFilter: (filter: LearningsFilter) => void }) {
  const empty = nothingLearned(panel);
  const summary = learningsSummary(panel, filter);
  const counts = (value: LearningsFilter) => learningsSummary(panel, value).open;
  const tabs = TABS.filter((tab) => tab.value === "all" || panel.rows.some((row) => row.scope === tab.value));
  return (
    <Card className="gap-3 py-5 shadow-none">
      <CardHeader className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5", empty && "max-md:contents")}>
        <CardTitle className="text-sm max-md:sr-only">Learnings</CardTitle>
        {!empty && (
          <span className="text-xs text-muted-foreground">
            {summary.open} open · {summary.fixed} fixed
          </span>
        )}
        {!empty && tabs.length > 2 && (
          <div className="ml-auto flex gap-3 text-xs" role="tablist" aria-label="Which file">
            {tabs.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={filter === tab.value}
                className={cn(
                  "text-muted-foreground hover:text-foreground",
                  filter === tab.value && "text-foreground underline underline-offset-4",
                )}
                onClick={() => setFilter(tab.value)}
              >
                {tab.label} {counts(tab.value)}
              </button>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="px-5">
        {empty ? (
          <Quiet>Nothing has been learned yet. Loops write here when a block has a systemic cause.</Quiet>
        ) : (
          <Body panel={panel} filter={filter} sheet={sheet} filings={filings} />
        )}
      </CardContent>
    </Card>
  );
}
