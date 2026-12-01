/**
 * The demo's request handler (#99): the dashboard's API answered in the
 * browser from the simulated world in `./world`, with no server behind it.
 *
 * Every view is DERIVED by the live dashboard's own pure functions from the
 * world's raw facts (`aggregateDashboard`, the route table's projections,
 * `composeControlViews`, `readProjectHealth`), so the demo can only ever show what
 * the real page would. What the demo does not simulate is refused plainly
 * with a 501 rather than faked: `DEMO_ANSWERED` is that decision as data, and
 * `parity.test.ts` pins it against every row of the route table.
 *
 * Browser-safe on purpose: it imports no Node or Bun module, directly or
 * through anything it imports (`browser-safe.test.ts` walks the graph). The
 * clock and the store are injected, so the same router runs under a test.
 */
import { aggregateDashboard } from "../aggregate";
import { json } from "../command-requests";
import type {
  AgentsView,
  ControlsView,
  NotificationsView,
  ProjectSetupView,
  ProjectSleepView,
  ProjectHealthView,
  ProjectsHealthView,
  ProjectsView,
} from "../contracts";
import type { ControlStatusRead } from "../control-adapter";
import { composeControlView, composeControlViews } from "../control-view";
import { readProjectHealth } from "../health";
import { historyView, mergeFeeds, type RawHistory } from "../records";
import { loopOf, matchRoute, PROJECTIONS, type RouteMatch, type RouteRow } from "../route-table";
import { SCOPED_API_PATH } from "../routes";
import { advance, createWorld, DEMO_SEED, DEMO_SPEED, factsOf, type DemoProjectFacts } from "./world";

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
];

const ANSWERED = new Set(DEMO_ANSWERED);

/** Where the world began: its seed and the real ms it started at. */
interface Origin {
  seed: number;
  origin: number;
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
    const { seed, origin } = parsed as Record<string, unknown>;
    if (typeof seed !== "number" || !Number.isFinite(seed)) return null;
    if (typeof origin !== "number" || !Number.isFinite(origin)) return null;
    if (origin > nowMs || nowMs - origin > DEMO_MAX_AGE_MS) return null;
    return { seed, origin };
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

/** No loop has raised an alert in the demo: each roster loop's feed is empty, merged by the live fold. */
function notificationsOf(facts: DemoProjectFacts, generatedAt: string): NotificationsView {
  return mergeFeeds(
    facts.snapshot.roster.map(({ name }) => ({ loop: name, notifications: [], unread: 0, readThrough: null, problem: null })),
    generatedAt,
  );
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
  const fresh = (): Origin => ({ seed: options.seed ?? DEMO_SEED, origin: now() });

  const loaded = loadOrigin(store, now());
  let start: Origin = loaded ?? fresh();
  if (loaded === null) saveOrigin(store, start);

  /** The world's facts at real time `nowMs`: replayed from the origin, never run backwards. */
  const factsAt = (nowMs: number): DemoProjectFacts[] =>
    factsOf(advance(createWorld(start.seed), Math.max(0, nowMs - start.origin) * speed), nowMs);

  /** One project-scoped row, answered from that project's facts. */
  const projectRow = async (facts: DemoProjectFacts, row: RouteRow, match: RouteMatch, search: URLSearchParams, nowMs: number): Promise<Response> => {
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
        return inRoster ? json(historyView(loop, NO_RECORDS, generatedAt)) : noLoop(loop);
      case "/api/notifications":
        return json(notificationsOf(facts, generatedAt));
      case "/api/setup":
        return json({ project: facts.project.id, status: "ready", baseBranch: "main", pr: null } satisfies ProjectSetupView);
      case "/api/agents":
        // The roster as the world holds it, every agent set up: nothing is pending in the demo.
        return json({
          project: facts.project.id,
          baseBranch: "main",
          pending: [],
          roster: facts.snapshot.roster.map(({ name, role }) => ({ name, role })),
          problem: null,
        } satisfies AgentsView);
      case "/api/sleep":
        return json({ asleep: false, since: null, why: null, by: null, problem: null } satisfies ProjectSleepView);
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
      const full: ProjectsHealthView = { selected: null, projects: await Promise.all(all.map((facts) => healthOf(facts, nowMs))) };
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
    const all = factsAt(nowMs);
    const scoped = SCOPED_API_PATH.exec(pathname);
    if (scoped !== null) {
      let id: string;
      try {
        id = decodeURIComponent(scoped[1]!);
      } catch {
        return notFound();
      }
      const facts = all.find((entry) => entry.project.id === id);
      if (facts === undefined) return json({ error: "UnknownProject", message: `no project '${id}' in the demo` }, 404);
      const match = routeOf(`/api${scoped[2] ?? ""}`, "project");
      if (match === null) return notFound();
      const row = pick(request, match);
      return row instanceof Response ? row : projectRow(facts, row, match, search, nowMs);
    }

    const global = routeOf(pathname, "global");
    if (global !== null) {
      const row = pick(request, global);
      return row instanceof Response ? row : globalRow(all, row, search, nowMs);
    }
    // An unscoped project path means the first project, as the preview reads it.
    const match = routeOf(pathname, "project");
    if (match === null) return notFound();
    const row = pick(request, match);
    return row instanceof Response ? row : projectRow(all[0]!, row, match, search, nowMs);
  };
}
