/**
 * The one index of the remote dashboard's HTTP routes (spec #618, "Route table
 * module"): every path, the methods it answers, and what each one does —
 * a snapshot read, a projection of one, a relayed command, a local-only 403,
 * the withheld output stream, or a route only the hosted function serves.
 *
 * Every surface answers from it: the local server (`local-world.ts`), the
 * design preview (`preview-decisions.ts`), the demo (`demo/decisions.ts`) and
 * the hosted function (`remote/handler.ts`) each decide every row, and the
 * bridge's collector and relay (#629) take their snapshot and command lists
 * from the ones derived below.
 *
 * It sits beside `routes.ts` rather than extending it because `routes.ts` must
 * keep zero imports, and a row here names contract types and the command
 * parsers. It may import only `./contracts`, the parser leaf
 * `./command-requests`, the overview projection `./overview` (which itself
 * reaches only the contracts) and the lineup's contracts
 * `../lineup/contracts`, a leaf imported for its types only (`import type`, pinned by `read-only.test.ts`): the Vercel function bundles it and so will
 * the UI's browser bundle, so no `node:` module, no package and no CLI, filesystem or
 * process code may sit behind it.
 *
 * It is also the route registry (#349, parent #298): each row has a
 * `"<METHOD> <path>"` identity (`RouteId`) and, in the types only, the body it
 * answers with (`RouteResponse`), or `NotJson` for a stream, a diff or no
 * body. A surface describes itself as a `RouteWorld` — a handler or
 * `NOT_SERVED` for every identity — and `dispatchRoute` answers a request
 * from it. The handlers live with each surface, never here.
 */
import {
  type AddAgentResult,
  type AddProgressView,
  type AddProjectResult,
  type AgentPreflightView,
  type AgentsView,
  type AutomationRunView,
  type AutomationsView,
  type AutomationView,
  type BridgeStatusView,
  type ChatEventsPage,
  type ChatView,
  type CheckoutReport,
  type ClaudeAccountsAnswer,
  type ClaudeAccountsView,
  type CleanUpWorktreesResult,
  type ConnectorRemoveResult,
  type ConnectorSaveResult,
  type ConnectorsView,
  type ConnectorTestResult,
  type ControlResult,
  type ControlsView,
  type ControlView,
  type CreateCheckoutResult,
  type Dashboard,
  type DashboardLoop,
  type DashboardOverview,
  type DeleteAgentResult,
  type DoctorView,
  type EvalImproveResult,
  type EvalInboxView,
  type EvalInboxWriteResult,
  type EvalOpenPrResult,
  type EvalPatchesView,
  type EvalProposalsView,
  type EvalSetCaseDetail,
  type EvalSetView,
  type EvalSetWriteResult,
  type EvalStartResult,
  type EvalStopResult,
  type EvalSuggestionsView,
  type EvalsView,
  type FolderPickResult,
  type FrontierRead,
  type GateRunAnswer,
  type GateRunStopAnswer,
  type GithubReposView,
  type GuideView,
  type HandbackResult,
  type HistoryView,
  type HarnessUpdateResult,
  type HarnessVersionView,
  type HostSettingsView,
  type IntakeMetricsView,
  type IntakeSessionView,
  type IntakeView,
  type JavSaveResult,
  type JavView,
  type LabelsView,
  type LearningFiledView,
  type MarkReadResult,
  type MergeRosterPrResult,
  type NotificationFeed,
  type NotificationsView,
  type Ownership,
  type ProjectPromptsView,
  type ProjectSettingsView,
  type ProjectReposResult,
  type ProjectReposView,
  type ProjectSetupView,
  type ProjectsHealthView,
  type ProjectSleepView,
  type ProjectSourcesView,
  type ProjectsView,
  type ProjectUsageReport,
  type ProposeProjectResult,
  type ProposeReviewerResult,
  type ProposeSentinelResult,
  type ProposeVerifierResult,
  type PullDetailView,
  type PullDiffView,
  type PushDeviceResult,
  type PushView,
  type RelayedCommandKind,
  type RelayedCommandView,
  type RemoveProjectResult,
  type RerunSetupResult,
  type RestartResult,
  type ResumeWorkResult,
  type RetryLabelsResult,
  type RetryRosterPrResult,
  type ReviewerPanelView,
  type ReviewerView,
  type SecretsConnectReport,
  type SentinelPanelView,
  type SentinelView,
  type SettingsSuggestionsView,
  type SetupDefaultsView,
  type SetupSubmitResult,
  type SetupValidation,
  type SetWorktreesResult,
  type SnapshotKey,
  type StartedChat,
  type StartResult,
  type StopAndFixAnswer,
  type StopNowResult,
  type TicketDetailView,
  type TicketOpenersView,
  type TicketWorkView,
  type TicketOpenResult,
  type TrackerConnectReport,
  type TrackerRemoveResult,
  type TrackerSaveResult,
  type UnreadAlertsView,
  type VerifierView,
  type VersionsView,
  type WorktreesFolderCheck,
} from "./contracts";
import { COMMAND_PARSERS } from "./command-requests";
import { overviewOf } from "./overview";
import type {
  HarnessCatalogView,
  LineupEdit,
  LineupPreview,
  LineupRead,
  LineupSave,
  ModelUpdateResult,
  ModelUpdatesView,
} from "../lineup/contracts";

export type RouteScope = "global" | "project" | "loop";
export type RouteMethod = "GET" | "POST" | "DELETE";

/**
 * A derived route's projection, called uniformly: the parsed source snapshot
 * and the request's loop and query. `found: false` is the `no loop '<name>'`
 * 404 of the panel and feed routes, unless it carries `why`: then that is the
 * 404's message. A `contentType` answers the body (a string) as that type
 * rather than as JSON — a relayed eval patch is a diff, not a document.
 * `Body` is what the projection answers; the untyped default serves callers
 * that hold any projection.
 */
export type ProjectionResult<Body = unknown> =
  | { found: true; body: Body; contentType?: string }
  | { found: false; why?: string };

export type Projection<Body = unknown> = (
  source: unknown,
  input: { loop: string; search: URLSearchParams },
) => ProjectionResult<Body>;

/* ------------------------------------------------------------- projections */

export const ownershipOf = (dashboard: Dashboard): Ownership => dashboard.ownership;

export const frontierOf = (dashboard: Dashboard): FrontierRead | null => dashboard.frontier;

export const loopPanelOf = (dashboard: Dashboard, loop: string): DashboardLoop | undefined =>
  dashboard.loops.find((entry) => entry.loop === loop);

