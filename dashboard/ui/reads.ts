/**
 * The shell's GETs, named and declared in one place (#603).
 *
 * Each read is a URL and a poll interval, so the store can share one entry per
 * URL however many panels ask for it, and the tests can pin every URL without
 * a DOM. Pure: the caller hands in the project (and whether this is the remote
 * page), so nothing here touches `window` or `document`.
 */
import { alertQueryString, type AlertPageQuery } from "../alert-filter";
import type { RouteResponse } from "../route-table";
import { usageQueryString, type UsageAsk } from "../usage-tasks";
import { apiPath } from "./project-model";

export interface ReadTarget<T> {
  url: string;
  /** null = one-shot: read on first subscribe, again only on refresh. */
  intervalMs: number | null;
  /** Phantom: carries the response type to `useRead` without a cast at each call site. */
  readonly __type?: T;
}

/** The shell's poll interval, unchanged from `usePolled`. */
export const POLL_MS = 5000;

/**
 * The minute reads. Labels cost a `bun` per loop and a GitHub call, and change
 * only when an operator changes them; the intake page refreshes by the minute.
 * Five seconds would multiply that cost for nothing anyone would see.
 */
export const SLOW_POLL_MS = 60_000;

/**
 * The factory floor's interval: a glance over every project, so it need not
 * keep the shell's pace. For the current project it shares the shell's URL,
 * and the store's shortest interval wins, so that one stays at five seconds.
 */
export const FLOOR_POLL_MS = 15_000;

function polled<T>(url: string): ReadTarget<T> {
  return { url, intervalMs: POLL_MS };
}

function slow<T>(url: string): ReadTarget<T> {
  return { url, intervalMs: SLOW_POLL_MS };
}

/** Read once when a view opens, again only when it asks (after a save, or a Refresh button). */
function oneShot<T>(url: string): ReadTarget<T> {
  return { url, intervalMs: null };
}

/** Scoped the way `api()` scopes it: no project in the address bar means the bare path. */
function scoped(project: string | null, path: string): string {
  return project === null ? path : apiPath(project, path);
}

export function dashboardRead(project: string): ReadTarget<RouteResponse<"GET /api/loops">> {
  return polled(apiPath(project, "/api/loops"));
}

/**
 * One loop's full panel (#67): the overview caps its recent activity, and the
 * loop page's feed draws every row. Polled while the loop page is on screen.
 */
export function loopPanelRead(project: string, loop: string): ReadTarget<RouteResponse<"GET /api/loops/<loop>">> {
  return polled(apiPath(project, `/api/loops/${encodeURIComponent(loop)}`));
}

/** The project's full frontier (#67), with the tree and the PRs the overview leaves out: the backlog page's read. */
export function frontierRead(project: string): ReadTarget<RouteResponse<"GET /api/frontier">> {
  return polled(apiPath(project, "/api/frontier"));
}

/** How often an open PR tab re-reads its PR: each read is three `gh` calls. */
export const PULL_POLL_MS = 30_000;

/** Another repository's PR is asked for by its key; the home one's by the number alone, as before (#925). */
const pullQuery = (number: number, repo: string | undefined): string => `number=${number}${repo === undefined ? "" : `&repo=${encodeURIComponent(repo)}`}`;

/** One PR in full, for the side panel's PR tab, while that tab is shown. Local only. */
export function pullRead(project: string, number: number, repo?: string): ReadTarget<RouteResponse<"GET /api/pull">> {
  return { url: apiPath(project, `/api/pull?${pullQuery(number, repo)}`), intervalMs: PULL_POLL_MS };
}

/** How often an open ticket tab re-reads its ticket: one tracker call each. */
export const TICKET_POLL_MS = 30_000;

/** One ticket in full, open or closed, for the side panel's ticket tab, while that tab is shown. Local only. */
export function ticketRead(project: string, number: number): ReadTarget<RouteResponse<"GET /api/ticket">> {
  return { url: apiPath(project, `/api/ticket?number=${number}`), intervalMs: TICKET_POLL_MS };
}

/** The apps on the machine a ticket can be opened in, read when that menu opens. Local only. */
export function ticketOpenersRead(project: string): ReadTarget<RouteResponse<"GET /api/ticket/openers">> {
  return oneShot(apiPath(project, "/api/ticket/openers"));
}

