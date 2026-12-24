/**
 * The Settings page as registry decisions (#360): thin handlers over agent
 * dispatch.
 *
 *   - `GET /api/settings` — the Settings overview: the project's checkout,
 *     worktrees and config, as `settings.ts` reads them. Read-only.
 *   - `GET /api/settings/prompts` — the Settings Prompts section: the prompt
 *     fragments the config names and each roster role's rendered prompt, as
 *     `settings-prompts.ts` reads them. Read-only, and its own body because
 *     each render runs a process.
 *   - `GET /api/reviewer` — the Reviewer panel: the checkout's reviewer rules
 *     and its pull store, as `agents.ts` `reviewerPanel` reads them.
 *     Read-only.
 *   - `POST /api/settings/gates/run` `{ gate }` — run one of the config's
 *     gates, by name, in the project's main checkout; `{ all: true }` runs
 *     every gate in order as one run. Answers at once with the run
 *     `running`; `GET` on the same path reads the run, for polling.
 *     Local-only: it executes on the host.
 *   - `POST /api/settings/gates/stop` — stop the run in flight. Local-only.
 *   - `GET /api/settings/suggestions` — what Settings offers to add: gates
 *     from `package.json`, the install step its lockfile names, env files to
 *     copy, the check names the repository reports. Local-only.
 *   - `GET /api/settings/worktrees/check?folder=` — whether a worktrees
 *     folder would be taken, before it is saved. Local-only.
 *   - `POST /api/settings/worktrees/cleanup` `{ paths, confirm: true }` —
 *     Clean up worktrees: remove git's registration of each listed stale
 *     worktree, one path at a time, as `worktree-cleanup.ts` judges them.
 *     Local-only: it changes this host's git.
 *   - `POST /api/settings/project` and `POST /api/settings/connector` — propose
 *     the project's settings or a connector as a config PR. Local-only.
 *   - `POST /api/settings/worktrees` `{ folder }` — set or clear the folder new
 *     agent worktrees go in, in this host's project registry. Local-only.
 *
 * The Agents roster (`/api/agents*`, `GET /api/labels`, `GET /api/sentinel`)
 * and `POST /api/projects/remove` are registry decisions in
 * `agents-roster-group.ts`.
 *
 * In a project of several repositories (#928) the rows about one config or one
 * clone take `?repo=<key>`: the overview, the prompts, a settings proposal, the
 * gate runs, the suggestions and the cleanup. Without it they are the home
 * repository's. The worktrees folder and the tracker are the project's.
 *
 * Each handler validates, calls `agents.ts` and answers its typed result;
 * whether an action went ahead or was refused is agent dispatch's answer, a
 * 200 whose `outcome` says so. A client error (`ControlRouteError`) is a
 * refusal carrying its name and message; anything else propagates to the
 * server's 500. The dispatcher owns the paths, the methods and the 405s.
 *
 * Without the agents adapter no Settings row is served, nor are the gate
 * rows without a gate runner or the worktrees folder rows without a registry.
 */
import type { SetWorktreesResult } from "./contracts";
import { hasCrew, repositoryDeps } from "./crew";
import { ControlRouteError, invalid, optionalText, parseConnectorEdit, parseProjectEdit, readBody } from "./command-requests";
import { proposeConnector, proposeProject, reviewerPanel, type AgentsDeps, type ProjectRegistryWrite } from "./agents";
import { forgetSettingsPrs, projectSettings } from "./settings";
import { projectSuggestions } from "./settings-suggestions";
import { projectPrompts } from "./settings-prompts";
import { cleanUpWorktrees } from "./worktree-cleanup";
import type { GateRunner } from "./gate-run";
import { NOT_SERVED, type RouteRefusal, type RouteRequest, type RouteWorld } from "./route-table";

/** Build what agent dispatch runs against for this project. */
export type AgentsFactory = () => AgentsDeps;

/** What a Settings handler reads off the request: its body, for the POSTs. */
export interface SettingsRouteContext {
  request: Request;
}