export const loopFeedOf = (notifications: NotificationsView, loop: string): NotificationFeed | undefined =>
  notifications.loops.find((entry) => entry.loop === loop);

export const unreadAlertsOf = (notifications: NotificationsView): UnreadAlertsView => ({ unread: notifications.unread });

export const healthWithout = (health: ProjectsHealthView, selected: string | null): ProjectsHealthView => ({
  selected,
  projects: health.projects.filter((entry) => entry.project !== selected),
});

const found = <Body>(body: Body): { found: true; body: Body } => ({ found: true, body });
const maybe = <Body>(body: Body | undefined): { found: true; body: Body } | { found: false } =>
  body === undefined ? { found: false } : found(body);

/**
 * One trial's patch out of the relayed `evals-patches` snapshot, as a diff.
 * The remote page has no other way to reach it, so each miss says why and
 * points at the local dashboard, which reads the patch off the host.
 */
export const evalPatchOf = (view: EvalPatchesView, search: URLSearchParams): ProjectionResult<string> => {
  if (!view.enabled) {
    // A failed read on the machine is not an opt-out: say which it was.
    if (view.problem !== null && view.problem !== undefined) {
      return { found: false, why: `the machine could not read the relayed eval patches (${view.problem}); open the patch on the local dashboard` };
    }
    return { found: false, why: "this project does not relay eval patches; open the patch on the local dashboard" };
  }
  const run = search.get("run") ?? "";
  const ticket = search.get("case") ?? "";
  const arm = search.get("arm") ?? "";
  const trial = `${run}/${ticket}/${arm}`;
  const patch = view.patches.find((entry) => entry.run === run && entry.case === ticket && entry.arm === arm);
  if (patch === undefined) {
    return {
      found: false,
      why: `no relayed patch for trial ${trial}: it may have been left out of the relayed snapshot to keep it within its size budget; open it on the local dashboard`,
    };
  }
  // A cut patch says so where the reader looks, as a line `git apply` would not mistake for a hunk.
  const note = patch.truncated
    ? `${patch.text.endsWith("\n") ? "" : "\n"}# patch cut at the relay budget; open it on the local dashboard for the rest\n`
    : "";
  return { found: true, body: patch.text + note, contentType: "text/x-diff; charset=utf-8" };
};

export type ProjectionName =
  | "overview"
  | "ownership"
  | "frontier"
  | "loop-panel"
  | "loop-feed"
  | "unread-alerts"
  | "health-without-selected"
  | "eval-patch";

/** What each projection answers: a derived row names the same type, or `NotJson` for a string. */
export interface ProjectionBody {
  overview: DashboardOverview;
  ownership: Ownership;
  frontier: FrontierRead | null;
  "loop-panel": DashboardLoop;
  "loop-feed": NotificationFeed;
  "unread-alerts": UnreadAlertsView;
  "health-without-selected": ProjectsHealthView;
  "eval-patch": string;
}

/** The named projections a derived row can carry, each wrapped for a uniform call. */
export const PROJECTIONS: { readonly [N in ProjectionName]: Projection<ProjectionBody[N]> } = {
  overview: (source) => found(overviewOf(source as Dashboard)),
  ownership: (source) => found(ownershipOf(source as Dashboard)),
  frontier: (source) => found(frontierOf(source as Dashboard)),
  "loop-panel": (source, { loop }) => maybe(loopPanelOf(source as Dashboard, loop)),
  "loop-feed": (source, { loop }) => maybe(loopFeedOf(source as NotificationsView, loop)),
  "unread-alerts": (source) => found(unreadAlertsOf(source as NotificationsView)),
  "health-without-selected": (source, { search }) =>
    found(healthWithout(source as ProjectsHealthView, search.get("selected"))),
  "eval-patch": (source, { search }) => evalPatchOf(source as EvalPatchesView, search),
};

/* -------------------------------------------------------------------- rows */

/** What the hosted function alone serves: none of these has a local twin to relay to. */
export type RemoteOnlyServes =
  | "bridge"
  | "versions"
  | "command-view"
  | "intake-metrics"
  | "intake-session"
  | "intake-login"
  | "intake-logout";

export type RouteAction =
  /** `key` may hold `<loop>`, standing for the request's loop (as `remote/collect.ts` spells it). */
  | { kind: "snapshot"; key: SnapshotKey }
  | { kind: "derived"; source: SnapshotKey; projection: ProjectionName }
  | { kind: "command"; command: RelayedCommandKind; parse: (body: unknown) => unknown }
  | { kind: "local-only"; label: string }
  | { kind: "output" }
  | { kind: "stream" }
  | { kind: "remote-only"; serves: RemoteOnlyServes };

export type RouteRow = RouteAction & {
  method: RouteMethod;
  /** The unscoped path; `<loop>` or `<id>` stands for one path segment. */
  path: string;
  scope: RouteScope;
  /** One of the intake page's routes, the only ones `surface: "intake"` serves. */
  intake: boolean;
  /** A command the remote dashboard relays to the machine. */
  relays: boolean;
  /** A route the remote dashboard answers with a 403. */
  localOnly: boolean;
  /**
   * Where a loop row's loop name comes from: its `<loop>` path segment, or the
   * `loop` query parameter (defaulting to `""`). Null on non-loop rows.
   */
  loopFrom: "path" | "query" | null;
  /**
   * The snapshot key the local bridge reads at this row's path and stores, or
   * null when the bridge reads nothing here. A snapshot row collects its own
   * key; a non-snapshot row collects only where it says so.
   */
  collects: SnapshotKey | null;
  /**
   * A row that ends in a loop start: the local server refuses it while the
   * project is not set up (`refuseUnlessReady`), before its handler runs.
   */
  needsReadyProject: boolean;
};

/* ---------------------------------------------------------------- registry */

/*
 * A row's identity and answer live only in the type system: a test compares
 * rows by value, so the brand is an optional property keyed by a symbol that
 * exists only as a declaration, and no row carries it at runtime.
 */
declare const ROUTE: unique symbol;
declare const NOT_JSON: unique symbol;

/** The answer of a row that does not answer JSON: an event stream, a diff, or no body at all. */
export type NotJson = typeof NOT_JSON;

/**
 * A row with its `"<METHOD> <path>"` identity, the type it answers with and
 * its policy kind, so a world can be typed over the rows of one kind alone.
 */
type Row<Id extends string, Response, K extends RouteAction["kind"]> = RouteRow & {
  readonly [ROUTE]?: { readonly id: Id; readonly response: Response; readonly kind: K };
};

