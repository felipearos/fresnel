/**
 * The project side panel: the tracker's tickets and the open pull requests,
 * beside whatever page is open, so a ticket or PR can be checked without
 * leaving it. Each ticket or PR opens as its own tab, like a browser; the
 * Tickets and PRs lists are tabs too, and every tab can be closed, with Delete
 * or Backspace as well. `/` searches the list shown, and Escape goes back from
 * a ticket or PR to its list. `]`, which toggles the panel, is `app.tsx`'s.
 *
 * It only looks: everything here comes from the frontier read the Backlog page
 * already polls (`useFrontier`), and every action is a link out.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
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
  RotateCw,
  Search,
  Ticket,
  X,
  type LucideIcon,
} from "lucide-react";

import { OPEN_PULLS_LIMIT, type FrontierRead, type PullRowView, type PullState, type TrackerLinkView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { isMobileNow, useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { ActorChip } from "./actor-line";
import type { ActorLoop } from "./blocked-model";
import { issueRef, pageTracker, pullsNameTickets, refOn, trackerKind } from "./issue-link";
import { Loading } from "./loading";
import type { AddressTab } from "./panel-address";
import type { Read } from "./query-reads";
import { pullRead, ticketRead } from "./reads";
import { pullRepo, pullTab, repositories, ticketRepo } from "./repositories";
import { RepoChip } from "./label";
import {
  closeTab,
  focusAfterClose,
  loopOfPull,
  matches,
  openTab,
  pullGroups,
  PULL_GROUP_WORD,
  restorePanel,
  shortAge,
  tabKey,
  tabKeyTarget,
  TICKET_GROUP_WORD,
  TICKET_GROUPS,
  ticketRows,
  type PanelState,
  type PanelTab,
  type PullGroup,
  type TicketGroup,
  type TicketRow,
} from "./side-panel-model";
import { readTickets, type Tickets } from "./ticket-read";
import { TrackerMark } from "./tracker-marks";
import { Tip } from "./tip";
import { useFrontier, usePullDetail, useReadBusy, useTicketDetail } from "./use-reads";
import { lazyNamed } from "./lazy";
import type { DetailTab } from "./pull-detail";

/*
 * The PR tab carries the Markdown renderer and the diff view, so it is its own
 * chunk, fetched the first time a PR tab opens. Import it only through here.
 * While it loads, the tab draws a detail's frame, not a list's: the panel that
 * replaces it is a detail.
 */
const PullDetailPanel = lazyNamed(() => import("./pull-detail"), "PullDetailPanel", <DetailLoading kind="pull" />);
const TicketDetailPanel = lazyNamed(() => import("./pull-detail"), "TicketDetailPanel", <DetailLoading kind="ticket" />);
const TicketPhone = lazyNamed(() => import("./ticket-phone"), "TicketPhone", <PhoneLoading what="ticket" />);
const PullPhone = lazyNamed(() => import("./pull-phone"), "PullPhone", <PhoneLoading what="pull request" />);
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

export function TrackerIcon({ kind = trackerKind(), className }: { kind?: TrackerLinkView["kind"]; className?: string }) {
  if (kind === "local") return <Ticket className={className} aria-hidden />;
  return <TrackerMark kind={kind} className={className} />;
}

export const GROUP_ICON: Record<TicketGroup, { icon: LucideIcon; tone: string }> = {
  "needs-you": { icon: Hand, tone: "text-status-warn" },
  blocked: { icon: Ban, tone: "text-status-bad" },
  "in-flight": { icon: LoaderCircle, tone: "text-factory-wait" },
  ready: { icon: CircleDot, tone: "text-status-good" },
  waiting: { icon: CircleDashed, tone: "text-muted-foreground" },
};

export const CHECK_LOOK: Record<PullState, { icon: LucideIcon; tone: string; word: string }> = {
  failing: { icon: CircleX, tone: "text-status-bad", word: "a check failed" },
  testing: { icon: LoaderCircle, tone: "text-status-warn", word: "checks running" },
  green: { icon: CircleCheck, tone: "text-status-good", word: "checks passed" },
  queued: { icon: GitMerge, tone: "text-status-good", word: "in the merge queue" },
  merged: { icon: GitMerge, tone: "text-status-done", word: "merged" },
  open: { icon: CircleDashed, tone: "text-muted-foreground", word: "no checks yet" },
};

