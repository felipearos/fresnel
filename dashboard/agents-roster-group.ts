/**
 * The Agents roster as registry decisions (#359): the new-agent cards (list,
 * Add, guide, preflight, progress, merge, labels, roster PR, checkout, setup,
 * delete, start), the verifier, sentinel and reviewer rules forms, the labels
 * read, the Sentinel panel and the top-level project removal. Each handler
 * validates, calls `agents.ts` and answers its typed result; whether an
 * action went ahead or was refused is agent dispatch's answer, a 200 whose
 * `outcome` says so. A client error (`ControlRouteError`) is a refusal
 * carrying its name and message; anything else propagates to the server's
 * 500. The dispatcher owns the paths and the 405s.
 *
 * A project whose roster is its own (#927) is answered by `crew.ts`, which acts
 * in each of its repositories.
 *
 * Without the agents adapter no roster row is served, nor is `POST
 * /api/agents/start` without a lifecycle or the removal row without a
 * registry. The Settings rows are `settings-group.ts`'s.
 */
import {
  LOOP_ROLES,
  type LoopRole,
  type ProposeSentinelResult,
  type ProposeVerifierResult,
} from "./contracts";
import { ControlRouteError, LOOP_NAME_SHAPE, invalid, optionalText, parseAgentName, readBody } from "./command-requests";
import {
  addAgent,
  addProgress,
  agentGuide,
  agentPreflight,
  connectAgent,
  createCheckout,
  deleteAgent,
  disconnectSentinel,
  listPendingAgents,
  listProjectLabels,
  locatePendingAgent,
  mergeRosterPr,
  proposeReviewer,
  proposeSentinel,
  proposeVerifier,
  readReviewer,
  readSentinel,
  readVerifier,
  removeProject,
  rerunWorktreeSetup,
  retryAgentLabels,
  retryRosterPr,
  sentinelPanel,
  startAgent,
  type AgentsDeps,
  type ProjectRegistryWrite,
  type RulesReadOptions,
} from "./agents";
import { addToCrew, createCrewCheckouts, deleteFromCrew, hasCrew, listCrew, relabelCrew, removeCrewProject, rerunCrewSetup } from "./crew";
import type { LifecycleFactory } from "./lifecycle-group";
import { NOT_SERVED, type RouteRefusal, type RouteRequest, type RouteWorld } from "./route-table";

/** What a roster handler reads off the request: its body, for the POSTs. */
export interface RosterRouteContext {
  request: Request;
}

/** What the roster rows run against for one project. */
export interface AgentsRosterDeps {
  /** Build what agent dispatch runs against, per request. */
  agents: () => AgentsDeps;
  /** Absent, `POST /api/agents/start` is not served. */
  lifecycle?: LifecycleFactory;
  /** The project's registry id, handed on to a started loop. */
  project?: string;
  now?: () => Date;
}

/** What `POST /api/projects/remove` runs against, across the registered projects. */
export interface ProjectRemovalDeps {
  /** The registered project ids. */
  projects: () => Promise<readonly string[]>;
  registry: ProjectRegistryWrite;
  /** What agent dispatch runs against for the project `id`. */
  agents: (id: string) => AgentsDeps;
}

type RosterRowId =
  | "GET /api/agents"
  | "POST /api/agents"
  | "POST /api/agents/delete"
  | "POST /api/agents/start"
  | "GET /api/agents/guide"
  | "GET /api/agents/preflight"
  | "GET /api/agents/progress"
  | "POST /api/agents/merge"
  | "POST /api/agents/labels"
  | "POST /api/agents/roster-pr"
  | "POST /api/agents/checkout"
  | "POST /api/agents/setup"
  | "GET /api/agents/verifier"
  | "POST /api/agents/verifier"
  | "GET /api/agents/sentinel"
  | "POST /api/agents/sentinel"
  | "GET /api/agents/reviewer"
  | "POST /api/agents/reviewer"
  | "GET /api/labels"
  | "GET /api/sentinel";
