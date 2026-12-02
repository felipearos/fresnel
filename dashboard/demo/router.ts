/**
 * The demo's request handler (#99): the dashboard's API answered in the
 * browser from the simulated world in `./world`, with no server behind it.
 *
 * Every view is DERIVED by the live dashboard's own pure functions from the
 * world's raw facts (`aggregateDashboard`, the route table's projections,
 * `composeControlViews`, `readProjectHealth`, `foldCiHealth` over the
 * ci-doctor's raw store, `notificationFeed` and `mergeFeeds` over each loop's
 * raw notification lines), so the demo can only ever show what the real page
 * would. What the demo does not simulate is refused plainly
 * with a 501 rather than faked: `DEMO_ANSWERED` is that decision as data, and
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
  json,
  readBody,
  type DispatchRequest,
  type RestartRequest,
  type StopNowRequest,
} from "../command-requests";
import {
  CI_RETRY_PER_DAY_DEFAULT,
  INTERRUPT_CHECKS,
  type AgentsView,
  type CheckoutReport,
  type ControlOutcome,
  type ControlResult,
  type ControlsView,
  type NotificationsView,
  type ProjectSetupView,
  type ProjectSleepView,
  type ProjectHealthView,
  type ProjectsHealthView,
  type ProjectsView,
  type RestartResult,
  type ResumeWorkResult,
  type SentinelPanelView,
  type StartOutcome,
  type StartResult,
  type StopNowOutcome,
  type StopNowResult,
} from "../contracts";
import type { ControlStatusRead, RecordedStop } from "../control-adapter";
import { composeControlView, composeControlViews } from "../control-view";
import { readProjectHealth, unknownHealth } from "../health";
import { historyView, mergeFeeds, notificationFeed, type RawHistory } from "../records";
import { loopOf, matchRoute, PROJECTIONS, type RouteMatch, type RouteRow } from "../route-table";
import { SCOPED_API_PATH } from "../routes";
import { answerOf, BAD_DAY_ID, replayBadDay, type DemoAction, type DemoCommand } from "./bad-day";
import { advance, createWorld, DEMO_PROJECT_IDS, DEMO_SEED, DEMO_SPEED, factsOf, type DemoEdit, type DemoProjectFacts } from "./world";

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
}

/** The demo's own route, outside the route table: no live surface has a world to reset. */
export const DEMO_RESET_PATH = "/api/demo/reset";

/**
 * The route-table rows the demo answers, as `"<METHOD> <path>"` in the table's
 * own spelling. Every other row is refused with `NotInDemo`.
 */
export const DEMO_ANSWERED: readonly string[] = [
  "GET /api/dashboard",
  "GET /api/loops",
  "GET /api/ownership",
  "GET /api/frontier",
  "GET /api/controls",
  "GET /api/loops/<loop>",
  "GET /api/loops/<loop>/control",
  "GET /api/loops/<loop>/history",
  "GET /api/loops/<loop>/notifications",
  "GET /api/notifications",
  "GET /api/setup",
  "GET /api/sleep",
  "GET /api/agents",
  "GET /api/projects",
  "GET /api/projects/health",
  "GET /api/sentinel",
  "GET /api/loops/<loop>/checkout",
  "POST /api/control",
  "POST /api/start",
  "POST /api/restart",
  "POST /api/stop-now",
  "POST /api/resume-work",
];

const ANSWERED = new Set(DEMO_ANSWERED);