export interface SettingsGroupDeps {
  agents: AgentsFactory;
  /** The project's registry id, read when no registry entry was handed over. */
  project?: string;
  /**
   * The project's registry entry, which the Settings overview shows as its
   * checkout. Absent (the single-project shorthand, tests), it is read off
   * the agents adapter, with no registration date.
   */
  registered?: { id: string; path: string; addedAt: string | null };
  /**
   * Runs the Settings page's gates. The server passes one for its whole
   * process, so one run per project holds across requests. Absent, the gate
   * run rows are not served: a runner made here would hold in-flight state
   * nobody else sees, and its one-run-per-project refusal would be a fiction.
   */
  gates?: GateRunner;
  /** The registry the worktrees folder is written to. Absent, the worktrees folder rows are not served. */
  registry?: Pick<ProjectRegistryWrite, "setWorktrees" | "checkWorktrees">;
}

type SettingsRowId =
  | "POST /api/settings/project"
  | "GET /api/settings"
  | "GET /api/settings/prompts"
  | "GET /api/reviewer"
  | "GET /api/settings/gates/run"
  | "POST /api/settings/gates/run"
  | "POST /api/settings/gates/stop"
  | "GET /api/settings/suggestions"
  | "POST /api/settings/worktrees"
  | "GET /api/settings/worktrees/check"
  | "POST /api/settings/worktrees/cleanup"
  | "POST /api/settings/connector";

type SettingsRows = Pick<RouteWorld<SettingsRouteContext>, SettingsRowId>;

/** What a request is about: the project's home repository, or the one `?repo=` names, with its main checkout. */
function targetOf(settings: SettingsGroupDeps, search: URLSearchParams): { deps: AgentsDeps; checkout: string; key: string | null } {
  const deps = settings.agents();
  const key = search.get("repo");
  const home = hasCrew(deps) ? deps.crew.repos.find((repo) => repo.home)?.key : undefined;
  if (key === null || key === home) return { deps, checkout: settings.registered?.path ?? deps.agents.root, key: home ?? null };
  const repository = hasCrew(deps) ? repositoryDeps(deps, key) : null;
  if (repository === null) throw new ControlRouteError(404, "UnknownRepository", `this project has no repository '${key}'`);
  return { deps: repository, checkout: repository.agents.root, key };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The shape of a worktrees folder edit: a string sets it, null clears it. Whether the folder will do is the registry's to say. */
const requireWorktreesFolder = (raw: unknown): string | null => {
  if (!isObject(raw) || !("folder" in raw)) throw invalid("'folder' is required: an absolute path, or null for the default");
  const { folder } = raw;
  if (folder !== null && typeof folder !== "string") throw invalid("'folder' must be an absolute path (a string) or null");
  return folder;
};

/** The stale worktree paths the operator confirmed; which of them are removed is the cleanup's to judge. */
const requireCleanupPaths = (raw: Record<string, unknown>): string[] => {
  const { paths } = raw;
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((path) => typeof path === "string" && path !== "")) {
    throw invalid("'paths' is required: a non-empty list of the worktree paths to clean up");
  }
  return paths as string[];
};

const confirmed = (body: Record<string, unknown>, what: string): void => {
  if (body.confirm !== true) throw new ControlRouteError(400, "ConfirmationRequired", `${what}: send it with "confirm": true`);
};

/**
 * A client error thrown anywhere in a handler (a bad body, a missing
 * confirmation, an unknown gate) answers as the refusal it names, with its
 * message beside the error; any other error is the server's 500.
 */
const refusing =
  <Answer>(handler: (request: RouteRequest<SettingsRouteContext>) => Promise<Answer>) =>
  async (request: RouteRequest<SettingsRouteContext>): Promise<Answer | RouteRefusal> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
      throw error;
    }
  };

