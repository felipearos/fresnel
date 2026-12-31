import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink, Outlet, useParams, useRouter, useRouterState } from "@tanstack/react-router";
import { useGaze } from "@blobatar/react/gaze";
import {
  ArrowLeft,
  Ban,
  Bell,
  Bot,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  CircleSlash,
  CircleX,
  Database,
  GitMerge,
  GitPullRequestArrow,
  HeartPulse,
  FlaskConical,
  Lightbulb,
  ListTodo,
  PanelRight,
  PanelsTopLeft,
  Tag,
  UserRound,
  Wrench,
  Settings as SettingsIcon,
} from "lucide-react";
import type {
  ControlView,
  Dashboard,
  DashboardLoop,
  DashboardOverview,
  IssueHistoryView,
  IssueState,
  OverviewLoop,
  OverviewPresenceView,
  PresenceView,
  ProjectSetupView,
  ProjectUsageReport,
  PullCap,
  ProjectView,
} from "../contracts";
import { ROLE_PANELS } from "../contracts";
import { taskKey } from "../usage-tasks";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile, usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { type AgentCounts, PhoneAgents, PhoneAgentsLoading } from "./agents-phone";
import { ActivityFeed } from "./activity";
import { LabelsPage } from "./labels";
import { Backlog, BacklogLoading } from "./backlog";
import { Factory } from "./factory";
import { TriagePanel } from "./triage";
import { stuckGroups } from "./blocked-model";
import { cardLead } from "./ci-health-model";
import { CiHealthLoading, CiHealthPage } from "./ci-health";
import { FollowingPanel } from "./following";
import { SentinelPanel } from "./sentinel-panel";
import { LearningsLoading, LearningsPanel } from "./learnings";
import { ConfigOffNote } from "./agent-switch";
import { AgentsMenu } from "./agents-menu";
import { capHeld, capParts } from "./cap-model";
import { missingCheckouts, supervisorLines } from "./crew-model";
import { CutText, IssueLink, LabelText, RepoChip } from "./label";
import { PluginDoctor, type PluginDoctorState, usePluginDoctor } from "./doctor";
import { PhonePlugins } from "./doctor-phone";
import { PhoneLoopCost } from "./loop-cost-phone";
import { PhoneControlHistory, PhoneRuns } from "./loop-records-phone";
import { LoopFolds, LoopFoldsLoading, NOTIFICATIONS_LINE, RAW_LOG_LINE } from "./loop-folds";
import { activitySummary, CONTROL_LINE, controlSummary, costSummary, issuesSummary, type LoopFoldId, pluginsSummary, repositoriesSummary } from "./loop-folds-model";
import { AuditHistory, NotificationsOverview, NotificationsPanel, RunHistory } from "./feed";
import { LiveOutput, PhoneOutput } from "./output";
import { ChatSheet, TalkButton, talkLabel, useTalk } from "./chat";
import { talkOnCard } from "./chat-model";
import { OwnershipPage } from "./ownership";
import { ClaimsList, JournalList, RunnerFailure, TokenUsage, unattributedRows } from "./records";
import { LoopUsage, UsageLoading, UsageOverview } from "./usage";
import { Loading, SkeletonCard, SkeletonLines, SkeletonRows, SkeletonStats, SkeletonTable } from "./loading";
import { compactTokens, usd } from "./usage-format";
import { leftoverGroups } from "./reconciliation-model";
import { LeftoverSheet, ReconciliationOnPhone } from "./reconciliation-phone";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { isIntakeSurface, isRemote, page } from "./api";
import { LocalOnlyNote, useCommandAvailability } from "./command";
import { focusControls, LoopBarWaiting } from "./loop-bar";
import { LoopHead, LoopNow } from "./loop-phone";
import { PHONE_BODIES_LOADING, PhoneActivity, PhoneIssues, PhoneRepositories, PhoneRun } from "./loop-sections-phone";
import { CardStopReason, CopyRaw, Fact, issueWord, Iteration, Label, RetryState, StageText, StateProblem, StopReason, Toned } from "./loop-parts";
import { BridgeBanner, BridgeContext, SessionEndedStrip } from "./remote";
import { useSessionEnded } from "./session";
import { connectionOf, SESSION_ENDED, sessionEndedText, snapshotStamp, type BridgeRead } from "./remote-model";
import { shortTime } from "./time-format";
import { ReviewerPanel } from "./reviewer-panel";
import type { LiveStatus } from "./live-stream";
import type { Read } from "./query-reads";
import { OldDataLine, PageFrame, PageHelpButton, PageProse, useOldData, useViewName } from "./page-frame";
import { oldDataOf, oldest } from "./page-frame-model";
import { ReadNote } from "./read-note";
import { dashboardRead, POLL_MS } from "./reads";
import { dataOf, fullListView, recentRows, recentTotal } from "./full-lists-model";
import { loopPageView, overviewView, rowRead, type OverviewProblem } from "./overview-view-model";
import {
  useBridgeStatus,
  useCheckedAt,
  useDashboard,
  useFrontier,
  useFullDashboard,
  useLiveStream,
  useLoopControl,
  useLoopPanel,
  useProjectSetup,
  useProjects,
  useProjectsHealth,
  useProjectSleep,
  useLoopHolds,
  useTimeFormat,
  useUnreadAlerts,
} from "./use-reads";
import { useUsageTasks, type TaskList } from "./use-task-list";
import { awaitsApproval, BAR_PAGES, barPlaceOf, mainRedWords, needsOperator } from "./bottom-bar-model";
import { type BarPlace, PhoneDock } from "./bottom-bar";
import { landingProject, pagePath, parseLocation, projectName } from "./project-model";
import { AddProjectButton, ProjectRail } from "./project-rail";
import { HealthPills, ProjectCrumb } from "./project-header";
import { ProjectPage } from "./project-page";
import { ProjectSheet } from "./project-sheet";
import { loopHealth } from "./project-header-model";
import { settingsPlaceTitle, type SettingsPlace } from "./settings-menu-model";
import { SettingsMenuPhone } from "./settings-menu-phone";
import { SettingsNav } from "./settings-nav";
import { useSectionChanges } from "./settings-changes";
import { factorySection, projectSection } from "./settings-sections";
import { isPlainClick, usePreloadHref } from "./in-app-link";
import { CARD_LINK, LinkCard } from "./link-card";
import { committedPath, committedSearch, screenOf, type Screen } from "./route-tree";
import { setScreenProject } from "./screen-project";
import { documentTitle, INTAKE_NOT_FOUND_TITLE, PAGE_TITLES, screenTitle, SETTINGS_TITLE } from "./screen-title";
import { ModelUpdatesPanel } from "./model-updates";
import { HarnessNotice } from "./harness-notice";
import { ProjectSleepBanner, ProjectSleepsContext, ProjectSleepToggle, type ProjectSleeps } from "./project-sleep";
import { sleepState } from "./project-sleep-model";
import { railView, type RailView } from "./project-rail-model";
import { lazyDialog, lazyNamed } from "./lazy";
import { AgentsAdminLoading } from "./split-loading";
import { setupStamp, type AddTab, type SetupStamp } from "./onboarding-model";
import { setTrackerLinks } from "./issue-link";
import { setRepositories } from "./repositories";
import { useDefaultLayout } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Kbd, PanelSheet, ProjectSidePanel, usePanelState, type TrackerState } from "./side-panel";
import { type OpenHow, PanelLink, PanelOpenerContext } from "./panel-link";
import { typingOrBusy } from "./key-guard";
import { openTab, PAGE_MIN_SIZE, pageHasPanel, PANEL_SIZE, tabKey, type PanelState } from "./side-panel-model";
import { keptSheetState, sheetEntry } from "./detail-sheet-model";
import { addressTab, showsTab, withAddressTab, type AddressTab } from "./panel-address";
import {
  type Tone,
  toneOf,
  TONE_TEXT,
  TONE_TINT,
  expressionFor,
  Dot,
  StatusBadge,
  Absent,
  RoleBadge,
  Reading,
  ageOf,
} from "./shell-parts";
import { OUTCOME_TONE } from "./control-model";
import { Controls, LoopHeader, useControlsMemories } from "./controls";
import { Tip } from "./tip";

// The heavier screens load on demand, each its own chunk, so the first load
// carries only the overview and loop pages (#119). Import them only lazily:
// a static import of any of these modules pulls it back into the entry.
const StatesGallery = lazyNamed(() => import("./states"), "StatesGallery");
const AgentsAdmin = lazyNamed(() => import("./agents"), "AgentsAdmin", <AgentsAdminLoading />);
const CreateAgentCheckout = lazyNamed(() => import("./agents"), "CreateAgentCheckout", null);
const AgentRepositories = lazyNamed(() => import("./agents"), "AgentRepositories", null);
const WorktreeActions = lazyNamed(() => import("./agents"), "WorktreeActions", null);
const ProjectSettings = lazyNamed(() => import("./settings"), "ProjectSettings");
const FactorySettings = lazyNamed(() => import("./factory-settings"), "FactorySettings");
const EvalsPage = lazyNamed(() => import("./evals"), "EvalsPage");
const IntakeNotFound = lazyNamed(() => import("./intake"), "IntakeNotFound", null);
const IntakePage = lazyNamed(() => import("./intake"), "IntakePage");
const AddProjectDialog = lazyDialog(() => import("./add-project"), "AddProjectDialog");
const FirstProjectSources = lazyNamed(() => import("./add-project"), "FirstProjectSources", <Skeleton className="h-24 w-full" />);
const SetupPanel = lazyNamed(() => import("./setup"), "SetupPanel");

/* ------------------------------------------------------------------ tone */

// GitHub's glyphs where it has one: open issue, open PR, merged.
const ISSUE_ICON: Record<IssueState, React.ComponentType<{ className?: string }>> = {
  active: CircleDot,
  merged: GitMerge,
  pr: GitPullRequestArrow,
  handoff: UserRound,
  blocked: Ban,
  failed: CircleX,
};

function IssueIcon({ state }: { state: IssueState }) {
  const Icon = ISSUE_ICON[state];
  return <Icon className="size-3.5" />;
}

function IssueBadge({ issue }: { issue: IssueHistoryView }) {
  const [word, tone] = issueWord(issue);
  return (
    <Badge variant="outline" className={cn("gap-1.5", TONE_TINT[tone])}>
      {issue.state === "blocked" && issue.block === "migration" ? <Database className="size-3.5" /> : <IssueIcon state={issue.state} />}
      {word}
    </Badge>
  );
}

const PHASES = ["Select + map", "Implement", "Review", "Verify + fix", "Finish"];

/* ------------------------------------------------------------ primitives */

/* -------------------------------------------------------------- observer */

function WorkflowRail({ phase }: { phase: PresenceView["phase"] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {PHASES.map((label, index) => {
        const number = index + 1;
        const done = number < phase.index;
        const current = number === phase.index;
        return (
          <li key={label} className="flex items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5",
                done ? TONE_TEXT.good : current ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "inline-flex size-4 items-center justify-center rounded-full border text-[10px] tabular-nums",
                  done && "border-status-good/50 bg-status-good/15",
                  current && "border-status-info bg-status-info/15 text-status-info",
                  !done && !current && "border-border",
                )}
              >
                {done ? "✓" : number}
              </span>
              {label}
            </span>
            {index < PHASES.length - 1 && <span className="h-px w-4 bg-border" />}
          </li>
        );
      })}
    </ol>
  );
}


/* ------------------------------------------------------------------ time */

/** An instant as its age, with the absolute time on hover. */
function When({ iso, nowMs }: { iso: string; nowMs: number }) {
  const tf = useTimeFormat();
  return (
    <Tip content={tf.stamp(iso)}>
      <span className="tabular-nums">{ageOf(iso, nowMs)}</span>
    </Tip>
  );
}

/* --------------------------------------------------------------- routing */

/**
 * The overview's pages, each one entry in the sidebar. The first is the
 * project's own root. `to` is the page's route id, which the sidebar link is
 * typed against: a page the route tree does not have fails the typecheck.
 */
const PAGES = [
  { id: "agents", title: PAGE_TITLES.agents, path: "/", to: "/p/$project/", icon: Bot },
  { id: "notifications", title: PAGE_TITLES.notifications, path: "/notifications", to: "/p/$project/notifications", icon: Bell },
  { id: "usage", title: PAGE_TITLES.usage, path: "/usage", to: "/p/$project/usage", icon: ChartColumn },
  { id: "backlog", title: PAGE_TITLES.backlog, path: "/backlog", to: "/p/$project/backlog", icon: ListTodo },
  { id: "ci", title: PAGE_TITLES.ci, path: "/ci", to: "/p/$project/ci", icon: HeartPulse },
  { id: "learnings", title: PAGE_TITLES.learnings, path: "/learnings", to: "/p/$project/learnings", icon: Lightbulb },
  { id: "evals", title: PAGE_TITLES.evals, path: "/evals", to: "/p/$project/evals", icon: FlaskConical },
  { id: "ownership", title: PAGE_TITLES.ownership, path: "/ownership", to: "/p/$project/ownership", icon: UserRound },
  { id: "reconciliation", title: PAGE_TITLES.reconciliation, path: "/reconciliation", to: "/p/$project/reconciliation", icon: Wrench },
  { id: "labels", title: PAGE_TITLES.labels, path: "/labels", to: "/p/$project/labels", icon: Tag },
] as const;

type Page = (typeof PAGES)[number]["id"];

/** A phone's list of the pages its bar has no place for. Not one of PAGES: a wide screen has them all in the sidebar. */
const PROJECT_PAGE = { id: "project", title: PAGE_TITLES.project, path: "/project", icon: PanelsTopLeft } as const;

/**
 * Settings: what changes the factory or a project rather than reads it. Not
 * one of PAGES, so it sits at the sidebar's foot, away from the pages an
 * operator reads every day. It opens on the project's own settings; the
 * Settings sidebar reaches the Factory's from there.
 */
const SETTINGS_PAGE = { title: SETTINGS_TITLE, path: "/settings/general", icon: SettingsIcon } as const;

/** The Factory's settings (#134): one per machine, so the unscoped `/settings/<section>`, not a page of a project. */
const HOST_SETTINGS_TITLE = SETTINGS_TITLE;

type SettingsScreen = Extract<Screen, { page: "settings" | "host-settings" }>;

/** Whether the screen is a Settings page, Factory or project: on a wide screen the sidebar turns into the Settings one there. */
const isSettingsScreen = (screen: Screen): screen is SettingsScreen =>
  screen.page === "settings" || screen.page === "host-settings";

/** What a project tile's menu in the rail offers: every page, then the settings. */
const RAIL_PAGES = [...PAGES, SETTINGS_PAGE];

/**
 * The All projects floor's address. It sits above every project, so it is not
 * one of a project's PAGES: the sidebar draws it over the project switcher.
 */
const FACTORY_PATH = "/factory";

/** The project rail's width: the sidebar's collapsed width, and its whole width on the floor. */
const RAIL_WIDTH = "3.5rem";

