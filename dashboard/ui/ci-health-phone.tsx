/**
 * The CI health page on a phone (#1030): which repository, main's colour and
 * who is on it, the counters, the short list only a person can move, and then
 * closed folds: every test and every parked ticket (#1031), the cost, the
 * history and the doctors (#1032). What those say is decided in
 * `ci-health-model.ts`. A row opens a sheet with all the page knows of it, laid
 * out here. `ci-health.tsx` draws the page on a wider screen.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useParams } from "@tanstack/react-router";
import { ChevronRight, CircleDashed, OctagonX, TriangleAlert } from "lucide-react";

import type { CiCaseView, CiHealthView, CiParkedView, CiRevertView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  CASE_ROW_LIMIT,
  caseFacts,
  caseTone,
  caseWord,
  ciCounters,
  ciTrend,
  costSummary,
  dayAfterKey,
  doctorsSummary,
  historySummary,
  mainBlock,
  matchingCases,
  nearestDay,
  needsYou,
  needText,
  parkedFacts,
  parkedKey,
  parkedSummary,
  parkedTitle,
  redsText,
  reportedText,
  retryLine,
  revertFacts,
  revertKey,
  revertTone,
  ruleText,
  shortCommit,
  stateWord,
  testName,
  testsSummary,
  trendState,
  type CiCounter,
  type CiHealthPanelView,
  type CiTrendView,
  type NeedRow,
} from "./ci-health-model";
import { CostBody, DayBars, Gridlines, TrendEmpty, TrendHead } from "./ci-health-shared";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import { Fold, useFold, type FoldHandle } from "./fold";
import { issueHref, issueRef } from "./issue-link";
import { Loading } from "./loading";
import { SearchBox } from "./pager";
import { PanelLink } from "./panel-link";
import { RecordList, RecordRow } from "./record-row";
import { goToPlace } from "./scroll-to-place";
import { ticketAndPull } from "./sheet-links";
import { TONE_DOT, TONE_TEXT } from "./shell-parts";
import { SummaryStrip } from "./summary-strip";
import { useTimeFormat } from "./use-reads";
import type { DetailSheetControl } from "./use-detail-sheet";

/** Where the first two counters go. The others open a fold. */
const NEEDS_PLACE = "ci-needs-you";

type CiFold = "tests" | "parked" | "cost" | "history" | "doctors";

