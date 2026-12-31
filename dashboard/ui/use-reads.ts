/**
 * The React binding over the page's reads (#603): one `useSyncExternalStore`
 * per panel, one entry per URL however many panels read it.
 *
 * Every polled read goes through the Query layer (#727, #733, spec #722): the
 * dashboard snapshot (the shell's read, the floor's per-project reads and the
 * hover preload of a link, #739), the projects list and health, setup, sleep, bridge,
 * usage, Sentinel panel, notifications, history, agents, labels and intake.
 * It keeps a read's data for a while after its panel closes, so going back
 * shows it at once. Since #734 the one-shot reads, the loop controls (batched,
 * with their per-loop fallback) and the busy flags of the lineup catalogue and
 * the GitHub repos go through it too, and so do `useRead`, `useReads` and
 * `useReadBusy`: the read store is gone (#738), and the Query layer is the
 * page's only read layer.
 */
import type { AlertPageQuery } from "../alert-filter";
import { firstUsageAsk, type UsageAsk } from "../usage-tasks";
import type { HoldKind } from "./bottom-bar-model";
import { FIRST_ALERT_PAGE } from "./feed-model";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type {
  AgentsView,
  BridgeStatusView,
  ControlView,
  Dashboard,
  DashboardLoop,
  DashboardOverview,
  FrontierRead,
  PullDetailView,
  PullDiffView,
  TicketDetailView,
  TicketOpenersView,
  TicketWorkRow,
  GithubReposView,
  ProjectSourcesView,
  GuideView,
  HistoryView,
  HarnessVersionView,
  HostSettingsView,
  IntakeMetricsView,
  IntakeSessionView,
  IntakeView,
  JavView,
  LabelsView,
  AutomationsView,
  ConnectorsView,
  NotificationFeed,
  NotificationsView,
  ProjectPromptsView,
  ProjectSettingsView,
  SettingsSuggestionsView,
  ProjectReposView,
  ProjectSetupView,
  ProjectSleepView,
  ClaudeAccountsView,
  ProjectsHealthView,
  ProjectsView,
  PushView,
  ProjectUsageReport,
  SentinelPanelView,
  ReviewerPanelView,
  SentinelView,
  ReviewerView,
  VerifierView,
  SetupDefaultsView,
  EvalsView,
  EvalSetCaseDetail,
  EvalSetView,
  EvalSuggestionsView,
  EvalInboxView,
  EvalProposalsView,
} from "../contracts";
import type { HarnessCatalogView, LineupRead, ModelUpdatesView } from "../../lineup/contracts";
import { isIntakeSurface, isRemote } from "./api";
import { ticketAppsOn } from "./ticket-work-model";
import { browserTimeZone, effectiveTimeZone } from "./host-settings-model";
import { timeFormat, type TimeFormat } from "./time-format";
import { bindLiveStream, type LiveReads, type LiveSource, type LiveStatus, type LiveStream } from "./live-stream";
import { bindLoopControl, createControlsFallback } from "./loop-control";
import { pageReads } from "./page-reads";
import type { Screen } from "./route-tree";
import { screenProject } from "./screen-project";
import { pageFetch, pageSession, pageVisibility } from "./session";
import {
  bindRead,
  bindReads,
  createQueryReads,
  LOADING,
  NO_READS,
  type QueryReads,
  type Read,
  type ReadStore,
  type ReadStoreDeps,
} from "./query-reads";
import { versionWaitSource } from "./version-wait";
import {
  agentGuideRead,
  agentsRead,
  bridgeStatusRead,
  controlsRead,
  dashboardRead,
  floorFrontierRead,
  floorRead,
  frontierRead,
  pullDiffRead,
  pullRead,
  ticketOpenersRead,
  ticketRead,
  ticketWorkRead,
  fullDashboardRead,
  githubReposRead,
  projectSourcesRead,
  intakeMetricsRead,
  intakeRead,
  intakeSessionRead,
  javRead,
  labelsRead,
  automationsRead,
  connectorsRead,
  lineupCatalogRead,
  lineupRead,
  modelUpdatesRead,
  loopControlRead,
  loopHistoryRead,
  loopPanelRead,
  loopNotificationsRead,
  notificationsRead,
  projectSetupRead,
  projectSleepRead,
  claudeAccountsRead,
  projectsHealthRead,
  projectsRead,
  harnessFollowRead,
  harnessVersionRead,
  hostSettingsRead,
  pushRead,
  type ReadTarget,
  sentinelRead,
  reviewerRead,
  evalsRead,
  evalSetCaseRead,
  evalSetRead,
  evalSuggestionsRead,
  evalInboxRead,
  evalProposalsRead,
  rulesOnlyRead,
  sentinelRulesRead,
  reviewerRulesRead,
  settingsRead,
  promptsRead,
  verifierRead,
  projectReposRead,
  setupDefaultsRead,
  settingsSuggestionsRead,
  POLL_MS,
  SLOW_POLL_MS,
  streamUrl,
  unreadAlertsRead,
  usageRead,
  versionsUrl,
} from "./reads";
import { bindUnreadAlerts, NO_UNREAD } from "./unread-alerts";