export const REVIEW_LOOK = {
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
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function PullIcon({ pull, className }: { pull: Pick<PullRowView, "draft">; className?: string }) {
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
  /** The project's roster, which decides who acts next on a ticket; null until it is read. */
  loops: readonly ActorLoop[] | null;
  /** When the roster was read, the clock the Backlog judges a park by too; null until it is. */
  nowMs: number | null;
  repoUrl: string | null;
  state: PanelState;
  setState: (next: (state: PanelState) => PanelState) => void;
}) {
  const { project, ...rest } = props;
  return <SidePanel {...rest} project={project} frontier={useFrontier(project).read} />;
}

/** What the frontier read knows: the open tickets, and whether its PRs name them. */
function useKnown(
  frontier: Read<FrontierRead | null>,
  tracker: TrackerState,
  loops: readonly ActorLoop[] | null,
  nowMs: number | null,
): { data: FrontierRead | null; linked: boolean; joined: Tickets | null; tickets: TicketRow[] | null } {
  const data = frontier.state === "loading" ? null : frontier.data;
  // Until this project's read has named its tracker, the global one may be another project's.
  const kind = tracker === "known" ? trackerKind() : null;
  const joined = useMemo(
    () => (data === null ? null : readTickets(data, { tracker: kind, loops, nowMs: nowMs ?? Date.parse(data.readAt) })),
    [data, kind, loops, nowMs],
  );
  const tickets = useMemo(() => (data?.view && joined !== null ? ticketRows(joined) : null), [data, joined]);
  // A PR names the GitHub issues it closes; only on a GitHub-tracked project are those the panel's tickets.
  return { data, linked: pullsNameTickets(kind), joined, tickets };
}