/** Where the world began — its seed and the real ms it started at — and the operator's commands since. */
interface Origin {
  seed: number;
  origin: number;
  /** Each stamped with the simulated ms it was issued at, oldest first. */
  commands: DemoCommand[];
  /** The operator's roster and onboarding edits (#104), each stamped like a command, oldest first. */
  edits: DemoEdit[];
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

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The stored edit, or null when it is not one: as `commandOf`, a field of the wrong type never reaches the world. */
function editOf(value: unknown): DemoEdit | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, at, project, name, path, repo } = value as Record<string, unknown>;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || !isText(project)) return null;
  switch (kind) {
    case "add-agent":
    case "remove-agent":
      return isText(name) ? { kind, at, project, name } : null;
    case "add-project":
      return isText(path) && (repo === null || isText(repo)) ? { kind, at, project, path, repo } : null;
    case "setup":
      return { kind, at, project };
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
 */
export const DEMO_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The stored origin, or null when it is missing, malformed, unreadable, in
 * the future (a clock since corrected would freeze the world) or older than
 * `DEMO_MAX_AGE_MS`: a fresh world is never an error.
 */
function loadOrigin(store: DemoStore | undefined, nowMs: number): Origin | null {
  if (store === undefined) return null;
  try {
    const raw = store.load();
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { seed, origin, commands, edits } = parsed as Record<string, unknown>;
    if (typeof seed !== "number" || !Number.isFinite(seed)) return null;
    if (typeof origin !== "number" || !Number.isFinite(origin)) return null;
    if (origin > nowMs || nowMs - origin > DEMO_MAX_AGE_MS) return null;
    return { seed, origin, commands: commandsOf(commands), edits: editsOf(edits) };
  } catch {
    return null;
  }
}

/** Best effort: a store that cannot write costs the visitor their world on reload, never the request. */
function saveOrigin(store: DemoStore | undefined, origin: Origin): void {
  if (store === undefined) return;
  try {
    store.save(JSON.stringify(origin));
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

const notInDemo = (): Response => json({ error: "NotInDemo", message: "The demo does not do this yet." }, 501);
const notFound = (): Response => json({ error: "not found" }, 404);
const noLoop = (name: string): Response => json({ error: `no loop '${name}'` }, 404);

/** Why a control on any project but the bad day is refused. */
export const CONTROLS_ELSEWHERE = "In the demo, loop controls act on legacy-portal: open it from the project rail.";
/** Why a command past `DEMO_MAX_COMMANDS` is refused. */
const LOG_FULL = "This demo world has taken all the commands it keeps: use Reset demo to start a fresh day.";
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
  const ciHealth = { readAt: new Date(nowMs).toISOString(), view: foldCiHealth(facts.ciStore, CI_RETRY_PER_DAY_DEFAULT, nowMs), problem: null };
  return { ...facts, snapshot: { ...facts.snapshot, ciHealth } };
}

/**
 * Each roster loop's raw notification lines through the live feed parser,
 * merged by the live fold. Nothing has been marked read: marking is a
 * command the demo does not answer.
 */
function notificationsOf(facts: DemoProjectFacts, generatedAt: string): NotificationsView {
  return mergeFeeds(
    facts.snapshot.roster.map(({ name }) =>
      notificationFeed(name, { feed: { state: "read", text: facts.notifications[name] ?? "" }, readMark: { state: "missing" } }),
    ),
    generatedAt,
  );
}

/** The Sentinel panel as the live `sentinelPanel` answers it: no sentinel in the roster reads as not rostered. */
function sentinelOf(facts: DemoProjectFacts): SentinelPanelView {
  if (facts.sentinel === null) return { rostered: false, rules: null, issues: null, problem: null };
  return { rostered: true, rules: facts.sentinel.rules, issues: facts.sentinel.issues, problem: null };
}

/** No command, signal or repair recorded: the live history view over empty, readable records. */
const NO_RECORDS: RawHistory = {
  commands: { state: "read", files: [] },
  signals: { state: "read", text: "" },
  repairs: { state: "read", text: "" },
};

export function createDemoRouter(options: DemoRouterOptions): (request: Request) => Promise<Response> {
  const { now, store } = options;
  const speed = options.speed ?? DEMO_SPEED;
  const fresh = (): Origin => ({ seed: options.seed ?? DEMO_SEED, origin: now(), commands: [], edits: [] });

  const loaded = loadOrigin(store, now());
  let start: Origin = loaded ?? fresh();
  if (loaded === null) saveOrigin(store, start);

  /** Simulated ms at real time `nowMs`: never before the origin. */
  const simAt = (nowMs: number): number => Math.max(0, nowMs - start.origin) * speed;

  /** The world's facts at real time `nowMs`: replayed from the origin, never run backwards; `only` replays one project. */
  const factsAt = (nowMs: number, only?: string): DemoProjectFacts[] =>
    factsOf(advance(createWorld(start.seed, start.commands, start.edits), simAt(nowMs)), nowMs, only).map((facts) => withCiHealth(facts, nowMs));

  /**
   * Another tab may have reset the world or sent a command since: the store
   * is the visitor's world, so read it again. A store that holds fewer
   * commands or edits than this tab is one that could not save them (full
   * or blocked), and the log in memory still stands.
   */
  const reload = (nowMs: number): void => {
    const latest = loadOrigin(store, nowMs);
    const behind = latest !== null && (latest.commands.length < start.commands.length || latest.edits.length < start.edits.length);
    if (latest !== null && (latest.origin !== start.origin || latest.seed !== start.seed || !behind)) {
      start = latest;
    }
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
    saveOrigin(store, start);
    const answer = answerOf(replayBadDay(start.seed, at, start.commands), key);
    const after = withCiHealth(factsOf(advance(createWorld(start.seed, start.commands, start.edits), at), nowMs, BAD_DAY_ID)[0]!, nowMs);
    const settled: Settled =
      answer === null ? { key, outcome: "refused", why: "the demo could not apply the command", recorded: false } : { key, outcome: answer.outcome, why: answer.why, recorded: answer.recorded };
    return json(resultOf(kind, issued, settled, after, nowMs));
  };

  /** One project-scoped row, answered from that project's facts. */
  const projectRow = async (facts: DemoProjectFacts, row: RouteRow, match: RouteMatch, request: Request, nowMs: number): Promise<Response> => {
    if (row.kind === "command") return commandRow(facts, row.command, row.parse, request, nowMs);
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
        return json(notificationsOf(facts, generatedAt));
      case "/api/setup":
        return json(facts.setup satisfies ProjectSetupView);
      case "/api/agents":
        // The roster as the world holds it, every agent set up: nothing is pending in the demo.
        return json({
          project: facts.project.id,
          baseBranch: facts.setup.baseBranch,
          pending: [],
          roster: facts.snapshot.roster.map(({ name, role }) => ({ name, role })),
          problem: null,
        } satisfies AgentsView);
      case "/api/sleep":
        return json(facts.sleep satisfies ProjectSleepView);
      case "/api/sentinel":
        return json(sentinelOf(facts));
    }
    if (row.kind === "derived") {
      // As the live server: a derived row is its projection over its source snapshot.
      const source = row.source === "dashboard" ? dashboard : row.source === "notifications" ? notificationsOf(facts, generatedAt) : null;
      if (source === null) return notInDemo();
      const projected = PROJECTIONS[row.projection](source, { loop, search });
      if (projected.found) return json(projected.body);
      return json({ error: projected.why ?? `no loop '${loop}'` }, 404);
    }
    return notInDemo();
  };

  /** One global row: the project list and the switcher's health. */
  const globalRow = async (all: DemoProjectFacts[], row: RouteRow, search: URLSearchParams, nowMs: number): Promise<Response> => {
    if (row.path === "/api/projects") return json({ projects: all.map((facts) => facts.project) } satisfies ProjectsView);
    if (row.kind === "derived" && row.path === "/api/projects/health") {
      const full: ProjectsHealthView = {
        selected: null,
        projects: await Promise.all(all.map((facts) => (facts.setup.status === "ready" ? healthOf(facts, nowMs) : notSetUpHealth(facts, nowMs)))),
      };
      const projected = PROJECTIONS[row.projection](full, { loop: "", search });
      return projected.found ? json(projected.body) : notFound();
    }
    return notInDemo();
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
    return ANSWERED.has(`${row.method} ${row.path}`) ? row : notInDemo();
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { pathname, searchParams: search } = url;
    // One clock read per request, so every view in one answer describes the same instant.
    const nowMs = now();
    reload(nowMs);

    if (pathname === DEMO_RESET_PATH && request.method === "POST") {
      clearStore(store);
      start = fresh();
      saveOrigin(store, start);
      return json({ ok: true });
    }

    // A tab left open past the age cap (or a clock set back) starts afresh, as a visit would.
    if (nowMs < start.origin || nowMs - start.origin > DEMO_MAX_AGE_MS) {
      start = fresh();
      saveOrigin(store, start);
    }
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
      return row instanceof Response ? row : projectRow(facts, row, match, request, nowMs);
    }

    const global = routeOf(pathname, "global");
    if (global !== null) {
      const row = pick(request, global);
      return row instanceof Response ? row : globalRow(factsAt(nowMs), row, search, nowMs);
    }
    // An unscoped project path means the first project, as the preview reads it.
    const match = routeOf(pathname, "project");
    if (match === null) return notFound();
    const row = pick(request, match);
    return row instanceof Response ? row : projectRow(factsAt(nowMs, DEMO_PROJECT_IDS[0])[0]!, row, match, request, nowMs);
  };
}