/**
 * A row no `answers` has named yet: the helpers below return one, and its
 * brand has no `response`, so it cannot stand in `ROWS` (see `Brand`). `Body`
 * is what a derived row's projection answers; `never` elsewhere, which any
 * named type accepts. `K` is the row's policy kind, which `answers` keeps.
 */
type Draft<Id extends string, Body, K extends RouteAction["kind"]> = RouteRow & {
  readonly [ROUTE]?: { readonly draft: Id; readonly body: Body; readonly kind: K };
};

type Base<M extends RouteMethod, P extends string> = { method: M; path: P; scope: RouteScope };

const row = <const M extends RouteMethod, const P extends string, A extends RouteAction>(
  base: Base<M, P>,
  action: A,
  extra: Partial<Pick<RouteRow, "intake" | "loopFrom" | "collects" | "needsReadyProject">> = {},
): Draft<`${M} ${P}`, never, A["kind"]> => ({
  ...base,
  ...action,
  intake: extra.intake ?? false,
  relays: action.kind === "command",
  localOnly: action.kind === "local-only",
  loopFrom: extra.loopFrom ?? (base.scope === "loop" ? "path" : null),
  collects: action.kind === "snapshot" ? action.key : (extra.collects ?? null),
  needsReadyProject: extra.needsReadyProject ?? false,
});

const snapshot = <const P extends string>(
  scope: RouteScope,
  path: P,
  key: SnapshotKey,
  loopFrom?: "path" | "query",
): Draft<`GET ${P}`, never, "snapshot"> =>
  row({ method: "GET", path, scope }, { kind: "snapshot", key }, loopFrom === undefined ? {} : { loopFrom });

/** Carries its projection's body, so `answers` refuses a row type the projection does not answer. */
const derived = <const P extends string, N extends ProjectionName>(
  scope: RouteScope,
  path: P,
  source: SnapshotKey,
  projection: N,
  extra: Partial<Pick<RouteRow, "collects">> = {},
): Draft<`GET ${P}`, ProjectionBody[N], "derived"> =>
  row({ method: "GET", path, scope }, { kind: "derived", source, projection }, extra);

const command = <const P extends string>(
  path: P,
  kind: RelayedCommandKind,
  extra: Partial<Pick<RouteRow, "needsReadyProject">> & { scope?: "global" } = {},
): Draft<`POST ${P}`, never, "command"> =>
  row({ method: "POST", path, scope: extra.scope ?? "project" }, { kind: "command", command: kind, parse: COMMAND_PARSERS[kind] }, extra);

/** The label is what the 403 names: the method and the unscoped path. */
const localOnly = <const M extends RouteMethod, const P extends string>(
  scope: RouteScope,
  method: M,
  path: P,
  extra: Partial<Pick<RouteRow, "needsReadyProject">> = {},
): Draft<`${M} ${P}`, never, "local-only"> =>
  row({ method, path, scope }, { kind: "local-only", label: `${method} ${path}` }, extra);

const remoteOnly = <const M extends RouteMethod, const P extends string>(
  method: M,
  path: P,
  serves: RemoteOnlyServes,
  intake = false,
): Draft<`${M} ${P}`, never, "remote-only"> =>
  row({ method, path, scope: "project" }, { kind: "remote-only", serves }, { intake });

/** What a projection must answer for a row named `Response`: a `NotJson` row's is a string (the diff). */
type ProjectedAs<Response> = [Response] extends [NotJson] ? string : Response;

/** Names the type a row answers with: the same row at runtime, a new brand in the types. */
const answers =
  <Response>() =>
  <Id extends string, K extends RouteAction["kind"]>(entry: Draft<Id, ProjectedAs<Response>, K>): Row<Id, Response, K> =>
    entry as Row<Id, Response, K>;

/**
 * Every route, one row per (method, path); GET before POST or DELETE, the
 * order of a 405's `allow`.
 */