/** How often the Backlog asks what is open in other apps: one process here, and one for each app. */
export const TICKET_WORK_POLL_MS = 15_000;

/** What is open in other apps on the machine, for the Backlog's marks. Local only. */
export function ticketWorkRead(project: string): ReadTarget<RouteResponse<"GET /api/ticket/work">> {
  return { url: apiPath(project, "/api/ticket/work"), intervalMs: TICKET_WORK_POLL_MS };
}

/** One PR's patch, read when its Code tab opens and again only on Refresh. Local only. */
export function pullDiffRead(project: string, number: number, repo?: string): ReadTarget<RouteResponse<"GET /api/pull/diff">> {
  return oneShot(apiPath(project, `/api/pull/diff?${pullQuery(number, repo)}`));
}

/** The floor's read of a project's full frontier (#67), at the floor's pace like `floorRead`. */
export function floorFrontierRead(project: string): ReadTarget<RouteResponse<"GET /api/frontier">> {
  return { url: frontierRead(project).url, intervalMs: FLOOR_POLL_MS };
}

/** The full dashboard (#67), with the learnings and the CI health the overview leaves out: the CI and Learnings pages' read. */
export function fullDashboardRead(project: string): ReadTarget<RouteResponse<"GET /api/dashboard">> {
  return polled(apiPath(project, "/api/dashboard"));
}

/**
 * The project's change stream (#724): events naming a read key, never a body,
 * so `live-stream.ts` refreshes the read above instead of waiting for its poll.
 */
export function streamUrl(project: string): string {
  return apiPath(project, "/api/stream");
}

/** The remote page's stand-in for the stream (#731): a long poll answering when a snapshot key's version moves (`version-wait.ts`). */
export function versionsUrl(project: string): string {
  return apiPath(project, "/api/versions");
}

export function projectsRead(): ReadTarget<RouteResponse<"GET /api/projects">> {
  return polled("/api/projects");
}

/**
 * The host's settings (#134): one answer per machine, so a bare path like
 * `projectsRead`, never scoped to a project. Slow: an operator changes it
 * rarely, and the Settings page calls the hook's `refresh` right after its
 * POST so the new zone shows at once.
 */
export function hostSettingsRead(): ReadTarget<RouteResponse<"GET /api/host-settings">> {
  return slow("/api/host-settings");
}

/**
 * The harness the loops run (#941): one reading per machine, so a bare path
 * too. Slow: the server takes a new one at most every ten minutes.
 */
export function harnessVersionRead(): ReadTarget<RouteResponse<"GET /api/harness-version">> {
  return slow("/api/harness-version");
}

/**
 * The same reading while an update goes on, so that the count moves as the
 * agents do. The server answers from memory; the hosted store is asked half as often.
 */
export function harnessFollowRead(remote: boolean): ReadTarget<RouteResponse<"GET /api/harness-version">> {
  return { url: "/api/harness-version", intervalMs: remote ? 2 * POLL_MS : POLL_MS };
}

/**
 * The host's push devices (#872): one answer per machine, like its settings
 * above. Not slow: the hosted store catches up a moment after a change is
 * answered, too late for the read made right after it.
 */
export function pushRead(): ReadTarget<RouteResponse<"GET /api/push">> {
  return polled("/api/push");
}

export function projectsHealthRead(selected: string): ReadTarget<RouteResponse<"GET /api/projects/health">> {
  return polled(`/api/projects/health?selected=${encodeURIComponent(selected)}`);
}

export function projectSetupRead(project: string): ReadTarget<RouteResponse<"GET /api/setup">> {
  return polled(apiPath(project, "/api/setup"));
}

/** Only the remote page has a bridge to ask about; locally there is nothing to read. */
export function bridgeStatusRead(project: string, remote: boolean): ReadTarget<RouteResponse<"GET /api/bridge">> | null {
  return remote ? polled(apiPath(project, "/api/bridge")) : null;
}

/**
 * The project's sleep, local only like its route: the remote page reads
 * nothing and offers no toggle. Slow: it changes when an operator flips it,
 * and the toggle refreshes it right after.
 */
