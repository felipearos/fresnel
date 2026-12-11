/**
 * The demo's request handler (#99): the dashboard's API answered in the
 * browser from the simulated world in `./world`, with no server behind it.
 *
 * Every view is DERIVED by the live dashboard's own pure functions from the
 * world's raw facts (`aggregateDashboard`, the route table's projections,
 * `composeControlViews`, `readProjectHealth`, `foldCiHealth` over the
 * ci-doctor's raw store, `notificationFeed` and `mergeFeeds` over each loop's
 * raw notification lines), so the demo can only ever show what the real page
 * would. The pages no simulation drives (usage, the lineup, settings, evals,
 * intake, the plugin doctor) are fixed facts laid out beside the clock and
 * answered by `pages.ts`. What the demo does neither is refused plainly
 * with a 501 rather than faked: `DEMO_DECISIONS` in `decisions.ts` is that
 * decision as data, one entry per row the compiler checks, and
 * `parity.test.ts` pins it against every row of the route table.
 *
 * The loop controls are answered (#103): `/api/control`, `/api/start`,
 * `/api/restart`, `/api/stop-now` and `/api/resume-work` parse their body with
 * the live parsers, and on `legacy-portal` append a `DemoCommand` to the
 * operator's log, kept in the store beside the origin; every read replays the
 * bad day with that log applied, so a command's effect shows through the same
 * GET views and survives a reload. On any other project a control is refused
 * and recorded nowhere: only the bad day is built to be operated on.
 *
 * The roster and onboarding writes are answered too (#104): Add agent and
 * Delete agent on a crew project (or one set up in the demo), Add project,
 * and the setup form with its tracker and secrets connectors. Each appends a `DemoEdit`
 * to a second log kept beside the commands, and what the live flow does
 * through a PR (the roster PR, the setup PR) reads as merged at once. An
 * added agent waits in `GET /api/agents`'s `pending`, as the Add agent dialog
 * expects, until `POST /api/agents/start` puts it on the roster (the
 * dialog asks preflight first; the demo's always passes).
 *
 * Marking a loop's alerts read is answered on every project (#105): the mark
 * is one more `DemoEdit`, kept in simulated time so it covers the same alerts
 * at every read, and folded into the feeds as the mark file live reads.
 *
 * The chat panel is answered too (#105): start, view, events, turn and close
 * (`./chat`), over canned turns that name the project and what the loop is
 * doing at the instant of the turn. Chats are kept in memory per router, not
 * in the store, as the live server keeps them; Fix, Stop & fix and Unblock &
 * resume stay refused.
 *
 * The lineup editor is answered on every project (#105): read, preview and
 * save, over `DEMO_MODELS_JSON` judged by the browser-safe ports in
 * `./lineup` (pinned to models.ts by `lineup.test.ts`). A saved view is one
 * more `DemoEdit`; the crew ignores it, and the catalogue stays refused.
 *
 * The world's clock is the visitor's to run (#100): `DEMO_CLOCK_PATH` reads
 * it, pauses and resumes it, and sets its speed from 1x to 60x. The clock is
 * kept in the store beside the origin as an anchor (the real ms and the
 * simulated ms of the last change, the speed, paused or not), so a reload
 * continues exactly where the page was, and a paused world does not move.
 *
 * Browser-safe on purpose: it imports no Node or Bun module, directly or
 * through anything it imports (`browser-safe.test.ts` walks the graph). The
 * clock and the store are injected, so the same router runs under a test.
 */
import { aggregateDashboard } from "../aggregate";
import { foldCiHealth } from "../ci-health-fold";
import {
  ControlRouteError,
  dispatchFieldProblem,
  invalid,
  LOOP_NAME_SHAPE,
  json,
  optionalText,
  parseAgentName,
  parseMarkRead,
  readBody,
  type DispatchRequest,
  type RestartRequest,
  type StopNowRequest,
} from "../command-requests";
import {
  CI_RETRY_PER_DAY_DEFAULT,
  GITHUB_REPO,
  INTERRUPT_CHECKS,
  LOOP_ROLES,
  type AddAgentResult,
  type LoopRole,
  type AddProjectResult,
  type AgentPreflightView,
  type AgentsView,
  type CheckoutReport,
  type ControlOutcome,
  type ControlResult,
  type ControlsView,
  type HostSettingsView,
  type DeleteAgentResult,
  type FolderPickResult,
  type GithubReposView,
  type MarkReadResult,
  type NotificationsView,
  type OnboardingRefusal,
  type PendingAgentView,
  type ReadinessItem,
  type ReadinessItemKey,
  type ProjectSetupView,
  type ProjectSleepView,
  type ProjectHealthView,
  type ProjectsHealthView,
  type ProjectSourcesView,
  type ProjectsView,
  type RestartResult,
  type ResumeWorkResult,
  type ReviewerPanelView,
  type RosterPrView,
  type SecretsConnectReport,
  type SentinelPanelView,
  type SetupDefaultsView,
  type SetupSubmitResult,
  type SetupValidation,
  type StartOutcome,
  type StartResult,
  type StopNowOutcome,
  type StopNowResult,
  type TrackerConnectReport,
  type TrackerRemoveResult,
  type TrackerSaveResult,
} from "../contracts";
import type { ControlStatusRead, RecordedStop } from "../control-adapter";
import { composeControlView, composeControlViews } from "../control-view";
import { readProjectHealth, unknownHealth } from "../health";
import { historyView, mergeFeeds, notificationFeed, type RawHistory } from "../records";
import {
  FALL_THROUGH,
  loopOf,
  matchRoute,
  PROJECTIONS,
  type RouteAnswer,
  type RouteMatch,
  type RouteRefusal,
  type RouteRow,
} from "../route-table";
import { SCOPED_API_PATH } from "../routes";
import { demoAutomations } from "./automations";
import type { HarnessCatalogView, JsonObject, LineupPreview, LineupRead, LineupSave, ModelUpdatesView, ResolvedLineup } from "../../lineup/contracts";
import { createDemoChat, type DemoChatPath } from "./chat";
import { demoLineupIssues, demoLineupProblems, demoMergeProjectView, demoProjectView, demoReadsBlock, demoResolveLineup } from "./lineup";
import { LINEUP_SCHEMAS } from "./lineup-rules";
import { demoLineupCatalog, demoModelUpdates } from "./models-pages";
import { demoConnectors } from "./connectors";
import type { DemoPageContext } from "./page-context";
import { decisionOf, refusalReason, type DemoContext } from "./decisions";
import { answerOf, BAD_DAY_ID, replayBadDay, type DemoAction, type DemoCommand } from "./bad-day";
import {
  advance,
  createWorld,
  DEMO_MAX_ADDED_PROJECTS,
  DEMO_PROJECT_IDS,
  DEMO_SEED,
  DEMO_SPEED,
  factsOf,
  pendingAgentsOf,
  projectIdsOf,
  rosterEditable,
  type DemoEdit,
  type DemoProjectFacts,
  type DemoWorld,
} from "./world";

/** Where the visitor's world is kept between visits; every call may throw (a full or blocked storage). */
export interface DemoStore {
  load(): string | null;
  save(value: string): void;
  clear(): void;
}

export interface DemoRouterOptions {
  /** Real ms; injected so a test drives the world without sleeping. */
  now: () => number;
  seed?: number;
  /** Simulated ms per real ms. */
  speed?: number;
  store?: DemoStore;
  /**
   * How long the seeded crew projects have already run when a world is
   * created (`DemoWorld.warmMs`). The browser passes `CREW_WARM_MS`; absent,
   * a world starts empty, as the tests that watch a first event need.
   */
  warmMs?: number;
}

/** The demo's own route, outside the route table: no live surface has a world to reset. */
export const DEMO_RESET_PATH = "/api/demo/reset";

/** The demo's clock (#100): GET reads it, POST `{ speed?, paused? }` changes it. Outside the route table, as the reset. */
export const DEMO_CLOCK_PATH = "/api/demo/clock";

/** The slowest and fastest whole speeds the clock runs at, in simulated ms per real ms. */
export const DEMO_MIN_SPEED = 1;
export const DEMO_MAX_SPEED = 60;

/** Where the world began — its seed and the real ms it started at — and the operator's commands since. */
interface Origin {
  seed: number;
  origin: number;
  /** Each stamped with the simulated ms it was issued at, oldest first. */
  commands: DemoCommand[];
  /** The operator's roster and onboarding edits (#104), each stamped like a command, oldest first. */
  edits: DemoEdit[];
  clock: DemoClock;
}

/**
 * The world's clock (#100) as an anchor: at real ms `anchorReal` the world
 * stood at simulated ms `anchorSim`, and has run at `speed` since unless
 * paused. Every change re-anchors at the instant it is made, so a new speed
 * or a pause never moves the world already lived.
 */
interface DemoClock {
  speed: number;
  paused: boolean;
  anchorReal: number;
  anchorSim: number;
}

/** A world's first clock: running at `speed` from its origin, so it reads as the plain `(now - origin) * speed`. */
const clockFrom = (origin: number, speed: number): DemoClock => ({ speed, paused: false, anchorReal: origin, anchorSim: 0 });

/**
 * Simulated ms at real ms `nowMs` on `clock`: frozen while paused, never run
 * backwards by a clock set back, and held at `DEMO_MAX_SIM_MS`. A world that
 * reaches the cap stops there rather than starting afresh, so a refresh still
 * finds the visitor's changes; only the real age cap discards it.
 */
const simOn = (clock: DemoClock, nowMs: number): number =>
  Math.min(DEMO_MAX_SIM_MS, clock.paused ? clock.anchorSim : clock.anchorSim + Math.max(0, nowMs - clock.anchorReal) * clock.speed);

const isSpeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= DEMO_MIN_SPEED && value <= DEMO_MAX_SPEED;

/**
 * The stored clock, or null when it is not one a world anchored at `origin`
 * could hold at `nowMs`: the caller then runs the default clock, so a store
 * from before the clock, or a hand-edited one, restores the world it holds.
 * The router's own default speed passes even outside 1..60, since a router
 * built with one stores it.
 */
function clockOf(value: unknown, origin: number, nowMs: number, defaultSpeed: number): DemoClock | null {
  if (typeof value !== "object" || value === null) return null;
  const { speed, paused, anchorReal, anchorSim } = value as Record<string, unknown>;
  if (!isSpeed(speed) && speed !== defaultSpeed) return null;
  if (typeof paused !== "boolean") return null;
  if (typeof anchorReal !== "number" || !Number.isFinite(anchorReal) || anchorReal < origin) return null;
  if (typeof anchorSim !== "number" || !Number.isFinite(anchorSim) || anchorSim < 0) return null;
  // An anchor past `nowMs` is a change another tab saved after this request
  // read its clock, or a system clock since set back: held at `nowMs`, as
  // `simOn` holds a running clock, rather than thrown away for the default
  // (which would un-pause the world and drop it back to the origin's pace).
  return { speed: speed as number, paused, anchorReal: Math.min(anchorReal, nowMs), anchorSim };
}

/**
 * The most commands a world takes: every read replays them all, so the log
 * bounds the work a poll does as the age cap bounds the time. Past it a
 * command is refused rather than the oldest dropped, since dropping one would
 * replay a different day (a release undone, a stop never sent).
 */
export const DEMO_MAX_COMMANDS = 500;

const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/**
 * The stored command, or null when it is not one: a hand-edited or older
 * store must not reach the replay with a field of the wrong type. The action
 * is only typed here; one outside the vocabulary is the engine's to refuse.
 */
