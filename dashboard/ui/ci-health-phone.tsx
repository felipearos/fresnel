/**
 * The top of the CI health page on a phone (#1030): which repository, main's
 * colour and who is on it, the counters, the short list only a person can
 * move, and two closed folds with every test and every parked ticket (#1031).
 * What those say is decided in `ci-health-model.ts`. A row opens a sheet with
 * all the page knows of it, laid out here. `ci-health.tsx` draws the rest of
 * the page, and all of it on a wider screen.
 */
import { useRef, useState, type ReactNode } from "react";
import { useParams } from "@tanstack/react-router";
import { ChevronRight, CircleDashed, OctagonX, TriangleAlert } from "lucide-react";

import type { CiCaseView, CiHealthView, CiParkedView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  CASE_ROW_LIMIT,
  caseFacts,
  caseTone,
  ciCounters,
  mainBlock,
  needsYou,
  needText,
  parkedFacts,
  parkedKey,
  parkedSummary,
  parkedTitle,
  redsText,
  reportedText,
  ruleText,
  stateWord,
  testName,
  testsSummary,
  type CiCounter,
  type CiHealthPanelView,
  type NeedRow,
} from "./ci-health-model";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import { Fold, useFold, type FoldHandle } from "./fold";
import { issueHref, issueRef } from "./issue-link";
import { Loading } from "./loading";
import { SearchBox } from "./pager";
import { matchesQuery } from "./pager-model";
import { PanelLink } from "./panel-link";
import { RecordList, RecordRow } from "./record-row";
import { pullHref, pullTab } from "./repositories";
import { goToPlace } from "./scroll-to-place";
import { TONE_DOT, TONE_TEXT } from "./shell-parts";
import { SummaryStrip } from "./summary-strip";
import { useTimeFormat } from "./use-reads";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The places of the page a counter goes to. The tests and the parked tickets are in folds, which open themselves. */
export const CI_PLACES = {
  needs: "ci-needs-you",
  cost: "ci-cost",
  doctors: "ci-doctors",
} as const;

const PLACE_OF: Record<Exclude<CiCounter["id"], "tests" | "parked">, string> = {
  incidents: CI_PLACES.needs,
  "handed-off": CI_PLACES.needs,
  retries: CI_PLACES.doctors,
  lost: CI_PLACES.cost,
};

/** How many rows "Needs you" shows before its button. */
const NEEDS_FIRST = 5;

/** How many rows the "Tests" fold shows before its button. */
const TESTS_FIRST = 8;

