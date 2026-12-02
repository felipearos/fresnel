/**
 * The project side panel: the tracker's tickets and the open pull requests,
 * beside whatever page is open, so a ticket or PR can be checked without
 * leaving it. Each ticket or PR opens as its own tab, like a browser; the
 * Tickets and PRs lists are tabs too, and every tab can be closed.
 *
 * It only looks: everything here comes from the frontier read the Backlog page
 * already polls (`useFrontier`), and every action is a link out.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Ban,
  Bot,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  ExternalLink,
  FileDiff,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestDraft,
  Hand,
  LoaderCircle,
  PanelRightClose,
  Plus,
  Search,
  Ticket,
  X,
  type LucideIcon,
} from "lucide-react";

import { OPEN_PULLS_LIMIT, type FrontierRead, type PullRowView, type PullState } from "../contracts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { issueHref, issueRef, trackerKind } from "./issue-link";
import type { Read } from "./query-reads";
import {
  closeTab,
  matches,
  openTab,
  pullGroups,
  PULL_GROUP_WORD,
  restorePanel,
  shortAge,
  TICKET_GROUP_WORD,
  TICKET_GROUPS,
  ticketRows,
  type PanelState,
  type PanelTab,
  type PullGroup,
  type TicketGroup,
  type TicketRow,
} from "./side-panel-model";
import { TrackerMark } from "./tracker-marks";
import { Tip } from "./tip";
import { useFrontier } from "./use-reads";
import { typingOrBusy } from "./key-guard";

/* ------------------------------------------------------------------ state */

const STORAGE_KEY = "ralph.dashboard.sidePanel";

const readPanel = (key: string): PanelState => {
  try {
    return restorePanel(window.localStorage.getItem(key));
  } catch {
    return restorePanel(null);
  }
};

/**
 * The panel's tabs and whether it is open, kept per project in this browser.
 * The state is held with the key it belongs to, so the first render after a
 * project switch already shows that project's tabs, and an update can never
 * write one project's tabs under another's key.
 */
export function usePanelState(project: string): [PanelState, (next: (state: PanelState) => PanelState) => void] {
  const key = `${STORAGE_KEY}.${project}`;
  const [held, setHeld] = useState(() => ({ key, state: readPanel(key) }));
  const state = held.key === key ? held.state : readPanel(key);
  if (held.key !== key) setHeld({ key, state });
  const update = useCallback(
    (next: (state: PanelState) => PanelState) =>
      setHeld((current) => {
        const value = next(current.key === key ? current.state : readPanel(key));
        try {
          window.localStorage.setItem(key, JSON.stringify(value));
        } catch {
          // Private windows and blocked storage: the panel still works, it just forgets.
        }
        return { key, state: value };
      }),
    [key],
  );
  return [state, update];
}

/* ------------------------------------------------------------------ looks */

const TRACKER_WORD = { github: "GitHub Issues", linear: "Linear", jira: "Jira", local: "Tickets" } as const;

function TrackerIcon({ className }: { className?: string }) {
  const kind = trackerKind();
  if (kind === "local") return <Ticket className={className} aria-hidden />;
  return <TrackerMark kind={kind} className={className} />;
}

const GROUP_ICON: Record<TicketGroup, { icon: LucideIcon; tone: string }> = {
  "needs-you": { icon: Hand, tone: "text-status-warn" },
  blocked: { icon: Ban, tone: "text-status-bad" },
  "in-flight": { icon: LoaderCircle, tone: "text-factory-wait" },
  ready: { icon: CircleDot, tone: "text-status-good" },
  waiting: { icon: CircleDashed, tone: "text-muted-foreground" },
};

const CHECK_LOOK: Record<PullState, { icon: LucideIcon; tone: string; word: string }> = {
  failing: { icon: CircleX, tone: "text-status-bad", word: "a check failed" },
  testing: { icon: LoaderCircle, tone: "text-status-warn", word: "checks running" },
  green: { icon: CircleCheck, tone: "text-status-good", word: "checks passed" },
  queued: { icon: GitMerge, tone: "text-status-good", word: "in the merge queue" },
  merged: { icon: GitMerge, tone: "text-status-done", word: "merged" },
  open: { icon: CircleDashed, tone: "text-muted-foreground", word: "no checks yet" },
};