const ROWS = [
  // The relayed commands.
  answers<ControlResult>()(command("/api/control", "control")),
  answers<StartResult>()(command("/api/start", "start", { needsReadyProject: true })),
  answers<RestartResult>()(command("/api/restart", "restart", { needsReadyProject: true })),
  answers<StopNowResult>()(command("/api/stop-now", "stop-now")),
  answers<ResumeWorkResult>()(command("/api/resume-work", "resume-work", { needsReadyProject: true })),
  answers<StartResult>()(command("/api/agents/start", "agent-start", { needsReadyProject: true })),
  answers<MarkReadResult>()(command("/api/notifications/read", "mark-read")),
  // An eval run (#801): started and stopped from either page, since a run
  // only ever replays work on this host and publishes nothing.
  answers<EvalStartResult>()(command("/api/evals/start", "eval-start")),
  answers<EvalStopResult>()(command("/api/evals/stop", "eval-stop")),
  // Curating the test set (#856): a command request, so the remote page
  // relays it like a run's start (#802); each writes one commit to the
  // committed case files on this host.
  answers<EvalSetWriteResult>()(command("/api/evals/set/add", "eval-set-add")),
  answers<EvalSetWriteResult>()(command("/api/evals/set/edit", "eval-set-edit")),
  answers<EvalSetWriteResult>()(command("/api/evals/set/retire", "eval-set-retire")),
  answers<EvalSetWriteResult>()(command("/api/evals/set/check", "eval-set-check")),
  answers<EvalSetWriteResult>()(command("/api/evals/set/keep", "eval-set-keep")),
  answers<EvalInboxWriteResult>()(command("/api/evals/inbox/add", "eval-inbox-add")),
  answers<EvalInboxWriteResult>()(command("/api/evals/inbox/start", "eval-inbox-start")),
  answers<EvalInboxWriteResult>()(command("/api/evals/inbox/dismiss", "eval-inbox-dismiss")),
  answers<EvalImproveResult>()(command("/api/evals/improve/propose", "eval-improve-propose")),
  answers<EvalSetWriteResult>()(command("/api/evals/set/calibrate", "eval-set-calibrate")),
  answers<EvalOpenPrResult>()(command("/api/evals/proposals/open-pr", "eval-proposal-open-pr")),
  // A Settings proposal (9B): the one combined config edit, relayed so the
  // remote page can propose it. It only ever opens (or answers) a config PR
  // against the base branch, after the same shape check here and the same
  // `project-config` validation on the machine; nothing merges or writes the
  // checkout. Every other Settings action stays local-only below.
  answers<ProposeProjectResult>()(command("/api/settings/project", "settings-propose")),

  // The project's snapshots and their projections, in the order the bridge
  // reads and pushes them: the dashboard and the loops' controls first, so a
  // push cut short by a lost lease has already sent what the overview draws.
  // The full dashboard is `/api/dashboard`, the one read the bridge collects
  // as `dashboard`; `/api/loops` is its overview (#67), capped so the page's
  // most frequent read stays small, and projected from the same snapshot.
  answers<Dashboard>()(snapshot("project", "/api/dashboard", "dashboard")),
  answers<DashboardOverview>()(derived("project", "/api/loops", "dashboard", "overview")),
  // The page's change stream (#724): invalidations only, a version per read
  // key and never a body, so the page re-reads through the rows above and a
  // dropped stream costs nothing but its polling interval.
  answers<NotJson>()(row({ method: "GET", path: "/api/stream", scope: "project" }, { kind: "stream" })),
  answers<Ownership>()(derived("project", "/api/ownership", "dashboard", "ownership")),
  answers<FrontierRead | null>()(derived("project", "/api/frontier", "dashboard", "frontier")),
  answers<ControlsView>()(snapshot("project", "/api/controls", "controls")),

  // The panel the dashboard read names, or the loop's 404, locally and remotely.
  answers<DashboardLoop>()(derived("loop", "/api/loops/<loop>", "dashboard", "loop-panel")),
  answers<ControlView>()(snapshot("loop", "/api/loops/<loop>/control", "control/<loop>")),
  answers<{ loop: string; checkout: CheckoutReport }>()(snapshot("loop", "/api/loops/<loop>/checkout", "checkout/<loop>")),
  answers<HistoryView>()(snapshot("loop", "/api/loops/<loop>/history", "history/<loop>")),
  // As `records-group.ts`: the merged view carries each loop's own feed.
  answers<NotificationFeed>()(derived("loop", "/api/loops/<loop>/notifications", "notifications", "loop-feed")),
  answers<NotJson>()(row({ method: "GET", path: "/api/loops/<loop>/output", scope: "loop" }, { kind: "output" })),

  answers<NotificationsView>()(snapshot("project", "/api/notifications", "notifications")),
  // The number alone: a phone's bar draws it on every page, and the feeds are a megabyte.
  answers<UnreadAlertsView>()(derived("project", "/api/notifications/unread", "notifications", "unread-alerts")),
  answers<ProjectUsageReport>()(snapshot("project", "/api/usage", "usage")),
  answers<ProjectSetupView>()(snapshot("project", "/api/setup", "setup")),
  answers<SetupSubmitResult>()(localOnly("project", "POST", "/api/setup")),
  answers<AgentsView>()(snapshot("project", "/api/agents", "agents")),
  answers<AddAgentResult>()(localOnly("project", "POST", "/api/agents")),
  // The one loop route whose loop is a query parameter, not a path segment.
  answers<LineupRead>()(snapshot("loop", "/api/lineup", "lineup/<loop>", "query")),
  answers<{ roots: readonly string[] }>()(snapshot("project", "/api/roots", "roots")),
  answers<JavView>()(snapshot("project", "/api/jav", "jav")),
  // The Settings overview is a read, so the bridge collects it and the remote
  // dashboard serves it (#689: reads may be relayed).
  answers<ProjectSettingsView>()(snapshot("project", "/api/settings", "settings")),
  // The Settings Prompts section is a read as well, relayed under its own key
  // (#695): its renders cost a process per role, so they stay out of the
  // overview's body, and the remote page shows the same prompts the host does.
  answers<ProjectPromptsView>()(snapshot("project", "/api/settings/prompts", "prompts")),
  // The Sentinel panel is a read too, so it is relayed (#685): the view carries
  // the rules and the issue store's titles and counts, never a draft's body or
  // the reporter's evidence.
  answers<SentinelPanelView>()(snapshot("project", "/api/sentinel", "sentinel")),
  // The Reviewer panel likewise (#293): the rules (the skip lists' bot and
  // author logins among them) and the pull store's numbers, titles, verdicts
  // and each reviewer's one-line reason, never a finding's or a review's body.
  answers<ReviewerPanelView>()(snapshot("project", "/api/reviewer", "reviewer")),
  // The Evals tab (#801): a summary of every run — scores, verdicts, the
  // analyst's notes — and never a diff, so any project's may be relayed.
  answers<EvalsView>()(snapshot("project", "/api/evals", "evals")),
  // The trials' patches (#825), collected by the bridge like any read: the
  // local route puts no patch text in it unless the project set
  // `relayEvalPatches`, and the collector's scrubber runs on every byte either way.
  answers<EvalPatchesView>()(snapshot("project", "/api/evals/patches", "evals-patches")),
  // A trial's patch is the project's code: it reaches the remote page only
  // from the relayed snapshot of a project that opted in. On the local server
  // the evals feature group's handler (evals-group.ts) answers it: it reads
  // the patch off the host and answers a diff.
  answers<NotJson>()(derived("project", "/api/evals/patch", "evals-patches", "eval-patch")),
  // The Test set screen (#856): a summary of the committed cases. As #801's
  // remote rule, `evals-set.ts view` drops each case's reason and notes unless
  // the project set `relayEvalPatches`, and it never carries a reference
  // diff, held-out test paths, check text or a ticket body (#802).
  answers<EvalSetView>()(snapshot("project", "/api/evals/set", "evals-set")),
  // The Suggestions screen (#858): merged PRs ranked by how the loop struggled
  // on them. Each row carries the PR's title, link and the struggle reasons
  // only, never a diff or a ticket body, so it is safe to relay.
  answers<EvalSuggestionsView>()(snapshot("project", "/api/evals/suggestions", "evals-suggestions")),
  // The recommended-runs inbox (#872): each row carries the plan's source
  // kind and counts and the recommender's reason, never the plan, a diff or a
  // path, so every project's is relayed, opted into patches or not.
  answers<EvalInboxView>()(snapshot("project", "/api/evals/inbox", "evals-inbox")),
  // The improver's proposals (#874): rows carry goal, kind, status, verdict
  // and reasons; the rationale and the analyst's improvements only when the
  // project set `relayEvalPatches`; never overlay content, a lineup or a diff.
  answers<EvalProposalsView>()(snapshot("project", "/api/evals/proposals", "evals-proposals")),
  answers<BridgeStatusView>()(remoteOnly("GET", "/api/bridge", "bridge")),
  // The remote page's version-wait (#731): the hosted function holds the
  // request until one of the page's read keys changes version, so the page
  // waits for a push instead of polling every read every 5 s. It reads the
  // version columns alone, so a wait costs no snapshot egress.
  answers<VersionsView>()(remoteOnly("GET", "/api/versions", "versions")),

  // The intake page (felipearos/ralph#459): the tickets as a snapshot, the
  // metrics only to a session the metrics password opened. A project with no
  // clerk answers an unavailable view of a few hundred bytes, not an error.
  answers<IntakeView>()(row({ method: "GET", path: "/api/intake", scope: "project" }, { kind: "snapshot", key: "intake" }, { intake: true })),
  // The bridge still collects the metrics: the hosted function serves that
  // stored key, but only behind the metrics password (remote/handler.ts).
  answers<IntakeMetricsView>()(
    row(
      { method: "GET", path: "/api/intake/metrics", scope: "project" },
      { kind: "remote-only", serves: "intake-metrics" },
      { intake: true, collects: "intake-metrics" },
    ),
  ),
  answers<IntakeSessionView>()(remoteOnly("GET", "/api/intake/session", "intake-session", true)),
  answers<IntakeSessionView>()(remoteOnly("POST", "/api/intake/login", "intake-login", true)),
  answers<IntakeSessionView>()(remoteOnly("POST", "/api/intake/logout", "intake-logout", true)),

  // A project's repositories (#926): their folders are this host's, and each
  // write runs the harness's CLI over them, so none is in the snapshot or relayed.
  answers<ProjectReposView>()(localOnly("project", "GET", "/api/repos")),
  answers<ProjectReposResult>()(localOnly("project", "POST", "/api/repos")),
  answers<{ path: string }>()(localOnly("project", "POST", "/api/repos/clone")),

  answers<SetupDefaultsView>()(localOnly("project", "GET", "/api/setup/defaults")),
  answers<HarnessCatalogView>()(localOnly("project", "GET", "/api/lineup/catalog")),
  // One test-set case's tags, reason and notes for the edit form (#856): the
  // notes are graded-only and may not leave the host on a project whose
  // relayed set is a summary, so this read is never collected or relayed.
  answers<EvalSetCaseDetail>()(localOnly("project", "GET", "/api/evals/set/case")),
  // Which agents run an older Claude model (#851): read off this host's
  // `models.json` and its installed Claude Code binary, so it is not relayed.
  answers<ModelUpdatesView>()(localOnly("project", "GET", "/api/lineup/updates")),
  // The Add-agent guide is read off the harness checkout, and a pending
  // agent's preflight runs in its worktree: both exist only on the machine,
  // so neither is in the snapshot and neither is relayed. The readiness
  // items themselves ride on `/api/agents` above, which IS a snapshot.
  answers<GuideView>()(localOnly("project", "GET", "/api/agents/guide")),
  answers<AgentPreflightView>()(localOnly("project", "GET", "/api/agents/preflight")),
  // Add agent's progress is the in-memory record of a POST this machine runs.
  answers<{ progress: AddProgressView | null }>()(localOnly("project", "GET", "/api/agents/progress")),
  // The verifier's rules are read off the machine's base branch and its POST
  // opens a PR there, so neither is in the snapshot nor relayed
  // (agents-roster-group.ts).
  answers<VerifierView>()(localOnly("project", "GET", "/api/agents/verifier")),
  answers<ProposeVerifierResult>()(localOnly("project", "POST", "/api/agents/verifier")),
  // The sentinel's rules form likewise: read off the machine's base branch,
  // and its POST opens a PR there (agents-roster-group.ts). Only the
  // panel's GET /api/sentinel is relayed.
  answers<SentinelView>()(localOnly("project", "GET", "/api/agents/sentinel")),
  answers<ProposeSentinelResult>()(localOnly("project", "POST", "/api/agents/sentinel")),
  answers<ReviewerView>()(localOnly("project", "GET", "/api/agents/reviewer")),
  answers<ProposeReviewerResult>()(localOnly("project", "POST", "/api/agents/reviewer")),
  // Running a gate executes its command on this host, in the project's
  // checkout (settings-group.ts), so neither starting
  // a run nor reading it is relayed; only the gates list, inside the GET
  // /api/settings snapshot, is.
  answers<GateRunAnswer>()(localOnly("project", "GET", "/api/settings/gates/run")),
  answers<GateRunAnswer>()(localOnly("project", "POST", "/api/settings/gates/run")),
  // Stopping a run kills its process group on this host.
  answers<GateRunStopAnswer>()(localOnly("project", "POST", "/api/settings/gates/stop")),
  // The suggestions are read off this host's checkout and cost a dozen gh
  // calls; only an operator who can edit (on this host) has a use for them.
  answers<SettingsSuggestionsView>()(localOnly("project", "GET", "/api/settings/suggestions")),
  // The worktrees folder writes this host's project registry, and a path only
  // means something on this machine (settings-group.ts).
  answers<SetWorktreesResult>()(localOnly("project", "POST", "/api/settings/worktrees")),
  // Checking a folder before the save judges a path on this machine, as the save does.
  answers<WorktreesFolderCheck>()(localOnly("project", "GET", "/api/settings/worktrees/check")),
  // Clean up worktrees removes git registrations on this host, for paths only
  // this machine has (settings-group.ts).
  answers<CleanUpWorktreesResult>()(localOnly("project", "POST", "/api/settings/worktrees/cleanup")),

  answers<SetupValidation>()(localOnly("project", "POST", "/api/setup/validate")),
  // The Tracker connector carries a Linear or Jira token: it stays on the
  // machine whose credential store it writes, and is never relayed.
  answers<TrackerConnectReport>()(localOnly("project", "POST", "/api/setup/tracker/test")),
  answers<TrackerSaveResult>()(localOnly("project", "POST", "/api/setup/tracker/save")),
  answers<TrackerRemoveResult>()(localOnly("project", "POST", "/api/setup/tracker/remove")),
  // The Secrets connector reads this host's Doppler sign-in.
  answers<SecretsConnectReport>()(localOnly("project", "POST", "/api/setup/secrets/test")),
  answers<DeleteAgentResult>()(localOnly("project", "POST", "/api/agents/delete")),
  // Merging a roster PR, and retrying a new agent's labels or roster PR, run
  // gh with this machine's credentials, like Add agent itself.
  answers<MergeRosterPrResult>()(localOnly("project", "POST", "/api/agents/merge")),
  answers<RetryLabelsResult>()(localOnly("project", "POST", "/api/agents/labels")),
  answers<RetryRosterPrResult>()(localOnly("project", "POST", "/api/agents/roster-pr")),
  // Create checkout makes a worktree, which stays local like Add agent.
  answers<CreateCheckoutResult>()(localOnly("project", "POST", "/api/agents/checkout")),
  // Rerun setup runs the project's worktreeSetup commands on this host, in a
  // worktree only this machine has: never relayed.
  answers<RerunSetupResult>()(localOnly("project", "POST", "/api/agents/setup")),
  answers<DoctorView>()(localOnly("project", "POST", "/api/doctor")),
  answers<LineupPreview>()(localOnly("project", "POST", "/api/lineup/preview")),
  answers<LineupEdit>()(localOnly("project", "POST", "/api/lineup/edit")),
  answers<LineupSave>()(localOnly("project", "POST", "/api/lineup/save")),
  // The operator's answer writes this host's `models.json`, like a save.
  answers<ModelUpdateResult>()(localOnly("project", "POST", "/api/lineup/updates/answer")),
  answers<JavSaveResult>()(localOnly("project", "POST", "/api/jav/save")),
  // The project's sleep (project-sleep-group.ts): read and set through the
  // harness's CLI on this machine. Neither is collected nor relayed in this
  // first version, so the remote page offers no Sleep project.
  answers<ProjectSleepView>()(localOnly("project", "GET", "/api/sleep")),
  answers<ProjectSleepView>()(localOnly("project", "POST", "/api/sleep")),
  // The host's Claude accounts (claude-accounts-group.ts): the registry, the
  // logins and the override live on this machine, so neither is relayed.
  answers<ClaudeAccountsView>()(localOnly("project", "GET", "/api/claude-accounts")),
  answers<ClaudeAccountsAnswer>()(localOnly("project", "POST", "/api/claude-accounts")),
  // The project's Connectors (connectors-group.ts, #159): read off this
  // machine's credentials and sign-ins (gh, Doppler, the host's env files),
  // so it is neither in the snapshot nor relayed.
  answers<ConnectorsView>()(localOnly("project", "GET", "/api/connectors")),
  // A Connector's token (#160): tested against the vendor, then kept in this
  // machine's host connector store, so it is never relayed, like the
  // Tracker connector's.
  answers<ConnectorTestResult>()(localOnly("project", "POST", "/api/connectors/test")),
  answers<ConnectorSaveResult>()(localOnly("project", "POST", "/api/connectors/save")),
  answers<ConnectorRemoveResult>()(localOnly("project", "POST", "/api/connectors/remove")),
  // A Connectors edit (#161) proposes the project's tracker or secrets manager
  // as a config PR with this machine's gh: the remote dashboard never relays it.
  answers<ProposeProjectResult>()(localOnly("project", "POST", "/api/settings/connector")),
  // Filing a learning as a ticket (learnings-file-group.ts) publishes from
  // this machine's harness checkout and opens an issue with its `gh`: never
  // relayed, so the remote page offers no File ticket.
  answers<LearningFiledView>()(localOnly("project", "POST", "/api/learnings/file")),

  // Read off the machine's GitHub CLI (agents-roster-group.ts), so it is
  // neither in the snapshot nor relayed.
  answers<LabelsView>()(localOnly("project", "GET", "/api/labels")),
  // One PR in full and its patch, for the side panel's PR tab
  // (pull-detail-group.ts): read with this machine's gh, on demand, and the
  // patch is the project's code, so neither is collected nor relayed.
  answers<PullDetailView>()(localOnly("project", "GET", "/api/pull")),
  answers<PullDiffView>()(localOnly("project", "GET", "/api/pull/diff")),
  // One ticket in full for its tab (ticket-detail-group.ts), open or closed,
  // read through the project's tracker with this machine's credentials.
  answers<TicketDetailView>()(localOnly("project", "GET", "/api/ticket")),
  // Opening it in another app (ticket-open-group.ts): the app is on this
  // machine, so its window would open away from whoever is remote.
  answers<TicketOpenersView>()(localOnly("project", "GET", "/api/ticket/openers")),
  // What is open in those apps now (plugins/ticket-work.ts): their threads and
  // workspaces are this machine's, with names nobody meant to publish.
  answers<TicketWorkView>()(localOnly("project", "GET", "/api/ticket/work")),
  answers<TicketOpenResult>()(localOnly("project", "POST", "/api/ticket/open")),
  // The unblocker chat (chat-group.ts) runs claude sessions on the machine:
  // a session, its turns and its event stream exist only there, so none of
  // it is collected or relayed.
  answers<StartedChat>()(localOnly("project", "POST", "/api/chat")),
  answers<ChatView>()(localOnly("project", "GET", "/api/chat/<id>")),
  answers<NotJson>()(localOnly("project", "DELETE", "/api/chat/<id>")),
  answers<NotJson>()(localOnly("project", "POST", "/api/chat/<id>/turn")),
  answers<ChatEventsPage>()(localOnly("project", "GET", "/api/chat/<id>/events")),
  answers<ChatView>()(localOnly("project", "POST", "/api/chat/<id>/mode")),
  answers<StopAndFixAnswer>()(localOnly("project", "POST", "/api/chat/<id>/stop-and-fix")),
  answers<{ draft: string } | HandbackResult>()(localOnly("project", "POST", "/api/chat/<id>/handback", { needsReadyProject: true })),

  answers<RelayedCommandView>()(remoteOnly("GET", "/api/commands/<id>", "command-view")),

  // The routes served only at the top level, beside the project list.
  answers<ProjectsView>()(snapshot("global", "/api/projects", "_/projects")),
  answers<AddProjectResult>()(localOnly("global", "POST", "/api/projects")),
  // The selected project is left out, as locally: the page polls its full snapshot.
  // The bridge reads the whole view once, with no `selected`, and stores it as
  // `_/health`; the projection leaves the selected project out per request.
  answers<ProjectsHealthView>()(
    derived("global", "/api/projects/health", "_/health", "health-without-selected", { collects: "_/health" }),
  ),
  answers<RemoveProjectResult>()(localOnly("global", "POST", "/api/projects/remove")),
  // The folder dialog would open on the machine, not in front of whoever is remote.
  answers<FolderPickResult>()(localOnly("global", "POST", "/api/projects/pick-folder")),
  answers<GithubReposView>()(localOnly("global", "GET", "/api/github/repos")),
  answers<ProjectSourcesView>()(localOnly("global", "GET", "/api/projects/sources")),
  // The machine's settings (host-settings-group.ts): the read is relayed, so
  // the remote page shows times in the host's zone; the write is the machine's.
  answers<HostSettingsView>()(snapshot("global", "/api/host-settings", "_/host-settings")),
  answers<HostSettingsView>()(localOnly("global", "POST", "/api/host-settings")),
  // The host's push devices (push-group.ts, #871). The read names no address
  // and no key; the write is relayed, since a phone away from the desk is
  // registered from the remote page, and its body is emptied in the hosted
  // store once the command has ended.
  answers<PushView>()(snapshot("global", "/api/push", "_/push")),
  answers<PushDeviceResult>()(command("/api/push/devices", "push-device", { scope: "global" })),
  // Whether the harness the loops run is missing merged changes
  // (harness-version-group.ts, #941): one reading for the host, taken in the background.
  answers<HarnessVersionView>()(snapshot("global", "/api/harness-version", "_/harness-version")),
  // The Update button: updates that harness and asks the agents on older code
  // to go on with the new one. Relayed, since it stops nobody and names nothing:
  // the machine decides what to update.
  answers<HarnessUpdateResult>()(command("/api/harness-update", "harness-update", { scope: "global" })),
  // Automations are the machine's, not a project's: one may reach every
  // project. Local-only, since a run starts and stops loops and agents on it.
  answers<AutomationsView>()(localOnly("global", "GET", "/api/automations")),
  answers<{ automation: AutomationView }>()(localOnly("global", "POST", "/api/automations")),
  answers<{ removed: true }>()(localOnly("global", "POST", "/api/automations/remove")),
  answers<{ automation: AutomationView }>()(localOnly("global", "POST", "/api/automations/enabled")),
  answers<{ run: AutomationRunView }>()(localOnly("global", "POST", "/api/automations/run")),
] as const;

