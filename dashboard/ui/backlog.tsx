/**
 * The project's backlog, as the loops' own frontier buckets it: what a loop
 * would start now, what waits behind that pick, what is in flight and under
 * whose claim, and what is blocked and by which ticket.
 *
 * It is the same picture `bun ~/ralph/frontier/next.ts -- --dry-run` prints,
 * read by the dashboard and drawn here. The picture is a read: nothing on
 * this panel claims, and a stale or unreadable read says so rather than
 * showing an empty backlog.
 */
import { createContext, Fragment, useContext, useEffect, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, CircleAlert, GitMerge, GitPullRequest, GitPullRequestDraft, Loader2, UserRound } from "lucide-react";

import type {
  DashboardLoop,
  FrontierRead,
  FrontierTicket,
  FrontierTreeGroup,
  FrontierDroppedReference,
  FrontierForeignBlocker,
  FrontierView,
  HumanReason,
  PullStatusView,
  StuckReason,
  TreeState,
} from "../contracts";
import { ActorLine } from "./actor-line";
import {
  noStuckGroups,
  parkLive,
  parkText,
  parkWaits,
  personEnds,
  stuckGroups,
  stuckReasonsByNumber,
  stuckWord,
  type NextActor,
  type TicketActor,
  ticketActors,
  yours,
} from "./blocked-model";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { CommandNotice, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { settleCommand } from "./form-draft-session";
import { ForeignBlockers } from "./foreign-blockers";
import { IssueLink, PullLink, RepoChip } from "./label";
import { SkeletonRows, SkeletonStats, SkeletonStrip } from "./loading";
import { issueHref, issueRef, trackerKind } from "./issue-link";
import { isPlainClick } from "./in-app-link";
import { PageHelp, PageProse } from "./page-frame";
import { PanelLink } from "./panel-link";
import { awayRepo, pullHref, pullTab, repositories, ticketRepo } from "./repositories";
import { type Counter, SummaryStrip } from "./summary-strip";
import { Tip } from "./tip";
import { useTimeFormat } from "./use-reads";
import { Talk } from "./chat";
import { blockingLoop } from "./chat-model";
import {
  activeBacklogFilters,
  type BacklogFilter,
  type BacklogLoop,
  type BacklogNote,
  countNodes,
  countStateRows,
  type DrawnNode,
  type ForYouGroup,
  backlogNotes,
  EVERY_REPO,
  HUMAN_TITLE,
  HUMAN_WORD,
  inRepository,
  PULL_LOOK,
  type RowSources,
  repoChoices,
  repoWord,
  repositoryNotes,
  droppedByNumber,
  foreignByNumber,
  holdingForeign,
  droppedTip,
  droppedWord,
  drawnIssues,
  filterTree,
  matchCount,
  nestHeld,
  openBlockers,
  rootIndexOf,
  searchStateRows,
  SHOW_LABEL,
  STANDALONE_PER_PAGE,
  STATE_WORD,
  stateRows,
  standaloneRoots,
  forYouGroups,
  forYouRows,
  inFlightTip,
  runningTickets,
  since,
  staleNote,
  stuckTip,
  treeNumbers,
  TREE_SHOWS,
  type TreeShow,
  waitingRows,
  withoutBlocked,
} from "./backlog-model";
import { closedFacts, ticketFacts } from "./backlog-facts";
import { PhoneWaits, TicketSheet, useForYouJump } from "./backlog-phone";
import { PhoneSearch, PhoneSearchLoading } from "./backlog-search-phone";
import { PhoneStates, type StateList, useStateJump } from "./backlog-state-phone";
import { PHONE_MARK_HELP, PhoneTree, type TreeJump, useTreeJump } from "./backlog-tree-phone";
import { flashRow } from "./flash-row";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { screenProject } from "./screen-project";
import { matchesQuery, pageOf, paginate } from "./pager-model";
import { capNote } from "./cap-model";
import type { FilterGroup } from "./filter-sheet-model";
import { FilterChips, Pager, SearchBox } from "./pager";

/* ------------------------------------------------------------- primitives */

/** The note at the right-hand end of a row of the tree. */
const ROW_NOTE = "ml-auto shrink-0 pl-3 text-xs whitespace-nowrap text-muted-foreground";

/** A row's title: one line, and the rest as its hover text. */
function RowTitle({ title, className, children = title }: { title: string; className?: string; children?: React.ReactNode }) {
  return (
    <span title={title} className={cn("truncate", className)}>
      {children}
    </span>
  );
}

/**
 * A stuck ticket's chip. A migration block is a different colour and says what
 * it needs, because it is the one a person can clear in minutes; a flake block
 * is the ci-doctor's and reads as muted, because it is the one nobody here has
 * to act on; any other block keeps the loop's label in the warning colour.
 * A park outranks the kind, as it does in `stuckWord`: a live one reads muted
 * like the doctor's flake, because a probe watches it and nobody here has to
 * act yet; a spent one, and one only a person can end (`personEnds`), is a
 * person's and reads in the warning colour.
 * Hovering shows the reason the loop wrote.
 */
const stuckTint = (reason: StuckReason | undefined, nowMs: number): string =>
  reason?.park
    ? parkWaits(reason.park, nowMs)
      ? "border-border bg-muted/40 text-muted-foreground"
      : "border-status-warn/30 bg-status-warn/10 text-status-warn"
    : reason?.kind === "migration"
    ? "border-status-info/30 bg-status-info/10 text-status-info"
    : reason?.kind === "ci-flake"
      ? "border-border bg-muted/40 text-muted-foreground"
      : "border-status-warn/30 bg-status-warn/10 text-status-warn";

/**
 * What every row's hover text measures against and reads from: the time the
 * dashboard read the loops, the loops themselves, and the claimed tickets.
 * One context instead of three props threaded through the tree's recursion.
 */
interface BacklogClock {
  nowMs: number;
  loops: readonly BacklogLoop[];
  inFlight: Map<number, FrontierView["inFlight"][number]>;
  running: Set<number>;
  /** Each ticket's PR standing; null when it could not be read, which draws no PR state at all. */
  prs: Map<number, PullStatusView> | null;
  /** Who acts next on each open ticket (#942). */
  actors: ReadonlyMap<number, TicketActor>;
  /** The anchor a count has just jumped to; the Section with that id opens. */
  jump?: string | null;
  /** The tickets and specs the tree draws a row for, open groups only. */
  drawn?: Set<number>;
  /** Scrolls the tree to a drawn ticket's row and flashes it, switching to the tree first. */
  showIssue?: (issue: number) => void;
  /** Each Blocked row's blockers in another repository, for the tree rows the frontier sends without them. */
  foreign?: Map<number, FrontierForeignBlocker[]>;
}
const Clock = createContext<BacklogClock>({
  nowMs: 0,
  loops: [],
  inFlight: new Map(),
  running: new Set(),
  prs: null,
  actors: new Map(),
});

/**
 * A line under a row's first one, starting where the title does: past the
 * state mark, when the row has one, and the number, which is monospace and so
 * as wide as its characters.
 */
function UnderTitle({ issue, mark = false, className, children }: { issue: number; mark?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <span className={cn("flex gap-2", className)}>
      {mark && <span className="w-3 shrink-0" aria-hidden />}
      <span className="shrink-0 font-mono text-xs" style={{ width: `${issueRef(issue).length}ch` }} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
    </span>
  );
}

/**
 * Who acts next on a ticket, or null when its row needs no line. `named` is
 * what the row already says of its claim: a loop simply working its ticket is
 * in it, and a second line would only repeat that. A loop that is not running
 * is always said, since the claim alone reads as work in hand.
 */
function useActor(issue: number, named: readonly (string | null)[] = []): NextActor | null {
  const { actors } = useContext(Clock);
  const actor = actors.get(issue)?.actor ?? null;
  if (actor === null) return null;
  const said = named.some((text) => text === actor.name || text === `${actor.name}-wip` || text === `assigned to ${actor.name}`);
  return actor.because === "claim" && actor.running !== false && said ? null : actor;
}

/** `useActor`'s answer on its own line under the row, whole. */
function RowActor({ issue, named, className }: { issue: number; named?: readonly (string | null)[]; className?: string }) {
  const actor = useActor(issue, named);
  if (actor === null) return null;
  return (
    <UnderTitle issue={issue} className={className}>
      <ActorLine actor={actor} full />
    </UnderTitle>
  );
}

function PullChip({ pull, repoUrl }: { pull: PullStatusView; repoUrl: string | null }) {
  const look = PULL_LOOK[pull.state];
  const Icon = pull.state === "merged" ? GitMerge : pull.draft ? GitPullRequestDraft : GitPullRequest;
  const body = (
    <>
      <Icon className="size-3 shrink-0" aria-hidden />
      <span>#{pull.pr}</span>
      <span>{pull.draft ? `draft · ${look.word}` : look.word}</span>
    </>
  );
  const className = cn(
    "inline-flex shrink-0 items-center gap-1 self-center rounded border px-1 font-mono text-[10px] leading-4 whitespace-nowrap",
    look.tone,
    pull.draft && "opacity-80",
  );
  const title = `PR #${pull.pr}${pull.draft ? " (draft)" : ""}: ${look.why}`;
  const href = pullHref(repoUrl, pull.pr, pull.repo);
  if (href === null) {
    return (
      <Tip content={title}>
        <span className={className}>{body}</span>
      </Tip>
    );
  }
  return (
    <Tip content={title}>
      <PanelLink
        href={href}
        tab={pullTab(pull.pr, pull.repo)}
        data-chip=""
        className={cn(className, "hover:brightness-125")}
      >
        {body}
      </PanelLink>
    </Tip>
  );
}

/** A ticket's PR chip, when its PR standing is known. */
function TicketPull({ ticket, repoUrl }: { ticket: number; repoUrl: string | null }) {
  const pull = useContext(Clock).prs?.get(ticket);
  return pull === undefined ? null : <PullChip pull={pull} repoUrl={repoUrl} />;
}

function HumanChip({ reason, detail }: { reason: HumanReason; detail?: string | null }) {
  return (
    <Tip content={reason === "no-repository" && detail ? `${HUMAN_TITLE[reason]} Now: ${detail}.` : HUMAN_TITLE[reason]}>
      <span className="shrink-0 rounded border border-foreground/40 bg-foreground/10 px-1 font-mono text-[10px] whitespace-nowrap text-foreground">
        {HUMAN_WORD[reason]}
      </span>
    </Tip>
  );
}

/**
 * A ticket with a `## Blocked by` / `## Parent` reference the frontier does not
 * count as an edge (another repository's or tracker's): without this it would
 * read as unblocked with no hint why it may not be.
 */
function DroppedChip({ references }: { references: FrontierDroppedReference[] }) {
  return (
    <Tip content={droppedTip(references)}>
      <span className="shrink-0 rounded border border-status-warn/40 bg-status-warn/10 px-1 font-mono text-[10px] whitespace-nowrap text-status-warn">
        {droppedWord(references)}
      </span>
    </Tip>
  );
}

/**
 * The left-hand mark of a ticket that waits on the operator: a person, in the
 * page's strongest neutral like the "for you" chip, so "mine" stands out from
 * the grey open dots without borrowing a colour that already means something.
 */
const YouMark = () => (
  <UserRound className="inline size-3 text-foreground" strokeWidth={2.5} aria-label="waits on you" />
);

const humanByNumber = (view: FrontierView): Map<number, HumanReason> =>
  new Map(view.human.map((ticket) => [ticket.number, ticket.reason]));

const Quiet = ({ children }: { children: React.ReactNode }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);

/** The backlog below is the last census that read; its reason shows on hover. */
function StaleNote({ frontier }: { frontier: FrontierRead }) {
  const tf = useTimeFormat();
  const note = staleNote(frontier, (iso) => tf.time(iso));
  if (note === null) return null;
  return (
    <Tip content={frontier.problem ?? "no reason was reported"}>
      <p className="flex items-center gap-1.5 text-xs text-status-warn max-md:hidden">
        <CircleAlert className="size-3.5" />
        {note}
      </p>
    </Tip>
  );
}

/** Each of the project's repositories whose part of the backlog is old or missing; the others are shown as ever. */
function RepositoryNotes({ frontier }: { frontier: FrontierRead }) {
  const tf = useTimeFormat();
  return repositoryNotes(frontier, (iso) => tf.time(iso)).map(({ repo, text, problem }) => (
    <Tip key={repo} content={problem}>
      <p className="flex items-start gap-1.5 text-xs text-status-warn max-md:hidden" data-repo-note={repo}>
        <CircleAlert className="mt-px size-3.5 shrink-0" />
        {text}
      </p>
    </Tip>
  ));
}

/**
 * A phone's one line for all of the backlog's warnings: the heaviest in a few
 * words and how many more there are. A tap shows every one whole, in its place.
 * Not `NoticeWords`, which cuts the same words it opens: these are other ones.
 */
function NotesLine({ notes }: { notes: readonly [BacklogNote, ...BacklogNote[]] }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      data-notes-line
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className="flex min-h-8 w-full items-start gap-1.5 py-2 text-left text-xs text-status-warn md:hidden"
    >
      <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
      {open ? (
        <span className="min-w-0 flex-1 space-y-1.5">
          {notes.map((note) => (
            <span key={note.id} className="block [overflow-wrap:anywhere]">
              {note.text}
            </span>
          ))}
        </span>
      ) : (
        <>
          <span className="min-w-0 truncate">{notes[0].short}</span>{" "}
          {notes.length > 1 && <span className="shrink-0">· +{notes.length - 1}</span>}
        </>
      )}
      <ChevronRight aria-hidden className={cn("mt-px size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
    </button>
  );
}

/**
 * The way out of "no repository" (#926): label the ticket for one of them, by
 * hand, since no loop may guess. The page's next census says where it went, so
 * the row only says it is on its way. Not on the remote page, which cannot.
 */
function SendToRepository({ issue }: { issue: number }) {
  const command = useCommand("/api/repos");
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<CommandError | null>(null);
  if (command.disabled) return null;
  if (sent !== null) return <span role="status" className="text-xs text-status-good">Sent to {sent}</span>;
  const send = (repo: string): void => {
    setError(null);
    void command.send({ action: "route", ticket: issue, repo }).then((result) => {
      const answer = settleCommand(result);
      if (answer.kind === "refused") setError(answer.error);
      else if (answer.kind !== "cancelled") setSent(repo);
    });
  };
  return (
    <>
      {error !== null && (
        <span role="alert" className="text-xs text-status-bad">
          <CommandNotice error={error} />
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={command.pending} aria-label={`Send ${issueRef(issue)} to a repository`}>
            {command.pending ? "Sending…" : "Send to…"}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {repositories().map(({ key, slug }) => (
            <DropdownMenuItem key={key} onSelect={() => send(key)}>
              <span className="font-mono text-xs">{key}</span>
              <span className="text-xs text-muted-foreground">{slug}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** Which repository's tickets the page shows, in a project of several. */
function RepositoryFilter({ choices, value, onChange }: { choices: string[]; value: string; onChange: (choice: string) => void }) {
  if (choices.length === 0) return null;
  return (
    <FilterChips label="Show the tickets of" value={value} onChange={onChange} options={choices.map((choice) => ({ value: choice, label: repoWord(choice) }))} />
  );
}

/** A section's count, in the tone the bucket deserves. */
function Count({
  label,
  value,
  tone,
  onJump,
}: {
  label: string;
  value: number;
  tone: "good" | "warn" | "bad" | "info" | "neutral";
  /** Scrolls to the rows the count counts; absent when nothing on the page lists them. */
  onJump?: () => void;
}) {
  const text = {
    good: "text-status-good",
    warn: "text-status-warn",
    bad: "text-status-bad",
    info: "text-status-info",
    neutral: "text-muted-foreground",
  }[tone];
  const body = (
    <>
      <span className={cn("text-2xl font-semibold tabular-nums tracking-tight", value > 0 && text)}>{value}</span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </>
  );
  // A zero has no rows to jump to, so it stays plain text.
  if (onJump === undefined || value === 0) return <div className="flex items-baseline gap-2">{body}</div>;
  return (
    <Tip content={`show the ${label} tickets`}>
      <Button
        type="button"
        variant="ghost"
        onClick={onJump}
        className="group/count -mx-1.5 flex h-auto items-baseline justify-start gap-2 rounded-md border-0 px-1.5 py-0 font-normal tracking-normal normal-case transition-colors hover:bg-muted/60 dark:hover:bg-muted/60 [&>span:last-child]:group-hover/count:text-foreground [&>span:last-child]:group-hover/count:underline"
      >
        {body}
      </Button>
    </Tip>
  );
}

/**
 * A phone's counters, what waits for the operator first. `at` is where a tap
 * goes: For you, above the lists, or a list of the By state view.
 */
const STRIP = [
  { id: "for-you", label: "for you", at: "panel" },
  { id: "other", label: "stuck", tone: "warn", at: "panel" },
  { id: "migration", label: "need a migration", tone: "info", at: "panel" },
  { id: "ready", label: "ready", tone: "good", at: "bucket" },
  { id: "in-flight", label: "in flight", tone: "info", at: "bucket" },
  { id: "blocked", label: "blocked", tone: "bad", at: "bucket" },
  { id: "occupied", label: "occupied", tone: "neutral", at: "bucket" },
] as const satisfies readonly (Pick<Counter, "id" | "label" | "tone"> & { at: "panel" | "bucket" })[];

/** The group of For you a counter goes to; "for you" itself goes to the whole list. */
const FOR_YOU_GROUP: Partial<Record<(typeof STRIP)[number]["id"], ForYouGroup["id"]>> = { other: "stuck", migration: "migration" };

function Section({
  id,
  title,
  detail,
  count,
  open = false,
  children,
}: {
  /** The anchor a count jumps to. */
  id?: string;
  title: string;
  detail: string;
  count: number;
  open?: boolean;
  children: React.ReactNode;
}) {
  const { jump } = useContext(Clock);
  const [shown, setShown] = useState(open);
  // A jump to this section opens it: at once, since the panel measures and
  // scrolls in the effect of this same render, and then for good, since the
  // jump is over right after.
  const jumpedTo = id !== undefined && jump === id;
  useEffect(() => {
    if (jumpedTo) setShown(true);
  }, [jumpedTo]);
  return (
    <Collapsible id={id} open={shown || jumpedTo} onOpenChange={setShown} className="group scroll-mt-4 rounded-xl border">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-baseline gap-3 px-4 py-3 text-left select-none">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
        <span className="text-xs text-muted-foreground">{detail}</span>
        <span className="ml-auto text-xs text-muted-foreground group-data-[state=open]:hidden">show</span>
        <span className="ml-auto hidden text-xs text-muted-foreground group-data-[state=open]:inline">hide</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const relative = (iso: string, nowMs: number): string => {
  const seconds = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
};

/* ------------------------------------------------------------------ ready */

function Ready({ view, repoUrl }: { view: FrontierView; repoUrl: string | null }) {
  const { nowMs, actors } = useContext(Clock);
  const reasons = stuckReasonsByNumber(view);
  const human = humanByNumber(view);
  const dropped = droppedByNumber(view);
  if (view.ready.length === 0) {
    return (
      <div className="px-4 py-3">
        <Quiet>Nothing is ready. Every unblocked ticket is claimed, occupied or a spec.</Quiet>
      </div>
    );
  }
  return (
    <ul className="divide-y">
      {view.ready.map((group, index) => (
        // One spec can have a ticket ready in each of two repositories, each its own group.
        <li key={`${group.spec?.number ?? "solo"}-${group.tickets[0]?.number ?? index}`} className="space-y-1.5 px-4 py-3">
          {group.spec && (
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium">{group.spec.title}</span>
              <span className="font-mono text-xs text-muted-foreground">
                <IssueLink repoUrl={repoUrl} issue={group.spec.number} />
              </span>
              {group.staffingGroup && <span className="text-xs text-muted-foreground">· {group.staffingGroup}</span>}
              {group.waiting > 0 && (
                <span className="text-xs text-muted-foreground">
                  · {group.waiting} sibling{group.waiting === 1 ? "" : "s"} behind this one
                </span>
              )}
              {dropped.has(group.spec.number) && <DroppedChip references={dropped.get(group.spec.number)!} />}
            </p>
          )}
          {group.tickets.map((ticket) => (
            <div key={ticket.number} className={cn(group.spec && "pl-4")}>
              <p className="flex items-baseline gap-2 text-sm">
                <span className="font-mono text-xs text-status-good">
                  <IssueLink repoUrl={repoUrl} issue={ticket.number} />
                </span>
                <RepoChip repo={ticketRepo(ticket.repo)} />
                <RowTitle title={ticket.title} />
                {ticket.frees > 0 && (
                  <span className="text-xs whitespace-nowrap text-muted-foreground">frees {ticket.frees}</span>
                )}
                {ticket.stuck && (
                  <Tip content={stuckTip(reasons.get(ticket.number), nowMs)}>
                    <Badge variant="outline" className={stuckTint(reasons.get(ticket.number), nowMs)}>
                      {stuckWord(ticket.stuck, reasons.get(ticket.number), nowMs)}
                    </Badge>
                  </Tip>
                )}
                {human.has(ticket.number) && actors.get(ticket.number)?.actor?.because !== "human" && (
                  <HumanChip reason={human.get(ticket.number)!} />
                )}
                {dropped.has(ticket.number) && <DroppedChip references={dropped.get(ticket.number)!} />}
              </p>
              <RowActor issue={ticket.number} />
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

/* -------------------------------------------------------------- in flight */

/** One claimed ticket, and who acts next under it when the loop and claim columns do not say. */
function InFlightRow({
  ticket,
  repoUrl,
  dropped,
}: {
  ticket: FrontierView["inFlight"][number];
  repoUrl: string | null;
  dropped: FrontierDroppedReference[] | undefined;
}) {
  const actor = useActor(ticket.number, [ticket.loop, ticket.claim]);
  return (
    <>
      <TableRow
        // The two rows are one ticket: no line between them, and no hover on half of it.
        className={cn(actor !== null && "border-b-0 hover:bg-transparent")}
      >
        <TableCell className="font-mono text-xs">
          <span className="inline-flex items-center gap-1.5">
            <InFlightMark ticket={ticket.number} />
            <IssueLink repoUrl={repoUrl} issue={ticket.number} />
            <RepoChip repo={ticketRepo(ticket.repo)} />
          </span>
        </TableCell>
        <TableCell>{ticket.loop ?? <span className="text-muted-foreground">—</span>}</TableCell>
        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
          {ticket.claim}
          {!ticket.queued && " · off queue"}
        </TableCell>
        <TableCell>
          <TicketPull ticket={ticket.number} repoUrl={repoUrl} />
        </TableCell>
        <TableCell className="max-w-0" title={ticket.title}>
          <span className="flex items-baseline gap-2">
            <RowTitle title={ticket.title} />
            {dropped !== undefined && <DroppedChip references={dropped} />}
          </span>
        </TableCell>
      </TableRow>
      {actor !== null && (
        // Across the columns, not in the title's: beside four fixed columns that one can be a few characters wide.
        <TableRow className="hover:bg-transparent">
          <TableCell className="p-0" />
          <TableCell colSpan={4} className="pt-0 whitespace-normal">
            <ActorLine actor={actor} full />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

function InFlight({ view, repoUrl }: { view: FrontierView; repoUrl: string | null }) {
  const dropped = droppedByNumber(view);
  if (view.inFlight.length === 0) {
    return (
      <div className="px-4 py-3">
        <Quiet>No ticket is claimed.</Quiet>
      </div>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-20">Issue</TableHead>
          <TableHead className="w-24">Loop</TableHead>
          <TableHead className="w-40">Claim</TableHead>
          <TableHead className="w-36">PR</TableHead>
          <TableHead className="w-full">Title</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {view.inFlight.map((ticket) => (
          <InFlightRow key={ticket.number} ticket={ticket} repoUrl={repoUrl} dropped={dropped.get(ticket.number)} />
        ))}
      </TableBody>
    </Table>
  );
}

/* ------------------------------------------------------- occupied/blocked */

function TicketRows({
  rows,
  repoUrl,
  note,
  empty,
  dropped,
  tone = "warn",
}: {
  rows: FrontierTicket[];
  repoUrl: string | null;
  dropped: Map<number, FrontierDroppedReference[]>;
  note: (ticket: FrontierTicket) => React.ReactNode;
  empty: string;
  tone?: "warn" | "bad";
}) {
  if (rows.length === 0) {
    return (
      <div className="px-4 py-3">
        <Quiet>{empty}</Quiet>
      </div>
    );
  }
  return (
    <ul className="divide-y">
      {rows.map((ticket) => (
        <li key={ticket.number} className={cn("px-4 py-2 text-sm", tone === "bad" && "bg-status-bad/[0.06]")}>
          <div className="flex items-baseline gap-2">
            <span className={cn("font-mono text-xs", tone === "bad" ? "font-bold text-status-bad" : "text-status-warn")}>
              <IssueLink repoUrl={repoUrl} issue={ticket.number} />
            </span>
            <RepoChip repo={ticketRepo(ticket.repo)} />
            <RowTitle title={ticket.title} />
            {dropped.has(ticket.number) && <DroppedChip references={dropped.get(ticket.number)!} />}
            <span className="ml-auto inline-flex items-baseline gap-2">
              <TicketPull ticket={ticket.number} repoUrl={repoUrl} />
              <span className="text-xs whitespace-nowrap text-muted-foreground">{note(ticket)}</span>
            </span>
          </div>
          <RowActor issue={ticket.number} />
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ stuck */

/**
 * Every ticket a loop gave up on, in the three groups an operator acts on
 * differently. A migration block shows the file to apply and the draft PR that
 * waits on it; a flake block is the ci-doctor's and wants nothing from anyone
 * here; any other block shows the reason the loop wrote, and waits for the
 * operator. A live park is a wait a probe watches, so it gets its own muted
 * panel and shows what it waits for instead of the reason; one that only a
 * person can end is the operator's, and sits with the migrations or the other
 * blocks, saying what to do (#942).
 */
type StuckTone = "parked" | "migration" | "doctor" | "other";

/** A stuck row's Talk, when its block label names a loop on the roster. */
function StuckTalk({
  loop,
  ticket,
  loops,
  pushed,
}: {
  loop: string | null;
  ticket: number;
  loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[];
  /** Nothing to its left takes the row's spare width, so it does. */
  pushed: boolean;
}) {
  if (loop === null) return null;
  const live = loops.find((entry) => entry.loop === loop)?.supervisor === "alive";
  return <Talk loop={loop} ticket={ticket} live={live} className={cn("shrink-0 self-center", pushed && "ml-auto")} />;
}

function Stuck({
  groups,
  repoUrl,
  view,
  loops,
  anchor,
}: {
  groups: ReturnType<typeof stuckGroups>;
  repoUrl: string | null;
  view: FrontierView;
  loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[];
  /** The ids the counts jump to, per group. */
  anchor: (group: "migration" | "other") => string;
}) {
  const { nowMs, prs, actors } = useContext(Clock);
  // A park a person has to end is no mere wait: its row says what to do, the
  // block reason included, in place of the park's "waiting for". Once it has
  // run out, `parkText` says so and the reason follows, as for any park.
  const toDo = ({ number, park }: StuckReason): string | null =>
    park !== null && personEnds(park) && (park.condition.kind === "hold-lifted" || parkLive(park, nowMs))
      ? (actors.get(number)?.actor?.line ?? null)
      : null;
  // The block names its PR; its standing is looked up by PR, not by ticket,
  // because that is the PR the reason is about.
  const pullOf = (pr: number, repo: string | undefined): PullStatusView | undefined =>
    [...(prs?.values() ?? [])].find((pull) => pull.pr === pr && pull.repo === awayRepo(repo));
  if (
    groups.parked.length === 0 &&
    groups.migration.length === 0 &&
    groups.doctor.length === 0 &&
    groups.other.length === 0
  )
    return null;
  // One tone argument rather than a boolean per group: two booleans that can
  // disagree make an edit to the wrong one a silent change, which is the
  // argument `contracts.ts` makes about `RolePanels`.
  const NUMBER_TONE: Record<StuckTone, string> = {
    parked: "text-muted-foreground",
    migration: "text-status-info",
    doctor: "text-muted-foreground",
    other: "text-status-warn",
  };
  // The row's Talk opens a chat with the loop whose block label the ticket
  // wears (`blockingLoop`), about this ticket.
  const roster = loops.map((entry) => entry.loop);
  const talkTo = (ticket: number): string | null => blockingLoop(view, ticket, roster);
  const rows = (reasons: StuckReason[], tone: StuckTone) => (
    <ul className="divide-y">
      {reasons.map((reason) => (
        <li key={reason.number} className="space-y-0.5 px-4 py-2 text-sm">
          <p className="flex items-baseline gap-2">
            <span className={cn("font-mono text-xs", NUMBER_TONE[tone])}>
              <IssueLink repoUrl={repoUrl} issue={reason.number} />
            </span>
            <RepoChip repo={ticketRepo(reason.repo)} />
            <RowTitle title={reason.title} />
            {actors.get(reason.number)?.actor?.who === "you" && (
              <Tip content="A person has to act on this one; it is listed under For you too.">
                <span className="shrink-0 rounded border border-foreground/40 bg-foreground/10 px-1 font-mono text-[10px] text-foreground">
                  for you
                </span>
              </Tip>
            )}
            {reason.pr !== null && (
              <span className="ml-auto inline-flex shrink-0 font-mono text-xs text-muted-foreground">
                {pullOf(reason.pr, reason.repo) ? (
                  <PullChip pull={pullOf(reason.pr, reason.repo)!} repoUrl={repoUrl} />
                ) : (
                  <PullLink repoUrl={repoUrl} pr={reason.pr} repo={reason.repo} />
                )}
              </span>
            )}
            <StuckTalk loop={talkTo(reason.number)} ticket={reason.number} loops={loops} pushed={reason.pr === null} />
          </p>
          {/* A spent park in another group names the condition that never
              held, above the block reason, so the operator sees what the
              wait was for before deciding what to do. */}
          {tone !== "parked" && reason.park !== null && toDo(reason) === null && (
            <p className="text-xs leading-5 break-words text-status-warn">{parkText(reason.park, nowMs)}</p>
          )}
          {toDo(reason) !== null && (
            <p className="text-xs leading-5 [overflow-wrap:anywhere] text-foreground/80">{toDo(reason)}</p>
          )}
          {tone === "parked" && reason.park !== null ? (
            // Wrapped, not truncated, like the reason it stands in for: what
            // the probe waits for and how long it has left is the whole row.
            <p className="text-xs leading-5 break-words text-muted-foreground">{parkText(reason.park, nowMs)}</p>
          ) : tone === "migration" && reason.migration !== null ? (
            <p className="text-xs text-muted-foreground">
              apply <code className="font-mono text-foreground">{reason.migration}</code>
              {reason.pr !== null && <> · the draft PR waits on it</>}
            </p>
          ) : toDo(reason) !== null ? null : (
            // Wrapped, not truncated: the reason is what the operator acts on,
            // and the panel already says these are blocked.
            <Tip content={since(reason.at, nowMs) === null ? null : `stuck for ${since(reason.at, nowMs)}`}>
              <p className="w-fit text-xs leading-5 break-words text-foreground/80">
                {reason.reason === null ? (
                  <span className="text-muted-foreground">No block reason found on the ticket.</span>
                ) : (
                  withoutBlocked(reason.reason)
                )}
              </p>
            </Tip>
          )}
        </li>
      ))}
    </ul>
  );
  // As many columns as groups on show, so a lone group gets the full width
  // its reasons need instead of a third of it.
  const shown = [groups.parked, groups.migration, groups.doctor, groups.other].filter((group) => group.length > 0).length;
  return (
    <div className={cn("grid grid-cols-1 gap-3", shown >= 2 && "md:grid-cols-2", shown >= 3 && "xl:grid-cols-3")}>
      {groups.migration.length > 0 && (
        <div id={anchor("migration")} className="scroll-mt-4 rounded-xl border border-status-info/30">
          <p className="flex items-baseline gap-3 border-b px-4 py-3">
            <span className="text-sm font-medium">Needs a migration</span>
            <span className="text-xs tabular-nums text-muted-foreground">{groups.migration.length}</span>
            <span className="text-xs text-muted-foreground">code is done; a person applies the migration</span>
          </p>
          {rows(groups.migration, "migration")}
        </div>
      )}
      {groups.parked.length > 0 && (
        <div className="rounded-xl border">
          <p className="flex items-baseline gap-3 border-b px-4 py-3">
            <span className="text-sm font-medium">Parked on a wake condition</span>
            <span className="text-xs tabular-nums text-muted-foreground">{groups.parked.length}</span>
            <span className="text-xs text-muted-foreground">a probe watches it; nobody has to act yet</span>
          </p>
          {rows(groups.parked, "parked")}
        </div>
      )}
      {groups.doctor.length > 0 && (
        <div className="rounded-xl border">
          <p className="flex items-baseline gap-3 border-b px-4 py-3">
            <span className="text-sm font-medium">Waiting on the ci-doctor</span>
            <span className="text-xs tabular-nums text-muted-foreground">{groups.doctor.length}</span>
            <span className="text-xs text-muted-foreground">parked on a flaky test; the doctor unparks it</span>
          </p>
          {rows(groups.doctor, "doctor")}
        </div>
      )}
      {groups.other.length > 0 && (
        <div id={anchor("other")} className="scroll-mt-4 rounded-xl border border-status-warn/30">
          <p className="flex items-baseline gap-3 border-b px-4 py-3">
            <span className="text-sm font-medium">Stuck for another reason</span>
            <span className="text-xs tabular-nums text-muted-foreground">{groups.other.length}</span>
            <span className="text-xs text-muted-foreground">waits for you</span>
          </p>
          {rows(groups.other, "other")}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- tree */

/** The terminal's marks, so the page and `--tree` read the same. */
const STATE_MARK: Record<TreeState, string> = {
  done: "✔",
  ready: "★",
  "in-flight": "●",
  occupied: "◐",
  blocked: "○",
  open: "·",
};

const STATE_TEXT: Record<TreeState, string> = {
  done: "text-status-done",
  ready: "text-status-good",
  "in-flight": "text-status-info",
  occupied: "text-muted-foreground",
  blocked: "text-status-bad font-bold",
  open: "text-muted-foreground",
};

/** The key to the tree's marks, a line above it. A phone has its own (`PHONE_MARK_HELP`). */
function MarkKey() {
  return (
    <>
      <span className="inline-flex items-center gap-1.5">
        <GitMerge className="size-3 text-status-done" aria-hidden />
        merged
      </span>
      <span className="inline-flex items-center gap-1.5">
        <UserRound className="size-3 text-foreground" strokeWidth={2.5} aria-hidden />
        for you
      </span>
      {(Object.keys(STATE_MARK) as TreeState[]).map((state) => (
        <span key={state} className="inline-flex items-center gap-1.5">
          <span className={cn("font-mono", STATE_TEXT[state], state === "done" && "text-muted-foreground")}>
            {STATE_MARK[state]}
          </span>
          {state === "done" ? "closed" : STATE_WORD[state]}
        </span>
      ))}
    </>
  );
}

/**
 * An in-flight ticket's mark: a spinner while its loop runs, the still dot
 * when it does not. Hovering says who holds it, for how long and what the
 * loop is doing on it.
 */
function InFlightMark({ ticket }: { ticket: number }) {
  const { nowMs, loops, inFlight, running } = useContext(Clock);
  const claimed = inFlight.get(ticket);
  const tip = claimed === undefined ? undefined : inFlightTip(claimed, loops, nowMs);
  return running.has(ticket) ? (
    <Tip content={tip}>
      <span className="inline-flex">
        <Loader2 className="size-3 text-status-info motion-safe:animate-spin" aria-label="running" />
      </span>
    </Tip>
  ) : (
    <Tip content={tip ?? "claimed, but its loop is not running"}>
      <span className="text-muted-foreground">{STATE_MARK["in-flight"]}</span>
    </Tip>
  );
}

/** A ticket whose PR is in the merge queue; it pulses while a loop still runs it. */
function MergingMark({ ticket }: { ticket: number }) {
  const { running } = useContext(Clock);
  return (
    <GitMerge
      className={cn("inline size-3 text-status-good", running.has(ticket) && "motion-safe:animate-pulse")}
      aria-label="merging"
    />
  );
}

/**
 * The tree guides, as borders rather than box characters: a glyph is shorter
 * than its line box, so `│` printed row after row leaves gaps. A border on a
 * column that stretches to the row's full height joins seamlessly with the
 * row above and below. A row can be taller than its first line (who acts
 * next goes below it), so the elbow points at that line,
 * where the number is, not at the middle.
 */
function Guides({ guides, last, held }: { guides: boolean[]; last: boolean; held: boolean }) {
  const line = "border-muted-foreground/40";
  // A held ticket hangs under the ticket holding its group, not under a
  // blocker, and the dashed edge is what keeps the two relations apart.
  const edge = held ? "border-dashed" : "";
  return (
    <span className="flex shrink-0 self-stretch" aria-hidden>
      {guides.map((open, index) => (
        <span key={index} className={cn("block w-4", open && `border-l ${line}`)} />
      ))}
      <span className="relative block w-4">
        <span className={cn("absolute top-0 left-0 block border-l", line, edge, last ? "h-3" : "h-full")} />
        <span className={cn("absolute top-3 left-0 block w-3 border-t", line, edge)} />
      </span>
    </span>
  );
}

/**
 * A ticket's blockers, each one a jump to that blocker's row in the tree, so
 * a reader can follow a chain without leaving the page. A blocker the tree
 * does not draw (closed, finished or in another repo) has no row to land on,
 * and links to the tracker as every other ticket number here does.
 */
function Blockers({ numbers, repoUrl }: { numbers: number[]; repoUrl: string | null }) {
  return (
    <>
      ←
      {numbers.map((issue) => (
        <Fragment key={issue}>
          {" "}
          <BlockerLink issue={issue} repoUrl={repoUrl} />
        </Fragment>
      ))}
    </>
  );
}

/**
 * The local blocker jumps, then the blockers in another repository beside
 * them (#577). A row held only by a foreign issue draws no empty local list.
 */
function AllBlockers({
  numbers,
  foreign = [],
  repoUrl,
}: {
  numbers: number[];
  foreign?: readonly FrontierForeignBlocker[];
  repoUrl: string | null;
}) {
  // A closed one no longer holds the ticket; the frontier sends it anyway.
  const holding = holdingForeign(foreign);
  if (holding.length === 0) return <Blockers numbers={numbers} repoUrl={repoUrl} />;
  return (
    <>
      {numbers.length > 0 ? (
        <>
          <Blockers numbers={numbers} repoUrl={repoUrl} /> ·{" "}
        </>
      ) : (
        "← "
      )}
      <ForeignBlockers blockers={holding} />
    </>
  );
}

function BlockerLink({ issue, repoUrl }: { issue: number; repoUrl: string | null }) {
  const { drawn, showIssue } = useContext(Clock);
  const href = issueHref(repoUrl, issue);
  const ref = issueRef(issue);
  if (showIssue === undefined || !drawn?.has(issue)) {
    return href === null ? <>{ref}</> : <IssueLink repoUrl={repoUrl} issue={issue} />;
  }
  const look = "cursor-pointer underline decoration-dotted underline-offset-4 hover:decoration-solid";
  const title = `Show ${ref} in the backlog`;
  // With no tracker page to fall back to, a button keeps the jump reachable by keyboard.
  if (href === null) {
    return (
      <Tip content={title}>
        <button type="button" onClick={() => showIssue(issue)} className={cn(look, "max-md:min-h-8")}>
          {ref}
        </button>
      </Tip>
    );
  }
  return (
    <Tip content={title}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={look}
        onClick={(event) => {
          // A modified click keeps the browser's own meaning: open the issue.
          if (!isPlainClick(event)) return;
          event.preventDefault();
          showIssue(issue);
        }}
      >
        {ref}
      </a>
    </Tip>
  );
}

/**
 * One ticket row, drawn the way the terminal draws it: a column of `│` guides
 * for each ancestor that still has siblings below, then `├─` or `└─` for this
 * node. The guides are monospace text so the columns line up whatever the
 * title says.
 */
function TreeRow({
  node,
  guides,
  last,
  repoUrl,
  reasons,
  dropped,
}: {
  node: DrawnNode;
  /** For each ancestor depth, whether a guide line continues past this row. */
  guides: boolean[];
  last: boolean;
  repoUrl: string | null;
  reasons: Map<number, StuckReason>;
  dropped: Map<number, FrontierDroppedReference[]>;
}) {
  const { nowMs, prs, foreign, actors } = useContext(Clock);
  const pull = prs?.get(node.number);
  // A closed ticket's mark says how it closed: merged through a PR, or not.
  const merged = node.state === "done" && pull?.state === "merged";
  const closedUnmerged = node.state === "done" && prs !== null && !merged;
  // In the merge queue is the furthest an open ticket gets, so the mark says
  // it too, not only the chip at the row's end.
  const merging = node.state !== "done" && pull?.state === "queued";
  // Only where the state mark says nothing more urgent: a blocked, claimed or
  // closed ticket keeps its own mark and the line below says the rest.
  const yours = actors.get(node.number)?.actor?.who === "you" && (node.state === "open" || node.state === "ready" || node.state === "occupied");
  const notes: string[] = [];
  // Under its holder, the position already says what the note would; and a
  // "PR #n" holder is what the PR chip already says, in colour.
  if (node.detail && !node.held && !(pull && node.detail === `PR #${pull.pr}`)) notes.push(node.detail);
  const foreignHolding = holdingForeign(node.foreignBlockers ?? foreign?.get(node.number) ?? []);
  const blocked = node.otherBlockers.length > 0 || foreignHolding.length > 0;
  // Only a note the row draws names the loop: a "PR #n" one was left out above.
  const actor = useActor(node.number, notes);
  if (node.frees > 0) notes.push(`frees ${node.frees}`);

  return (
    <>
      <li
        data-issue={node.number}
        tabIndex={-1}
        className={cn(
          "flex items-stretch gap-1.5 px-3 text-[13px] leading-6 hover:bg-muted/40",
          node.state === "done" && "text-muted-foreground",
          node.state === "blocked" && "bg-status-bad/[0.06]",
        )}
      >
        <Guides guides={guides} last={last} held={node.held} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            {/* An in-flight mark carries its own, longer tooltip. */}
            <Tip
              content={
                merging
                  ? `merging: PR #${pull!.pr} is ${PULL_LOOK.queued.why}`
                  : node.state === "in-flight"
                    ? null
                    : merged
                      ? `merged in PR #${pull!.pr}`
                      : closedUnmerged
                        ? "closed without a merged PR"
                        : yours
                          ? "waits on you"
                          : STATE_WORD[node.state]
              }
            >
              <span
                className={cn(
                  "w-3 shrink-0 text-center font-mono text-sm leading-none",
                  STATE_TEXT[node.state],
                  closedUnmerged && "text-muted-foreground",
                )}
              >
                {merging ? (
                  <MergingMark ticket={node.number} />
                ) : node.state === "in-flight" ? (
                  <InFlightMark ticket={node.number} />
                ) : merged ? (
                  <GitMerge className="inline size-3 text-status-done" aria-label="merged" />
                ) : yours ? (
                  <YouMark />
                ) : (
                  STATE_MARK[node.state]
                )}
              </span>
            </Tip>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              <IssueLink repoUrl={repoUrl} issue={node.number} />
            </span>
            <RepoChip repo={ticketRepo(node.repo)} />
            <RowTitle title={node.title} />
            {node.stuck && (
              <Tip content={stuckTip(reasons.get(node.number), nowMs)}>
                <span className={cn("shrink-0 rounded border px-1 font-mono text-[10px]", stuckTint(reasons.get(node.number), nowMs))}>
                  {stuckWord(node.stuck, reasons.get(node.number), nowMs)}
                </span>
              </Tip>
            )}
            {node.human && actor?.because !== "human" && <HumanChip reason={node.human} detail={node.detail} />}
            {dropped.has(node.number) && <DroppedChip references={dropped.get(node.number)!} />}
            {pull && node.state !== "done" && <PullChip pull={pull} repoUrl={repoUrl} />}
            {(blocked || notes.length > 0) && (
              <span className={ROW_NOTE}>
                {blocked && (
                  <span className="font-medium text-status-bad">
                    blocked <AllBlockers numbers={node.otherBlockers} foreign={foreignHolding} repoUrl={repoUrl} />
                  </span>
                )}
                {blocked && notes.length > 0 && " · "}
                {notes.join(" · ")}
              </span>
            )}
          </span>
          {actor !== null && (
            <UnderTitle issue={node.number} mark className="gap-1.5 pb-1">
              <ActorLine actor={actor} full />
            </UnderTitle>
          )}
        </span>
      </li>
      {node.children.map((child, index) => (
        <TreeRow
          key={child.number}
          node={child}
          guides={[...guides, !last]}
          last={index === node.children.length - 1}
          repoUrl={repoUrl}
          reasons={reasons}
          dropped={dropped}
        />
      ))}
    </>
  );
}

function TreeGroupView({
  group,
  whole = group,
  repoUrl,
  reasons,
  dropped,
}: {
  group: FrontierTreeGroup;
  /** The group before the filter cut it, for its counts. */
  whole?: FrontierTreeGroup;
  repoUrl: string | null;
  reasons: Map<number, StuckReason>;
  dropped: Map<number, FrontierDroppedReference[]>;
}) {
  const { nowMs } = useContext(Clock);
  const open = countNodes(whole.roots);
  const done = group.total - open;
  const heading = group.spec ? (group.spec.title ?? `#${group.spec.number}`) : (group.roots[0]?.title ?? "standalone");
  const notes: string[] = [];
  if (group.spec) notes.push(`${group.total} ticket${group.total === 1 ? "" : "s"}${done > 0 ? `, ${done} done` : ""}`);
  if (group.under !== null) notes.push(`under #${group.under}`);
  if (group.subSpecs.length > 0)
    notes.push(`${group.subSpecs.length} sub-spec${group.subSpecs.length === 1 ? "" : "s"}`);
  // A spec's own standing matters only when it is something other than open.
  if (group.spec?.state && group.spec.state !== "open") notes.push(STATE_WORD[group.spec.state]);
  if (group.spec?.detail) notes.push(group.spec.detail);
  const blockers = group.spec?.blockers ?? [];
  if (group.complete) notes.push(group.specStillOpen ? "complete, spec still open" : "complete");
  return (
    <li className="py-1.5">
      <p data-issue={group.spec?.number} tabIndex={-1} className="flex items-baseline gap-x-2 px-3 text-[13px] leading-5">
        {group.spec && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            <IssueLink repoUrl={repoUrl} issue={group.spec.number} />
          </span>
        )}
        <RowTitle title={heading} className={cn("font-medium", group.complete && "text-muted-foreground")}>
          {group.spec ? heading : "Standalone"}
        </RowTitle>
        {group.spec?.stuck && (
          <Tip content={stuckTip(reasons.get(group.spec.number), nowMs)}>
            <span
              className={cn("shrink-0 rounded border px-1 font-mono text-[10px]", stuckTint(reasons.get(group.spec.number), nowMs))}
            >
              {stuckWord(group.spec.stuck, reasons.get(group.spec.number), nowMs)}
            </span>
          </Tip>
        )}
        {group.spec && dropped.has(group.spec.number) && (
          <DroppedChip references={dropped.get(group.spec.number)!} />
        )}
        {(notes.length > 0 || blockers.length > 0) && (
          <span className={ROW_NOTE}>
            {notes.join(" · ")}
            {notes.length > 0 && blockers.length > 0 && " · "}
            {blockers.length > 0 && <Blockers numbers={blockers} repoUrl={repoUrl} />}
          </span>
        )}
      </p>
      {group.spec && <RowActor issue={group.spec.number} named={[group.spec.detail]} className="px-3" />}
      {group.roots.length > 0 && (
        <ul className="mt-0.5">
          {nestHeld(group.roots).map((node, index, drawn) => (
            <TreeRow
              key={node.number}
              node={node}
              guides={[]}
              last={index === drawn.length - 1}
              repoUrl={repoUrl}
              reasons={reasons}
              dropped={dropped}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Finished specs a page of their folded section draws. */
const FINISHED_PER_PAGE = 15;

/** What both views of a phone draw their rows from. */
interface PhoneRows {
  sheet: DetailSheetControl;
  named: boolean;
  /** Off the whole backlog, as a ticket's sheet is: the repository filter keeps a blocker of another repository, but not what is known of it. */
  sources: RowSources;
  searching: boolean;
  /** Said when nothing passes the search and the filters. */
  nothing: React.ReactNode;
}

/** Said in place of the tickets when none matches, with the way back when there is one. */
function NoMatch({ onEverything }: { onEverything: (() => void) | null }) {
  return (
    <p className="px-4 py-6 text-center text-xs text-muted-foreground">
      No open ticket matches.
      {onEverything !== null && (
        <>
          {" "}
          <button type="button" className="underline underline-offset-2 hover:text-foreground max-md:min-h-8" onClick={onEverything}>
            Show everything
          </button>
        </>
      )}
    </p>
  );
}

function Tree({
  view,
  repoUrl,
  id,
  show,
  onShow,
  query,
  onQuery,
  standaloneAt,
  onStandaloneAt,
  phone,
}: {
  view: FrontierView;
  repoUrl: string | null;
  id: string;
  show: TreeShow;
  onShow: (show: TreeShow) => void;
  query: string;
  onQuery: (query: string) => void;
  /** The standalone list's page, held by the panel so a jump to a ticket can turn it. */
  standaloneAt: number;
  onStandaloneAt: (page: number) => void;
  /** What a phone's folds need besides; null on a wide screen, which draws the tree. */
  phone: (PhoneRows & { jump: TreeJump }) | null;
}) {
  const reasons = stuckReasonsByNumber(view);
  const dropped = droppedByNumber(view);
  const [finishedAt, setFinishedAt] = useState(0);
  const open = view.tree.filter((group) => !group.complete);
  const { actors } = useContext(Clock);
  const mine = new Set(yours(actors).map((ticket) => ticket.number));
  const shown = filterTree(open, query, show, mine);
  const live = shown.filter((group) => group.spec !== null);
  // The spec's own counts read off the unfiltered group, so "42 tickets, 30
  // done" does not shrink when the filter hides the closed ones.
  const whole = new Map(open.filter((group) => group.spec !== null).map((group) => [group.spec!.number, group]));
  // Finished specs are closed by definition: only the text narrows them.
  const finished = filterTree(
    view.tree.filter((group) => group.complete),
    query,
    "all",
    mine,
  ).concat(
    query.trim() === ""
      ? []
      : view.tree.filter(
          (group) =>
            group.complete &&
            group.roots.length === 0 &&
            group.spec !== null &&
            matchesQuery(query, group.spec.number, group.spec.title),
        ),
  );
  const finishedPage = paginate(finished, finishedAt, FINISHED_PER_PAGE);
  // A parentless ticket is its own group in the script; on a page, a row each
  // under one heading reads better than a heading each.
  const standalone = standaloneRoots(shown);
  // Nest before paging, so a held ticket stays under its holder at a page break.
  const standalonePage = paginate(nestHeld(standalone), standaloneAt, STANDALONE_PER_PAGE);
  const counts = (value: TreeShow) => matchCount(open, query, value, mine);
  const empty = live.length === 0 && standalone.length === 0;
  if (phone !== null) {
    return (
      <PhoneTree
        {...phone}
        project={screenProject() ?? ""}
        live={live}
        whole={whole}
        standalone={standalone}
        wholeStandalone={standaloneRoots(open)}
        finished={finished}
        mine={new Set(yours(phone.sources.actors).map((ticket) => ticket.number))}
        nothing={empty && phone.nothing}
      />
    );
  }
  if (view.tree.length === 0) return <Quiet>No specs or tickets to draw.</Quiet>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          label="Show tickets"
          value={show}
          onChange={(next) => {
            onShow(next);
            onStandaloneAt(0);
          }}
          options={TREE_SHOWS.map((value) => ({ value, label: SHOW_LABEL[value], count: counts(value) }))}
        />
        <SearchBox
          value={query}
          onChange={(next) => {
            onQuery(next);
            setFinishedAt(0);
            onStandaloneAt(0);
          }}
          placeholder="#number or title"
          label="Search the backlog"
        />
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <MarkKey />
      </p>
      <div data-page-bleed id={id} className="rounded-xl border">
        {empty && (
          <NoMatch
            onEverything={() => {
              onShow("all");
              onQuery("");
            }}
          />
        )}
        <ul className="divide-y">
          {live.map((group) => (
            <TreeGroupView
              key={group.spec!.number}
              group={group}
              whole={whole.get(group.spec!.number)}
              repoUrl={repoUrl}
              reasons={reasons}
              dropped={dropped}
            />
          ))}
          {standalone.length > 0 && (
            <li className="py-1.5">
              <p className="flex items-baseline gap-x-2 px-3 text-[13px] leading-5">
                <span className="font-medium">Standalone</span>
                <span className={ROW_NOTE}>
                  {standalone.length} ticket{standalone.length === 1 ? "" : "s"} with no spec
                </span>
              </p>
              <ul className="mt-0.5">
                {standalonePage.rows.map((node, index, drawn) => (
                  <TreeRow
                    key={node.number}
                    node={node}
                    guides={[]}
                    last={index === drawn.length - 1}
                    repoUrl={repoUrl}
                    reasons={reasons}
                    dropped={dropped}
                  />
                ))}
              </ul>
              <Pager page={standalonePage} onPage={onStandaloneAt} noun="tickets" className="mt-1 border-t px-3 pt-1.5" />
            </li>
          )}
        </ul>
      </div>
      {finished.length > 0 && (
        <Section title="Finished specs" detail="every child has closed" count={finished.length}>
          <ul className="divide-y">
            {finishedPage.rows.map((group) => (
              <TreeGroupView
                key={group.spec?.number ?? "solo"}
                group={group}
                whole={view.tree.find((full) => full.complete && full.spec?.number === group.spec?.number)}
                repoUrl={repoUrl}
                reasons={reasons}
                dropped={dropped}
              />
            ))}
          </ul>
          <Pager page={finishedPage} onPage={setFinishedAt} noun="specs" className="border-t px-4 py-2" />
        </Section>
      )}
    </div>
  );
}

function ViewToggle({ mode, onChange }: { mode: "tree" | "buckets"; onChange: (mode: "tree" | "buckets") => void }) {
  return (
    <FilterChips
      label="Group by"
      value={mode}
      onChange={onChange}
      options={[
        { value: "tree", label: "By spec" },
        { value: "buckets", label: "By state" },
      ]}
    />
  );
}

/* ------------------------------------------------------------------ panel */

/** The backlog's heading and what it is, with the read's own controls beside it; none of it waits on a read. On a phone nothing of it shows, so the row takes no space: the prose is behind the header's `?`, and the controls stand by the lists. */
function BacklogIntro({ children }: { children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2 max-md:contents">
      <div className="max-md:contents">
        <h2 className="text-sm font-medium max-md:sr-only">Backlog</h2>
        <PageProse
          className="text-sm text-muted-foreground"
          text="The frontier as the loops read it: what starts now, what waits behind a pick, what is claimed and what is blocked."
        />
      </div>
      {children}
    </div>
  );
}

/**
 * The backlog page before the frontier answers: the heading and the counts'
 * names draw at once, the counts and the tree's rows wait. A wide screen names
 * only the counts it always draws; the conditional ones (stuck, need a
 * migration) would promise rows that may not exist. A phone's strip leaves out
 * any count at zero, so there all of them are named, in the strip's order.
 */
export function BacklogLoading() {
  return (
    <section className="space-y-3">
      <BacklogIntro />
      {/* Hidden from outside: each has a status role of its own, and only one may be announced. */}
      <div className="space-y-3 md:hidden">
        <SkeletonStrip labels={STRIP.map(({ label }) => label)} />
        <PhoneSearchLoading />
      </div>
      <div className="max-md:hidden">
        <SkeletonStats labels={["ready", "in flight", "occupied", "blocked", "for you"]} />
      </div>
      <div data-page-bleed className="rounded-xl border px-3 py-3 max-md:px-4">
        <SkeletonRows count={6} />
      </div>
    </section>
  );
}

export function Backlog({
  frontier,
  repoUrls,
  nowMs,
  loops = [],
}: {
  frontier: FrontierRead | null;
  repoUrls: Record<string, string | null>;
  nowMs: number;
  /**
   * The roster: for the stuck rows' Talk (which loop a block label names, and
   * whether it runs), the in-flight rows' spinner and hover text, and who acts
   * next on each ticket.
   */
  loops?: readonly BacklogLoop[];
}) {
  // Every loop works one repo; any loop's link is the ticket's.
  const repoUrl = Object.values(repoUrls).find((url) => url !== null) ?? null;
  const choices = frontier === null ? [] : repoChoices(frontier);
  const [chosen, setChosen] = useState(EVERY_REPO);
  // A repository taken out of the project, or the last unplaced ticket placed, leaves nothing to filter by.
  const repo = choices.includes(chosen) ? chosen : EVERY_REPO;
  const whole = frontier?.view ?? null;
  const held = capNote(whole?.cap);
  const view = useMemo(() => (whole === null ? null : inRepository(whole, repo)), [whole, repo]);
  const readyCount = view === null ? 0 : view.ready.reduce((sum, group) => sum + group.tickets.length, 0);
  const stuck = view === null ? noStuckGroups() : stuckGroups(view, loops, nowMs);
  // A PR names the GitHub issues it closes, whose numbers mean nothing on another tracker.
  const actorsOf = (of: FrontierView | null): ReadonlyMap<number, TicketActor> =>
    of === null ? new Map() : ticketActors(of, trackerKind() === "github" ? frontier?.prs : null, loops, nowMs);
  const actors = actorsOf(view);
  const everyActor = view === whole ? actors : actorsOf(whole);
  const running = view === null ? new Set<number>() : runningTickets(view, loops);
  const reasons = view === null ? new Map<number, StuckReason>() : stuckReasonsByNumber(view);
  const droppedRefs = view === null ? new Map<number, FrontierDroppedReference[]>() : droppedByNumber(view);
  const forYou = view === null ? [] : forYouRows(actors);
  const groups = forYouGroups(actors);
  const waiting = waitingRows(actors);
  const forYouJump = useForYouJump();
  const sheet = useDetailSheet("backlog-ticket");
  const clock: BacklogClock = {
    nowMs,
    loops,
    inFlight: new Map((view?.inFlight ?? []).map((ticket) => [ticket.number, ticket])),
    running,
    prs: frontier?.prs ? new Map(frontier.prs.map((pull) => [pull.issue, pull])) : null,
    actors,
    foreign: view === null ? new Map() : foreignByNumber(view),
  };
  // A wide screen's count jumps to its rows. The state buckets exist only in
  // the By state view, so a jump there switches to it first and scrolls once it
  // has drawn. A phone's folds go to their own place (`toList`).
  const ids = useId();
  const anchor = (target: string) => `${ids}-${target}`;
  const [jump, setJump] = useState<string | null>(null);
  const phone = usePhone();
  const tf = useTimeFormat();
  clock.jump = jump === null ? null : anchor(jump);
  useEffect(() => {
    if (jump === null) return;
    document.getElementById(anchor(jump))?.scrollIntoView({ behavior: "smooth", block: "start" });
    setJump(null);
  });
  const [mode, setMode] = useState<"tree" | "buckets">(() => {
    try {
      return localStorage.getItem("ralph.backlog.mode") === "buckets" ? "buckets" : "tree";
    } catch {
      return "tree";
    }
  });
  const choose = (next: "tree" | "buckets") => {
    setMode(next);
    try {
      localStorage.setItem("ralph.backlog.mode", next);
    } catch {
      // A blocked store only loses the remembered tab.
    }
  };
  const toBucket = (target: string) => () => {
    if (mode !== "buckets") choose("buckets");
    setJump(target);
  };
  const toPanel = (target: string) => () => setJump(target);
  const stateJump = useStateJump();
  const toList = (list: StateList) => () => {
    // Drawn before the jump: the other view has no list to open, and a search leaves out those without a match.
    flushSync(() => {
      if (mode !== "buckets") choose("buckets");
      setQuery("");
    });
    stateJump[list].reveal();
  };
  const toForYou = (group?: ForYouGroup["id"]) => {
    // A search hides For you.
    flushSync(() => setQuery(""));
    forYouJump.to(group);
  };
  const inGroup = (id: ForYouGroup["id"]): number => groups.find((group) => group.id === id)?.items.length ?? 0;
  const counts: Record<(typeof STRIP)[number]["id"], number> = {
    "for-you": forYou.length,
    other: inGroup("stuck"),
    migration: inGroup("migration"),
    ready: readyCount,
    "in-flight": view?.inFlight.length ?? 0,
    blocked: view?.blocked.length ?? 0,
    occupied: view?.occupied.length ?? 0,
  };
  const counters = STRIP.map((counter): Counter => ({
    ...counter,
    count: counts[counter.id],
    onJump: counter.at === "panel" ? () => toForYou(FOR_YOU_GROUP[counter.id]) : toList(counter.id),
  }));
  const [firstNote, ...moreNotes] = frontier === null ? [] : backlogNotes(frontier, (iso) => tf.time(iso));
  // What the By spec tree draws: closed tickets hidden by default, since they
  // are most of a long-running spec's rows. The choice is remembered.
  const [show, setShow] = useState<TreeShow>(() => {
    try {
      const saved = localStorage.getItem("ralph.backlog.show");
      return TREE_SHOWS.includes(saved as TreeShow) ? (saved as TreeShow) : "open";
    } catch {
      return "open";
    }
  });
  const chooseShow = (next: TreeShow) => {
    setShow(next);
    try {
      localStorage.setItem("ralph.backlog.show", next);
    } catch {
      // A blocked store only loses the remembered filter.
    }
  };
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const [standaloneAt, setStandaloneAt] = useState(0);
  // A blocker's number jumps to its row, which only the tree draws: from the
  // By state view it switches to the tree and scrolls once it has drawn.
  const drawn = view === null ? new Set<number>() : drawnIssues(view);
  const [showing, setShowing] = useState<number | null>(null);
  clock.drawn = drawn;
  const everyDrawn = view === whole || whole === null ? drawn : drawnIssues(whole);
  const treeJump = useTreeJump();
  const showOnPhone = (issue: number) => {
    if (whole === null) return;
    // Drawn before the jump looks for the fold: a filter or the other view may have kept it off the page.
    flushSync(() => {
      if (mode !== "tree") choose("tree");
      const inRepo = drawn.has(issue);
      if (!inRepo) setChosen(EVERY_REPO);
      const open = (inRepo && view !== null ? view : whole).tree.filter((group) => !group.complete);
      const mine = new Set(yours(inRepo ? actors : everyActor).map((ticket) => ticket.number));
      const draws = (text: string, state: TreeShow): boolean => treeNumbers(filterTree(open, text, state, mine)).has(issue);
      if (!draws(query, show)) {
        setQuery("");
        // Only as much of Show as hides it: another choice is a chip the operator did not ask for.
        if (!draws("", show)) setShow(draws("", "open") ? "open" : "all");
      }
    });
    treeJump.to(issue);
  };
  // What a phone's search row and its filter sheet work on.
  const filters = activeBacklogFilters({ repo, show, mode });
  const removeFilter = (filter: BacklogFilter["id"]) => (filter === "repo" ? setChosen(EVERY_REPO) : chooseShow("open"));
  const clearFilters = () => {
    setQuery("");
    setChosen(EVERY_REPO);
    chooseShow("open");
  };
  const lists = useMemo(() => (phone && view !== null ? searchStateRows(view, stateRows(view), query) : null), [phone, view, query]);
  const openTree = view === null ? [] : view.tree.filter((group) => !group.complete);
  const mineHere = new Set(yours(actors).map((ticket) => ticket.number));
  const showCount = (value: TreeShow): number => matchCount(openTree, query, value, mineHere);
  const filterGroups: FilterGroup[] = [
    ...(choices.length === 0
      ? []
      : [
          {
            id: "repo",
            label: "Repository",
            kind: "one" as const,
            rest: EVERY_REPO,
            value: repo,
            choices: choices.map((choice) => ({ value: choice, label: repoWord(choice) })),
            onChange: setChosen,
          },
        ]),
    ...(mode === "tree"
      ? [
          {
            id: "show",
            label: "Show",
            kind: "one" as const,
            rest: "open",
            value: show,
            choices: TREE_SHOWS.map((value) => ({ value, label: SHOW_LABEL[value], count: showCount(value) })),
            onChange: (value: string) => chooseShow(value as TreeShow),
          },
        ]
      : []),
    {
      id: "group",
      label: "Group by",
      kind: "sort",
      value: mode,
      choices: [
        { value: "tree", label: "Spec" },
        { value: "buckets", label: "State" },
      ],
      onChange: (value) => choose(value === "buckets" ? "buckets" : "tree"),
    },
  ];
  const phoneRows: PhoneRows | null =
    phone && whole !== null
      ? {
          sheet,
          named: repo === EVERY_REPO,
          searching,
          nothing:
            whole.tree.length === 0 && !searching ? (
              <Quiet>No specs or tickets to draw.</Quiet>
            ) : (
              <NoMatch onEverything={searching || filters.length > 0 ? clearFilters : null} />
            ),
          sources: {
            actors: everyActor,
            running: runningTickets(whole, loops),
            prs: trackerKind() === "github" ? clock.prs : null,
            blockers: openBlockers(whole),
            foreign: foreignByNumber(whole),
            nowMs,
          },
        }
      : null;
  clock.showIssue = phone ? showOnPhone : (issue) => {
    if (mode !== "tree") choose("tree");
    if (view !== null) {
      const open = view.tree.filter((group) => !group.complete);
      let cut = filterTree(open, query, show, new Set(yours(actors).map((ticket) => ticket.number)));
      // A row the filter hides cannot be scrolled to: clear the filter for it.
      if (!treeNumbers(cut).has(issue)) {
        setShow("all");
        setQuery("");
        cut = open;
      }
      // Nor can a row on another page of the standalone list: turn to its page.
      const at = rootIndexOf(nestHeld(standaloneRoots(cut)), issue);
      if (at >= 0) setStandaloneAt(pageOf(at, STANDALONE_PER_PAGE));
    }
    setShowing(issue);
  };
  useEffect(() => {
    if (showing === null) return;
    setShowing(null);
    const row = document.getElementById(anchor("tree"))?.querySelector<HTMLElement>(`[data-issue="${showing}"]`);
    if (!row) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    row.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    // Focus follows the jump, so Tab and a screen reader carry on from the row
    // shown, not from a link the switch of view may just have unmounted.
    row.focus({ preventScroll: true });
    flashRow(row, still ? 0 : 250);
  });
  return (
    <Clock.Provider value={clock}>
      {/* While a phone searches, the page keeps at least a screen's height: a shorter one would scroll back and move the box under the typing. */}
      <section data-thumb-links className={cn("space-y-3", searching && "max-md:min-h-dvh")}>
        <BacklogIntro>
          <div className="flex items-center gap-3 max-md:hidden">
            {frontier && (
              <Tip content={tf.stamp(frontier.readAt)}>
                <p className="text-xs text-muted-foreground">read {relative(frontier.readAt, nowMs)}</p>
              </Tip>
            )}
            {view && <ViewToggle mode={mode} onChange={choose} />}
          </div>
        </BacklogIntro>

        {frontier === null ? (
          <Quiet>Unknown: this server does not read the frontier.</Quiet>
        ) : view === null ? (
          <Alert className="bg-transparent">
            <CircleAlert className="text-status-warn" />
            <AlertTitle>The frontier could not be read</AlertTitle>
            <AlertDescription>
              <p className="font-mono text-xs break-all">{frontier.problem ?? "no reason was reported"}</p>
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <PageHelp>{PHONE_MARK_HELP}</PageHelp>
            {firstNote !== undefined && <NotesLine notes={[firstNote, ...moreNotes]} />}
            <StaleNote frontier={frontier} />
            <RepositoryNotes frontier={frontier} />
            {held !== null && (
              <p className="flex items-start gap-1.5 text-xs text-status-warn max-md:hidden" data-cap-note>
                <CircleAlert className="mt-px size-3.5 shrink-0" />
                {held}
              </p>
            )}
            <SummaryStrip label="Backlog" counters={counters} className="md:hidden" />
            {phone ? (
              <PhoneSearch
                query={query}
                onQuery={setQuery}
                groups={filterGroups}
                count={mode === "tree" ? showCount(show) : lists === null ? 0 : countStateRows(lists)}
                onClear={clearFilters}
                active={filters}
                onRemove={removeFilter}
              />
            ) : (
              <RepositoryFilter
                choices={choices}
                value={repo}
                onChange={(next) => {
                  setChosen(next);
                  setStandaloneAt(0);
                }}
              />
            )}
            <div className="flex flex-wrap items-center gap-x-8 gap-y-2 max-md:hidden">
              <Count label="ready" value={readyCount} tone="good" onJump={toBucket("ready")} />
              <Count label="in flight" value={view.inFlight.length} tone="info" onJump={toBucket("in-flight")} />
              <Count label="occupied" value={view.occupied.length} tone="neutral" onJump={toBucket("occupied")} />
              <Count label="blocked" value={view.blocked.length} tone="bad" onJump={toBucket("blocked")} />
              {stuck.migration.length > 0 && (
                <Count
                  label="need a migration"
                  value={stuck.migration.length}
                  tone="info"
                  onJump={toPanel("migration")}
                />
              )}
              {stuck.other.length > 0 && (
                <Count label="stuck" value={stuck.other.length} tone="warn" onJump={toPanel("other")} />
              )}
              <Count label="for you" value={forYou.length} tone="neutral" onJump={toPanel("for-you")} />
            </div>

            {phone ? (
              // A search is about one ticket, and each of these is in the lists below too.
              !searching && (
                <PhoneWaits groups={groups} waiting={waiting} jump={forYouJump} sheet={sheet} named={repo === EVERY_REPO} project={screenProject() ?? ""} />
              )
            ) : (
              <>
                <Stuck groups={stuck} repoUrl={repoUrl} view={view} loops={loops} anchor={anchor} />

                {forYou.length > 0 && (
                  <Section
                    id={anchor("for-you")}
                    title="For you"
                    detail="no loop will start or finish these; they wait on you"
                    count={forYou.length}
                    open
                  >
                    <ul className="divide-y">
                      {forYou.map((row) => (
                        <li key={row.number} className="px-4 py-2 text-sm">
                          <div className="flex items-baseline gap-2">
                            <span className="w-3 shrink-0 self-center">
                              <YouMark />
                            </span>
                            <span className="font-mono text-xs text-muted-foreground">
                              <IssueLink repoUrl={repoUrl} issue={row.number} />
                            </span>
                            <RepoChip repo={ticketRepo(row.repo)} />
                            <RowTitle title={row.title} />
                            {/* "for you" is the section's own name; only a more specific reason earns a chip. */}
                            {row.actor.because === "human" && row.human !== null && row.human !== "ready-for-human" && (
                              <span className="ml-auto inline-flex shrink-0 items-baseline gap-2">
                                <HumanChip reason={row.human} detail={row.detail} />
                                {row.human === "no-repository" && <SendToRepository issue={row.number} />}
                              </span>
                            )}
                          </div>
                          {/* No chip: the section already says whose they are. */}
                          <UnderTitle issue={row.number} mark>
                            <span className="block text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">{row.actor.line}</span>
                          </UnderTitle>
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
              </>
            )}

            {/* One block, so that the phone's last line is not the section's
                last child: hidden there, it would still give the lists above
                it a bottom margin on a wide screen. */}
            <div className="max-md:space-y-3">
              {mode === "tree" ? (
                <Tree
                  view={view}
                  repoUrl={repoUrl}
                  id={anchor("tree")}
                  show={show}
                  onShow={chooseShow}
                  query={query}
                  onQuery={setQuery}
                  standaloneAt={standaloneAt}
                  onStandaloneAt={setStandaloneAt}
                  phone={phoneRows && { ...phoneRows, jump: treeJump }}
                />
              ) : phoneRows !== null && lists !== null ? (
                <PhoneStates {...phoneRows} jump={stateJump} project={screenProject() ?? ""} rows={lists} />
              ) : (
                <div className="space-y-3">
                  <Section id={anchor("ready")} title="Ready now" detail="one agent per group, in parallel" count={readyCount} open>
                    <Ready view={view} repoUrl={repoUrl} />
                  </Section>
                  <Section
                    id={anchor("in-flight")}
                    title="In flight"
                    detail="claimed by a loop, an assignee or a PR"
                    count={view.inFlight.length}
                    open
                  >
                    <InFlight view={view} repoUrl={repoUrl} />
                  </Section>
                  <Section
                    id={anchor("occupied")}
                    title="Occupied"
                    detail="unblocked, but their staffing group is taken"
                    count={view.occupied.length}
                  >
                    <TicketRows
                      dropped={droppedRefs}
                      rows={view.occupied}
                      repoUrl={repoUrl}
                      note={(ticket) => `held by #${(ticket as FrontierView["occupied"][number]).heldBy}`}
                      empty="Nothing is waiting behind a pick."
                    />
                  </Section>
                  <Section id={anchor("blocked")} title="Blocked" detail="open blockers, claimed ones included" count={view.blocked.length}>
                    <TicketRows
                      dropped={droppedRefs}
                      rows={view.blocked}
                      repoUrl={repoUrl}
                      note={(ticket) => {
                        const row = ticket as FrontierView["blocked"][number];
                        const stuckAs = row.stuck ? stuckWord(row.stuck, reasons.get(row.number), nowMs) : null;
                        return (
                          <>
                            <AllBlockers numbers={row.blockers} foreign={row.foreignBlockers} repoUrl={repoUrl} />
                            {stuckAs ? ` · ${stuckAs}` : ""}
                          </>
                        );
                      }}
                      empty="Nothing is blocked."
                      tone="bad"
                    />
                    {view.gates.length > 0 && (
                      <div className="border-t px-4 py-3">
                        <p className="text-xs text-muted-foreground">Gates work but are not queued for an agent:</p>
                        <ul className="mt-1 space-y-1">
                          {view.gates.map((gate) => (
                            <li key={gate.number} className="flex items-baseline gap-2 text-sm">
                              <span className="font-mono text-xs text-status-warn">
                                ⚠ <IssueLink repoUrl={repoUrl} issue={gate.number} />
                              </span>
                              <RowTitle title={gate.title} />
                              {droppedRefs.has(gate.number) && <DroppedChip references={droppedRefs.get(gate.number)!} />}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </Section>
                  {(view.specs.length > 0 || view.stuck.length > 0) && (
                    <Section
                      title="Specs and stuck"
                      detail="containers, not work; and tickets wedged off the queue"
                      count={view.specs.length + view.stuck.length}
                    >
                      <TicketRows
                        dropped={droppedRefs}
                        rows={[...view.specs, ...view.stuck]}
                        repoUrl={repoUrl}
                        note={(ticket) =>
                          "children" in ticket
                            ? `spec · parent of ${(ticket as FrontierView["specs"][number]).children}`
                            : stuckWord(
                                (ticket as FrontierView["stuck"][number]).label,
                                reasons.get(ticket.number),
                                nowMs,
                              )
                        }
                        empty=""
                      />
                    </Section>
                  )}
                </div>
              )}
              <p className="text-xs text-muted-foreground md:hidden">Read {relative(frontier.readAt, nowMs)}</p>
            </div>
          </>
        )}
        <TicketSheet
          sheet={sheet}
          find={(issue, closed) => {
            if (whole === null) return undefined;
            const sources = { view: whole, actors: everyActor, loops, prs: frontier?.prs ?? null, nowMs };
            return ticketFacts(issue, sources) ?? (closed ? closedFacts(issue, sources) : null);
          }}
          view={whole}
          actors={everyActor}
          loops={loops}
          repoUrl={repoUrl}
          drawn={everyDrawn}
          // Not always the phone's: a sheet stays open when a phone is turned and the page becomes the wide one.
          onShow={(issue) => clock.showIssue?.(issue)}
        />
      </section>
    </Clock.Provider>
  );
}