/** A read taken once when the view opens; `reload` reads it again (after a save, say). */
export interface OneShot<T> {
  read: Read<T>;
  reload: () => void;
}

/** Through the Query layer (#734); `reload` is the layer's refresh, so it re-reads at once. */
function useOneShot<T>(target: ReadTarget<T> | null): OneShot<T> {
  const { read, refresh } = useReadOn(useQueryStore(), target);
  return { read, reload: refresh };
}

export interface Polled<T> {
  read: Read<T>;
  refresh: () => void;
}

/** The server render has no store: every read is loading there. */
const loadingSnapshot = (): Read<never> => LOADING;
const idleSnapshot = (): boolean => false;
const emptySnapshot = (): readonly Read<never>[] => NO_READS;

let defaultQueryReads: QueryReads | null = null;

/**
 * The browser's fetch, clock and visibility, for the Query layer.
 * Called on first use, never at import, so importing this module never
 * touches `window`.
 */
function browserReadDeps(): ReadStoreDeps {
  const session = pageSession();
  return {
    fetch: pageFetch,
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (handle) => window.clearTimeout(handle as number),
    },
    // A background tab stops polling and catches up when shown (#725).
    visibility: pageVisibility,
    // The hosted function has its own version checks and answers no tag.
    tags: !isRemote(),
    ...(session === null ? {} : { session }),
  };
}

/** The page's one QueryClient behind it (spec #722); created on first use, not at import, so importing this module never touches `window`. */
function getDefaultQueryReads(): QueryReads {
  defaultQueryReads ??= createQueryReads(browserReadDeps());
  return defaultQueryReads;
}

/**
 * A test or gallery supplies its own store; null means the page's default one.
 * A link's hover preload (#739) runs in a route loader, outside React, so it
 * always reads into the page's default Query layer, never a supplied store.
 */
export const ReadStoreContext = createContext<ReadStore | null>(null);

/**
 * The store the polled reads go through: a supplied store when a test or
 * gallery gives one (so it still sees every read), else the page's Query
 * layer. One getter, so every panel and the change stream land on the same
 * entry for a URL.
 */
function useQueryStore(): () => ReadStore | QueryReads {
  const supplied = useContext(ReadStoreContext);
  return useMemo(() => (supplied === null ? getDefaultQueryReads : () => supplied), [supplied]);
}

export function useRead<T>(target: ReadTarget<T> | null): Polled<T> {
  return useReadOn(useQueryStore(), target);
}

/** A polled read, through the Query layer (or the supplied store). */
function usePolled<T>(target: ReadTarget<T> | null): Polled<T> {
  return useReadOn(useQueryStore(), target);
}

/** `useRead` over a given store getter; the getter must keep its identity across renders, or every render resubscribes. */
function useReadOn<T>(store: () => ReadStore, target: ReadTarget<T> | null): Polled<T> {
  // Primitives, not the target object: a fresh object each render must not resubscribe.
  const url = target?.url ?? null;
  const intervalMs = target?.intervalMs ?? null;
  const binding = useMemo(() => bindRead<T>(store, url, intervalMs), [store, url, intervalMs]);
  const read = useSyncExternalStore(binding.subscribe, binding.getSnapshot, loadingSnapshot);
  return { read, refresh: binding.refresh };
}

/**
 * Several targets read at once (the factory floor: one per project). Memoised
 * on a key of the URLs and intervals, not the array: callers build a fresh
 * array each render, and resubscribing each render would refetch every URL.
 */
export function useReads<T>(targets: readonly ReadTarget<T>[]): { reads: readonly Read<T>[]; refresh: () => void } {
  return useReadsOn(useQueryStore(), targets);
}

/** `useReads` over a given store getter; the getter must keep its identity across renders. */
function useReadsOn<T>(
  store: () => ReadStore,
  targets: readonly ReadTarget<T>[],
): { reads: readonly Read<T>[]; refresh: () => void } {
  const key = JSON.stringify(targets.map((target) => [target.url, target.intervalMs]));
  const binding = useMemo(
    () => {
      const parsed = JSON.parse(key) as [string, number | null][];
      return bindReads<T>(store, parsed.map(([url, intervalMs]) => ({ url, intervalMs })));
    },
    [store, key],
  );
  const reads = useSyncExternalStore(binding.subscribe, binding.getSnapshot, emptySnapshot);
  return { reads, refresh: binding.refresh };
}