/** The same rows, typed as every consumer reads them. */
export const ROUTE_TABLE: readonly RouteRow[] = ROWS;

/* ------------------------------------------------------------ bridge lists */

/** One read the local bridge makes and stores: `<loop>` in key and path stands for each loop. */
export interface SnapshotRoute {
  scope: RouteScope;
  key: SnapshotKey;
  path: string;
}

/**
 * Every snapshot the bridge collects, global rows first so the bridge's
 * dashboard-down probe (`SNAPSHOT_ROUTES[0]`) reads `_/projects`, which every
 * dashboard serves; the rest in table order (`collect.test.ts` pins it). The
 * bridge reads and pushes them in this order, but for the live keys, which go
 * first (`collectParts`).
 */
export const SNAPSHOT_ROUTES: readonly SnapshotRoute[] = (() => {
  const collected = ROUTE_TABLE.filter((entry) => entry.method === "GET" && entry.collects !== null);
  const ordered = [
    ...collected.filter((entry) => entry.scope === "global"),
    ...collected.filter((entry) => entry.scope !== "global"),
  ];
  return ordered.map((entry) => ({
    scope: entry.scope,
    key: entry.collects!,
    path: entry.loopFrom === "query" ? `${entry.path}?loop=<loop>` : entry.path,
  }));
})();