export function SidePanel({
  project,
  tracker,
  loops,
  nowMs,
  repoUrl,
  frontier,
  state,
  setState,
}: {
  project: string;
  tracker: TrackerState;
  loops: readonly ActorLoop[] | null;
  /** When the roster was read, the clock the Backlog judges a park by too; null until it is. */
  nowMs: number | null;
  repoUrl: string | null;
  frontier: Read<FrontierRead | null>;
  state: PanelState;
  setState: (next: (state: PanelState) => PanelState) => void;
}) {
  const { data, linked, joined, tickets } = useKnown(frontier, tracker, loops, nowMs);
  const pulls = data?.pulls ?? null;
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

  const base = useId();
  const panelId = `${base}-panel`;
  // A repository's key holds no character an id cannot.
  const tabId = (each: PanelTab) => `${base}-${tabKey(each).replaceAll(":", "-")}`;
  const tablist = useRef<HTMLDivElement>(null);
  const launcherFirst = useRef<HTMLButtonElement>(null);
  /** Whether the tab just closed held focus, which the browser drops with it. */
  const closedFocused = useRef(false);

  // Focus follows the shown tab only when it was on the tabs already: never out of a field, nor on mount.
  useEffect(() => {
    const lost = closedFocused.current;
    closedFocused.current = false;
    if (!lost && !tablist.current?.contains(document.activeElement)) return;
    const target = focusAfterClose(state);
    if (target === "launcher") launcherFirst.current?.focus();
    else tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus();
  }, [state]);

  let body: ReactNode;
  if (tab === null) body = <Launcher open={open} first={launcherFirst} />;
  else if (tab.kind === "pull" || tab.kind === "ticket") {
    body = <Detail project={project} tab={tab} repoUrl={repoUrl} data={data} joined={joined} tickets={tickets} linked={linked} open={open} />;
  } else if (tracker === "failed") body = <Quiet>This project could not be read, so its tracker is unknown. The panel retries with the page.</Quiet>;
  else if (frontier.state === "loading" || tracker === "loading") body = <ListLoading tickets={tab.kind === "tickets"} />;
  else if (tab.kind === "tickets") body = <TicketList rows={tickets} problem={data?.problem ?? null} open={open} />;
  else if (tab.kind === "pulls") body = <PullList pulls={pulls} problem={data?.pullsProblem ?? null} tickets={tickets} linked={linked} open={open} />;

  return (
    <aside aria-label="Side panel" className="flex h-full min-w-0 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <div ref={tablist} role="tablist" aria-label="Open tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
          {state.tabs.map((each, index) => (
            <PanelTabButton
              key={tabKey(each)}
              id={tabId(each)}
              panelId={panelId}
              tab={each}
              active={index === state.active}
              dot={each.kind === "pulls" && failing}
              pulls={pulls}
              tickets={tickets}
              onSelect={() => setState((current) => ({ ...current, active: index }))}
              onMove={(key) => {
                const target = tabKeyTarget(key, index, state.tabs.length);
                if (target === null) return false;
                setState((current) => ({ ...current, active: target }));
                return true;
              }}
              onClose={(wrapper) => {
                closedFocused.current = wrapper?.contains(document.activeElement) ?? false;
                setState((current) => closeTab(current, index));
              }}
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
      <div
        className="flex min-h-0 flex-1 flex-col"
        {...(tab !== null && { role: "tabpanel", id: panelId, "aria-labelledby": tabId(tab) })}
      >
        {body}
      </div>
    </aside>
  );
}

/** One ticket or PR in full, with what the project's frontier read already knows of it. All projects draws it in a sheet of its own (#1026). */
export function Detail({
  project,
  tab,
  repoUrl,
  tracker,
  data,
  joined,
  tickets,
  linked,
  open,
  alone,
  phone = false,
  bar,
}: {
  project: string;
  tab: AddressTab;
  repoUrl: string | null;
  /** The project's tracker; the page's own when absent. Null is GitHub, as in a snapshot that names none. */
  tracker?: TrackerLinkView | null;
  data: FrontierRead | null;
  /** The project's tickets as `readTickets` joins them, for what `tickets`, the panel's rows, leave out. */
  joined: Tickets | null;
  tickets: TicketRow[] | null;
  linked: boolean;
  open: (tab: PanelTab) => void;
  alone?: boolean;
  /** Under 768px, where the sheet has an order of its own (#1015, #1016). */
  phone?: boolean;
  /** On a phone, whether the ticket's own foot shows. */
  bar?: boolean;
}) {
  const pulls = data?.pulls ?? null;
  // Each reads its PR or ticket on its own: a failed or slow project read costs it only what the lists know.
  if (tab.kind === "pull") {
    const row = pulls?.find((pull) => pull.number === tab.number && pull.repo === tab.repo) ?? null;
    return (
      <PullTab
        key={tabKey(tab)}
        project={project}
        number={tab.number}
        repo={tab.repo}
        row={row}
        status={linked ? (data?.prs?.find((pull) => pull.pr === tab.number && pull.repo === tab.repo) ?? null) : null}
        loop={row !== null && tickets !== null ? loopOfPull(row, tickets, linked) : null}
        tickets={linked ? tickets : null}
        repoUrl={repoUrl}
        tracker={tracker}
        linked={linked}
        open={open}
        alone={alone}
        phone={phone}
      />
    );
  }
  const ties = joined?.tied(tab.number);
  const ticket = {
    project,
    number: tab.number,
    row: tickets?.find((row) => row.number === tab.number) ?? null,
    doneTitle: joined?.closed(tab.number)?.title ?? null,
    repoUrl,
    tracker,
    pulls: linked ? pulls : null,
    status: ties?.pull ?? ties?.landed ?? null,
    open,
  };
  return phone ? <TicketPhone key={`ticket:${tab.number}`} {...ticket} bar={bar} /> : <TicketDetailPanel key={`ticket:${tab.number}`} {...ticket} alone={alone} />;
}

/** The tab is held here, above both looks: a phone turned on its side keeps the one it had. */
function PullTab({ phone, alone, tickets, ...pull }: Omit<ComponentProps<typeof PullPhone>, "held"> & { phone: boolean; alone?: boolean }) {
  const held = useState<DetailTab>("summary");
  return phone ? <PullPhone {...pull} tickets={tickets} held={held} /> : <PullDetailPanel {...pull} alone={alone} held={held} />;
}

/* ------------------------------------------------------------------ sheet */

/**
 * A ticket or PR over the whole screen, where the page has no room for the
 * panel beside it (#862). It shows one at a time, the one the address names:
 * what it links to takes its place, and there are no tabs and no lists.
 */
export function PanelSheet({
  tab,
  open,
  onClose,
  ...rest
}: {
  project: string;
  tracker: TrackerState;
  loops: readonly ActorLoop[] | null;
  /** When the roster was read, the clock the Backlog judges a park by too; null until it is. */
  nowMs: number | null;
  repoUrl: string | null;
  /** What to show; null closes the sheet. */
  tab: AddressTab | null;
  open: (tab: AddressTab) => void;
  onClose: () => void;
}) {
  // The last one stays drawn while the sheet slides out.
  const [held, setHeld] = useState(tab);
  if (tab !== null && tab !== held) setHeld(tab);
  /** What had focus when it opened: with no trigger of its own, Radix would drop focus on the page's top. */
  const opener = useRef<Element | null>(null);
  const phone = useIsMobile();
  return (
    <Sheet open={tab !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-panel-sheet
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          opener.current = document.activeElement;
          // The sheet itself, or a phone draws a ring around the first button of its bar. Asked as the
          // focus lands, so a window resized since the last render gets the right one.
          if (!isMobileNow()) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        }}
        // Every breakpoint: a tablet or a narrow window gets the whole screen too.
        className="w-full max-w-none gap-0 bg-background outline-none sm:max-w-none"
      >
        {held !== null && <SheetDetail {...rest} tab={held} open={open} phone={phone} />}
      </SheetContent>
    </Sheet>
  );
}

/** The sheet's own bar and body. Apart, so the frontier is read only while a sheet is open. */
function SheetDetail({
  project,
  tracker,
  loops,
  nowMs,
  repoUrl,
  tab,
  open,
  phone,
}: {
  project: string;
  tracker: TrackerState;
  loops: readonly ActorLoop[] | null;
  /** When the roster was read, the clock the Backlog judges a park by too; null until it is. */
  nowMs: number | null;
  repoUrl: string | null;
  tab: AddressTab;
  open: (tab: AddressTab) => void;
  phone: boolean;
}) {
  const { read } = useFrontier(project);
  const { data, linked, joined, tickets } = useKnown(read, tracker, loops, nowMs);
  const openDetail = useCallback((next: PanelTab) => "number" in next && open(next), [open]);
  return (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between border-b pr-2 pl-4 max-md:pr-1">
        <SheetTitle className="text-sm max-md:min-w-0 max-md:flex-1 max-md:truncate">
          {tab.kind === "ticket" ? "Ticket" : "Pull request"}
          {phone && <> {tab.kind === "ticket" ? <TicketRef project={project} number={tab.number} /> : `#${tab.number}`}</>}
        </SheetTitle>
        {phone && (tab.kind === "ticket" ? <TicketRefresh key={tabKey(tab)} project={project} number={tab.number} /> : <PullRefresh key={tabKey(tab)} project={project} number={tab.number} repo={tab.repo} />)}
        <SheetClose asChild>
          <Button variant="ghost" size="sm" className="text-muted-foreground max-md:h-11 max-md:px-3">
            <X className="size-4" />
            Close
          </Button>
        </SheetClose>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Detail project={project} tab={tab} repoUrl={repoUrl} data={data} joined={joined} tickets={tickets} linked={linked} open={openDetail} alone phone={phone} />
      </div>
    </>
  );
}

/** Each reads what the body under the bar reads: the same address is one read, so this asks for nothing more. */
function TicketRef({ project, number }: { project: string; number: number }) {
  const { read } = useTicketDetail(project, number);
  // The tracker's own spelling first: the page may not know its prefix yet.
  return <>{(read.state === "loading" ? null : read.data)?.ref ?? issueRef(number)}</>;
}

function TicketRefresh({ project, number }: { project: string; number: number }) {
  const { refresh } = useTicketDetail(project, number);
  return <RefreshButton refresh={refresh} busy={useReadBusy(ticketRead(project, number))} />;
}

function PullRefresh({ project, number, repo }: { project: string; number: number; repo?: string }) {
  const { refresh } = usePullDetail(project, number, repo);
  return <RefreshButton refresh={refresh} busy={useReadBusy(pullRead(project, number, repo))} />;
}

function RefreshButton({ refresh, busy }: { refresh: () => void; busy: boolean }) {
  return (
    // Not `disabled` while it reads: a button that is takes the focus off itself.
    <Button variant="ghost" size="icon" className="size-11 text-muted-foreground" aria-label="Refresh" aria-busy={busy} onClick={() => !busy && refresh()}>
      <RotateCw className={cn(busy && "animate-spin")} />
    </Button>
  );
}

/** A ticket or pull request on a phone while its chunk loads: the sheet's bar is there already. */
function PhoneLoading({ what }: { what: string }) {
  return (
    <Loading label={`Loading the ${what}…`} className="space-y-3 px-4 py-3">
      <Skeleton className="h-6 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-28 w-full" />
    </Loading>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      data-slot="kbd"
      className="pointer-events-none ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none"
    >
      {children}
    </kbd>
  );
}

function PanelTabButton({
  id,
  panelId,
  tab,
  active,
  dot,
  pulls,
  tickets,
  onSelect,
  onMove,
  onClose,
}: {
  id: string;
  panelId: string;
  tab: PanelTab;
  active: boolean;
  dot: boolean;
  pulls: PullRowView[] | null;
  tickets: TicketRow[] | null;
  onSelect: () => void;
  /** Move to the tab `key` names; false when it names none. */
  onMove: (key: string) => boolean;
  /** Close it; `wrapper` is the tab's element, to tell whether it holds focus. */
  onClose: (wrapper: HTMLElement | null) => void;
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
    const pull = pulls?.find((row) => row.number === tab.number && row.repo === tab.repo);
    icon = pull ? <PullIcon pull={pull} className="size-3" /> : <GitPullRequestArrow className="size-3" aria-hidden />;
    title = tab.repo === undefined ? `#${tab.number}` : `${tab.repo}#${tab.number}`;
  } else {
    const row = tickets?.find((each) => each.number === tab.number);
    const look = row ? GROUP_ICON[row.group] : GROUP_ICON.waiting;
    icon = <look.icon className={cn("size-3", look.tone)} aria-hidden />;
    title = issueRef(tab.number);
  }
  return (
    <div
      role="presentation"
      className="group/tab relative max-w-40 shrink-0"
      // A middle press would focus the tab, out of the field the operator types in, before the click closes it.
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1) onClose(event.currentTarget);
      }}
    >
      <button
        type="button"
        role="tab"
        id={id}
        aria-selected={active}
        // One panel shows whichever tab is active, so only that tab controls it.
        aria-controls={active ? panelId : undefined}
        aria-keyshortcuts="Delete"
        tabIndex={active ? 0 : -1}
        title={title}
        onClick={onSelect}
        onKeyDown={(event) => {
          // Alt+Left is the browser's Back, and the like.
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          // Backspace too: it is the key a Mac labels delete.
          if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            // Focus moves to the next tab, so a held key would close them all.
            if (!event.repeat) onClose(event.currentTarget.parentElement);
          } else if (onMove(event.key)) event.preventDefault();
        }}
        className={cn(
          "flex h-7 w-full max-w-40 cursor-pointer items-center gap-1 rounded-md border border-transparent pr-6 pl-1 text-xs font-medium transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
          active
            ? "border-border bg-background text-foreground shadow-xs dark:border-input dark:bg-input/30"
            : "text-muted-foreground group-hover/tab:bg-muted group-hover/tab:text-foreground",
        )}
      >
        {/* Always drawn: a ticket and a PR on GitHub are both `#n`, and only the icon tells them apart. */}
        <span className="grid size-4 shrink-0 place-items-center">{icon}</span>
        <span className={cn("truncate", tab.kind === "ticket" || tab.kind === "pull" ? "font-mono" : "")}>{title}</span>
        {dot && <span className="size-1.5 shrink-0 rounded-full bg-status-bad" aria-label="a PR is failing" />}
      </button>
      <button
        type="button"
        aria-label={`Close ${title}`}
        tabIndex={active ? 0 : -1}
        className={cn(
          "absolute top-1/2 right-1 grid size-4 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground transition-[color,background-color,opacity] outline-none hover:bg-muted-foreground/15 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          // Faded, not removed, so it can still take focus.
          !active &&
            "pointer-events-none opacity-0 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
        )}
        onClick={(event) => onClose(event.currentTarget.parentElement)}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

