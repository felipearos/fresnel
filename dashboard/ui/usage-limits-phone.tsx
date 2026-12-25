/**
 * The Limits section of the Usage page on a phone (#1034): the providers in
 * trouble, or the one closest to its limit, and the others in a closed fold.
 * A row opens a sheet with all the page knows of its provider, since a finger
 * has no hover to read a tip with. Which rows show and what they say is
 * decided in `usage-limits-phone-model.ts`; `usage.tsx` draws the rest of the
 * page, and the Limits card of a wider screen.
 */
import { type ReactNode, useId } from "react";
import { ChevronRight, RotateCw, TriangleAlert } from "lucide-react";

import type { AccountUsageView, ProjectUsageReport } from "../contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold } from "./fold";
import { Loading } from "./loading";
import { RecordList, RecordRow } from "./record-row";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";
import { ago, newestAcross, unreadSentence, usagebarReadText, usagebarSentence } from "./usage-format";
import type { LimitRow, LimitWindow } from "./usage-limits-model";
import { explainingWindow, foldSummary, foldTitle, limitFacts, limitsShown, unreadLine } from "./usage-limits-phone-model";
import { HarnessReading, LimitBar, ProviderMark, TONE_ICON } from "./usage-parts";
import { providerBrand } from "./usagebar-brand";

type Unread = AccountUsageView["unread"];

/* ----------------------------------------------------------- the section */

const UNREAD = "unread";
const providerKey = (row: LimitRow): string => `provider:${row.provider}`;

function Heading({ id, read = null, refresh }: { id: string; read?: string | null; refresh: ReactNode }) {
  return (
    <div className="flex h-11 items-center gap-2">
      <h2 id={id} className="min-w-0 flex-1 text-sm font-medium">
        Limits
      </h2>
      {read !== null && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{read}</span>}
      {refresh}
    </div>
  );
}

/** Disabled with nothing to call. */
function RefreshButton({ onRefresh }: { onRefresh?: () => void }) {
  return (
    // Pulled out by the room around its icon, so the icon and not the button's box ends at the gutter.
    <Button type="button" variant="ghost" className="-mr-3.5 size-11 shrink-0" aria-label="Refresh" disabled={onRefresh === undefined} onClick={onRefresh}>
      <RotateCw aria-hidden />
    </Button>
  );
}

function LimitRecord({ row, sheet }: { row: LimitRow; sheet: DetailSheetControl }) {
  const Icon = TONE_ICON[row.state.tone];
  const window = explainingWindow(row);
  const percent = window?.percent ?? null;
  return (
    <RecordRow
      className="px-4"
      leading={<ProviderMark provider={row.provider} />}
      title={providerBrand(row.provider).name}
      strong
      value={
        // The icon stays without a figure: a refusal with no reading is still red.
        (percent !== null || Icon !== null) && (
          <span className={cn("inline-flex items-center gap-1 text-sm font-semibold tabular-nums", TONE_TEXT[row.state.tone])}>
            {Icon !== null && <Icon className="size-3.5 shrink-0" aria-hidden />}
            {percent !== null && `${percent}%`}
          </span>
        )
      }
      // Said on the row too: a figure from a failed read must not pass for a fresh one.
      facts={[limitFacts(row), row.readFailed && "read failed"]}
      factLines={2}
      {...(window !== null && percent !== null && { bar: { value: percent / 100, label: `${window.label} used` } })}
      {...sheet.row(providerKey(row))}
    />
  );
}

function LimitRecords({ rows, sheet }: { rows: LimitRow[]; sheet: DetailSheetControl }) {
  return <RecordList groups={[{ items: rows }]} itemKey={providerKey} render={(row) => <LimitRecord row={row} sheet={sheet} />} />;
}