const REVIEW_LOOK = {
  approved: { icon: Check, tone: "text-status-good", word: "Approved" },
  "changes-requested": { icon: FileDiff, tone: "text-status-bad", word: "Changes requested" },
  "review-required": { icon: CircleDashed, tone: "text-muted-foreground", word: "Review required" },
} as const;

const PULL_GROUP_LOOK: Record<PullGroup, { icon: LucideIcon; tone: string }> = {
  failing: CHECK_LOOK.failing,
  review: REVIEW_LOOK["changes-requested"],
  ready: CHECK_LOOK.green,
  testing: CHECK_LOOK.testing,
  unchecked: CHECK_LOOK.open,
  drafts: { icon: GitPullRequestDraft, tone: "text-muted-foreground" },
};

/** The time rows measure their age against, moved on once a minute so an open panel's ages keep up. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function PullIcon({ pull, className }: { pull: Pick<PullRowView, "draft">; className?: string }) {
  return pull.draft ? (
    <GitPullRequestDraft className={cn("text-muted-foreground", className)} aria-hidden />
  ) : (
    <GitPullRequestArrow className={cn("text-status-good", className)} aria-hidden />
  );
}

/* ------------------------------------------------------------------ panel */

export type TrackerState = "loading" | "failed" | "known";

/**
 * The panel for one project. The frontier is read only while the panel is
 * mounted, so a closed panel costs no poll beyond what the open page already makes.
 */
export function ProjectSidePanel(props: {
  project: string;
  /**
   * Whether this project's snapshot has set the tracker links: still loading,
   * failed before it ever answered, or known. Until known a ticket's prefix
   * and link would be the last project's.
   */
  tracker: TrackerState;
  repoUrl: string | null;
  state: PanelState;
  setState: (next: (state: PanelState) => PanelState) => void;
}) {
  const { project, ...rest } = props;
  return <SidePanel {...rest} frontier={useFrontier(project).read} />;
}

export function SidePanel({
  tracker,
  repoUrl,
  frontier,
  state,
  setState,
}: {
  tracker: TrackerState;
  repoUrl: string | null;
  frontier: Read<FrontierRead | null>;
  state: PanelState;
  setState: (next: (state: PanelState) => PanelState) => void;
}) {
  const data = frontier.state === "loading" ? null : frontier.data;
  const pulls = data?.pulls ?? null;
  // A PR names the GitHub issues it closes; only on a GitHub-tracked project are those the panel's tickets.
  const linked = trackerKind() === "github";
  const tickets = useMemo(() => (data?.view ? ticketRows(data.view, linked ? data.prs : null) : null), [data, linked]);
  const open = useCallback((tab: PanelTab) => setState((current) => openTab(current, tab)), [setState]);
  const tab = state.active === null ? null : (state.tabs[state.active] ?? null);
  const failing = pulls?.some((pull) => !pull.draft && pull.state === "failing") ?? false;

  // Escape from a ticket or PR goes back to its list.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || typingOrBusy(event)) return;
      if (tab?.kind === "ticket") open({ kind: "tickets" });
      if (tab?.kind === "pull") open({ kind: "pulls" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, open]);

  let body: ReactNode;
  if (tab === null) body = <Launcher open={open} />;
  else if (tracker === "failed") body = <Quiet>This project could not be read, so its tracker is unknown. The panel retries with the page.</Quiet>;
  else if (frontier.state === "loading" || tracker === "loading") body = <ListSkeleton />;
  else if (tab.kind === "tickets") body = <TicketList rows={tickets} problem={data?.problem ?? null} open={open} />;
  else if (tab.kind === "pulls") body = <PullList pulls={pulls} problem={data?.pullsProblem ?? null} tickets={tickets} linked={linked} open={open} />;
  else if (tab.kind === "ticket") {
    body = <TicketDetail row={tickets?.find((row) => row.number === tab.number) ?? null} number={tab.number} repoUrl={repoUrl} pulls={linked ? pulls : null} open={open} />;
  } else body = <PullDetail pull={pulls?.find((row) => row.number === tab.number) ?? null} number={tab.number} repoUrl={repoUrl} linked={linked} open={open} />;

  return (
    <aside aria-label="Side panel" className="flex h-full min-w-0 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <div role="tablist" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {state.tabs.map((each, index) => (
            <PanelTabButton
              key={`${each.kind}:${"number" in each ? each.number : ""}`}
              tab={each}
              active={index === state.active}
              dot={each.kind === "pulls" && failing}
              pulls={pulls}
              tickets={tickets}
              onSelect={() => setState((current) => ({ ...current, active: index }))}
              onClose={() => setState((current) => closeTab(current, index))}
            />
          ))}
        </div>
        <DropdownMenu>
          <Tip content="Open a list">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Open a list">
                <Plus className="size-4" />
              </Button>
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => open({ kind: "tickets" })}>
              <TrackerIcon className="size-3.5" />
              {TRACKER_WORD[trackerKind()]}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open({ kind: "pulls" })}>
              <GitPullRequestArrow />
              Pull requests
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tip content={<>Close panel <Kbd>]</Kbd></>}>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label="Close panel"
            onClick={() => setState((current) => ({ ...current, open: false }))}
          >
            <PanelRightClose className="size-4" />
          </Button>
        </Tip>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {body}
      </div>
    </aside>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ml-1 border px-1 font-mono text-[10px] text-muted-foreground">{children}</kbd>;
}