function Launcher({ open, first }: { open: (tab: PanelTab) => void; first: Ref<HTMLButtonElement> }) {
  return (
    <div className="grid flex-1 place-items-center p-6">
      <div className="w-full max-w-60">
        <p className="mb-2 px-2.5 text-sm text-muted-foreground">Open a list</p>
        <button
          ref={first}
          type="button"
          onClick={() => open({ kind: "tickets" })}
          // Closing the last tab puts focus here: an Enter still held from that close must not open a list.
          onKeyDown={(event) => {
            if (event.repeat && event.key === "Enter") event.preventDefault();
          }}
          className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <TrackerIcon className="size-3.5 text-muted-foreground" />
          {TRACKER_WORD[trackerKind()]}
        </button>
        <button type="button" onClick={() => open({ kind: "pulls" })} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
          <GitPullRequestArrow className="size-3.5 text-muted-foreground" />
          Pull requests
        </button>
      </div>
    </div>
  );
}

/**
 * A list tab before the frontier (or the tracker) answers: the list's own
 * frame (its search box) at once, and placeholders only where its group
 * header and rows go.
 */
function ListLoading({ tickets }: { tickets: boolean }) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 p-3 pb-1">
        <SearchBoxPlaceholder placeholder={tickets ? `Search ${TRACKER_WORD[trackerKind()]}` : "Search pull requests"} />
      </div>
      <Loading label={tickets ? "Loading the tickets…" : "Loading the pull requests…"} className="min-h-0 flex-1 overflow-hidden px-2 pb-4">
        <div className="flex items-center gap-2 px-2 pt-3 pb-1">
          <Skeleton className="size-3.5 rounded-full" />
          <Skeleton className="h-3 w-20" />
          <span className="h-px flex-1 bg-border/60" />
        </div>
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="flex gap-2 px-2 py-1.5">
            <div className="flex w-4 shrink-0 justify-center pt-0.5">
              <Skeleton className="size-3.5 rounded-full" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-3.5", index % 2 === 0 ? "w-3/4" : "w-1/2")} />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </Loading>
    </>
  );
}