/**
 * Whether the target's read is on the wire now (the first read, a poll or a
 * refresh), so a Refresh button can say so. Its own hook, not part of
 * `useRead`: the flag flips at every poll's start and end, and a reader that
 * does not draw it would re-render twice a poll for nothing.
 */
export function useReadBusy(target: ReadTarget<unknown> | null): boolean {
  return useReadBusyOn(useQueryStore(), target);
}

/**
 * `useReadBusy` over a given store getter: the flag must come from the layer
 * its read is on, or it would ask an entry nobody reads and never turn true.
 */
function useReadBusyOn(store: () => ReadStore, target: ReadTarget<unknown> | null): boolean {
  const url = target?.url ?? null;
  const intervalMs = target?.intervalMs ?? null;
  const binding = useMemo(() => bindRead<unknown>(store, url, intervalMs), [store, url, intervalMs]);
  return useSyncExternalStore(binding.subscribe, binding.getInFlight, idleSnapshot);
}

/**
 * When the target was last read or confirmed unchanged, in ms; null before its
 * first answer. Its own hook, not part of `useRead`: it moves at every poll,
 * and only what says "Updated" should be drawn again for that.
 */
export function useCheckedAt(target: ReadTarget<unknown>): number | null {
  const store = useQueryStore();
  const { url, intervalMs } = target;
  const binding = useMemo(() => bindRead<unknown>(store, url, intervalMs), [store, url, intervalMs]);
  return useSyncExternalStore(binding.subscribe, () => store().checkedAt(url), () => null);
}

/** The project on screen, as `api()` reads it. */
function shellProject(): string | null {
  return screenProject();
}

/** The project's dashboard snapshot, through the Query layer (#727). */
export function useDashboard(project: string): Polled<DashboardOverview> {
  return useReadOn(useQueryStore(), dashboardRead(project));
}

/**
 * The factory floor's snapshot of every project, through the Query layer
 * like `useDashboard`: `floorRead` is `dashboardRead`'s URL, and both must
 * land on one entry or the current project would be read twice.
 */
export function useDashboards(projects: readonly string[]): { reads: readonly Read<DashboardOverview>[]; refresh: () => void } {
  return useReadsOn(useQueryStore(), projects.map(floorRead));
}

/**
 * The floor's full frontier of every project (#67): the overview leaves out
 * the tree and the PRs its cells draw. Read at the floor's pace, like
 * `useDashboards`, and on the backlog page's URL, so the current project's
 * frontier is one store entry whichever page reads it.
 */
export function useFloorFrontiers(projects: readonly string[]): { reads: readonly Read<FrontierRead | null>[]; refresh: () => void } {
  return useReadsOn(useQueryStore(), projects.map(floorFrontierRead));
}

/** One loop's full panel (#67), for the loop page's activity feed; polled only while that page is on screen. */
export function useLoopPanel(project: string, loop: string): Polled<DashboardLoop> {
  return useReadOn(useQueryStore(), loopPanelRead(project, loop));
}

/** One PR in full, for the side panel's PR tab; read only while that tab is shown. */
export function usePullDetail(project: string, number: number, repo?: string): Polled<PullDetailView> {
  return useReadOn(useQueryStore(), pullRead(project, number, repo));
}

/** The apps on the machine a ticket can be opened in; read when the Open in menu opens. */
export function useTicketOpeners(project: string): Polled<TicketOpenersView> {
  return useReadOn(useQueryStore(), ticketOpenersRead(project));
}

const NO_WORK: readonly TicketWorkRow[] = [];

/**
 * What is open in other apps on the machine; nothing, and no read, while the
 * host's setting is off or not known yet, and on the remote page. An app that
 * cannot be read shows no mark: the Backlog is whole without it.
 */
export function useTicketWork(project: string | null): readonly TicketWorkRow[] {
  const settings = useHostSettings().read;
  const on = settings.state !== "loading" && settings.data !== null && ticketAppsOn(settings.data);
  const { read } = useReadOn(useQueryStore(), on && project !== null && !isRemote() ? ticketWorkRead(project) : null);
  return !on || read.state === "loading" ? NO_WORK : (read.data?.work ?? NO_WORK);
}

