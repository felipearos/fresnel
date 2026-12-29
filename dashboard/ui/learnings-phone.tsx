/**
 * The Learnings page on a phone: the counts, each a filter (#1062) but the
 * fixed ones', which opens their fold, one row per open entry, the sheet a row
 * opens with the whole entry and its File ticket (#1061), and the fixed ones in
 * a closed fold. What the words say is decided in `learnings-model.ts`;
 * `learnings.tsx` draws the page on a wider screen.
 */
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useParams } from "@tanstack/react-router";
import { Check, Circle, Copy, Hourglass, LoaderCircle, OctagonX, User, type LucideIcon } from "lucide-react";

import type { LearningFiledView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useCommand } from "./command";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold, useFold } from "./fold";
import {
  NOTHING_LEARNED,
  nothingLearned,
  openItem,
  PHONE_FIRST,
  phoneCounters,
  phoneFixed,
  phoneItems,
  phoneRow,
  plainText,
  sheetAction,
  sheetFacts,
  standingFilter,
  standingFiling,
  type FilingState,
  type LearningItem,
  type LearningsPanelView,
  type PhoneFilter,
  type PhoneMark,
  type SheetButton,
  type SheetNote,
} from "./learnings-model";
import { FILE_ROUTE, Inline, LINK, settleFiling } from "./learnings-shared";
import { Quiet } from "./label";
import { Loading } from "./loading";
import { RecordList, RecordRow } from "./record-row";
import { SummaryStrip, type Counter } from "./summary-strip";
import type { DetailSheetControl } from "./use-detail-sheet";

export interface Filings {
  /** The filing of an entry, by its key. */
  of: (key: string) => FilingState | null;
  file: (item: LearningItem) => Promise<void>;
  lock: { disabled: boolean; why: string | null };
}

/**
 * Every File ticket of the page, by entry: the sheet can be closed, or open on
 * another entry, while one is on its way, and two can be at once. The wide list
 * reads the same ones, so a phone turned on its side keeps them.
 */
export function useFilings(refresh: () => void): Filings {
  const { disabled, why, send } = useCommand(FILE_ROUTE);
  const [filings, setFilings] = useState<Readonly<Record<string, FilingState | null>>>({});
  /** Off the state: a second tap comes before the page has drawn the first. */
  const inFlight = useRef(new Set<string>());

  const of = (key: string): FilingState | null => filings[key] ?? null;
  const file = async (item: LearningItem): Promise<void> => {
    const { key, slug, scope } = item;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    const last = of(key);
    const before = last?.kind === "filing" ? last.before : last;
    const put = (state: FilingState | null) => setFilings((all) => ({ ...all, [key]: state }));
    put({ kind: "filing", before });
    const result = await send<LearningFiledView>({ slug, scope });
    inFlight.current.delete(key);
    // A cancelled one leaves the entry as it was.
    put(settleFiling(result, refresh) ?? before);
  };
  return { of, file, lock: { disabled, why } };
}

const MARKS: Record<PhoneMark, LucideIcon> = {
  ticket: Check,
  queued: Hourglass,
  operator: User,
  none: Circle,
  duplicate: Copy,
  filing: LoaderCircle,
  failed: OctagonX,
};

function EntryRow({ item, filing, sheet }: { item: LearningItem; filing: FilingState | null; sheet: DetailSheetControl }) {
  const { seen, hot, fix, harness } = phoneRow(item, filing);
  const Mark = MARKS[fix.mark];
  const tone = fix.mark === "failed" ? "text-status-bad" : standingFiling(item, filing)?.kind === "filed" ? "text-status-good" : undefined;
  return (
    <RecordRow
      className="px-4"
      title={<Inline text={item.title} />}
      facts={[
        <span className={cn(hot && "font-semibold text-status-bad")}>{seen}</span>,
        <span className={tone}>{fix.text}</span>,
        harness && "Harness",
      ]}
      value={
        <span className={cn("flex h-5 items-center", tone)}>
          <Mark aria-hidden className={cn("size-3.5", fix.mark === "filing" && "motion-safe:animate-spin")} />
        </span>
      }
      {...sheet.row(item.key)}
    />
  );
}

type FixedEntry = ReturnType<typeof phoneFixed>[number];

/** Nothing more to show, so it is no button and its text is whole. */
function FixedRow({ entry }: { entry: FixedEntry }) {
  return (
    <RecordRow
      className="px-4"
      wholeTitle
      title={<Inline text={entry.problem} />}
      facts={[entry.fixedBy !== "" && `Fixed by ${entry.fixedBy}`, entry.scope === "harness" && "Harness"]}
      factLines="all"
    />
  );
}

const PAGE = "md:hidden";