function commandOf(value: unknown): DemoCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const { at, loop, action, key, issue, scope, phase, why, stopKind } = value as Record<string, unknown>;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return null;
  if (typeof loop !== "string" || typeof action !== "string" || typeof key !== "string") return null;
  if (issue !== null && typeof issue !== "number") return null;
  if (!isTextOrNull(scope) || !isTextOrNull(phase) || !isTextOrNull(why) || !isTextOrNull(stopKind)) return null;
  return { at, loop, action, key, issue, scope, phase, why, stopKind } as DemoCommand;
}

/** The well-formed commands of a stored log, at most the first `DEMO_MAX_COMMANDS`; anything else reads as none. */
function commandsOf(value: unknown): DemoCommand[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => commandOf(entry) ?? []).slice(0, DEMO_MAX_COMMANDS);
}

/** The most edits a world takes, for the same reason as `DEMO_MAX_COMMANDS`: every read replays them. */
export const DEMO_MAX_EDITS = 500;

/** The most coders (on the roster or waiting for Start) one demo project takes: replay cost grows with them. */
export const DEMO_MAX_CODERS = 10;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The stored edit, or null when it is not one: as `commandOf`, a field of the wrong type never reaches the world. */
function editOf(value: unknown): DemoEdit | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, at, project, name, path, repo, loop, through, view } = value as Record<string, unknown>;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || !isText(project)) return null;
  switch (kind) {
    case "add-agent":
    case "remove-agent":
    case "start-agent":
      return isText(name) ? { kind, at, project, name } : null;
    case "add-project":
      return isText(path) && (repo === null || isText(repo)) ? { kind, at, project, path, repo } : null;
    case "setup":
      return { kind, at, project };
    case "mark-read":
      return isText(loop) && typeof through === "number" && Number.isFinite(through) ? { kind, at, project, loop, through } : null;
    case "lineup":
      return isObject(view) ? { kind, at, project, view } : null;
    default:
      return null;
  }
}

/** The well-formed edits of a stored log, at most the first `DEMO_MAX_EDITS`; a store from before edits reads as none. */
function editsOf(value: unknown): DemoEdit[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => editOf(entry) ?? []).slice(0, DEMO_MAX_EDITS);
}

/**
 * How old a stored world may be before a visit starts afresh. Every read
 * replays the world from its origin, so an unbounded age is unbounded work
 * per poll; a day of real time is ten simulated days at the default speed.
 * A paused world still ages in real time, and a sped-up one stops at
 * `DEMO_MAX_SIM_MS`.
 */
export const DEMO_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The most simulated time a world lives (#100): the replay work the real-time
 * cap was sized for. At 60x the real cap alone would allow six times that
 * work. A world that reaches it stands still, as if paused, until Reset.
 */
export const DEMO_MAX_SIM_MS = DEMO_MAX_AGE_MS * DEMO_SPEED;

/**
 * The stored origin, or null when it is missing, malformed, unreadable, in
 * the future (a clock since corrected would freeze the world) or older than
 * `DEMO_MAX_AGE_MS`: a fresh
 * world is never an error. A missing or malformed clock is the default one
 * at `defaultSpeed`, anchored at the origin.
 */
function loadOrigin(store: DemoStore | undefined, nowMs: number, defaultSpeed: number): Origin | null {
  if (store === undefined) return null;
  try {
    const raw = store.load();
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { seed, origin, commands, edits, clock } = parsed as Record<string, unknown>;
    if (typeof seed !== "number" || !Number.isFinite(seed)) return null;
    if (typeof origin !== "number" || !Number.isFinite(origin)) return null;
    if (origin > nowMs || nowMs - origin > DEMO_MAX_AGE_MS) return null;
    const restored = clockOf(clock, origin, nowMs, defaultSpeed) ?? clockFrom(origin, defaultSpeed);
    return { seed, origin, commands: commandsOf(commands), edits: editsOf(edits), clock: restored };
  } catch {
    return null;
  }
}

/**
 * Best effort: a store that cannot write costs the visitor their world on
 * reload, never the request. A clock never changed is left out, since a
 * missing clock restores as that same default, and the stored world reads
 * as it did before the clock (#100).
 */
function saveOrigin(store: DemoStore | undefined, origin: Origin, defaultSpeed: number): void {
  if (store === undefined) return;
  const { clock, ...rest } = origin;
  const fallback = clockFrom(origin.origin, defaultSpeed);
  const isDefault =
    clock.speed === fallback.speed && clock.paused === fallback.paused && clock.anchorReal === fallback.anchorReal && clock.anchorSim === fallback.anchorSim;
  try {
    store.save(JSON.stringify(isDefault ? rest : origin));
  } catch {
    // Nothing to do: the world in memory still runs.
  }
}

function clearStore(store: DemoStore | undefined): void {
  if (store === undefined) return;
  try {
    store.clear();
  } catch {
    // As saveOrigin: the fresh origin saved next overwrites it where it can.
  }
}

/**
 * The route-table match, or null for a path it cannot decode: `matchRoute`
 * decodes its path segments, and a malformed `%` escape is a 404, never a
 * rejected request (which the shell would read as the network failing).
 */
function routeOf(pathname: string, scope: "global" | "project"): RouteMatch | null {
  try {
    return matchRoute(pathname, scope);
  } catch {
    return null;
  }
}

/** A row the demo refuses, with the reason the visitor reads (`decisions.ts`). */
const notInDemo = (row: Pick<RouteRow, "method" | "path">): Response =>
  json({ error: "NotInDemo", message: refusalReason(row) }, 501);
const notFound = (): Response => json({ error: "not found" }, 404);
const noLoop = (name: string): Response => json({ error: `no loop '${name}'` }, 404);

/** A handler's answer as the live route answers it: a refusal's `{ error }`, text or a stream as is, else the JSON `json()` spells. */
function responseOf(answer: RouteAnswer<unknown> | RouteRefusal): Response {
  const withHeaders = (response: Response, headers: Record<string, string> | undefined): Response => {
    for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
    return response;
  };
  if ("error" in answer) return withHeaders(json({ error: answer.error }, answer.status), answer.headers);
  const { body } = answer;
  const status = answer.status ?? 200;
  if (body === null || typeof body === "string" || body instanceof ReadableStream) return new Response(body, { status, headers: answer.headers });
  return withHeaders(json(body, status), answer.headers);
}

/** Why a control on any project but the bad day is refused. */
export const CONTROLS_ELSEWHERE = "In the demo, loop controls act on legacy-portal: open it from the project rail.";
/** Why a command past `DEMO_MAX_COMMANDS` is refused. */
const LOG_FULL = "This demo world has taken all the commands it keeps: use Reset demo to start a fresh day.";
/** Why an edit past `DEMO_MAX_EDITS` is refused. */
const EDITS_FULL = "This demo world has taken all the changes it keeps: use Reset demo to start a fresh day.";
/** Why Add agent and Delete agent are refused on `tiny-cli` and `legacy-portal`: their days are scripted around their crews. */
const CREW_FIXED = "This demo project's crew is fixed; try acme-shop, storefront, pocket or ledger-api.";
const CODERS_ONLY = "The demo adds coder agents only.";
const SET_UP_FIRST = "Set the project up first.";
/** The demo host's home: where its projects sit and where a GitHub clone lands. */
const DEMO_HOME = "/home/demo";

/** `~` and `~/…` against the demo's home, as the live server's `expandHome` reads what the dialog sends. */
const expandDemoHome = (path: string): string => (path === "~" ? DEMO_HOME : path.startsWith("~/") ? `${DEMO_HOME}/${path.slice(2)}` : path);
/** Folders on the demo host that hold a checkout no project registers yet: what Add project offers. */
const UNREGISTERED_CHECKOUTS = [`${DEMO_HOME}/acme-blog`, `${DEMO_HOME}/acme-api`];
/** The `root` the demo's lineup answers name: the demo host's harness checkout, which holds its models.json. */
const DEMO_LINEUP_ROOT = `${DEMO_HOME}/ralph`;

/**
 * The demo's `models.json` (#105), what every project reads until the visitor
 * saves a lineup: a complete coder `default` on Claude and no project blocks.
 * A save merges the project's view under its own key, as the live save does;
 * `router-lineup.test.ts` pins that this seed is valid.
 */
export const DEMO_MODELS_JSON: JsonObject = {
  $comment: "The demo's model lineup: every project reads 'default' until its own lineup is saved.",
  default: {
    orchestrator: { runner: "claude", model: "claude-opus-5-5", effort: "medium" },
    executor: { runner: "claude", model: "claude-sonnet-5-5" },
    mapper: { runner: "claude", model: "sonnet" },
    review: {
      standards: { runner: "claude", model: "sonnet", effort: "high" },
      spec: { runner: "claude", model: "opus", effort: "high" },
      correctness: { runner: "claude", model: "claude-opus-5-5", effort: "high" },
    },
  },
};

/** The live setup branch (`SETUP_BRANCH` in `onboarding-adapter.ts`, which is not browser-safe). */
const SETUP_BRANCH = "ralph-setup";

/** The project-scoped rows `editRow` answers: the roster edits, a new agent's preflight and the setup form. */
const PROJECT_EDIT_ROWS = new Set([
  "POST /api/agents",
  "POST /api/agents/delete",
  "GET /api/agents/preflight",
  "GET /api/setup/defaults",
  "POST /api/setup/validate",
  "POST /api/setup/tracker/test",
  "POST /api/setup/tracker/save",
  "POST /api/setup/tracker/remove",
  "POST /api/setup/secrets/test",
  "POST /api/setup",
]);

/**
 * The lineup editor's rows the demo answers (#105), with the catalogue and the
 * model updates read (#106); the raw edit and an update's answer stay refused.
 */
const LINEUP_ROWS = new Set([
  "GET /api/lineup",
  "POST /api/lineup/preview",
  "POST /api/lineup/save",
  "GET /api/lineup/catalog",
  "GET /api/lineup/updates",
]);

/** The chat rows `./chat` answers; the rest of the chat's routes are refused. */
const CHAT_ROWS = new Set(["/api/chat", "/api/chat/<id>", "/api/chat/<id>/events", "/api/chat/<id>/turn"]);

/** A refused onboarding request, answered in the live route's `OnboardingRefusal` shape and status. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
  }
}

const refusalOf = (refusal: Refusal): Response =>
  json({ error: refusal.error, message: refusal.message, ...(refusal.problems === undefined ? {} : { problems: refusal.problems }) } satisfies OnboardingRefusal, refusal.status);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The onboarding routes' body, as the live `readBody` there: JSON, and an object. */
async function onboardingBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new Refusal(400, "InvalidRequest", "the request body must be JSON");
  }
  if (!isObject(body)) throw new Refusal(400, "InvalidRequest", "the request body must be a JSON object");
  return body;
}

/** A required text field, as the live onboarding route reads one. */
const requiredText = (body: Record<string, unknown>, key: string): string => {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") throw new Refusal(400, "InvalidRequest", `'${key}' is required`);
  return value.trim();
};

/**
 * The project id the live registry gives a checkout: `projectIdFor` in
 * `project-id.ts`, reproduced here because that module reads `.git` through
 * `node:fs`. The folder's name, slugged; a demo folder is never a worktree.
 */
const projectIdOfPath = (path: string): string =>
  (path.split("/").filter((part) => part !== "").at(-1) ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "") || "project";

/** The folder without a trailing slash, as the live registry resolves it. */
const trimmedPath = (path: string): string => path.replace(/\/+$/, "") || "/";

