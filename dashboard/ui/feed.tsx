/**
 * The notification feed and the audit history: what the loops raised, and
 * what operators did to them.
 *
 * Each panel polls its own route and renders whatever it gets. A route that
 * cannot be reached, or a record that cannot be read, is a sentence in the
 * panel — never an exception that takes the page down with it. A read that
 * fails after a good one keeps the last data, under a line saying why it
 * failed and when the data is from (`read-note.tsx`).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Bell, CheckCheck, History, LoaderCircle, Rocket, TriangleAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile, usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import type { Liveness, NotificationFeed, NotificationsPage, NotificationsView, NotificationView } from "../contracts";
import {
  deliveryLine,
  deliveryTone,
  ALERTS_PER_PAGE,
  alertFacet,
  alertKey,
  alertListView,
  alertMark,
  alertPageQuery,
  alertPullPage,
  alertRun,
  alertSections,
  emptyFeed,
  everyAlert,
  FEED_ONLY,
  filterAlerts,
  filterOn,
  findAlert,
  FIRST_ALERT_PAGE,
  FLAT_FIRST,
  historyNotes,
  NO_ALERT_FILTER,
  type AlertFilter,
  type AlertSection,
  markCover,
  markLabel,
  markWarning,
  moreOf,
  newestAt,
  nextAlert,
  nextUnread,
  notDelivered,
  outcomeTone,
  refusalLine,
  runOutcome,
  SECTION_FIRST,
  SOURCE_WORD,
  markAllLabel,
  markAllQuestion,
  unreadCounts,
  unreadMarks,
  updateLineOf,
  type Tone,
} from "./feed-model";
import { AnswerLine, CommandNotice, useCommand, type Command } from "./command";
import type { CommandError } from "./command-model";
import { readAnswer, settleResult } from "./form-draft-session";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import type { FilterGroup } from "./filter-sheet-model";
import { Fold } from "./fold";
import { issueHref, issueRef } from "./issue-link";
import { RELAY_QUEUED } from "./remote-model";
import { IssueLink } from "./label";
import { SkeletonRows } from "./loading";
import { FacetSelect, FilterChips, Pager, SearchBox } from "./pager";
import { dataOf } from "./full-lists-model";
import { PageProse } from "./page-frame";
import { PanelLink } from "./panel-link";
import type { Read } from "./query-reads";
import { ReadNote } from "./read-note";
import { RecordRow } from "./record-row";
import { pullTab, repositories } from "./repositories";
import { shortAge } from "./side-panel-model";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";
import { useLoopHistory, useLoopNotifications, useNotifications, useTimeFormat, useUnreadRefresh, type Polled } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const TONE_TEXT: Record<Tone, string> = {
  good: "text-status-good",
  warn: "text-status-warn",
  bad: "text-status-bad",
  info: "text-status-info",
  neutral: "text-muted-foreground",
};

const TONE_TINT: Record<Tone, string> = {
  good: "border-status-good/30 bg-status-good/10 text-status-good",
  warn: "border-status-warn/30 bg-status-warn/10 text-status-warn",
  bad: "border-status-bad/30 bg-status-bad/10 text-status-bad",
  info: "border-status-info/30 bg-status-info/10 text-status-info",
  neutral: "border-border bg-muted/40 text-muted-foreground",
};

/**
 * A named read as the panels draw it: the data to show (an error keeps the
 * last data, so a failed poll does not blank the feed), the error, if any, and
 * the read itself for `ReadNote`.
 */
function recordOf<T>({ read, refresh }: Polled<T>): { read: Read<T>; data: T | null; error: string | null; reload: () => void } {
  const data = read.state === "loading" ? null : read.data;
  return { read, data, error: read.state === "error" ? read.message : null, reload: refresh };
}