/** The page below `md`. Told of a refresh that brought no panel too, so it says so and keeps its filter. */
export function PhoneLearnings({ panel, sheet, filings }: { panel: LearningsPanelView | null; sheet: DetailSheetControl; filings: Filings }) {
  const { project } = useParams({ from: "/p/$project/learnings" });
  const fold = useFold();
  const [chosen, setChosen] = useState<PhoneFilter>("open");
  const filter = standingFilter(panel, chosen);
  // Kept, not only drawn: a counter that fills again later must not narrow the list by itself.
  if (filter !== chosen) setChosen(filter);

  if (panel === null || nothingLearned(panel)) {
    return (
      <div className={PAGE}>
        <Quiet>{panel === null ? "The learnings could not be read." : NOTHING_LEARNED}</Quiet>
      </div>
    );
  }

  const items = phoneItems(panel, filter);
  const fixed = phoneFixed(panel, filter);
  const newest = fixed[0];
  const toFixed = () => {
    // The counter counts both files' and a chosen file shows only its own, or no fold at all.
    if (fixed.length < phoneFixed(panel, "open").length) flushSync(() => setChosen("open"));
    fold.reveal();
  };
  const counters = phoneCounters(panel).map(({ id, count, label, bad }): Counter => {
    const look = { id, count, label, ...(bad && { tone: "bad" as const }) };
    return id === "fixed" ? { ...look, onJump: toFixed } : { ...look, filter: true, rest: id === "open" };
  });
  return (
    <div className={cn(PAGE, "space-y-3")}>
      {/* With none open there is no filter to be on, and a chosen counter is drawn even at zero. */}
      <SummaryStrip label="Learnings" counters={counters} chosen={panel.total === 0 ? null : filter} onChoose={(id) => setChosen((id as PhoneFilter | null) ?? "open")} />
      {items.length === 0 && <Quiet>No open learnings.</Quiet>}
      {/* Out to the screen's edges: the rows bring the page's gutter (#990). */}
      <div data-page-bleed className="divide-y border-y empty:hidden">
        {items.length > 0 && (
          // By filter: another counter starts again at its first few.
          <RecordList
            key={filter}
            groups={[{ items }]}
            first={PHONE_FIRST}
            itemKey={(item) => item.key}
            render={(item) => <EntryRow item={item} filing={filings.of(item.key)} sheet={sheet} />}
          />
        )}
        {newest !== undefined && (
          <Fold fold={fold} memory={`${project}-learnings-fixed`} title="Fixed" count={fixed.length} summary={plainText(newest.problem)} className="[&>h2>button]:px-4">
            <RecordList
              key={filter}
              groups={[{ items: fixed.map((entry, index) => ({ entry, key: `${entry.scope}:${index}` })) }]}
              first={PHONE_FIRST}
              itemKey={({ key }) => key}
              render={({ entry }) => <FixedRow entry={entry} />}
            />
          </Fold>
        )}
      </div>
    </div>
  );
}

/** The page below `md` before the first read: a strip and four rows, shaped as they will be. */
export function PhoneLearningsLoading() {
  return (
    <div className={PAGE}>
      <Loading label="Loading learnings…" className="space-y-3">
        <div className="flex h-11 gap-2 overflow-hidden">
          {["w-28", "w-24", "w-24", "w-20"].map((width, index) => (
            <Skeleton key={index} className={cn("h-full shrink-0 rounded-lg", width)} />
          ))}
        </div>
        <div data-page-bleed className="divide-y border-y">
          {["w-3/4", "w-2/3", "w-5/6", "w-1/2"].map((width) => (
            <div key={width} className="space-y-2.5 px-4 py-3">
              <Skeleton className={cn("h-3.5", width)} />
              <Skeleton className="h-3 w-40" />
            </div>
          ))}
        </div>
      </Loading>
    </div>
  );
}

/** The sheet of the entry a row opened. */
export function LearningSheet({ panel, sheet, filings }: { panel: LearningsPanelView | null; sheet: DetailSheetControl; filings: Filings }) {
  return (
    <DetailSheet sheet={sheet} find={(key) => openItem(panel, key)}>
      {(item) => ({
        title: <Inline text={item.title} />,
        body: <EntryBody item={item} />,
        foot: <EntryFoot item={item} filings={filings} />,
      })}
    </DetailSheet>
  );
}

function EntryBody({ item }: { item: LearningItem }) {
  const rest = [
    { label: "Seen", text: item.seen },
    { label: "Fix", text: item.fixText },
    { label: "Change", text: item.change },
    { label: "Verify", text: item.verify },
  ].flatMap(({ label, text }) => (text === null ? [] : [{ label, value: <Inline text={text} /> }]));
  const workaround =
    item.workaround === null ? <span className="text-muted-foreground">No workaround written yet.</span> : <Inline text={item.workaround} />;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{sheetFacts(item)}</p>
      <DetailFields fields={[{ label: "Workaround", value: workaround }, ...rest]} />
      <div className="flex flex-wrap items-center gap-x-4 text-xs text-muted-foreground">
        <span>{item.scope === "harness" ? "From the harness's learnings" : "From the project's learnings"}</span>
        {item.href !== null && (
          <a href={item.href} target="_blank" rel="noreferrer" className={cn(LINK, "inline-flex min-h-11 items-center")}>
            Open in GitHub
          </a>
        )}
      </div>
    </div>
  );
}

const NOTE_TONES: Record<SheetNote["tone"], string> = {
  plain: "text-muted-foreground",
  good: "text-status-good",
  bad: "text-status-bad",
};

function EntryFoot({ item, filings }: { item: LearningItem; filings: Filings }) {
  const { notes, button } = sheetAction(item, filings.of(item.key), filings.lock);
  return (
    <div className="w-full min-w-0">
      {/* Always there, so a change is announced. A long reason scrolls in it: the button must stay on a low screen. */}
      <div
        role="status"
        className={cn("max-h-32 space-y-1 overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere]", notes.length > 0 && button !== null && "mb-2")}
      >
        {notes.map(({ text, tone }) => (
          <p key={text} className={NOTE_TONES[tone]}>
            {tone === "good" && <Check aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />}
            {text}
          </p>
        ))}
      </div>
      {button !== null && <FootButton button={button} onFile={() => void filings.file(item)} />}
    </div>
  );
}

const FOOT_BUTTON = "min-h-11 w-full";

function FootButton({ button, onFile }: { button: SheetButton; onFile: () => void }) {
  if (button.kind === "open") {
    return (
      <Button asChild className={FOOT_BUTTON}>
        <a href={button.href} target="_blank" rel="noreferrer">
          {button.text}
        </a>
      </Button>
    );
  }
  return (
    <Button type="button" className={FOOT_BUTTON} disabled={button.pending} onClick={onFile}>
      {button.text}
    </Button>
  );
}