/** One line of the projects whose logs were not read: a quiet project must never read as a healthy plan. */
function UnreadButton({ line, sheet }: { line: string; sheet: DetailSheetControl }) {
  const { onOpen, record } = sheet.row(UNREAD);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      data-limits-unread
      data-record={record}
      onClick={onOpen}
      // The ring is inset: the row reaches the edge of the screen, which would cut one drawn outside it.
      // 44px by its padding: a report page sets the least height of its buttons to 32px, over a class that says more.
      className="flex w-full cursor-pointer items-center gap-2 px-4 py-3.5 text-left text-xs text-status-warn outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
    >
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{line}</span>
      <ChevronRight aria-hidden className="size-4 shrink-0" />
    </button>
  );
}

/** The rows lie in a box that reaches both edges, so the fold's header takes their padding, which is the page's gutter. */
const FOLD = "[&>h3>button]:px-4";

export function PhoneLimits({
  report,
  rows,
  sheet,
  nowMs,
  onRefresh,
}: {
  report: ProjectUsageReport;
  rows: LimitRow[];
  sheet: DetailSheetControl;
  nowMs: number;
  onRefresh?: () => void;
}) {
  const id = useId();
  const { shown, rest } = limitsShown(rows);
  const unread = unreadLine(report.account?.unread.length ?? 0);
  const usagebarSays = usagebarSentence(report.usagebar);
  return (
    <section aria-labelledby={id}>
      <Heading id={id} read={usagebarReadText(report.usagebar, nowMs)} refresh={onRefresh !== undefined && <RefreshButton onRefresh={onRefresh} />} />
      <div data-page-bleed className="divide-y border-t">
        <LimitRecords rows={shown} sheet={sheet} />
        {rest.length > 0 && (
          // One memory for every project: they all show the same account's plans.
          <Fold memory="usage-limits" title={foldTitle(rest.length)} summary={foldSummary(rest)} summaryWraps level={3} className={FOLD}>
            <LimitRecords rows={rest} sheet={sheet} />
          </Fold>
        )}
        {unread !== null && <UnreadButton line={unread} sheet={sheet} />}
      </div>
      {usagebarSays !== null && <p className="pt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{usagebarSays}</p>}
    </section>
  );
}

/** The section before the report answers: its heading is known, so only the rows wait. */
export function PhoneLimitsLoading() {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      {/* Disabled, not hidden: a refresh has nothing to do until the first read lands. */}
      <Heading id={id} refresh={<RefreshButton />} />
      <Loading label="Loading limits…" data-page-bleed className="divide-y border-t">
        {[0, 1, 2].map((row) => (
          // The two 20px lines and the bar of a RecordRow, so nothing moves when the rows land.
          <div key={row} className="flex items-center gap-3 px-4 py-2">
            <Skeleton className="size-4 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1">
              <div className="flex h-5 items-center justify-between gap-3">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3.5 w-12" />
              </div>
              <div className="flex h-5 items-center">
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="mt-1.5 h-[3px] w-full rounded-full" />
            </div>
          </div>
        ))}
      </Loading>
    </section>
  );
}

/* ------------------------------------------------------------- the sheet */

type Found = { type: "provider"; row: LimitRow } | { type: "unread"; unread: Unread };

function findRecord(rows: LimitRow[], unread: Unread, key: string): Found | null {
  if (key === UNREAD) return unread.length === 0 ? null : { type: "unread", unread };
  const row = rows.find((entry) => providerKey(entry) === key);
  return row === undefined ? null : { type: "provider", row };
}

const WRAP = "[overflow-wrap:anywhere]";

function WindowBlock({ window }: { window: LimitWindow }) {
  const tf = useTimeFormat();
  return (
    <li className="space-y-1.5">
      <p className="flex items-baseline justify-between gap-3 text-sm">
        <span className={cn("min-w-0 font-medium", WRAP)}>{window.label}</span>{" "}
        {window.percent === null ? (
          <span className="shrink-0 text-xs text-muted-foreground">no reading</span>
        ) : (
          <span className={cn("shrink-0 font-semibold tabular-nums", TONE_TEXT[window.tone])}>{window.percent}%</span>
        )}
      </p>
      <LimitBar window={window} />
      <div className={cn("text-xs leading-5 text-muted-foreground", WRAP)}>
        {window.reset !== null && (
          <p>
            {window.reset}
            {window.resetsAt !== null && ` · ${tf.stamp(window.resetsAt)}`}
          </p>
        )}
        {window.pace !== null && <p className={TONE_TEXT[window.paceTone]}>{window.pace}</p>}
        {window.expectedPercent !== null && <p>At an even pace: {Math.round(window.expectedPercent)}% by now</p>}
      </div>
    </li>
  );
}