function PanelTabButton({
  tab,
  active,
  dot,
  pulls,
  tickets,
  onSelect,
  onClose,
}: {
  tab: PanelTab;
  active: boolean;
  dot: boolean;
  pulls: PullRowView[] | null;
  tickets: TicketRow[] | null;
  onSelect: () => void;
  onClose: () => void;
}) {
  let icon: ReactNode;
  let title: string;
  if (tab.kind === "tickets") {
    icon = <TrackerIcon className="size-3" />;
    title = TRACKER_WORD[trackerKind()];
  } else if (tab.kind === "pulls") {
    icon = <GitPullRequestArrow className="size-3" aria-hidden />;
    title = "Pull requests";
  } else if (tab.kind === "pull") {
    const pull = pulls?.find((row) => row.number === tab.number);
    icon = pull ? <PullIcon pull={pull} className="size-3" /> : <GitPullRequestArrow className="size-3" aria-hidden />;
    title = `#${tab.number}`;
  } else {
    const row = tickets?.find((each) => each.number === tab.number);
    const look = row ? GROUP_ICON[row.group] : GROUP_ICON.waiting;
    icon = <look.icon className={cn("size-3", look.tone)} aria-hidden />;
    title = issueRef(tab.number);
  }
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={0}
      title={title}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          onClose();
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1) onClose();
      }}
      className={cn(
        "group/tab flex h-7 max-w-40 shrink-0 cursor-pointer items-center gap-1 pr-2 pl-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <span className="grid size-4 shrink-0 place-items-center">
        <span className="grid place-items-center group-hover/tab:hidden">{icon}</span>
        <button
          type="button"
          aria-label={`Close ${title}`}
          className="hidden size-4 place-items-center hover:bg-muted group-hover/tab:grid"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X className="size-3" />
        </button>
      </span>
      <span className={cn("truncate", tab.kind === "ticket" || tab.kind === "pull" ? "font-mono" : "")}>{title}</span>
      {dot && <span className="size-1.5 shrink-0 rounded-full bg-status-bad" aria-label="a PR is failing" />}
    </div>
  );
}