type RemovalRowId = "POST /api/projects/remove";

type AgentsRosterRows = Pick<RouteWorld<RosterRouteContext>, RosterRowId | RemovalRowId>;

/** `?pending=skip` skips the rules-PR lookup; any other value, or none, reads it. */
const rulesReadOptions = (search: URLSearchParams): RulesReadOptions =>
  search.get("pending") === "skip" ? { pending: "skip" } : {};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The role a new agent is to hold. Absent is `coder`, so a request made before
 * roles existed still means what it meant then; anything outside the roster's
 * vocabulary is refused here rather than reaching `project-config` as an argv
 * word.
 */
const requireRole = (raw: Record<string, unknown>): LoopRole => {
  const role = optionalText(raw, "role");
  if (role === null) return "coder";
  if (!(LOOP_ROLES as readonly string[]).includes(role)) {
    throw invalid(`'role' must be one of ${LOOP_ROLES.join(", ")}; got '${role}'`);
  }
  return role as LoopRole;
};

/** The `?name=` of a read about one agent, in the shape a loop name takes. */
const nameParam = (search: URLSearchParams): string => {
  const name = search.get("name");
  if (name === null || name === "") throw invalid("'name' is required: name the agent");
  if (!LOOP_NAME_SHAPE.test(name)) throw invalid(`'name' must be one lowercase word (a-z, then a-z or 0-9); got '${name}'`);
  return name;
};

const confirmed = (body: Record<string, unknown>, what: string): void => {
  if (body.confirm !== true) throw new ControlRouteError(400, "ConfirmationRequired", `${what}: send it with "confirm": true`);
};

/**
 * A client error thrown anywhere in a handler (a bad body, a missing
 * confirmation, an unknown agent) answers as the refusal it names, with its
 * message beside the error; any other error is the server's 500.
 */
const refusing =
  <Answer>(handler: (request: RouteRequest<RosterRouteContext>) => Promise<Answer>) =>
  async (request: RouteRequest<RosterRouteContext>): Promise<Answer | RouteRefusal> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
      throw error;
    }
  };

/** The verifier's or sentinel's `POST`: `{ connect, loop }`, the sentinel's `{ disconnect: true }`, or `{ rules }`. */
const proposeRules = async (
  deps: AgentsDeps,
  kind: "verifier" | "sentinel",
  raw: unknown,
): Promise<ProposeVerifierResult | ProposeSentinelResult> => {
  // `{ connect, loop }` sets up a block the base branch lacks, always as a PR;
  // `{ rules }` saves the rules of one it has.
  if (isObject(raw) && raw.connect !== undefined) {
    if (!isObject(raw.connect)) throw invalid(`'connect' must be a JSON object: where the ${kind} looks`);
    if (typeof raw.loop !== "string" || !LOOP_NAME_SHAPE.test(raw.loop.trim())) throw invalid(`'loop' is required: the ${kind} loop's name`);
    return connectAgent(deps, kind, raw.connect, raw.loop.trim());
  }
  // `{ disconnect: true }` switches the sentinel off (`enabled: false`), also as a PR.
  if (kind === "sentinel" && isObject(raw) && raw.disconnect !== undefined) {
    if (raw.disconnect !== true) throw invalid("'disconnect' must be true: it switches the sentinel off");
    return disconnectSentinel(deps);
  }
  // Only the shape: which keys and values are rules is `project-config`'s
  // answer, returned as a refusal in its own words.
  if (!isObject(raw) || !isObject(raw.rules)) throw invalid(`'rules' is required: a JSON object of ${kind} rules`);
  return kind === "verifier" ? proposeVerifier(deps, raw.rules) : proposeSentinel(deps, raw.rules);
};

