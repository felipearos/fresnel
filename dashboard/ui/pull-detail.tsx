/**
 * The side panel's PR and ticket tabs, in full. A ticket tab reads its ticket
 * through the project's tracker (`GET /api/ticket`), open or closed. The PR tab: a header with the PR's state, branches and
 * size, then three tabs, as T3 Code's PR panel has them.
 *
 * - Summary: checks, review, reviewers, labels, assignees, mergeability and
 *   the tickets it closes; the description; every check; every comment and
 *   review thread.
 * - Timeline: everything that happened to it, oldest first.
 * - Code: the patch, file by file, with the review threads on their lines.
 *
 * Read through `GET /api/pull` (and `/api/pull/diff` once Code opens), which
 * run `gh` on this machine. It only looks: every action is a link out. Its
 * own chunk (`side-panel.tsx` imports it lazily), since it carries the
 * Markdown renderer.
 */
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleMinus,
  CircleX,
  ChevronDown,
  ChevronRight,
  Eye,
  FileCode,
  FolderGit2,
  FileDiff,
  FileMinus,
  FilePen,
  FilePlus,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Bot,
  Link2,
  LoaderCircle,
  MessageSquare,
  Pencil,
  RotateCw,
  ShieldCheck,
  Tag,
  Upload,
  UserPlus,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Streamdown } from "streamdown";

import type {
  PullActorView,
  PullCheckResult,
  PullCheckView,
  PullCommentView,
  PullDetailView,
  PullEventView,
  PullLabelView,
  PullRowView,
  PullStatusView,
  PullThreadView,
  PullVerdict,
  TrackerLinkView,
} from "../contracts";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { hrefOn, kindOn, pageTracker, refOn } from "./issue-link";
import { OpenTicketIn } from "./open-ticket-in";
import { RepoChip } from "./label";
import { whereOf } from "./panel-link";
import {
  avatarUrl,
  checkDuration,
  checksLine,
  displayLogin,
  foldsAt,
  headerTitle,
  labelStyle,
  parseDiff,
  pullHeaderStatus,
  splitPath,
  tallyChecks,
  threadsByLine,
  threadSlot,
  type DiffFile,
  type DiffFileStatus,
  visibleText,
} from "./pull-detail-model";
import { ReadNote } from "./read-note";
import { pullHref, pullRepo, pullTab, repoPage, repositories, ticketRepo } from "./repositories";
import type { PanelTab, TicketRow } from "./side-panel-model";
import { shortAge, tabKey, TICKET_GROUP_WORD } from "./side-panel-model";
import { CHECK_LOOK, DetailHeader, Diffstat, GROUP_ICON, Quiet, REVIEW_LOOK, Sep, ticketNote, TrackerIcon, useNow } from "./side-panel";
import { linkedPulls, type TicketPull } from "./ticket-phone-model";
import { Tip } from "./tip";
import { usePullDetail, usePullDiff, useTicketDetail } from "./use-reads";

export type DetailTab = "summary" | "timeline" | "code";
/** The tab on show, and how to turn to another. */
export type HeldTab = readonly [tab: DetailTab, setTab: (tab: DetailTab) => void];

/* ------------------------------------------------------------------ looks */

export const STATUS_LOOK = {
  open: { icon: GitPullRequestArrow, word: "Open", className: "border-status-good/40 bg-status-good/10 text-status-good" },
  draft: { icon: GitPullRequestDraft, word: "Draft", className: "border-border bg-muted text-muted-foreground" },
  merged: { icon: GitMerge, word: "Merged", className: "border-status-done/40 bg-status-done/10 text-status-done" },
  closed: { icon: GitPullRequestClosed, word: "Closed", className: "border-status-bad/40 bg-status-bad/10 text-status-bad" },
} as const;

export const RESULT_LOOK: Record<PullCheckResult, { icon: LucideIcon; tone: string; word: string }> = {
  fail: { icon: CircleX, tone: "text-status-bad", word: "Failed" },
  pending: { icon: LoaderCircle, tone: "text-status-warn", word: "Running" },
  pass: { icon: CircleCheck, tone: "text-status-good", word: "Passed" },
  skipped: { icon: CircleMinus, tone: "text-muted-foreground", word: "Skipped" },
  neutral: { icon: CircleDashed, tone: "text-muted-foreground", word: "Neutral" },
};

export const VERDICT_LOOK: Record<PullVerdict, { icon: LucideIcon; tone: string; word: string }> = {
  approved: { icon: CircleCheck, tone: "text-status-good", word: "Approved" },
  "changes-requested": { icon: FileDiff, tone: "text-status-bad", word: "Changes requested" },
  commented: { icon: MessageSquare, tone: "text-muted-foreground", word: "Commented" },
  dismissed: { icon: CircleMinus, tone: "text-muted-foreground", word: "Dismissed" },
  pending: { icon: CircleDashed, tone: "text-muted-foreground", word: "Pending" },
};

/** What GitHub's `mergeStateStatus` means to whoever would merge it. */
export const MERGE_WORD: Record<string, { word: string; tone: string }> = {
  clean: { word: "Ready to merge", tone: "text-status-good" },
  has_hooks: { word: "Ready to merge", tone: "text-status-good" },
  unstable: { word: "Mergeable, checks not passing", tone: "text-status-warn" },
  blocked: { word: "Blocked by branch rules", tone: "text-status-warn" },
  behind: { word: "Behind its base branch", tone: "text-status-warn" },
  dirty: { word: "Has conflicts", tone: "text-status-bad" },
  draft: { word: "Draft", tone: "text-muted-foreground" },
  unknown: { word: "Being checked", tone: "text-muted-foreground" },
};

export const FILE_LOOK: Record<DiffFileStatus, { icon: LucideIcon; tone: string; word: string }> = {
  added: { icon: FilePlus, tone: "text-status-good", word: "Added" },
  deleted: { icon: FileMinus, tone: "text-status-bad", word: "Deleted" },
  renamed: { icon: FilePen, tone: "text-status-info", word: "Renamed" },
  modified: { icon: FileCode, tone: "text-muted-foreground", word: "Modified" },
};

/* ------------------------------------------------------------ primitives */

/** A person: their GitHub picture when `github` (a tracker or git name is not a GitHub login), else their initials. */
export function Who({ actor, size = "sm", github = true, whole = false }: { actor: PullActorView | null; size?: "sm" | "xs"; github?: boolean; /** On a phone a long name wraps instead of being cut. */ whole?: boolean }) {
  if (actor === null) return <span className="text-muted-foreground">someone</span>;
  const name = displayLogin(actor.login);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Avatar className={size === "xs" ? "size-4" : "size-5"}>
        {github && <AvatarImage src={avatarUrl(actor.login)} alt="" />}
        <AvatarFallback className="text-[9px] uppercase">{name.slice(0, 2)}</AvatarFallback>
      </Avatar>
      <span className={cn("truncate font-medium text-foreground", whole && "max-md:[overflow-wrap:anywhere] max-md:whitespace-normal")}>{name}</span>
      {actor.bot && (
        <Badge variant="outline" className="h-4 rounded-sm px-1 text-[9px] font-normal text-muted-foreground">
          bot
        </Badge>
      )}
    </span>
  );
}