function Launcher({ open }: { open: (tab: PanelTab) => void }) {
  return (
    <div className="grid flex-1 place-items-center p-6">
      <div className="w-full max-w-60">
        <p className="mb-2 px-2.5 text-sm text-muted-foreground">Open a list</p>
        <button type="button" onClick={() => open({ kind: "tickets" })} className="flex h-8 w-full items-center gap-2.5 px-2.5 text-sm hover:bg-accent/60">
          <TrackerIcon className="size-3.5 text-muted-foreground" />
          {TRACKER_WORD[trackerKind()]}
        </button>
        <button type="button" onClick={() => open({ kind: "pulls" })} className="flex h-8 w-full items-center gap-2.5 px-2.5 text-sm hover:bg-accent/60">
          <GitPullRequestArrow className="size-3.5 text-muted-foreground" />
          Pull requests
        </button>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3 p-3">
      <Skeleton className="h-8 w-full" />
      {[0, 1, 2, 3, 4].map((index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-4 py-10 text-center text-xs text-muted-foreground">{children}</p>;
}

/* ------------------------------------------------------------------ lists */

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && !event.defaultPrevented && !typingOrBusy(event)) {
        event.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="flex h-8 min-w-0 flex-1 items-center gap-2 border border-transparent bg-input/40 px-2.5 text-muted-foreground focus-within:border-border">
      <Search className="size-3.5 shrink-0" aria-hidden />
      <input
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onChange("");
            event.currentTarget.blur();
          }
        }}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
      />
      <Kbd>/</Kbd>
    </label>
  );
}