function gateRows(settings: SettingsGroupDeps, runner: GateRunner | undefined): Pick<SettingsRows, "GET /api/settings/gates/run" | "POST /api/settings/gates/run" | "POST /api/settings/gates/stop"> {
  if (runner === undefined) {
    return {
      "GET /api/settings/gates/run": NOT_SERVED,
      "POST /api/settings/gates/run": NOT_SERVED,
      "POST /api/settings/gates/stop": NOT_SERVED,
    };
  }
  // The main checkout is both where the gate runs and the runner's key,
  // so projects, and repositories, sharing one runner never refuse each other.
  return {
    "GET /api/settings/gates/run": refusing(async ({ search }) => ({ body: { run: runner.current(targetOf(settings, search).checkout) } })),
    "POST /api/settings/gates/run": refusing(async ({ context, search }) => {
      const { deps, checkout } = targetOf(settings, search);
      const raw = await readBody(context.request);
      if (!isObject(raw)) throw invalid("the body must be a JSON object with 'gate', or with \"all\": true");
      const all = raw.all === true;
      const name = optionalText(raw, "gate");
      if (all && name !== null) throw invalid("send 'gate' or \"all\": true, not both");
      if (!all && name === null) throw invalid("'gate' is required: name one of the project's gates, or send \"all\": true");
      // The command comes from the config, read now, never from the request:
      // a page may only ask for a gate the project already declares. Read
      // from the checkout the gate runs in, so the command and the tree it
      // judges are one checkout's; one with no config is refused, not run
      // against another branch's gate.
      const config = await deps.agents.readConfig({ at: checkout });
      if (!config.ok) throw new ControlRouteError(502, "ConfigUnreadable", config.why);
      if (all) {
        const every = runner.startAll(checkout, checkout, config.value.gates.map((gate) => ({ name: gate.name, command: gate.command })));
        if (!every.started) {
          if (every.running === null) throw new ControlRouteError(404, "UnknownGate", every.reason);
          throw new ControlRouteError(409, "GateRunInFlight", every.reason);
        }
        return { body: { run: every.view } };
      }
      const gate = config.value.gates.find((candidate) => candidate.name === name);
      if (gate === undefined) {
        const names = config.value.gates.map((candidate) => `'${candidate.name}'`);
        const has = names.length === 0 ? "the config has no gates" : `the config's gates are ${names.join(", ")}`;
        throw new ControlRouteError(404, "UnknownGate", `no gate '${name}': ${has}`);
      }
      // Answered at once: a gate can outlast the server's idle timeout, so the
      // page polls GET for the outcome rather than waiting on `done`.
      const started = runner.start(checkout, checkout, { name: gate.name, command: gate.command });
      if (!started.started) throw new ControlRouteError(409, "GateRunInFlight", started.reason);
      return { body: { run: started.view } };
    }),
    // Answered once the run has settled, so `stopped` says what ended it.
    "POST /api/settings/gates/stop": refusing(async ({ search }) => ({ body: await runner.stop(targetOf(settings, search).checkout) })),
  };
}

function worktreesFolderRows(
  settings: SettingsGroupDeps,
  registry: SettingsGroupDeps["registry"],
): Pick<SettingsRows, "POST /api/settings/worktrees" | "GET /api/settings/worktrees/check"> {
  if (registry === undefined) {
    return {
      "POST /api/settings/worktrees": NOT_SERVED,
      "GET /api/settings/worktrees/check": NOT_SERVED,
    };
  }
  return {
    "POST /api/settings/worktrees": refusing(async ({ context }) => {
      const deps = settings.agents();
      const folder = requireWorktreesFolder(await readBody(context.request));
      const id = settings.registered?.id ?? settings.project ?? deps.agents.project;
      let entry: { worktrees?: string };
      try {
        entry = registry.setWorktrees(id, folder);
      } catch (error) {
        // A refusal in the registry's own words (relative, unwritable, inside
        // a checkout, read-only for the run). Matched by name: the import
        // allow-list keeps `./projects` out of this file. A registry that
        // cannot be locked or read is not a refused folder, so it falls
        // through to the server's 500.
        if (error instanceof Error && error.name === "WorktreesFolderRefused") {
          throw new ControlRouteError(409, "WorktreesRefused", error.message);
        }
        throw error;
      }
      // This request's adapter was built from the entry as it was, so the
      // answer is read off what the registry wrote, not off the adapter.
      const defaultWorktreesDir = deps.agents.defaultWorktreesDir();
      return {
        body: {
          project: id,
          worktreesDir: entry.worktrees ?? defaultWorktreesDir,
          worktreesDefault: entry.worktrees === undefined,
          defaultWorktreesDir,
        } satisfies SetWorktreesResult,
      };
    }),
    "GET /api/settings/worktrees/check": refusing(async ({ search }) => {
      const deps = settings.agents();
      const folder = search.get("folder");
      if (folder === null || folder === "") throw invalid("'folder' is required: the folder to check");
      const id = settings.registered?.id ?? settings.project ?? deps.agents.project;
      let verdict: { problem: string | null; willCreate: boolean };
      try {
        verdict = registry.checkWorktrees(id, folder);
      } catch (error) {
        // A check is advice while typing: an unreadable registry is its
        // answer, not a 500, and the save meets the same registry and says so.
        verdict = { problem: `the project registry could not be read: ${error instanceof Error ? error.message : String(error)}`, willCreate: false };
      }
      const { problem, willCreate } = verdict;
      const staying = await deps.agents.worktreesInFolder();
      return { body: { folder, problem, willCreate, staying: staying.ok ? staying.value : null } };
    }),
  };
}