export function projectSleepRead(project: string, remote: boolean): ReadTarget<RouteResponse<"GET /api/sleep">> | null {
  return remote ? null : slow(apiPath(project, "/api/sleep"));
}

/** The host's Claude accounts and the project's choice of them; local only, like its route. */
export function claudeAccountsRead(project: string, remote: boolean): ReadTarget<RouteResponse<"GET /api/claude-accounts">> | null {
  return remote ? null : slow(apiPath(project, "/api/claude-accounts"));
}

/**
 * The machine's automations and their recent runs; local only, like the
 * route, and at the top level, since one automation may reach every project.
 */
export function automationsRead(remote: boolean): ReadTarget<RouteResponse<"GET /api/automations">> | null {
  return remote ? null : polled("/api/automations");
}

/**
 * The usage cut to what the page draws (`usage-tasks.ts`): the newest tasks and
 * the counts of all of them, or one loop's usage alone. A server that does not
 * cut ignores the query and answers the whole report, which the page then cuts.
 */
export function usageRead(project: string | null, ask: UsageAsk): ReadTarget<RouteResponse<"GET /api/usage">> {
  return polled(`${scoped(project, "/api/usage")}?${usageQueryString(ask)}`);
}

/**
 * Every loop's control view in one read (#615): N loop cards share this one
 * URL in the store instead of polling N per-loop routes each tick.
 */
export function controlsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/controls">> {
  return polled(scoped(project, "/api/controls"));
}

export function loopControlRead(project: string | null, loop: string): ReadTarget<RouteResponse<"GET /api/loops/<loop>/control">> {
  return polled(scoped(project, `/api/loops/${encodeURIComponent(loop)}/control`));
}

/**
 * The merged feed. With a page query the server pages and filters every
 * loop's alerts (`page` in its answer); a server that does not page ignores
 * the query and answers the newest alerts, which the page then filters itself.
 */
export function notificationsRead(project: string | null, query: AlertPageQuery | null = null): ReadTarget<RouteResponse<"GET /api/notifications">> {
  const path = scoped(project, "/api/notifications");
  return polled(query === null ? path : `${path}?${alertQueryString(query)}`);
}

/** How many alerts are unread, and nothing else: what a phone's bar draws on every page (`unread-alerts.ts`). */
export function unreadAlertsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/notifications/unread">> {
  return polled(scoped(project, "/api/notifications/unread"));
}

export function loopNotificationsRead(project: string | null, loop: string): ReadTarget<RouteResponse<"GET /api/loops/<loop>/notifications">> {
  return polled(scoped(project, `/api/loops/${encodeURIComponent(loop)}/notifications`));
}

export function loopHistoryRead(project: string | null, loop: string): ReadTarget<RouteResponse<"GET /api/loops/<loop>/history">> {
  return polled(scoped(project, `/api/loops/${encodeURIComponent(loop)}/history`));
}

export function agentsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/agents">> {
  return polled(scoped(project, "/api/agents"));
}

export function labelsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/labels">> {
  return slow(scoped(project, "/api/labels"));
}

export function connectorsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/connectors">> {
  return slow(scoped(project, "/api/connectors"));
}

export function intakeRead(project: string): ReadTarget<RouteResponse<"GET /api/intake">> {
  return slow(apiPath(project, "/api/intake"));
}

export function intakeSessionRead(project: string): ReadTarget<RouteResponse<"GET /api/intake/session">> {
  return slow(apiPath(project, "/api/intake/session"));
}

/** The operator's numbers, only once the session is open: a closed one fetches nothing. */
export function intakeMetricsRead(project: string, open: boolean): ReadTarget<RouteResponse<"GET /api/intake/metrics">> | null {
  return open ? slow(apiPath(project, "/api/intake/metrics")) : null;
}

/** The same URL as `dashboardRead`, so the floor and the shell share one store entry for the current project. */
export function floorRead(project: string): ReadTarget<RouteResponse<"GET /api/loops">> {
  return { url: apiPath(project, "/api/loops"), intervalMs: FLOOR_POLL_MS };
}