/** One ticket in full, open or closed, for the side panel's ticket tab; read only while that tab is shown. */
export function useTicketDetail(project: string, number: number): Polled<TicketDetailView> {
  return useReadOn(useQueryStore(), ticketRead(project, number));
}

/** One PR's patch; null until the Code tab asks, so the other tabs never fetch it. */
export function usePullDiff(project: string, number: number, repo: string | undefined, wanted: boolean): Polled<PullDiffView> {
  return useReadOn(useQueryStore(), wanted ? pullDiffRead(project, number, repo) : null);
}

/** The project's full frontier (#67), for the backlog page; polled only while it is on screen. */
export function useFrontier(project: string): Polled<FrontierRead | null> {
  return useReadOn(useQueryStore(), frontierRead(project));
}

/** The project's full dashboard (#67), for the CI and Learnings pages; polled only while one is on screen. */
export function useFullDashboard(project: string): Polled<Dashboard> {
  return useReadOn(useQueryStore(), fullDashboardRead(project));
}

/**
 * Reads a page's polled reads ahead of a click on its link (#739), through the
 * page's Query layer, so the page opens on data and a link hovered again
 * inside the keep-alive window reads nothing new. Never throws: a prefetch is
 * a hint, and a failure in it must not break the page the pointer is on.
 */
export function preloadPageReads(screen: Screen, project: string | null): void {
  let urls: string[];
  try {
    // The open intake deployment serves intake and nothing else, and must not
    // fire a single dashboard read (#459): App's gate draws "not found" for
    // every other address, but a loader runs before App does.
    if (isIntakeSurface() && screen.page !== "intake") return;
    urls = pageReads(screen, project, isRemote()).map((target) => target.url);
  } catch {
    return;
  }
  for (const url of urls) {
    try {
      getDefaultQueryReads().prefetch(url);
    } catch {
      // One URL's failure must not stop the others.
    }
  }
}

/**
 * Which store URLs each stream key refreshes (#729). Built with the same
 * targets and project arguments as the hooks below, so every URL equals the
 * store key a mounted panel reads: `p` is what the per-loop hooks pass, the
 * shell's `project` what `useDashboard` and `useProjectsHealth` pass.
 *
 * `_/health` is the one key about other projects: the server forwards it from
 * their hubs, and it refreshes the switcher's health read.
 *
 * The local stream says whose usage moved, so a loop page is not sent its own
 * again for another loop's step. The remote page's keys are the store's
 * snapshots, and the usage is one of them: there `usage` is every page's key.
 */
export function liveReads(project: string, p: string | null, loops: readonly string[], remote: boolean): LiveReads {
  const loopUsage = (loop: string): string => usageRead(p, firstUsageAsk(loop)).url;
  const reads: Record<string, string | readonly string[]> = {
    // The full lists (#67) project from the same snapshot as the overview,
    // so its change refreshes them too; only a mounted page's entry fetches.
    dashboard: [
      dashboardRead(project).url,
      frontierRead(project).url,
      fullDashboardRead(project).url,
      ...loops.map((loop) => loopPanelRead(project, loop).url),
    ],
    controls: controlsRead(p).url,
    notifications: [unreadAlertsRead(p).url, notificationsRead(p, FIRST_ALERT_PAGE).url, ...loops.map((loop) => loopNotificationsRead(p, loop).url)],
    agents: agentsRead(p).url,
    "_/health": projectsHealthRead(project).url,
    usage: [usageRead(p, firstUsageAsk(null)).url, ...(remote ? loops.map(loopUsage) : [])],
  };
  for (const loop of loops) {
    if (!remote) reads[`usage/${loop}`] = loopUsage(loop);
    reads[`control/${loop}`] = loopControlRead(p, loop).url;
    reads[`history/${loop}`] = loopHistoryRead(p, loop).url;
  }
  return reads;
}

/**
 * The project's change stream (#724), bound to the Query layer: a change
 * refreshes the reads its key names at once (the dashboard, controls,
 * notifications, history, agents, usage and the other projects' health, #729), and
 * while the stream is healthy those reads poll only as a fallback. Bound in
 * an effect, not a memo, because it
 * opens a connection that must close when the project or the page goes. It
 * is open only while the tab is visible. A browser without EventSource (and
 * the server render) just polls. The remote page waits on `GET /api/versions`
 * instead (`version-wait.ts`, #731).
 */
