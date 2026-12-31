/**
 * The demo's reads of the simulated world (#310): the dashboard and its
 * derived views, the controls, a loop's control, checkout, history and
 * alerts, the roster and onboarding reads, the panels, the connectors, the
 * lineup's catalogue and updates, and the account-wide views (projects,
 * their health, Add project's sources, automations). One handler per
 * route-table row, typed by that row (`RouteHandler<Id, DemoContext>`), as
 * `pages.ts`'s `DEMO_PAGE_READS`: a view that drifts from the live route's
 * contract fails to compile. Each keeps the live route's status, body and
 * refusals, so a visitor sees what the real page would show. `DEMO_DECISIONS` in
 * `decisions.ts` names each as its row's decision, and the router dispatches
 * it with the context it fills (the facts, the pending agents, the served
 * feeds). The lineup read and the chat are handlers beside their writes
 * (`lineup-routes.ts`, `chat.ts`), since they share state with them.
 *
 * It also holds the pure helpers those reads are built from, which the
 * write handlers (`controls.ts`, `edits.ts`) import where they need them (a worktree, a checkout, the
 * demo's home).
 *
 * Browser-safe: no Node or Bun module, directly or through what it imports.
 * It imports `decisions.ts` and `pages.ts` for types only, since
 * `decisions.ts` imports this module.
 */
import { aggregateDashboard } from "../aggregate";
import { ControlRouteError, invalid, LOOP_NAME_SHAPE } from "../command-requests";
import type {
  AgentsView,
  CheckoutReport,
  GithubReposView,
  ProjectHealthView,
  ProjectsHealthView,
  ReadinessItem,
  ReadinessItemKey,
  ReviewerPanelView,
  SentinelPanelView,
  SetupDefaultsView,
} from "../contracts";
import type { ControlStatusRead } from "../control-adapter";
import { composeControlView, composeControlViews } from "../control-view";
import { readProjectHealth, unknownHealth } from "../health";
import { historyView, type RawHistory } from "../records";
import { PROJECTIONS, unreadAlertsOf } from "../route-table";
import { demoAutomations } from "./automations";
import { demoConnectors } from "./connectors";
import type { DemoContext } from "./decisions";
import { demoLineupCatalog, demoModelUpdates } from "./models-pages";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";
import { showcaseRepos } from "./repositories";
import type { DemoHandlers } from "./decisions";
import { showcaseHarnessVersion } from "./showcase";
import type { DemoProjectFacts } from "./world";

/** The demo host's home: where its projects sit and where a GitHub clone lands. */
export const DEMO_HOME = "/home/demo";

/** Folders on the demo host that hold a checkout no project registers yet: what Add project offers. */
const UNREGISTERED_CHECKOUTS = [`${DEMO_HOME}/acme-blog`, `${DEMO_HOME}/acme-api`];
/** The `root` the demo's lineup answers name: the demo host's harness checkout, which holds its models.json. */
export const DEMO_LINEUP_ROOT = `${DEMO_HOME}/ralph`;

/**
 * The project id the live registry gives a checkout: `projectIdFor` in
 * `project-id.ts`, reproduced here because that module reads `.git` through
 * `node:fs`. The folder's name, slugged; a demo folder is never a worktree.
 */
export const projectIdOfPath = (path: string): string =>
  (path.split("/").filter((part) => part !== "").at(-1) ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "") || "project";

/** A passing readiness item, labelled and weighed as the live `dashboard/agents.ts` does. */
const READINESS: Record<Exclude<ReadinessItemKey, "jav">, { label: string; effect: ReadinessItem["effect"]; reason: string }> = {
  "roster-pr": { label: "roster PR merged", effect: "blocks", reason: "the base branch lists it in 'loops'" },
  worktree: { label: "worktree at the base branch", effect: "start-fixes", reason: "its HEAD is the base branch, freshly checked out" },
  labels: { label: "claim labels exist", effect: "blocks", reason: "the project has all the labels a coder needs" },
  lineup: { label: "models.json has a loop block", effect: "advisory", reason: "models.json holds a block of its own" },
  "node-modules": { label: "node_modules present", effect: "advisory", reason: "node_modules is in its worktree" },
  preflight: { label: "preflight verdict", effect: "blocks", reason: "preflight is ready: every local requirement is met" },
};

export const passing = (key: Exclude<ReadinessItemKey, "jav">): ReadinessItem => ({ key, state: "pass", ...READINESS[key] });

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