function ageOf(iso: string, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function When({ iso }: { iso: string }) {
  const tf = useTimeFormat();
  return (
    <Tip content={tf.stamp(iso)}>
      <time dateTime={iso} className="tabular-nums">
        {ageOf(iso, Date.now())}
      </time>
    </Tip>
  );
}

const Quiet = ({ children, tone = "neutral" }: { children: React.ReactNode; tone?: Tone }) => (
  <p className={cn("text-sm", TONE_TEXT[tone])}>{children}</p>
);

type ReadMarks = { loop: string; through: string }[];

/**
 * Mark alerts read, one loop at a time; answers the first failure, if any.
 * Relaying is the route's: on the remote page `send` follows a mark to the
 * machine and tells `onQueued` while it waits. A 2xx `why` is this panel's
 * own result (the mark was not taken), so it is read off the answer.
 */
async function markRead(
  marks: ReadMarks,
  command: Command,
  onQueued: () => void,
): Promise<CommandError | string | null> {
  for (const mark of marks) {
    const result = await command.send<{ why?: string | null }>(mark, { onQueued });
    // The shared settle step (#336): a cancel shows nothing, an empty answer is a failure, never a mark taken.
    const settled = settleResult(result, readAnswer<{ why?: string | null }>);
    if (settled === null) return null;
    if (!settled.ok) return settled.error;
    if (settled.answer.why) return settled.answer.why;
  }
  return null;
}

/** Sending marks and what came of it, for both buttons that mark alerts read. */
function useMarkRead(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  // In an object, so a second failure in the same words is a new answer.
  const [failed, setFailed] = useState<{ error: CommandError | string } | null>(null);
  const command = useCommand("/api/notifications/read");
  // The bottom bar's number is a read of its own.
  const recount = useUnreadRefresh();
  /** Answers with why a mark failed; null when none did. */
  const send = async (marks: ReadMarks): Promise<CommandError | string | null> => {
    setBusy(true);
    const error = await markRead(marks, command, () => setQueued(true));
    setFailed(error === null ? null : { error });
    setQueued(false);
    setBusy(false);
    onDone();
    recount();
    return error;
  };
  return { busy, queued, failed, command, send };
}

/** A mark-read button with the last failure and the queued line beside it, or above it when `wide`. */
function MarkReadRow({
  failed,
  queued,
  why = null,
  wide = false,
  children,
}: Pick<ReturnType<typeof useMarkRead>, "failed" | "queued"> & {
  /** Why the button is disabled, for a phone: a tooltip does not open to a thumb. */
  why?: string | null;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex gap-2", wide ? "min-w-0 basis-full flex-col" : "items-center")}>
      {why !== null && <p className="text-xs text-muted-foreground">{why}</p>}
      {failed !== null && (
        <AnswerLine answer={failed} className="text-xs text-status-bad">{typeof failed.error === "string" ? failed.error : <CommandNotice error={failed.error} />}</AnswerLine>
      )}
      {queued && <span className="text-xs text-muted-foreground">{RELAY_QUEUED}…</span>}
      {children}
    </div>
  );
}

/** One loop's alerts, marked read in one tap. */
function MarkReadButton({ marks, onDone }: { marks: ReadMarks; onDone: () => void }) {
  const { busy, queued, failed, command, send } = useMarkRead(onDone);
  if (marks.length === 0) return null;
  return (
    <MarkReadRow failed={failed} queued={queued}>
      <DisabledTip why={command.why} disabled={busy || command.disabled}>
        <Button variant="outline" size="sm" disabled={busy || command.disabled} onClick={() => void send(marks)}>
          {busy ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
          Mark read
        </Button>
      </DisabledTip>
    </MarkReadRow>
  );
}

/** Every loop's alerts, marked read after a confirmation: one tap would clear alerts nobody has seen, for good. */
function MarkAllReadButton({
  feeds,
  onDone,
  wide = false,
}: {
  feeds: NotificationFeed[];
  onDone: () => void;
  /** As wide as the page and as high as a thumb needs, for a phone. */
  wide?: boolean;
}) {
  const { busy, queued, failed, command, send } = useMarkRead(onDone);
  const [open, setOpen] = useState(false);
  // Taken at the first tap: the feed polls under the dialog, and an alert the
  // reader was not told about must stay unread. Kept after a close, so the
  // words do not go blank while the dialog animates out.
  const [asked, setAsked] = useState<{ marks: ReadMarks; title: string; description: string } | null>(null);
  const marks = unreadMarks(feeds);
  const counts = unreadCounts(feeds);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setAsked({ marks, ...markAllQuestion(counts) });
        setOpen(next);
      }}
    >
      {/* Only the button goes when nothing is unread: a poll must not take an open dialog with it. */}
      {marks.length > 0 && (
        <MarkReadRow failed={failed} queued={queued} why={wide ? command.why : null} wide={wide}>
          <DisabledTip why={wide ? null : command.why} disabled={busy || command.disabled}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm" className={wide ? "h-11 w-full" : undefined} disabled={busy || command.disabled}>
                {busy ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
                {markAllLabel(counts.total)}
              </Button>
            </DialogTrigger>
          </DisabledTip>
        </MarkReadRow>
      )}
      {asked !== null && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{asked.title}</DialogTitle>
            <DialogDescription>{asked.description}</DialogDescription>
          </DialogHeader>
          {wide && command.why !== null && <p className="text-xs text-muted-foreground">{command.why}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <DisabledTip why={wide ? null : command.why} disabled={command.disabled} className="max-sm:w-full">
              <Button
                className="max-sm:w-full"
                disabled={command.disabled}
                onClick={() => {
                  // Still on screen while it animates out: a second tap, or one after Cancel, sends nothing.
                  if (!open) return;
                  setOpen(false);
                  void send(asked.marks);
                }}
              >
                Mark all read
              </Button>
            </DisabledTip>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** Whether the body says more than the subject does. */
const hasBody = ({ subject, body }: NotificationView): boolean => body !== "" && body !== subject;

/** An alert on a wider screen; a phone draws `AlertRecord`. */
function AlertRow({
  alert,
  repoUrl,
  onLoop,
}: {
  alert: NotificationView;
  repoUrl: string | null;
  /** Set on the overview, where the loop that raised it is named and links to its page. */
  onLoop?: (loop: string) => void;
}) {
  return (
    <li className="space-y-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span
          aria-label={alert.read ? "read" : "unread"}
          className={cn("size-2 shrink-0 rounded-full", alert.read ? "bg-transparent" : "bg-status-info")}
        />
        <Badge variant="outline" className={cn("font-mono text-[11px]", TONE_TINT[alert.priority === "high" ? "warn" : "neutral"])}>
          {alert.kind}
        </Badge>
        {onLoop !== undefined && (
          <Button
            type="button"
            variant="link"
            className="h-auto border-0 p-0 text-sm font-medium tracking-normal text-current no-underline normal-case hover:underline"
            onClick={() => onLoop(alert.loop)}
          >
            {alert.loop}
          </Button>
        )}
        <span data-alert-subject className={cn("min-w-0 flex-1 break-words", alert.read ? "text-muted-foreground" : "font-medium")}>
          {alert.subject}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {alert.ticket !== null && <IssueLink repoUrl={repoUrl} issue={alert.ticket} />}
          <span>{alert.iteration === null ? "no iteration" : `iteration ${alert.iteration}`}</span>
          <When iso={alert.at} />
        </span>
      </div>
      {hasBody(alert) && <p className="line-clamp-3 pl-4 text-xs break-words whitespace-pre-wrap text-muted-foreground">{alert.body}</p>}
      <div className="flex flex-wrap gap-1.5 pl-4">
        {alert.unsent !== null ? (
          <Badge variant="outline" className={cn("h-auto max-w-full text-[11px] font-normal whitespace-normal", TONE_TINT.warn)}>
            Sent nowhere else: {alert.unsent}
          </Badge>
        ) : alert.deliveries.length === 0 ? (
          <span className="text-[11px] text-muted-foreground">{FEED_ONLY}</span>
        ) : (
          alert.deliveries.map((delivery) => (
            <Badge
              key={`${delivery.channel}:${delivery.name}`}
              variant="outline"
              className={cn("h-auto max-w-full text-[11px] font-normal whitespace-normal", TONE_TINT[deliveryTone(delivery)])}
            >
              {deliveryLine(delivery)}
            </Badge>
          ))
        )}
      </div>
    </li>
  );
}

/** An alert as a phone's row: what it is and from when. The sheet it opens has the rest. */
function AlertRecord({ alert, sheet, showLoop = false }: { alert: NotificationView; sheet: DetailSheetControl; showLoop?: boolean }) {
  return (
    <li>
      <RecordRow
        // The overview's rows reach the edge of the screen; a loop's own stand under a fold's title.
        className={showLoop ? "px-4" : undefined}
        title={alert.subject}
        strong={!alert.read}
        firstGives={showLoop}
        facts={[
          showLoop && alert.loop,
          alert.ticket !== null && issueRef(alert.ticket),
          shortAge(alert.at, Date.now()),
          notDelivered(alert) && <span className="text-status-bad">not delivered</span>,
        ]}
        leading={
          <span className="flex size-4 items-center justify-center">
            {alert.priority === "high" ? (
              <TriangleAlert aria-hidden className={cn("size-4", alert.read ? "text-muted-foreground" : "text-status-warn")} />
            ) : (
              <span aria-hidden className={cn("size-2 rounded-full", alert.read ? "bg-muted-foreground/50" : "bg-status-info")} />
            )}
            <span className="sr-only">{alertMark(alert)}</span>
          </span>
        }
        {...sheet.row(alertKey(alert))}
      />
    </li>
  );
}

/** Where an alert went besides the feed, a line for each. */
function SentTo({ alert }: { alert: NotificationView }) {
  if (alert.unsent !== null) return <span className={TONE_TEXT.warn}>Sent nowhere else: {alert.unsent}</span>;
  if (alert.deliveries.length === 0) return <span className={TONE_TEXT.neutral}>{FEED_ONLY}</span>;
  return alert.deliveries.map((delivery) => (
    <span key={`${delivery.channel}:${delivery.name}`} className={cn("block", TONE_TEXT[deliveryTone(delivery)])}>
      {deliveryLine(delivery)}
    </span>
  ));
}

/** What can be opened from an alert, the first as the main button; null when there is nothing. */
function alertFoot(alert: NotificationView, repoUrl: string | null, onLoop?: () => void): ReactNode {
  const pull = alertPullPage(alert, repoUrl, repositories());
  const ticketUrl = alert.ticket === null ? null : issueHref(repoUrl, alert.ticket);
  const actions: ((variant: "default" | "outline") => ReactNode)[] = [];
  if (pull !== null) {
    actions.push((variant) => (
      <Button key="pull" asChild variant={variant}>
        <PanelLink href={pull.href} tab={pullTab(pull.pull, pull.repo)}>
          Open PR #{pull.pull}
        </PanelLink>
      </Button>
    ));
  }
  if (alert.ticket !== null && ticketUrl !== null) {
    const ticket = alert.ticket;
    actions.push((variant) => (
      <Button key="ticket" asChild variant={variant}>
        <PanelLink href={ticketUrl} tab={{ kind: "ticket", number: ticket }}>
          Open {issueRef(ticket)}
        </PanelLink>
      </Button>
    ));
  }
  if (onLoop !== undefined) {
    actions.push((variant) => (
      <Button key="loop" type="button" variant={variant} className="max-w-full" onClick={onLoop}>
        <span className="truncate">Open {alert.loop}</span>
      </Button>
    ));
  }
  return actions.length === 0 ? null : actions.map((draw, index) => draw(index === 0 ? "default" : "outline"));
}

/** The list a sheet was opened from: its keys as they were then, since a mark moves alerts out of it. */
type OpenedRun = readonly string[] | null;

/** `sheet` whose rows also say which list, `alerts`, they were tapped in. */
const openedFrom = (sheet: DetailSheetControl, alerts: readonly NotificationView[], onRun: (run: OpenedRun) => void): DetailSheetControl => ({
  ...sheet,
  row: (record) => {
    const row = sheet.row(record);
    return {
      ...row,
      onOpen: () => {
        onRun(alerts.map(alertKey));
        row.onOpen();
      },
    };
  },
});

/**
 * The sheet a phone's row opens: the whole alert, what it is about a tap away,
 * and the way through the rest of its list. Opening an alert never marks it
 * read, nor does Next. A mark that is taken goes on to the next unread alert of
 * the list, and closes the sheet when none is left after it.
 */
function AlertSheet({
  sheet,
  alerts,
  run: opened,
  filter,
  onMarked,
  find,
  error,
  repoUrlOf,
  onLoop,
}: {
  sheet: DetailSheetControl;
  /** Every alert the page holds, newest first. */
  alerts: readonly NotificationView[];
  run: OpenedRun;
  filter: AlertFilter;
  /** After a mark, taken or not: reads the feed again. */
  onMarked: () => void;
  /** Why the feed could not be read: a reload can open the sheet before any read, and it covers the page's own line. */
  error: string | null;
  find: (record: string) => NotificationView | null | undefined;
  repoUrlOf: (alert: NotificationView) => string | null;
  /** Set on the overview, where the loop is named and its page can be opened. */
  onLoop?: (alert: NotificationView) => void;
}) {
  const tf = useTimeFormat();
  // Here and not in the foot, which is drawn anew for each alert.
  const { busy, queued, command, send } = useMarkRead(onMarked);
  /** The last failure of each alert's mark, by its key: still there when the alert is opened again, and never under another. */
  const [failures, setFailures] = useState<Readonly<Record<string, { error: CommandError | string } | null>>>({});
  /** The alert last marked, which the wait belongs to. */
  const [about, setAbout] = useState<string | null>(null);
  /** What was marked here: the feed can still call it unread when the sheet moves on. */
  const taken = useRef<ReadMarks>([]);
  // The alerts as they are once a mark is answered, not as they were at the tap.
  const latest = useRef(alerts);
  useEffect(() => {
    latest.current = alerts;
  });
  const mark = async (alert: NotificationView, run: readonly string[]) => {
    const key = alertKey(alert);
    const made = { loop: alert.loop, through: alert.at };
    setAbout(key);
    setFailures((last) => ({ ...last, [key]: null }));
    const error = await send([made]);
    if (error !== null) return setFailures((last) => ({ ...last, [key]: { error } }));
    taken.current.push(made);
    // Closed meanwhile, or on another alert: the reader has moved on by themselves.
    if (!sheet.isOn(key)) return;
    const next = nextUnread(key, run, latest.current, taken.current);
    if (next === null) sheet.close();
    else sheet.open(alertKey(next));
  };
  const markFoot = (alert: NotificationView): ReactNode => {
    const key = alertKey(alert);
    const run = alertRun(key, opened, alerts, filter);
    const next = nextAlert(key, run, alerts);
    const cover = markCover(alert, alerts);
    const mine = about === key;
    const why = busy && !mine ? "The mark before this one is still on its way." : command.why;
    const warning = alert.read ? null : markWarning(cover);
    return (
      <MarkReadRow failed={alert.read ? null : (failures[key] ?? null)} queued={mine && queued} why={alert.read ? null : why} wide>
        {next === null && <p className="text-xs text-muted-foreground">This is the last alert here.</p>}
        {warning !== null && <p className="text-xs text-status-warn">{warning}</p>}
        <div className="flex gap-2">
          {!alert.read && (
            <Button
              type="button"
              variant="outline"
              // A long loop's name goes on a second line: the button has to say all it covers.
              className="h-auto min-w-0 flex-1 py-2 whitespace-normal [overflow-wrap:anywhere]"
              disabled={busy || command.disabled}
              onClick={() => void mark(alert, run)}
            >
              {busy && mine && <LoaderCircle className="animate-spin" />}
              {markLabel(cover.older, onLoop === undefined ? null : alert.loop)}
            </Button>
          )}
          {/* Not while this alert's mark is on its way: a failure would then be told to nobody. */}
          <Button type="button" variant="outline" className={cn("h-auto", alert.read && "flex-1")} disabled={next === null || (busy && mine)} onClick={() => next !== null && sheet.open(alertKey(next))}>
            Next
          </Button>
        </div>
      </MarkReadRow>
    );
  };
  const detail = (alert: NotificationView): SheetRecord => {
    const age = shortAge(alert.at, Date.now());
    return {
      title: alert.subject,
      body: (
        <div className="space-y-4">
          <DetailFields
            fields={[
              ...(onLoop === undefined ? [] : [{ label: "Loop", value: alert.loop }]),
              { label: "Kind", value: alert.kind },
              { label: "Priority", value: alert.priority },
              ...(alert.ticket === null ? [] : [{ label: "Ticket", value: issueRef(alert.ticket) }]),
              { label: "Iteration", value: alert.iteration ?? "none" },
              { label: "Raised", value: [tf.stamp(alert.at), age === "now" ? "just now" : age && `${age} ago`].filter(Boolean).join(", ") },
            ]}
          />
          {hasBody(alert) && <p className="text-sm leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">{alert.body}</p>}
          <DetailFields fields={[{ label: "Sent to", value: <SentTo alert={alert} /> }]} />
        </div>
      ),
      foot: (
        <>
          {alertFoot(alert, repoUrlOf(alert), onLoop && (() => onLoop(alert)))}
          {markFoot(alert)}
        </>
      ),
    };
  };
  return (
    <DetailSheet sheet={sheet} find={find} texts={error === null ? undefined : { loading: `The feed could not be loaded: ${error}` }}>
      {detail}
    </DetailSheet>
  );
}

/**
 * A feed with its filter bar and pager: unread or all, by loop (on the
 * overview), by kind, and by text. Its filter and page are the caller's, so
 * the overview can ask the server for them; `server` is the server's page,
 * when it sent one.
 */
function AlertList({
  alerts,
  showLoop,
  row,
  filter,
  onFilter,
  at,
  onAt,
  server = null,
}: {
  alerts: NotificationView[];
  showLoop: boolean;
  row: (alert: NotificationView) => ReactNode;
  filter: AlertFilter;
  onFilter: (filter: AlertFilter) => void;
  at: number;
  onAt: (page: number) => void;
  server?: NotificationsPage | null;
}) {
  const view = alertListView(alerts, filter, at, server);
  // A new filter starts from the first page: the reader is looking for something else now.
  const change = (next: Partial<AlertFilter>) => {
    onFilter({ ...filter, ...next });
    onAt(0);
  };
  const controls = view.all > ALERTS_PER_PAGE || view.unread > 0 || view.narrowed;
  return (
    <div className="space-y-3">
      {controls && (
        <div className="flex flex-wrap items-center gap-2">
          <FilterChips
            label="Read state"
            value={filter.unreadOnly ? "unread" : "all"}
            onChange={(value) => change({ unreadOnly: value === "unread" })}
            options={[
              { value: "all", label: "All", count: view.all },
              { value: "unread", label: "Unread", count: view.unread },
            ]}
          />
          {showLoop && view.loops.length > 1 && (
            <FacetSelect label="Loop" every="All loops" value={filter.loop} options={view.loops} onChange={(loop) => change({ loop })} />
          )}
          {view.kinds.length > 1 && (
            <FacetSelect label="Kind" every="All kinds" value={filter.kind} options={view.kinds} onChange={(kind) => change({ kind })} />
          )}
          <SearchBox value={filter.query} onChange={(query) => change({ query })} placeholder="Subject, body or #ticket" label="Search alerts" />
          {view.narrowed && (
            <button
              type="button"
              className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:min-h-8"
              onClick={() => change(NO_ALERT_FILTER)}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {view.page.rows.length === 0 ? (
        <Quiet>No alert matches.</Quiet>
      ) : (
        <ul className="divide-y">{view.page.rows.map(row)}</ul>
      )}
      <Pager page={view.page} onPage={onAt} noun="alerts" />
    </div>
  );
}

/** The read state as a group of the filter sheet. */
const readGroup = (alerts: readonly NotificationView[], filter: AlertFilter, onUnread: (unreadOnly: boolean) => void): FilterGroup => ({
  id: "read",
  label: "Read state",
  kind: "one",
  rest: EVERY,
  value: filter.unreadOnly ? "unread" : EVERY,
  choices: [
    { value: EVERY, label: "All", count: alerts.length },
    { value: "unread", label: "Unread", count: alerts.filter((alert) => !alert.read).length },
  ],
  onChange: (value) => onUnread(value === "unread"),
});

/** One loop's feed, on its page. */
export function NotificationsPanel({ loop, repoUrl }: { loop: string; repoUrl: string | null }) {
  const { read, data, error, reload } = recordOf(useLoopNotifications(loop));
  const [filter, setFilter] = useState<AlertFilter>(NO_ALERT_FILTER);
  const [at, setAt] = useState(0);
  const phone = useIsMobile();
  const sheet = useDetailSheet("loop-alerts");
  const [run, setRun] = useState<OpenedRun>(null);
  // The whole list the filter leaves, not only its page: Next goes past the pager.
  const matching = filterAlerts(data?.notifications ?? [], filter);
  const through = data === null ? null : newestAt(data.notifications.filter((alert) => !alert.read));
  const marks = data !== null && through !== null && data.unread > 0 ? [{ loop, through }] : [];
  const unread =
    data === null ? (
      error === null ? (
        <SkeletonRows count={3} />
      ) : (
        <Quiet tone="warn">The feed could not be loaded: {error}</Quiet>
      )
    ) : data.notifications.length === 0 ? (
      <Quiet tone={emptyFeed(data.problem).tone}>{emptyFeed(data.problem).text}</Quiet>
    ) : null;
  // Outside the list, which a filter can empty under an open sheet.
  const opened = (
    <AlertSheet
      sheet={sheet}
      alerts={data?.notifications ?? []}
      // After a reload no row was tapped: this page is one list, without the sections the sheet would fall back to.
      run={sheet.record !== null && run?.includes(sheet.record) ? run : matching.map(alertKey)}
      filter={filter}
      onMarked={reload}
      error={error}
      find={(record) => (data === null ? undefined : findAlert(record, [data], []))}
      repoUrlOf={() => repoUrl}
    />
  );

  if (phone) {
    return (
      <div className="space-y-2">
        <div className="space-y-2 px-3 empty:hidden">
          <ReadNote read={read} />
          {unread}
        </div>
        {data !== null && unread === null && (
          <LoopAlerts alerts={data.notifications} matching={matching} filter={filter} onFilter={setFilter} sheet={sheet} onRun={setRun} />
        )}
        <div className="px-3 empty:hidden">
          <MarkReadButton marks={marks} onDone={reload} />
        </div>
        {opened}
      </div>
    );
  }
  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Bell className="size-4" />
          Notifications
          {data !== null && data.unread > 0 && (
            <Badge variant="outline" className={TONE_TINT.info}>
              {data.unread} unread
            </Badge>
          )}
        </CardTitle>
        <CardDescription className="text-xs">Every alert this loop raised, and whether each plugin and the ticket got it.</CardDescription>
        <CardAction>
          <MarkReadButton marks={marks} onDone={reload} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3 px-5">
        <ReadNote read={read} />
        {data === null || unread !== null ? (
          unread
        ) : (
          <AlertList
            alerts={data.notifications}
            filter={filter}
            onFilter={setFilter}
            at={at}
            onAt={setAt}
            showLoop={false}
            row={(alert) => <AlertRow key={alert.id} alert={alert} repoUrl={repoUrl} />}
          />
        )}
      </CardContent>
      {opened}
    </Card>
  );
}

/** Alerts a loop's own section shows before "Show all". */
const LOOP_FIRST = 5;

/** One loop's alerts on a phone: a search, the other filters in their sheet, and the rows. */
function LoopAlerts({
  alerts,
  matching,
  filter,
  onFilter,
  sheet,
  onRun,
}: {
  alerts: readonly NotificationView[];
  matching: readonly NotificationView[];
  filter: AlertFilter;
  onFilter: (filter: AlertFilter) => void;
  sheet: DetailSheetControl;
  onRun: (run: OpenedRun) => void;
}) {
  const [shown, setShown] = useState(LOOP_FIRST);
  // Another filter is another list: it opens with its first rows.
  const change = (next: Partial<AlertFilter>) => {
    setShown(LOOP_FIRST);
    onFilter({ ...filter, ...next });
  };
  const filtered = filterOn(filter);
  return (
    <>
      {/* Kept while a filter is on, so a refresh that shrinks the list never hides the way to clear it. */}
      {(alerts.length > LOOP_FIRST || filtered || alerts.some((alert) => !alert.read)) && (
        <div className="space-y-1 px-3">
          <div className="flex items-center gap-2">
            <SearchBox value={filter.query} onChange={(query) => change({ query })} placeholder="Search alerts" label="Search alerts" className="min-w-0 flex-1 [&_input]:h-11" />
            <FilterSheet
              id="loop-alerts-filters"
              groups={[
                readGroup(alerts, filter, (unreadOnly) => change({ unreadOnly })),
                facetGroup("kind", { label: "Kind", every: "All kinds" }, alerts, filter.kind, (kind) => change({ kind })),
              ]}
              count={matching.length}
              onClear={() => change(NO_ALERT_FILTER)}
              texts={{ clear: "Clear filters" }}
              className="shrink-0"
            />
          </div>
          {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
          <p role="status" className="text-xs text-muted-foreground tabular-nums empty:hidden">
            {filtered && (matching.length === 0 ? "No alert matches." : `${matching.length} of ${alerts.length} alerts`)}
          </p>
        </div>
      )}
      <AlertRecords alerts={matching} shown={shown} onShown={setShown} sheet={sheet} onRun={onRun} showLoop={false} />
    </>
  );
}

/** How many rows each of the phone's lists draws: its sections, and the flat one a filter leaves. */
type ShownRows = Record<AlertSection["id"] | "flat", number>;

const FIRST_ROWS: ShownRows = { high: SECTION_FIRST, other: SECTION_FIRST, read: SECTION_FIRST, flat: FLAT_FIRST };

/**
 * The first `shown` alerts as a phone's rows, and the button that draws more.
 * Not a `RecordList`: that one keeps to itself how much it shows, and Back from
 * a loop's page has to find the list as long as it was.
 */
function AlertRecords({
  alerts,
  shown,
  onShown,
  sheet,
  onRun,
  showLoop = true,
}: {
  alerts: readonly NotificationView[];
  shown: number;
  onShown: (shown: number) => void;
  sheet: DetailSheetControl;
  /** Told the whole list, also what "Show all" still hides, when one of its rows is opened. */
  onRun: (run: OpenedRun) => void;
  showLoop?: boolean;
}) {
  const rows = openedFrom(sheet, alerts, onRun);
  const list = useRef<HTMLUListElement>(null);
  const more = moreOf(alerts.length, shown);
  const showMore = (next: number) => {
    // Drawn at once, so there is a new row to focus: the button may be gone, and the focus with it.
    flushSync(() => onShown(next));
    list.current?.children[shown]?.querySelector("button")?.focus({ preventScroll: true });
  };
  return (
    <>
      <ul ref={list} className="divide-y">
        {alerts.slice(0, shown).map((alert) => (
          <AlertRecord key={alertKey(alert)} alert={alert} sheet={rows} showLoop={showLoop} />
        ))}
      </ul>
      {more !== null && (
        <Button type="button" variant="link" className="h-11 w-full" onClick={() => showMore(more.next)}>
          {more.label}
        </Button>
      )}
    </>
  );
}

/** The choice of a filter group that hides nothing. */
const EVERY = "all";
/** Before each loop's or kind's name, so one called "all" is not taken for `EVERY`. */
const NAMED = "is:";

/** The loops or the kinds as a group of the filter sheet, each with its count over every alert. */
function facetGroup(
  field: "loop" | "kind",
  words: { label: string; every: string },
  alerts: readonly NotificationView[],
  chosen: string | null,
  onChoose: (value: string | null) => void,
): FilterGroup {
  const facets = alertFacet(alerts, field);
  // Its last alert can leave the feed while it is chosen: it still filters, so it stays, under its own name.
  if (chosen !== null && !facets.some(({ value }) => value === chosen)) facets.push({ value: chosen, count: 0 });
  return {
    id: field,
    label: words.label,
    kind: "one",
    rest: EVERY,
    value: chosen === null ? EVERY : NAMED + chosen,
    choices: [
      { value: EVERY, label: words.every, count: alerts.length },
      ...facets.map(({ value, count }) => ({ value: NAMED + value, label: value, count })),
    ],
    onChange: (value) => onChoose(value === EVERY ? null : value.slice(NAMED.length)),
  };
}

/** Every loop's alerts on a phone: in sections, the most pressing first, or as one list under a filter. */
function PhoneAlerts({
  project,
  data,
  alerts,
  error,
  reload,
  note,
  filter,
  onFilter,
  shown,
  onShown,
  sheet,
  onRun,
}: {
  project: string;
  data: NotificationsView | null;
  /** Every loop's whole feed, newest first, not the server's page: a filter then needs no read. */
  alerts: readonly NotificationView[];
  error: string | null;
  reload: () => void;
  /** The line over data that is old. */
  note: ReactNode;
  filter: AlertFilter;
  onFilter: (filter: AlertFilter) => void;
  shown: ShownRows;
  onShown: (list: keyof ShownRows, rows: number) => void;
  sheet: DetailSheetControl;
  onRun: (run: OpenedRun) => void;
}) {
  const controls = useRef<HTMLDivElement>(null);
  const loading = data === null && error === null;
  const filtered = alerts.length > 0 && filterOn(filter);
  const matching = filterAlerts(alerts, filter);
  const sections = filtered ? [] : alertSections(alerts, Date.now());
  const change = (next: Partial<AlertFilter>) => onFilter({ ...filter, ...next });
  const clear = () => onFilter(NO_ALERT_FILTER);
  const groups: FilterGroup[] = [
    readGroup(alerts, filter, (unreadOnly) => change({ unreadOnly })),
    facetGroup("loop", { label: "Loop", every: "All loops" }, alerts, filter.loop, (loop) => change({ loop })),
    facetGroup("kind", { label: "Kind", every: "All kinds" }, alerts, filter.kind, (kind) => change({ kind })),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PageProse text="The newest alerts across every loop." />
      {note}
      {/* The same row before and after the read, so the search keeps its focus and its text. */}
      {(loading || alerts.length > 0) && (
        <div ref={controls} className="flex items-center gap-2">
          <SearchBox
            value={filter.query}
            onChange={(query) => change({ query })}
            placeholder="Search alerts"
            label="Search alerts"
            className="min-w-0 flex-1 [&_input]:h-11"
          />
          {loading ? (
            <Skeleton className="h-11 w-20 shrink-0" />
          ) : (
            <FilterSheet id="alerts-filters" groups={groups} count={matching.length} onClear={clear} texts={{ clear: "Clear filters" }} />
          )}
        </div>
      )}
      {alerts.length > 0 && (
        <div className={cn("flex items-center justify-between gap-2", !filtered && "sr-only")}>
          {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
          <p role="status" className="min-w-0 text-sm text-muted-foreground tabular-nums">
            {filtered && `${matching.length} of ${alerts.length} ${alerts.length === 1 ? "alert" : "alerts"}`}
          </p>
          {filtered && (
            <Button
              type="button"
              variant="ghost"
              className="-mr-2.5 h-11"
              onClick={() => {
                clear();
                // This button goes with the filter. Not to the search box: that would open the keyboard.
                controls.current?.querySelector<HTMLElement>('[data-slot="filter-button"]')?.focus({ preventScroll: true });
              }}
            >
              Clear
            </Button>
          )}
        </div>
      )}
      {loading ? (
        <div data-page-bleed>
          {/* The first and last row get back the padding a list inside a card does without. */}
          <SkeletonRows count={6} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
        </div>
      ) : data === null ? (
        <>
          <Quiet tone="warn">The feed could not be loaded: {error}</Quiet>
          <Button type="button" variant="outline" className="h-11 w-full" onClick={reload}>
            Try again
          </Button>
        </>
      ) : alerts.length === 0 ? (
        <Quiet>No loop has raised an alert yet.</Quiet>
      ) : filtered ? (
        matching.length === 0 ? (
          <Quiet>No alert matches.</Quiet>
        ) : (
          <div data-page-bleed>
            <AlertRecords alerts={matching} shown={shown.flat} onShown={(rows) => onShown("flat", rows)} sheet={sheet} onRun={onRun} />
          </div>
        )
      ) : (
        <>
          {sections[0]?.id === "read" && <Quiet>All alerts are read.</Quiet>}
          {/* A header's text starts where a row's does. */}
          <div data-page-bleed className="divide-y [&_[data-slot=collapsible-trigger]]:px-4">
            {sections.map(({ id, title, alerts: held, summary, startsOpen }) => (
              <Fold
                key={id}
                memory={`${project}-alerts-${id}`}
                title={title}
                count={held.length}
                summary={summary}
                startsOpen={startsOpen}
                // A new urgent alert opens the section again, also after the operator closed it over the ones they had seen.
                needs={id === "high" ? held.map(alertKey) : undefined}
              >
                <AlertRecords alerts={held} shown={shown[id]} onShown={(rows) => onShown(id, rows)} sheet={sheet} onRun={onRun} />
              </Fold>
            ))}
          </div>
        </>
      )}
      {/* It marks every alert, not only those a filter leaves. Hidden and not gone, so a mark in flight keeps its answer. */}
      <div hidden={filtered} className="empty:hidden">
        <MarkAllReadButton feeds={data?.loops ?? []} onDone={reload} wide />
      </div>
      <UnreadableFeeds data={data} />
    </div>
  );
}

/** A line for each loop whose feed could not be read. */
function UnreadableFeeds({ data }: { data: NotificationsView | null }) {
  const unreadable = data?.loops.filter((feed) => feed.problem?.kind === "unreadable") ?? [];
  return unreadable.map((feed) => (
    <Quiet key={feed.loop} tone="warn">
      {feed.loop}: {emptyFeed(feed.problem).text}
    </Quiet>
  ));
}

/**
 * The list an alert's sheet was left from for its loop's page. Back lands on
 * the entry with the sheet still open, but the overview is mounted anew, and
 * the reader would close the sheet on an unfiltered first page.
 */
let leftFrom: { record: string; filter: AlertFilter; at: number; shown: ShownRows; run: OpenedRun } | null = null;

/** Every loop's newest alerts, on the overview. */
export function NotificationsOverview({
  project,
  repoUrls,
  navigate,
}: {
  project: string;
  repoUrls: Record<string, string | null>;
  navigate: (path: string) => void;
}) {
  const phone = usePhone();
  const sheet = useDetailSheet("alerts");
  // Only for the sheet it was left from: a fresh visit starts unfiltered, on page one.
  const [start] = useState(() => (sheet.isOpen && sheet.record === leftFrom?.record ? leftFrom : null));
  const [filter, setFilter] = useState<AlertFilter>(start?.filter ?? NO_ALERT_FILTER);
  const [at, setAt] = useState(start?.at ?? 0);
  const [shown, setShown] = useState<ShownRows>(start?.shown ?? FIRST_ROWS);
  const [run, setRun] = useState<OpenedRun>(start?.run ?? null);
  const openLoop = (loop: string) => navigate(`/loops/${encodeURIComponent(loop)}`);
  // A phone filters the whole feeds itself, so it stays on the one page the live stream refreshes.
  const { read, data: fresh, error, reload } = recordOf(useNotifications(phone ? FIRST_ALERT_PAGE : alertPageQuery(filter, at)));
  // A new filter or page is a new URL, which starts out loading: keep drawing
  // the last answer until it lands, so the list does not blink back to placeholders.
  // The whole read, not only its data, so its stale line stays with it.
  const last = useRef<Read<NotificationsView> | null>(null);
  if (fresh !== null) last.current = read;
  const data = last.current === null ? null : dataOf(last.current);
  const note = <ReadNote read={read} last={last.current} />;
  // The loops' whole feeds, not the server's page: a mark reaches past it.
  const alerts = useMemo(() => everyAlert(data?.loops ?? []), [data]);

  return (
    <>
      {phone ? (
        <PhoneAlerts
          project={project}
          data={data}
          alerts={alerts}
          error={error}
          reload={reload}
          note={note}
          filter={filter}
          onFilter={(next) => {
            setFilter(next);
            // Another list now: from its start, here and on the wide page a turned phone may show.
            setAt(0);
            setShown((rows) => ({ ...rows, flat: FLAT_FIRST }));
          }}
          shown={shown}
          onShown={(list, rows) => setShown((now) => ({ ...now, [list]: rows }))}
          sheet={sheet}
          onRun={setRun}
        />
      ) : (
        <Card className="gap-4 py-5 shadow-none">
          <CardHeader className="px-5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Bell className="size-4" />
              Notifications
              {data !== null && data.unread > 0 && (
                <Badge variant="outline" className={TONE_TINT.info}>
                  {data.unread} unread
                </Badge>
              )}
            </CardTitle>
            <CardDescription className="text-xs">
              <PageProse text="The newest alerts across every loop." />
            </CardDescription>
            <CardAction>
              <MarkAllReadButton feeds={data?.loops ?? []} onDone={reload} />
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-3 px-5">
            {note}
            {data === null ? (
              error === null ? (
                <SkeletonRows count={3} />
              ) : (
                <Quiet tone="warn">The feed could not be loaded: {error}</Quiet>
              )
            ) : (data.page?.all ?? data.recent.length) === 0 ? (
              <Quiet>No loop has raised an alert yet.</Quiet>
            ) : (
              <AlertList
                alerts={data.recent}
                server={data.page ?? null}
                filter={filter}
                onFilter={setFilter}
                at={at}
                onAt={setAt}
                showLoop
                row={(alert) => <AlertRow key={alertKey(alert)} alert={alert} repoUrl={repoUrls[alert.loop] ?? null} onLoop={openLoop} />}
              />
            )}
            <UnreadableFeeds data={data} />
          </CardContent>
        </Card>
      )}
      {/* Outside both views and their lists, which a filter can empty or a turned phone swap under an open sheet. */}
      <AlertSheet
        sheet={sheet}
        alerts={alerts}
        run={run}
        filter={filter}
        onMarked={reload}
        error={error}
        find={(record) => (data === null ? undefined : findAlert(record, data.loops, data.recent))}
        repoUrlOf={(alert) => repoUrls[alert.loop] ?? null}
        onLoop={(alert) => {
          leftFrom = { record: alertKey(alert), filter, at, shown, run };
          openLoop(alert.loop);
        }}
      />
    </>
  );
}

/** One loop's runs: which harness version each was on, how it ended, and why. */
export function RunHistory({ loop, supervisor }: { loop: string; supervisor: Liveness }) {
  const { read, data, error } = recordOf(useLoopHistory(loop));
  // A host whose dashboard is older than the run log sends none.
  const runs = data?.runs;

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Rocket className="size-4" />
          Runs
        </CardTitle>
        <CardDescription className="text-xs">Each start of this loop, newest first, with the harness version it ran.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 px-5">
        <ReadNote read={read} />
        {data === null ? (
          error === null ? (
            <SkeletonRows count={3} />
          ) : (
            <Quiet tone="warn">The runs could not be loaded: {error}</Quiet>
          )
        ) : runs === undefined || runs.problem?.kind === "missing" || (runs.problem === null && runs.runs.length === 0) ? (
          <Quiet>No run has been recorded yet. The next start of this loop is the first.</Quiet>
        ) : runs.problem !== null ? (
          <Quiet tone={runs.problem.kind === "unreadable" ? "warn" : "neutral"}>{runs.problem.detail}</Quiet>
        ) : (
          <ol className="divide-y">
            {runs.runs.map((run) => {
              const outcome = runOutcome(run, supervisor);
              const update = updateLineOf(run);
              return (
                <li key={run.run} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <Badge variant="outline" className="font-mono text-[11px] font-normal">
                      {run.harness?.version ?? "no version"}
                    </Badge>
                    <span className={cn("text-xs font-medium", TONE_TEXT[outcome.tone])}>{outcome.word}</span>
                    {run.iterations !== null && (
                      <span className="text-xs text-muted-foreground">
                        {run.iterations} {run.iterations === 1 ? "iteration" : "iterations"}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                      <span>started</span>
                      <When iso={run.startedAt} />
                      {run.endedAt !== null && (
                        <>
                          <span>· ended</span>
                          <When iso={run.endedAt} />
                        </>
                      )}
                    </span>
                  </div>
                  {run.why !== null && <p className="text-xs break-words text-muted-foreground">{run.why}</p>}
                  {update !== null && <p className={cn("text-xs break-words", TONE_TEXT[update.tone])}>{update.text}</p>}
                  <p className="font-mono text-[11px] break-all text-muted-foreground">{run.run}</p>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

/** What operators did to one loop, and what came of it. */
export function AuditHistory({ loop }: { loop: string }) {
  const { read, data, error } = recordOf(useLoopHistory(loop));
  const notes = data === null ? null : historyNotes(data);

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="flex items-center gap-2 text-sm">
          <History className="size-4" />
          History
        </CardTitle>
        <CardDescription className="text-xs">Commands, Stop now signals and plugin repairs, newest first, with what each came to.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 px-5">
        <ReadNote read={read} />
        {data === null || notes === null ? (
          error === null ? (
            <SkeletonRows count={3} />
          ) : (
            <Quiet tone="warn">The history could not be loaded: {error}</Quiet>
          )
        ) : data.entries.length === 0 ? (
          <Quiet>{notes.empty}</Quiet>
        ) : (
          <ol className="divide-y">
            {data.entries.map((entry) => {
              const why = refusalLine(entry);
              return (
                <li key={`${entry.source}:${entry.id}`} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <Badge variant="outline" className="text-[11px] font-normal text-muted-foreground">
                      {SOURCE_WORD[entry.source]}
                    </Badge>
                    <span className="font-mono text-xs">{entry.action}</span>
                    <span className={cn("text-xs font-medium", TONE_TEXT[outcomeTone(entry.outcome)])}>{entry.outcome}</span>
                    {why !== null && <span className="text-xs text-status-bad">({why})</span>}
                    {entry.issue !== null && <span className="text-xs text-muted-foreground">#{entry.issue}</span>}
                    <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                      {entry.via !== null && <span>via {entry.via}</span>}
                      <When iso={entry.at} />
                    </span>
                  </div>
                  {entry.reason !== null && (
                    <p className="text-xs break-words">
                      <span className="text-muted-foreground">Reason: </span>
                      {entry.reason}
                    </p>
                  )}
                  {entry.detail !== null && <p className="text-xs break-words text-muted-foreground">{entry.detail}</p>}
                  {(entry.signals.length > 0 || entry.run !== null) && (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {[entry.signals.length > 0 ? entry.signals.join(" → ") : null, entry.run].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {notes?.warnings.map((warning) => (
          <Quiet key={warning} tone="warn">
            {warning}
          </Quiet>
        ))}
      </CardContent>
    </Card>
  );
}