/** `refresh` asks the harnesses again instead of the server's cached answer. */
export function lineupCatalogRead(project: string | null, refresh: boolean): ReadTarget<RouteResponse<"GET /api/lineup/catalog">> {
  return oneShot(scoped(project, `/api/lineup/catalog${refresh ? "?refresh=1" : ""}`));
}

/** Which agents run an older Claude model than their family's latest (#851). */
export function modelUpdatesRead(project: string | null): ReadTarget<RouteResponse<"GET /api/lineup/updates">> {
  return oneShot(scoped(project, "/api/lineup/updates"));
}

export function lineupRead(project: string | null, loop: string, role?: string): ReadTarget<RouteResponse<"GET /api/lineup">> {
  const query = `loop=${encodeURIComponent(loop)}${role === undefined ? "" : `&role=${encodeURIComponent(role)}`}`;
  return oneShot(scoped(project, `/api/lineup?${query}`));
}

export function verifierRead(project: string | null): ReadTarget<RouteResponse<"GET /api/agents/verifier">> {
  return oneShot(scoped(project, "/api/agents/verifier"));
}

/** The sentinel rules form's read (#685), local only like the verifier's: the proposal route is not relayed. */
export function sentinelRulesRead(project: string | null): ReadTarget<RouteResponse<"GET /api/agents/sentinel">> {
  return oneShot(scoped(project, "/api/agents/sentinel"));
}

/**
 * The same rules without the open rules PR (#65): the agent card's Off line
 * reads only the rules, and asking GitHub for the PR costs ~3 s on a cold load.
 * Its own URL, so the sheets' full read never answers from it.
 */
/** The reviewer's rules (loggd#3618), read as the sentinel's are. */
export function reviewerRulesRead(project: string | null): ReadTarget<RouteResponse<"GET /api/agents/reviewer">> {
  return oneShot(scoped(project, "/api/agents/reviewer"));
}

export function rulesOnlyRead<K extends "sentinel" | "verifier" | "reviewer">(
  project: string | null,
  kind: K,
): ReadTarget<
  K extends "sentinel"
    ? RouteResponse<"GET /api/agents/sentinel">
    : K extends "reviewer"
      ? RouteResponse<"GET /api/agents/reviewer">
      : RouteResponse<"GET /api/agents/verifier">
> {
  return oneShot(scoped(project, `/api/agents/${kind}?pending=skip`));
}

export function javRead(project: string | null): ReadTarget<RouteResponse<"GET /api/jav">> {
  return oneShot(scoped(project, "/api/jav"));
}

/** One of the project's other repositories, as a read asks for it; absent, the first (#926, #928). */
export const ofRepo = (repo: string | undefined): string => (repo === undefined ? "" : `?repo=${encodeURIComponent(repo)}`);

/** The Settings page's overview (#689); a snapshot row, so the remote page reads it too. */
export function settingsRead(project: string | null, repo?: string): ReadTarget<RouteResponse<"GET /api/settings">> {
  return oneShot(scoped(project, `/api/settings${ofRepo(repo)}`));
}

/**
 * The Settings page's Prompts section (#695); a relayed snapshot, so the
 * remote page reads it too. Read once: prompts change by a merged PR, rarely.
 */
export function promptsRead(project: string | null, repo?: string): ReadTarget<RouteResponse<"GET /api/settings/prompts">> {
  return oneShot(scoped(project, `/api/settings/prompts${ofRepo(repo)}`));
}

/**
 * The Sentinel panel's read (#685): a relayed snapshot, so the remote page
 * reads it too. Polled slowly: the store changes as the sentinel observes,
 * drafts and files, which is minutes, not seconds.
 */
export function sentinelRead(project: string | null): ReadTarget<RouteResponse<"GET /api/sentinel">> {
  // Slow: it is asked on every project's overview and runs a CLI or two on
  // the loops' host each time, while the store changes at the gate's pace.
  return slow(scoped(project, "/api/sentinel"));
}

/**
 * The Reviewer panel's read (#293), as `sentinelRead` is the Sentinel's: a
 * relayed snapshot, polled slowly since the pull store changes at the
 * reviewer gate's pace.
 */
export function reviewerRead(project: string | null): ReadTarget<RouteResponse<"GET /api/reviewer">> {
  return slow(scoped(project, "/api/reviewer"));
}