/** Whose CI to show, in one row that scrolls sideways, each repository with a dot in its main's colour. */
export function RepoPicker({
  repos,
  mains,
  value,
  onChange,
}: {
  repos: readonly string[];
  mains: Record<string, "red" | "green" | null>;
  value: string;
  onChange: (repo: string) => void;
}) {
  return (
    <div role="group" aria-label="Show the CI of" className="flex gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] md:hidden">
      {repos.map((repo) => {
        const main = mains[repo] ?? null;
        return (
          <button
            key={repo}
            type="button"
            aria-pressed={repo === value}
            onClick={() => onChange(repo)}
            className={cn(
              // The ring is inset: the row scrolls, so it would cut one drawn outside.
              "inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
              repo === value ? "border-foreground/30 bg-muted font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {main !== null && <span aria-hidden data-main={main} className={cn("size-2 rounded-full", TONE_DOT[main === "red" ? "bad" : "good"])} />}
            <span>
              {repo}
              {main !== null && <span className="sr-only">, main {main}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The tint reaches both edges of the screen, and the padding is the page's gutter. */
const BLOCK = "block w-full px-4 py-3 text-left";

function MainBlock({ panel, sheet }: { panel: CiHealthPanelView; sheet: DetailSheetControl }) {
  const tf = useTimeFormat();
  const block = mainBlock(panel, Date.now());
  const content = (
    <>
      <span className="flex items-baseline gap-2">
        <span className={cn("min-w-0 text-xl leading-7 font-semibold", block.tone !== "neutral" && TONE_TEXT[block.tone])}>{block.title}</span>{" "}
        {block.age !== null && <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{block.age}</span>}{" "}
        {panel.readAt !== null && (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            <span className="sr-only">read </span>
            {tf.timeSeconds(panel.readAt)}
          </span>
        )}
      </span>{" "}
      {block.build !== null && <span className="block text-xs leading-5 text-muted-foreground">{block.build}</span>}{" "}
      {block.line !== null && (
        <span className={cn("flex items-center gap-2 text-sm leading-5", block.line.tone === "warn" && TONE_TEXT.warn)}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{block.line.text}</span>
          {block.opens !== null && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        </span>
      )}
    </>
  );
  const look = cn(BLOCK, block.tone === "bad" && "bg-status-bad/[0.07]");
  if (block.opens === null) {
    return (
      <div data-main-block data-page-bleed className="border-0">
        <div className={look}>{content}</div>
      </div>
    );
  }
  const { onOpen, record } = sheet.row(block.opens);
  return (
    <div data-main-block data-page-bleed className="border-0">
      <button
        type="button"
        aria-haspopup="dialog"
        data-record={record}
        onClick={onOpen}
        className={cn(look, "cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted")}
      >
        {content}
      </button>
    </div>
  );
}

function Counters({ health, tests, parked }: { health: CiHealthView; tests: FoldHandle; parked: FoldHandle }) {
  const jump = (id: CiCounter["id"]): void => {
    if (id === "tests") tests.reveal();
    else if (id === "parked") parked.reveal();
    else goToPlace(PLACE_OF[id]);
  };
  return (
    <SummaryStrip
      label="CI in numbers"
      counters={ciCounters(health).map(({ tone, ...counter }) => ({
        ...counter,
        ...(tone !== "neutral" && { tone }),
        onJump: () => jump(counter.id),
      }))}
    />
  );
}

function NeedRecord({ row, sheet }: { row: NeedRow; sheet: DetailSheetControl }) {
  const { title, facts, tone } = needText(row);
  const Mark = tone === "bad" ? OctagonX : TriangleAlert;
  return (
    <RecordRow
      className="px-4"
      title={title}
      leading={<Mark aria-hidden className={cn("size-4", TONE_TEXT[tone])} />}
      facts={[
        ...facts.map((fact) => (fact.tone === undefined ? fact.text : <span className={TONE_TEXT[fact.tone]}>{fact.text}</span>)),
        row.entry.issue !== null && issueRef(row.entry.issue),
      ]}
      {...sheet.row(row.key)}
    />
  );
}

function NeedsYou({ rows, sheet }: { rows: readonly NeedRow[]; sheet: DetailSheetControl }) {
  if (rows.length === 0) return null;
  return (
    <section id={CI_PLACES.needs} aria-labelledby={`${CI_PLACES.needs}-title`} className="outline-none">
      <h2 id={`${CI_PLACES.needs}-title`} className="text-sm font-medium">
        Needs you <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
      </h2>
      <div data-page-bleed>
        <RecordList groups={[{ items: rows }]} first={NEEDS_FIRST} itemKey={(row) => row.key} render={(row) => <NeedRecord row={row} sheet={sheet} />} />
      </div>
    </section>
  );
}

/** The folds lie in a box that reaches both edges, so their header takes the rows' padding, which is the page's gutter. */
const FOLD = "[&>h2>button]:px-4";

function TestRecord({ entry, sheet }: { entry: CiCaseView; sheet: DetailSheetControl }) {
  const bad = caseTone(entry) === "bad";
  const Mark = bad ? OctagonX : CircleDashed;
  return (
    <RecordRow
      className="px-4"
      title={testName(entry.subject).name}
      leading={
        <>
          <Mark aria-hidden className={cn("size-4", bad ? TONE_TEXT.bad : "text-muted-foreground")} />
          {bad && <span className="sr-only">took main down</span>}{" "}
        </>
      }
      facts={caseFacts(entry, issueRef)}
      {...sheet.row(entry.key)}
    />
  );
}

/** Every case, worst first as the reader ordered them. The search and the kind are held here: a closed fold drops what is in it. */
function TestsFold({
  cases,
  fold,
  memory,
  filterId,
  sheet,
}: {
  cases: readonly CiCaseView[];
  fold: FoldHandle;
  memory: string;
  filterId: string;
  sheet: DetailSheetControl;
}) {
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const results = useRef<HTMLDivElement>(null);
  if (cases.length === 0) return null;

  const kinds = [...new Set(cases.map((entry) => entry.kind))];
  const matching = cases.filter(
    (entry) => (kind === "all" || entry.kind === kind) && matchesQuery(query, entry.subject, entry.issue, entry.pr, entry.heldBy, stateWord(entry.state)),
  );
  // As in the desktop's table: a control stays while its filter is on, so a refresh never hides the way to clear it.
  const long = cases.length > CASE_ROW_LIMIT || query !== "";
  const byKind = kinds.length > 1 || kind !== "all";
  const clear = () => {
    setKind("all");
    setQuery("");
  };
  return (
    <Fold fold={fold} memory={memory} title="Tests" count={cases.length} summary={testsSummary(cases)} className={FOLD}>
      {(long || byKind) && (
        <div className="flex items-center gap-2 px-4 pb-2">
          {long && (
            // As high as the Filter button beside it.
            <SearchBox value={query} onChange={setQuery} placeholder="Test, ticket or holder" label="Search flakes" className="min-w-0 flex-1 [&_input]:h-11" />
          )}
          {byKind && (
            <FilterSheet
              id={filterId}
              count={matching.length}
              onClear={clear}
              groups={[
                {
                  id: "kind",
                  label: "Kind",
                  kind: "one",
                  rest: "all",
                  value: kind,
                  onChange: setKind,
                  choices: [
                    { value: "all", label: "All", count: cases.length },
                    ...kinds.map((value) => ({ value, label: value, count: cases.filter((entry) => entry.kind === value).length })),
                  ],
                },
              ]}
            />
          )}
        </div>
      )}
      <div ref={results} tabIndex={-1} className="outline-none">
        {matching.length > 0 ? (
          <RecordList groups={[{ items: matching }]} first={TESTS_FIRST} itemKey={(entry) => entry.key} render={(entry) => <TestRecord entry={entry} sheet={sheet} />} />
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 py-4 text-sm text-muted-foreground">
            <p>No case matches.</p>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => {
                clear();
                // The button goes with its own tap, and the focus would go with it.
                results.current?.focus({ preventScroll: true });
              }}
            >
              Clear
            </Button>
          </div>
        )}
      </div>
    </Fold>
  );
}

function ParkedFold({ parked, fold, memory, sheet }: { parked: readonly CiParkedView[]; fold: FoldHandle; memory: string; sheet: DetailSheetControl }) {
  if (parked.length === 0) return null;
  return (
    <Fold fold={fold} memory={memory} title="Parked tickets" count={parked.length} summary={parkedSummary(parked)} className={FOLD}>
      <RecordList
        groups={[{ items: parked }]}
        itemKey={parkedKey}
        render={(entry) => <RecordRow className="px-4" title={parkedTitle(entry, issueRef)} facts={parkedFacts(entry)} {...sheet.row(parkedKey(entry))} />}
      />
    </Fold>
  );
}

/** The page's first screen, which answers whether work can land and what waits for you, and the two long lists closed under it. */
export function CiPhoneTop({
  panel,
  sheet,
  repo,
}: {
  panel: CiHealthPanelView;
  sheet: DetailSheetControl;
  /** Another repository of the project, by its key; absent for the home one. */
  repo?: string;
}) {
  const { project } = useParams({ from: "/p/$project/ci" });
  const tests = useFold();
  const parked = useFold();
  const { health } = panel;
  const of = repo === undefined ? "" : `:${repo}`;
  // Every project shares the browser's storage.
  const memory = `${project}-ci${of}`;
  return (
    // A gap, not margins: the box of the folds takes no room while it is empty.
    <div className="flex flex-col gap-3 *:min-w-0 md:hidden">
      <MainBlock panel={panel} sheet={sheet} />
      {health !== null && <Counters health={health} tests={tests} parked={parked} />}
      {health !== null && <NeedsYou rows={needsYou(health)} sheet={sheet} />}
      {/* Mounted without a picture too, so one failed read does not lose the search. */}
      <div data-page-bleed className="divide-y border-t empty:hidden">
        {/* Keyed, or a search would follow into another project. */}
        <TestsFold key={memory} cases={health?.cases ?? []} fold={tests} memory={`${memory}-tests`} filterId={`ci-test-filters${of}`} sheet={sheet} />
        <ParkedFold parked={health?.parked ?? []} fold={parked} memory={`${memory}-parked`} sheet={sheet} />
      </div>
    </div>
  );
}

/** The first screen before the read: nothing stands in for "Needs you", which may not exist. */
export function CiPhoneTopLoading() {
  return (
    <div className="md:hidden">
      <Loading label="Loading CI health…" className="space-y-3">
        <div className="space-y-2 py-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-4 w-56" />
        </div>
        <div className="flex h-11 gap-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-full flex-1" />
          ))}
        </div>
      </Loading>
    </div>
  );
}

/* ------------------------------------------------------------- the sheet */

type Found = { type: "case"; entry: CiCaseView } | { type: "parked"; entry: CiParkedView };

/** A record of the page by its key; undefined while there is no picture to look in. */
function findRecord(health: CiHealthView | null, key: string): Found | null | undefined {
  if (health === null) return undefined;
  const kase = [...health.cases, ...health.incidents].find((entry) => entry.key === key);
  if (kase !== undefined) return { type: "case", entry: kase };
  const parked = health.parked.find((entry) => parkedKey(entry) === key);
  return parked === undefined ? null : { type: "parked", entry: parked };
}

/** The sheet's buttons; one that has nowhere to go is not drawn. */
function footOf(issue: number | null, pr: number | null, repoUrl: string | null, repo?: string): ReactNode {
  const ticketUrl = issue === null ? null : issueHref(repoUrl, issue);
  const pullUrl = pr === null ? null : pullHref(repoUrl, pr, repo);
  if (ticketUrl === null && pullUrl === null) return null;
  return (
    <>
      {issue !== null && ticketUrl !== null && (
        <Button asChild className="flex-1">
          <PanelLink href={ticketUrl} tab={{ kind: "ticket", number: issue }}>
            Open ticket {issueRef(issue)}
          </PanelLink>
        </Button>
      )}
      {pr !== null && pullUrl !== null && (
        <Button asChild variant={ticketUrl === null ? "default" : "outline"} className="flex-1">
          <PanelLink href={pullUrl} tab={pullTab(pr, repo)}>
            Open PR #{pr}
          </PanelLink>
        </Button>
      )}
    </>
  );
}

const QUIET = "text-muted-foreground";

function caseRecord(entry: CiCaseView, repoUrl: string | null, repo?: string): SheetRecord {
  const { name, path } = testName(entry.subject);
  const reported = reportedText(entry);
  const none = (text: string) => <span className={QUIET}>{text}</span>;
  return {
    title: name,
    body: (
      <DetailFields
        fields={[
          ...(path === null ? [] : [{ label: "File", value: <span className="font-mono text-xs">{path}</span> }]),
          { label: "Kind", value: entry.kind },
          { label: "State", value: stateWord(entry.state) },
          ...(entry.kind === "infra" ? [{ label: "Reported", value: <span className={cn(reported.tone && TONE_TEXT[reported.tone])}>{reported.text}</span> }] : []),
          { label: "Held by", value: entry.heldBy ?? none("nobody") },
          { label: "Reds", value: redsText(entry) },
          { label: "Reds on main", value: <span className={cn(entry.mainReds > 0 && TONE_TEXT.bad)}>{entry.mainReds}</span> },
          { label: "Dequeues", value: entry.dequeues },
          { label: "Ticket", value: entry.issue === null ? none("not filed") : issueRef(entry.issue) },
          ...(entry.pr === null ? [] : [{ label: "Pull request", value: `#${entry.pr}` }]),
        ]}
      />
    ),
    foot: footOf(entry.issue, entry.pr, repoUrl, repo),
  };
}

function ParkedBody({ entry }: { entry: CiParkedView }) {
  const tf = useTimeFormat();
  return (
    <DetailFields
      fields={[
        { label: "Waits for", value: entry.rule === null ? <span className={QUIET}>not recorded</span> : ruleText(entry.rule) },
        { label: "State", value: stateWord(entry.state) },
        { label: "Held by", value: entry.heldBy ?? <span className={QUIET}>nobody</span> },
        {
          label: "Unparked",
          value:
            entry.unparks.length === 0 ? (
              <span className={QUIET}>never</span>
            ) : (
              <ul className="space-y-1">
                {entry.unparks.map((unpark, index) => (
                  <li key={`${unpark.at}-${index}`}>
                    <span className={cn("tabular-nums", QUIET)}>{tf.stamp(unpark.at)}</span> {ruleText(unpark.diagnosis)}
                  </li>
                ))}
              </ul>
            ),
        },
      ]}
    />
  );
}

/** The one sheet of the page: the Main block, every row of "Needs you" and every row of the folds open it. */
export function CiRecordSheet({
  health,
  sheet,
  repoUrl,
  repo,
}: {
  health: CiHealthView | null;
  sheet: DetailSheetControl;
  repoUrl: string | null;
  /** The pull requests' repository, by its key; absent for the home one. */
  repo?: string;
}) {
  return (
    <DetailSheet sheet={sheet} find={(key) => findRecord(health, key)}>
      {(found) =>
        found.type === "case"
          ? caseRecord(found.entry, repoUrl, repo)
          : { title: `Parked ticket ${issueRef(found.entry.issue)}`, body: <ParkedBody entry={found.entry} />, foot: footOf(found.entry.issue, null, repoUrl) }
      }
    </DetailSheet>
  );
}