export function useLiveStream(project: string, loops: readonly string[]): LiveStatus {
  // A key's refresh and livePoll must drive the layer its reads are on, and
  // since #734 every key's reads (the loop controls too) are on the Query layer.
  const queryStore = useQueryStore();
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const p = shellProject();
  // A key of the values, not the array: the caller builds a fresh list each render.
  const readsKey = JSON.stringify([project, p, loops]);
  const reads = useMemo(() => {
    const [shell, screen, names] = JSON.parse(readsKey) as [string, string | null, string[]];
    return liveReads(shell, screen, names, isRemote());
  }, [readsKey]);
  // The stream opens on `project` alone; the roster reaches it through these refs.
  const readsRef = useRef(reads);
  readsRef.current = reads;
  const liveRef = useRef<LiveStream | null>(null);
  useEffect(() => {
    const remote = isRemote();
    // The remote page long-polls the versions with fetch: it needs no EventSource.
    if (!remote && typeof EventSource === "undefined") {
      setStatus("fallback");
      return;
    }
    let live: LiveStream | null = null;
    let unsubscribe = (): void => {};
    // The local server speaks HTTP/1.1, where a browser allows six connections
    // per host across every tab: a stream held by each background tab would
    // starve the page's own fetches. So the stream is open only while the tab
    // is shown; hidden, the store polls nothing at all (#725).
    const open = (): void => {
      if (live !== null) return;
      // The hosted function relays no stream; it holds a versions read until a key moves (#731).
      const versionWait = (): LiveSource =>
        versionWaitSource({ url: versionsUrl(project), keys: () => Object.keys(readsRef.current), fetch: pageFetch });
      const bound = bindLiveStream({
        store: queryStore(),
        url: streamUrl(project),
        reads: readsRef.current,
        slowMs: SLOW_POLL_MS,
        ...(remote ? { openSource: versionWait } : {}),
        // No refresh on open when the tab is shown again: the store already
        // re-reads every polling read on show (#725), and a second refresh
        // here would read the heaviest URL twice per return to the tab.
      });
      live = bound;
      liveRef.current = bound;
      setStatus(bound.status());
      unsubscribe = bound.subscribe(() => setStatus(bound.status()));
    };
    const shut = (): void => {
      unsubscribe();
      unsubscribe = () => {};
      live?.close();
      live = null;
      liveRef.current = null;
      // Unseen while hidden; never "fallback" merely because the tab is.
      setStatus("connecting");
    };
    const hidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";
    // Signed out, the hosted page's wait would be refused, and would come back
    // on a backoff: later than the reads that go once the session is back, so a
    // change in between would be missed (#860). So it opens beside them.
    const session = pageSession();
    const follow = (): void => {
      if (hidden() || session?.ended() === true) shut();
      else open();
    };
    follow();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", follow);
    const unfollow = session?.onChange(follow);
    return () => {
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", follow);
      unfollow?.();
      unsubscribe();
      live?.close();
      live = null;
      liveRef.current = null;
    };
  }, [queryStore, project]);
  // A roster change re-keys the open stream; it never reopens it.
  useEffect(() => {
    liveRef.current?.setReads(reads);
  }, [reads]);
  return status;
}

export const useProjects = (): Polled<ProjectsView> => usePolled(projectsRead());
/**
 * The host's settings (#134); relayed, so the remote page reads them too.
 * After a write, call `refresh` so the page sees the new value at once.
 */
export const useHostSettings = (): Polled<HostSettingsView> => usePolled(hostSettingsRead());
/** The harness the loops run (#941); relayed, so the remote page reads it too. */
export const useHarnessVersion = (): Polled<HarnessVersionView> => usePolled(harnessVersionRead());
/** Beside `useHarnessVersion`: while `on`, the one entry both share is read as fast as an update moves. */
export const useHarnessFollow = (on: boolean): void => {
  const { refresh } = usePolled(on ? harnessFollowRead(isRemote()) : null);
  // A shorter interval counts from the next read on, and the one already waited for can be a minute away.
  useEffect(() => {
    if (on) refresh();
  }, [on, refresh]);
};
/** The host's push devices (#872); published, so the remote page reads them too. */
export const usePush = (): Polled<PushView> => usePolled(pushRead());

/**
 * The EFFECTIVE time zone every timestamp on the page is formatted in (#134):
 * the host's stored zone, or this browser's own when the setting is Automatic,
 * not read yet, failed, or names a zone this browser does not know. Format
 * times with this, never with the raw setting.
 */
export function useTimeZone(): string {
  const { read } = useHostSettings();
  const stored = read.state === "loading" ? undefined : read.data?.timeZone;
  return effectiveTimeZone(stored, browserTimeZone());
}

/**
 * The page's time formatter (#135), bound to the effective zone above: every
 * absolute stamp a page shows goes through it, so all pages agree on the zone.
 * Memoised on the zone, so the `Intl` formats are built once, not per render.
 */