/** A made-up pull request: the demo opens none, and says the PR merged. */
const demoPrUrl = (project: string, n: number): string => `https://github.com/example-org/${project}/pull/${n}`;

const rosterPrOf = (project: string, branch: string, n: number): RosterPrView => ({ url: demoPrUrl(project, n), branch, state: "merged" });

/** The worktree a crew loop runs in, as `crew.ts` names it. */
const demoWorktree = (project: string, loop: string): string => `${DEMO_HOME}/worktrees/${project}/${loop}-loop`;

/**
 * The roster PR an add-agent edit reports, from the edit's place in the log:
 * the add answer and every later `pending` entry name the same PR.
 */
const addRosterPrOf = (project: string, name: string, index: number): RosterPrView =>
  rosterPrOf(project, `ralph-roster/add-${name}`, 901 + index);

/** Where in the log the newest add of `name` to `project` sits: the add a pending agent came from. */
function lastAddOf(edits: readonly DemoEdit[], project: string, name: string): number {
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index]!;
    if (edit.kind === "add-agent" && edit.project === project && edit.name === name) return index;
  }
  return -1;
}

/** A passing readiness item, labelled and weighed as the live `dashboard/agents.ts` does. */
const READINESS: Record<Exclude<ReadinessItemKey, "jav">, { label: string; effect: ReadinessItem["effect"]; reason: string }> = {
  "roster-pr": { label: "roster PR merged", effect: "blocks", reason: "the base branch lists it in 'loops'" },
  worktree: { label: "worktree at the base branch", effect: "start-fixes", reason: "its HEAD is the base branch, freshly checked out" },
  labels: { label: "claim labels exist", effect: "blocks", reason: "the project has all the labels a coder needs" },
  lineup: { label: "models.json has a loop block", effect: "advisory", reason: "models.json holds a block of its own" },
  "node-modules": { label: "node_modules present", effect: "advisory", reason: "node_modules is in its worktree" },
  preflight: { label: "preflight verdict", effect: "blocks", reason: "preflight is ready: every local requirement is met" },
};

const passing = (key: Exclude<ReadinessItemKey, "jav">): ReadinessItem => ({ key, state: "pass", ...READINESS[key] });

/**
 * A pending demo agent's card: a coder whose roster PR merged at once, every
 * item that applies to a coder passing. Jav is off in the demo, and preflight
 * has its own route, as live.
 */
const pendingViewOf = (project: string, name: string, index: number): PendingAgentView => ({
  name,
  worktree: demoWorktree(project, name),
  status: "ready",
  pr: addRosterPrOf(project, name, index),
  role: "coder",
  readiness: (["roster-pr", "worktree", "labels", "lineup", "node-modules"] as const).map(passing),
});

/** The repository a demo project's setup pre-fills: example-org and the folder's name. */
const repoOf = (facts: DemoProjectFacts): string => `example-org/${projectIdOfPath(facts.project.path)}`;

/** What the setup form starts from, as the live defaults would read a small Node project. */
function setupDefaultsOf(facts: DemoProjectFacts): SetupDefaultsView {
  const id = facts.project.id;
  return {
    project: id,
    detected: { repo: true, owner: true, baseBranch: true },
    checksSeen: ["test", "build"],
    checksRead: true,
    gatesFrom: "package.json",
    envFiles: [],
    config: {
      repo: repoOf(facts),
      owner: "example-bot",
      baseBranch: facts.setup.baseBranch,
      displayName: id,
      secrets: { runner: "none", withhold: [] },
      refuseFiles: [],
      envCheck: [],
      requiredChecks: ["test"],
      gates: { test: "npm test" },
      promptFragment: ".ralph/prompt.md",
      coderFragment: ".ralph/coder.md",
      plan: ".ralph/plan.md",
      journal: { dir: `journal/${id}` },
      loops: ["ralph"],
    },
  };
}

/**
 * The demo's config check. The live validator (`project-config`) reads the
 * checkout from disk and is not browser-safe; the demo takes any config
 * object, and refuses only a missing or non-object one.
 */
const validationOf = (config: unknown): SetupValidation =>
  isObject(config) ? { valid: true, problems: [] } : { valid: false, problems: ["'config' is required: the project's config, as a JSON object"] };

/** The connector's request checked as the live `trackerRequest` does; the token is never quoted. */
function trackerKindOf(raw: Record<string, unknown>): { kind: "linear" | "jira"; site: string | null } {
  const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  if (raw.kind === "linear") {
    if (!text(raw.apiKey)) throw new Refusal(422, "InvalidTracker", "a Linear connection needs an API key");
    return { kind: "linear", site: null };
  }
  if (raw.kind === "jira") {
    if (!text(raw.site) || !text(raw.email) || !text(raw.apiToken)) {
      throw new Refusal(422, "InvalidTracker", "a Jira connection needs the site, the account email and an API token");
    }
    return { kind: "jira", site: raw.site.trim() };
  }
  throw new Refusal(422, "InvalidTracker", "the tracker kind must be linear or jira");
}

/** A connector test that reached a made-up workspace, as the design preview answers it. */
function trackerReportOf(request: { kind: "linear" | "jira"; site: string | null }): TrackerConnectReport {
  return {
    ok: true,
    kind: request.kind,
    user: "demo",
    workspace: request.site ?? "example-org",
    options: [
      { key: "DOCS", name: "Docs" },
      { key: "OPS", name: "Operations" },
    ],
    states: ["Backlog", "Todo", "In Progress", "For Review", "Done", "Canceled"],
    labels: ["ready-for-agent", "spec"],
  };
}

/** The supervisor pid every demo start and Stop now names: there is no process behind it. */
const DEMO_PID = 4242;
const INTERRUPT_DETAIL: Record<(typeof INTERRUPT_CHECKS)[number], string> = {
  "pid-file": "supervisor.pid names the loop's supervisor",
  alive: "the pid is running",
  "ralph.sh": "the pid is ralph.sh",
  cwd: "it runs in the loop's worktree",
  group: "it leads its own process group",
};

/** The worktree the snapshot places `loop` in, "" for a loop it does not show. */
const worktreeOf = (facts: DemoProjectFacts, loop: string): string =>
  facts.snapshot.loops.find((entry) => entry.identity === loop)?.worktree ?? "";

/** The loop's checkout as the world reports it, else clean: nothing in the demo leaves a worktree dirty. */
function checkoutOf(facts: DemoProjectFacts, loop: string): CheckoutReport {
  return (
    facts.checkouts?.[loop] ?? {
      worktree: worktreeOf(facts, loop),
      branch: null,
      readable: true,
      dirty: false,
      changes: [],
      claims: [],
      midTicket: false,
      unpushed: [],
    }
  );
}

/** The loop's recorded stop, null when it has none or no readable record. */
function recordedStopOf(facts: DemoProjectFacts, loop: string): RecordedStop | null {
  const read = facts.controls[loop];
  return read?.kind === "record" ? read.record.stop : null;
}

function runOf(facts: DemoProjectFacts, loop: string): string | null {
  const read = facts.controls[loop];
  return read?.kind === "record" ? read.record.ralphRun : null;
}

/** A command as a route's body names it, before it is stamped with a key and a time. */
type IssuedCommand = Omit<DemoCommand, "at" | "key"> & { id: string | null; run: string | null; reconfirm: boolean };

/** The parsed body of a control route as the engine's command: each lifecycle route is an action of its own. */
function issuedOf(kind: string, parsed: unknown): IssuedCommand {
  const none = { issue: null, scope: null, phase: null, why: null, stopKind: null, id: null, run: null, reconfirm: false };
  switch (kind) {
    case "control": {
      const request = parsed as DispatchRequest;
      // The checks live dispatch makes before anything is sent: a body it refuses is a 400 here too.
      const problem = dispatchFieldProblem(request);
      if (problem !== null) throw invalid(problem);
      return {
        loop: request.loop,
        action: request.action,
        id: request.id ?? null,
        issue: request.issue ?? null,
        scope: request.scope ?? null,
        phase: request.phase ?? null,
        why: request.why ?? null,
        stopKind: request.stopKind ?? null,
        run: request.run ?? null,
        reconfirm: request.reconfirm === true,
      };
    }
    case "restart": {
      const request = parsed as RestartRequest;
      return { ...none, loop: request.loop, action: "restart", id: request.id ?? null, why: request.why ?? null, run: request.run ?? null, reconfirm: request.reconfirm === true };
    }
    case "stop-now": {
      const request = parsed as StopNowRequest;
      return { ...none, loop: request.loop, action: "stop-now", id: request.id ?? null, why: request.why ?? null, run: request.run ?? null, reconfirm: request.reconfirm === true };
    }
    default:
      // start and resume-work: a loop name and nothing else.
      return { ...none, loop: (parsed as { loop: string }).loop, action: kind as DemoAction };
  }
}

/** What a command came to, in the engine's words. */
interface Settled {
  key: string;
  outcome: string;
  why: string;
  recorded: boolean;
}

/** The route's own result for a settled command, read off the facts after it. */
function resultOf(kind: string, issued: IssuedCommand, settled: Settled, facts: DemoProjectFacts, nowMs: number): unknown {
  const { loop } = issued;
  const at = new Date(nowMs).toISOString();
  const worktree = worktreeOf(facts, loop);
  // A refused stale run is answered under the run the request named, as live dispatch does.
  const run = settled.outcome === "needs-reconfirmation" ? issued.run : runOf(facts, loop);
  const recorded = recordedStopOf(facts, loop);
  const started = settled.outcome === "started";
  switch (kind) {
    case "control":
      return {
        loop,
        action: issued.action as ControlResult["action"],
        key: settled.key,
        run,
        issue: issued.issue,
        outcome: settled.outcome as ControlOutcome,
        recorded: settled.recorded,
        why: settled.why,
        at,
        // Only the stop this command recorded: a refused stop or deny must not carry an older one.
        stop:
          (issued.action === "stop" || issued.action === "deny") && recorded !== null && recorded.key === settled.key
            ? { kind: recorded.kind, confirmation: recorded.confirmation }
            : null,
      } satisfies ControlResult;
    case "start":
      return {
        loop,
        action: "start",
        worktree,
        outcome: settled.outcome as StartOutcome | "refused",
        pid: started ? DEMO_PID : null,
        why: settled.why,
        at,
      } satisfies StartResult;
    case "resume-work":
      return {
        loop,
        action: "resume-work",
        worktree,
        outcome: settled.outcome as StartOutcome | "refused",
        pid: started ? DEMO_PID : null,
        why: settled.why,
        at,
        checkout: checkoutOf(facts, loop),
      } satisfies ResumeWorkResult;
    case "restart": {
      // As live restartToApply: a stop still on its way halts the restart
      // `stop-pending`, carrying that stop; the start follows once it lands.
      const pending = settled.outcome === "stop-pending";
      const stop: ControlResult | null =
        pending && recorded !== null && recorded.key === settled.key
          ? {
              loop,
              action: "stop",
              key: settled.key,
              run,
              issue: null,
              outcome: "applied",
              recorded: false,
              why: settled.why,
              at,
              stop: { kind: recorded.kind, confirmation: recorded.confirmation },
            }
          : null;
      return {
        loop,
        action: "restart-to-apply",
        key: settled.key,
        worktree,
        outcome: started ? "started" : "halted",
        halt: pending ? "stop-pending" : started ? null : "stop-refused",
        why: settled.why,
        at,
        stop,
        confirmation: stop === null ? null : (stop.stop?.confirmation ?? null),
        start: started ? { outcome: "started", pid: DEMO_PID, why: settled.why } : null,
        checkout: checkoutOf(facts, loop),
      } satisfies RestartResult;
    }
    default: {
      const interrupted = settled.outcome === "interrupted";
      return {
        loop,
        action: "stop-now",
        key: settled.key,
        worktree,
        run,
        outcome: settled.outcome as StopNowOutcome,
        why: settled.why,
        at,
        target: { pidFile: ".ralph/logs/supervisor.pid", pid: DEMO_PID, group: DEMO_PID },
        checks: interrupted ? INTERRUPT_CHECKS.map((check) => ({ check, ok: true, detail: INTERRUPT_DETAIL[check] })) : [],
        signals: interrupted ? ["SIGTERM"] : [],
        recorded: settled.recorded,
        stop: interrupted ? { kind: "interrupted", confirmation: "confirmed", iteration: recorded?.iteration ?? null, issue: recorded?.issue ?? null } : null,
        audit: ".ralph/logs/stop-now.jsonl",
      } satisfies StopNowResult;
    }
  }
}