/** The path each relayed command is posted to on the machine, one per kind. */
export const RELAY_ROUTES: Readonly<Record<RelayedCommandKind, string>> = Object.fromEntries(
  ROUTE_TABLE.flatMap((entry) => (entry.kind === "command" ? [[entry.command, entry.path] as const] : [])),
) as Record<RelayedCommandKind, string>;

/** The relayed commands that are the host's and no project's: posted unscoped, and in no loop's queue. */
export const GLOBAL_COMMANDS: ReadonlySet<RelayedCommandKind> = new Set(
  ROUTE_TABLE.flatMap((entry) => (entry.kind === "command" && entry.scope === "global" ? [entry.command] : [])),
);

/** The (method, path) pairs the remote dashboard refuses with a 403. */
export const LOCAL_ONLY_ROUTES: readonly { method: RouteMethod; path: string }[] = ROUTE_TABLE.filter(
  (entry) => entry.localOnly,
).map((entry) => ({ method: entry.method, path: entry.path }));

/* ---------------------------------------------------------------- matching */

export interface RouteParams {
  loop?: string;
  id?: string;
}

export interface RouteMatch {
  /** Every method on the matched path, in table order. */
  rows: RouteRow[];
  params: RouteParams;
}

const PLACEHOLDER = /<(loop|id)>/g;