const FOLD_OF: Record<Exclude<CiCounter["id"], "incidents" | "handed-off">, CiFold> = {
  retries: "doctors",
  parked: "parked",
  tests: "tests",
  lost: "cost",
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

function Counters({ health, folds }: { health: CiHealthView; folds: Record<CiFold, FoldHandle> }) {
  const jump = (id: CiCounter["id"]): void => {
    if (id === "incidents" || id === "handed-off") goToPlace(NEEDS_PLACE);
    else folds[FOLD_OF[id]].reveal();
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
    <section id={NEEDS_PLACE} aria-labelledby={`${NEEDS_PLACE}-title`} className="outline-none">
      <h2 id={`${NEEDS_PLACE}-title`} className="text-sm font-medium">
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
  const matching = matchingCases(cases, kind, query);
  // As in the desktop's table: a control stays while its filter is on, so a refresh never hides the way to clear it.
  const long = cases.length > CASE_ROW_LIMIT || query !== "";
  const clear = () => {
    setKind("all");
    setQuery("");
  };
  return (
    <Fold fold={fold} memory={memory} title="Tests" count={cases.length} summary={testsSummary(cases)} className={FOLD}>
      <div className="flex items-center gap-2 px-4 pb-2">
        {long && (
          // As high as the Filter button beside it.
          <SearchBox value={query} onChange={setQuery} placeholder="Test, ticket or holder" label="Search flakes" className="min-w-0 flex-1 [&_input]:h-11" />
        )}
        {/* Even with one kind left: taken away while its sheet is open, it would leave a dead step in the history. */}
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
      </div>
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

function CostFold({ health, fold, memory }: { health: CiHealthView; fold: FoldHandle; memory: string }) {
  return (
    <Fold fold={fold} memory={memory} title="Cost" summary={costSummary(health)} className={FOLD}>
      <div className="space-y-5 px-4 pb-4">
        <CostBody health={health} />
      </div>
    </Fold>
  );
}

/**
 * The 14 days as one control: a day's column is narrower than a thumb, so a
 * touch or a slide anywhere picks the nearest one, and the line above says its
 * numbers, where no thumb covers them.
 */
function TrendSlider({ trend }: { trend: CiTrendView }) {
  const { bars } = trend;
  const last = bars.length - 1;
  // By its date, so a read that brings a new day moves no pick; null follows today.
  const [picked, setPicked] = useState<string | null>(null);
  const found = bars.findIndex((bar) => bar.day === picked);
  const at = found === -1 ? last : found;
  const plot = useRef<HTMLDivElement>(null);
  /** The day before the finger came down, while it is down. */
  const before = useRef<{ picked: string | null } | null>(null);
  const day = bars[at];
  if (day === undefined) return null;

  const pick = (index: number) => setPicked(index === last ? null : (bars[index]?.day ?? null));
  const pickAt = (event: PointerEvent) => {
    const box = plot.current?.getBoundingClientRect();
    if (box !== undefined) pick(nearestDay(event.clientX - box.left, box.width, bars.length));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = dayAfterKey(event.key, at, bars.length);
    if (next === null) return;
    event.preventDefault();
    pick(next);
  };
  return (
    <div className="space-y-2">
      {/* The control says it too, as its value. */}
      <p aria-hidden data-trend-day className="text-sm font-medium tabular-nums">
        {day.detail.aria}
      </p>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Day of the chart"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={day.detail.aria}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          before.current = { picked };
          event.currentTarget.setPointerCapture(event.pointerId);
          pickAt(event);
        }}
        onPointerMove={(event) => {
          if (event.isPrimary && before.current !== null) pickAt(event);
        }}
        onPointerUp={(event) => {
          if (event.isPrimary) before.current = null;
        }}
        // The browser took the finger to scroll the page, so it was not picking a day.
        onPointerCancel={(event) => {
          if (!event.isPrimary || before.current === null) return;
          setPicked(before.current.picked);
          before.current = null;
        }}
        // Up and down scroll the page; sideways is ours.
        className="touch-pan-y rounded-sm pt-3 outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <div ref={plot} className="relative h-28">
          <Gridlines trend={trend} />
          <div className="absolute inset-0 flex items-end gap-1">
            {bars.map((bar, index) => (
              <div key={bar.day} className={cn("flex h-full flex-1 items-end gap-px rounded-sm px-0.5", index === at && "bg-foreground/10 ring-1 ring-foreground/30 ring-inset")}>
                <DayBars bar={bar} />
              </div>
            ))}
          </div>
          {/* On its line, not in a column of its own: the chart takes the whole width. */}
          {trend.ticks
            .filter((tick) => tick > 0)
            .map((tick) => (
              <span
                key={tick}
                className="pointer-events-none absolute left-0 rounded-sm bg-background/70 pr-0.5 text-[10px] leading-3 text-muted-foreground tabular-nums"
                style={{ bottom: `${(tick / trend.peak) * 100}%` }}
              >
                {tick}
              </span>
            ))}
        </div>
        <div className="flex gap-1 pt-1 text-[10px] text-muted-foreground">
          {bars.map((bar) => (
            <span key={bar.day} className={cn("flex w-0 flex-1 justify-center whitespace-nowrap", bar.today && "justify-end font-semibold text-foreground")}>
              {bar.axisLabel}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function HistoryFold({ health, fold, memory, sheet }: { health: CiHealthView; fold: FoldHandle; memory: string; sheet: DetailSheetControl }) {
  const trend = ciTrend(health.metrics);
  return (
    <Fold fold={fold} memory={memory} title="History" summary={historySummary(health)} className={FOLD}>
      <div className="space-y-3 px-4 pb-4">
        {trendState(trend) === "drawn" ? (
          <>
            <TrendHead trend={trend} />
            <TrendSlider trend={trend} />
          </>
        ) : (
          <TrendEmpty trend={trend} />
        )}
      </div>
      {health.reverts.length > 0 && (
        <div className="border-t">
          <h3 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">Reverts</h3>
          <RecordList groups={[{ items: health.reverts }]} itemKey={revertKey} render={(entry) => <RevertRecord entry={entry} sheet={sheet} />} />
        </div>
      )}
    </Fold>
  );
}

function RevertRecord({ entry, sheet }: { entry: CiRevertView; sheet: DetailSheetControl }) {
  return (
    <RecordRow
      className="px-4"
      title={
        <>
          <span className="font-mono text-xs">{shortCommit(entry)}</span> <span className={cn(revertTone(entry) === "warn" && TONE_TEXT.warn)}>{entry.state}</span>
        </>
      }
      facts={revertFacts(entry, issueRef)}
      {...sheet.row(revertKey(entry))}
    />
  );
}

/** The doctors are the loops of this page's own repository; for another one only what was retried is known. */
function DoctorsFold({ panel, fold, memory }: { panel: CiHealthPanelView; fold: FoldHandle; memory: string }) {
  const { health, doctors } = panel;
  const retries = health === null ? null : retryLine(health.retries);
  const known = doctors.length > 0;
  if (!known && retries === null) return null;
  return (
    <Fold
      fold={fold}
      memory={memory}
      title={known ? "The doctors" : "Retries"}
      count={known ? doctors.length : undefined}
      summary={known ? doctorsSummary(doctors, health !== null, issueRef) : retries?.text}
      className={FOLD}
    >
      <div className="space-y-3 px-4 pb-4 text-sm">
        {known && (
          <ul className="space-y-2">
            {doctors.map((row) => (
              <li key={row.loop}>
                <span className="font-mono text-xs text-muted-foreground">{row.loop}</span>{" "}
                <span className={cn("[overflow-wrap:anywhere]", row.case === null && "text-muted-foreground")}>{caseWord(row.case, health !== null)}</span>
              </li>
            ))}
          </ul>
        )}
        {retries !== null && <p className={retries.tone === "warn" ? TONE_TEXT.warn : "text-muted-foreground"}>{retries.text}</p>}
      </div>
    </Fold>
  );
}

/** The whole page: its first screen answers whether work can land and what waits for you, and the rest is closed under it. */
export function CiPhone({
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
  const folds: Record<CiFold, FoldHandle> = { tests: useFold(), parked: useFold(), cost: useFold(), history: useFold(), doctors: useFold() };
  const { health } = panel;
  const of = repo === undefined ? "" : `:${repo}`;
  // Every project shares the browser's storage.
  const memory = `${project}-ci${of}`;
  return (
    // A gap, not margins: the box of the folds takes no room while it is empty.
    <div className="flex flex-col gap-3 *:min-w-0 md:hidden">
      <MainBlock panel={panel} sheet={sheet} />
      {health !== null && <Counters health={health} folds={folds} />}
      {health !== null && <NeedsYou rows={needsYou(health)} sheet={sheet} />}
      {/* Mounted without a picture too, so one failed read does not lose the search. */}
      <div data-page-bleed className="divide-y border-t empty:hidden">
        {/* Keyed, or a search would follow into another project. */}
        <TestsFold key={memory} cases={health?.cases ?? []} fold={folds.tests} memory={`${memory}-tests`} filterId={`ci-test-filters${of}`} sheet={sheet} />
        <ParkedFold parked={health?.parked ?? []} fold={folds.parked} memory={`${memory}-parked`} sheet={sheet} />
        {health !== null && <CostFold health={health} fold={folds.cost} memory={`${memory}-cost`} />}
        {health !== null && <HistoryFold health={health} fold={folds.history} memory={`${memory}-history`} sheet={sheet} />}
        {/* Who the doctors are is known without the store. */}
        <DoctorsFold panel={panel} fold={folds.doctors} memory={`${memory}-doctors`} />
      </div>
    </div>
  );
}

/** The page before the read: nothing stands in for "Needs you", nor for the two folds that may not exist. */
export function CiPhoneLoading() {
  return (
    <div className="flex flex-col gap-3 md:hidden">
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
      <div data-page-bleed className="divide-y border-t">
        {["Cost", "History", "The doctors"].map((title) => (
          <div key={title} className="flex h-12 flex-col justify-center gap-1.5 px-4">
            <p className="text-sm leading-5 font-medium">{title}</p>
            <Skeleton className="h-3 w-44" />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- the sheet */

type Found = { type: "case"; entry: CiCaseView } | { type: "parked"; entry: CiParkedView } | { type: "revert"; entry: CiRevertView };

/** A record of the page by its key; undefined while there is no picture to look in. */
function findRecord(health: CiHealthView | null, key: string): Found | null | undefined {
  if (health === null) return undefined;
  const kase = [...health.cases, ...health.incidents].find((entry) => entry.key === key);
  if (kase !== undefined) return { type: "case", entry: kase };
  const parked = health.parked.find((entry) => parkedKey(entry) === key);
  if (parked !== undefined) return { type: "parked", entry: parked };
  const revert = health.reverts.find((entry) => revertKey(entry) === key);
  return revert === undefined ? null : { type: "revert", entry: revert };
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
    foot: ticketAndPull(entry.issue, entry.pr, repoUrl, repo),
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

function revertRecord(entry: CiRevertView, repoUrl: string | null, repo?: string): SheetRecord {
  const { forwardIssue } = entry;
  const forwardUrl = forwardIssue === null ? null : issueHref(repoUrl, forwardIssue);
  const buttons = ticketAndPull(entry.issue, entry.pr, repoUrl, repo);
  return {
    title: `Revert of ${shortCommit(entry)}`,
    body: (
      <DetailFields
        fields={[
          { label: "Commit", value: <span className="font-mono text-xs [overflow-wrap:anywhere]">{entry.culprit}</span> },
          { label: "State", value: <span className={cn(revertTone(entry) === "warn" && TONE_TEXT.warn)}>{entry.state}</span> },
          { label: "Answers", value: ruleText(entry.case) },
          { label: "Ticket", value: issueRef(entry.issue) },
          ...(entry.pr === null ? [] : [{ label: "Pull request", value: `#${entry.pr}` }]),
          ...(forwardIssue === null ? [] : [{ label: "Forward fix", value: issueRef(forwardIssue) }]),
        ]}
      />
    ),
    // Nothing at all with nowhere to go: an empty foot would still draw its line.
    foot: (buttons !== null || forwardUrl !== null) && (
      <>
        {buttons}
        {forwardIssue !== null && forwardUrl !== null && (
          <Button asChild variant="outline" className="flex-1">
            <PanelLink href={forwardUrl} tab={{ kind: "ticket", number: forwardIssue }}>
              Open forward fix {issueRef(forwardIssue)}
            </PanelLink>
          </Button>
        )}
      </>
    ),
  };
}

function recordOf(found: Found, repoUrl: string | null, repo?: string): SheetRecord {
  switch (found.type) {
    case "case":
      return caseRecord(found.entry, repoUrl, repo);
    case "revert":
      return revertRecord(found.entry, repoUrl, repo);
    case "parked":
      return { title: `Parked ticket ${issueRef(found.entry.issue)}`, body: <ParkedBody entry={found.entry} />, foot: ticketAndPull(found.entry.issue, null, repoUrl) };
  }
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
      {(found) => recordOf(found, repoUrl, repo)}
    </DetailSheet>
  );
}