/**
 * The control read of the checkout at `worktree`, as the live control adapter
 * reads a worktree's record. A worktree the world does not know reads as
 * unreadable, never as a record.
 */
function readStatusOf(facts: DemoProjectFacts): (worktree: string) => Promise<ControlStatusRead> {
  return async (worktree) => {
    const loop = facts.snapshot.loops.find((entry) => entry.worktree === worktree)?.identity ?? null;
    return (loop === null ? undefined : facts.controls[loop]) ?? { kind: "unreadable", why: `no control record at ${worktree}` };
  };
}

/** One project's switcher health, through the live read with the world as its local snapshot. */
function healthOf(facts: DemoProjectFacts, nowMs: number): Promise<ProjectHealthView> {
  return readProjectHealth({
    project: facts.project.id,
    local: async () => facts.snapshot,
    controlStatus: readStatusOf(facts),
    // The rail's moon: the project's sleep rides along with its health, as live.
    sleep: async () => facts.sleep,
    now: () => nowMs,
  });
}

/**
 * A project not set up yet, as the live read answers a folder without
 * `.ralph/config.json`: `loadProjectConfig`'s missing-file message, which
 * `problemKindOf` reads as not set up, so the rail shows that badge.
 */
function notSetUpHealth(facts: DemoProjectFacts, nowMs: number): Promise<ProjectHealthView> {
  const problem =
    `cannot read ${facts.project.path}/.ralph/config.json (ENOENT); ` + "a project opts in to the harness by committing .ralph/config.json";
  return Promise.resolve(unknownHealth(facts.project.id, new Date(nowMs).toISOString(), problem));
}

/**
 * The facts with the ci-doctor's raw store folded onto the snapshot, as
 * `adapter.ts` puts `readCiHealth`'s answer there: built once per request, so
 * the aggregate, the controls and the health all read the same fold. Folded
 * for every project, as live reads it whether or not a doctor is rostered: a
 * project with no store (`ciStore` null) folds to the empty view, as a
 * missing file does.
 */
function withCiHealth(facts: DemoProjectFacts, nowMs: number): DemoProjectFacts {
  const ciHealth = { readAt: new Date(nowMs).toISOString(), view: foldCiHealth(facts.ciStore, CI_RETRY_PER_DAY_DEFAULT, nowMs, facts.ciWaits), problem: null };
  return { ...facts, snapshot: { ...facts.snapshot, ciHealth } };
}

/**
 * Each loop's read mark (#105) in one project: the furthest `through`, in
 * simulated ms. The furthest, not the newest, because the live `markRead`
 * keeps a standing mark a mark with an earlier `through` would move back.
 */
function readMarksOf(edits: readonly DemoEdit[], project: string): Map<string, number> {
  const marks = new Map<string, number>();
  for (const edit of edits) {
    if (edit.kind !== "mark-read" || edit.project !== project) continue;
    marks.set(edit.loop, Math.max(marks.get(edit.loop) ?? -Infinity, edit.through));
  }
  return marks;
}

/**
 * A simulated instant as the ISO a read at `nowMs` stamps it, rounded UP to
 * the ms: the page sent a stamp `Date` had already truncated, so rounding
 * down could leave the very alert it marked unread on the next read.
 */
const markStampOf = (elapsed: number, nowMs: number, simMs: number): string => new Date(Math.ceil(nowMs - (elapsed - simMs))).toISOString();

/**
 * Each roster loop's raw notification lines through the live feed parser,
 * merged by the live fold. A loop's read mark is handed over as the mark
 * file's text the live adapter reads, stamped at this read (`elapsed` is the
 * world's simulated ms now), so it covers the same alerts at every read.
 */
function notificationsOf(facts: DemoProjectFacts, generatedAt: string, marks: ReadonlyMap<string, number>, elapsed: number, nowMs: number): NotificationsView {
  return mergeFeeds(
    facts.snapshot.roster.map(({ name }) => {
      const through = marks.get(name);
      const readMark =
        through === undefined
          ? ({ state: "missing" } as const)
          : ({ state: "read", text: JSON.stringify({ version: 1, readThrough: markStampOf(elapsed, nowMs, through) }) } as const);
      return notificationFeed(name, { feed: { state: "read", text: facts.notifications[name] ?? "" }, readMark });
    }),
    generatedAt,
  );
}

/** The Sentinel panel as the live `sentinelPanel` answers it: no sentinel in the roster reads as not rostered. */
function sentinelOf(facts: DemoProjectFacts): SentinelPanelView {
  if (facts.sentinel === null) return { rostered: false, rules: null, issues: null, problem: null };
  return { rostered: true, rules: facts.sentinel.rules, issues: facts.sentinel.issues, problem: null };
}

/** The Reviewer panel as the live `reviewerPanel` answers it: no reviewer in the roster reads as not rostered. */
function reviewerOf(facts: DemoProjectFacts): ReviewerPanelView {
  if (facts.reviewer === null) return { rostered: false, rules: null, pulls: null, problem: null };
  return { rostered: true, rules: facts.reviewer.rules, pulls: facts.reviewer.pulls, problem: null };
}

/** What a page laid out beside the clock is built from: the project as its facts describe it, at this instant. */
const pageContextOf = (facts: DemoProjectFacts, nowMs: number): DemoPageContext => ({
  id: facts.project.id,
  path: facts.project.path,
  repo: repoOf(facts),
  baseBranch: facts.setup.baseBranch,
  tracker: facts.snapshot.tracker ?? { kind: "github", prefix: "#", link: null },
  roster: facts.snapshot.roster,
  nowMs,
});

/** No command, signal or repair recorded: the live history view over empty, readable records. */
const NO_RECORDS: RawHistory = {
  commands: { state: "read", files: [] },
  signals: { state: "read", text: "" },
  repairs: { state: "read", text: "" },
};

/** A lineup request refused, in the live lineup server's `{ error, message }` shape. */
class LineupRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly error = "LineupRequestError",
  ) {
    super(message);
  }
}

