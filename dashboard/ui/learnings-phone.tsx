/**
 * The learnings list on a phone (#1061): one row per entry, and the sheet a
 * row opens with the whole entry and its File ticket. What the words say is
 * decided in `learnings-model.ts`.
 */
import { useRef, useState } from "react";
import { Check, Circle, Copy, Hourglass, LoaderCircle, OctagonX, User, type LucideIcon } from "lucide-react";

import type { LearningFiledView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCommand } from "./command";
import { DetailFields, DetailSheet } from "./detail-sheet";
import {
  openItem,
  PHONE_FIRST,
  phoneRow,
  sheetAction,
  sheetFacts,
  standingFiling,
  type FilingState,
  type LearningItem,
  type LearningsPanelView,
  type PhoneMark,
  type SheetButton,
  type SheetNote,
} from "./learnings-model";
import { FILE_ROUTE, Inline, LINK, settleFiling } from "./learnings-shared";
import { RecordList, RecordRow } from "./record-row";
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

/** The open entries below `md`, out to the screen's edges: the page's gutter is theirs (#990). */
export function PhoneEntries({ items, sheet, filings }: { items: readonly LearningItem[]; sheet: DetailSheetControl; filings: Filings }) {
  return (
    <div className="-mx-4 border-t md:hidden">
      <RecordList
        groups={[{ items }]}
        first={PHONE_FIRST}
        itemKey={(item) => item.key}
        render={(item) => <EntryRow item={item} filing={filings.of(item.key)} sheet={sheet} />}
      />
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