/**
 * The committed leaf match's screen, the project it names (router-decoded),
 * and the page path below that project. The committed leaf, not
 * `state.location`: the router moves `location` as soon as a navigation starts
 * but commits the matches the Outlet draws later, so the chrome (project,
 * title, sidebar) read from `location` would run ahead of the page body under
 * it, and the old page would mount under the new project. Before the first
 * commit there are no matches, which reads as the landing.
 */
function useScreen(): { screen: Screen; project: string | null; rest: string } {
  // The match object itself is selected, not a value derived from it: the
  // store hands back the same object until the match changes, so a derived
  // object here would re-render on every router state update.
  const leaf = useRouterState({ select: (state) => state.matches.at(-1) });
  // The match's path is still encoded (`a%20b`), which is what parseLocation decodes.
  const path = useRouterState({ select: committedPath });
  return useMemo(() => {
    const project = (leaf?.params as Record<string, unknown> | undefined)?.project;
    return { screen: screenOf(leaf), project: typeof project === "string" ? project : null, rest: parseLocation(path).rest };
  }, [leaf, path]);
}

/** Navigates in place to a full path, and to the top of the new page. */
function useGo(): (path: string, options?: { replace?: boolean }) => void {
  const router = useRouter();
  return useCallback(
    (path: string, { replace = false }: { replace?: boolean } = {}) => {
      if (replace) router.history.replace(path);
      else router.history.push(path);
      window.scrollTo(0, 0);
    },
    [router],
  );
}

/**
 * Scrolls to the top on a plain click of a router link, as `go` does; a
 * modified click opens a new tab and leaves this page where it is.
 */
function scrollTopOnPlainClick(event: React.MouseEvent): void {
  if (!isPlainClick(event)) return;
  window.scrollTo(0, 0);
}

/** An in-app link to a page of the current project: plain anchor semantics, no full reload. */
function Link({
  to,
  href,
  navigate,
  children,
  onPointerEnter,
  onFocus,
  ...props
}: Omit<React.ComponentProps<"a">, "onClick"> & {
  to: string;
  navigate: (path: string) => void;
}) {
  const preloadHref = usePreloadHref();
  // `href` is for an address the current URL cannot scope: a project page
  // linked from the All projects floor, whose URL names no project.
  const target = href ?? page(to);
  return (
    <a
      {...props}
      href={target}
      // Read the page ahead of the click, as a router link does (#739). A
      // wrapper's own handlers run first: the sidebar's tooltip trigger opens
      // on focus through them.
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        preloadHref(target);
      }}
      onFocus={(event) => {
        onFocus?.(event);
        preloadHref(target);
      }}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

/* --------------------------------------------------------------- polling */

/**
 * A read as the shared read layer holds it (#603, the Query layer since #738): the poll rules (reschedule only
 * after a read settles, keep data across an error or a refresh) live in
 * query-reads.ts now. `snapshotAt` is the push time a remote snapshot carries
 * (`x-ralph-snapshot-at`); null locally.
 */
type Feed<T> = Read<T>;

/**
 * When the feed was last read, or why it could not be. A project that is not
 * set up shows where its setup stands instead: its reads fail by design until
 * the config lands, which is not an outage.
 *
 * Locally a fresh read says how it is kept fresh: **Live** on the change stream,
 * **Polling** (amber) off it, **Connecting…** before it opens, with the update
 * time in the tooltip. On the remote dashboard "Updated" is when the machine
 * pushed the snapshot, not when the page fetched it, and a snapshot over a minute
 * old says so, with "· polling" beside it off the stream. A failed read that keeps
 * its data also says when that data is from.
 */