function GroupHeader({ icon, label, count }: { icon: ReactNode; label: string; count: number }) {
  return (
    <div className="flex items-center gap-2 px-1 pt-3 pb-1 text-xs font-medium text-muted-foreground/80">
      {icon}
      {label}
      <span className="font-mono font-normal text-muted-foreground/50">{count}</span>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

function Row({ glyph, onClick, line1, line2 }: { glyph: ReactNode; onClick: () => void; line1: ReactNode; line2: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full gap-2 px-2 py-1.5 text-left hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none">
      <span className="flex w-4 shrink-0 justify-center pt-0.5">{glyph}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">{line1}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">{line2}</span>
      </span>
    </button>
  );
}

const Sep = () => <span className="text-muted-foreground/40">·</span>;

function Diffstat({ pull }: { pull: Pick<PullRowView, "additions" | "deletions"> }) {
  return (
    <span className="shrink-0 font-mono text-[11px]">
      <span className="text-status-good">+{pull.additions}</span> <span className="text-status-bad">−{pull.deletions}</span>
    </span>
  );
}

function TicketList({ rows, problem, open }: { rows: TicketRow[] | null; problem: string | null; open: (tab: PanelTab) => void }) {
  const [query, setQuery] = useState("");
  if (rows === null) return <Quiet>{problem ?? "The tracker could not be read."}</Quiet>;
  const shown = rows.filter((row) => matches(query, issueRef(row.number), row.number, row.title, row.loop));
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 p-3 pb-1">
        <SearchBox value={query} onChange={setQuery} placeholder={`Search ${TRACKER_WORD[trackerKind()]}`} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shown.length === 0 && <Quiet>{rows.length === 0 ? "No open tickets." : "No ticket matches."}</Quiet>}
        {TICKET_GROUPS.map((group) => {
          const inGroup = shown.filter((row) => row.group === group);
          if (inGroup.length === 0) return null;
          const look = GROUP_ICON[group];
          return (
            <section key={group}>
              <GroupHeader icon={<look.icon className={cn("size-3.5", look.tone)} aria-hidden />} label={TICKET_GROUP_WORD[group]} count={inGroup.length} />
              {inGroup.map((row) => (
                <Row
                  key={row.number}
                  onClick={() => open({ kind: "ticket", number: row.number })}
                  glyph={<look.icon className={cn("size-3.5", look.tone)} aria-hidden />}
                  line1={
                    <>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">{issueRef(row.number)}</span>
                      <span className="truncate text-sm">{row.title}</span>
                    </>
                  }
                  line2={
                    <>
                      {row.loop ? (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Bot className="size-3" aria-hidden />
                          {row.loop}
                        </span>
                      ) : (
                        <span className="truncate">{ticketNote(row) ?? "Unclaimed"}</span>
                      )}
                      {row.pull && (
                        <>
                          <Sep />
                          <span className={cn("inline-flex items-center gap-1 font-mono", CHECK_LOOK[row.pull.state].tone)}>
                            <GitPullRequestArrow className="size-3" aria-hidden />#{row.pull.pr}
                          </span>
                        </>
                      )}
                      {row.spec && (
                        <>
                          <Sep />
                          <span className="truncate">{row.spec.title ?? issueRef(row.spec.number)}</span>
                        </>
                      )}
                    </>
                  }
                />
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}

const HUMAN_WORD = {
  "ready-for-human": "Triaged for a person",
  "needs-info": "Waiting on its reporter",
  held: "Held out of scope",
  untriaged: "Untriaged",
} as const;

/** One short line saying why a ticket no loop is on sits where it does. */
function ticketNote(row: TicketRow): string | null {
  if (row.human !== null) return HUMAN_WORD[row.human];
  if (row.stuck !== null) return `Stuck: ${row.stuck}`;
  if (row.blockers.length > 0) return `Blocked by ${row.blockers.map(issueRef).join(", ")}`;
  return row.detail;
}

function PullList({
  pulls,
  problem,
  tickets,
  linked,
  open,
}: {
  pulls: PullRowView[] | null;
  problem: string | null;
  tickets: TicketRow[] | null;
  linked: boolean;
  open: (tab: PanelTab) => void;
}) {
  const [query, setQuery] = useState("");
  const now = useNow();
  if (pulls === null) return <Quiet>The pull requests could not be read{problem ? `: ${problem}` : "."}</Quiet>;
  const shown = pulls.filter((pull) => matches(query, pull.number, pull.title, pull.head, pull.author));
  const titleOf = (issue: number) => tickets?.find((row) => row.number === issue)?.title;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 p-3 pb-1">
        <SearchBox value={query} onChange={setQuery} placeholder="Search pull requests" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shown.length === 0 && <Quiet>{pulls.length === 0 ? "No open pull requests." : "No pull request matches."}</Quiet>}
        {pulls.length >= OPEN_PULLS_LIMIT && (
          <p className="px-1 pt-2 text-[11px] text-muted-foreground">The newest {OPEN_PULLS_LIMIT} open pull requests; older ones are not listed.</p>
        )}
        {pullGroups(shown).map(({ group, rows }) => (
          <section key={group}>
            <GroupHeader
              icon={(() => {
                const look = PULL_GROUP_LOOK[group];
                return <look.icon className={cn("size-3.5", look.tone)} aria-hidden />;
              })()}
              label={PULL_GROUP_WORD[group]}
              count={rows.length}
            />
            {rows.map((pull) => {
              const check = CHECK_LOOK[pull.state];
              const review = pull.review ? REVIEW_LOOK[pull.review] : null;
              return (
                <Row
                  key={pull.number}
                  onClick={() => open({ kind: "pull", number: pull.number })}
                  glyph={<PullIcon pull={pull} className="size-3.5" />}
                  line1={
                    <>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">#{pull.number}</span>
                      <span className="truncate text-sm">{pull.title}</span>
                      <check.icon className={cn("size-3 shrink-0", check.tone)} aria-label={check.word} />
                      {review && <review.icon className={cn("size-3 shrink-0", review.tone)} aria-label={review.word} />}
                      <span className="ml-auto">
                        <Diffstat pull={pull} />
                      </span>
                    </>
                  }
                  line2={
                    <>
                      {pull.author && <span className="shrink-0 font-mono">{pull.author}</span>}
                      {linked && pull.closes.length > 0 && (
                        <>
                          <Sep />
                          <span className="truncate" title={pull.closes.map((issue) => titleOf(issue) ?? issueRef(issue)).join(", ")}>
                            {pull.closes.map(issueRef).join(", ")}
                          </span>
                        </>
                      )}
                      <Sep />
                      <span className="truncate font-mono text-muted-foreground/70">{pull.head}</span>
                      <span className="ml-auto shrink-0 tabular-nums text-muted-foreground/70">{shortAge(pull.updatedAt, now)}</span>
                    </>
                  }
                />
              );
            })}
          </section>
        ))}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- details */

function DetailHeader({ back, crumb, href, children }: { back: () => void; crumb: ReactNode; href: string | null; children?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 pr-3 pl-2 text-xs">
      <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Back to the list" onClick={back}>
        <ArrowLeft className="size-3.5" />
      </Button>
      {crumb}
      {href && (
        <a href={href} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground" aria-label="Open in a new tab">
          <ExternalLink className="size-3" />
        </a>
      )}
      <span className="flex-1" />
      {children}
    </div>
  );
}

function Props({ rows }: { rows: [LucideIcon, string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-1 px-4 pb-3 text-xs">
      {rows.map(([Icon, label, value]) => (
        <div key={label} className="contents">
          <dt className="flex min-h-6 items-center gap-1.5 text-muted-foreground">
            <Icon className="size-3.5" aria-hidden />
            {label}
          </dt>
          <dd className="flex min-h-6 min-w-0 flex-wrap items-center gap-1.5">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [shut, setShut] = useState(false);
  return (
    <section className="border-t border-border/60">
      <button
        type="button"
        onClick={() => setShut(!shut)}
        aria-expanded={!shut}
        className="sticky top-0 flex w-full items-center gap-1.5 bg-background px-4 py-3 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={cn("size-3 transition-transform", shut && "-rotate-90")} aria-hidden />
        {title}
        {count !== undefined && <span className="font-mono font-normal text-muted-foreground/50">{count}</span>}
      </button>
      {!shut && <div className="px-4 pb-4 text-sm">{children}</div>}
    </section>
  );
}

/** A number the panel holds no row for: closed, merged or not read yet. Its page is still a click away. */
function Gone({ what, back, href }: { what: string; back: () => void; href: string | null }) {
  return (
    <>
      <DetailHeader back={back} crumb={<span className="font-mono">{what}</span>} href={href} />
      <Quiet>{what} is no longer open, or has not been read yet.</Quiet>
    </>
  );
}

function TicketDetail({
  row,
  number,
  repoUrl,
  pulls,
  open,
}: {
  row: TicketRow | null;
  number: number;
  repoUrl: string | null;
  pulls: PullRowView[] | null;
  open: (tab: PanelTab) => void;
}) {
  const back = () => open({ kind: "tickets" });
  if (row === null) return <Gone what={issueRef(number)} back={back} href={issueHref(repoUrl, number)} />;
  const look = GROUP_ICON[row.group];
  const linked = (pulls ?? []).filter((pull) => pull.closes.includes(row.number));
  const note = ticketNote(row);
  return (
    <>
      <DetailHeader
        back={back}
        href={issueHref(repoUrl, row.number)}
        crumb={
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <TrackerIcon className="size-3" />
            <span className="font-mono text-foreground">{issueRef(row.number)}</span>
          </span>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-4 pt-1 pb-3">
          <h2 className="text-base leading-snug font-semibold">{row.title}</h2>
          {row.spec && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Under <span className="font-mono">{issueRef(row.spec.number)}</span> {row.spec.title}
            </p>
          )}
        </div>
        <Props
          rows={[
            [look.icon, "Status", <span className={cn("inline-flex items-center gap-1.5", look.tone)}><look.icon className="size-3.5" aria-hidden />{TICKET_GROUP_WORD[row.group]}</span>],
            [Bot, "Agent", row.loop ? <span className="font-mono">{row.loop}</span> : <span className="text-muted-foreground">Unclaimed</span>],
            ...(note ? [[CircleDot, "Why", <span className="text-muted-foreground">{note}</span>] as [LucideIcon, string, ReactNode]] : []),
          ]}
        />
        {pulls !== null && (
        <Section title="Pull requests" count={linked.length}>
          {linked.length === 0 && <p className="text-xs text-muted-foreground">None open.</p>}
          <div className="space-y-1">
            {linked.map((pull) => {
              const check = CHECK_LOOK[pull.state];
              return (
                <button
                  key={pull.number}
                  type="button"
                  onClick={() => open({ kind: "pull", number: pull.number })}
                  className="flex w-full items-center gap-2 border border-border/60 px-2.5 py-2 text-left hover:bg-accent/60"
                >
                  <PullIcon pull={pull} className="size-3.5" />
                  <span className="font-mono text-xs text-muted-foreground">#{pull.number}</span>
                  <span className="truncate text-sm">{pull.title}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[11px]">
                    <check.icon className={cn("size-3", check.tone)} aria-label={check.word} />
                    <Diffstat pull={pull} />
                  </span>
                </button>
              );
            })}
          </div>
        </Section>
        )}
      </div>
    </>
  );
}

function PullDetail({
  pull,
  number,
  repoUrl,
  linked,
  open,
}: {
  pull: PullRowView | null;
  number: number;
  repoUrl: string | null;
  linked: boolean;
  open: (tab: PanelTab) => void;
}) {
  const back = () => open({ kind: "pulls" });
  const now = useNow();
  if (pull === null) return <Gone what={`#${number}`} back={back} href={repoUrl === null ? null : `${repoUrl}/pull/${number}`} />;
  const check = CHECK_LOOK[pull.state];
  const review = pull.review ? REVIEW_LOOK[pull.review] : null;
  const href = repoUrl ? `${repoUrl}/pull/${pull.number}` : null;
  return (
    <>
      <DetailHeader
        back={back}
        href={href}
        crumb={
          <span className="inline-flex items-center gap-1.5">
            {repoUrl && <span className="font-medium text-muted-foreground">{repoUrl.replace(/^https?:\/\/[^/]+\//, "")}</span>}
            <span className={cn("font-mono", pull.draft ? "text-muted-foreground" : "text-status-good")}>#{pull.number}</span>
          </span>
        }
      >
        {href && (
          <Button variant="outline" size="sm" className="h-7 text-xs" asChild>
            <a href={`${href}/files`} target="_blank" rel="noreferrer">
              <FileDiff className="size-3.5" />
              Files
            </a>
          </Button>
        )}
      </DetailHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-4 pt-1 pb-3">
          <h2 className="text-base leading-snug font-semibold">{pull.title}</h2>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {pull.author && <span className="font-mono text-foreground">{pull.author}</span>}
            <Sep />
            {pull.draft ? "Draft" : "Open"}
            {pull.updatedAt && (
              <>
                <Sep />
                updated {shortAge(pull.updatedAt, now)} ago
              </>
            )}
          </p>
          <p className="mt-3 flex items-center gap-2 font-mono text-xs text-muted-foreground/80">
            <span className="truncate">{pull.head}</span>
            <span className="ml-auto">
              <Diffstat pull={pull} />
            </span>
          </p>
        </div>
        <Props
          rows={[
            [check.icon, "Checks", <span className={cn("inline-flex items-center gap-1.5", check.tone)}><check.icon className="size-3.5" aria-hidden />{check.word}</span>],
            [Check, "Review", review ? <span className={cn("inline-flex items-center gap-1.5", review.tone)}><review.icon className="size-3.5" aria-hidden />{review.word}</span> : <span className="text-muted-foreground">None required</span>],
          ]}
        />
        {linked && (
        <Section title="Closes" count={pull.closes.length}>
            {pull.closes.length === 0 && <p className="text-xs text-muted-foreground">No linked ticket.</p>}
            <div className="space-y-1">
              {pull.closes.map((issue) => (
                <button
                  key={issue}
                  type="button"
                  onClick={() => open({ kind: "ticket", number: issue })}
                  className="flex w-full items-center gap-2 border border-border/60 px-2.5 py-2 text-left hover:bg-accent/60"
                >
                  <TrackerIcon className="size-3.5 text-muted-foreground" />
                  <span className="font-mono text-xs">{issueRef(issue)}</span>
                </button>
              ))}
            </div>
          </Section>
        )}
      </div>
    </>
  );
}