function rosterRows(roster: AgentsRosterDeps | undefined): Pick<AgentsRosterRows, RosterRowId> {
  if (roster === undefined) {
    return {
      "GET /api/agents": NOT_SERVED,
      "POST /api/agents": NOT_SERVED,
      "POST /api/agents/delete": NOT_SERVED,
      "POST /api/agents/start": NOT_SERVED,
      "GET /api/agents/guide": NOT_SERVED,
      "GET /api/agents/preflight": NOT_SERVED,
      "GET /api/agents/progress": NOT_SERVED,
      "POST /api/agents/merge": NOT_SERVED,
      "POST /api/agents/labels": NOT_SERVED,
      "POST /api/agents/roster-pr": NOT_SERVED,
      "POST /api/agents/checkout": NOT_SERVED,
      "POST /api/agents/setup": NOT_SERVED,
      "GET /api/agents/verifier": NOT_SERVED,
      "POST /api/agents/verifier": NOT_SERVED,
      "GET /api/agents/sentinel": NOT_SERVED,
      "POST /api/agents/sentinel": NOT_SERVED,
      "GET /api/agents/reviewer": NOT_SERVED,
      "POST /api/agents/reviewer": NOT_SERVED,
      "GET /api/labels": NOT_SERVED,
      "GET /api/sentinel": NOT_SERVED,
    };
  }
  const { lifecycle } = roster;
  return {
    "GET /api/agents": refusing(async () => {
      const deps = roster.agents();
      return { body: hasCrew(deps) ? await listCrew(deps) : await listPendingAgents(deps) };
    }),
    "POST /api/agents": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { body, name } = parseAgentName(await readBody(context.request));
      const request = { name, role: requireRole(body) };
      return { body: hasCrew(deps) ? await addToCrew(deps, request) : await addAgent(deps, request) };
    }),
    "POST /api/agents/delete": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { body, name } = parseAgentName(await readBody(context.request));
      confirmed(body, "deleting an agent's worktree removes its checkout and opens a PR taking it out of the roster");
      if ("deleteLabels" in body && typeof body.deleteLabels !== "boolean") throw invalid("'deleteLabels' must be true or false");
      if (hasCrew(deps)) return { body: await deleteFromCrew(deps, { name }) };
      return { body: await deleteAgent(deps, { name, deleteLabels: body.deleteLabels === true }) };
    }),
    "POST /api/agents/start":
      lifecycle === undefined
        ? NOT_SERVED
        : refusing(async ({ context }) => {
            const deps = roster.agents();
            const { name } = parseAgentName(await readBody(context.request));
            const result = await startAgent(
              deps,
              (worktree) => ({
                ...lifecycle({ loop: name, worktree, supervisor: "unknown", ...(roster.project === undefined ? {} : { project: roster.project }) }),
                loop: name,
                ...(roster.now === undefined ? {} : { now: roster.now }),
              }),
              name,
            );
            if (result === null) throw new ControlRouteError(404, "UnknownAgent", `no new agent '${name}'; a roster loop starts through /api/start`);
            return { body: result };
          }),
    "GET /api/agents/guide": refusing(async () => ({ body: await agentGuide(roster.agents()) })),
    "GET /api/agents/preflight": refusing(async ({ search }) => {
      const deps = roster.agents();
      // The agent must be one this project has a pending card for: preflight
      // runs in its worktree, and the worktree is the route's to find, never
      // the request's to name.
      const name = nameParam(search);
      const agent = await locatePendingAgent(deps, name);
      if (!agent.ok) {
        throw new ControlRouteError(404, "UnknownAgent", `${agent.why}; a roster loop's preflight runs from its own page`);
      }
      return { body: await agentPreflight(deps, agent.value) };
    }),
    "GET /api/agents/progress": refusing(async ({ search }) => {
      const deps = roster.agents();
      const name = nameParam(search);
      return { body: { progress: addProgress(deps, name) } };
    }),
    "POST /api/agents/merge": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { body, name } = parseAgentName(await readBody(context.request));
      confirmed(body, "merging a roster PR changes the base branch");
      return { body: await mergeRosterPr(deps, { name }) };
    }),
    "POST /api/agents/labels": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { name } = parseAgentName(await readBody(context.request));
      return { body: hasCrew(deps) ? await relabelCrew(deps, { name }) : await retryAgentLabels(deps, { name }) };
    }),
    "POST /api/agents/roster-pr": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { body, name } = parseAgentName(await readBody(context.request));
      if (optionalText(body, "role") === null) throw invalid("'role' is required: the role the roster PR adds it as");
      return { body: await retryRosterPr(deps, { name, role: requireRole(body) }) };
    }),
    "POST /api/agents/checkout": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { name } = parseAgentName(await readBody(context.request));
      return { body: hasCrew(deps) ? await createCrewCheckouts(deps, { name }) : await createCheckout(deps, { name }) };
    }),
    "POST /api/agents/setup": refusing(async ({ context }) => {
      const deps = roster.agents();
      const { name } = parseAgentName(await readBody(context.request));
      return { body: hasCrew(deps) ? await rerunCrewSetup(deps, { name }) : await rerunWorktreeSetup(deps, { name }) };
    }),
    "GET /api/agents/verifier": refusing(async ({ search }) => {
      const verifier = await readVerifier(roster.agents(), rulesReadOptions(search));
      if (!verifier.ok) throw new ControlRouteError(502, "VerifierUnreadable", verifier.why);
      return { body: verifier.value };
    }),
    "POST /api/agents/verifier": refusing(async ({ context }) => {
      const deps = roster.agents();
      return { body: await proposeRules(deps, "verifier", await readBody(context.request)) };
    }),
    "GET /api/agents/sentinel": refusing(async ({ search }) => {
      const sentinel = await readSentinel(roster.agents(), rulesReadOptions(search));
      if (!sentinel.ok) throw new ControlRouteError(502, "SentinelUnreadable", sentinel.why);
      return { body: sentinel.value };
    }),
    "POST /api/agents/sentinel": refusing(async ({ context }) => {
      const deps = roster.agents();
      return { body: await proposeRules(deps, "sentinel", await readBody(context.request)) };
    }),
    "GET /api/agents/reviewer": refusing(async ({ search }) => {
      const reviewer = await readReviewer(roster.agents(), rulesReadOptions(search));
      if (!reviewer.ok) throw new ControlRouteError(502, "ReviewerUnreadable", reviewer.why);
      return { body: reviewer.value };
    }),
    "POST /api/agents/reviewer": refusing(async ({ context }) => {
      const deps = roster.agents();
      const raw = await readBody(context.request);
      // Only the shape, as for the sentinel: `project-config` judges the rules.
      if (!isObject(raw) || !isObject(raw.rules)) throw invalid("'rules' is required: a JSON object of reviewer rules");
      return { body: await proposeReviewer(deps, raw.rules) };
    }),
    "GET /api/labels": refusing(async () => ({ body: await listProjectLabels(roster.agents()) })),
    "GET /api/sentinel": refusing(async () => ({ body: await sentinelPanel(roster.agents()) })),
  };
}

function removalRow(removal: ProjectRemovalDeps | undefined): Pick<AgentsRosterRows, RemovalRowId> {
  if (removal === undefined) return { "POST /api/projects/remove": NOT_SERVED };
  return {
    "POST /api/projects/remove": refusing(async ({ context }) => {
      const raw = await readBody(context.request);
      if (!isObject(raw)) throw invalid("the request body must be a JSON object");
      const id = optionalText(raw, "project");
      if (id === null) throw invalid("'project' is required: name the project to remove");
      confirmed(raw, "removing a project unregisters it from the dashboard");
      if (!(await removal.projects()).includes(id)) throw new ControlRouteError(404, "UnknownProject", `no project '${id}'`);
      const deps = removal.agents(id);
      return { body: hasCrew(deps) ? await removeCrewProject(deps, removal.registry) : await removeProject(deps, removal.registry) };
    }),
  };
}

export function agentsRosterGroup(roster: AgentsRosterDeps | undefined, removal: ProjectRemovalDeps | undefined): AgentsRosterRows {
  return { ...rosterRows(roster), ...removalRow(removal) };
}