/**
 * The Evals tab's runs (#801): a relayed snapshot, so the remote page reads
 * it too. Polled slowly: a run moves trial by trial, which is many minutes.
 */
export function evalsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/evals">> {
  return slow(scoped(project, "/api/evals"));
}

/** The Evals tab's Test set screen (#856): a relayed snapshot, like the runs. */
export function evalSetRead(project: string | null): ReadTarget<RouteResponse<"GET /api/evals/set">> {
  return slow(scoped(project, "/api/evals/set"));
}

/** The Evals tab's Suggestions screen (#858): merged PRs ranked as case candidates, a relayed snapshot like the set. */
export function evalSuggestionsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/evals/suggestions">> {
  return slow(scoped(project, "/api/evals/suggestions"));
}

/** The Evals tab's Inbox screen (#872): recommended runs waiting for the operator, a relayed snapshot like the set. */
export function evalInboxRead(project: string | null): ReadTarget<RouteResponse<"GET /api/evals/inbox">> {
  return slow(scoped(project, "/api/evals/inbox"));
}

/** The Evals tab's Proposals screen (#874): the improver's proposals and where each stands, a relayed snapshot like the inbox. */
export function evalProposalsRead(project: string | null): ReadTarget<RouteResponse<"GET /api/evals/proposals">> {
  return slow(scoped(project, "/api/evals/proposals"));
}

/** One case's tags, reason and notes for the edit form; served by the local page only, read once when the form opens. */
export function evalSetCaseRead(project: string | null, id: string): ReadTarget<RouteResponse<"GET /api/evals/set/case">> {
  return oneShot(scoped(project, `/api/evals/set/case?id=${encodeURIComponent(id)}`));
}

/** A trial's patch, opened in its own tab; served by the local page only. */
export function evalPatchUrl(project: string | null, run: string, ticket: string, arm: string): string {
  return scoped(project, `/api/evals/patch?run=${encodeURIComponent(run)}&case=${encodeURIComponent(ticket)}&arm=${encodeURIComponent(arm)}`);
}

/**
 * The Settings gate run's URL (#690). Not a `ReadTarget`: the page polls it
 * only while a run is in flight, and only on the local page, where it is served.
 */
export function gateRunUrl(project: string | null): string {
  return scoped(project, "/api/settings/gates/run");
}

/**
 * What the Settings page offers to add (gates from package.json, setup
 * presets, check names). Served by the local page only, and read once: the
 * check names cost the host a dozen gh calls, which the server caches.
 */
export function settingsSuggestionsRead(project: string | null, repo?: string): ReadTarget<RouteResponse<"GET /api/settings/suggestions">> {
  return oneShot(scoped(project, `/api/settings/suggestions${ofRepo(repo)}`));
}

/** The worktrees folder check's URL: asked as the operator types, debounced, on the local page only. */
export function worktreesCheckUrl(project: string | null, folder: string): string {
  return scoped(project, `/api/settings/worktrees/check?folder=${encodeURIComponent(folder)}`);
}

export function agentGuideRead(project: string | null): ReadTarget<RouteResponse<"GET /api/agents/guide">> {
  return oneShot(scoped(project, "/api/agents/guide"));
}

export function setupDefaultsRead(project: string | null, repo?: string): ReadTarget<RouteResponse<"GET /api/setup/defaults">> {
  return oneShot(scoped(project, `/api/setup/defaults${ofRepo(repo)}`));
}

/** The project's repositories and where each one's setup stands (#926). Polled: a merged setup pull request shows by itself. */
export function projectReposRead(project: string): ReadTarget<RouteResponse<"GET /api/repos">> {
  return polled(apiPath(project, "/api/repos"));
}

/** Unscoped: the host's checkouts and its default clone folder, read each time the add dialog opens. */
export function projectSourcesRead(): ReadTarget<RouteResponse<"GET /api/projects/sources">> {
  return oneShot("/api/projects/sources");
}

/** Unscoped: the repos are the operator's on GitHub, not a project's, and add-project reads the bare path. */
export function githubReposRead(): ReadTarget<RouteResponse<"GET /api/github/repos">> {
  return oneShot("/api/github/repos");
}