interface PathPattern {
  path: string;
  pattern: RegExp;
  names: ("loop" | "id")[];
  rows: RouteRow[];
}

/** One pattern per path, each placeholder one non-empty segment. */
const PATTERNS: PathPattern[] = (() => {
  const byPath = new Map<string, PathPattern>();
  for (const entry of ROUTE_TABLE) {
    let pattern = byPath.get(entry.path);
    if (pattern === undefined) {
      const names = [...entry.path.matchAll(PLACEHOLDER)].map((match) => match[1] as "loop" | "id");
      const source = entry.path
        .split(PLACEHOLDER)
        .map((part, index) => (index % 2 === 1 ? "([^/]+)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
        .join("");
      pattern = { path: entry.path, pattern: new RegExp(`^${source}$`), names, rows: [] };
      byPath.set(entry.path, pattern);
    }
    pattern.rows.push(entry);
  }
  return [...byPath.values()];
})();

const inScope = (row: RouteRow, scope: "global" | "project"): boolean =>
  scope === "global" ? row.scope === "global" : row.scope !== "global";

/**
 * The rows an unscoped path names at the top level (`global`) or under a
 * project (`project`, which serves the loop rows too), with its placeholders
 * decoded; null when nothing there serves it. `keep` narrows the rows BEFORE
 * any segment is decoded, so a surface that serves a few rows (the intake
 * deployment, the unconfigured function's bridge) answers a malformed escape
 * on a path it does not serve with its 404, not the decoder's 500.
 */
export function matchRoute(
  unscopedPath: string,
  scope: "global" | "project",
  keep: (row: RouteRow) => boolean = () => true,
): RouteMatch | null {
  for (const candidate of PATTERNS) {
    const match = candidate.pattern.exec(unscopedPath);
    if (match === null) continue;
    const rows = candidate.rows.filter((entry) => inScope(entry, scope) && keep(entry));
    if (rows.length === 0) continue;
    const params: RouteParams = {};
    candidate.names.forEach((name, index) => {
      params[name] = decodeURIComponent(match[index + 1]!);
    });
    return { rows, params };
  }
  return null;
}

/** Whether one method on one path relays or stays local: plain data for the UI's writes. */
export function routeFlags(method: RouteMethod, unscopedPath: string): { relays: boolean; localOnly: boolean } | null {
  for (const scope of ["global", "project"] as const) {
    const entry = matchRoute(unscopedPath, scope)?.rows.find((candidate) => candidate.method === method);
    if (entry !== undefined) return { relays: entry.relays, localOnly: entry.localOnly };
  }
  return null;
}

/** The loop a row addresses, from where its `loopFrom` says; `""` when it names none. */
export function loopOf(row: RouteRow, params: RouteParams, search: URLSearchParams): string {
  if (row.loopFrom === "query") return search.get("loop") ?? "";
  if (row.loopFrom === "path") return params.loop ?? "";
  return "";
}

/** A snapshot row's stored key, with `<loop>` resolved for this request. */
export function snapshotKeyOf(
  row: RouteRow & { kind: "snapshot" },
  params: RouteParams,
  search: URLSearchParams,
): SnapshotKey {
  // A replacer function, so a `$&` or `$$` in a loop name lands in the key as it is.
  const loop = loopOf(row, params, search);
  return row.key.replace("<loop>", () => loop) as SnapshotKey;
}

/* ---------------------------------------------------------------- dispatch */

/** A named row's brand; a draft's lacks `response`, so a row never passed through `answers` fails here. */
type Named<B extends { readonly id: string; readonly response: unknown }> = B;
type Brand = Named<NonNullable<(typeof ROWS)[number][typeof ROUTE]>>;

/** Every row's `"<METHOD> <path>"`, in the table's spelling: a closed union. */
export type RouteId = Brand["id"];

/** The type the row `Id` answers with, or `NotJson` when it does not answer JSON. */
export type RouteResponse<Id extends RouteId> = Extract<Brand, { id: Id }>["response"];

/**
 * The identities of the rows of one policy kind (`RouteIdOfKind<"remote-only">`
 * is every row only the hosted function answers), so a world that serves one
 * kind alone can be typed over exactly those rows.
 */
export type RouteIdOfKind<K extends RouteAction["kind"]> = Extract<Brand, { kind: K }>["id"];

/** A row's identity, as `RouteId` spells it. */
export const routeIdOf = (entry: RouteRow): RouteId => `${entry.method} ${entry.path}` as RouteId;

/** A world's decision for a row it does not serve: the path's other rows answer, or a 404. */
export const NOT_SERVED = "not-served";

/** What a handler answers: `status` defaults to 200, `headers` to none, and `body` is the row's type. */
export interface RouteAnswer<Body> {
  status?: number;
  headers?: Record<string, string>;
  body: Body;
}

/**
 * A handler's refusal: an error status whose body is `{ error }` (and its `message`, when given), whatever
 * the row's own body type (a malformed query's 400, an upstream read's 502).
 * Without `message` the body carries no `message` key at all.
 */
export interface RouteRefusal {
  status: number;
  headers?: Record<string, string>;
  error: string;
  /** Said beside `error` when the surface's refusals carry one, answered as `{ error, message }` (the chat's, and the control route's 4xx). */
  message?: string;
  /**
   * Fields said after `error` and `message`, answered as `{ error, message, ...extra }`: the onboarding
   * refusals carry the clone target's `path` or a config's `problems` beside them. Absent, the body is unchanged.
   */
  extra?: Record<string, unknown>;
}

/**
 * A handler's raw answer, for a row whose answer is not a JSON body (a stream,
 * a stored gzip snapshot): handed back as it is, so its body is not checked
 * against the row's type.
 */
export interface RouteRaw {
  raw: Response;
}

/** What a handler is called with: the row, its decoded segments, its loop and query, and the world's context. */
export interface RouteRequest<C> {
  row: RouteRow;
  params: RouteParams;
  loop: string;
  search: URLSearchParams;
  context: C;
}

// A row that does not answer JSON answers a string, a stream or no body (a 204 or 202); every other row only its own type.
type BodyOf<Id extends RouteId> = [RouteResponse<Id>] extends [NotJson]
  ? string | ReadableStream<Uint8Array> | null
  : RouteResponse<Id>;

export type RouteHandler<Id extends RouteId, C> = (
  request: RouteRequest<C>,
) =>
  | RouteAnswer<BodyOf<Id>>
  | RouteRefusal
  | RouteRaw
  | Promise<RouteAnswer<BodyOf<Id>> | RouteRefusal | RouteRaw>;

export type RouteDecision<Id extends RouteId, C> = RouteHandler<Id, C> | typeof NOT_SERVED;

/**
 * One surface's answer to every row: a handler or `NOT_SERVED`. Every
 * identity is a required key, so a row added to the table is a type error in
 * each world until that world decides it.
 */
export type RouteWorld<C = unknown> = { readonly [Id in RouteId]: RouteDecision<Id, C> };

export type RouteDispatch =
  | { kind: "answer"; status: number; headers: Record<string, string>; body: unknown }
  | { kind: "raw"; response: Response }
  | { kind: "not-found" };

export interface RouteDispatchRequest<C> {
  method: string;
  unscopedPath: string;
  scope: "global" | "project";
  search: URLSearchParams;
  context: C;
}

/**
 * Answers one request from a world. Rows the world does not serve are
 * dropped before any segment is decoded, so a malformed escape on a path it
 * does not serve is a `not-found`; on a path it serves the decoder's
 * `URIError` propagates (as a rejection), as `matchRoute` throws it. A path
 * served for other methods only answers the 405 the remote handler does.
 */
export async function dispatchRoute<C>(world: RouteWorld<C>, request: RouteDispatchRequest<C>): Promise<RouteDispatch> {
  // A world built at runtime (`Object.fromEntries(...) as RouteWorld`) escapes
  // the key check, so a row it lacks is read as not served: a 404, never a
  // "decision is not a function" 500.
  const decisionOf = (entry: RouteRow): RouteDecision<RouteId, C> =>
    (world[routeIdOf(entry)] as RouteDecision<RouteId, C> | undefined) ?? NOT_SERVED;
  const match = matchRoute(request.unscopedPath, request.scope, (entry) => decisionOf(entry) !== NOT_SERVED);
  if (match === null) return { kind: "not-found" };
  const entry = match.rows.find((candidate) => candidate.method === request.method);
  if (entry === undefined) {
    return {
      kind: "answer",
      status: 405,
      headers: { allow: match.rows.map((candidate) => candidate.method).join(", ") },
      body: "method not allowed",
    };
  }
  const loop = loopOf(entry, match.params, request.search);
  const decision = decisionOf(entry);
  // Unreachable: `keep` dropped every NOT_SERVED row above; kept so the call below sees a handler.
  if (decision === NOT_SERVED) return { kind: "not-found" };
  const answer = await decision({ row: entry, params: match.params, loop, search: request.search, context: request.context });
  if ("raw" in answer) return { kind: "raw", response: answer.raw };
  if ("error" in answer) {
    const said = answer.message === undefined ? { error: answer.error } : { error: answer.error, message: answer.message };
    const body = answer.extra === undefined ? said : { ...said, ...answer.extra };
    return { kind: "answer", status: answer.status, headers: answer.headers ?? {}, body };
  }
  return { kind: "answer", status: answer.status ?? 200, headers: answer.headers ?? {}, body: answer.body };
}