/** A lineup selector, as the live server's `optionalSelector` reads one: absent, or text. */
function lineupSelector(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new LineupRefusal(400, `'${name}' must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * The asked role, as the live server's `roleSelector` judges its shape; a
 * well-formed role the runtime does not know is the CLI's refusal live, a 400
 * as well.
 */
function lineupRole(value: unknown): LoopRole | undefined {
  const named = lineupSelector(value, "role");
  if (named === undefined) return undefined;
  if (!/^[a-z][a-z-]{0,23}$/.test(named)) throw new LineupRefusal(400, `'role' must be a role name, not '${named}'`);
  if (!(LOOP_ROLES as readonly string[]).includes(named)) throw new LineupRefusal(400, `unknown role '${named}'; one of ${LOOP_ROLES.join(", ")}`);
  return named as LoopRole;
}

/**
 * The asked root, as the live adapter's `resolveRoot` judges it: absent, the
 * demo's one root by its path, or its index `0`. Anything else is the live
 * 400, so a save never lands on a root the live editor would refuse.
 */
function lineupRoot(value: unknown): void {
  const named = lineupSelector(value, "root");
  if (named === undefined || named === "0" || named.replace(/\/+$/, "") === DEMO_LINEUP_ROOT) return;
  throw new LineupRefusal(400, `unknown root '${named}'; configured roots: ${DEMO_LINEUP_ROOT}`);
}

/** A lineup POST's body, as the live server's `parseBody` reads it: JSON, and an object. */
async function lineupBody(request: Request): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    throw new LineupRefusal(400, "could not read the request body");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LineupRefusal(400, "the request body is not valid JSON");
  }
  if (!isObject(parsed)) throw new LineupRefusal(400, "the request body must be a JSON object");
  return parsed;
}

/** Each roster loop's role, keyed by project as `collectProblems` takes it, with the asked loop's role over the roster's. */
const rolesOf = (facts: DemoProjectFacts, loop: string, role: LoopRole): Record<string, Record<string, LoopRole>> => ({
  [facts.project.id]: { ...Object.fromEntries(facts.snapshot.roster.map((entry) => [entry.name, entry.role])), [loop]: role },
});

/**
 * The demo's `models.json` as `project` reads it: the seed with that
 * project's saved views merged in, oldest first, so the newest stands. Other
 * projects' views are left out: a save writes only its own project's key, so
 * they change nothing this project reads or is judged on. A stored view the
 * demo would refuse (a hand-edited store) is skipped, so a read degrades to the
 * lineup before it rather than failing.
 */
function lineupFileOf(edits: readonly DemoEdit[], project: string, roles: Record<string, Record<string, LoopRole>>): JsonObject {
  let file = DEMO_MODELS_JSON;
  for (const edit of edits) {
    if (edit.kind !== "lineup" || edit.project !== project) continue;
    const next = demoMergeProjectView(file, project, edit.view);
    if (demoLineupProblems(next, roles).length === 0) file = next;
  }
  return file;
}

/**
 * A candidate file judged as the live preview judges it (`previewCandidate`):
 * the validator's problems, else the resolver's, which may still refuse.
 */
function judgeLineup(file: JsonObject, project: string, loop: string, role: LoopRole, roles: Record<string, Record<string, LoopRole>>): { problems: string[]; resolved: ResolvedLineup | null } {
  const problems = demoLineupProblems(file, roles);
  if (problems.length > 0) return { problems, resolved: null };
  try {
    return { problems: [], resolved: demoResolveLineup(file, { project, loop, role }) };
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)], resolved: null };
  }
}

export function createDemoRouter(options: DemoRouterOptions): (request: Request) => Promise<Response> {
  const { now, store } = options;
  const warmMs = options.warmMs ?? 0;
  const speed = options.speed ?? DEMO_SPEED;
  const fresh = (): Origin => {
    const origin = now();
    return { seed: options.seed ?? DEMO_SEED, origin, commands: [], edits: [], clock: clockFrom(origin, speed) };
  };

  // In memory, never in the store: a chat ends with the page, as it ends with a live dashboard restart.
  const chat = createDemoChat();

  const loaded = loadOrigin(store, now(), speed);
  let start: Origin = loaded ?? fresh();
  if (loaded === null) saveOrigin(store, start, speed);

  /** Simulated ms at real time `nowMs` on the world's clock: never before the origin, frozen while paused. */
  const simAt = (nowMs: number): number => simOn(start.clock, nowMs);

  /** The world's facts at real time `nowMs`: replayed from the origin, never run backwards; `only` replays one project. */
  const factsAt = (nowMs: number, only?: string): DemoProjectFacts[] =>
    factsOf(advance(createWorld(start.seed, start.commands, start.edits, warmMs), simAt(nowMs)), nowMs, only).map((facts) => withCiHealth(facts, nowMs));

  /**
   * Another tab may have reset the world or sent a command since: the store
   * is the visitor's world, so read it again. A store that holds fewer
   * commands or edits than this tab, or an older clock, is one that could not
   * save them (full or blocked), and the world in memory still stands.
   */
  const reload = (nowMs: number): void => {
    const latest = loadOrigin(store, nowMs, speed);
    // Behind on one log and ahead on none: this tab's unsaved writes still stand.
    // Ahead on either, the store holds another tab's write, and it wins, so two
    // tabs never keep diverging copies (one behind on commands, the other on edits).
    // The clock counts the same way (#100): a stored clock anchored before this
    // tab's last change is one this tab could not save, so a pause in a tab
    // whose storage reads but will not write is not undone by the next poll.
    const behind =
      latest !== null &&
      (latest.commands.length < start.commands.length ||
        latest.edits.length < start.edits.length ||
        latest.clock.anchorReal < start.clock.anchorReal) &&
      latest.commands.length <= start.commands.length &&
      latest.edits.length <= start.edits.length;
    if (latest !== null && (latest.origin !== start.origin || latest.seed !== start.seed || !behind)) {
      start = latest;
    }
  };

  /** Paused, or at the simulated cap: either way the world stands still. */
  const standsStill = (nowMs: number): boolean => start.clock.paused || simAt(nowMs) >= DEMO_MAX_SIM_MS;

  /** The real instant a world standing still stopped at: the pause, or the moment it reached the cap. */
  const stoppedAt = (nowMs: number): number =>
    start.clock.paused ? start.clock.anchorReal : Math.min(nowMs, start.clock.anchorReal + Math.ceil(Math.max(0, DEMO_MAX_SIM_MS - start.clock.anchorSim) / start.clock.speed));

  // A world at the simulated cap stands still, so it reads as paused.
  const clockView = (nowMs: number) => ({ speed: start.clock.speed, paused: standsStill(nowMs), elapsedMs: simAt(nowMs) });

  /**
   * The clock route (#100). A change re-anchors at this instant first, so the
   * world already lived stays as it is and only what comes next runs at the
   * new speed (or not at all, paused). A body that is not exactly a change
   * is refused and the clock left alone.
   */
  const clockRoute = async (request: Request, requestedAt: number): Promise<Response> => {
    if (request.method === "GET") return json(clockView(requestedAt));
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "method not allowed" }), {
        status: 405,
        headers: { "content-type": "application/json; charset=utf-8", allow: "GET, POST" },
      });
    }
    const refuse = (message: string): Response => json({ error: "InvalidClock", message }, 400);
    let body: unknown;
    try {
      body = await readBody(request);
    } catch (error) {
      if (error instanceof ControlRouteError) return refuse(error.message);
      throw error;
    }
    if (!isObject(body)) return refuse("the request body must be a JSON object");
    const extra = Object.keys(body).filter((key) => key !== "speed" && key !== "paused");
    if (extra.length > 0) return refuse(`unknown field '${extra[0]}': send 'speed' and/or 'paused'`);
    const { speed: nextSpeed, paused } = body as { speed?: unknown; paused?: unknown };
    if (nextSpeed === undefined && paused === undefined) return refuse("send 'speed', 'paused', or both");
    if (nextSpeed !== undefined && !isSpeed(nextSpeed)) return refuse(`'speed' must be a whole number from ${DEMO_MIN_SPEED} to ${DEMO_MAX_SPEED}`);
    if (paused !== undefined && typeof paused !== "boolean") return refuse("'paused' must be true or false");
    // Reading the body yielded, and another tab may have saved meanwhile: as
    // commandRow, read the store again so this change lands on its world. And
    // read the clock again: a reset or clock change saved during the wait is
    // anchored after the instant this request began, and judged against that
    // instant it would read as from the future and be overwritten.
    const nowMs = Math.max(requestedAt, now());
    reload(nowMs);
    if (nowMs < start.origin || nowMs - start.origin > DEMO_MAX_AGE_MS) start = fresh();
    const clock: DemoClock = {
      speed: nextSpeed ?? start.clock.speed,
      paused: paused ?? start.clock.paused,
      anchorReal: nowMs,
      anchorSim: simAt(nowMs),
    };
    start = { ...start, clock };
    saveOrigin(store, start, speed);
    return json(clockView(nowMs));
  };

  /** A key no stored command holds: `demo-<origin>-<n>`, n counting the log. */
  const freshKey = (): string => {
    const taken = new Set(start.commands.map((command) => command.key));
    let n = start.commands.length;
    while (taken.has(`demo-${start.origin}-${n}`)) n += 1;
    return `demo-${start.origin}-${n}`;
  };

  /**
   * One control route. The body is judged by the live parser; on the bad day
   * the command joins the log at this instant and is answered from the replay,
   * anywhere else it is refused and nothing is kept.
   */
  const commandRow = async (facts: DemoProjectFacts, kind: string, parse: (body: unknown) => unknown, request: Request, nowMs: number): Promise<Response> => {
    let issued: IssuedCommand;
    try {
      issued = issuedOf(kind, parse(await readBody(request)));
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
    if (!facts.snapshot.roster.some((entry) => entry.name === issued.loop)) return noLoop(issued.loop);
    // Reading the body yielded, and another tab may have saved meanwhile: read
    // the store again, so the read, the key and the append below run as one
    // synchronous step and never write over that tab's command.
    reload(nowMs);
    const key = issued.id ?? freshKey();
    if (facts.project.id !== BAD_DAY_ID) {
      return json(resultOf(kind, issued, { key, outcome: "refused", why: CONTROLS_ELSEWHERE, recorded: false }, facts, nowMs));
    }
    // A re-sent key is a replay, as live dispatch answers it: the first answer
    // stands, nothing is applied twice, and the log does not grow.
    if (start.commands.some((command) => command.key === key)) {
      const first = answerOf(replayBadDay(start.seed, simAt(nowMs), start.commands), key);
      const why = first === null ? "already sent; not applied yet" : first.why;
      const outcome = kind === "control" ? "replayed" : (first?.outcome ?? "refused");
      return json(resultOf(kind, issued, { key, outcome, why, recorded: true }, facts, nowMs));
    }
    // As live dispatch: a command naming a run the loop no longer holds is
    // refused, never redirected, and nothing is sent or logged.
    const observed = runOf(facts, issued.loop);
    if (issued.run !== null && observed !== null && issued.run !== observed && !issued.reconfirm) {
      const why = `issued against run ${issued.run}, which ${observed} replaced — re-issue it against ${observed}, or send it again with "reconfirm": true`;
      return json(resultOf(kind, issued, { key, outcome: "needs-reconfirmation", why, recorded: false }, facts, nowMs));
    }
    if (start.commands.length >= DEMO_MAX_COMMANDS) {
      return json(resultOf(kind, issued, { key, outcome: "refused", why: LOG_FULL, recorded: false }, facts, nowMs));
    }
    // Never before the newest command, so the log stays in the order it was issued.
    const at = Math.max(simAt(nowMs), start.commands.at(-1)?.at ?? 0);
    const { loop, action, issue, scope, phase, why, stopKind } = issued;
    const command: DemoCommand = { at, loop, action, key, issue, scope, phase, why, stopKind };
    start = { ...start, commands: [...start.commands, command] };
    saveOrigin(store, start, speed);
    const answer = answerOf(replayBadDay(start.seed, at, start.commands), key);
    const after = withCiHealth(factsOf(advance(createWorld(start.seed, start.commands, start.edits, warmMs), at), nowMs, BAD_DAY_ID)[0]!, nowMs);
    const settled: Settled =
      answer === null ? { key, outcome: "refused", why: "the demo could not apply the command", recorded: false } : { key, outcome: answer.outcome, why: answer.why, recorded: answer.recorded };
    return json(resultOf(kind, issued, settled, after, nowMs));
  };

  /** The world at simulated ms `simMs`, with every command and edit the log holds. */
  const worldAt = (simMs: number): DemoWorld => advance(createWorld(start.seed, start.commands, start.edits, warmMs), simMs);

  /** When the next edit is stamped: now, never before the newest edit, so the log stays in time order. */
  const editAt = (nowMs: number): number => Math.max(simAt(nowMs), start.edits.at(-1)?.at ?? 0);

  /** One project's facts in `world`, or undefined for an id it does not hold. */
  const projectIn = (world: DemoWorld, id: string, nowMs: number): DemoProjectFacts | undefined => {
    const facts = factsOf(world, nowMs, id)[0];
    return facts === undefined ? undefined : withCiHealth(facts, nowMs);
  };

  const appendEdit = (edit: DemoEdit): void => {
    start = { ...start, edits: [...start.edits, edit] };
    saveOrigin(store, start, speed);
  };

  const replaceEdit = (index: number, edit: DemoEdit): void => {
    start = { ...start, edits: start.edits.map((entry, at) => (at === index ? edit : entry)) };
    saveOrigin(store, start, speed);
  };

  /** The project's notification feeds at `nowMs`, each loop's read mark folded in. */
  const feedsOf = (facts: DemoProjectFacts, generatedAt: string, nowMs: number): NotificationsView =>
    notificationsOf(facts, generatedAt, readMarksOf(start.edits, facts.project.id), simAt(nowMs), nowMs);

  /**
   * The feed reads this router served, per project, newest last: the real
   * instant of each and the world's simulated ms then (#100). A stamp is
   * `real - (sim - alert)`, so with the read the page took it from, a Mark
   * read inverts back onto the alert it names exactly, however long the page
   * waited and whatever the clock did. The router runs in the visitor's tab,
   * so the page that clicks is the page these reads went to.
   */
  const feedReads = new Map<string, { real: number; sim: number }[]>();
  const FEED_READS_KEPT = 8;

  /** `feedsOf` for a page: the read is remembered for `servedMark`. */
  const servedFeeds = (facts: DemoProjectFacts, generatedAt: string, nowMs: number): NotificationsView => {
    const reads = (feedReads.get(facts.project.id) ?? []).filter((read) => read.real !== nowMs);
    feedReads.set(facts.project.id, [...reads, { real: nowMs, sim: simAt(nowMs) }].slice(-FEED_READS_KEPT));
    return feedsOf(facts, generatedAt, nowMs);
  };

  /**
   * The alert a page's `through` names, by the feed read it came from: the
   * newest served read under which the stamp lands on one of the loop's alerts
   * (stamps are ms, so a ms of slack), or null when none does (a page this
   * router never served, a stamp no alert carries).
   */
  const servedMark = (facts: DemoProjectFacts, loop: string, nowMs: number, throughMs: number): number | null => {
    const feed = feedsOf(facts, new Date(nowMs).toISOString(), nowMs).loops.find((entry) => entry.loop === loop);
    const alerts = (feed?.notifications ?? []).map((alert) => simAt(nowMs) - (nowMs - Date.parse(alert.at)));
    for (const read of [...(feedReads.get(facts.project.id) ?? [])].reverse()) {
      const named = read.sim - (read.real - throughMs);
      const hit = alerts.find((simMs) => Math.abs(simMs - named) <= 1);
      if (hit !== undefined) return hit;
    }
    return null;
  };

  /**
   * The simulated instant a paused page's `through` names (#100): the loop's
   * oldest alert at or after the stamp read back as if the page had read it
   * at this click, its earliest possible reading. Stamps are ms, so a ms of
   * slack. No such alert (a stamp from before the pause, or none) maps back
   * from the pause instant, the latest possible reading, as before.
   */
  const pausedMark = (facts: DemoProjectFacts, loop: string, elapsed: number, nowMs: number, throughMs: number): number => {
    const latest = elapsed - Math.max(0, stoppedAt(nowMs) - throughMs);
    const earliest = elapsed - (nowMs - throughMs);
    const feed = feedsOf(facts, new Date(nowMs).toISOString(), nowMs).loops.find((entry) => entry.loop === loop);
    const named = (feed?.notifications ?? [])
      .map((alert) => elapsed - (nowMs - Date.parse(alert.at)))
      .filter((simMs) => simMs >= earliest - 1 && simMs <= latest + 1);
    return named.length === 0 ? latest : Math.min(...named);
  };

  /**
   * `POST /api/notifications/read` (#105): the body judged by the live parser,
   * the loop looked up on the roster as the live `targetFor` does, then the
   * mark kept as an edit, so it survives a reload and Reset clears it. As the
   * live `markRead`, a mark at or behind the standing one keeps the standing
   * one and records nothing new.
   */
  const markReadRow = async (facts: DemoProjectFacts, request: Request, nowMs: number): Promise<Response> => {
    let loop: string;
    let through: string;
    try {
      ({ loop, through } = parseMarkRead(await readBody(request)));
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
    if (!facts.snapshot.roster.some((entry) => entry.name === loop)) {
      return json({ error: "UnknownLoop", message: `no loop '${loop}' in the roster` }, 404);
    }
    reload(nowMs);
    const id = facts.project.id;
    const elapsed = simAt(nowMs);
    // Back onto the world's clock, the inverse of the stamp the page read the alert at.
    // Inverted at the click, not at the page's last read, which the demo cannot
    // know: at speed N the mark lands (N-1)x the click's delay past the alert
    // the page sent, so an alert raised in that gap may read as read. Known,
    // and small at the feed's poll interval.
    // Paused (#100), every read stamps the same alert later by the real time
    // since the pause, so the stamp alone cannot say when the page read it:
    // anywhere from the pause to this click. Subtracting the click's whole
    // delay puts the mark at or before the alert it names; mapping back from
    // the pause puts it at or after, over newer alerts too. No alert arrives
    // while paused, so the alert named is the loop's first at or after the
    // earlier bound, and the mark lands on it exactly.
    const throughMs = Date.parse(through);
    // The read the page took the stamp from settles it exactly (`servedMark`);
    // the bounds above are for a stamp this router did not serve.
    const simThrough =
      servedMark(facts, loop, nowMs, throughMs) ?? (standsStill(nowMs) ? pausedMark(facts, loop, elapsed, nowMs, throughMs) : elapsed - (nowMs - throughMs));
    const standing = readMarksOf(start.edits, id).get(loop);
    if (standing !== undefined && standing >= simThrough) {
      return json({ loop, readThrough: markStampOf(elapsed, nowMs, standing), recorded: true, why: null } satisfies MarkReadResult);
    }
    // Only the furthest mark is ever read (`readMarksOf`), so a loop keeps one
    // entry, moved forward in its slot: the feed's Mark read sends one request
    // per loop, and appending each would fill the log every other write shares.
    // In its slot, not re-appended, so the log stays in time order and an
    // add-agent edit keeps the index its roster PR is numbered from.
    const slot = start.edits.findIndex((edit) => edit.kind === "mark-read" && edit.project === id && edit.loop === loop);
    if (slot >= 0) {
      replaceEdit(slot, { kind: "mark-read", at: start.edits[slot]!.at, project: id, loop, through: simThrough });
      return json({ loop, readThrough: through, recorded: true, why: null } satisfies MarkReadResult);
    }
    if (start.edits.length >= DEMO_MAX_EDITS) return json({ loop, readThrough: through, recorded: false, why: EDITS_FULL } satisfies MarkReadResult);
    appendEdit({ kind: "mark-read", at: editAt(nowMs), project: id, loop, through: simThrough });
    return json({ loop, readThrough: through, recorded: true, why: null } satisfies MarkReadResult);
  };

  /**
   * The lineup editor's loop (#105): the one asked for, else `ralph` as the
   * live adapter's `resolveLoop` defaults, and the role it is edited as. A
   * loop not on the roster is a 404. The role the request names wins, as the
   * live adapter's `roleOf` lets the caller's role win; absent, the roster's.
   */
  const lineupLoopOf = (facts: DemoProjectFacts, asked: string | undefined, askedRole: LoopRole | undefined): { loop: string; role: LoopRole } => {
    const loop = asked ?? "ralph";
    const entry = facts.snapshot.roster.find((candidate) => candidate.name === loop);
    if (entry === undefined) throw new LineupRefusal(404, `no loop '${loop}' in the roster`);
    return { loop, role: askedRole ?? entry.role };
  };

  /**
   * `GET /api/lineup` (#105): the project's view of the demo's models.json and
   * the loop's resolved lineup, as `LineupRead`. As the live read, a role the
   * file cannot resolve under falls back to the role-less resolution.
   */
  const lineupReadRow = (facts: DemoProjectFacts, search: URLSearchParams): Response => {
    lineupRoot(search.get("root"));
    const asked = lineupSelector(search.get("loop"), "loop");
    const { loop, role } = lineupLoopOf(facts, asked, lineupRole(search.get("role")));
    const project = facts.project.id;
    const file = lineupFileOf(start.edits, project, rolesOf(facts, loop, role));
    let resolved: ResolvedLineup;
    try {
      resolved = demoResolveLineup(file, { project, loop, role });
    } catch {
      resolved = demoResolveLineup(file, { project, loop });
    }
    return json({
      root: DEMO_LINEUP_ROOT,
      project,
      loop,
      config: demoProjectView(file, project),
      resolved,
      schema: LINEUP_SCHEMAS[resolved.role as LoopRole] ?? LINEUP_SCHEMAS.coder,
      shadows: [],
    } satisfies LineupRead);
  };

  /**
   * `POST /api/lineup/preview` and `POST /api/lineup/save` (#105): the body
   * read as the live server reads it, the view merged into the file as it
   * stands and judged as the live preview judges it. A valid save is kept as
   * a `lineup` edit, so it survives a reload and Reset clears it; a refused
   * one is the live 400 and nothing is kept.
   */
  const lineupWriteRow = async (facts: DemoProjectFacts, save: boolean, request: Request, nowMs: number): Promise<Response> => {
    const body = await lineupBody(request);
    lineupRoot(body.root);
    const asked = lineupSelector(body.loop, "loop");
    const askedRole = lineupRole(body.role);
    if (!isObject(body.config)) throw new LineupRefusal(400, "'config' must be a JSON object");
    const view = body.config;
    const { loop, role } = lineupLoopOf(facts, asked, askedRole);
    // Reading the body yielded: judge against the store as it stands now, as `markReadRow` does.
    reload(nowMs);
    const project = facts.project.id;
    const roles = rolesOf(facts, loop, role);
    const file = demoMergeProjectView(lineupFileOf(start.edits, project, roles), project, view);
    const { problems, resolved } = judgeLineup(file, project, loop, role, roles);
    const valid = problems.length === 0;
    if (!save) {
      const schema = LINEUP_SCHEMAS[(resolved?.role as LoopRole | undefined) ?? role] ?? LINEUP_SCHEMAS.coder;
      return json({
        root: DEMO_LINEUP_ROOT,
        project,
        loop,
        valid,
        problems,
        issues: valid ? [] : demoLineupIssues(problems, schema.stages, { reads: demoReadsBlock(file, project, loop, role) }),
        resolved,
        schema,
        shadows: [],
      } satisfies LineupPreview);
    }
    const saved: LineupSave = { root: DEMO_LINEUP_ROOT, project, loop, valid, problems };
    if (!valid) return json({ error: "LineupInvalid", message: "the resolver refused the lineup", ...saved }, 400);
    // A save replaces the project's newest saved view in its slot when the file
    // reads the same either way, so re-saving does not fill the log every other
    // write shares. Only then: a view merges into the file before it
    // (`demoMergeProjectView` keeps `default` by presence), so dropping an
    // older one can change what a newer one means.
    const newest = start.edits.reduce((found, edit, at) => (edit.kind === "lineup" && edit.project === project ? at : found), -1);
    if (newest >= 0) {
      const candidate = start.edits.map((edit, at): DemoEdit => (at === newest ? { kind: "lineup", at: edit.at, project, view } : edit));
      if (JSON.stringify(lineupFileOf(candidate, project, roles)) === JSON.stringify(file)) {
        replaceEdit(newest, candidate[newest]!);
        return json(saved);
      }
    }
    if (start.edits.length >= DEMO_MAX_EDITS) throw new LineupRefusal(409, EDITS_FULL, "DemoLogFull");
    appendEdit({ kind: "lineup", at: editAt(nowMs), project, view });
    return json(saved);
  };

  /** The lineup rows the demo answers; a refusal in the live lineup server's shape. */
  const lineupRow = async (facts: DemoProjectFacts, key: string, request: Request, nowMs: number): Promise<Response> => {
    try {
      if (key === "GET /api/lineup") return lineupReadRow(facts, new URL(request.url).searchParams);
      // `?refresh` asks the live server to re-ask each harness; the demo's catalogue is fixed, so it is ignored.
      if (key === "GET /api/lineup/catalog") return json(demoLineupCatalog(nowMs) satisfies HarnessCatalogView);
      if (key === "GET /api/lineup/updates") return json(demoModelUpdates(DEMO_LINEUP_ROOT, facts.project.id) satisfies ModelUpdatesView);
      return await lineupWriteRow(facts, key === "POST /api/lineup/save", request, nowMs);
    } catch (error) {
      if (error instanceof LineupRefusal) return json({ error: error.error, message: error.message }, error.status);
      throw error;
    }
  };

  /** The project's pending agents now, each named with the add edit that made it pending. */
  const pendingOf = (id: string, nowMs: number): PendingAgentView[] =>
    pendingAgentsOf(worldAt(simAt(nowMs)), id).map((name) =>
      pendingViewOf(id, name, lastAddOf(start.edits, id, name)),
    );

  const unknownProject = (id: string): Response => json({ error: "UnknownProject", message: `no project '${id}' in the demo` }, 404);

  /**
   * `POST /api/agents`: the body judged by the live parser, then — read
   * against the store as it stands, as `commandRow` does — a coder joins a
   * crew project's roster, its roster PR reported merged.
   */
  const addAgentRow = async (id: string, request: Request, nowMs: number): Promise<Response> => {
    let name: string;
    let role: string;
    try {
      const parsed = parseAgentName(await readBody(request));
      name = parsed.name;
      role = optionalText(parsed.body, "role") ?? "coder";
      if (!(LOOP_ROLES as readonly string[]).includes(role)) throw invalid(`'role' must be one of ${LOOP_ROLES.join(", ")}; got '${role}'`);
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
    reload(nowMs);
    const at = editAt(nowMs);
    const world = worldAt(at);
    const facts = projectIn(world, id, nowMs);
    if (facts === undefined) return unknownProject(id);
    const refuse = (why: string): Response =>
      json({ name, worktree: demoWorktree(id, name), outcome: "refused", status: null, pr: null, labels: null, setup: null, why } satisfies AddAgentResult);
    if (facts.setup.status !== "ready") return refuse(SET_UP_FIRST);
    if (!rosterEditable(world, id)) return refuse(CREW_FIXED);
    if (role !== "coder") return refuse(CODERS_ONLY);
    if (facts.snapshot.roster.some((entry) => entry.name === name)) return refuse(`'${name}' is already on ${id}'s roster`);
    if (pendingAgentsOf(world, id).includes(name)) return refuse(`'${name}' is already added to ${id} and waits for Start`);
    // Every poll replays the project, at a cost that grows with its coders: keep a project's crew a size a browser replays quickly.
    const coders = facts.snapshot.roster.filter((entry) => entry.role === "coder").length + pendingAgentsOf(world, id).length;
    if (coders >= DEMO_MAX_CODERS) return refuse(`${id} has ${DEMO_MAX_CODERS} coders already, the most a demo project takes; remove one first`);
    if (start.edits.length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
    appendEdit({ kind: "add-agent", at, project: id, name });
    const after = projectIn(worldAt(at), id, nowMs) ?? facts;
    return json({
      name,
      worktree: worktreeOf(after, name) || demoWorktree(id, name),
      outcome: "added",
      status: "ready",
      pr: addRosterPrOf(id, name, start.edits.length - 1),
      labels: null,
      setup: null,
      why: `${name} is added to ${id}; in the demo its roster PR merges at once, and it claims work once you start it`,
    } satisfies AddAgentResult);
  };

  /** `POST /api/agents/delete`: a coder leaves a crew project's roster, and the ticket it held goes back to the backlog. */
  const deleteAgentRow = async (id: string, request: Request, nowMs: number): Promise<Response> => {
    let name: string;
    try {
      const { body, name: parsed } = parseAgentName(await readBody(request));
      name = parsed;
      if (body.confirm !== true) {
        throw new ControlRouteError(
          400,
          "ConfirmationRequired",
          `deleting an agent's worktree removes its checkout and opens a PR taking it out of the roster: send it with "confirm": true`,
        );
      }
      if ("deleteLabels" in body && typeof body.deleteLabels !== "boolean") throw invalid("'deleteLabels' must be true or false");
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
    reload(nowMs);
    const at = editAt(nowMs);
    const world = worldAt(at);
    const facts = projectIn(world, id, nowMs);
    if (facts === undefined) return unknownProject(id);
    const entry = facts.snapshot.roster.find((loop) => loop.name === name);
    const refuse = (why: string): Response =>
      json({ name, worktree: null, outcome: "refused", pr: null, closedPr: null, branchLeft: null, deletedLabels: [], why } satisfies DeleteAgentResult);
    if (facts.setup.status !== "ready") return refuse(SET_UP_FIRST);
    if (!rosterEditable(world, id)) return refuse(CREW_FIXED);
    if (entry === undefined && pendingAgentsOf(world, id).includes(name)) {
      if (start.edits.length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
      appendEdit({ kind: "remove-agent", at, project: id, name });
      return json({
        name,
        worktree: demoWorktree(id, name),
        outcome: "deleted",
        pr: rosterPrOf(id, `ralph-roster/remove-${name}`, 900 + start.edits.length),
        closedPr: null,
        branchLeft: false,
        deletedLabels: [],
        why: `${name} was never started; in the demo its worktree is gone and its roster PR taking it out merges at once`,
      } satisfies DeleteAgentResult);
    }
    if (entry === undefined) return refuse(`no agent '${name}' on ${id}'s roster`);
    if (entry.role !== "coder") return refuse(`${name} is the project's ${entry.role}: the demo removes coder agents only.`);
    if (start.edits.length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
    const worktree = worktreeOf(facts, name) || demoWorktree(id, name);
    appendEdit({ kind: "remove-agent", at, project: id, name });
    return json({
      name,
      worktree,
      outcome: "deleted",
      pr: rosterPrOf(id, `ralph-roster/remove-${name}`, 900 + start.edits.length),
      closedPr: null,
      branchLeft: false,
      deletedLabels: [],
      why: `${name} left ${id}'s roster; in the demo its roster PR merges at once, and the ticket it held is back on the backlog`,
    } satisfies DeleteAgentResult);
  };

  /**
   * `GET /api/agents/preflight?name=`: a pending or rostered agent's verdict,
   * a pass; any other name answers the live 404.
   */
  const preflightRow = (id: string, request: Request, nowMs: number): Response => {
    const name = new URL(request.url).searchParams.get("name");
    try {
      if (name === null || name === "") throw invalid("'name' is required: name the agent");
      if (!LOOP_NAME_SHAPE.test(name)) throw invalid(`'name' must be one lowercase word (a-z, then a-z or 0-9); got '${name}'`);
      const world = worldAt(simAt(nowMs));
      const facts = projectIn(world, id, nowMs);
      const known = facts !== undefined && (facts.snapshot.roster.some((entry) => entry.name === name) || pendingAgentsOf(world, id).includes(name));
      if (!known) {
        throw new ControlRouteError(404, "UnknownAgent", `no new agent '${name}' in ${id}; a roster loop's preflight runs from its own page`);
      }
      return json({ name, item: passing("preflight") } satisfies AgentPreflightView);
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
  };

  /**
   * `POST /api/agents/start`: a pending agent joins the roster at this
   * instant, from when it claims work; one already on it is `already-running`.
   */
  const startAgentRow = async (id: string, request: Request, nowMs: number): Promise<Response> => {
    let name: string;
    try {
      name = parseAgentName(await readBody(request)).name;
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
    reload(nowMs);
    const at = editAt(nowMs);
    const world = worldAt(at);
    const facts = projectIn(world, id, nowMs);
    if (facts === undefined) return unknownProject(id);
    const answer = (outcome: StartResult["outcome"], why: string, pid: number | null = null): Response =>
      json({
        loop: name,
        action: "start",
        worktree: worktreeOf(facts, name) || demoWorktree(id, name),
        outcome,
        pid,
        why,
        at: new Date(nowMs).toISOString(),
      } satisfies StartResult);
    if (facts.setup.status !== "ready") return answer("refused", SET_UP_FIRST);
    if (!rosterEditable(world, id)) return answer("refused", CREW_FIXED);
    if (facts.snapshot.roster.some((entry) => entry.name === name)) return answer("already-running", `${name} is already on ${id}'s roster and running`);
    if (!pendingAgentsOf(world, id).includes(name)) return answer("refused", `no new agent '${name}' in ${id}: add it first`);
    if (start.edits.length >= DEMO_MAX_EDITS) return answer("refused", EDITS_FULL);
    appendEdit({ kind: "start-agent", at, project: id, name });
    return answer("started", `${name} is on ${id}'s roster and starts claiming work`, DEMO_PID);
  };

  /** `POST /api/setup`: a project needing setup is set up, its setup PR reported merged, and its loops start. */
  const submitSetupRow = async (id: string, body: Record<string, unknown>, nowMs: number): Promise<Response> => {
    const validation = validationOf(body.config);
    if (!validation.valid) throw new Refusal(422, "InvalidConfig", "the config is invalid", validation.problems);
    const config = body.config as Record<string, unknown>;
    if (Array.isArray(config.requiredChecks) && config.requiredChecks.length === 0 && body.acknowledgeNoRequiredChecks !== true) {
      throw new Refusal(
        422,
        "NoRequiredChecks",
        "'requiredChecks' is empty, so loops would merge without waiting for CI; name the checks, or acknowledge merging without them",
      );
    }
    reload(nowMs);
    const at = editAt(nowMs);
    const facts = projectIn(worldAt(at), id, nowMs);
    if (facts === undefined) return unknownProject(id);
    if (facts.setup.status !== "needs-setup") {
      throw new Refusal(
        409,
        "NotNeedingSetup",
        facts.setup.status === "ready" ? `${id} is already set up on ${facts.setup.baseBranch}` : `${id} already has a setup PR open: ${facts.setup.pr?.url ?? ""}`,
      );
    }
    if (start.edits.length >= DEMO_MAX_EDITS) throw new Refusal(409, "DemoLogFull", EDITS_FULL);
    appendEdit({ kind: "setup", at, project: id });
    const fileOf = (key: string, fallback: string): string => (typeof config[key] === "string" && config[key] !== "" ? (config[key] as string) : fallback);
    return json({
      project: id,
      branch: SETUP_BRANCH,
      files: [".ralph/config.json", fileOf("promptFragment", ".ralph/prompt.md"), fileOf("coderFragment", ".ralph/coder.md"), fileOf("plan", ".ralph/plan.md")],
      pr: { url: demoPrUrl(id, 900 + start.edits.length) },
    } satisfies SetupSubmitResult);
  };

  /** A project-scoped row the live server answers locally: the roster edits and the setup form. */
  const editRow = async (facts: DemoProjectFacts, row: RouteRow, request: Request, nowMs: number): Promise<Response> => {
    const id = facts.project.id;
    const key = `${row.method} ${row.path}`;
    if (key === "POST /api/agents") return addAgentRow(id, request, nowMs);
    if (key === "POST /api/agents/delete") return deleteAgentRow(id, request, nowMs);
    if (key === "GET /api/agents/preflight") return preflightRow(id, request, nowMs);
    try {
      switch (key) {
        case "GET /api/setup/defaults":
          return json(setupDefaultsOf(facts));
        case "POST /api/setup/validate":
          return json(validationOf((await onboardingBody(request)).config));
        case "POST /api/setup/tracker/test":
          return json(trackerReportOf(trackerKindOf(await onboardingBody(request))));
        case "POST /api/setup/tracker/save":
          // Checked as the live save checks it; the demo keeps no credential.
          trackerKindOf(await onboardingBody(request));
          return json({ saved: true } satisfies TrackerSaveResult);
        case "POST /api/setup/tracker/remove":
          // The demo keeps no credential, so there is never one to remove.
          return json({ removed: false } satisfies TrackerRemoveResult);
        case "POST /api/setup/secrets/test": {
          const body = await onboardingBody(request);
          if (body.runner === "1password") {
            return json({
              ok: true,
              runner: "1password",
              account: "operator@example.org · example.1password.com",
              vaults: [
                { id: "dmo4vault0000000000000001", name: id },
                { id: "dmo4vault0000000000000002", name: "Shared" },
                { id: "dmo4vault0000000000000003", name: "Acme (prod)" },
              ],
            } satisfies SecretsConnectReport);
          }
          if (body.runner !== "doppler") throw new Refusal(422, "InvalidSecrets", "the secrets runner to connect must be doppler or 1password");
          const project = typeof body.project === "string" && body.project.trim() !== "" ? body.project.trim() : null;
          return json({
            ok: true,
            runner: "doppler",
            workplace: "example-org",
            projects: [id, "shared"],
            ...(project === null ? {} : { configs: ["dev", "stg", "prd"] }),
          } satisfies SecretsConnectReport);
        }
        case "POST /api/setup":
          return await submitSetupRow(id, await onboardingBody(request), nowMs);
      }
    } catch (error) {
      if (error instanceof Refusal) return refusalOf(error);
      throw error;
    }
    return notInDemo(row);
  };

  /** `POST /api/projects`: the folder or repository registered as a project that needs setup. */
  const addProjectRow = async (request: Request, nowMs: number): Promise<Response> => {
    const body = await onboardingBody(request);
    let path: string;
    let repo: string | null = null;
    if (body.source === "local") {
      const typed = expandDemoHome(requiredText(body, "path"));
      if (!typed.startsWith("/")) throw new Refusal(422, "RelativePath", `a project path must be absolute; got '${typed}'`);
      path = trimmedPath(typed);
    } else if (body.source === "github") {
      repo = requiredText(body, "repo");
      const parent = body.parent === undefined || body.parent === null ? DEMO_HOME : expandDemoHome(requiredText(body, "parent"));
      if (!GITHUB_REPO.test(repo)) throw new Refusal(422, "InvalidRepo", `'${repo}' is not 'owner/name'`);
      if (!parent.startsWith("/")) throw new Refusal(422, "RelativePath", `the folder to clone into must be absolute; got '${parent}'`);
      path = `${trimmedPath(parent) === "/" ? "" : trimmedPath(parent)}/${repo.split("/")[1]!}`;
    } else {
      throw new Refusal(400, "InvalidRequest", "'source' must be 'local' or 'github'");
    }
    const id = projectIdOfPath(path);
    reload(nowMs);
    const at = editAt(nowMs);
    const world = worldAt(at);
    if (projectIdsOf(world).includes(id)) {
      const taken = projectIn(world, id, nowMs)?.project.path ?? path;
      throw new Refusal(409, "AlreadyRegistered", `project '${id}' at ${taken} is already registered`);
    }
    if (projectIdsOf(world).length - DEMO_PROJECT_IDS.length >= DEMO_MAX_ADDED_PROJECTS) {
      throw new Refusal(409, "DemoProjectsFull", `this demo has ${DEMO_MAX_ADDED_PROJECTS} added projects already, the most it takes`);
    }
    if (start.edits.length >= DEMO_MAX_EDITS) throw new Refusal(409, "DemoLogFull", EDITS_FULL);
    appendEdit({ kind: "add-project", at, project: id, path, repo });
    const after = projectIn(worldAt(at), id, nowMs);
    if (after === undefined) throw new Refusal(409, "AlreadyRegistered", `project '${id}' could not be added`);
    return json({ project: after.project, status: after.setup.status } satisfies AddProjectResult, 201);
  };

  /** A global row the live server answers locally: Add project and what its dialog offers. */
  const globalEditRow = async (all: DemoProjectFacts[], row: RouteRow, request: Request, nowMs: number): Promise<Response> => {
    try {
      switch (`${row.method} ${row.path}`) {
        case "POST /api/projects":
          return await addProjectRow(request, nowMs);
        case "GET /api/projects/sources": {
          const registered = all.map((facts) => ({ path: facts.project.path, registered: facts.project.id }));
          const free = UNREGISTERED_CHECKOUTS.filter((path) => !registered.some((entry) => entry.path === path)).map((path) => ({ path, registered: null }));
          return json({ home: DEMO_HOME, cloneParent: DEMO_HOME, checkouts: [...registered, ...free] } satisfies ProjectSourcesView);
        }
        case "GET /api/github/repos":
          return json({
            repos: [
              { nameWithOwner: "example-org/acme-blog", description: "The company blog", isPrivate: false },
              { nameWithOwner: "example-org/acme-api", description: "Public API for partners", isPrivate: true },
              { nameWithOwner: "example-org/acme-mobile", description: null, isPrivate: true },
            ],
          } satisfies GithubReposView);
        case "POST /api/projects/pick-folder":
          // A browser has no native folder dialog to open: as if it closed without a choice.
          return json({ path: null } satisfies FolderPickResult);
        case "GET /api/automations":
          // Fixed facts beside the clock: the demo runs no timer, and its writes are refused.
          return json(demoAutomations(all.map((facts) => facts.project.id), nowMs));
      }
    } catch (error) {
      if (error instanceof Refusal) return refusalOf(error);
      throw error;
    }
    return notInDemo(row);
  };

  /** One project-scoped row, answered from that project's facts. */
  const projectRow = async (facts: DemoProjectFacts, row: RouteRow, match: RouteMatch, request: Request, nowMs: number): Promise<Response> => {
    if (row.kind === "command" && row.command === "agent-start") return startAgentRow(facts.project.id, request, nowMs);
    if (row.kind === "command" && row.command === "mark-read") return markReadRow(facts, request, nowMs);
    if (row.kind === "command") return commandRow(facts, row.command, row.parse, request, nowMs);
    if (PROJECT_EDIT_ROWS.has(`${row.method} ${row.path}`)) return editRow(facts, row, request, nowMs);
    if (LINEUP_ROWS.has(`${row.method} ${row.path}`)) return lineupRow(facts, `${row.method} ${row.path}`, request, nowMs);
    if (CHAT_ROWS.has(row.path)) return chat(facts, row.path as DemoChatPath, match.params.id, request, nowMs);
    const search = new URL(request.url).searchParams;
    const generatedAt = new Date(nowMs).toISOString();
    const dashboard = aggregateDashboard(facts.snapshot, { nowMs });
    const loop = loopOf(row, match.params, search);
    const inRoster = facts.snapshot.roster.some((entry) => entry.name === loop);
    switch (row.path) {
      case "/api/dashboard":
        return json(dashboard);
      case "/api/controls": {
        const loops = await composeControlViews(facts.snapshot, readStatusOf(facts), { nowMs });
        return json({ loops } satisfies ControlsView);
      }
      case "/api/loops/<loop>/control": {
        const view = await composeControlView(facts.snapshot, loop, readStatusOf(facts), { nowMs });
        return view === null ? noLoop(loop) : json(view);
      }
      case "/api/loops/<loop>/history":
        return inRoster ? json(historyView(loop, facts.history?.[loop] ?? NO_RECORDS, generatedAt)) : noLoop(loop);
      case "/api/loops/<loop>/checkout":
        // The live route's shape: the page reads `checkout` off the answer.
        return inRoster ? json({ loop, checkout: checkoutOf(facts, loop) }) : noLoop(loop);
      case "/api/notifications":
        return json(servedFeeds(facts, generatedAt, nowMs));
      case "/api/setup":
        return json(facts.setup satisfies ProjectSetupView);
      case "/api/agents":
        // The roster as the world holds it, and the agents added but not yet started.
        return json({
          project: facts.project.id,
          baseBranch: facts.setup.baseBranch,
          pending: pendingOf(facts.project.id, nowMs),
          roster: facts.snapshot.roster.map(({ name, role }) => ({ name, role })),
          problem: null,
        } satisfies AgentsView);
      case "/api/sleep":
        return json(facts.sleep satisfies ProjectSleepView);
      case "/api/sentinel":
        return json(sentinelOf(facts));
      case "/api/reviewer":
        return json(reviewerOf(facts));
      case "/api/connectors":
        return json(demoConnectors(pageContextOf(facts, nowMs)));
    }
    if (row.kind === "derived") {
      // As the live server: a derived row is its projection over its source snapshot.
      const source = row.source === "dashboard" ? dashboard : row.source === "notifications" ? servedFeeds(facts, generatedAt, nowMs) : null;
      if (source === null) return notInDemo(row);
      const projected = PROJECTIONS[row.projection](source, { loop, search });
      if (projected.found) return json(projected.body);
      return json({ error: projected.why ?? `no loop '${loop}'` }, 404);
    }
    return notInDemo(row);
  };

  /** One global row: the project list and the switcher's health. */
  const globalRow = async (all: DemoProjectFacts[], row: RouteRow, request: Request, nowMs: number): Promise<Response> => {
    if (row.kind === "local-only") return globalEditRow(all, row, request, nowMs);
    const search = new URL(request.url).searchParams;
    if (row.path === "/api/projects") return json({ projects: all.map((facts) => facts.project) } satisfies ProjectsView);
    // The demo's host has no settings file: its times follow the visitor's browser.
    if (row.path === "/api/host-settings") return json({ version: 1, timeZone: null } satisfies HostSettingsView);
    if (row.kind === "derived" && row.path === "/api/projects/health") {
      const full: ProjectsHealthView = {
        selected: null,
        projects: await Promise.all(all.map((facts) => (facts.setup.status === "ready" ? healthOf(facts, nowMs) : notSetUpHealth(facts, nowMs)))),
      };
      const projected = PROJECTIONS[row.projection](full, { loop: "", search });
      return projected.found ? json(projected.body) : notFound();
    }
    return notInDemo(row);
  };

  /** The row for this method, the live 405 when the path has others, or the refusal. */
  const pick = (request: Request, match: RouteMatch): RouteRow | Response => {
    const row = match.rows.find((entry) => entry.method === request.method);
    if (row === undefined) {
      return new Response(JSON.stringify({ error: "method not allowed" }), {
        status: 405,
        headers: { "content-type": "application/json; charset=utf-8", allow: match.rows.map((entry) => entry.method).join(", ") },
      });
    }
    // Only a row the mapping answers (a handler, or FALL_THROUGH to the code
    // above) goes on; a refusal, or an entry missing at runtime, is the 501.
    const decision = decisionOf(row);
    return decision === FALL_THROUGH || typeof decision === "function" ? row : notInDemo(row);
  };

  /**
   * The row's handler, when its decision is one, called with the context the
   * router fills; null when the row falls through. `facts` is the project the
   * request is scoped to, null on a global row.
   */
  const handled = async (facts: DemoProjectFacts | null, row: RouteRow, match: RouteMatch, request: Request, nowMs: number): Promise<Response | null> => {
    const decision = decisionOf(row);
    if (typeof decision !== "function") return null;
    const search = new URL(request.url).searchParams;
    const project = (): DemoProjectFacts => {
      if (facts === null) throw new Error(`${row.method} ${row.path} is a global row: it has no project`);
      return facts;
    };
    const context: DemoContext = {
      request,
      nowMs,
      project,
      projectIds: () => projectIdsOf(worldAt(simAt(nowMs))),
      // The clock read when asked, not the request's: as the pages read it before they were handlers.
      page: () => pageContextOf(project(), now()),
    };
    try {
      return responseOf(await decision({ row, params: match.params, loop: loopOf(row, match.params, search), search, context }));
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      throw error;
    }
  };

  const answerProject = async (facts: DemoProjectFacts, row: RouteRow, match: RouteMatch, request: Request, nowMs: number): Promise<Response> =>
    (await handled(facts, row, match, request, nowMs)) ?? projectRow(facts, row, match, request, nowMs);

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { pathname } = url;
    // One clock read per request, so every view in one answer describes the same instant.
    const nowMs = now();
    reload(nowMs);

    if (pathname === DEMO_RESET_PATH && request.method === "POST") {
      clearStore(store);
      start = fresh();
      saveOrigin(store, start, speed);
      return json({ ok: true });
    }

    // A tab left open past the age cap (or a clock set back) starts afresh, as a
    // visit would.
    if (nowMs < start.origin || nowMs - start.origin > DEMO_MAX_AGE_MS) {
      start = fresh();
      saveOrigin(store, start, speed);
    }

    if (pathname === DEMO_CLOCK_PATH) return clockRoute(request, nowMs);
    const scoped = SCOPED_API_PATH.exec(pathname);
    if (scoped !== null) {
      let id: string;
      try {
        id = decodeURIComponent(scoped[1]!);
      } catch {
        return notFound();
      }
      // Only the project asked for is replayed: a poll of one project never pays for the busy one.
      const facts = factsAt(nowMs, id)[0];
      if (facts === undefined) return json({ error: "UnknownProject", message: `no project '${id}' in the demo` }, 404);
      const match = routeOf(`/api${scoped[2] ?? ""}`, "project");
      if (match === null) return notFound();
      const row = pick(request, match);
      return row instanceof Response ? row : answerProject(facts, row, match, request, nowMs);
    }

    const global = routeOf(pathname, "global");
    if (global !== null) {
      const row = pick(request, global);
      if (row instanceof Response) return row;
      return (await handled(null, row, global, request, nowMs)) ?? globalRow(factsAt(nowMs), row, request, nowMs);
    }
    // An unscoped project path means the first project, as the preview reads it.
    const match = routeOf(pathname, "project");
    if (match === null) return notFound();
    const row = pick(request, match);
    return row instanceof Response ? row : answerProject(factsAt(nowMs, DEMO_PROJECT_IDS[0])[0]!, row, match, request, nowMs);
  };
}
