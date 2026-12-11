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
 * and the setup form with its tracker and secrets connectors (`edits.ts`). Each appends a `DemoEdit`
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
import { foldCiHealth } from "../ci-health-fold";
import {
  ControlRouteError,
  json,
  readBody,
} from "../command-requests";
import {
  CI_RETRY_PER_DAY_DEFAULT,
  LOOP_ROLES,
  type LoopRole,
  type NotificationsView,
  type PendingAgentView,
} from "../contracts";
import { mergeFeeds, notificationFeed } from "../records";
import {
  FALL_THROUGH,
  loopOf,
  matchRoute,
  type RouteAnswer,
  type RouteMatch,
  type RouteRaw,
  type RouteRefusal,
  type RouteRow,
} from "../route-table";
import { SCOPED_API_PATH } from "../routes";
import type { JsonObject, LineupPreview, LineupRead, LineupSave, ResolvedLineup } from "../../lineup/contracts";
import { createDemoChat, type DemoChatPath } from "./chat";
import { demoLineupIssues, demoLineupProblems, demoMergeProjectView, demoProjectView, demoReadsBlock, demoResolveLineup } from "./lineup";
import { LINEUP_SCHEMAS } from "./lineup-rules";
import {
  CONTROLS_ELSEWHERE,
  DEMO_MAX_COMMANDS,
  DEMO_MAX_EDITS,
  EDITS_FULL,
  markStampOf,
  readMarksOf,
} from "./controls";
import { decisionOf, refusalReason, type DemoContext, type DemoLog } from "./decisions";
import { isObject, lastAddOf, pendingViewOf, Refusal, refusalOf } from "./edits";
import { DEMO_LINEUP_ROOT, pageContextOf } from "./world-reads";
import type { DemoCommand } from "./bad-day";
import {
  advance,
  createWorld,
  DEMO_PROJECT_IDS,
  DEMO_SEED,
  DEMO_SPEED,
  factsOf,
  pendingAgentsOf,
  projectIdsOf,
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

// The log caps and the controls' refusal live with the control handlers (`controls.ts`); named here too, where the tests read them.
export { CONTROLS_ELSEWHERE, DEMO_MAX_COMMANDS, DEMO_MAX_EDITS };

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

/** A handler's answer as the live route answers it: a raw `Response` as it is, a refusal's `{ error }` (`{ error, message }` when it gives one), text or a stream as is, anything else (`null` too) the JSON `json()` spells. */
function responseOf(answer: RouteAnswer<unknown> | RouteRefusal | RouteRaw): Response {
  const withHeaders = (response: Response, headers: Record<string, string> | undefined): Response => {
    for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
    return response;
  };
  if ("raw" in answer) return answer.raw;
  if ("error" in answer) {
    // As `dispatchRoute`: a refusal's message is said beside its error, as the control routes' 4xx carry one.
    const body = answer.message === undefined ? { error: answer.error } : { error: answer.error, message: answer.message };
    return withHeaders(json(body, answer.status), answer.headers);
  }
  const { body } = answer;
  const status = answer.status ?? 200;
  // Only text is sent as is, as the local server sends it: a JSON row may answer `null` (no frontier), which is JSON too.
  if (typeof body === "string" || body instanceof ReadableStream) return new Response(body, { status, headers: answer.headers });
  return withHeaders(json(body, status), answer.headers);
}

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

/**
 * The lineup editor's rows the router answers (#105): the read and its writes,
 * which share the saved lineup; the catalogue and the model updates are
 * `world-reads.ts`'s, and the raw edit and an update's answer stay refused.
 */
const LINEUP_ROWS = new Set(["GET /api/lineup", "POST /api/lineup/preview", "POST /api/lineup/save"]);

/** The chat rows `./chat` answers; the rest of the chat's routes are refused. */
const CHAT_ROWS = new Set(["/api/chat", "/api/chat/<id>", "/api/chat/<id>/events", "/api/chat/<id>/turn"]);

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
    // a control (`controls.ts`), read the store again so this change lands on its world. And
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
    // Reading the body yielded: judge against the store as it stands now, as Mark read (`controls.ts`) does.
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

  /**
   * The lineup read and its writes or a chat, answered from that project's
   * facts; the reads and the other writes are handlers (`world-reads.ts`,
   * `pages.ts`, `controls.ts`, `edits.ts`).
   */
  const projectRow = async (facts: DemoProjectFacts, row: RouteRow, match: RouteMatch, request: Request, nowMs: number): Promise<Response> => {
    if (LINEUP_ROWS.has(`${row.method} ${row.path}`)) return lineupRow(facts, `${row.method} ${row.path}`, request, nowMs);
    if (CHAT_ROWS.has(row.path)) return chat(facts, row.path as DemoChatPath, match.params.id, request, nowMs);
    return notInDemo(row);
  };

  /** A global row no handler answers; the global reads and writes are handlers (`world-reads.ts`, `edits.ts`). */
  const globalRow = async (row: RouteRow): Promise<Response> => notInDemo(row);

  /** The store as the handlers' writes see it (`DemoLog`): the store itself and `start` stay here. */
  const log: DemoLog = {
    reload,
    simAt,
    standsStill,
    seed: () => start.seed,
    origin: () => start.origin,
    commands: () => start.commands,
    appendCommand: (command) => {
      start = { ...start, commands: [...start.commands, command] };
      saveOrigin(store, start, speed);
    },
    edits: () => start.edits,
    editAt,
    appendEdit,
    replaceEdit,
    worldAt,
    factsIn: projectIn,
    servedMark,
    pausedMark,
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
      page: () => pageContextOf(project(), nowMs),
      projects: () => factsAt(nowMs),
      pending: () => pendingOf(project().project.id, nowMs),
      // Through `servedFeeds`, so a Mark read finds the read its stamp came from.
      feeds: () => servedFeeds(project(), new Date(nowMs).toISOString(), nowMs),
      log,
    };
    try {
      return responseOf(await decision({ row, params: match.params, loop: loopOf(row, match.params, search), search, context }));
    } catch (error) {
      if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
      // An onboarding refusal (`edits.ts`) carries its `problems`, which a `RouteRefusal` has no room for.
      if (error instanceof Refusal) return refusalOf(error);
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
      return (await handled(null, row, global, request, nowMs)) ?? globalRow(row);
    }
    // An unscoped project path means the first project, as the preview reads it.
    const match = routeOf(pathname, "project");
    if (match === null) return notFound();
    const row = pick(request, match);
    return row instanceof Response ? row : answerProject(factsAt(nowMs, DEMO_PROJECT_IDS[0])[0]!, row, match, request, nowMs);
  };
}