/** The worktree the snapshot places `loop` in, "" for a loop it does not show. */
export const worktreeOf = (facts: DemoProjectFacts, loop: string): string =>
  facts.snapshot.loops.find((entry) => entry.identity === loop)?.worktree ?? "";

/** The loop's checkout as the world reports it, else clean: nothing in the demo leaves a worktree dirty. */
export function checkoutOf(facts: DemoProjectFacts, loop: string): CheckoutReport {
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
 * The Sentinel panel as the live `sentinelPanel` answers it: no sentinel in the
 * roster reads as not rostered. Shaped here because `../agents`, where the live
 * one is, needs Node and asks the harness's CLIs.
 */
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
export const pageContextOf = (facts: DemoProjectFacts, nowMs: number): DemoPageContext => ({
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
  runs: { state: "missing" },
};

/** The answer for a loop the project's roster does not hold: the live 404. */
const noLoop = (loop: string) => ({ status: 404, error: `no loop '${loop}'` });

/** The project's dashboard, aggregated at the request's instant: the source of the derived loop views. */
const dashboardOf = (context: DemoContext) => aggregateDashboard(context.project().snapshot, { nowMs: context.nowMs });

const inRoster = (facts: DemoProjectFacts, loop: string): boolean => facts.snapshot.roster.some((entry) => entry.name === loop);

/** The world's reads, each typed by its row. */
export const DEMO_WORLD_READS = {
  "GET /api/dashboard": ({ context }) => ({ body: dashboardOf(context) }),
  // The derived rows: as the live server, each is its projection over its source snapshot.
  "GET /api/loops": ({ context, loop, search }) => {
    const projected = PROJECTIONS.overview(dashboardOf(context), { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: projected.why ?? `no loop '${loop}'` };
  },
  "GET /api/ownership": ({ context, loop, search }) => {
    const projected = PROJECTIONS.ownership(dashboardOf(context), { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: projected.why ?? `no loop '${loop}'` };
  },
  "GET /api/frontier": ({ context, loop, search }) => {
    const projected = PROJECTIONS.frontier(dashboardOf(context), { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: projected.why ?? `no loop '${loop}'` };
  },
  "GET /api/loops/<loop>": ({ context, loop, search }) => {
    const projected = PROJECTIONS["loop-panel"](dashboardOf(context), { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: projected.why ?? `no loop '${loop}'` };
  },
  "GET /api/loops/<loop>/notifications": ({ context, loop, search }) => {
    // Through the served feeds, as the notifications read: a Mark read inverts a stamp by the read it came from.
    const projected = PROJECTIONS["loop-feed"](context.feeds(), { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: projected.why ?? `no loop '${loop}'` };
  },
  "GET /api/controls": async ({ context }) => {
    const facts = context.project();
    return { body: { loops: await composeControlViews(facts.snapshot, readStatusOf(facts), { nowMs: context.nowMs }) } };
  },
  "GET /api/loops/<loop>/control": async ({ context, loop }) => {
    const facts = context.project();
    const view = await composeControlView(facts.snapshot, loop, readStatusOf(facts), { nowMs: context.nowMs });
    return view === null ? noLoop(loop) : { body: view };
  },
  "GET /api/loops/<loop>/history": ({ context, loop }) => {
    const facts = context.project();
    if (!inRoster(facts, loop)) return noLoop(loop);
    return { body: historyView(loop, facts.history?.[loop] ?? NO_RECORDS, new Date(context.nowMs).toISOString()) };
  },
  "GET /api/loops/<loop>/checkout": ({ context, loop }) => {
    const facts = context.project();
    // The live route's shape: the page reads `checkout` off the answer.
    return inRoster(facts, loop) ? { body: { loop, checkout: checkoutOf(facts, loop) } } : noLoop(loop);
  },
  "GET /api/notifications": ({ context }) => ({ body: context.feeds() }),
  "GET /api/notifications/unread": ({ context }) => ({ body: unreadAlertsOf(context.feeds()) }),
  "GET /api/sleep": ({ context }) => ({ body: context.project().sleep }),
  "GET /api/agents": ({ context }) => {
    const facts = context.project();
    // The roster as the world holds it, and the agents added but not yet started.
    const view: AgentsView = {
      project: facts.project.id,
      baseBranch: facts.setup.baseBranch,
      pending: context.pending(),
      roster: facts.snapshot.roster.map(({ name, role }) => ({ name, role })),
      problem: null,
    };
    return { body: view };
  },
  // A pending or rostered agent's verdict, a pass; any other name answers the live 404.
  "GET /api/agents/preflight": ({ context, search }) => {
    const name = search.get("name");
    if (name === null || name === "") throw invalid("'name' is required: name the agent");
    if (!LOOP_NAME_SHAPE.test(name)) throw invalid(`'name' must be one lowercase word (a-z, then a-z or 0-9); got '${name}'`);
    const facts = context.project();
    const id = facts.project.id;
    const known = inRoster(facts, name) || context.pending().some((agent) => agent.name === name);
    if (!known) throw new ControlRouteError(404, "UnknownAgent", `no new agent '${name}' in ${id}; a roster loop's preflight runs from its own page`);
    return { body: { name, item: passing("preflight") } };
  },
  "GET /api/sentinel": ({ context }) => ({ body: sentinelOf(context.project()) }),
  "GET /api/reviewer": ({ context }) => ({ body: reviewerOf(context.project()) }),
  "GET /api/setup": ({ context }) => ({ body: context.project().setup }),
  "GET /api/repos": ({ context }) => {
    const { project, setup } = context.project();
    const slug = `example-org/${project.id}`;
    if (project.id === SHOWCASE_ID) return { body: showcaseRepos(slug, project.path, setup) };
    return { body: { name: null, cap: null, repos: [{ key: null, slug, label: null, path: project.path, home: true, setup, problem: null }] } };
  },
  "GET /api/setup/defaults": ({ context }) => ({ body: setupDefaultsOf(context.project()) }),
  "GET /api/connectors": ({ context }) => ({ body: demoConnectors(pageContextOf(context.project(), context.nowMs)) }),
  // `?refresh` asks the live server to re-ask each harness; the demo's catalogue is fixed, so it is ignored.
  "GET /api/lineup/catalog": ({ context }) => ({ body: demoLineupCatalog(context.nowMs) }),
  "GET /api/lineup/updates": ({ context }) => ({ body: demoModelUpdates(DEMO_LINEUP_ROOT, context.project().project.id) }),

  // The account-wide reads.
  "GET /api/projects": ({ context }) => ({ body: { projects: context.projects().map((facts) => facts.project) } }),
  "GET /api/projects/health": async ({ context, loop, search }) => {
    const { nowMs } = context;
    const full: ProjectsHealthView = {
      selected: null,
      projects: await Promise.all(context.projects().map((facts) => (facts.setup.status === "ready" ? healthOf(facts, nowMs) : notSetUpHealth(facts, nowMs)))),
    };
    const projected = PROJECTIONS["health-without-selected"](full, { loop, search });
    return projected.found ? { body: projected.body } : { status: 404, error: "not found" };
  },
  "GET /api/projects/sources": ({ context }) => {
    const registered = context.projects().map((facts) => ({ path: facts.project.path, registered: facts.project.id }));
    const free = UNREGISTERED_CHECKOUTS.filter((path) => !registered.some((entry) => entry.path === path)).map((path) => ({ path, registered: null }));
    return { body: { home: DEMO_HOME, cloneParent: DEMO_HOME, checkouts: [...registered, ...free] } };
  },
  "GET /api/github/repos": () => {
    const view: GithubReposView = {
      repos: [
        { nameWithOwner: "example-org/acme-blog", description: "The company blog", isPrivate: false },
        { nameWithOwner: "example-org/acme-api", description: "Public API for partners", isPrivate: true },
        { nameWithOwner: "example-org/acme-mobile", description: null, isPrivate: true },
      ],
    };
    return { body: view };
  },
  // The demo's host has no settings file: its times follow the visitor's browser, and its loops' memory limit is the default.
  "GET /api/host-settings": () => ({ body: { version: 1, timeZone: null, loopMemory: null, ticketApps: true } }),
  // The host's own harness, with the showcase project's loops on it.
  "GET /api/harness-version": ({ context }) => ({ body: showcaseHarnessVersion(context.nowMs, DEMO_LINEUP_ROOT) }),
  // Fixed facts beside the clock: the demo runs no timer, and its writes are refused.
  "GET /api/automations": ({ context }) => ({ body: demoAutomations(context.projects().map((facts) => facts.project.id), context.nowMs) }),
} satisfies DemoHandlers;