/** The detail panels' sections, in their order: known before the chunk that draws them is. */
const DETAIL_PARTS = { pull: ["Summary", "Timeline", "Code"], ticket: ["Labels", "Assignees"] } as const;

/**
 * A PR or ticket tab while its chunk loads, the first time one opens. The
 * fallback is fixed when the chunk is declared, so it cannot know the number
 * or how to go back: it draws the header's frame with the back button
 * disabled, the PR's tab names or the ticket's property names, and
 * placeholders where the title and body go.
 */
function DetailLoading({ kind }: { kind: "pull" | "ticket" }) {
  return (
    <>
      {/* On a phone the sheet's own bar has the number. */}
      <div className="flex h-11 shrink-0 items-center gap-1.5 pr-3 pl-2 text-xs max-md:hidden">
        <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Back to the list" disabled>
          <ArrowLeft className="size-3.5" />
        </Button>
        <Skeleton className="h-3.5 w-14" />
      </div>
      <Loading label={kind === "pull" ? "Loading the pull request…" : "Loading the ticket…"} className="min-h-0 flex-1 overflow-hidden">
        <div className="space-y-2.5 px-4 pt-1 pb-3">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        {kind === "pull" ? (
          <>
            <div className="flex h-9 items-center gap-3 border-b px-4 text-xs font-medium text-muted-foreground">
              {DETAIL_PARTS.pull.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </div>
            <div className="space-y-3 p-4">
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} className="h-6 w-full" />
              ))}
            </div>
          </>
        ) : (
          <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-1 border-t px-4 py-3 text-xs">
            {DETAIL_PARTS.ticket.map((part) => (
              <div key={part} className="contents">
                <dt className="flex min-h-6 items-center text-muted-foreground">{part}</dt>
                <dd className="flex min-h-6 items-center">
                  <Skeleton className="h-4 w-24" />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Loading>
    </>
  );
}

/** The search box's frame while the list it filters loads: there is nothing to search yet, so it takes no input. */
function SearchBoxPlaceholder({ placeholder }: { placeholder: string }) {
  return (
    // Drawn like SearchBox's input (border, icon, the "/" hint), so the real one lands in place.
    <div aria-hidden="true" className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-input pr-1.5 pl-2.5 shadow-xs dark:bg-input/30">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{placeholder}</span>
      <Kbd>/</Kbd>
    </div>
  );
}

export function Quiet({ children }: { children: ReactNode }) {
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
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        ref={ref}
        type="search"
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onChange("");
            event.currentTarget.blur();
          }
        }}
        placeholder={placeholder}
        className="h-8 pr-9 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      <span className="absolute top-1/2 right-1.5 -translate-y-1/2">
        <Kbd>/</Kbd>
      </span>
    </div>
  );
}