function ProviderBody({ row, account, nowMs }: { row: LimitRow; account: AccountUsageView | undefined; nowMs: number }) {
  const tf = useTimeFormat();
  const { source, note } = row;
  const Icon = TONE_ICON[row.state.tone];
  const fields: { label: string; value: ReactNode }[] = [];
  if (row.plan !== null) fields.push({ label: "Plan", value: row.plan });
  if (source.kind === "usagebar") {
    if (source.account !== null) fields.push({ label: "Account", value: source.account });
    if (source.updatedAt !== null) fields.push({ label: "Updated", value: `${ago(source.updatedAt, nowMs)} · ${tf.stamp(source.updatedAt)}` });
  }
  if (source.kind === "harness") fields.push({ label: "Reading", value: <HarnessReading source={source} nowMs={nowMs} exact /> });
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className={cn("flex items-start gap-1.5 text-sm leading-5 font-medium", TONE_TEXT[row.state.tone])}>
          {Icon !== null && <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />}
          <span className={cn("min-w-0", WRAP)}>{row.state.text}</span>
        </p>
        {note !== null && (
          <p className={cn("flex items-start gap-1.5 text-sm leading-5", TONE_TEXT[note.tone])}>
            {(note.tone === "warn" || note.tone === "bad") && <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />}
            <span className={cn("min-w-0", WRAP)}>{note.text}</span>
          </p>
        )}
      </div>
      {row.windows.length > 0 && (
        <ul aria-label="Limits" className="space-y-4">
          {row.windows.map((window, index) => (
            // Labels repeat when an extra limit shares a standard window's name.
            <WindowBlock key={`${index}:${window.label}`} window={window} />
          ))}
        </ul>
      )}
      {fields.length > 0 && <DetailFields fields={fields} />}
      {source.kind === "none" && <p className={cn("text-sm text-muted-foreground", WRAP)}>{source.text}</p>}
      {row.provider === "claude" && account !== undefined && (
        <div className={cn("space-y-1 text-xs leading-5 text-muted-foreground", WRAP)}>
          <p>Every project shares these limits.</p>
          <p>{newestAcross(account.projects)}</p>
        </div>
      )}
    </div>
  );
}

function UnreadBody({ unread }: { unread: Unread }) {
  return (
    <div className={cn("space-y-3 text-sm leading-5", WRAP)}>
      <p>{unreadSentence(unread.length)}</p>
      <ul className="space-y-2 text-muted-foreground">
        {unread.map((entry) => (
          <li key={entry.project}>
            <span className="font-mono text-foreground">{entry.project}</span>: {entry.why}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The one sheet of the section. The page mounts it beside the section, not in it, so it outlives a turn to a wide screen. */
export function PhoneLimitsSheet({
  report,
  rows,
  sheet,
  nowMs,
}: {
  report: ProjectUsageReport;
  rows: LimitRow[];
  sheet: DetailSheetControl;
  nowMs: number;
}) {
  const { account } = report;
  return (
    <DetailSheet sheet={sheet} find={(key) => findRecord(rows, account?.unread ?? [], key)}>
      {(found) =>
        found.type === "unread"
          ? { title: unreadLine(found.unread.length), body: <UnreadBody unread={found.unread} /> }
          : {
              title: (
                <span className="flex items-center gap-2">
                  <ProviderMark provider={found.row.provider} />
                  <span className="min-w-0">{providerBrand(found.row.provider).name}</span>
                </span>
              ),
              body: <ProviderBody row={found.row} account={account} nowMs={nowMs} />,
            }
      }
    </DetailSheet>
  );
}