export function useTimeFormat(): TimeFormat {
  const zone = useTimeZone();
  return useMemo(() => timeFormat(zone), [zone]);
}

export const useProjectsHealth = (selected: string): Polled<ProjectsHealthView> => usePolled(projectsHealthRead(selected));
export const useProjectSetup = (project: string): Polled<ProjectSetupView> => usePolled(projectSetupRead(project));
/** Local only: the remote page has no sleep route, so it reads nothing. */
export const useProjectSleep = (project: string): Polled<ProjectSleepView> => usePolled(projectSleepRead(project, isRemote()));
/** Local only: the accounts live on this machine, so the remote page reads nothing. */
export const useClaudeAccounts = (project: string): Polled<ClaudeAccountsView> => usePolled(claudeAccountsRead(project, isRemote()));
export const useBridgeStatus = (project: string): Polled<BridgeStatusView> => usePolled(bridgeStatusRead(project, isRemote()));
/** The usage cut to `ask`; null reads nothing. A page's own read and its task table go through `use-task-list.ts`. */
export function useUsage(ask: UsageAsk | null, everyMs: number = POLL_MS): Polled<ProjectUsageReport> {
  return usePolled(ask === null ? null : { ...usageRead(shellProject(), ask), intervalMs: everyMs });
}
/** The Sentinel panel's snapshot (#685); relayed, so the remote page polls it too. */
export const useSentinelPanel = (): Polled<SentinelPanelView> => usePolled(sentinelRead(shellProject()));
/** The Reviewer panel's snapshot (#293); relayed, so the remote page polls it too. */
export const useReviewerPanel = (): Polled<ReviewerPanelView> => usePolled(reviewerRead(shellProject()));
/** The Evals tab's runs (#801); relayed, so the remote page polls it too. */
export const useEvals = (): Polled<EvalsView> => usePolled(evalsRead(shellProject()));
/** The Evals tab's Test set (#856); relayed, so the remote page polls it too. */
export const useEvalSet = (): Polled<EvalSetView> => usePolled(evalSetRead(shellProject()));
/** The Evals tab's Suggestions (#858); relayed, so the remote page polls it too. */
export const useEvalSuggestions = (): Polled<EvalSuggestionsView> => usePolled(evalSuggestionsRead(shellProject()));
/** The Evals tab's Inbox (#872); relayed, so the remote page polls it too. */
export const useEvalInbox = (): Polled<EvalInboxView> => usePolled(evalInboxRead(shellProject()));
/** The Evals tab's Proposals (#874); relayed, so the remote page polls it too. */
export const useEvalProposals = (): Polled<EvalProposalsView> => usePolled(evalProposalsRead(shellProject()));
/** The edit form's case detail: local only, so the caller passes null on the remote page and while no form is open. */
export const useEvalSetCase = (id: string | null): OneShot<EvalSetCaseDetail> =>
  useOneShot(id === null ? null : evalSetCaseRead(shellProject(), id));
/** The page's memory of which projects' batched control route is missing (#615): it lasts the session. */
const controlsFallback = createControlsFallback();

/**
 * One loop's control view, picked from the project's batched read so every
 * card shares one request a tick; per loop once that route is found missing.
 * Through the Query layer (#734), where the change stream refreshes it.
 */
export function useLoopControl(loop: string): Polled<ControlView> {
  const supplied = useContext(ReadStoreContext);
  const project = shellProject();
  const binding = useMemo(
    () => bindLoopControl(() => supplied ?? getDefaultQueryReads(), project, loop, controlsFallback),
    [supplied, project, loop],
  );
  const read = useSyncExternalStore(binding.subscribe, binding.getSnapshot, loadingSnapshot);
  return { read, refresh: binding.refresh };
}
/**
 * What each of `loops` is held for, null for nothing and absent while not known, by the same binding as `useLoopControl`,
 * so it adds no request where a loop's row is drawn too.
 */
export function useLoopHolds(loops: readonly string[]): ReadonlyMap<string, HoldKind | null> {
  const supplied = useContext(ReadStoreContext);
  const project = shellProject();
  // The names, not the array: callers build a fresh one each render.
  const names = JSON.stringify(loops);
  const bound = useMemo(() => {
    const bindings = (JSON.parse(names) as string[]).map(
      (loop) => [loop, bindLoopControl(() => supplied ?? getDefaultQueryReads(), project, loop, controlsFallback)] as const,
    );
    return {
      subscribe: (listener: () => void) => {
        const stops = bindings.map(([, binding]) => binding.subscribe(listener));
        return () => stops.forEach((stop) => stop());
      },
      // A text, so that a read which changes no hold draws nothing again.
      getSnapshot: () =>
        JSON.stringify(
          bindings.flatMap(([loop, binding]) => {
            const read = binding.getSnapshot();
            const control = read.state === "loading" ? null : read.data;
            return control === null ? [] : [[loop, control.hold?.kind ?? null]];
          }),
        ),
    };
  }, [supplied, project, names]);
  const holds = useSyncExternalStore(bound.subscribe, bound.getSnapshot, () => "[]");
  return useMemo(() => new Map(JSON.parse(holds) as [string, HoldKind | null][]), [holds]);
}
/** The page's memory of which projects' servers have no unread count to ask for: it lasts the session. */
const unreadFallback = createControlsFallback();