export function settingsGroup(settings: SettingsGroupDeps | undefined): SettingsRows {
  if (settings === undefined) {
    return {
      "POST /api/settings/project": NOT_SERVED,
      "GET /api/settings": NOT_SERVED,
      "GET /api/settings/prompts": NOT_SERVED,
      "GET /api/reviewer": NOT_SERVED,
      "GET /api/settings/gates/run": NOT_SERVED,
      "POST /api/settings/gates/run": NOT_SERVED,
      "POST /api/settings/gates/stop": NOT_SERVED,
      "GET /api/settings/suggestions": NOT_SERVED,
      "POST /api/settings/worktrees": NOT_SERVED,
      "GET /api/settings/worktrees/check": NOT_SERVED,
      "POST /api/settings/worktrees/cleanup": NOT_SERVED,
      "POST /api/settings/connector": NOT_SERVED,
    };
  }
  return {
    "POST /api/settings/project": refusing(async ({ context, search }) => {
      const { deps } = targetOf(settings, search);
      const result = await proposeProject(deps, parseProjectEdit(await readBody(context.request)));
      // The strip lists settings PRs from a minute-long cache; the PR this
      // opened must show on the read that follows, not a minute later.
      if (result.outcome === "proposed" || result.outcome === "reused") forgetSettingsPrs();
      return { body: result };
    }),
    "GET /api/settings": refusing(async ({ search }) => {
      const { deps, checkout, key } = targetOf(settings, search);
      const registered = settings.registered ?? { id: settings.project ?? deps.agents.project, path: deps.agents.root, addedAt: null };
      const view = await projectSettings(deps, { ...registered, path: checkout });
      const project = settings.agents();
      if (key === null || !hasCrew(project)) return { body: view };
      return { body: { ...view, repo: key, repos: project.crew.repos.map(({ key, home }) => ({ key, home })) } };
    }),
    "GET /api/settings/prompts": refusing(async ({ search }) => ({ body: await projectPrompts(targetOf(settings, search).deps) })),
    "GET /api/reviewer": refusing(async () => ({ body: await reviewerPanel(settings.agents()) })),
    ...gateRows(settings, settings.gates),
    "GET /api/settings/suggestions": refusing(async ({ search }) => {
      const { deps, checkout } = targetOf(settings, search);
      return { body: await projectSuggestions(deps, checkout) };
    }),
    ...worktreesFolderRows(settings, settings.registry),
    "POST /api/settings/worktrees/cleanup": refusing(async ({ context, search }) => {
      const { deps } = targetOf(settings, search);
      const raw = await readBody(context.request);
      if (!isObject(raw)) throw invalid("the body must be a JSON object with 'paths' and 'confirm'");
      confirmed(raw, "cleaning up worktrees removes git's registration of each stale worktree listed");
      return { body: await cleanUpWorktrees(deps, { paths: requireCleanupPaths(raw) }) };
    }),
    "POST /api/settings/connector": refusing(async ({ context }) => {
      const deps = settings.agents();
      const result = await proposeConnector(deps, parseConnectorEdit(await readBody(context.request)));
      // As for the project settings: the PR must show on the next read.
      if (result.outcome === "proposed" || result.outcome === "reused") forgetSettingsPrs();
      return { body: result };
    }),
  };
}