export function GroupHeader({ icon, label, count }: { icon: ReactNode; label: string; count: number }) {
  return (
    <div className="flex items-center gap-2 px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">
      {icon}
      {label}
      <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal tabular-nums">
        {count}
      </Badge>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

/** `line3` wraps where the other two are cut: it is for a reason that must be readable whole. */
export function Row({
  glyph,
  onClick,
  line1,
  line2,
  line3,
}: {
  glyph: ReactNode;
  onClick: () => void;
  line1: ReactNode;
  line2: ReactNode;
  line3?: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} className="flex w-full gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
      <span className="flex w-4 shrink-0 justify-center pt-0.5">{glyph}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">{line1}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">{line2}</span>
        {line3 != null && <span className="mt-0.5 block text-[11px] leading-4 [overflow-wrap:anywhere] text-muted-foreground">{line3}</span>}
      </span>
    </button>
  );
}

export const Sep = () => <span className="text-muted-foreground/40">·</span>;

export function Diffstat({ pull }: { pull: Pick<PullRowView, "additions" | "deletions"> }) {
  return (
    <span className="shrink-0 font-mono text-[11px]">
      <span className="text-status-good">+{pull.additions}</span> <span className="text-status-bad">−{pull.deletions}</span>
    </span>
  );
}

function TicketList({ rows, problem, open }: { rows: TicketRow[] | null; problem: string | null; open: (tab: PanelTab) => void }) {
  const [query, setQuery] = useState("");
  if (rows === null) return <Quiet>{problem ?? "The tracker could not be read."}</Quiet>;
  const shown = rows.filter((row) => matches(query, issueRef(row.number), row.number, row.title, row.loop, ticketRepo(row.repo)));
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
                      <RepoChip repo={ticketRepo(row.repo)} />
                    </>
                  }
                  line2={
                    <>
                      {row.act && <ActorChip actor={row.act} />}
                      {row.loop && row.loop !== row.act?.name ? (
                        <>
                          {row.act && <Sep />}
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Bot className="size-3" aria-hidden />
                            {row.loop}
                          </span>
                        </>
                      ) : (
                        // The actor's reason, below, says what the note would.
                        row.act === null && <span className="truncate">{ticketNote(row) ?? "Unclaimed"}</span>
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
                  line3={row.act?.line}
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
  "no-repository": "No clear repository",
} as const;

/** One short line saying why a ticket no loop is on sits where it does. */
export function ticketNote(row: TicketRow, tracker: TrackerLinkView | null = pageTracker()): string | null {
  if (row.human === "no-repository" && row.detail !== null) return `${HUMAN_WORD[row.human]}: ${row.detail}`;
  if (row.human !== null) return HUMAN_WORD[row.human];
  if (row.stuck !== null) return `Stuck: ${row.stuck}`;
  if (row.blockers.length > 0) return `Blocked by ${row.blockers.map((blocker) => refOn(tracker, blocker)).join(", ")}`;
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
  // The read is capped per repository, so one repository's full page is not the others'.
  const perRepo = new Map<string | undefined, number>();
  for (const pull of pulls) perRepo.set(pull.repo, (perRepo.get(pull.repo) ?? 0) + 1);
  const capped = Math.max(0, ...perRepo.values()) >= OPEN_PULLS_LIMIT;
  const shown = pulls.filter((pull) => matches(query, pull.number, pull.title, pull.head, pull.author, pullRepo(pull.repo)));
  const titleOf = (issue: number) => tickets?.find((row) => row.number === issue)?.title;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 p-3 pb-1">
        <SearchBox value={query} onChange={setQuery} placeholder="Search pull requests" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shown.length === 0 && <Quiet>{pulls.length === 0 ? "No open pull requests." : "No pull request matches."}</Quiet>}
        {/* One repository's list can fail while the others' read: say whose. A project of one keeps its last good list (#1074). */}
        {problem !== null && (
          <p className="px-1 pt-2 text-[11px] break-words text-status-warn">
            {repositories().length > 1 ? "Not every repository's pull requests could be read" : "The latest read failed, so this list may be out of date"}: {problem}
          </p>
        )}
        {capped && (
          <p className="px-1 pt-2 text-[11px] text-muted-foreground">The newest {OPEN_PULLS_LIMIT} open pull requests{perRepo.size > 1 ? " of each repository" : ""}; older ones are not listed.</p>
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
                  key={`${pull.repo ?? ""}#${pull.number}`}
                  onClick={() => open(pullTab(pull.number, pull.repo))}
                  glyph={<PullIcon pull={pull} className="size-3.5" />}
                  line1={
                    <>
                      <RepoChip repo={pullRepo(pull.repo)} />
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
                          <Tip content={pull.closes.map((issue) => titleOf(issue) ?? issueRef(issue)).join(", ")}>
                            <span className="truncate">{pull.closes.map(issueRef).join(", ")}</span>
                          </Tip>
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

/** `back` is null where no list stands behind the detail: the full-screen sheet. */
export function DetailHeader({ back, crumb, href, children }: { back: (() => void) | null; crumb: ReactNode; href: string | null; children?: ReactNode }) {
  return (
    <div className={cn("flex h-11 shrink-0 items-center gap-1.5 pr-3 text-xs", back === null ? "pl-4" : "pl-2")}>
      {back !== null && (
        <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label="Back to the list" onClick={back}>
          <ArrowLeft className="size-3.5" />
        </Button>
      )}
      {crumb}
      {href && (
        <a href={href} target="_blank" rel="noreferrer" className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none" aria-label="Open in a new tab">
          <ExternalLink className="size-3" />
        </a>
      )}
      <span className="flex-1" />
      {children}
    </div>
  );
}

export function Props({ rows }: { rows: [LucideIcon, string, ReactNode][] }) {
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

export function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [shut, setShut] = useState(false);
  return (
    <section className="border-t border-border/60">
      <button
        type="button"
        onClick={() => setShut(!shut)}
        aria-expanded={!shut}
        className="sticky top-0 flex w-full items-center gap-1.5 bg-background px-4 py-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
      >
        <ChevronDown className={cn("size-3 transition-transform", shut && "-rotate-90")} aria-hidden />
        {title}
        {count !== undefined && (
          <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal tabular-nums">
            {count}
          </Badge>
        )}
      </button>
      {!shut && <div className="px-4 pb-4 text-sm">{children}</div>}
    </section>
  );
}