/** How many alerts of the project are unread; null while unknown, or not `wanted`. */
export function useUnreadAlerts(wanted: boolean): number | null {
  const store = useQueryStore();
  const project = shellProject();
  const binding = useMemo(() => (wanted ? bindUnreadAlerts(store, project, unreadFallback) : NO_UNREAD), [wanted, store, project]);
  return useSyncExternalStore(binding.subscribe, binding.getSnapshot, () => null);
}

/** Re-reads the unread count after a mark. A no-op where no bar draws it, but for the next one, which then reads at once. */
export function useUnreadRefresh(): () => void {
  const store = useQueryStore();
  const { url } = unreadAlertsRead(shellProject());
  return useMemo(() => () => store().refresh(url), [store, url]);
}

/** One answer for several loops at once, so its identity holds until one of the reads changes. */
function bindLoopControls(store: () => ReadStore, project: string | null, loops: readonly string[]) {
  const bindings = loops.map((loop) => bindLoopControl(store, project, loop, controlsFallback));
  let last: readonly Read<ControlView>[] = NO_READS;
  return {
    subscribe(listener: () => void) {
      const unsubscribes = bindings.map((binding) => binding.subscribe(listener));
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    getSnapshot() {
      const reads = bindings.map((binding) => binding.getSnapshot());
      if (reads.length !== last.length || reads.some((read, index) => read !== last[index])) last = reads;
      return last;
    },
    refresh(loop: string) {
      bindings[loops.indexOf(loop)]?.refresh();
    },
  };
}

/** Every loop's control view, for a page that orders its loops by what they wait for (#996). The reads are in the order of `loops`. */
export function useLoopControls(loops: readonly string[]): { reads: readonly Read<ControlView>[]; refresh: (loop: string) => void } {
  const store = useQueryStore();
  const project = shellProject();
  // The names, not the array: callers build a fresh one each render.
  const key = JSON.stringify(loops);
  const binding = useMemo(() => bindLoopControls(store, project, JSON.parse(key) as string[]), [store, project, key]);
  const reads = useSyncExternalStore(binding.subscribe, binding.getSnapshot, emptySnapshot);
  return { reads, refresh: binding.refresh };
}
export const useNotifications = (query: AlertPageQuery = FIRST_ALERT_PAGE): Polled<NotificationsView> =>
  usePolled(notificationsRead(shellProject(), query));
export const useLoopNotifications = (loop: string): Polled<NotificationFeed> => usePolled(loopNotificationsRead(shellProject(), loop));
export const useLoopHistory = (loop: string): Polled<HistoryView> => usePolled(loopHistoryRead(shellProject(), loop));
/** Carries the busy flag for the roster PR step's Refresh, which spins while a read is out. */
export function useAgents(): Polled<AgentsView> & { busy: boolean } {
  const target = agentsRead(shellProject());
  const store = useQueryStore();
  return { ...useReadOn(store, target), busy: useReadBusyOn(store, target) };
}
/** The Automations page: a busy Refresh button, so it carries the flag too. Local only: the remote page reads nothing. */
export function useAutomations(): Polled<AutomationsView> & { busy: boolean } {
  const target = automationsRead(isRemote());
  const store = useQueryStore();
  return { ...useReadOn(store, target), busy: useReadBusyOn(store, target) };
}
/** The labels page draws a busy Refresh button, so this read carries the flag. */
export function useLabels(): Polled<LabelsView> & { busy: boolean } {
  const target = labelsRead(shellProject());
  const store = useQueryStore();
  return { ...useReadOn(store, target), busy: useReadBusyOn(store, target) };
}
/** The Connectors page draws a busy Refresh button too, as Labels does. */
export function useConnectors(): Polled<ConnectorsView> & { busy: boolean } {
  const target = connectorsRead(shellProject());
  const store = useQueryStore();
  return { ...useReadOn(store, target), busy: useReadBusyOn(store, target) };
}
export const useIntake = (project: string): Polled<IntakeView> => usePolled(intakeRead(project));
export const useIntakeSession = (project: string): Polled<IntakeSessionView> => usePolled(intakeSessionRead(project));
export const useIntakeMetrics = (project: string, open: boolean): Polled<IntakeMetricsView> =>
  usePolled(intakeMetricsRead(project, open));

/**
 * Asking the harnesses is local only: the remote page reads nothing. It
 * carries the busy flag because a Refresh re-read keeps the old catalogue on
 * screen, and the lineup editor's button spins while the harnesses answer.
 */
export function useLineupCatalog(refresh: boolean): OneShot<HarnessCatalogView> & { busy: boolean } {
  const target = isRemote() ? null : lineupCatalogRead(shellProject(), refresh);
  const store = useQueryStore();
  return { ...useOneShot(target), busy: useReadBusyOn(store, target) };
}
export const useLineup = (loop: string, role?: string): OneShot<LineupRead> => useOneShot(lineupRead(shellProject(), loop, role));
/** Local only, like the catalogue: it reads this host's models.json and Claude Code binary. */
export const useModelUpdates = (): OneShot<ModelUpdatesView> =>
  useOneShot(isRemote() ? null : modelUpdatesRead(shellProject()));
export const useVerifier = (): OneShot<VerifierView> => useOneShot(verifierRead(shellProject()));
export const useSentinel = (): OneShot<SentinelView> => useOneShot(sentinelRulesRead(shellProject()));
/** The rules alone, for the agent card's Off line: no open-PR lookup behind it (#65). Nothing is read while `wanted` is false. */
export const useSentinelRules = (wanted = true): OneShot<SentinelView> => useOneShot(wanted ? rulesOnlyRead(shellProject(), "sentinel") : null);
export const useVerifierRules = (wanted = true): OneShot<VerifierView> => useOneShot(wanted ? rulesOnlyRead(shellProject(), "verifier") : null);
export const useReviewer = (): OneShot<ReviewerView> => useOneShot(reviewerRulesRead(shellProject()));
export const useReviewerRules = (wanted = true): OneShot<ReviewerView> => useOneShot(wanted ? rulesOnlyRead(shellProject(), "reviewer") : null);
/**
 * Re-reads the agent card's rules-only read after a save, as the sheet's own
 * reload does for its read: the two are separate URLs. A no-op while no card shows.
 */
export function useRulesOnlyRefresh(kind: "sentinel" | "verifier" | "reviewer"): () => void {
  const store = useQueryStore();
  const url = rulesOnlyRead(shellProject(), kind).url;
  return useMemo(() => () => store().refresh(url), [store, url]);
}
export const useJav = (): OneShot<JavView> => useOneShot(javRead(shellProject()));
/** Scoped to the project the Settings page is open on, which the page is handed. */
export const useProjectSettings = (project: string, repo?: string): OneShot<ProjectSettingsView> => useOneShot(settingsRead(project, repo));
/** The Prompts section's read, scoped like the overview's to the page's project. */
export const useProjectPrompts = (project: string, repo?: string): OneShot<ProjectPromptsView> => useOneShot(promptsRead(project, repo));
/** What Settings offers to add; local-only, so the remote page never asks. */
export const useSettingsSuggestions = (project: string, repo?: string): OneShot<SettingsSuggestionsView> =>
  useOneShot(isRemote() ? null : settingsSuggestionsRead(project, repo));
export const useAgentGuide = (): OneShot<GuideView> => useOneShot(agentGuideRead(shellProject()));
/** The defaults come from the checkout the PR is opened from; the remote page has neither. */
export const useSetupDefaults = (repo?: string): OneShot<SetupDefaultsView> =>
  useOneShot(isRemote() ? null : setupDefaultsRead(shellProject(), repo));
/** Local only: the folders are this machine's, so the remote page reads nothing. */
export const useProjectRepos = (project: string): Polled<ProjectReposView> => usePolled(isRemote() ? null : projectReposRead(project));
/** Read while the add dialog is open; the remote page never opens it, since adding is local only. */
export const useProjectSources = (enabled: boolean): OneShot<ProjectSourcesView> =>
  useOneShot(enabled ? projectSourcesRead() : null);
/** Listed only while the GitHub picker is open; `busy` so a retry after a failure shows it is asking. */
export function useGithubRepos(enabled: boolean): OneShot<GithubReposView> & { busy: boolean } {
  const target = enabled ? githubReposRead() : null;
  const store = useQueryStore();
  return { ...useOneShot(target), busy: useReadBusyOn(store, target) };
}