export function LabelChip({ label, whole = false }: { label: PullLabelView; /** A long name wraps instead of being cut. */ whole?: boolean }) {
  const style = labelStyle(label.color);
  return (
    // A description says something the chip does not; without one the native title only finishes a cut name.
    <Tip content={label.description}>
      <Badge variant="outline" className={whole ? "h-auto max-w-full rounded-xl text-left font-normal [overflow-wrap:anywhere] whitespace-normal" : "max-w-48 truncate rounded-full font-normal"} style={style ?? undefined} title={label.description ? undefined : label.name}>
        {label.name}
      </Badge>
    </Tip>
  );
}

/**
 * Markdown sized for a narrow panel: 13px text, headings no bigger than a
 * title, tight paragraph and list spacing, and code at 11px. Inline code is a
 * small muted chip that wraps with its sentence rather than a 14px block.
 */
const MARKDOWN = cn(
  "min-w-0 text-[13px] leading-relaxed break-words",
  "[&_h1]:text-[15px] [&_h2]:text-sm [&_h3]:text-[13px] [&_h4]:text-[13px] [&_:is(h1,h2,h3,h4)]:mt-4 [&_:is(h1,h2,h3,h4)]:mb-1.5 [&_:is(h1,h2,h3,h4)]:font-semibold",
  "[&_p]:my-2 [&_:is(ul,ol)]:my-2 [&_li]:my-0.5 [&_li]:leading-relaxed",
  "[&_code]:font-mono [&_code]:text-[11px]",
  "[&_[data-streamdown=inline-code]]:rounded [&_[data-streamdown=inline-code]]:border-0 [&_[data-streamdown=inline-code]]:bg-muted [&_[data-streamdown=inline-code]]:px-1 [&_[data-streamdown=inline-code]]:py-px [&_[data-streamdown=inline-code]]:text-[11px] [&_[data-streamdown=inline-code]]:font-normal [&_[data-streamdown=inline-code]]:[overflow-wrap:anywhere]",
  "[&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-[11px]",
  "[&_a]:text-status-info [&_a]:underline-offset-2 [&_a]:[overflow-wrap:anywhere]",
  "[&_img]:inline-block [&_img]:max-w-full [&_table]:block [&_table]:overflow-x-auto [&_table]:text-xs",
);

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn(MARKDOWN, className)}>
      <Streamdown mode="static" controls={false} className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
        {children}
      </Streamdown>
    </div>
  );
}

/** A long body starts folded, with a fade and a "Show more". */
/**
 * A long body, folded to its first lines. The fold fades the text itself (a
 * mask), not a band painted over it, so it reads the same on a card, the
 * page, the side panel or a drawer, whatever colour is behind it.
 */
