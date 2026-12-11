/**
 * The demo's roster and onboarding writes (#104, #311): Add agent and Delete
 * agent on a crew project (or one set up in the demo), the setup form with
 * its tracker and secrets connectors, Add project and its folder dialog. One
 * handler per route-table row, typed by that row (`RouteHandler<Id,
 * DemoContext>`), as `controls.ts`'s `DEMO_CONTROL_WRITES`: a result that
 * drifts from the live route's contract fails to compile. Each writes through
 * `DemoContext.log`, the router's simulated store, appending a `DemoEdit`, and
 * what the live flow does through a PR (the roster PR, the setup PR) reads as
 * merged at once.
 *
 * An onboarding refusal may carry `problems` (`OnboardingRefusal`), which a
 * `RouteRefusal` has no room for: those throw `Refusal`, and the router
 * answers it with `refusalOf`, as it answers a `ControlRouteError`.
 *
 * Browser-safe: no Node or Bun module, directly or through what it imports.
 * It imports `decisions.ts` for types only, since `decisions.ts` imports this
 * module.
 */
import { ControlRouteError, invalid, json, optionalText, parseAgentName, readBody } from "../command-requests";
import {
  GITHUB_REPO,
  LOOP_ROLES,
  type AddAgentResult,
  type AddProjectResult,
  type DeleteAgentResult,
  type FolderPickResult,
  type OnboardingRefusal,
  type PendingAgentView,
  type RosterPrView,
  type SecretsConnectReport,
  type SetupSubmitResult,
  type SetupValidation,
  type TrackerConnectReport,
  type TrackerRemoveResult,
  type TrackerSaveResult,
} from "../contracts";
import type { RouteRefusal } from "../route-table";
import { CREW_FIXED, DEMO_MAX_EDITS, demoWorktree, EDITS_FULL, SET_UP_FIRST } from "./controls";
import type { DemoHandlers } from "./decisions";
import { DEMO_MAX_ADDED_PROJECTS, DEMO_PROJECT_IDS, pendingAgentsOf, projectIdsOf, rosterEditable, type DemoEdit } from "./world";
import { DEMO_HOME, passing, projectIdOfPath, worktreeOf } from "./world-reads";

/** The most coders (on the roster or waiting for Start) one demo project takes: replay cost grows with them. */
export const DEMO_MAX_CODERS = 10;

const CODERS_ONLY = "The demo adds coder agents only.";

/** The live setup branch (`SETUP_BRANCH` in `onboarding-adapter.ts`, which is not browser-safe). */
const SETUP_BRANCH = "ralph-setup";

/** A refused onboarding request, answered in the live route's `OnboardingRefusal` shape and status. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
  }
}

export const refusalOf = (refusal: Refusal): Response =>
  json({ error: refusal.error, message: refusal.message, ...(refusal.problems === undefined ? {} : { problems: refusal.problems }) } satisfies OnboardingRefusal, refusal.status);

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `~` and `~/…` against the demo's home, as the live server's `expandHome` reads what the dialog sends. */
const expandDemoHome = (path: string): string => (path === "~" ? DEMO_HOME : path.startsWith("~/") ? `${DEMO_HOME}/${path.slice(2)}` : path);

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

/** The folder without a trailing slash, as the live registry resolves it. */
const trimmedPath = (path: string): string => path.replace(/\/+$/, "") || "/";

/** A made-up pull request: the demo opens none, and says the PR merged. */
const demoPrUrl = (project: string, n: number): string => `https://github.com/example-org/${project}/pull/${n}`;

const rosterPrOf = (project: string, branch: string, n: number): RosterPrView => ({ url: demoPrUrl(project, n), branch, state: "merged" });

/**
 * The roster PR an add-agent edit reports, from the edit's place in the log:
 * the add answer and every later `pending` entry name the same PR.
 */