function FeedStamp<T>({ project, feed, setup = null, live }: { project: string; feed: Feed<T>; setup?: SetupStamp | null; live: LiveStatus }) {
  // Asked beside the feed: an unchanged answer keeps the feed's object, and this alone moves.
  const checkedAt = useCheckedAt(dashboardRead(project));
  const stamp =
    feed.state === "ready" ? snapshotStamp(checkedAt === null ? feed.at : new Date(checkedAt), feed.snapshotAt ?? null, Date.now()) : null;
  const tf = useTimeFormat();
  // Locally a fresh read on a live stream needs no clock: "Live" says it, and
  // the time waits in the tooltip. A remote snapshot (one carrying its push
  // time) keeps "Updated", which is how old it is.
  const quiet = stamp !== null && !stamp.stale && feed.state === "ready" && feed.snapshotAt == null;
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
      {setup !== null && feed.state !== "ready" ? (
        <>
          <Dot tone="info" />
          <Tip content={setup.detail}>
            <span>{setup.label}</span>
          </Tip>
        </>
      ) : feed.state === "error" ? (
        <>
          <Dot tone="bad" />
          <span className="text-status-bad">Unavailable: {feed.message}</span>
          {/* A sibling, so the reason's own text stays as it is; the page below still draws this data. */}
          {feed.data !== null && feed.at !== undefined && <span> · data from {tf.dayTime(feed.at)}</span>}
        </>
      ) : stamp !== null && quiet ? (
        <Tip
          content={
            live === "fallback"
              ? `Updated ${tf.timeSeconds(stamp.at)}. Live updates are off: the page reads the dashboard every ${POLL_MS / 1000} seconds.`
              : `Updated ${tf.timeSeconds(stamp.at)}`
          }
        >
          <span className="flex items-center gap-2">
            {/* Only an open stream earns "Live"; amber while it polls, the one time the time matters. */}
            <Dot tone={live === "live" ? "good" : live === "fallback" ? "warn" : "neutral"} pulse={live === "live"} />
            <span className={live === "fallback" ? TONE_TEXT.warn : undefined}>
              {live === "live" ? "Live" : live === "fallback" ? "Polling" : "Connecting…"}
            </span>
          </span>
        </Tip>
      ) : stamp !== null ? (
        <>
          <Dot tone={stamp.stale ? "warn" : "good"} pulse={!stamp.stale} />
          <span className={stamp.stale ? TONE_TEXT.warn : undefined} data-stale={stamp.stale || undefined}>
            Updated {tf.timeSeconds(stamp.at)}
            {stamp.stale && " · stale"}
          </span>
          {/* A sibling, so the stamp's own text stays "Updated <time>" for whoever reads it. */}
          {live === "fallback" && (
            <Tip content={`Live updates are off: the page reads the dashboard every ${POLL_MS / 1000} seconds.`}>
              <span className="text-xs">· polling</span>
            </Tip>
          )}
        </>
      ) : (
        <>
          <Dot tone="neutral" />
          <span>Loading…</span>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- overview */

function LoopCard({ entry, cap }: { entry: DashboardLoop; cap: PullCap | undefined }) {
  const held = capHeld(entry, cap);
  const { ref: gazeRef } = useGaze({ travel: 3, lookAt: "pointer" });
  const panels = ROLE_PANELS[entry.role];
  const currentClaims = entry.claims.filter((claim) => claim.status !== "expired");
  const expiredClaims = entry.claims.filter((claim) => claim.status === "expired");
  // A doctor leads with the case it holds where a coder leads with its ticket
  // (felipearos/ralph#160); `cardLead` owns that choice, since this file is a
  // `.tsx` no test compiles.
  const headline = [cardLead(entry), entry.branch].filter(Boolean);
  // The chat's sheet sits beside the card, not in it: a portal's clicks and
  // focus still bubble through the React tree, and are not the card's.
  const chatWith = useTalk(entry.loop, null);
  // Once a chat exists the card keeps offering it, even after Stop & fix or a
  // resume made the loop live again and `talkOnCard` no longer would.
  const talk = talkOnCard(entry);
  const offerTalk = talk || chatWith.chat.state.chat !== null;
  const { project } = useProjectPage();

  return (
    <>
    <LinkCard href={pagePath(project, `/loops/${encodeURIComponent(entry.loop)}`)} className="h-full">
      <div
        data-item-card
        className={cn(
          "h-full rounded-xl border border-border bg-card transition-colors group-hover:border-foreground/30",
          !entry.present && "opacity-70",
        )}
      >
        <Card className="h-full gap-5 border-0 bg-transparent py-5 shadow-none">
          {/* Not a query container here: one can be a containing block, and the name's link would stretch over the header alone. */}
          <CardHeader className="grid-cols-[auto_1fr_auto] px-5 [container-type:normal]!">
            <Blobatar
              name={entry.loop}
              className="row-span-2 size-16 self-center"
              // Still until its card is pointed at (`globals.css`): a page of faces that always move takes about half a core.
              blobatar={{ animate: "hover", expression: expressionFor(entry) }}
              blobatarRef={gazeRef}
            />
            <CardTitle className="text-lg tracking-tight">
              <RouterLink {...CARD_LINK} to="/p/$project/loops/$name" params={{ project, name: entry.loop }} onClick={scrollTopOnPlainClick}>
                {entry.loop}
              </RouterLink>
            </CardTitle>
            <CardDescription className="truncate font-mono text-xs">
              {headline.length > 0 ? headline.join(" · ") : <Absent>no issue or branch</Absent>}
            </CardDescription>
            <CardAction className="flex items-center gap-2">
              <RoleBadge role={entry.role} />
              <StatusBadge status={entry.loopStatus} />
            </CardAction>
          </CardHeader>

          <CardContent className="space-y-5 px-5">
            {/* A sentinel or verifier its config switched off says so first (#789): it still runs, and does nothing. */}
            <ConfigOffNote role={entry.role} />
            {!entry.present ? (
              <p className="text-sm text-muted-foreground">
                No checkout is attributed to this loop, so nothing about it is known.
              </p>
            ) : (
              <>
                {entry.supervisors !== undefined && (
                  <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label={`${entry.loop}'s repositories`}>
                    {supervisorLines(entry).map((line) => (
                      <li key={line.repo} className="flex items-center gap-1.5">
                        <RepoChip repo={line.repo} />
                        <span className={TONE_TEXT[line.tone]}>{line.state}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {held !== null && cap !== undefined && (
                  <p className="text-xs text-status-warn" data-cap-held>
                    Takes no new ticket: <span title={capParts(cap)}>{held}</span>
                  </p>
                )}
                <div>
                  <div className="mb-1.5">
                    <Label>Iteration</Label>
                  </div>
                  <Iteration entry={entry.iteration} placeholder />
                </div>

                {/* Every card keeps the same rows in the same order so a row of cards lines up: a
                    stopped loop's reason takes the live reading's slot rather than stacking below. */}
                {entry.stopReason ? (
                  <CardStopReason
                    reason={entry.stopReason}
                    action={
                      offerTalk && (
                        // The read-only note rides on hover: as a line of its own it made this card taller than its row.
                        <Tip content={chatWith.status === "none" ? `Investigate with ${entry.loop}: read-only until you choose Fix` : undefined}>
                          <span>
                            <TalkButton label="Investigate" status={chatWith.status} onClick={() => chatWith.setOpen(true)} />
                          </span>
                        </Tip>
                      )
                    }
                  />
                ) : (
                  entry.presence && <Reading presence={entry.presence} compact showPhase={panels.phases} />
                )}

                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  <Fact label="Stage">
                    <StageText stage={entry.stage} phase={panels.phases ? entry.phase : null} resumedAt={entry.resumedAt} />
                  </Fact>
                  <Fact label="Supervisor">
                    <Toned word={entry.supervisor} />
                  </Fact>
                  <Fact label="Worktree">
                    <Toned word={entry.worktreeStatus} />
                  </Fact>
                  <Fact label="Run" mono>
                    {entry.run ? <span title={entry.run}>{entry.run}</span> : <Absent />}
                  </Fact>
                </div>

                <div>
                  <div className="mb-1.5">
                    <Label>Claims</Label>
                  </div>
                  {entry.claims.length === 0 ? (
                    <Absent>none</Absent>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {currentClaims.map((claim) => (
                        <Tip key={claim.issue} content={claim.title}>
                          <Badge variant="outline" className={cn("font-mono", TONE_TINT[claim.status === "active" ? "good" : "warn"])}>
                            #{claim.issue} {claim.status}
                          </Badge>
                        </Tip>
                      ))}
                      {expiredClaims.length > 0 && (
                        <Tip content={`Expired claims: ${expiredClaims.map((claim) => `#${claim.issue}`).join(", ")}`}>
                          <Badge variant="outline" className={cn("font-mono", TONE_TINT.neutral)}>
                            {expiredClaims.length} expired
                          </Badge>
                        </Tip>
                      )}
                    </div>
                  )}
                </div>

                {entry.runnerFailure.current && (
                  <RunnerFailure failure={entry.runnerFailure} repoUrl={entry.repoUrl} compact />
                )}
                {entry.stateProblem && <StateProblem problem={entry.stateProblem} />}
                {entry.retry && <RetryState retry={entry.retry} />}
                {/* A loop stopped with no reason recorded has no box to put Talk in. */}
                {offerTalk && !entry.stopReason && <TalkButton label="Ask why it stopped" status={chatWith.status} onClick={() => chatWith.setOpen(true)} />}
              </>
            )}
          </CardContent>
          {/* No worktree path footer: it read the same on every card; the loop page's Identity shows it. */}
        </Card>
      </div>
    </LinkCard>
    {(offerTalk || chatWith.open) && (
      <ChatSheet chat={chatWith.chat} loop={entry.loop} live={entry.supervisor === "alive"} open={chatWith.open} onOpenChange={chatWith.setOpen} />
    )}
    </>
  );
}

function LoadingCard() {
  return (
    <Card data-item-card className="gap-5 py-5 shadow-none">
      <CardHeader className="px-5">
        <Skeleton className="h-6 w-20" />
        <Skeleton className="h-3.5 w-40" />
        <CardAction>
          <Skeleton className="h-6 w-20 rounded-full" />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-5 px-5">
        <Skeleton className="h-9 w-full" />
        <div className="grid grid-cols-2 gap-4">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-9" />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, tone = "neutral" }: { label: string; value: number; tone?: Tone }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className={cn("text-2xl font-semibold tabular-nums tracking-tight", value > 0 && TONE_TEXT[tone])}>
        {value}
      </span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </div>
  );
}

/** The figures `Summary` always draws, named before the roster is read; the rest appear only when non-zero. */
const SUMMARY_LABELS = ["healthy", "attention", "failing", "unknown"] as const;

/** The counts of the page's summary, for either screen. */
function countsOf(data: DashboardOverview): AgentCounts {
  const { loops } = data;
  const health = loopHealth(loops.map((entry) => toneOf(entry.loopStatus)));
  // Tickets whose code is done and wait on a person: the one kind of stuck an
  // operator can clear from here without triage.
  const migrations = data.frontier?.view ? stuckGroups(data.frontier.view, loops, new Date(data.generatedAt).getTime()).migration.length : 0;
  return {
    ...health,
    unknown: loops.filter((entry) => entry.loopStatus === "unknown").length,
    contested: data.ownership.contested.length,
    migrations,
    untriaged: data.frontier?.view?.untriaged.length ?? 0,
    ready: data.frontier?.view?.ready.reduce((sum, group) => sum + group.tickets.length, 0) ?? 0,
  };
}

function Summary({ data }: { data: DashboardOverview }) {
  const { healthy, attention, failing, unknown, contested, ready, migrations, untriaged } = countsOf(data);
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
      <Stat label="healthy" value={healthy} tone="good" />
      <Stat label="attention" value={attention} tone="warn" />
      <Stat label="failing" value={failing} tone="bad" />
      <Stat label="unknown" value={unknown} />
      {contested > 0 && <Stat label="contested tickets" value={contested} tone="bad" />}
      {data.frontier?.view && <Stat label="ready tickets" value={ready} tone="info" />}
      {migrations > 0 && <Stat label="need a migration" value={migrations} tone="info" />}
      {/* Only when there are any: UNTRIAGED is empty on a project that
          configures no Jav labels, so a permanent `0 untriaged` would be a
          stat about a feature nobody turned on. `info`, not `warn`: the report
          lists these whether or not routing is ENABLED, and with Jav off a
          coder takes them like any other ticket, so nothing is stuck. */}
      {untriaged > 0 && <Stat label="untriaged" value={untriaged} tone="info" />}
    </div>
  );
}

/** `null` is the dashboard still on its first read. "Nothing to reconcile" waits for it, since only the read can say there is nothing. */
function Reconciliation({ data }: { data: DashboardOverview | null }) {
  const { project } = useProjectPage();
  const phone = usePhone();
  const sheet = useDetailSheet("reconciliation");
  return (
    <>
      {phone ? <ReconciliationPhonePage project={project} data={data} sheet={sheet} /> : <ReconciliationTable data={data} />}
      {/* Beside both, so a phone turned on its side keeps the entry it has open, and one that was the last still closes. */}
      <LeftoverSheet project={project} view={data} sheet={sheet} />
    </>
  );
}

const RECONCILED = <p className="text-sm text-muted-foreground">Nothing to reconcile: every checkout and record belongs to a loop.</p>;

const RECONCILIATION_PROSE = (
  <PageProse
    className="text-sm text-muted-foreground"
    text="Checkouts Git still lists that are gone or prunable, and loop records no roster loop owns. They are not loops."
  />
);

function ReconciliationPhonePage({ project, data, sheet }: { project: string; data: DashboardOverview | null; sheet: DetailSheetControl }) {
  const groups = data === null ? null : leftoverGroups(data);
  if (groups?.length === 0) return RECONCILED;
  return (
    <>
      {/* Mounted here too: the header's help button shows its text. */}
      {RECONCILIATION_PROSE}
      <ReconciliationOnPhone project={project} groups={groups} sheet={sheet} />
    </>
  );
}

/** Before the first read the heading and the table's columns draw at once, with placeholder rows. */
function ReconciliationTable({ data }: { data: DashboardOverview | null }) {
  const intro = (
    <div>
      <h2 className="text-sm font-medium">Reconciliation</h2>
      {RECONCILIATION_PROSE}
    </div>
  );
  if (data === null) {
    return (
      <section className="space-y-3">
        {intro}
        <SkeletonTable columns={["State", "Path"]} rows={3} />
      </section>
    );
  }
  const rows: { kind: string; path: string; detail?: string }[] = [
    ...data.reconciliation.orphaned.map((path) => ({ kind: "orphaned", path })),
    ...data.reconciliation.prunable.map((path) => ({ kind: "prunable", path })),
    ...unattributedRows(data.unattributed),
  ];
  if (rows.length === 0) {
    return RECONCILED;
  }
  return (
    <section className="space-y-3">
      {intro}
      <div data-page-box className="overflow-x-auto rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-32">State</TableHead>
              <TableHead>Path</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.kind + row.path}>
                <TableCell className={TONE_TEXT[toneOf(row.kind)]}>
                  <Toned word={row.kind} />
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">
                  {row.path}
                  {row.detail && <span className="ml-2 font-sans">({row.detail})</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function AgentCard({ entry, cap, navigate, onSent }: { entry: DashboardLoop; cap: PullCap | undefined; navigate: (path: string) => void; onSent: () => void }) {
  const control = useLoopControl(entry.loop);
  const refreshControl = control.refresh;
  const refresh = useCallback(() => {
    refreshControl();
    onSent();
  }, [refreshControl, onSent]);
  return (
    <Controls entry={entry} status={control.read.state === "loading" ? null : control.read.data} onSent={refresh} contextMenu navigate={navigate}>
      <LoopCard entry={entry} cap={cap} />
    </Controls>
  );
}

function UsagePage({ project, repoUrls, navigate }: { project: string; repoUrls: Record<string, string | null>; navigate: (path: string) => void }) {
  const { read: usage, refresh, tasks } = useUsageTasks(null);
  if (usage.state === "loading") return <UsageLoading />;
  // A failed refresh keeps showing the last report it read, under a line saying so.
  const report = usage.data;
  if (report !== null) {
    return (
      <div className="space-y-3">
        <ReadNote read={usage} />
        <UsageOverview project={project} report={report} tasks={tasks} repoUrls={repoUrls} navigate={navigate} onRefresh={refresh} />
      </div>
    );
  }
  if (usage.state !== "error") return null;
  return (
    <div className="space-y-3">
      <Alert variant="destructive" className="bg-transparent">
        <CircleAlert />
        <AlertTitle>Usage could not be read</AlertTitle>
        <AlertDescription>
          <p>{usage.message}</p>
        </AlertDescription>
      </Alert>
      {/* A phone has no reload button in sight, and the page's own Refresh comes only with a report. */}
      <Button type="button" variant="outline" className="h-11 w-full md:hidden" onClick={refresh}>
        Try again
      </Button>
    </div>
  );
}

/** Where each loop's `#issue` and `#pr` link to, by loop name. */
function repoUrlsOf(loops: readonly { loop: string; repoUrl: string | null }[]): Record<string, string | null> {
  return Object.fromEntries(loops.map((entry) => [entry.loop, entry.repoUrl]));
}

/** The pages drawn from the dashboard feed. */
const FEED_PAGES: ReadonlySet<Page> = new Set<Page>(["agents", "backlog", "ownership", "reconciliation"]);

/** One overview page, reading the dashboard feed the app polls for the sidebar too. */
function Overview({
  project,
  page,
  feed,
  setup,
  refresh,
  refreshSetup,
  navigate,
}: {
  project: string;
  page: Page;
  feed: Feed<DashboardOverview>;
  /** The project's setup status; a project that is not ready shows setup in place of agents. */
  setup: Feed<ProjectSetupView>;
  refresh: () => void;
  refreshSetup: () => void;
  navigate: (path: string) => void;
}) {
  const view = overviewView(feed, setupStamp(dataOf(setup)));
  const data = view.kind === "data" ? view.data : null;
  const problem =
    view.kind === "error" || view.kind === "not-ready" ? <ReadProblem title="The loops could not be read" problem={view} /> : null;
  const repoUrls = repoUrlsOf(data?.loops ?? []);
  // The other pages draw a read of their own, and say themselves when it is old.
  useOldData(FEED_PAGES.has(page) && data !== null ? oldDataOf(feed) : null);
  const phone = usePhone();
  /** Where a phone's page has room for the agents being set up. */
  const [settingUpAt, setSettingUpAt] = useState<HTMLElement | null>(null);

  switch (page) {
    case "agents":
      if (setup.state !== "loading" && setup.data !== null && setup.data.status !== "ready") {
        return <SetupPanel setup={setup.data} onSubmitted={refreshSetup} />;
      }
      if (phone) {
        return (
          <>
            {[
              problem !== null ? (
                <Fragment key="problem">
                  {problem}
                  <div ref={setSettingUpAt} className="empty:hidden" />
                </Fragment>
              ) : data ? (
                <PhoneAgents key="agents" project={project} data={data} counts={countsOf(data)} settingUpAt={setSettingUpAt} navigate={navigate} onSent={refresh} />
              ) : (
                <PhoneAgentsLoading key="loading" />
              ),
              <AgentsAdmin key="admin" onChanged={refresh} wide={data?.loops.length === 0 ? "main" : "quiet"} rowsAt={settingUpAt} />,
            ]}
            <ModelUpdatesPanel />
            {data && <TriagePanel data={data} repoUrls={repoUrls} />}
            {data && <FollowingPanel data={data} repoUrls={repoUrls} />}
            <SentinelPanel repoUrls={repoUrls} />
            <ReviewerPanel repoUrls={repoUrls} />
          </>
        );
      }
      return (
        <>
          {/* In a list and by the phone's key, so turning the device keeps an open Add agent dialog and what was typed in it. */}
          {[<AgentsAdmin key="admin" onChanged={refresh} />]}
          <ModelUpdatesPanel />
          {problem ?? (data ? <Summary data={data} /> : <SkeletonStats labels={SUMMARY_LABELS} />)}
          {/* No placeholder for these two while the roster loads: each is
              absent on a project without its role, and a card that drew and
              then vanished would be worse than one that arrives late. */}
          {data && <TriagePanel data={data} repoUrls={repoUrls} />}
          {data && <FollowingPanel data={data} repoUrls={repoUrls} />}
          <SentinelPanel repoUrls={repoUrls} />
          <ReviewerPanel repoUrls={repoUrls} />
          {problem === null && (
            <>
              <Separator />
              <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
                {data
                  ? data.loops.map((entry) => <AgentCard key={entry.loop} entry={entry} cap={data.frontier?.view?.cap} navigate={navigate} onSent={refresh} />)
                  : [0, 1, 2].map((index) => <LoadingCard key={index} />)}
              </div>
            </>
          )}
        </>
      );
    case "notifications":
      return <NotificationsOverview project={project} repoUrls={repoUrls} navigate={navigate} />;
    case "usage":
      return <UsagePage project={project} repoUrls={repoUrls} navigate={navigate} />;
    case "backlog":
      if (problem !== null) return problem;
      return data ? <BacklogOverview project={project} data={data} repoUrls={repoUrls} /> : <BacklogLoading />;
    case "ci":
      return (
        <FullDashboardOverview
          project={project}
          loading={<CiHealthLoading />}
          draw={(full) => <CiHealthPage data={full} repoUrls={repoUrlsOf(full.loops)} />}
        />
      );
    case "learnings":
      // Keyed by project: a harness entry has the same key in each, and a filing must not show in another's.
      return <FullDashboardOverview project={project} loading={<LearningsLoading />} draw={(full, refresh) => <LearningsPanel key={project} data={full} refresh={refresh} />} />;
    case "evals":
      return <EvalsPage repoUrls={repoUrls} />;
    case "ownership":
      if (problem !== null) return problem;
      return <OwnershipPage project={project} ownership={data?.ownership ?? null} repoUrls={repoUrls} />;
    case "reconciliation":
      if (problem !== null) return problem;
      return <Reconciliation data={data} />;
    case "labels":
      return <LabelsPage />;
  }
}

/**
 * The backlog page (#67): the overview has no tree and no PRs, so it reads
 * the full frontier itself, polled only while it is on screen.
 */
function BacklogOverview({
  project,
  data,
  repoUrls,
}: {
  project: string;
  data: DashboardOverview;
  repoUrls: Record<string, string | null>;
}) {
  const { read } = useFrontier(project);
  useOldData(oldDataOf(read));
  const view = fullListView(read);
  if (view.kind === "loading") return <BacklogLoading />;
  // A failed first read says so; a failed poll keeps drawing the last frontier.
  if (view.kind === "error") return <FullListError title="The backlog could not be read" message={view.message} />;
  return <Backlog frontier={view.data} repoUrls={repoUrls} nowMs={new Date(data.generatedAt).getTime()} loops={data.loops} />;
}

/** A read that failed before it ever answered (#67, #614), drawn as `UsagePage` draws one. */
function FullListError({ title, message }: { title: string; message: string }) {
  return (
    <Alert variant="destructive" className="bg-transparent">
      <CircleAlert />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
      </AlertDescription>
    </Alert>
  );
}

/** What a page draws in place of its data (#614): why its first read failed, or where the project's setup stands. */
function ReadProblem({ title, problem }: { title: string; problem: OverviewProblem }) {
  if (problem.kind === "error") return <FullListError title={title} message={problem.message} />;
  return (
    <Alert className="bg-transparent">
      <CircleSlash className={TONE_TEXT.neutral} />
      <AlertTitle>{problem.setup.label}</AlertTitle>
      <AlertDescription>{problem.setup.detail}</AlertDescription>
    </Alert>
  );
}

/**
 * The CI and Learnings pages (#67): the overview leaves their lists out, so
 * they read the full dashboard, polled only while one is on screen. Each page
 * brings its own `loading` frame, drawn in its shape until the read answers.
 */
function FullDashboardOverview({
  project,
  loading,
  draw,
}: {
  project: string;
  loading: React.ReactNode;
  draw: (full: Dashboard, refresh: () => void) => React.ReactNode;
}) {
  const { read, refresh } = useFullDashboard(project);
  useOldData(oldDataOf(read));
  const view = fullListView(read);
  if (view.kind === "loading") return loading;
  if (view.kind === "error") return <FullListError title="The dashboard could not be read" message={view.message} />;
  return draw(view.data, refresh);
}

/* ---------------------------------------------------------------- detail */

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cn("gap-4 py-5 shadow-none", className)}>
      <CardHeader className="px-5">
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="px-5">{children}</CardContent>
    </Card>
  );
}

function RawRecord({ value, className }: { value: unknown; className?: string }) {
  const [expanded, setExpanded] = useState(false);
  const text = JSON.stringify(value, null, 2);

  return (
    <Card className={cn("gap-4 py-5 shadow-none", className)}>
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Raw record</CardTitle>
        <CardAction className="flex gap-1.5">
          <CopyRaw text={text} />
          <Button variant="ghost" size="xs" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
            <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} />
            {expanded ? "Collapse" : "Expand"}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-5">
        <div className="relative">
          <pre
            className={cn(
              "overflow-x-auto rounded-md border bg-muted/30 p-4 font-mono text-xs leading-relaxed text-muted-foreground",
              !expanded && "max-h-40 overflow-y-hidden",
            )}
          >
            {text}
          </pre>
          {!expanded && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setExpanded(true)}
              className="absolute inset-x-px bottom-px flex h-14 items-end justify-center rounded-md border-0 bg-gradient-to-t from-card to-transparent px-0 pb-2 font-normal tracking-normal text-muted-foreground normal-case hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
            >
              Show full record
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** The control view's status word and the commands the loop recorded, newest first. */
function ControlRecord({ status, nowMs }: { status: ControlView | null; nowMs: number }) {
  if (status === null) return <SkeletonRows count={2} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <Toned word={status.status} />
        <span className="text-xs text-muted-foreground">channel {status.channel.state}</span>
      </div>
      {status.blocked && (
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs break-words text-muted-foreground">
          Blocked ({status.blocked.source}): {status.blocked.reason}
        </p>
      )}
      {status.commands.length === 0 ? (
        <p className="text-sm text-muted-foreground">No commands recorded for this run.</p>
      ) : (
        <ul className="divide-y">
          {status.commands.map((command) => (
            <li key={command.key} className="space-y-0.5 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-3 text-sm">
                <span className="font-mono text-xs">{command.command}</span>
                <span className={cn("text-xs", TONE_TEXT[OUTCOME_TONE[command.outcome]])}>{command.outcome}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  <When iso={command.at} nowMs={nowMs} />
                </span>
              </div>
              {command.why && <p className="truncate text-xs text-muted-foreground max-md:break-words max-md:whitespace-normal">{command.why}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One closed-by-default row of the loop page's Details; its choice survives a reload. */
function DetailRow({
  id,
  title,
  meta,
  mono = false,
  children,
}: {
  id: string;
  title: string;
  meta?: React.ReactNode;
  mono?: boolean;
  children: React.ReactNode;
}) {
  const key = `ralph.loop-detail.${id}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) === "open";
    } catch {
      return false;
    }
  });
  const toggle = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(key, next ? "open" : "closed");
    } catch {
      // A blocked storage only costs the remembered choice.
    }
  };
  return (
    <Collapsible open={open} onOpenChange={toggle}>
      <CollapsibleTrigger className="flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left text-sm transition-colors hover:bg-accent/50">
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="font-medium">{title}</span>
        {meta !== undefined && (
          <span className={cn("ml-auto min-w-0 truncate text-xs text-muted-foreground", mono && "font-mono")}>{meta}</span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 pt-3 pb-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** The way out of a Details row to the project-wide page that lists the same thing for every loop. */
function SeeAll({ to, navigate, children }: { to: string; navigate: (path: string) => void; children: React.ReactNode }) {
  return (
    <Link to={to} navigate={navigate} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground max-md:min-h-8">
      {children}
      <ChevronRight className="size-3.5" />
    </Link>
  );
}

function StatTile({ label, value, sub, percent }: { label: string; value: React.ReactNode; sub?: React.ReactNode; percent?: number | null }) {
  return (
    <Card data-item-card className="gap-1 px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular-nums">
        {value}
        {sub !== undefined && <span className="ml-1 text-xs font-normal text-muted-foreground">{sub}</span>}
      </span>
      {percent != null && <Progress value={Math.min(100, percent)} className="mt-1 h-1" />}
    </Card>
  );
}

/** The four numbers worth a glance: how far the run is, what it cost, how full the context is. */
function LoopStats({
  entry,
  spend,
  ticket,
}: {
  entry: DashboardLoop;
  spend: { last7d: number } | null;
  ticket: { costUsd: number } | null;
}) {
  const iteration = entry.iteration;
  const context = entry.usage?.context ?? null;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <StatTile
        label="Iteration"
        value={iteration ? iteration.index : <Absent />}
        sub={iteration?.max != null ? `/ ${iteration.max}` : undefined}
        percent={iteration?.max ? (iteration.index / iteration.max) * 100 : null}
      />
      <StatTile label="This ticket" value={ticket ? usd(ticket.costUsd) : <Absent />} />
      <StatTile label="Last 7 days" value={spend ? usd(spend.last7d) : <Absent />} />
      <StatTile
        label="Context"
        value={context ? compactTokens(context.tokens) : <Absent />}
        sub={context?.window != null ? `/ ${compactTokens(context.window)}` : undefined}
        percent={context?.percent ?? null}
      />
    </div>
  );
}

/** The tiles `LoopStats` draws, named before the loop's row is read. */
const LOOP_STAT_LABELS = ["Iteration", "This ticket", "Last 7 days", "Context"] as const;

/** Each section's body on a desktop before the loop's row is read, under the titles it will have. */
const LOOP_BODIES_LOADING: Record<Exclude<LoopFoldId, "repositories" | "plugins" | "cost">, React.ReactNode> = {
  activity: (
    <>
      <Section title="Agents">
        <SkeletonRows count={2} />
      </Section>
      <Section title="Recent activity">
        <SkeletonLines count={4} />
      </Section>
    </>
  ),
  issues: (
    <Section title="Issues">
      <SkeletonRows count={3} />
    </Section>
  ),
  notifications: <SkeletonCard title="Notifications" rows={3} />,
  "raw-log": <SkeletonCard title="Raw log" rows={2} />,
  runs: <SkeletonCard title="Runs" rows={3} />,
  control: (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
      <SkeletonCard title="Control record" rows={2} />
      <SkeletonCard title="History" rows={2} />
    </div>
  ),
  run: (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
      {["Progress", "Tokens", "Identity", "Live presence", "Claims", "Journal"].map((title) => (
        <Section key={title} title={title}>
          <SkeletonLines count={3} />
        </Section>
      ))}
    </div>
  ),
};

/**
 * The loop page before its row of the roster answers. The name is in the
 * address, so the header says it at once, with the face it always wears; the
 * stat tiles, the Issues card and every Details row draw by their titles, and
 * only what the read fills waits. The rows open and close as the real ones
 * do and remember it under the same keys, so a row left open shows its cards'
 * titles over placeholder bodies, and stays open when the row lands. On a
 * phone the sections are the rows they will be there (#1008).
 */
function LoopDetailLoading({ project, name, phone }: { project: string; name: string; phone: boolean }) {
  return (
    <>
      <header className="flex min-w-0 max-w-full items-center gap-4 max-md:gap-3">
        <Blobatar name={name} className="size-20 max-md:size-10" />
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight max-md:sr-only">{name}</h1>
            <Loading label={`Loading ${name}…`} className="flex items-center gap-3">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </Loading>
          </div>
          <Skeleton className="h-3.5 w-56" />
        </div>
      </header>

      {phone ? (
        <>
          <LoopBarWaiting />
          <SkeletonLines count={3} />
          <LoopFoldsLoading project={project} loop={name} bodies={PHONE_BODIES_LOADING} />
        </>
      ) : (
        <>
          <Loading className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {LOOP_STAT_LABELS.map((label) => (
              <Card key={label} data-item-card className="gap-1 px-4 py-3">
                <span className="text-xs text-muted-foreground">{label}</span>
                <Skeleton className="h-7 w-16" />
              </Card>
            ))}
          </Loading>

          {LOOP_BODIES_LOADING.issues}

          <div className="space-y-2 pt-2">
            <h2 className="text-sm font-medium text-muted-foreground">Details</h2>
            <DetailRow id="activity" title="Activity" meta={<DetailMetaLoading />}>
              {LOOP_BODIES_LOADING.activity}
            </DetailRow>
            <DetailRow id="raw-log" title="Raw log" meta={RAW_LOG_LINE}>
              {LOOP_BODIES_LOADING["raw-log"]}
            </DetailRow>
            <DetailRow id="notifications" title="Notifications" meta={NOTIFICATIONS_LINE}>
              {LOOP_BODIES_LOADING.notifications}
            </DetailRow>
            <DetailRow id="control" title="Control history" meta={CONTROL_LINE}>
              {LOOP_BODIES_LOADING.control}
            </DetailRow>
            <DetailRow id="runs" title="Runs" meta="every start, with its harness version">
              {LOOP_BODIES_LOADING.runs}
            </DetailRow>
            <DetailRow id="run" title="Run" meta={<DetailMetaLoading />}>
              {LOOP_BODIES_LOADING.run}
            </DetailRow>
          </div>
        </>
      )}
    </>
  );
}

/**
 * A Details row's summary line while the loop's row is still being read. A
 * span, not `Skeleton`'s div: the row's trigger is a button, which holds only
 * phrasing content.
 */
function DetailMetaLoading() {
  return <span data-slot="skeleton" className="inline-block h-3 w-32 animate-pulse rounded-md bg-muted align-middle" />;
}

/** The issues the loop has worked on, the active one first. */
function LoopIssues({ entry, presence, nowMs }: { entry: OverviewLoop; presence: OverviewPresenceView; nowMs: number }) {
  const panels = ROLE_PANELS[entry.role];
  return (
    <Section title="Issues">
      {presence.issues.length === 0 ? (
        <p className="text-sm text-muted-foreground">No issue history yet.</p>
      ) : (
        <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-5 max-md:pl-4">Issue</TableHead>
                <TableHead>State</TableHead>
                {panels.pr && <TableHead>PR</TableHead>}
                <TableHead className="w-full">Title</TableHead>
                <TableHead className="pr-5 max-md:pr-4 text-right">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody data-thumb-links>
              {presence.issues.map((issue) => (
                <TableRow key={issue.issue} className={cn(issue.state === "active" && "bg-muted/20")}>
                  <TableCell className="pl-5 max-md:pl-4 font-mono text-xs">
                    <IssueLink repoUrl={entry.repoUrl} issue={issue.issue} />
                  </TableCell>
                  <TableCell>
                    <IssueBadge issue={issue} />
                  </TableCell>
                  {panels.pr && (
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {issue.pr !== null ? (
                        <>
                          {entry.repoUrl === null ? (
                            <>#{issue.pr}</>
                          ) : (
                            <PanelLink href={`${entry.repoUrl}/pull/${issue.pr}`} tab={{ kind: "pull", number: issue.pr }} className="underline-offset-4 hover:underline">
                              #{issue.pr}
                            </PanelLink>
                          )}
                          {issue.draft && <span className="ml-1.5 text-muted-foreground">draft</span>}
                        </>
                      ) : (
                        <Absent />
                      )}
                    </TableCell>
                  )}
                  <TableCell className="max-w-0 truncate max-md:max-w-none max-md:min-w-52 max-md:whitespace-normal" title={issue.title ?? undefined}>
                    {issue.state === "active" ? (
                      <span className="text-muted-foreground">
                        {issue.title ??
                          (panels.phases ? (
                            `phase ${presence.phase.index}: ${presence.phase.label}`
                          ) : (
                            <Absent>active</Absent>
                          ))}
                      </span>
                    ) : (
                      <>
                        {issue.title ?? <Absent>recorded outcome</Absent>}
                        {issue.detail && (
                          <span className="ml-2 font-mono text-xs text-muted-foreground">{issue.detail}</span>
                        )}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="pr-5 max-md:pr-4 text-right text-xs whitespace-nowrap text-muted-foreground">
                    <When iso={issue.at} nowMs={nowMs} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Section>
  );
}

function LoopFeed({ presence, panel, phone }: { presence: OverviewPresenceView; panel: Read<DashboardLoop>; phone: boolean }) {
  return (
    <ActivityFeed
      recent={recentRows(panel, presence)}
      total={recentTotal(panel, presence)}
      live={presence.status === "running" && presence.supervisor === "alive"}
      phone={phone}
    />
  );
}

/** The loop's stages and its feed. */
function LoopActivity({ entry, feed, nowMs }: { entry: OverviewLoop; feed: React.ReactNode; nowMs: number }) {
  return (
    <>
      <Section title="Agents">
        {entry.actors.length === 0 ? (
          <p className="text-sm text-muted-foreground">No stage activity yet.</p>
        ) : (
          <ul className="divide-y">
            {entry.actors.map((item) => (
              <li key={item.stage + (item.invocation ?? "")} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-mono text-xs text-status-info">{item.stage}</span>
                  <span className={cn("inline-flex items-center gap-1.5 capitalize", TONE_TEXT[toneOf(item.state)])}>
                    <Dot tone={toneOf(item.state)} pulse={item.state === "running"} />
                    {item.state === "unknown" ? "untracked" : item.state}
                  </span>
                  {(item.runner || item.model) && (
                    <span className="font-mono text-xs text-muted-foreground">
                      {[item.runner, item.model].filter(Boolean).join(" · ")}
                    </span>
                  )}
                  {(item.activityAt ?? item.startedAt) && (
                    <span className="ml-auto text-xs text-muted-foreground">
                      <When iso={(item.activityAt ?? item.startedAt)!} nowMs={nowMs} />
                    </span>
                  )}
                </div>
                <p className="line-clamp-2 text-sm break-words text-muted-foreground">
                  <LabelText text={item.lastAction ?? "waiting for activity"} />
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Recent activity">{feed}</Section>
    </>
  );
}

function LoopRepositories({ entry, onChanged }: { entry: OverviewLoop; onChanged: () => void }) {
  return (
    <Section title="Repositories">
      <AgentRepositories entry={entry} onChanged={onChanged} />
    </Section>
  );
}

/** Everything the record says of the run, down to the record itself. */
function LoopRun({ entry, nowMs, onDone }: { entry: OverviewLoop; nowMs: number; onDone: () => void }) {
  return (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
      <Section title="Progress">
        <div className="space-y-5">
          <div>
            <div className="mb-1.5">
              <Label>Iteration</Label>
            </div>
            <Iteration entry={entry.iteration} />
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Fact label="Stage">
              <StageText stage={entry.stage} phase={entry.phase} resumedAt={entry.resumedAt} />
            </Fact>
            <Fact label="Heartbeat">
              {entry.heartbeat ? <When iso={entry.heartbeat} nowMs={nowMs} /> : <Absent />}
            </Fact>
            <Fact label="Last event" mono>
              {entry.lastEvent ? entry.lastEvent.name : <Absent />}
            </Fact>
            <Fact label="Event at">
              {entry.lastEvent ? <When iso={entry.lastEvent.at} nowMs={nowMs} /> : <Absent />}
            </Fact>
            <Fact label="Runner failure">
              {entry.runnerFailure.state === "failed" ? (
                entry.runnerFailure.current ? (
                  <span className={TONE_TEXT.bad}>{entry.runnerFailure.reason?.kind ?? "failed"}</span>
                ) : (
                  <span className="text-muted-foreground">
                    {entry.runnerFailure.reason?.kind ?? "failed"}, recovered
                  </span>
                )
              ) : entry.runnerFailure.state === "none" ? (
                "none recorded"
              ) : (
                <Absent>unknown</Absent>
              )}
            </Fact>
          </div>
          {entry.lastEvent?.detail && (
            <p className="rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs break-words text-muted-foreground">
              {entry.lastEvent.detail}
            </p>
          )}
        </div>
      </Section>
      <Section title="Tokens">
        <TokenUsage usage={entry.usage} />
      </Section>
      <Section title="Identity">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Fact label="Run" mono wrap>
            {entry.run ?? <Absent />}
          </Fact>
          <Fact label="Issue" mono>
            {entry.issue !== null ? `#${entry.issue}` : <Absent />}
          </Fact>
          <Fact label="Branch" mono wrap>
            {entry.branch ?? <Absent />}
          </Fact>
          <Fact label="Supervisor">
            <Toned word={entry.supervisor} />
          </Fact>
          <Fact label="Worktree status">
            <Toned word={entry.worktreeStatus} />
          </Fact>
          <Fact label="State record">
            {entry.stateProblem ? <Toned word={entry.stateProblem} /> : <Toned word="live" />}
          </Fact>
          <div className="col-span-2">
            <Fact label="Worktree path" mono wrap>
              {entry.worktree ?? <Absent />}
            </Fact>
          </div>
        </div>
      </Section>
      <Section title="Live presence">
        {entry.presence ? (
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Fact label="Status">
              <Toned word={entry.presence.status} />
            </Fact>
            <Fact label="Supervisor">
              <Toned word={entry.presence.supervisor} />
            </Fact>
            <Fact label="Run" mono wrap>
              {entry.presence.run ?? <Absent />}
            </Fact>
            <Fact label="Iteration">
              {entry.presence.iteration ? (
                <span className="tabular-nums">
                  {entry.presence.iteration.index}
                  {entry.presence.iteration.max !== null && (
                    <span className="text-muted-foreground"> / {entry.presence.iteration.max}</span>
                  )}
                </span>
              ) : (
                <Absent />
              )}
            </Fact>
            <Fact label="Issue" mono>
              {entry.presence.issue !== null ? `#${entry.presence.issue}` : <Absent />}
            </Fact>
            <Fact label="Observed">
              <When iso={entry.presence.observedAt} nowMs={nowMs} />
            </Fact>
            <div className="col-span-2">
              <Fact label="Branch" mono wrap>
                {entry.presence.branch ?? <Absent />}
              </Fact>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            The observer returned nothing for this worktree, so only the durable record is shown.
          </p>
        )}
      </Section>
      <Section title="Claims">
        <ClaimsList claims={entry.claims} repoUrl={entry.repoUrl} />
      </Section>
      <Section title="Journal">
        <JournalList journal={entry.journal} repoUrl={entry.repoUrl} />
      </Section>
      {entry.worktree !== null && (
        <Section title="Worktree" className="md:col-span-2">
          <WorktreeActions entry={entry} onDone={onDone} />
        </Section>
      )}
      <RawRecord value={entry} className="md:col-span-2" />
    </div>
  );
}

/**
 * The page of a present loop from its plugins down. Each section's body is
 * made once and drawn in one of two forms: cards and Details rows, or on a
 * phone (#1008) a strip of counters and closed rows, under the first screen
 * that `loop-phone.tsx` draws (#1009). An element that is not placed mounts
 * nothing, so making them all costs nothing. When no live reading is attributed
 * to the loop, the timeline recorded for its run stands in for the activity.
 */
function LoopSections({
  project,
  entry,
  phone,
  panel,
  controlStatus,
  usage,
  tasks,
  doctor,
  nowMs,
  refresh,
  navigate,
}: {
  project: string;
  entry: OverviewLoop;
  phone: boolean;
  panel: Read<DashboardLoop>;
  controlStatus: ControlView | null;
  usage: Read<ProjectUsageReport>;
  /** The loop's own tasks out of that usage. */
  tasks: TaskList;
  doctor: PluginDoctorState;
  nowMs: number;
  refresh: () => void;
  navigate: (path: string) => void;
}) {
  // One read of the role's rules for the whole page, as `LoopCard` does.
  const panels = ROLE_PANELS[entry.role];
  const usageData = usage.state === "loading" ? null : usage.data;
  const loopSpend = usageData?.loops.find((row) => row.loop === entry.loop) ?? null;
  const taskCount = tasks.slice.page.all;
  const ticket = entry.issue === null ? null : (tasks.find(taskKey({ loop: entry.loop, issue: entry.issue })) ?? null);
  const lastCommand = controlStatus?.commands[0] ?? null;
  const runFacts = [entry.run, entry.usage?.context.model].filter(Boolean);
  const runsLine = entry.harness === undefined ? "every start, with its harness version" : `now on ${entry.harness.version}`;

  const plugins = <PluginDoctor doctor={doctor} />;
  const now = entry.presence && (
    <Card className="gap-4 py-5">
      <CardContent className="space-y-4 px-5">
        <Reading presence={entry.presence} showPhase={panels.phases} />
        {panels.phases && <WorkflowRail phase={entry.presence.phase} />}
      </CardContent>
    </Card>
  );
  const issues = entry.presence && <LoopIssues entry={entry} presence={entry.presence} nowMs={nowMs} />;
  // The run's timeline arrives newest first; the feed reads oldest first.
  const timelineFeed = entry.timeline !== null && <ActivityFeed recent={[...entry.timeline].reverse()} live={false} phone={phone} />;
  const timeline = !entry.presence && timelineFeed && <Section title="Recent timeline">{timelineFeed}</Section>;
  const activityFeed = entry.presence && <LoopFeed presence={entry.presence} panel={panel} phone={phone} />;
  const activity = entry.presence && <LoopActivity entry={entry} feed={activityFeed} nowMs={nowMs} />;
  const rawLog = <LiveOutput loop={entry.loop} />;
  const notifications = (
    <>
      <NotificationsPanel loop={entry.loop} repoUrl={entry.repoUrl} />
      <SeeAll to="/notifications" navigate={navigate}>
        Every loop's notifications
      </SeeAll>
    </>
  );
  const controlHistory = (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
      <Section title="Control record">
        <ControlRecord status={controlStatus} nowMs={nowMs} />
      </Section>
      <AuditHistory loop={entry.loop} />
    </div>
  );
  const runs = <RunHistory loop={entry.loop} supervisor={entry.supervisor} />;
  const run = <LoopRun entry={entry} nowMs={nowMs} onDone={refresh} />;
  const cost = usageData && (
    <>
      <div data-thumb-links className="space-y-4">
        <LoopUsage report={usageData} tasks={tasks} loop={entry.loop} repoUrl={entry.repoUrl} />
      </div>
      <SeeAll to="/usage" navigate={navigate}>
        Every loop's cost in Usage
      </SeeAll>
    </>
  );

  if (phone) {
    const pluginsRow = pluginsSummary(doctor.read);
    const seeAll = (to: string, text: string) => (
      <div className="px-3">
        <SeeAll to={to} navigate={navigate}>
          {text}
        </SeeAll>
      </div>
    );
    return (
      <>
        <LoopFolds
          project={project}
          loop={entry.loop}
          facts={{
            missing: missingCheckouts(entry).length,
            pluginsToFix: pluginsRow?.toFix ?? 0,
            contextPercent: entry.usage?.context?.percent ?? null,
            last7d: loopSpend?.last7d ?? null,
            ticketCost: ticket?.costUsd ?? null,
            iteration: entry.iteration,
          }}
          rows={{
            activity: entry.presence
              ? { ...activitySummary(recentTotal(panel, entry.presence), entry.actors.length), body: <PhoneActivity actors={entry.actors} nowMs={nowMs} feed={activityFeed} /> }
              : entry.timeline !== null
                ? { ...activitySummary(entry.timeline.length, entry.actors.length), body: <div className="px-3">{timelineFeed}</div> }
                : null,
            issues: entry.presence && { ...issuesSummary(entry.presence.issues), body: <PhoneIssues entry={entry} presence={entry.presence} nowMs={nowMs} /> },
            repositories:
              entry.supervisors === undefined
                ? null
                : {
                    ...repositoriesSummary(entry),
                    body: (
                      // Its buttons keep the inset, and the rows bring their own.
                      <div className="px-3 [&_[data-slot=record-list]]:-mx-3">
                        <AgentRepositories entry={entry} onChanged={refresh} list={<PhoneRepositories entry={entry} />} />
                      </div>
                    ),
                  },
            plugins: pluginsRow && { ...pluginsRow, body: <PhonePlugins doctor={doctor} /> },
            notifications: {
              summary: NOTIFICATIONS_LINE,
              body: (
                <>
                  <NotificationsPanel loop={entry.loop} repoUrl={entry.repoUrl} />
                  {seeAll("/notifications", "Every loop's notifications")}
                </>
              ),
            },
            "raw-log": { summary: RAW_LOG_LINE, body: <PhoneOutput loop={entry.loop} /> },
            // There from the start, so the rows under it do not move when the usage lands.
            cost: usageData
              ? {
                  ...costSummary({ costUsd: loopSpend?.costUsd ?? 0, tasks: taskCount }),
                  body: (
                    <>
                      <PhoneLoopCost report={usageData} tasks={tasks} loop={entry.loop} repoUrl={entry.repoUrl} />
                      {seeAll("/usage", "Every loop's cost in Usage")}
                    </>
                  ),
                }
              : usage.state === "error"
                ? {
                    ...costSummary("failed"),
                    body: <p className="px-3 text-sm break-words text-muted-foreground">The loop's cost could not be read: {usage.message}</p>,
                  }
                : { ...costSummary("reading"), body: PHONE_BODIES_LOADING.cost },
            runs: { summary: runsLine, body: <PhoneRuns loop={entry.loop} supervisor={entry.supervisor} /> },
            control: { ...controlSummary(lastCommand, lastCommand === null ? "" : ageOf(lastCommand.at, nowMs)), body: <PhoneControlHistory loop={entry.loop} status={controlStatus} /> },
            run: { summary: runFacts.join(", ") || "no run recorded", body: <PhoneRun entry={entry} nowMs={nowMs} actions={entry.worktree === null ? null : <WorktreeActions entry={entry} onDone={refresh} />} /> },
          }}
        />
      </>
    );
  }

  return (
    <>
      {plugins}
      {now}
      <LoopStats entry={entry} spend={loopSpend} ticket={ticket} />
      {issues}
      {timeline}

      {/* Everything below is for digging in, not for the glance: each row is
          closed until the operator opens it, and a closed row mounts nothing
          (the raw log's stream only opens while its row is open). */}
      <div className="space-y-2 pt-2">
        <h2 className="text-sm font-medium text-muted-foreground">Details</h2>

        {entry.presence && (
          <DetailRow id="activity" title="Activity" meta={`${recentTotal(panel, entry.presence)} steps · ${entry.actors.length} agents`}>
            {activity}
          </DetailRow>
        )}

        <DetailRow id="raw-log" title="Raw log" meta={RAW_LOG_LINE}>
          {rawLog}
        </DetailRow>

        <DetailRow id="notifications" title="Notifications" meta={NOTIFICATIONS_LINE}>
          {notifications}
        </DetailRow>

        <DetailRow
          id="control"
          title="Control history"
          meta={
            lastCommand ? (
              <>
                last: {lastCommand.command} {lastCommand.outcome} · <When iso={lastCommand.at} nowMs={nowMs} />
              </>
            ) : (
              CONTROL_LINE
            )
          }
        >
          {controlHistory}
        </DetailRow>

        <DetailRow id="runs" title="Runs" meta={runsLine}>
          {runs}
        </DetailRow>

        <DetailRow id="run" title="Run" meta={runFacts.join(" · ") || "no run recorded"} mono>
          {run}
        </DetailRow>

        {cost && (
          <DetailRow id="cost" title="Cost" meta={`${usd(loopSpend?.costUsd ?? 0)} in all logs · ${taskCount} tasks`}>
            {cost}
          </DetailRow>
        )}
      </div>
    </>
  );
}

function LoopDetail({
  project,
  name,
  dashboard,
  setup,
  onSent,
  navigate,
}: {
  project: string;
  name: string;
  dashboard: Feed<DashboardOverview>;
  /** Where the project's setup stands; null when it is ready or not known. */
  setup: SetupStamp | null;
  onSent: () => void;
  navigate: (path: string) => void;
}) {
  // A control action re-reads both feeds right away.
  const loopControl = useLoopControl(name);
  const refreshControl = loopControl.refresh;
  // The overview caps the loop's recent activity (#67); the feed below draws
  // this full panel's rows, read only while this page is on screen. A control
  // action re-reads it too, so the activity it caused shows without a poll.
  const loopPanel = useLoopPanel(project, name);
  const refreshPanel = loopPanel.refresh;
  const refresh = useCallback(() => {
    refreshControl();
    refreshPanel();
    onSent();
  }, [refreshControl, refreshPanel, onSent]);
  // The loop's panel is its row of the dashboard feed the app already polls.
  const feed = rowRead(dashboard, (data) => data.loops.find((entry) => entry.loop === name) ?? null);
  const panel = loopPanel.read;
  const control = loopControl.read;
  const view = loopPageView(feed, panel, setup);
  const entry = view.kind === "data" ? view.data : null;
  const controlStatus = control.state === "loading" ? null : control.data;
  const nowMs = feed.state === "ready" ? feed.at.getTime() : Date.now();
  const { read: usage, tasks: costTasks } = useUsageTasks(name, entry === null || entry.issue === null ? null : taskKey({ loop: name, issue: entry.issue }));
  const phone = useIsMobile();
  // Above both forms of the page: a phone on its side is as wide as a desktop, and turning it must not lose a command that is out.
  const controlsMemory = useControlsMemories()(name);
  // The same for a chat. The rule is the agent card's: a stopped loop, or a chat that exists.
  const talk = useTalk(name, null);
  const offerTalk = entry !== null && (talkOnCard(entry) || talk.chat.state.chat !== null);
  // Held here, above both forms of the page, so a visit asks the doctor once.
  const doctor = usePluginDoctor({
    loop: name,
    plugins: dashboard.state === "loading" ? null : (dashboard.data?.plugins ?? null),
    wanted: entry?.present === true,
  });
  // On a phone the frame's line is the only word of it, the controls' read included.
  useOldData(oldest([oldDataOf(feed), oldDataOf(panel), phone ? oldDataOf(control) : null]));

  const back = (
    <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground max-md:h-11" asChild>
      <Link to="/" navigate={navigate}>
        <ArrowLeft />
        All loops
      </Link>
    </Button>
  );

  const createCheckout = entry && (
    <CreateAgentCheckout loop={entry.loop} missing={entry.supervisors === undefined ? null : missingCheckouts(entry)} onCreated={refresh} />
  );

  if (view.kind === "missing") {
    return (
      <>
        {back}
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>No loop named “{name}”</AlertTitle>
          <AlertDescription>The roster does not list it. Check the overview for the loops that exist.</AlertDescription>
        </Alert>
      </>
    );
  }

  if (view.kind === "error" || view.kind === "not-ready") {
    return (
      <>
        {back}
        <ReadProblem title="The loop could not be read" problem={view} />
      </>
    );
  }

  return (
    <>
      {!entry ? (
        <LoopDetailLoading project={project} name={name} phone={phone} />
      ) : (
        <>
          {phone ? (
            <Controls
              entry={entry}
              status={controlStatus}
              onSent={refresh}
              part="page"
              memory={controlsMemory}
              now={entry.present && <LoopNow entry={entry} nowMs={nowMs} />}
              unread={control.state === "error" && control.data === null ? control.message : null}
              create={createCheckout}
              ask={offerTalk ? { label: talkLabel(talk.status, `Ask ${entry.loop}`), onOpen: () => talk.setOpen(true) } : null}
            >
              <LoopHead entry={entry} status={controlStatus} />
              {/* The page below still draws the overview's capped rows (#67). */}
              {view.kind === "data" && view.problem !== null && (
                <p className="text-xs text-status-warn">
                  <CutText cut="max-md:line-clamp-1">The loop's full activity could not be read: {view.problem}</CutText>
                </p>
              )}
            </Controls>
          ) : (
            <>
              {/* The page below still draws the overview's capped rows (#67). */}
              {view.kind === "data" && view.problem !== null && (
                <>
                  {back}
                  <FullListError title="The loop's full activity could not be read" message={view.problem} />
                </>
              )}
              <header>
                <LoopHeader entry={entry} status={controlStatus} onSent={refresh} memory={controlsMemory} />
              </header>
              {/* The header's buttons and the control record still draw the last control read. */}
              <ReadNote read={control} />

              {/* Create checkout lives in this alert, not in the Worktree section
                  below, because every section under it is gated on `present`. */}
              {!entry.present && (
                <Alert className="bg-transparent">
                  <CircleSlash className={TONE_TEXT.neutral} />
                  <AlertTitle>No checkout is attributed to this loop</AlertTitle>
                  <AlertDescription className="space-y-3">
                    <p>
                      It is on the roster, but no registered worktree carries its record or name. Nothing about it is
                      known.
                    </p>
                    {createCheckout}
                  </AlertDescription>
                </Alert>
              )}
              {entry.present && entry.supervisors !== undefined && <LoopRepositories entry={entry} onChanged={refresh} />}
              {entry.stateProblem && <StateProblem problem={entry.stateProblem} />}
              {entry.stopReason && <StopReason reason={entry.stopReason} />}
              {entry.retry && <RetryState retry={entry.retry} />}
              {entry.runnerFailure.state === "failed" && (
                <RunnerFailure failure={entry.runnerFailure} repoUrl={entry.repoUrl} />
              )}

              {entry.present && !entry.presence && (
                <Alert className="bg-transparent">
                  <CircleSlash className={TONE_TEXT.warn} />
                  <AlertTitle>Agents unknown</AlertTitle>
                  <AlertDescription>
                    {entry.presenceProblem === "unattributed"
                      ? "The observer read this worktree but did not attribute it to this loop, so its agents are not shown."
                      : "The observer could not read this worktree, so only the durable record is shown."}
                  </AlertDescription>
                </Alert>
              )}
            </>
          )}

          {entry.present && (
            <LoopSections
              project={project}
              entry={entry}
              phone={phone}
              panel={panel}
              controlStatus={controlStatus}
              usage={usage}
              tasks={costTasks}
              doctor={doctor}
              nowMs={nowMs}
              refresh={refresh}
              navigate={navigate}
            />
          )}
          {(offerTalk || talk.open) && (
            <ChatSheet chat={talk.chat} loop={entry.loop} live={entry.supervisor === "alive"} open={talk.open} onOpenChange={talk.setOpen} onClosed={focusControls} />
          )}
        </>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- app */

/** What the bottom bar says of the project. */
interface PhoneMarks {
  /** Null while unknown. */
  unread: number | null;
  needsYou: boolean;
  /** That main is red, in words; null while it is not known to be. */
  mainRed: string | null;
}

/** Read on a phone only: a wider sidebar shows neither, so there it costs no request. Main comes with the overview, which every page polls. */
function usePhoneMarks(data: DashboardOverview | null, wanted: boolean): PhoneMarks {
  const loops = data?.loops ?? [];
  const unread = useUnreadAlerts(wanted);
  const holds = useLoopHolds(wanted ? loops.map((entry) => entry.loop) : []);
  return { unread, needsYou: wanted && loops.some((entry) => needsOperator(entry, holds.get(entry.loop))), mainRed: mainRedWords(data?.mainCi) };
}

/** The bottom bar of a project's pages. None on All projects, which gives its own places (`factory.tsx`). */
function ProjectDock({ project, screen, marks, children }: { project: string; screen: Screen; marks: PhoneMarks; children: React.ReactNode }) {
  const here = barPlaceOf(screen.page);
  const places: BarPlace[] = BAR_PAGES.map(({ page: id, label }) => {
    const { path, icon } = id === "project" ? PROJECT_PAGE : PAGES.find((entry) => entry.id === id)!;
    const current = here.page === id;
    const place = { id, label, icon, current, behind: current && here.behind, href: pagePath(project, path) };
    if (id === "agents") return { ...place, mark: { dot: marks.needsYou, says: "an agent needs you" } };
    if (id === "notifications") return { ...place, mark: { count: marks.unread ?? 0, says: `${marks.unread ?? 0} unread` } };
    if (id === "project") return { ...place, mark: { dot: marks.mainRed !== null, tone: "bad", says: marks.mainRed ?? "" } };
    return place;
  });
  return <PhoneDock places={screen.page === "factory" ? null : places}>{children}</PhoneDock>;
}

/**
 * A sidebar page link, typed against the route tree. Agents' `/p/$project/`
 * keeps the address the hand-written link wrote, trailing slash included.
 */
function PageNavLink({
  to,
  project,
  children,
  ...props
}: Omit<React.ComponentProps<"a">, "href" | "onClick"> & {
  to: (typeof PAGES)[number]["to"];
  project: string;
}) {
  return (
    <RouterLink
      {...props}
      to={to}
      params={{ project }}
      // Exact: the router's default is a prefix match, and every page of the
      // project sits under `/p/$project`, so the Agents link would claim to be
      // the current page everywhere (aria-current) beside the real one.
      activeOptions={{ exact: true }}
      onClick={scrollTopOnPlainClick}
    >
      {children}
    </RouterLink>
  );
}

/**
 * The sidebar's link into Settings: the project's own General page, where the
 * Factory's pages are one click away.
 */
function SettingsLink({ project, children, ...props }: Omit<React.ComponentProps<"a">, "href" | "onClick"> & { project: string }) {
  return (
    <RouterLink
      {...props}
      to="/p/$project/settings/$section"
      params={{ project, section: "general" }}
      onClick={scrollTopOnPlainClick}
    >
      {children}
    </RouterLink>
  );
}

/**
 * The way into Settings from the header of All projects, whose sidebar is the
 * rail alone.
 */
function FloorSettingsLink() {
  return (
    <Tip content={SETTINGS_TITLE}>
      <Button asChild variant="ghost" size="icon" className="size-8 text-muted-foreground">
        <RouterLink
          to="/settings/$section"
          params={{ section: "general" }}
          aria-label={SETTINGS_TITLE}
          onClick={scrollTopOnPlainClick}
        >
          <SettingsIcon className="size-4" />
        </RouterLink>
      </Button>
    </Tip>
  );
}

/**
 * A loop in the sidebar: a link to its page, and on right-click the same
 * actions menu its card has on the Agents page. The control read is the
 * card's own, shared through the Query layer, so the sidebar adds no poll.
 */
function SidebarLoop({
  entry,
  project,
  active,
  navigate,
  onSent,
}: {
  entry: DashboardLoop;
  project: string;
  active: boolean;
  navigate: (path: string) => void;
  onSent: () => void;
}) {
  const control = useLoopControl(entry.loop);
  const refreshControl = control.refresh;
  const refresh = useCallback(() => {
    refreshControl();
    onSent();
  }, [refreshControl, onSent]);
  // The one state the sidebar animates: a live loop held for an approval wants you.
  const hold = control.read.state === "loading" ? null : (control.read.data?.hold ?? null);
  const awaiting = awaitsApproval(entry, hold?.kind ?? null);
  return (
    <SidebarMenuItem>
      <Controls entry={entry} status={control.read.state === "loading" ? null : control.read.data} onSent={refresh} contextMenu navigate={navigate}>
        <SidebarMenuButton
          asChild
          isActive={active}
          tooltip={[entry.loop, loopWorkTooltip(entry), entry.loopStatus].filter(Boolean).join(" · ")}
        >
          <Link
            to={`/loops/${encodeURIComponent(entry.loop)}`}
            href={pagePath(project, `/loops/${encodeURIComponent(entry.loop)}`)}
            navigate={navigate}
          >
            {/* The same face the loop's card wears, still here; its status is the dot at the row's end. */}
            <Blobatar name={entry.loop} className="size-5 shrink-0" blobatar={{ expression: expressionFor(entry, control.read.state === "loading" ? null : control.read.data) }} />
            <span className="shrink-0">{entry.loop}</span>
            {loopWorkLabel(entry) && (
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                {loopWorkLabel(entry)}
              </span>
            )}
          </Link>
        </SidebarMenuButton>
        {/* Status as a dot, not a word, so the row keeps room for its PR or issue; the word stays in the tooltip and for screen readers. The sidebar's only motion is the dot of a loop that wants you. */}
        <SidebarMenuBadge>
          <Dot tone={awaiting ? "warn" : toneOf(entry.loopStatus)} pulse={awaiting} />
          <span className="sr-only">{entry.loopStatus}</span>
        </SidebarMenuBadge>
      </Controls>
    </SidebarMenuItem>
  );
}

/** The sidebar of a wide screen. A phone has none: its bar, the Project page and the header's sheet of projects lead everywhere. */
function AppSidebar({
  screen,
  feed,
  navigate,
  project,
  projects,
  rail,
  setup,
  go,
  onSent,
}: {
  screen: Screen;
  feed: Feed<DashboardOverview>;
  /** Refreshes the feed after a loop action from the sidebar. */
  onSent: () => void;
  navigate: (path: string) => void;
  project: string;
  projects: readonly ProjectView[] | null;
  /** The project rail, computed once in ProjectApp and shared with the header's switcher. */
  rail: RailView;
  /** Where the project's setup stands; null when it is ready or not known. */
  setup: SetupStamp | null;
  go: (path: string) => void;
}) {
  const view = overviewView(feed, setup);
  const data = view.kind === "data" ? view.data : null;
  const badges: Partial<Record<Page, number | string>> = data
    ? {
        agents: data.loops.length,
        ownership: data.ownership.contested.length || undefined,
        reconciliation:
          data.reconciliation.orphaned.length +
            data.reconciliation.prunable.length +
            unattributedRows(data.unattributed).length || undefined,
      }
    : {};
  const onFloor = screen.page === "factory";
  const inSettings = isSettingsScreen(screen);
  const sectionChanges = useSectionChanges();
  const path = projects?.find((entry) => entry.id === project)?.path ?? null;
  // shadcn's nested-sidebar layout: the project rail is a fixed column, the
  // project's own pages sit beside it, and collapsing the sidebar leaves the rail.
  return (
    <Sidebar collapsible="icon" className="overflow-hidden">
      <div className="flex size-full">
        <div className="w-(--sidebar-width-icon) shrink-0 border-r border-sidebar-border group-data-[collapsible=icon]:border-r-0">
          <ProjectRail view={rail} onFloor={onFloor} floorPath={FACTORY_PATH} go={go} pages={RAIL_PAGES} />
        </div>
        {/* On the floor no project is open, so the project's pages and loops step aside and the rail stands alone. */}
        <div className={cn("flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden", onFloor && "hidden")}>
          {isSettingsScreen(screen) ? (
            <SettingsNav
              place={settingsPlace(screen, project)}
              project={project}
              projects={projects}
              changes={sectionChanges}
            />
          ) : (
          <>
          <SidebarHeader>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild size="lg">
                  <Link to="/" href={pagePath(project, "/")} navigate={navigate}>
                    <div className="grid min-w-0 flex-1 text-left leading-tight">
                      <span className="truncate font-semibold">{projectName(projects, project)}</span>
                      <span className="truncate font-mono text-xs text-muted-foreground">{path ?? "Ralph · project"}</span>
                    </div>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Dashboard</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {PAGES.map((page) => (
                    <SidebarMenuItem key={page.id}>
                      <SidebarMenuButton asChild isActive={screen.page === page.id} tooltip={page.title}>
                        <PageNavLink to={page.to} project={project}>
                          <page.icon />
                          <span>{page.title}</span>
                        </PageNavLink>
                      </SidebarMenuButton>
                      {badges[page.id] !== undefined && <SidebarMenuBadge>{badges[page.id]}</SidebarMenuBadge>}
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup>
              <SidebarGroupLabel>Loops</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {data
                    ? data.loops.map((entry) => (
                        <SidebarLoop
                          key={entry.loop}
                          entry={entry}
                          project={project}
                          active={screen.page === "loop" && screen.name === entry.loop}
                          navigate={navigate}
                          onSent={onSent}
                        />
                      ))
                    : view.kind === "not-ready" || view.kind === "error"
                      ? (
                          <SidebarMenuItem>
                            <p className="px-2 py-1.5 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                              {view.kind === "error" ? "The loops could not be read." : `${view.setup.label}. ${view.setup.detail}`}
                            </p>
                          </SidebarMenuItem>
                        )
                      : [0, 1, 2].map((index) => (
                        <SidebarMenuItem key={index}>
                          <SidebarMenuSkeleton showIcon />
                        </SidebarMenuItem>
                      ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={inSettings} tooltip={SETTINGS_PAGE.title}>
                  {/* "true", not "page": it opens General, and any section may be the one on screen. */}
                  <SettingsLink project={project} aria-current={inSettings ? "true" : undefined}>
                    <SETTINGS_PAGE.icon />
                    <span>{SETTINGS_PAGE.title}</span>
                  </SettingsLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
          </>
          )}
        </div>
      </div>
      <SidebarRail />
    </Sidebar>
  );
}

/** The PR the loop opened for its current issue, from its issue history; null before one exists. */
function currentPr(entry: DashboardLoop): number | null {
  if (entry.issue === null) return null;
  return entry.presence?.issues.find((issue) => issue.issue === entry.issue)?.pr ?? null;
}

/** What the sidebar shows beside a loop's name: one number, the PR once opened, else the issue. */
function loopWorkLabel(entry: DashboardLoop): string | null {
  if (entry.issue === null) return null;
  const pr = currentPr(entry);
  return pr === null ? `#${entry.issue}` : `PR #${pr}`;
}

/** The row's hover detail keeps both numbers and the issue's title. */
function loopWorkTooltip(entry: DashboardLoop): string | null {
  if (entry.issue === null) return null;
  const pr = currentPr(entry);
  const label = pr === null ? `#${entry.issue}` : `#${entry.issue} · PR #${pr}`;
  return entry.issueTitle ? `${label} ${entry.issueTitle}` : label;
}

const LAST_PROJECT_KEY = "ralph.dashboard.lastProject";

/** The project used last, remembered in this browser; storage may be unavailable. */
function rememberedProject(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

function rememberProject(project: string): void {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, project);
  } catch {
    // Not remembered: `/` opens the first project instead.
  }
}

/**
 * The root route's component, a gate that calls no read hook: the intake
 * surface and the open intake deployment must not fire a single dashboard read
 * (felipearos/ralph#459), so which of the three it is gets decided here,
 * before any component that reads mounts.
 */
export function App() {
  const { screen, project } = useScreen();
  // The one place the browser title is set (#618). No cleanup: every screen
  // has a title, so the next one replaces this.
  const title = screen.page !== "intake" && isIntakeSurface() ? INTAKE_NOT_FOUND_TITLE : documentTitle(screen, project);
  useEffect(() => {
    document.title = title;
  }, [title]);
  // The intake page stands alone: no chrome, no project reads, and it records
  // no screen project, since nothing of the dashboard's acts under it.
  if (screen.page === "intake") return <Outlet />;
  // The open intake deployment serves intake and nothing else; every other address is not found there.
  if (isIntakeSurface()) return <IntakeNotFound project={project} />;
  return <DashboardApp />;
}

/** The loop dashboard: the landing, the All projects floor, or a project's chrome around its page. */
function DashboardApp() {
  const { screen, project, rest } = useScreen();
  const go = useGo();
  // Recorded in the render body, before any child renders: children's reads
  // and the handlers on screen run after this render, so they act on the
  // project shown, not one the address bar has already moved to. The floor's
  // address names no project, so it records null and its reads stay unscoped.
  // The projects read is unscoped, so it may run before the record.
  const projects = useProjects().read;
  const list = projects.state === "loading" ? null : (projects.data?.projects ?? null);
  // The floor and the host's settings name no project: they keep the sidebar
  // of the project used last, so the way back into a project is one click.
  const unscoped = screen.page === "factory" || screen.page === "host-settings";
  const chrome = unscoped ? (list !== null ? landingProject(list, rememberedProject()) : null) : project;
  // The floor hides that project's loops and header actions; the host's
  // settings draw them live, so their reads and commands must act on the
  // project they show, not fall to the server's first project unscoped.
  // The host-settings read and write are global rows, unscoped either way.
  setScreenProject(screen.page === "host-settings" ? chrome : project);
  // The landing draws its own body (LandingPage): no chrome, no project reads.
  if (screen.page === "landing") return <Outlet />;
  // The host's settings apply before any project exists (or while the list is
  // unreadable), so they draw in a bare shell rather than wait on one.
  if (chrome === null && screen.page === "host-settings") return <PageFrame><BareShell section={screen.section} /></PageFrame>;
  if (chrome === null) return <NoProjectYet projects={projects} go={go} opening={screen.page === "factory" ? "Opening All projects…" : undefined} />;
  // Keyed by project: switching remounts every page, so nothing on screen
  // belongs to the project that was shown before. One element for the floor
  // and a project's pages, so moving between the floor and the project whose
  // sidebar it keeps does not remount the chrome.
  return (
    <PageFrame>
      <ProjectApp key={chrome} project={chrome} screen={screen} rest={rest} projects={list} go={go} />
    </PageFrame>
  );
}

/**
 * `/` and an unscoped old bookmark (`/usage`): opens the project used last,
 * else the first, keeping the page (`/usage` lands on `/p/<last>/usage`).
 */
export function LandingPage(): React.ReactNode {
  const { rest } = useScreen();
  // The query goes along: `/?ticket=5` opens that ticket in the project (#862).
  const query = useRouterState({ select: (state) => state.location.searchStr });
  const go = useGo();
  const projects = useProjects().read;
  const list = projects.state === "loading" ? null : (projects.data?.projects ?? null);
  useEffect(() => {
    if (list === null) return;
    const landing = landingProject(list, rememberedProject());
    if (landing !== null) go(`${pagePath(landing, rest)}${query}`, { replace: true });
  }, [rest, query, list, go]);
  return <NoProjectYet projects={projects} go={go} />;
}

/** Between the frame and the page: on a phone, 16px at the sides and 12px under the header (#990). */
const GUTTER = "px-4 pt-3 pb-8 md:px-8 md:pt-8";

/** What every project page says of itself, at its foot or, on a phone, in the header's help. */
const REFRESH_NOTE = `Refreshes every ${POLL_MS / 1000} seconds. Loop controls leave a command in the loop's inbox, applied at its next iteration boundary; the outcome shown is what the loop recorded.`;

/** The host's settings, drawn without the project chrome while there is no project: their title and the route's body. */
function BareShell({ section }: { section: string }) {
  const phone = usePhone();
  const sessionEnded = useSessionEnded();
  const tf = useTimeFormat();
  return (
    <div data-bare-shell className="min-h-svh">
      <header data-frame-header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
        {!phone && <h1 className="truncate text-sm font-medium">{HOST_SETTINGS_TITLE}</h1>}
        <SettingsMenuPhone place={{ scope: "factory", section }} phone={phone} project={null} projects={null} />
        <div className="ml-auto md:hidden">
          <PageHelpButton />
        </div>
      </header>
      {sessionEnded ? <SessionEndedStrip text={SESSION_ENDED} /> : <OldDataLine clock={tf} />}
      <main data-page-body className={cn("mx-auto w-full max-w-6xl", GUTTER)}>
        <Outlet />
      </main>
    </div>
  );
}

/** While there is no project to open: none registered yet, the list unreadable, or still loading. */
function NoProjectYet({
  projects,
  go,
  opening = "Opening your project…",
}: {
  projects: ReturnType<typeof useProjects>["read"];
  go: (path: string, options?: { replace?: boolean }) => void;
  /** What the wait leads to: the remembered project, or the floor, which waits on the same list. */
  opening?: string;
}) {
  const [adding, setAdding] = useState<AddTab | null>(null);
  const addLock = useCommandAvailability("/api/projects");
  const sessionEnded = useSessionEnded();
  const list = projects.state === "loading" ? null : (projects.data?.projects ?? null);
  return (
    <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 px-6">
      {sessionEnded && <SessionEndedStrip text={SESSION_ENDED} />}
      {list !== null && list.length === 0 ? (
        <>
          <div className="grid gap-1">
            <h1 className="text-lg font-semibold">Add your first project</h1>
            <p className="text-sm text-muted-foreground">Ralph runs agents on a git repo. Where's yours?</p>
          </div>
          <FirstProjectSources disabled={addLock.disabled} onPick={setAdding} />
          {/* No "start the dashboard from a checkout" here: the server seeds only a
              missing registry from its cwd, so with an empty one already written
              that advice would do nothing. */}
          <LocalOnlyNote route="/api/projects" className="text-center" />
          {/* With no project there is no sidebar: the host's settings still need a way in. */}
          <RouterLink to="/settings" className="text-center text-xs text-muted-foreground underline-offset-4 hover:underline">
            {HOST_SETTINGS_TITLE}
          </RouterLink>
          <AddProjectDialog
            open={adding !== null}
            initialTab={adding ?? "local"}
            onOpenChange={(open) => !open && setAdding(null)}
            onAdded={(result) => {
              setAdding(null);
              go(pagePath(result.project.id, "/"));
            }}
          />
        </>
      ) : projects.state === "error" && list === null ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load the projects</AlertTitle>
          <AlertDescription>{projects.message}</AlertDescription>
        </Alert>
      ) : (
        // Still reading the list, or about to open the project it names: say
        // which, over the shape of the projects it is reading, rather than a
        // lone grey block in an empty screen.
        <>
          <div className="grid gap-1">
            <h1 className="text-lg font-semibold">{opening}</h1>
            <p className="text-sm text-muted-foreground">Reading the projects this machine runs.</p>
          </div>
          <div className="rounded-xl border px-4 py-3">
            <SkeletonRows count={3} />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Whether `element` is wide enough for the page and the side panel at their
 * minimums, with the handle between them. Measured, not a media query, since
 * the project sidebar beside it is open or collapsed. Null until measured, so
 * a wide screen does not flash the sheet a narrow one gets.
 */
function useFitsSplit(element: HTMLElement | null): boolean | null {
  const [fits, setFits] = useState<boolean | null>(null);
  useEffect(() => {
    if (element === null) return;
    const check = () => setFits(element.getBoundingClientRect().width >= PAGE_MIN_SIZE + PANEL_SIZE.min + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return fits;
}

/** Set on the history entry a tap on a number pushed: the entry under it is the page without the sheet. */
const OVER_PAGE = "panelOverPage";

/**
 * The ticket or PR the address names (`?ticket=5`, `?pull=7`), and how to
 * change it. Opening over the page adds a history entry, so Back closes it;
 * going from one to another, or closing one a link opened, rewrites the entry.
 */
function usePanelAddress(): { tab: AddressTab | null; open: (tab: AddressTab, how?: OpenHow) => void; close: () => void } {
  const router = useRouter();
  const search = useRouterState({ select: committedSearch });
  const named = addressTab(search);
  const key = named === null ? null : tabKey(named);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- by its content: every navigation parses a new object.
  const tab = useMemo(() => named, [key]);
  /** The tab being closed: Back lands a moment later, and a second press before then would leave the page. */
  const closing = useRef<AddressTab | null>(null);
  useEffect(() => {
    closing.current = null;
  }, [tab]);

  const show = useCallback(
    (next: AddressTab | null, replace: boolean, overPage: boolean, leavesSheet = false) => {
      // Not `go`: that scrolls to the top, and the page under the sheet stays where it was read.
      const options = {
        href: withAddressTab(router.state.location.href, next),
        replace,
        resetScroll: false,
        // A detail sheet the ticket was opened from stays open under it (#993), unless it asked to be left.
        state: { ...(!leavesSheet && keptSheetState(router.state.location.state, next !== null)), ...(overPage && { [OVER_PAGE]: true }) },
      };
      // A built string is no typed route, as in `usePreloadHref`.
      void router.navigate(options as unknown as Parameters<typeof router.navigate>[0]);
    },
    [router],
  );
  const overPage = useCallback(() => OVER_PAGE in router.state.location.state, [router]);
  const open = useCallback(
    (next: AddressTab, how: OpenHow = {}) => {
      // In the place of the sheet's own entry: Back from the ticket is then the list. Under a second view there are two.
      if (tab === null && how.leavesSheet === true && sheetEntry(router.state.location.state)?.view === null) show(next, true, true, true);
      else if (tab === null) show(next, false, true);
      else show(next, true, overPage());
    },
    [tab, show, overPage, router],
  );
  const close = useCallback(() => {
    if (tab === null || closing.current === tab) return;
    closing.current = tab;
    if (overPage()) router.history.back();
    else show(null, true, false);
  }, [tab, show, overPage, router]);
  return { tab, open, close };
}

/** Where a Settings page sits; `project` is the one in the chrome. */
const settingsPlace = (screen: SettingsScreen, project: string): SettingsPlace =>
  screen.page === "host-settings" ? { scope: "factory", section: screen.section } : { scope: "project", project, section: screen.section };

/**
 * The header of a Settings page: where it sits, Factory or a project, then the
 * page. On a phone, which has no sidebar beside it, it opens the other pages.
 */
function SettingsCrumb({ screen, project, projects }: { screen: SettingsScreen; project: string; projects: readonly ProjectView[] | null }) {
  const phone = usePhone();
  const place = settingsPlace(screen, project);
  const { scope, section } = settingsPlaceTitle(place, projects);
  return (
    <>
      {!phone && (
        <h1 className="flex min-w-0 items-center gap-1.5 truncate text-sm">
          <span className="text-muted-foreground">{SETTINGS_TITLE}</span>
          <span className="text-muted-foreground/60">/</span>
          <span className="truncate text-muted-foreground">{scope}</span>
          <span className="text-muted-foreground/60">/</span>
          <span data-frame-title className="shrink-0 font-medium">{section}</span>
        </h1>
      )}
      <SettingsMenuPhone place={place} phone={phone} project={project} projects={projects} />
    </>
  );
}

function ProjectApp({
  project,
  screen,
  rest,
  projects,
  go,
}: {
  project: string;
  screen: Screen;
  /** The page path below the project, which the rail keeps when switching project. */
  rest: string;
  projects: readonly ProjectView[] | null;
  go: (path: string, options?: { replace?: boolean }) => void;
}) {
  useEffect(() => rememberProject(project), [project]);
  const navigate = useCallback((to: string) => go(pagePath(project, to)), [go, project]);
  // One poll of the dashboard feeds the sidebar, the overview pages and the loop page.
  // The store's `refresh` is stable per project, so it can be passed down as before.
  const { read: feed, refresh } = useDashboard(project);
  // Changes pushed by the server refresh that same read at once (#724), and
  // the controls, notifications, history, agents and other projects' health
  // reads (#729); the roster names the per-loop keys. A failed poll keeps its
  // last data, so the per-loop reads stay live through one.
  const roster = feed.state === "loading" ? null : feed.data;
  const rosterAt = roster === null ? null : Date.parse(roster.generatedAt);
  const liveStatus = useLiveStream(project, roster === null ? [] : roster.loops.map((loop) => loop.loop));
  // Every view below names tickets the way this project's tracker does.
  // A failed poll keeps its last answer, which still names this project's tracker.
  const tracker: TrackerState = feed.state !== "loading" && feed.data != null ? "known" : feed.state === "error" ? "failed" : "loading";
  if (feed.state !== "loading" && feed.data != null) {
    setTrackerLinks(feed.data.tracker);
    setRepositories(feed.data.frontier?.repos);
  }
  const { read: setup, refresh: refreshSetup } = useProjectSetup(project);
  const stamp = setupStamp(dataOf(setup));
  const phone = useIsMobile();
  const overview = overviewView(feed, stamp);
  const marks = usePhoneMarks(overview.kind === "data" ? overview.data : null, phone && screen.page !== "factory");
  // Every other project, read locally for the switcher. The server reads each
  // at most every 30 seconds however often this asks; while the stream is
  // live it is refreshed when another project's hub reports a change (`_/health`).
  const { read: others, refresh: refreshOthers } = useProjectsHealth(project);
  const health = others.state === "loading" ? null : (others.data?.projects ?? null);
  // Every project's sleep for the rail's moon and the floor's cards: the
  // others' from the health read, this one's from the read its banner polls.
  const { read: ownSleepRead, refresh: refreshOwnSleep } = useProjectSleep(project);
  const tf = useTimeFormat();
  const ownSleep = sleepState(ownSleepRead, tf.stamp, tf.zone);
  const sleeps = useMemo<ProjectSleeps>(
    () => ({
      of: (id) => {
        if (id === project) {
          if (ownSleep.kind === "asleep") return { since: ownSleep.since, why: ownSleep.why, until: ownSleep.until };
          return ownSleep.kind === "awake" ? null : undefined;
        }
        const entry = health?.find((view) => view.project === id);
        return entry === undefined ? undefined : entry.sleep;
      },
      refresh: () => {
        refreshOthers();
        refreshOwnSleep();
      },
    }),
    // The read, not `ownSleep`: sleepState builds a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, ownSleepRead, health, refreshOthers, refreshOwnSleep],
  );
  // Remote only: whether the machine is there, for the banner and the control lock.
  const bridge = useBridgeStatus(project).read;
  const bridgeStatus = bridge.state === "loading" ? null : bridge.data;
  const sessionEnded = useSessionEnded();
  const bridgeRead: BridgeRead = {
    status: bridgeStatus,
    error: bridge.state === "error" ? bridge.message : null,
    snapshotAt: feed.state === "ready" ? (feed.snapshotAt ?? null) : feed.state === "error" && feed.pushed === true ? (feed.at ?? null) : null,
  };
  const page: ProjectPage = { project, feed, setup, refresh, refreshSetup, navigate, projects };
  // One rail for the sidebar and the header's switcher. In Settings a tile
  // stays in Settings: on a Factory page it opens that project's General
  // settings, on a project's page the same section of the other.
  const rail = railView({
    projects,
    selected: project,
    rest: screen.page === "host-settings" ? "/settings/general" : rest,
    health,
    selectedLoops: roster?.loops ?? null,
    onFloor: screen.page === "factory",
    selectedSleep: sleeps.of(project) ?? null,
    formatInstant: tf.stamp,
    timeZone: tf.zone,
  });
  // The side panel: per-project tabs, and the split's width remembered across visits.
  const [panel, setPanel] = usePanelState(project);
  // The panel opens only where the page and the panel both get their minimum
  // beside the sidebar: not on a phone, nor on a laptop with the sidebar open.
  const [inset, setInset] = useState<HTMLElement | null>(null);
  const fits = useFitsSplit(inset);
  // Only the pages that draw tickets or PRs carry it (`PANEL_PAGES`).
  const hasPanel = pageHasPanel(screen.page);
  const panelShown = fits === true && hasPanel;
  const settingsMode = isSettingsScreen(screen);
  const onFloor = screen.page === "factory";
  const viewName = useViewName();
  const [rulesOpen, setRulesOpen] = useState(false);
  const panelOpen = panel.open && panelShown;
  // A ticket or PR number on the page opens its tab here (`PanelOpenerContext`).
  const address = usePanelAddress();
  const { tab: named, close: closeAddress } = address;
  // The one the panel has shown: when its room goes (the sidebar opens beside
  // it), it goes with the panel, as any tab does, and no sheet covers the page.
  const [besidePage, setBesidePage] = useState<AddressTab | null>(null);
  const lostRoom = fits === false && named !== null && named === besidePage;
  useEffect(() => {
    if (!panelShown || named === null) return;
    setPanel((current) => openTab(current, named));
    setBesidePage(named);
  }, [panelShown, named, setPanel]);
  useEffect(() => {
    if (lostRoom) closeAddress();
  }, [lostRoom, closeAddress]);
  // The address names the tab in front: closing that tab, or showing another, takes the query off.
  const changePanel = useCallback(
    (next: (state: PanelState) => PanelState) => {
      setPanel(next);
      if (named !== null && !showsTab(next(panel), named)) closeAddress();
    },
    [setPanel, panel, named, closeAddress],
  );
  const openInPanel = useCallback((tab: AddressTab) => changePanel((current) => openTab(current, tab)), [changePanel]);
  // Where the panel does not fit, the same numbers open the full-screen sheet.
  const opener = panelShown ? openInPanel : fits === false && hasPanel ? address.open : null;
  const split = useDefaultLayout({ id: "ralph.dashboard.split", panelIds: panelOpen ? ["page", "side"] : ["page"] });
  const repoUrl = feed.state === "loading" ? null : (feed.data?.loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "]" && panelShown && !event.defaultPrevented && !typingOrBusy(event)) {
        changePanel((current) => ({ ...current, open: !current.open }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changePanel, panelShown]);

  return (
    <ProjectSleepsContext.Provider value={sleeps}>
      <BridgeContext.Provider value={bridgeStatus}>
        {/* Wide enough for the project rail beside the pages; collapsed, and on the floor, only the rail shows. */}
        <SidebarProvider
          style={
            {
              "--sidebar-width": screen.page === "factory" ? RAIL_WIDTH : "19.5rem",
              "--sidebar-width-icon": RAIL_WIDTH,
            } as React.CSSProperties
          }
        >
          {!phone && <AppSidebar
            screen={screen}
            feed={feed}
            navigate={navigate}
            project={project}
            projects={projects}
            rail={rail}
            setup={stamp}
            go={go}
            onSent={refresh}
          />}
          <ProjectDock project={project} screen={screen} marks={marks}>
          <SidebarInset ref={setInset}>
            <header data-frame-header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
              {/* The floor's sidebar is the rail alone, which collapsing would not change. */}
              {!onFloor && <SidebarTrigger className="-ml-1 max-md:hidden" />}
              {/* First, and drawn at any width: only its chip is a phone's, and a sheet that is open stays when the screen turns. */}
              {!settingsMode && (
                <ProjectSheet
                  phone={phone}
                  project={onFloor ? null : project}
                  title={onFloor ? (viewName ?? "") : screenTitle(screen)}
                  rail={rail}
                  floorPath={FACTORY_PATH}
                  go={go}
                  // An ended session reads nothing more, so nobody knows; its strip says how old the page is.
                  connection={isRemote() && !sessionEnded ? connectionOf(bridgeRead, { nowMs: Date.now(), time: (at) => shortTime(at, new Date(), tf) }) : null}
                />
              )}
              {settingsMode ? (
                <SettingsCrumb screen={screen} project={project} projects={projects} />
              ) : phone ? null : onFloor ? (
                <h1 className="truncate text-sm font-medium">{screenTitle(screen)}</h1>
              ) : (
                <>
                  <ProjectCrumb project={project} title={screenTitle(screen)} rail={rail} go={go} />
                  <HealthPills loops={roster?.loops ?? null} onOpen={() => navigate("/")} />
                </>
              )}
              {onFloor && (
                <div className="ml-auto flex items-center gap-1">
                  <FloorSettingsLink />
                  {/* Hidden, not left out: its dialog stays when the screen turns. A phone's sheet of projects has the button. */}
                  <div className="contents max-md:hidden">
                    <AddProjectButton go={go} />
                  </div>
                  <PageHelpButton after={REFRESH_NOTE} />
                </div>
              )}
              {settingsMode && (
                <div className="ml-auto md:hidden">
                  <PageHelpButton />
                </div>
              )}
              {/* The stamp and routing are one project's; the floor reads every project and says so itself. */}
              {!onFloor && !settingsMode && (
                <div className="ml-auto flex items-center gap-1">
                  <div className="mr-2 hidden items-center gap-2 sm:flex">
                    <FeedStamp project={project} feed={feed} setup={stamp} live={liveStatus} />
                  </div>
                  <PageHelpButton after={REFRESH_NOTE} />
                  {/* Project-wide, like the sheets beside it: it pauses every agent of the project. On a phone this and the menu are rows of the Project page; hidden, not left out, so an open dialog stays when the screen turns. */}
                  <div className="contents max-md:hidden">
                    <ProjectSleepToggle project={project} compact />
                  </div>
                  {/* Verifier, Sentinel, Reviewer and Difficulty routing, each with its state, behind one button. It reads each state, so a phone has it only while a sheet of it is open. */}
                  {(!phone || rulesOpen) && <AgentsMenu data={feed.state === "loading" ? null : feed.data} onSheet={setRulesOpen} />}
                  <Tip content={<>Tickets and pull requests <Kbd>]</Kbd></>}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className={cn("size-8", !panelShown && "hidden", panelOpen ? "bg-accent text-foreground" : "text-muted-foreground")}
                      aria-label="Toggle side panel"
                      aria-pressed={panelOpen}
                      onClick={() => changePanel((current) => ({ ...current, open: !current.open }))}
                    >
                      <PanelRight className="size-4" />
                    </Button>
                  </Tip>
                </div>
              )}
            </header>
            {/* The strip of an ended session says how old the page is itself. */}
            {!sessionEnded && <OldDataLine clock={tf} />}
            {/* Shown on every page of the project, the floor included: a sleeping project explains its idle agents. On a phone it is a button too, so there it is only on the project's own pages. */}
            {!(phone && (onFloor || screen.page === "host-settings")) && <ProjectSleepBanner project={project} />}
            {/* About the host, so the same on every project's pages and on the floor. */}
            <HarnessNotice projects={projects} />
            {sessionEnded ? (
              <SessionEndedStrip
                text={sessionEndedText({
                  readAt: feed.state === "loading" || feed.data === null ? null : (feed.at ?? null),
                  bridge: bridgeStatus,
                  // The day too: a page left open overnight shows yesterday's data.
                  time: tf.dayTime,
                })}
              />
            ) : isRemote() && (
              <BridgeBanner {...bridgeRead} />
            )}
            {/*
              The page keeps scrolling the window, as every page's scroll-to-top,
              the router's scroll restoration and the sticky section strips
              expect: the group and the page panel drop the library's own
              overflow, and the side panel sticks under the header instead.
            */}
            <ResizablePanelGroup
              orientation="horizontal"
              className="flex-1"
              style={{ height: "auto", overflow: "visible" }}
              defaultLayout={split.defaultLayout}
              onLayoutChanged={split.onLayoutChanged}
            >
              <ResizablePanel id="page" minSize={panelOpen ? PAGE_MIN_SIZE : undefined} className="flex min-w-0 flex-col" style={{ overflow: "visible", maxHeight: "none" }}>
                <div data-page-body className={cn("mx-auto flex w-full max-w-6xl flex-1 flex-col gap-8", GUTTER)}>
                  {/* The page body is the matched route's (router.tsx); it reads what it needs from this context. */}
                  <ProjectPageContext.Provider value={page}>
                    {/* None on a page without the panel: numbers stay plain links out. */}
                    <PanelOpenerContext.Provider value={opener}>
                      <Outlet />
                    </PanelOpenerContext.Provider>
                  </ProjectPageContext.Provider>

                  {/* On a phone the header's help says it. */}
                  <footer className={cn("mt-auto pt-4 text-xs text-muted-foreground max-md:hidden", settingsMode && "hidden")}>{REFRESH_NOTE}</footer>
                </div>
              </ResizablePanel>
              {panelOpen && (
                <>
                  <ResizableHandle withHandle />
                  <ResizablePanel
                    id="side"
                    defaultSize={PANEL_SIZE.default}
                    minSize={PANEL_SIZE.min}
                    maxSize={PANEL_SIZE.max}
                    groupResizeBehavior="preserve-pixel-size"
                    className="sticky top-12 h-[calc(100svh-3rem)] min-w-0"
                    style={{ maxHeight: "calc(100svh - 3rem)" }}
                  >
                    <ProjectSidePanel project={project} tracker={tracker} loops={roster?.loops ?? null} nowMs={rosterAt} repoUrl={repoUrl} state={panel} setState={changePanel} />
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
            <PanelSheet
              project={project}
              tracker={tracker}
              loops={roster?.loops ?? null}
              nowMs={rosterAt}
              repoUrl={repoUrl}
              tab={fits === false && hasPanel && !lostRoom ? named : null}
              open={address.open}
              onClose={closeAddress}
            />
          </SidebarInset>
          </ProjectDock>
        </SidebarProvider>
      </BridgeContext.Provider>
    </ProjectSleepsContext.Provider>
  );
}

/* ----------------------------------------------------------------- pages */

/** What a page body needs from the project chrome around it. */
interface ProjectPage {
  project: string;
  feed: Feed<DashboardOverview>;
  setup: Feed<ProjectSetupView>;
  refresh: () => void;
  refreshSetup: () => void;
  navigate: (path: string) => void;
  projects: readonly ProjectView[] | null;
}

const ProjectPageContext = createContext<ProjectPage | null>(null);

function useProjectPage(): ProjectPage {
  const page = useContext(ProjectPageContext);
  // Only ProjectApp renders an Outlet, so a page outside it is a wiring bug.
  if (page === null) throw new Error("a dashboard page rendered outside ProjectApp");
  return page;
}

/** `/p/$project/`: the project's agents. */
export function AgentsPage(): React.ReactNode {
  return (
    <div data-thumb className="contents">
      <ProjectOverview page="agents" />
    </div>
  );
}

/** The pages that report on the loops: what a thumb needs of them is said once, in `phone.css` (#866). */
const REPORT_PAGES: ReadonlySet<Page> = new Set<Page>(["usage", "learnings", "evals", "ownership", "reconciliation", "labels"]);

/** One overview page under its own route, from what the project chrome polls. */
function ProjectOverview({ page }: { page: Page }): React.ReactNode {
  const { project, feed, setup, refresh, refreshSetup, navigate } = useProjectPage();
  const overview = (
    <Overview project={project} page={page} feed={feed} setup={setup} refresh={refresh} refreshSetup={refreshSetup} navigate={navigate} />
  );
  if (!REPORT_PAGES.has(page)) return overview;
  // `contents`: the mark draws no box of its own, so no layout knows it is there.
  return (
    <div data-report-page className="contents">
      {overview}
    </div>
  );
}

/** `/p/$project/project`: a phone's list of the project's other pages. It draws at any width, for a link that is opened on a wide screen. */
export function ProjectOverviewPage(): React.ReactNode {
  const { project, feed, setup } = useProjectPage();
  return <ProjectPage project={project} feed={feed} notSetUp={setupStamp(dataOf(setup)) !== null} />;
}

/** `/p/$project/notifications` */
export function NotificationsOverviewPage(): React.ReactNode {
  return <ProjectOverview page="notifications" />;
}

/** `/p/$project/usage` */
export function UsageOverviewPage(): React.ReactNode {
  return <ProjectOverview page="usage" />;
}

/** `/p/$project/backlog` */
export function BacklogOverviewPage(): React.ReactNode {
  return <ProjectOverview page="backlog" />;
}

/** `/p/$project/ci` */
export function CiOverviewPage(): React.ReactNode {
  return <ProjectOverview page="ci" />;
}

/** `/p/$project/learnings` */
export function LearningsOverviewPage(): React.ReactNode {
  return <ProjectOverview page="learnings" />;
}

/** `/p/$project/evals` (#801) */
export function EvalsOverviewPage(): React.ReactNode {
  return <ProjectOverview page="evals" />;
}

/** `/p/$project/ownership` */
export function OwnershipOverviewPage(): React.ReactNode {
  return <ProjectOverview page="ownership" />;
}

/** `/p/$project/reconciliation` */
export function ReconciliationOverviewPage(): React.ReactNode {
  return <ProjectOverview page="reconciliation" />;
}

/** `/p/$project/labels` */
export function LabelsOverviewPage(): React.ReactNode {
  return <ProjectOverview page="labels" />;
}

/** `/p/$project/loops/$name`: one loop, named by the route's (decoded) param. */
export function LoopPage(): React.ReactNode {
  const { project, feed, setup, refresh, navigate } = useProjectPage();
  const { name } = useParams({ from: "/p/$project/loops/$name" });
  const stamp = setupStamp(dataOf(setup));
  // Keyed by loop: a command or answer pending on one loop must never carry over to another's page.
  // `ProjectApp` is keyed by project, so a loop of the same name in another project starts fresh too.
  return (
    <div data-thumb className="contents">
      <LoopDetail key={name} project={project} name={name} dashboard={feed} setup={stamp} onSent={refresh} navigate={navigate} />
    </div>
  );
}

/** `/p/$project/settings/$section`: one route for every section, so the draft survives moving between them. */
export function SettingsPage(): React.ReactNode {
  const { project } = useProjectPage();
  const { section } = useParams({ from: "/p/$project/settings/$section" });
  // Keyed by project: a draft typed on one project must never carry over to another's.
  return <ProjectSettings key={project} project={project} section={projectSection(section).id} />;
}

/** `/p/$project/states` */
export function StatesPage(): React.ReactNode {
  return <StatesGallery />;
}

/** `/settings/$section`: the Factory's settings, in the chrome of the project used last or in a bare shell. */
export function HostSettingsPage(): React.ReactNode {
  const { section } = useParams({ from: "/settings/$section" });
  // Optional: before any project exists the page draws in a bare shell, with no project chrome around it.
  const page = useContext(ProjectPageContext);
  return <FactorySettings section={factorySection(section).id} project={page?.project ?? null} />;
}

/** `/factory`: every project, drawn in the chrome of the project used last. */
export function FloorPage(): React.ReactNode {
  const { projects } = useProjectPage();
  return <Factory projects={projects} />;
}

/** `/p/$project/intake`: the intake surface, outside the project chrome (App draws none around it). */
export function IntakeRoutePage(): React.ReactNode {
  const { project } = useParams({ from: "/p/$project/intake" });
  return <IntakePage project={project} />;
}