export function Folding({ body }: { body: string }) {
  const folds = foldsAt(body);
  const [open, setOpen] = useState(!folds);
  return (
    <div>
      <div className={cn(!open && "max-h-52 overflow-hidden [mask-image:linear-gradient(to_bottom,black_45%,transparent_95%)]")}>
        <Markdown>{body}</Markdown>
      </div>
      {folds && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className={cn(
            "flex w-full items-center justify-center gap-1 rounded-md border border-dashed py-1 text-xs text-muted-foreground transition-colors hover:border-solid hover:bg-muted/50 hover:text-foreground",
            "mt-1.5",
          )}
        >
          <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function SectionBlock({ title, count, children, action, defaultOpen = true }: { title: string; count?: number; children: ReactNode; action?: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-t">
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex flex-1 items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <ChevronDown className={cn("size-3.5 transition-transform", !open && "-rotate-90")} aria-hidden />
          {title}
          {count !== undefined && (
            <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal tabular-nums">
              {count}
            </Badge>
          )}
        </button>
        {action}
      </div>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  );
}

function MetaRow({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2 text-xs">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</span>
    </div>
  );
}

const None = ({ children = "None" }: { children?: ReactNode }) => <span className="text-muted-foreground">{children}</span>;

/**
 * Stands where a part of the PR that has its own read would be, when that
 * read failed: an empty list there would pass for a PR with nothing in it.
 */
export function PartUnread({ what, reason }: { what: string; reason: string | null }) {
  return (
    <div className="flex gap-2 rounded-lg border border-status-warn/40 bg-status-warn/10 px-3 py-2 text-xs">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-status-warn" aria-hidden />
      <p className="min-w-0 break-words">
        {what} could not be read{reason !== null && `: ${reason}`}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------- tab */

export function PullDetailPanel({
  project,
  number,
  repo,
  row,
  status = null,
  loop = null,
  repoUrl,
  tracker = pageTracker(),
  linked,
  open,
  alone = false,
  held,
}: {
  project: string;
  number: number;
  /** The key of its repository; absent for the project's home one. */
  repo?: string;
  /** The PR's row in the open list, drawn at once while the full read loads; null for a closed or merged PR. */
  row: PullRowView | null;
  /** What the backlog says of it, merged included, for when the full read is not there to. */
  status?: PullStatusView | null;
  /** The loop on it now, when the backlog names one. */
  loop?: string | null;
  repoUrl: string | null;
  /** Its project's tracker; the page's own when absent. Null is GitHub, as in a snapshot that names none. */
  tracker?: TrackerLinkView | null;
  linked: boolean;
  open: (tab: PanelTab) => void;
  /** Whether it stands on its own, with no list behind it to go back to. */
  alone?: boolean;
  /** The tab on show, for a caller that keeps it past this panel's life; its own when absent. */
  held?: HeldTab;
}) {
  const { read, refresh } = usePullDetail(project, number, repo);
  const own = useState<DetailTab>("summary");
  const [tab, setTab] = held ?? own;
  const detail = read.state === "loading" ? null : read.data;
  const href = detail?.url ?? pullHref(repoUrl, number, repo);
  const page = repoPage(repoUrl, repo);
  const busy = read.state === "loading";

  return (
    <>
      <DetailHeader
        back={alone ? null : () => open({ kind: "pulls" })}
        href={href}
        crumb={
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {page && <span className="truncate font-medium text-muted-foreground">{page.replace(/^https?:\/\/[^/]+\//, "")}</span>}
            <span className="font-mono text-foreground">#{number}</span>
          </span>
        }
      >
        <Tip content="Read it again">
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Refresh" onClick={refresh} disabled={busy}>
            <RotateCw className={cn("size-3.5", busy && "animate-spin")} />
          </Button>
        </Tip>
      </DetailHeader>
      <PullHeader number={number} detail={detail} row={row} merged={status?.state === "merged"} pending={busy} />
      {/* Above the tabs, so old data does not pass for current on any of them. */}
      <div className="shrink-0 px-4 pb-3 empty:hidden">
        <ReadNote read={read} />
      </div>
      {read.state === "error" && detail === null ? (
        read.status === NOT_RELAYED ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {(row !== null || status !== null) && <KnownPull row={row} status={status} loop={loop} tracker={tracker} linked={linked} open={open} />}
            <ElsewhereNote what="The description, the comments and the patch are" where="GitHub" href={href} />
          </div>
        ) : (
          <Unread message={read.message} where="GitHub" href={href} />
        )
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(value as DetailTab)} className="min-h-0 min-w-0 flex-1 gap-0">
          <PullTabs detail={detail} className="h-9 border-b" />
          <TabsContent value="summary" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {detail === null ? <BodySkeleton /> : <Summary detail={detail} tracker={tracker} linked={linked} open={open} />}
          </TabsContent>
          <TabsContent value="timeline" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {detail === null ? <BodySkeleton /> : <Timeline detail={detail} />}
          </TabsContent>
          <TabsContent value="code" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
            <Code project={project} number={number} repo={repo} threads={detail === null ? NO_THREADS : detail.threads} threadsProblem={detail?.problems.threads ?? null} active={tab === "code"} />
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}

/** The three tabs with their counts, in the panel and on a phone. */
export function PullTabs({ detail, className, tabClassName }: { detail: PullDetailView | null; className?: string; tabClassName?: string }) {
  return (
    <TabsList variant="line" className={cn("w-full shrink-0 justify-start gap-3 px-4", className)}>
      <TabsTrigger value="summary" className={cn("flex-none px-0 text-xs", tabClassName)}>
        Summary
      </TabsTrigger>
      <TabsTrigger value="timeline" className={cn("flex-none px-0 text-xs", tabClassName)}>
        Timeline
        {detail &&
          (detail.timeline === null ? (
            <CircleAlert className="size-3 text-status-warn" role="img" aria-label="could not be read" />
          ) : (
            <Count value={detail.timeline.length} />
          ))}
      </TabsTrigger>
      <TabsTrigger value="code" className={cn("flex-none px-0 text-xs", tabClassName)}>
        Code
        <Count value={detail?.changedFiles ?? null} />
      </TabsTrigger>
    </TabsList>
  );
}

function Count({ value }: { value: number | null }) {
  if (value === null) return null;
  return (
    <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal tabular-nums">
      {value}
    </Badge>
  );
}

/** The hosted dashboard's answer to a local-only read: the details need this machine's `gh` and tracker CLI. */
export const NOT_RELAYED = 403;

/** What the backlog alone knows of a PR, where its details are not relayed (#862): a merged one is only in its ticket's status. */
function KnownPull({
  row,
  status,
  loop,
  tracker,
  linked,
  open,
}: {
  row: PullRowView | null;
  status: PullStatusView | null;
  loop: string | null;
  tracker: TrackerLinkView | null;
  linked: boolean;
  open: (tab: PanelTab) => void;
}) {
  const state = row?.state ?? status?.state ?? null;
  const check = state === null || state === "merged" ? null : CHECK_LOOK[state];
  const review = row === null || row.review === null ? null : REVIEW_LOOK[row.review];
  const closes = row?.closes ?? (status === null ? [] : [status.issue]);
  return (
    <div className="space-y-0.5 border-t px-4 py-3">
      {row !== null && (
        <MetaRow icon={Bot} label="Agent">
          {loop === null ? <None /> : <span className="font-mono">{loop}</span>}
        </MetaRow>
      )}
      {check && (
        <MetaRow icon={ShieldCheck} label="Checks">
          <check.icon className={cn("size-3.5", check.tone)} aria-hidden />
          <span className="first-letter:uppercase">{check.word}</span>
        </MetaRow>
      )}
      {review && (
        <MetaRow icon={UserRound} label="Review">
          <review.icon className={cn("size-3.5", review.tone)} aria-hidden />
          {review.word}
        </MetaRow>
      )}
      {linked && closes.length > 0 && (
        <MetaRow icon={CircleDot} label="Tickets">
          {closes.map((issue) => (
            <Button key={issue} variant="outline" size="sm" className="h-7 px-2 font-mono text-xs" onClick={() => open({ kind: "ticket", number: issue })}>
              {refOn(tracker, issue)}
            </Button>
          ))}
        </MetaRow>
      )}
    </div>
  );
}

/** Where to read what the hosted dashboard does not carry. Nothing failed, so nothing here looks like it did. */
function ElsewhereNote({ what, where, href }: { what: string; where: string; href: string | null }) {
  return (
    <div className="space-y-3 border-t px-4 py-4">
      <p className="text-xs text-muted-foreground">{what} on the machine's own dashboard{href === null ? "." : `, and on ${where}.`}</p>
      {href !== null && <OpenOut where={where} href={href} />}
    </div>
  );
}

function OpenOut({ where, href }: { where: string; href: string }) {
  return (
    <Button variant="outline" size="sm" asChild>
      <a href={href} target="_blank" rel="noreferrer">
        Open {where === "the tracker" ? "" : "on "}{where}
      </a>
    </Button>
  );
}

function Unread({ message, where, href }: { message: string; where: string; href: string | null }) {
  return (
    <div className="grid flex-1 place-items-center p-6 text-center">
      <div className="max-w-64 space-y-3">
        <CircleAlert className="mx-auto size-5 text-muted-foreground" aria-hidden />
        <p className="text-xs text-muted-foreground">It could not be read: {message}</p>
        {href && <OpenOut where={where} href={href} />}
      </div>
    </div>
  );
}

export function BodySkeleton() {
  return (
    <div className="space-y-3 p-4">
      {[0, 1, 2, 3].map((index) => (
        <Skeleton key={index} className="h-6 w-full rounded-md" />
      ))}
      <Skeleton className="h-28 w-full rounded-lg" />
    </div>
  );
}

function PullHeader({
  number,
  detail,
  row,
  merged,
  pending,
}: {
  number: number;
  detail: PullDetailView | null;
  row: PullRowView | null;
  merged: boolean;
  pending: boolean;
}) {
  const now = useNow();
  const title = headerTitle(detail?.title || row?.title || null, pending, `#${number}`);
  const status = pullHeaderStatus(detail, row) ?? (merged ? "merged" : null);
  const look = status === null ? null : STATUS_LOOK[status];
  const head = detail?.head ?? row?.head ?? null;
  const size = detail ?? row;
  const updated = detail?.updatedAt ?? row?.updatedAt ?? null;
  return (
    <div className="shrink-0 space-y-2.5 px-4 pt-1 pb-3">
      {title === null ? <Skeleton className="h-5 w-3/4 rounded-md" /> : <h2 className="text-base leading-snug font-semibold">{title}</h2>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
        {look && (
          <Badge variant="outline" className={cn("gap-1 rounded-full", look.className)}>
            <look.icon className="size-3" aria-hidden />
            {look.word}
          </Badge>
        )}
        {detail?.author ? <Who actor={detail.author} /> : row?.author ? <span className="font-medium text-foreground">{row.author}</span> : null}
        {updated && (
          <>
            <Sep />
            <span>updated {shortAge(updated, now)} ago</span>
          </>
        )}
      </div>
      {head !== null && (
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">{detail?.base ?? "main"}</span>
          <span className="shrink-0 text-muted-foreground">←</span>
          <span className="truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">{head}</span>
          {size && (
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {detail && <span className="text-muted-foreground">{detail.changedFiles} files</span>}
              <Diffstat pull={size} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- summary */

function Summary({ detail, tracker, linked, open }: { detail: PullDetailView; tracker: TrackerLinkView | null; linked: boolean; open: (tab: PanelTab) => void }) {
  const tally = tallyChecks(detail.checks);
  const check = CHECK_LOOK[detail.state];
  const review = detail.review ? REVIEW_LOOK[detail.review] : null;
  const merge = detail.status === "open" && detail.mergeState ? MERGE_WORD[detail.mergeState] : undefined;
  const conversation = conversationCount(detail);
  return (
    <>
      <div className="space-y-0.5 px-4 py-3">
        <MetaRow icon={check.icon} label="Checks">
          <span className={cn("inline-flex items-center gap-1.5", check.tone)}>
            <check.icon className="size-3.5" aria-hidden />
            {checksLine(tally)}
          </span>
        </MetaRow>
        <MetaRow icon={ShieldCheck} label="Review">
          {review ? (
            <span className={cn("inline-flex items-center gap-1.5", review.tone)}>
              <review.icon className="size-3.5" aria-hidden />
              {review.word}
            </span>
          ) : (
            <None>None required</None>
          )}
        </MetaRow>
        <MetaRow icon={Users} label="Reviewers">
          {detail.reviewers.length === 0 ? (
            <None />
          ) : (
            detail.reviewers.map((reviewer) => {
              const verdict = reviewer.verdict ? VERDICT_LOOK[reviewer.verdict] : null;
              return (
                <Tip key={reviewer.login} content={`${displayLogin(reviewer.login)}: ${reviewer.requested ? "review requested" : (verdict?.word ?? "")}`}>
                  <span className="inline-flex items-center gap-1 rounded-full border py-0.5 pr-2 pl-0.5">
                    <Who actor={{ login: reviewer.login, bot: false }} size="xs" />
                    {reviewer.requested ? (
                      <CircleDot className="size-3 text-status-warn" aria-label="review requested" />
                    ) : (
                      verdict && <verdict.icon className={cn("size-3", verdict.tone)} aria-label={verdict.word} />
                    )}
                  </span>
                </Tip>
              );
            })
          )}
        </MetaRow>
        <MetaRow icon={Tag} label="Labels">
          {detail.labels.length === 0 ? <None /> : detail.labels.map((label) => <LabelChip key={label.name} label={label} />)}
        </MetaRow>
        <MetaRow icon={UserRound} label="Assignees">
          {detail.assignees.length === 0 ? <None /> : detail.assignees.map((actor) => <Who key={actor.login} actor={actor} size="xs" />)}
        </MetaRow>
        {merge && (
          <MetaRow icon={GitMerge} label="Merge">
            <span className={merge.tone}>{merge.word}</span>
          </MetaRow>
        )}
        {linked && (
          <MetaRow icon={Link2} label="Closes">
            {detail.closes.length === 0 ? (
              <None />
            ) : (
              detail.closes.map((issue) => (
                <button
                  key={issue}
                  type="button"
                  onClick={() => open({ kind: "ticket", number: issue })}
                  className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <TrackerIcon kind={kindOn(tracker)} className="size-3 text-muted-foreground" />
                  {refOn(tracker, issue)}
                </button>
              ))
            )}
          </MetaRow>
        )}
      </div>
      <SectionBlock title="Description">
        {detail.body.trim() === "" ? <p className="text-xs text-muted-foreground">No description.</p> : <Folding body={detail.body} />}
      </SectionBlock>
      <SectionBlock title="Checks" count={detail.checks.length}>
        <ChecksList checks={detail.checks} />
      </SectionBlock>
      <SectionBlock title="Comments" count={conversation ?? undefined}>
        <Conversation detail={detail} />
      </SectionBlock>
    </>
  );
}

/** Null while the review comments are unread: the comments alone would undercount. */
const conversationCount = (detail: PullDetailView): number | null => (detail.threads === null ? null : detail.comments.length + detail.threads.length);

/** Every comment and review thread, each a card. */
function Conversation({ detail }: { detail: PullDetailView }) {
  if (conversationCount(detail) === 0) return <p className="text-xs text-muted-foreground">No comments yet.</p>;
  return (
    <div className="space-y-3">
      {detail.threads === null && <PartUnread what="The review comments" reason={detail.problems.threads} />}
      {detail.comments.map((comment) => (
        <CommentCard key={`c:${comment.id}`} comment={comment} />
      ))}
      {detail.threads?.map((thread) => (
        <ThreadCard key={`t:${thread.id}`} thread={thread} showPath />
      ))}
    </div>
  );
}

function ChecksList({ checks }: { checks: readonly PullCheckView[] }) {
  if (checks.length === 0) return <p className="text-xs text-muted-foreground">No checks reported.</p>;
  return (
    <div className="overflow-hidden rounded-lg border">
      {checks.map((check, index) => {
        const look = RESULT_LOOK[check.result];
        const took = checkDuration(check);
        const body = (
          <>
            <look.icon className={cn("size-3.5 shrink-0", look.tone, check.result === "pending" && "animate-spin")} aria-label={look.word} />
            <span className="min-w-0 flex-1 truncate">
              {check.workflow && <span className="text-muted-foreground">{check.workflow} / </span>}
              {check.name}
            </span>
            {took && <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{took}</span>}
          </>
        );
        const className = cn("flex items-center gap-2 px-3 py-2 text-xs", index > 0 && "border-t");
        return check.url ? (
          <a key={`${check.name}:${index}`} href={check.url} target="_blank" rel="noreferrer" className={cn(className, "transition-colors hover:bg-muted/50")}>
            {body}
          </a>
        ) : (
          <div key={`${check.name}:${index}`} className={className}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

export function CommentCard({ comment, flat = false, github = true }: { comment: PullCommentView; flat?: boolean; github?: boolean }) {
  const now = useNow();
  const verdict = comment.verdict && comment.verdict !== "commented" ? VERDICT_LOOK[comment.verdict] : null;
  return (
    <article className={cn(!flat && "rounded-lg border bg-card shadow-xs")}>
      {/* Flat on a phone, the verdict or the age goes to a second line before the name is cut. */}
      <header
        className={cn(
          "flex items-center gap-2 text-xs",
          flat ? "pb-1.5 max-md:flex-wrap max-md:gap-y-0" : "border-b px-3 py-2",
        )}
      >
        <Who actor={comment.author} github={github} whole={flat} />
        {verdict && (
          <Badge variant="outline" className={cn("gap-1 rounded-full font-normal", verdict.tone)}>
            <verdict.icon className="size-3" aria-hidden />
            {verdict.word}
          </Badge>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className="text-muted-foreground tabular-nums">{shortAge(comment.at, now)}</span>
          {comment.url && (
            <a
              href={comment.url}
              target="_blank"
              rel="noreferrer"
              // A thumb's room around the icon, which stays in line with the text's right edge.
              className={cn("shrink-0 text-muted-foreground hover:text-foreground", flat && "max-md:-mr-2.5 max-md:-ml-2 max-md:flex max-md:size-8 max-md:items-center max-md:justify-center")}
              aria-label="Open on GitHub"
            >
              <Link2 className="size-3" />
            </a>
          )}
        </span>
      </header>
      <div className={cn(!flat && "px-3 py-2.5")}>
        {visibleText(comment.body) === "" ? <p className="text-xs text-muted-foreground">No text.</p> : <Folding body={comment.body} />}
      </div>
    </article>
  );
}

function ThreadCard({ thread, showPath = false }: { thread: PullThreadView; showPath?: boolean }) {
  const [root, ...replies] = thread.comments;
  const { dir, name } = splitPath(thread.path);
  return (
    <article className="overflow-hidden rounded-lg border bg-card shadow-xs">
      {showPath && (
        <div className="flex items-center gap-1.5 border-b bg-muted/40 px-3 py-1.5 font-mono text-[11px]">
          <FileCode className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">
            <span className="text-muted-foreground">{dir}</span>
            {name}
            {thread.line !== null && <span className="text-muted-foreground">:{thread.line}</span>}
          </span>
          {thread.outdated && (
            <Badge variant="outline" className="ml-auto h-4 rounded-full px-1.5 text-[10px] font-normal text-muted-foreground">
              Outdated
            </Badge>
          )}
        </div>
      )}
      {showPath && thread.hunk && <HunkQuote hunk={thread.hunk} />}
      <div className="space-y-3 px-3 py-2.5">
        {root && <CommentCard comment={root} flat />}
        {replies.length > 0 && (
          <div className="space-y-3 border-l-2 pl-3">
            {replies.map((reply) => (
              <CommentCard key={reply.id} comment={reply} flat />
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

/** The last few lines of the hunk a thread was left on: enough to say where. */
export const quotedLines = (hunk: string): string[] => hunk.split("\n").filter((line) => !line.startsWith("@@")).slice(-4);

function HunkQuote({ hunk }: { hunk: string }) {
  const lines = quotedLines(hunk);
  return (
    <pre className="overflow-x-auto border-b font-mono text-[11px] leading-5">
      {lines.map((line, index) => (
        <div
          key={index}
          className={cn("px-3 whitespace-pre", line.startsWith("+") && "bg-status-good/10", line.startsWith("-") && "bg-status-bad/10")}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

/* -------------------------------------------------------------- timeline */

const EVENT_LOOK: Record<PullEventView["kind"], { icon: LucideIcon; tone?: string }> = {
  committed: { icon: GitCommitHorizontal },
  commented: { icon: MessageSquare },
  reviewed: { icon: Eye },
  labeled: { icon: Tag },
  unlabeled: { icon: Tag },
  "review-requested": { icon: UserPlus },
  assigned: { icon: UserRound },
  renamed: { icon: Pencil },
  "force-pushed": { icon: Upload, tone: "text-status-warn" },
  ready: { icon: Eye, tone: "text-status-good" },
  draft: { icon: GitPullRequestDraft },
  referenced: { icon: Link2 },
  merged: { icon: GitMerge, tone: "text-status-done" },
  closed: { icon: GitPullRequestClosed, tone: "text-status-bad" },
  reopened: { icon: GitPullRequestArrow, tone: "text-status-good" },
  "head-deleted": { icon: GitBranch },
  "review-dismissed": { icon: CircleMinus },
  "base-changed": { icon: GitBranch },
};

/** Runs of commits drawn as one block, as GitHub does. */
type TimelineItem = { kind: "commits"; events: PullEventView[] } | { kind: "event"; event: PullEventView };

function timelineItems(events: readonly PullEventView[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const event of events) {
    const last = items.at(-1);
    if (event.kind === "committed" && last?.kind === "commits") last.events.push(event);
    else if (event.kind === "committed") items.push({ kind: "commits", events: [event] });
    else items.push({ kind: "event", event });
  }
  return items;
}

function Timeline({ detail }: { detail: PullDetailView }) {
  const now = useNow();
  const items = useMemo(() => timelineItems(detail.timeline ?? []), [detail.timeline]);
  if (detail.timeline === null) {
    return (
      <div className="p-4">
        <PartUnread what="The timeline" reason={detail.problems.timeline} />
      </div>
    );
  }
  if (items.length === 0) return <Quiet>Nothing has happened yet.</Quiet>;
  return (
    <ol className="relative px-4 py-4">
      <span className="absolute top-6 bottom-6 left-[1.6rem] w-px bg-border" aria-hidden />
      {items.map((item, index) => (
        <li key={index} className="relative flex gap-3 pb-4 last:pb-0">
          {item.kind === "commits" ? <CommitsItem events={item.events} now={now} /> : <EventItem event={item.event} now={now} />}
        </li>
      ))}
    </ol>
  );
}

export function Marker({ icon: Icon, tone, className }: { icon: LucideIcon; tone?: string | undefined; className?: string }) {
  return (
    <span className={cn("relative z-10 grid size-5 shrink-0 place-items-center rounded-full border bg-background", className)}>
      <Icon className={cn("size-3", tone ?? "text-muted-foreground")} aria-hidden />
    </span>
  );
}

export function When({ at, now }: { at: string | null; now: number }) {
  const age = shortAge(at, now);
  return age === null ? null : <span className="ml-auto shrink-0 pl-2 text-muted-foreground tabular-nums">{age}</span>;
}

function CommitsItem({ events, now }: { events: PullEventView[]; now: number }) {
  const authors = [...new Set(events.map((event) => event.actor?.login).filter((login): login is string => login !== undefined))];
  return (
    <>
      <Marker icon={GitCommitHorizontal} />
      <div className="min-w-0 flex-1 pt-0.5 text-xs">
        <p className="flex items-center text-muted-foreground">
          <span className="truncate">
            <span className="font-medium text-foreground">{authors.join(", ") || "someone"}</span> added {events.length} commit{events.length === 1 ? "" : "s"}
          </span>
          <When at={events.at(-1)?.at ?? null} now={now} />
        </p>
        <ul className="mt-1.5 overflow-hidden rounded-lg border">
          {events.map((event, index) => (
            <li key={`${event.ref}:${index}`} className={cn("flex items-center gap-2 px-2.5 py-1.5", index > 0 && "border-t")}>
              <span className="min-w-0 flex-1 truncate">{event.text}</span>
              {event.url ? (
                <a href={event.url} target="_blank" rel="noreferrer" className="shrink-0 font-mono text-[11px] text-muted-foreground hover:text-foreground">
                  {event.ref}
                </a>
              ) : (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{event.ref}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

const verdictOf = (event: PullEventView) => (event.kind === "reviewed" && event.verdict ? VERDICT_LOOK[event.verdict] : null);

/** An event's icon and its colour: a review's are its verdict's. */
export const eventLook = (event: PullEventView): { icon: LucideIcon; tone?: string } => verdictOf(event) ?? EVENT_LOOK[event.kind];

/** What happened, in words: the same on the desktop and on a phone, where a long label name wraps (`wholeLabel`). */
export function EventWords({ event, wholeLabel = false }: { event: PullEventView; wholeLabel?: boolean }) {
  const verdict = verdictOf(event);
  const who = <span className="font-medium text-foreground">{event.actor ? displayLogin(event.actor.login) : "someone"}</span>;
  let line: ReactNode;
  switch (event.kind) {
    case "commented":
      line = <>{who} commented</>;
      break;
    case "reviewed":
      line = (
        <>
          {who} {verdict === null || verdict.word === "Commented" ? "reviewed" : verdict.word.toLowerCase()}
        </>
      );
      break;
    case "labeled":
    case "unlabeled":
      line = (
        <>
          {who} {event.kind === "labeled" ? "added" : "removed"} {event.label ? <LabelChip label={event.label} whole={wholeLabel} /> : "a label"}
        </>
      );
      break;
    case "review-requested":
      line = (
        <>
          {who} asked <span className="font-medium text-foreground">{event.subject ? displayLogin(event.subject) : "someone"}</span> to review
        </>
      );
      break;
    case "assigned":
      line = (
        <>
          {who} assigned <span className="font-medium text-foreground">{event.subject ? displayLogin(event.subject) : "someone"}</span>
        </>
      );
      break;
    case "renamed":
      line = (
        <>
          {who} renamed it to <span className="text-foreground">{event.text}</span>
        </>
      );
      break;
    case "force-pushed":
      line = <>{who} force-pushed the branch</>;
      break;
    case "ready":
      line = <>{who} marked it ready for review</>;
      break;
    case "draft":
      line = <>{who} turned it back into a draft</>;
      break;
    case "referenced":
      line = (
        <>
          {who} mentioned it in{" "}
          {event.url ? (
            <a href={event.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
              #{event.ref} {event.text}
            </a>
          ) : (
            <span className="text-foreground">
              #{event.ref} {event.text}
            </span>
          )}
        </>
      );
      break;
    case "merged":
      line = (
        <>
          {who} merged it{event.ref && <span className="font-mono"> at {event.ref}</span>}
        </>
      );
      break;
    case "closed":
      line = <>{who} closed it</>;
      break;
    case "reopened":
      line = <>{who} reopened it</>;
      break;
    case "review-dismissed":
      line = <>{who} dismissed a review</>;
      break;
    case "head-deleted":
      line = <>{who} deleted the branch</>;
      break;
    case "base-changed":
      line = <>{who} changed the base branch</>;
      break;
    default:
      line = who;
  }
  return line;
}

function EventItem({ event, now }: { event: PullEventView; now: number }) {
  const look = eventLook(event);
  const card = (event.kind === "commented" || event.kind === "reviewed") && event.text !== null;
  return (
    <>
      <Marker icon={look.icon} tone={look.tone} />
      <div className="min-w-0 flex-1 pt-0.5 text-xs">
        <p className="flex items-center text-muted-foreground">
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            <EventWords event={event} />
          </span>
          <When at={event.at} now={now} />
        </p>
        {card && (
          <div className="mt-1.5 rounded-lg border bg-card px-3 py-2.5 shadow-xs">
            <Folding body={event.text!} />
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ code */

/** Files with more changed lines than this start folded. */
const OPEN_LINES = 400;

/** One shared list, so a render without threads does not place them again on every file. */
export const NO_THREADS: readonly PullThreadView[] = [];

/** One file of the patch, however it is drawn. */
export interface CodeFileProps {
  file: DiffFile;
  threads: readonly PullThreadView[];
  folded: boolean;
  toggle: () => void;
}

export function Code({
  project,
  number,
  repo,
  threads,
  threadsProblem,
  active,
  PhoneFile,
}: {
  project: string;
  number: number;
  repo: string | undefined;
  /** Null when they could not be read; empty while the PR itself is still loading, which is no failure to report. */
  threads: readonly PullThreadView[] | null;
  threadsProblem: string | null;
  active: boolean;
  /** Draws a file as a phone does (`pull-code-phone.tsx`): from edge to edge, and every one closed at first. */
  PhoneFile?: ComponentType<CodeFileProps>;
}) {
  const { read, refresh } = usePullDiff(project, number, repo, active);
  const patch = read.state === "loading" ? null : read.data;
  const files = useMemo(() => (patch ? parseDiff(patch.diff) : null), [patch]);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  if (read.state === "error" && patch === null) {
    return <Quiet>{read.status === NOT_RELAYED ? "The patch is read on the machine's own dashboard." : `The patch could not be read: ${read.message}`}</Quiet>;
  }
  if (files === null) return <BodySkeleton />;
  const phone = PhoneFile !== undefined;
  const unreadThreads = threads === null && <PartUnread what="The review comments" reason={threadsProblem} />;
  if (files.length === 0) {
    return (
      <>
        <div className={cn("space-y-3 px-3 pt-3 empty:hidden", phone && "px-4")}>
          <ReadNote read={read} />
          {unreadThreads}
        </div>
        <Quiet>{patch?.truncated ? "The patch is too large to show here. Open the PR's files on GitHub." : "No changes."}</Quiet>
      </>
    );
  }
  const isFolded = (file: DiffFile) => folded[file.path] ?? (phone || file.binary || file.additions + file.deletions > OPEN_LINES);
  const allOpen = files.every((file) => !isFolded(file));
  const top = (
    <>
      <ReadNote read={read} />
      {unreadThreads}
      <div className={cn("flex items-center gap-2 px-1 text-xs text-muted-foreground", phone && "px-0")}>
        <span>
          {files.length} file{files.length === 1 ? "" : "s"}
        </span>
        <Diffstat pull={{ additions: files.reduce((sum, file) => sum + file.additions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0) }} />
        <span className="flex-1" />
        <Button variant="ghost" size="sm" className={cn("h-7 text-xs", phone && "h-11")} onClick={() => setFolded(Object.fromEntries(files.map((file) => [file.path, allOpen])))}>
          {allOpen ? "Collapse all" : "Expand all"}
        </Button>
        <Tip content="Read the patch again">
          <Button variant="ghost" size="icon" className={cn("size-7", phone && "size-11")} aria-label="Refresh the patch" onClick={refresh}>
            <RotateCw className="size-3.5" />
          </Button>
        </Tip>
      </div>
      {patch?.truncated && (
        <p className="rounded-lg border border-status-warn/40 bg-status-warn/10 px-3 py-2 text-xs">The patch is large; it was cut, and the last files are missing.</p>
      )}
    </>
  );
  const FileView = PhoneFile ?? FileBlock;
  const blocks = files.map((file) => (
    <FileView
      key={file.path}
      file={file}
      threads={threads ?? NO_THREADS}
      folded={isFolded(file)}
      toggle={() => setFolded((current) => ({ ...current, [file.path]: !isFolded(file) }))}
    />
  ));
  if (phone) {
    return (
      <div className="min-w-0">
        <div className="space-y-2 px-4 py-2">{top}</div>
        <div className="divide-y divide-border border-y">{blocks}</div>
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-3 p-3">
      {top}
      {blocks}
    </div>
  );
}

function FileBlock({ file, threads, folded, toggle }: CodeFileProps) {
  const { placed, loose } = useMemo(() => threadsByLine(threads, file.path), [threads, file.path]);
  const look = FILE_LOOK[file.status];
  const { dir, name } = splitPath(file.path);
  const comments = [...placed.values()].reduce((sum, list) => sum + list.length, 0) + loose.length;
  return (
    <section className="min-w-0 overflow-hidden rounded-lg border bg-card shadow-xs">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!folded}
        className="sticky top-0 z-10 flex w-full items-center gap-2 border-b bg-muted/60 px-3 py-2 text-left text-xs backdrop-blur transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", !folded && "rotate-90")} aria-hidden />
        <Tip content={look.word}>
          <look.icon className={cn("size-3.5 shrink-0", look.tone)} aria-label={look.word} />
        </Tip>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={file.from ? `${file.from} → ${file.path}` : file.path}>
          <span className="text-muted-foreground">{dir}</span>
          {name}
        </span>
        {comments > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
            <MessageSquare className="size-3" aria-hidden />
            {comments}
          </span>
        )}
        <Diffstat pull={file} />
      </button>
      {!folded && (
        <div className="overflow-x-auto">
          {file.binary ? (
            <p className="px-3 py-3 text-xs text-muted-foreground">Binary file, not shown.</p>
          ) : file.hunks.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted-foreground">{file.status === "renamed" ? "Renamed without changes." : "No textual changes."}</p>
          ) : (
            <table className="min-w-full border-collapse font-mono text-[11px] leading-5">
              <tbody>
                {file.hunks.map((hunk, hunkIndex) => (
                  <HunkRows key={hunkIndex} hunk={hunk} placed={placed} />
                ))}
              </tbody>
            </table>
          )}
          {loose.length > 0 && (
            <div className="space-y-2 border-t bg-muted/30 p-3">
              <p className="text-[11px] text-muted-foreground">Comments on lines no longer in the diff</p>
              {loose.map((thread) => (
                <ThreadCard key={thread.id} thread={thread} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function HunkRows({ hunk, placed }: { hunk: DiffFile["hunks"][number]; placed: Map<string, PullThreadView[]> }) {
  return (
    <>
      <tr>
        <td colSpan={3} className="bg-status-info/10 px-3 py-0.5 whitespace-pre text-muted-foreground">
          {hunk.header}
        </td>
      </tr>
      {hunk.lines.map((line, index) => {
        // A removed line carries the old file's threads; any other line the new file's.
        const threads =
          line.kind === "del" ? (line.old === null ? undefined : placed.get(threadSlot("left", line.old))) : line.new === null ? undefined : placed.get(threadSlot("right", line.new));
        return (
          <FragmentRows key={index}>
            <tr className={cn(line.kind === "add" && "bg-status-good/10", line.kind === "del" && "bg-status-bad/10")}>
              <td className="w-px border-r px-2 text-right text-muted-foreground/60 tabular-nums select-none">{line.old ?? ""}</td>
              <td className="w-px border-r px-2 text-right text-muted-foreground/60 tabular-nums select-none">{line.new ?? ""}</td>
              <td className={cn("px-2 whitespace-pre", line.kind === "note" && "text-muted-foreground italic")}>
                <span className={cn("mr-2 select-none", line.kind === "add" ? "text-status-good" : line.kind === "del" ? "text-status-bad" : "text-transparent")}>
                  {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                </span>
                {line.text}
              </td>
            </tr>
            {threads && (
              <tr>
                <td colSpan={3} className="border-y bg-muted/30 p-2 font-sans">
                  <div className="max-w-xl space-y-2">
                    {threads.map((thread) => (
                      <ThreadCard key={thread.id} thread={thread} />
                    ))}
                  </div>
                </td>
              </tr>
            )}
          </FragmentRows>
        );
      })}
    </>
  );
}

function FragmentRows({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/* ---------------------------------------------------------------- ticket */

export function TicketDetailPanel({
  project,
  number,
  row,
  doneTitle = null,
  repoUrl,
  tracker = pageTracker(),
  pulls,
  status,
  open,
  alone = false,
}: {
  project: string;
  number: number;
  /** Its row in the backlog census, while it is open; null for a closed ticket. */
  row: TicketRow | null;
  /** Its title when the backlog's tree holds it as closed, for when the full read is not there to say so. */
  doneTitle?: string | null;
  repoUrl: string | null;
  /** Its project's tracker; the page's own when absent. Null is GitHub, as in a snapshot that names none. */
  tracker?: TrackerLinkView | null;
  /** The open PRs, when a PR names the tickets it closes on this tracker (GitHub); null elsewhere. */
  pulls: PullRowView[] | null;
  /** The newest PR the backlog ties to it, open or merged. */
  status: PullStatusView | null;
  open: (tab: PanelTab) => void;
  /** Whether it stands on its own, with no list behind it to go back to. */
  alone?: boolean;
}) {
  const { read, refresh } = useTicketDetail(project, number);
  // Only a GitHub tracker's people have GitHub pictures.
  const onGitHub = kindOn(tracker) === "github";
  const now = useNow();
  const detail = read.state === "loading" ? null : read.data;
  const busy = read.state === "loading";
  // Skeletons only while the first read is out; after a failed one the title is the number and the rest says it was not read.
  const pending = read.state === "loading";
  const href = detail?.url ?? hrefOn(tracker, repoUrl, number);
  const title = headerTitle(detail?.title || row?.title || doneTitle, pending, refOn(tracker, number));

  const linked = useMemo(
    () => linkedPulls({ number, pulls, status, urls: detail?.pullRequests ?? [], repoUrl, repos: repositories() }),
    [pulls, status, detail, number, repoUrl],
  );

  // A comment holding only the loops' hidden markers draws as an empty card: leave it out, and say how many.
  const comments = detail === null ? null : detail.comments.filter((comment) => visibleText(comment.body) !== "");
  const markers = detail === null || comments === null ? 0 : detail.comments.length - comments.length;
  const closed = detail === null ? doneTitle !== null && row === null : detail.state === "closed";
  const notRelayed = read.state === "error" && detail === null && read.status === NOT_RELAYED;
  const where = whereOf({ kind: "ticket", number }, kindOn(tracker));
  const look = closed
    ? detail?.closedAs === "canceled"
      ? { icon: CircleMinus, word: "Cancelled", className: "border-border bg-muted text-muted-foreground" }
      : { icon: CircleCheck, word: "Done", className: "border-status-done/40 bg-status-done/10 text-status-done" }
    : row
      ? { icon: GROUP_ICON[row.group].icon, word: TICKET_GROUP_WORD[row.group], className: cn("border-border", GROUP_ICON[row.group].tone) }
      : { icon: CircleDot, word: "Open", className: "border-status-good/40 bg-status-good/10 text-status-good" };
  const note = row ? ticketNote(row, tracker) : null;

  return (
    <>
      <DetailHeader
        back={alone ? null : () => open({ kind: "tickets" })}
        href={href}
        crumb={
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <TrackerIcon kind={kindOn(tracker)} className="size-3" />
            <span className="font-mono text-foreground">{detail?.ref ?? refOn(tracker, number)}</span>
          </span>
        }
      >
        {href !== null && (
          <OpenTicketIn
            project={project}
            number={number}
            ticket={{ ref: detail?.ref ?? refOn(tracker, number), title: detail?.title || row?.title || doneTitle || "", url: href }}
            repoUrl={repoPage(repoUrl, row?.repo)}
          />
        )}
        <Tip content="Read it again">
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Refresh" onClick={refresh} disabled={busy}>
            <RotateCw className={cn("size-3.5", busy && "animate-spin")} />
          </Button>
        </Tip>
      </DetailHeader>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="space-y-2.5 px-4 pt-1 pb-3">
          {title === null ? <Skeleton className="h-5 w-3/4 rounded-md" /> : <h2 className="text-base leading-snug font-semibold">{title}</h2>}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
            {(detail !== null || row !== null || closed) && (
              <Badge variant="outline" className={cn("gap-1 rounded-full", look.className)}>
                <look.icon className="size-3" aria-hidden />
                {look.word}
              </Badge>
            )}
            {detail?.author && <Who actor={{ login: detail.author, bot: false }} github={onGitHub} />}
            {closed && detail?.closedAt && (
              <>
                <Sep />
                <span>closed {shortAge(detail.closedAt, now)} ago</span>
              </>
            )}
          </div>
          {row?.spec && (
            <button
              type="button"
              onClick={() => open({ kind: "ticket", number: row.spec!.number })}
              className="flex max-w-full items-center gap-1.5 rounded-md text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <span className="shrink-0">Under</span>
              <span className="shrink-0 font-mono">{refOn(tracker, row.spec.number)}</span>
              <span className="truncate">{row.spec.title}</span>
            </button>
          )}
        </div>
        <div className="px-4 pb-3 empty:hidden">
          <ReadNote read={read} />
        </div>
        {notRelayed ? (
          <>
            {row !== null && (
              <div className="space-y-0.5 border-t px-4 py-3">
                <CensusRows row={row} note={note} />
              </div>
            )}
            {linked.length > 0 && (
              <SectionBlock title="Pull requests" count={linked.length}>
                <TicketPulls pulls={linked} open={open} />
              </SectionBlock>
            )}
            <ElsewhereNote what="The description, the labels and the comments are" where={where} href={href} />
          </>
        ) : read.state === "error" && detail === null && row === null ? (
          <Unread message={read.message} where={where} href={href} />
        ) : (
          <>
            {read.state === "error" && detail === null && (
              <div className="mx-4 mb-3 flex gap-2 rounded-lg border border-status-warn/40 bg-status-warn/10 px-3 py-2 text-xs">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-status-warn" aria-hidden />
                <p>The ticket's details could not be read: {read.message}</p>
              </div>
            )}
            <div className="space-y-0.5 border-t px-4 py-3">
              {row && <CensusRows row={row} note={note} />}
              {detail?.status && detail.status.toLowerCase() !== detail.state && (
                <MetaRow icon={CircleDashed} label="Status">
                  {detail.status}
                </MetaRow>
              )}
              <MetaRow icon={Tag} label="Labels">
                {detail === null ? (
                  pending ? <Skeleton className="h-4 w-24 rounded-md" /> : <None>Unknown</None>
                ) : detail.labels.length === 0 ? (
                  <None />
                ) : (
                  detail.labels.map((label) => (
                    <Badge key={label} variant="outline" className="rounded-full font-normal">
                      {label}
                    </Badge>
                  ))
                )}
              </MetaRow>
              <MetaRow icon={UserRound} label="Assignees">
                {detail === null ? (
                  pending ? <Skeleton className="h-4 w-20 rounded-md" /> : <None>Unknown</None>
                ) : detail.assignees.length === 0 ? (
                  <None />
                ) : (
                  detail.assignees.map((login) => <Who key={login} actor={{ login, bot: false }} size="xs" github={onGitHub} />)
                )}
              </MetaRow>
            </div>
            <SectionBlock title="Pull requests" count={linked.length}>
              {linked.length === 0 ? (
                <p className="text-xs text-muted-foreground">None linked.</p>
              ) : (
                <TicketPulls pulls={linked} open={open} />
              )}
            </SectionBlock>
            <SectionBlock title="Description">
              {detail === null ? (
                pending ? <BodySkeleton /> : <p className="text-xs text-muted-foreground">Not read.</p>
              ) : detail.body.trim() === "" ? (
                <p className="text-xs text-muted-foreground">No description.</p>
              ) : (
                <Folding body={detail.body} />
              )}
            </SectionBlock>
            <SectionBlock title="Comments" count={comments?.length}>
              {detail === null || comments === null ? (
                pending ? <BodySkeleton /> : <p className="text-xs text-muted-foreground">Not read.</p>
              ) : comments.length === 0 ? (
                <p className="text-xs text-muted-foreground">{markers > 0 ? "Only the loops' hidden markers." : "No comments yet."}</p>
              ) : (
                <div className="space-y-3">
                  {comments.map((comment, index) => (
                    <CommentCard
                      key={index}
                      github={onGitHub}
                      comment={{
                        id: String(index),
                        author: comment.author === null ? null : { login: comment.author, bot: comment.author.endsWith("[bot]") },
                        body: comment.body,
                        at: comment.at,
                        url: null,
                        verdict: null,
                      }}
                    />
                  ))}
                  {markers > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {markers} more from the loops: hidden markers only, nothing to read.
                    </p>
                  )}
                </div>
              )}
            </SectionBlock>
          </>
        )}
      </div>
    </>
  );
}

/** What the backlog census says of an open ticket: who is on it, and why it sits where it does. */
function CensusRows({ row, note }: { row: TicketRow; note: string | null }) {
  const repo = ticketRepo(row.repo);
  return (
    <>
      {repo !== null && (
        <MetaRow icon={FolderGit2} label="Repository">
          <span className="font-mono">{repo}</span>
        </MetaRow>
      )}
      <MetaRow icon={Bot} label="Agent">
        {row.loop ? <span className="font-mono">{row.loop}</span> : <None>Unclaimed</None>}
      </MetaRow>
      {note && (
        <MetaRow icon={CircleDot} label="Why">
          <span className="text-muted-foreground">{note}</span>
        </MetaRow>
      )}
    </>
  );
}

function TicketPulls({ pulls, open }: { pulls: TicketPull[]; open: (tab: PanelTab) => void }) {
  return (
    <div className="space-y-1.5">
      {pulls.map((pull) => (
        <TicketPullCard key={tabKey({ kind: "pull", ...pull })} pull={pull} open={open} />
      ))}
    </div>
  );
}

function TicketPullCard({ pull, open }: { pull: TicketPull; open: (tab: PanelTab) => void }) {
  const check = pull.state ? CHECK_LOOK[pull.state] : null;
  return (
    <button
      type="button"
      onClick={() => open(pullTab(pull.number, pull.repo))}
      className="flex w-full items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left shadow-xs transition-colors hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      {pull.state === "merged" ? (
        <GitMerge className="size-3.5 shrink-0 text-status-done" aria-hidden />
      ) : pull.row?.draft ? (
        <GitPullRequestDraft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <GitPullRequestArrow className="size-3.5 shrink-0 text-status-good" aria-hidden />
      )}
      <RepoChip repo={pullRepo(pull.repo)} />
      <span className="shrink-0 font-mono text-xs text-muted-foreground">#{pull.number}</span>
      <span className="min-w-0 flex-1 truncate text-sm">{pull.row?.title ?? (pull.state === "merged" ? "Merged" : "Pull request")}</span>
      {check && pull.state !== "merged" && <check.icon className={cn("size-3 shrink-0", check.tone)} aria-label={check.word} />}
      {pull.row && <Diffstat pull={pull.row} />}
    </button>
  );
}