const addRosterPrOf = (project: string, name: string, index: number): RosterPrView =>
  rosterPrOf(project, `ralph-roster/add-${name}`, 901 + index);

/** Where in the log the newest add of `name` to `project` sits: the add a pending agent came from. */
export function lastAddOf(edits: readonly DemoEdit[], project: string, name: string): number {
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index]!;
    if (edit.kind === "add-agent" && edit.project === project && edit.name === name) return index;
  }
  return -1;
}

/**
 * A pending demo agent's card: a coder whose roster PR merged at once, every
 * item that applies to a coder passing. Jav is off in the demo, and preflight
 * has its own route, as live.
 */
export const pendingViewOf = (project: string, name: string, index: number): PendingAgentView => ({
  name,
  worktree: demoWorktree(project, name),
  status: "ready",
  pr: addRosterPrOf(project, name, index),
  role: "coder",
  readiness: (["roster-pr", "worktree", "labels", "lineup", "node-modules"] as const).map(passing),
});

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

const unknownProject = (id: string): RouteRefusal => ({ status: 404, error: "UnknownProject", message: `no project '${id}' in the demo` });

/** The roster edits, the setup form's writes, Add project and its folder dialog, each typed by its row. */
export const DEMO_EDITS = {
  /**
   * `POST /api/agents`: the body judged by the live parser, then — read
   * against the store as it stands, as a control (`controls.ts`) does — a coder joins a
   * crew project's roster, its roster PR reported merged.
   */
  "POST /api/agents": async ({ context }) => {
    const { log, nowMs } = context;
    const id = context.project().project.id;
    // A body the parser refuses throws its `ControlRouteError`, which the router answers as `{ error, message }`.
    const parsed = parseAgentName(await readBody(context.request));
    const { name } = parsed;
    const role = optionalText(parsed.body, "role") ?? "coder";
    if (!(LOOP_ROLES as readonly string[]).includes(role)) throw invalid(`'role' must be one of ${LOOP_ROLES.join(", ")}; got '${role}'`);
    log.reload(nowMs);
    const at = log.editAt(nowMs);
    const world = log.worldAt(at);
    const facts = log.factsIn(world, id, nowMs);
    if (facts === undefined) return unknownProject(id);
    const refuse = (why: string) => ({
      body: { name, worktree: demoWorktree(id, name), outcome: "refused", status: null, pr: null, labels: null, setup: null, why } satisfies AddAgentResult,
    });
    if (facts.setup.status !== "ready") return refuse(SET_UP_FIRST);
    if (!rosterEditable(world, id)) return refuse(CREW_FIXED);
    if (role !== "coder") return refuse(CODERS_ONLY);
    if (facts.snapshot.roster.some((entry) => entry.name === name)) return refuse(`'${name}' is already on ${id}'s roster`);
    if (pendingAgentsOf(world, id).includes(name)) return refuse(`'${name}' is already added to ${id} and waits for Start`);
    // Every poll replays the project, at a cost that grows with its coders: keep a project's crew a size a browser replays quickly.
    const coders = facts.snapshot.roster.filter((entry) => entry.role === "coder").length + pendingAgentsOf(world, id).length;
    if (coders >= DEMO_MAX_CODERS) return refuse(`${id} has ${DEMO_MAX_CODERS} coders already, the most a demo project takes; remove one first`);
    if (log.edits().length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
    log.appendEdit({ kind: "add-agent", at, project: id, name });
    const after = log.factsIn(log.worldAt(at), id, nowMs) ?? facts;
    return {
      body: {
        name,
        worktree: worktreeOf(after, name) || demoWorktree(id, name),
        outcome: "added",
        status: "ready",
        pr: addRosterPrOf(id, name, log.edits().length - 1),
        labels: null,
        setup: null,
        why: `${name} is added to ${id}; in the demo its roster PR merges at once, and it claims work once you start it`,
      } satisfies AddAgentResult,
    };
  },

  /** `POST /api/agents/delete`: a coder leaves a crew project's roster, and the ticket it held goes back to the backlog. */
  "POST /api/agents/delete": async ({ context }) => {
    const { log, nowMs } = context;
    const id = context.project().project.id;
    const { body, name } = parseAgentName(await readBody(context.request));
    if (body.confirm !== true) {
      throw new ControlRouteError(
        400,
        "ConfirmationRequired",
        `deleting an agent's worktree removes its checkout and opens a PR taking it out of the roster: send it with "confirm": true`,
      );
    }
    if ("deleteLabels" in body && typeof body.deleteLabels !== "boolean") throw invalid("'deleteLabels' must be true or false");
    log.reload(nowMs);
    const at = log.editAt(nowMs);
    const world = log.worldAt(at);
    const facts = log.factsIn(world, id, nowMs);
    if (facts === undefined) return unknownProject(id);
    const entry = facts.snapshot.roster.find((loop) => loop.name === name);
    const refuse = (why: string) => ({
      body: { name, worktree: null, outcome: "refused", pr: null, closedPr: null, branchLeft: null, deletedLabels: [], why } satisfies DeleteAgentResult,
    });
    if (facts.setup.status !== "ready") return refuse(SET_UP_FIRST);
    if (!rosterEditable(world, id)) return refuse(CREW_FIXED);
    if (entry === undefined && pendingAgentsOf(world, id).includes(name)) {
      if (log.edits().length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
      log.appendEdit({ kind: "remove-agent", at, project: id, name });
      return {
        body: {
          name,
          worktree: demoWorktree(id, name),
          outcome: "deleted",
          pr: rosterPrOf(id, `ralph-roster/remove-${name}`, 900 + log.edits().length),
          closedPr: null,
          branchLeft: false,
          deletedLabels: [],
          why: `${name} was never started; in the demo its worktree is gone and its roster PR taking it out merges at once`,
        } satisfies DeleteAgentResult,
      };
    }
    if (entry === undefined) return refuse(`no agent '${name}' on ${id}'s roster`);
    if (entry.role !== "coder") return refuse(`${name} is the project's ${entry.role}: the demo removes coder agents only.`);
    if (log.edits().length >= DEMO_MAX_EDITS) return refuse(EDITS_FULL);
    const worktree = worktreeOf(facts, name) || demoWorktree(id, name);
    log.appendEdit({ kind: "remove-agent", at, project: id, name });
    return {
      body: {
        name,
        worktree,
        outcome: "deleted",
        pr: rosterPrOf(id, `ralph-roster/remove-${name}`, 900 + log.edits().length),
        closedPr: null,
        branchLeft: false,
        deletedLabels: [],
        why: `${name} left ${id}'s roster; in the demo its roster PR merges at once, and the ticket it held is back on the backlog`,
      } satisfies DeleteAgentResult,
    };
  },

  "POST /api/setup/validate": async ({ context }) => ({ body: validationOf((await onboardingBody(context.request)).config) }),

  "POST /api/setup/tracker/test": async ({ context }) => ({ body: trackerReportOf(trackerKindOf(await onboardingBody(context.request))) }),

  "POST /api/setup/tracker/save": async ({ context }) => {
    // Checked as the live save checks it; the demo keeps no credential.
    trackerKindOf(await onboardingBody(context.request));
    return { body: { saved: true } satisfies TrackerSaveResult };
  },

  // The demo keeps no credential, so there is never one to remove.
  "POST /api/setup/tracker/remove": () => ({ body: { removed: false } satisfies TrackerRemoveResult }),

  "POST /api/setup/secrets/test": async ({ context }) => {
    const id = context.project().project.id;
    const body = await onboardingBody(context.request);
    if (body.runner === "1password") {
      return {
        body: {
          ok: true,
          runner: "1password",
          account: "operator@example.org · example.1password.com",
          vaults: [
            { id: "dmo4vault0000000000000001", name: id },
            { id: "dmo4vault0000000000000002", name: "Shared" },
            { id: "dmo4vault0000000000000003", name: "Acme (prod)" },
          ],
        } satisfies SecretsConnectReport,
      };
    }
    if (body.runner !== "doppler") throw new Refusal(422, "InvalidSecrets", "the secrets runner to connect must be doppler or 1password");
    const project = typeof body.project === "string" && body.project.trim() !== "" ? body.project.trim() : null;
    return {
      body: {
        ok: true,
        runner: "doppler",
        workplace: "example-org",
        projects: [id, "shared"],
        ...(project === null ? {} : { configs: ["dev", "stg", "prd"] }),
      } satisfies SecretsConnectReport,
    };
  },

  /** `POST /api/setup`: a project needing setup is set up, its setup PR reported merged, and its loops start. */
  "POST /api/setup": async ({ context }) => {
    const { log, nowMs } = context;
    const id = context.project().project.id;
    const body = await onboardingBody(context.request);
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
    log.reload(nowMs);
    const at = log.editAt(nowMs);
    const facts = log.factsIn(log.worldAt(at), id, nowMs);
    if (facts === undefined) return unknownProject(id);
    if (facts.setup.status !== "needs-setup") {
      throw new Refusal(
        409,
        "NotNeedingSetup",
        facts.setup.status === "ready" ? `${id} is already set up on ${facts.setup.baseBranch}` : `${id} already has a setup PR open: ${facts.setup.pr?.url ?? ""}`,
      );
    }
    if (log.edits().length >= DEMO_MAX_EDITS) throw new Refusal(409, "DemoLogFull", EDITS_FULL);
    log.appendEdit({ kind: "setup", at, project: id });
    const fileOf = (key: string, fallback: string): string => (typeof config[key] === "string" && config[key] !== "" ? (config[key] as string) : fallback);
    return {
      body: {
        project: id,
        branch: SETUP_BRANCH,
        files: [".ralph/config.json", fileOf("promptFragment", ".ralph/prompt.md"), fileOf("coderFragment", ".ralph/coder.md"), fileOf("plan", ".ralph/plan.md")],
        pr: { url: demoPrUrl(id, 900 + log.edits().length) },
      } satisfies SetupSubmitResult,
    };
  },

  /**
   * `POST /api/projects`: the folder or repository registered as a project
   * that needs setup. A global row: it reads the world through `log`, never
   * `context.project()`.
   */
  "POST /api/projects": async ({ context }) => {
    const { log, nowMs } = context;
    const body = await onboardingBody(context.request);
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
    log.reload(nowMs);
    const at = log.editAt(nowMs);
    const world = log.worldAt(at);
    if (projectIdsOf(world).includes(id)) {
      const taken = log.factsIn(world, id, nowMs)?.project.path ?? path;
      throw new Refusal(409, "AlreadyRegistered", `project '${id}' at ${taken} is already registered`);
    }
    if (projectIdsOf(world).length - DEMO_PROJECT_IDS.length >= DEMO_MAX_ADDED_PROJECTS) {
      throw new Refusal(409, "DemoProjectsFull", `this demo has ${DEMO_MAX_ADDED_PROJECTS} added projects already, the most it takes`);
    }
    if (log.edits().length >= DEMO_MAX_EDITS) throw new Refusal(409, "DemoLogFull", EDITS_FULL);
    log.appendEdit({ kind: "add-project", at, project: id, path, repo });
    const after = log.factsIn(log.worldAt(at), id, nowMs);
    if (after === undefined) throw new Refusal(409, "AlreadyRegistered", `project '${id}' could not be added`);
    return { status: 201, body: { project: after.project, status: after.setup.status } satisfies AddProjectResult };
  },

  // A browser has no native folder dialog to open: as if it closed without a choice.
  "POST /api/projects/pick-folder": () => ({ body: { path: null } satisfies FolderPickResult }),
} satisfies DemoHandlers;
